import { nativeCore } from "../physics/native-core.js";
import { approachHeading } from "./corridor-all-way-stop.mjs";
import { indexIds, isRecord, requireValid } from "./road-map.mjs";
import { routePartAt } from "./route-geometry.mjs";
import { createPriorityApproachForecast } from "./corridor-yield.mjs";

const turns = new Set(["through", "left", "right"]);
const lineTolerance = 0.05;
const headingTolerance = 1e-8;
const nativeReleases = nativeCore?.selectUnsignalizedReleases;
if (nativeCore && typeof nativeReleases !== "function") throw new Error("JUNCTION_NATIVE_CORE must export selectUnsignalizedReleases");
const taiwanRule = "tw_article_102";
const crossTrafficSide = new Map([[taiwanRule, "right_hand"], ["jp_article_36_equal", "left_hand"],
  ["sg_rule_11_uncontrolled", "right_hand"],
  // The importer's rules (site-priority-controls.mjs): a lower road_rank gives way; only stop_by_class makes it stop.
  ["us_uvc_11_401", "right_hand"], ["give_way_by_class", null], ["stop_by_class", null]]);
const classRules = new Set(["us_uvc_11_401", "give_way_by_class", "stop_by_class"]);

function compileAlternation(value, lookahead, id) {
  if (value === undefined) return null;
  requireValid(isRecord(value), `Invalid congestion alternation settings for ${id}`);
  const { queue_distance_m: distance = Math.min(18, lookahead), max_queue_speed_mps: maxSpeed = 1,
    min_queued_vehicles_per_approach: minVehicles = 2 } = value;
  requireValid(Number.isFinite(distance) && distance > 0 && distance <= lookahead &&
    Number.isFinite(maxSpeed) && maxSpeed >= 0 && Number.isSafeInteger(minVehicles) && minVehicles >= 2,
    `Invalid congestion alternation thresholds for ${id}`);
  return { distance, maxSpeed, minVehicles, engaged: false, lastPass: new Map() };
}

function competingQueues(queues, minimum, members) {
  const movements = [...queues.values()].filter(queue => (minimum ? queue.slow : queue.count) >= (minimum || 1))
    .map(queue => minimum ? queue.slowMovements : queue.movements);
  return movements.some((routes, index) => movements.slice(index + 1).some(other =>
    [...routes].some(id => members.get(id).conflicts.some(conflict => other.has(conflict)))));
}

function recordQueue(queues, member, actor) {
  const { group, approach, movementId } = member;
  if (!queues.has(group.id)) queues.set(group.id, new Map());
  const groupQueues = queues.get(group.id);
  if (!groupQueues.has(approach)) groupQueues.set(approach, { count: 0, slow: 0, movements: new Set(), slowMovements: new Set() });
  const queue = groupQueues.get(approach);
  queue.count++;
  queue.movements.add(movementId);
  if (actor.speed <= group.alternation.maxSpeed) {
    queue.slow++;
    queue.slowMovements.add(movementId);
  }
}

function priorityReason(candidate, other) {
  const a = candidate.approach, b = other.approach;
  const { rule, preferredSide } = candidate.group;
  if (a === b) return null;
  if (classRules.has(rule)) {
    if (a.rank !== b.rank) return a.rank < b.rank ? rule === "stop_by_class" ? "major_road" : "give_way" : null;
    if (rule !== "us_uvc_11_401") return null;
    const [x, y] = candidate.heading, [u, v] = other.heading;
    // Oncoming (more than 135 degrees apart): only the left turn gives way; otherwise the one on the right goes.
    if (x * u + y * v < -0.7) return candidate.turn === "left" && other.turn !== "left" ? "opposing_left_turn" : null;
    return x * v - y * u > headingTolerance ? "right_hand" : null;
  }
  if (rule === taiwanRule) {
    if (a.rank !== b.rank) return a.rank < b.rank ? a.marked ? "major_road" : "lane_count" : null;
    if ((candidate.turn === "through") !== (other.turn === "through")) {
      return other.turn === "through" ? "straight" : null;
    }
  }
  const [x, y] = candidate.heading, [u, v] = other.heading;
  // The other inlet's heading points towards the junction, opposite its approach side.
  const side = x * v - y * u;
  if (Math.abs(side) > headingTolerance) return (side > 0 ? "right_hand" : "left_hand") === preferredSide ? preferredSide : null;
  return rule === taiwanRule && x * u + y * v < 0 && candidate.turn === "right" && other.turn === "left" &&
    candidate.outgoing === other.outgoing ? "opposing_left_turn" : null;
}

