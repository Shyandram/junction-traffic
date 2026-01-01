import { nativeCore } from "../physics/native-core.js";
import { stopControlHolds } from "./corridor-stop-controls.mjs";
import { indexIds, requireValid } from "./road-map.mjs";

const FRONT_TOLERANCE_M = 1e-8;
const STOP_TOLERANCE_M = 0.05;
const HEADING_TOLERANCE = 1e-8;
const nativeSelectHeads = nativeCore?.selectAllWayHeads;
if (nativeCore && typeof nativeSelectHeads !== "function") throw new Error("JUNCTION_NATIVE_CORE must export selectAllWayHeads");

export function approachHeading(lane) {
  const points = lane?.centerline_m ?? [];
  for (let index = points.length - 1; index > 0; index--) {
    const x = points[index][0] - points[index - 1][0];
    const y = points[index][1] - points[index - 1][1];
    const length = Math.hypot(x, y);
    if (Number.isFinite(length) && length > 0) return [x / length, y / length];
  }
  return null;
}

function isOnRight(candidate, other) {
  const [x, y] = candidate.heading;
  const [u, v] = other.heading;
  // The headings point into the intersection, so the other approach is opposite its heading.
  return x * v - y * u > HEADING_TOLERANCE;
}

function selectHead(candidates) {
  const stopped = candidates.filter(candidate => !candidate.rolling);
  if (stopped.length) candidates = stopped;
  const responders = candidates.filter(candidate => candidate.emergencyPriority);
  if (responders.length) candidates = responders;
  candidates.sort((left, right) => left.tick - right.tick ||
    (left.agentId < right.agentId ? -1 : Number(left.agentId > right.agentId)));
  const simultaneous = candidates.filter(candidate => candidate.tick === candidates[0].tick);
  // When every head has another head to its right, stable agent IDs break the impasse.
  return simultaneous.find(candidate => !simultaneous.some(other => isOnRight(candidate, other))) ?? simultaneous[0];
}

function createNativeSelector() {
  const stride = 7;
  let candidates = new Float64Array(0), groups = new Float64Array(0), identities = new Float64Array(0), winners = new Float64Array(0);
  const sized = (buffer, length) => buffer.length >= length ? buffer : new Float64Array(Math.max(length, buffer.length * 2));
  return candidatesByGroup => {
    if (!candidatesByGroup.size) return new Map();
    const keys = [], agents = [];
    let count = 0, units = 0;
    for (const [id, group] of candidatesByGroup) {
      keys.push(id);
      count += group.length;
      for (const candidate of group) units += candidate.agentId.length;
    }
    candidates = sized(candidates, count * stride);
    groups = sized(groups, keys.length);
    identities = sized(identities, units);
    winners = sized(winners, keys.length);
    let nameStart = 0;
    for (const [index, id] of keys.entries()) {
      const group = candidatesByGroup.get(id);
      groups[index] = group.length;
      for (const { agentId, tick, heading, rolling, emergencyPriority } of group) {
        candidates.set([tick, ...heading, Number(rolling), Number(Boolean(emergencyPriority)), nameStart, agentId.length], agents.length * stride);
        agents.push(agentId);
        for (let offset = 0; offset < agentId.length; offset++) identities[nameStart++] = agentId.charCodeAt(offset);
      }
    }
    nativeSelectHeads(candidates.subarray(0, count * stride), groups.subarray(0, keys.length),
      identities.subarray(0, units), HEADING_TOLERANCE, winners);
    return new Map(keys.map((id, index) => [id, agents[winners[index]]]));
  };
}

export function compileAllWayStops(map, stopControls) {
  const rows = map.all_way_stops === undefined ? [] : map.all_way_stops;
  indexIds(rows, "all-way STOP group");
  if (rows.length === 0) return null;
  const selectNative = nativeSelectHeads && createNativeSelector();

  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const movements = new Map(map.movements.map(movement => [movement.id, movement]));
  const byMovement = new Map();
  const byApproach = new Map();
  const headings = new Map();
  for (const { id, movement_ids: movementIds } of rows) {
    requireValid(Array.isArray(movementIds) && new Set(movementIds).size === movementIds.length,
      `Expected unique movements in all-way STOP group ${id}`);
    const group = { id, movementIds: [...movementIds] };
    const approaches = new Set();
    for (const movementId of movementIds) {
      const movement = movements.get(movementId);
      requireValid(movement && stopControls.has(movementId) && !byMovement.has(movementId),
        `Expected distinct STOP-controlled movement ${movementId} in all-way STOP group ${id}`);
      const approach = movement.incoming_lane_id;
      requireValid(!byApproach.has(approach) || byApproach.get(approach) === id,
        `Approach ${approach} belongs to more than one all-way STOP group`);
      const heading = approachHeading(lanes.get(approach));
      requireValid(heading, `Expected a horizontal heading for all-way STOP approach ${approach}`);
      approaches.add(approach);
      byApproach.set(approach, id);
      headings.set(movementId, heading);
      byMovement.set(movementId, group);
    }
    requireValid(approaches.size >= 2, `Expected at least two approaches in all-way STOP group ${id}`);
  }

  function plan(agents, { dt, canProceed, hasEmergencyPriority, rollingCandidate }) {
    const candidatesByGroup = new Map();
    for (const agent of agents) {
      const { stopState } = agent;
      const fullStopTick = stopState?.fullStopTick;
      const hasStopTick = Number.isSafeInteger(fullStopTick) && fullStopTick >= 0;
      if (!hasStopTick && !rollingCandidate) continue;
      const front = agent.position + agent.profile.length / 2;
      const transition = agent.route.transitions.find(({ entry }) => front <= entry + FRONT_TOLERANCE_M);
      const group = byMovement.get(transition?.movementId);
      if (!group) continue;
      const { entry, movementId } = transition;
      const distance = Math.max(0, entry - front);
      const stopped = hasStopTick && distance <= STOP_TOLERANCE_M && !stopControlHolds(stopControls.get(movementId), stopState, dt);
      const rolling = stopped ? undefined : rollingCandidate?.(agent, front, distance);
      if (!stopped && !rolling) continue;
      if (!canProceed(rolling ? { ...agent, rollingStop: rolling } : agent, transition, front, distance)) continue;

      // A head without room or clearance waits while eligible approaches may use the intersection.
      if (!candidatesByGroup.has(group.id)) candidatesByGroup.set(group.id, []);
      candidatesByGroup.get(group.id).push({ agentId: agent.id, tick: stopped ? fullStopTick : 0, heading: headings.get(movementId),
        rolling: Boolean(rolling), emergencyPriority: stopped && hasEmergencyPriority?.(agent) });
    }
    return selectNative ? selectNative(candidatesByGroup) :
      new Map([...candidatesByGroup].map(([id, candidates]) => [id, selectHead(candidates).agentId]));
  }

  return { byMovement, plan };
}