function cycleCanRelease(head, byAgent, stationary) {
  // Break a stopped dependency cycle only if each direct blocker also depends on this head.
  return head.blockers.length > 0 && head.blockers.every(first => {
    const pending = [first.agentId];
    const seen = new Set();
    for (const id of pending) {
      if (id === head.agentId) return true;
      const other = byAgent.get(id);
      if (!other || !stationary(other) || seen.has(id)) continue;
      seen.add(id);
      for (const blocker of other.blockers) pending.push(blocker.agentId);
    }
    return false;
  });
}

function createNativeReleasePlanner(groups) {
  const stride = 10;
  const groupIndex = new Map(groups.map(({ id }, index) => [id, index]));
  const modes = new Float64Array(groups.length), output = new Float64Array(groups.length);
  let rows = new Float64Array(0), identities = new Float64Array(0), blockers = new Float64Array(0);
  const sized = (buffer, length) => buffer.length >= length ? buffer : new Float64Array(Math.max(length, buffer.length * 2));
  return (decisions, releases, byId, stationary, queueVehicles) => {
    if (!decisions.size) return;
    const candidates = [...decisions.values()];
    const indexById = new Map(candidates.map(({ agentId }, index) => [agentId, index]));
    let totalUnits = 0, totalEdges = 0;
    for (const candidate of candidates) {
      totalUnits += candidate.agentId.length;
      totalEdges += candidate.blockers.length;
    }
    rows = sized(rows, candidates.length * stride);
    identities = sized(identities, totalUnits);
    blockers = sized(blockers, totalEdges);
    for (const [index, { id }] of groups.entries()) modes[index] = Number(releases.has(id));
    let unit = 0, edge = 0;
    for (const [index, candidate] of candidates.entries()) {
      const { agentId, member, distance } = candidate;
      const { group, approach } = member;
      const lastPass = group.alternation?.lastPass.get(approach) ?? -1;
      rows.set([groupIndex.get(group.id), byId.get(agentId).tick, distance, Number(stationary(candidate)),
        Number(queueVehicles.has(agentId)), lastPass, unit, agentId.length, edge, candidate.blockers.length], index * stride);
      for (let offset = 0; offset < agentId.length; offset++) identities[unit++] = agentId.charCodeAt(offset);
      for (const blocker of candidate.blockers) blockers[edge++] = indexById.get(blocker.agentId) ?? -1;
    }
    nativeReleases(rows.subarray(0, candidates.length * stride), modes, identities.subarray(0, totalUnits),
      blockers.subarray(0, totalEdges), output);
    for (const [index, { id }] of groups.entries()) {
      const winner = candidates[output[index]];
      if (modes[index]) releases.set(id, winner ?? null);
      else if (winner) {
        winner.blocker = undefined;
        winner.cycleBreak = true;
      }
    }
  };
}

export function compileTaiwanJunctions(rows, lanes, movements, permits, allWayStops) {
  indexIds(rows, "unsignalized junction");
  if (!rows.length) return null;
  const groups = [];
  const lookahead = new Map();
  const usedLanes = new Set();
  const byMovement = new Map();
  for (const { id, rule, approaches, movements: assignments, priority_lookahead_m: distance = 35, min_gap_s: gap = 3,
    congestion_alternation: alternation, take_turns: takeTurns = false } of rows) {
    const preferredSide = crossTrafficSide.get(rule);
    requireValid(preferredSide !== undefined, `Unsupported unsignalized junction rule for ${id}`);
    const taiwan = rule === taiwanRule;
    requireValid(taiwan || alternation === undefined, `Congestion alternation requires ${taiwanRule} for ${id}`);
    requireValid(Number.isFinite(gap) && gap > 0 && Number.isFinite(distance) && distance > 0, `Invalid junction lookahead or gap for ${id}`);
    requireValid(Array.isArray(approaches) && approaches.length >= 2 && approaches.every(isRecord), `Expected at least two approaches for ${id}`);
    const marked = approaches.some(row => row.road_priority !== undefined);
    const laneApproaches = new Map();
    for (const { lane_ids: laneIds, road_priority: roadPriority, road_rank: roadRank } of approaches) {
      requireValid(Array.isArray(laneIds) && laneIds.length > 0, `Expected inbound lanes for ${id}`);
      requireValid(roadRank === undefined || Number.isSafeInteger(roadRank), `Invalid road rank for ${id}`);
      requireValid(taiwan || classRules.has(rule) || !marked && laneIds.length === approaches[0].lane_ids.length,
        `Rule ${rule} requires unmarked equal-lane approaches for ${id}`);
      requireValid(!marked || roadPriority === "major" || roadPriority === "minor", `Incomplete major/minor designation for ${id}`);
      const approach = { marked: marked || roadRank !== undefined, rank: roadRank !== undefined ?
        taiwan ? roadRank * 100 + laneIds.length : roadRank : marked ? Number(roadPriority === "major") : laneIds.length };
      for (const laneId of laneIds) {
        requireValid(lanes.has(laneId) && !usedLanes.has(laneId), `Unknown or reused junction inlet ${laneId} in ${id}`);
        usedLanes.add(laneId);
        laneApproaches.set(laneId, approach);
      }
    }
    requireValid(Array.isArray(assignments) && assignments.length >= 2 && assignments.every(isRecord), `Expected junction movements for ${id}`);
    const group = { id, rule, preferredSide, distance, gap, movementIds: [], signalIds: [],
      alternation: compileAlternation(alternation, distance, id) };
    const members = new Map();
    const groupsBySignal = new Set();
    const represented = new Set();
    let unsignaled = 0;
    for (const { movement_id: movementId, turn } of assignments) {
      const movement = movements.get(movementId);
      const incoming = movement?.incoming_lane_id;
      const approach = laneApproaches.get(incoming);
      requireValid(approach && !byMovement.has(movementId) && !allWayStops?.byMovement.has(movementId) && turns.has(turn),
        `Invalid or duplicate movement ${movementId} for ${id}`);
      const heading = approachHeading(lanes.get(incoming));
      requireValid(heading, `Expected a horizontal approach heading for ${movementId}`);
      requireValid(taiwan || classRules.has(rule) || turn === "through" && !permits.has(movementId),
        `Rule ${rule} requires uncontrolled through movements for ${id}`);
      const signal = permits.get(movementId)?.groupId;
      if (signal === undefined) unsignaled++;
      else groupsBySignal.add(signal);
      const member = { group, movementId, approach, incoming, heading, turn, outgoing: movement.outgoing_lane_id,
        conflicts: [], priorities: [], alwaysStop: false };
      members.set(movementId, member);
      byMovement.set(movementId, member);
      represented.add(approach);
      lookahead.set(movementId, distance);
    }
    requireValid(represented.size === approaches.length && [...movements.values()].every(movement =>
      !laneApproaches.has(movement.incoming_lane_id) || members.has(movement.id)), `Missing approach or movement assignments for ${id}`);
    requireValid(!groupsBySignal.size || unsignaled === 0, `Junction ${id} mixes signal-controlled and unsignaled movements`);
    group.movementIds = [...members.keys()].sort();
    group.signalIds = [...groupsBySignal];
    for (const [movementId, member] of members) {
      const declared = movements.get(movementId).conflict_movement_ids ?? [];
      for (const otherId of group.movementIds) {
        if (otherId === movementId) continue;
        const other = members.get(otherId);
        const incomingConflicts = movements.get(otherId).conflict_movement_ids ?? [];
        if (member.outgoing !== other.outgoing && !declared.includes(otherId) && !incomingConflicts.includes(movementId)) continue;
        member.conflicts.push(otherId);
        // take_turns: where neither gives way both do, and the stopped-cycle release lets them through in arrival order.
        const reason = priorityReason(member, other) ??
          (takeTurns && member.approach !== other.approach && !priorityReason(other, member) ? "take_turns" : null);
        if (reason) member.priorities.push({ movementId: otherId, reason });
      }
      member.alwaysStop = member.priorities.some(({ reason }) => reason === "major_road" || reason === "lane_count");
    }
    groups.push(group);
  }

  function activeAt(signals) {
    return new Set(groups.filter(group => group.signalIds.every(id => signals[id].state === "off")).map(group => group.id));
  }

  const selectNativeReleases = nativeReleases && createNativeReleasePlanner(groups);
  const forecastApproaches = createPriorityApproachForecast(lookahead);

  function plan(agents, active, canApproach, tolerance) {
    const decisions = new Map();
    const releases = new Map();
    const queues = new Map();
    const queueVehicles = new Set();
    for (const { id, alternation } of groups) {
      if (alternation && !active.has(id)) {
        alternation.engaged = false;
        alternation.lastPass.clear();
      }
    }
    if (!active.size) return { decisions, releases };
    const approaches = forecastApproaches(agents, (agent, transition, front, distance) => {
      const member = byMovement.get(transition.movementId);
      if (!active.has(member.group.id)) return false;
      if (distance <= (member.group.alternation?.distance ?? -1) &&
          routePartAt(agent.route, agent.position).segment.location.lane_id === member.incoming) {
        recordQueue(queues, member, agent);
        queueVehicles.add(agent.id);
      }
      return canApproach(agent, transition, front, distance);
    }, tolerance);
    for (const [movementId, candidates] of approaches) {
      const member = byMovement.get(movementId);
      const blockers = member.priorities.flatMap(({ movementId: priority, reason }) => (approaches.get(priority) ?? [])
        .filter(approach => approach.eta < member.group.gap).map(approach => ({ ...approach, movementId: priority, reason })))
        .sort((a, b) => a.eta - b.eta || compareIds(a.agentId, b.agentId));
      for (const candidate of candidates) decisions.set(candidate.agentId, { ...candidate, member, blockers, blocker: blockers[0] });
    }
    const byId = new Map(agents.map(agent => [agent.id, agent]));
    const waitingOrder = (a, b) => byId.get(a.agentId).tick - byId.get(b.agentId).tick || compareIds(a.agentId, b.agentId);
    const stationary = candidate => candidate.distance <= lineTolerance && byId.get(candidate.agentId).speed <= tolerance;
    for (const group of groups) {
      const { id, alternation } = group;
      if (!alternation || !active.has(id)) continue;
      const observed = queues.get(id);
      // Once established, a queue can crawl after a predecessor leaves without restarting the arbitration.
      alternation.engaged = observed !== undefined && competingQueues(observed, alternation.engaged ? 0 : alternation.minVehicles, byMovement);
      if (!alternation.engaged) continue;
      if (selectNativeReleases) {
        releases.set(id, null);
        continue;
      }
      const last = candidate => alternation.lastPass.get(candidate.member.approach) ?? -1;
      const eligible = group.movementIds.flatMap(movementId => approaches.get(movementId) ?? [])
        .filter(candidate => queueVehicles.has(candidate.agentId)).map(candidate => decisions.get(candidate.agentId));
      eligible.sort((a, b) => last(a) - last(b) || a.distance - b.distance || waitingOrder(a, b));
      releases.set(id, eligible[0] ?? null);
    }
    if (selectNativeReleases) {
      selectNativeReleases(decisions, releases, byId, stationary, queueVehicles);
      return { decisions, releases };
    }
    const stopped = [...decisions.values()].filter(stationary).sort(waitingOrder);
    const released = new Set();
    for (const head of stopped) {
      const { group } = head.member;
      if (releases.has(group.id) || released.has(group.id) || !cycleCanRelease(head, decisions, stationary)) continue;
      head.blocker = undefined;
      head.cycleBreak = true;
      released.add(group.id);
    }
    return { decisions, releases };
  }

  function pass(member, tick) {
    member.group.alternation?.lastPass.set(member.approach, tick);
  }

  // G27 1b C-MZ1 rev 5.1 D1 (world.fork()): the congestion-alternation memory of every group (engaged, the last pass tick per approach), as data. The
  // compiled groups are shared by a world and its forks; each world keeps its own copy and loads it before each of its steps (CorridorWorld #controlState).
  function exportState() {
    return groups.map(({ alternation }) => alternation && { engaged: alternation.engaged, lastPass: new Map(alternation.lastPass) });
  }
  function importState(state) {
    requireValid(Array.isArray(state) && state.length === groups.length, "Invalid unsignalized junction state");
    for (const [index, { alternation }] of groups.entries()) if (alternation) {
      alternation.engaged = state[index].engaged;
      alternation.lastPass.clear();
      for (const [approach, tick] of state[index].lastPass) alternation.lastPass.set(approach, tick);
    }
  }

  return { byMovement, activeAt, plan, pass, exportState, importState };
}

function compareIds(a, b) {
  return a < b ? -1 : Number(a > b);
}
