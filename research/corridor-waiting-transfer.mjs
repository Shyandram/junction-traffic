import { projectRoadsideStops, roadsideBody } from "./corridor-roadside-stops.mjs";
import { appendRoadOccupancy } from "./corridor-native-occupancy.mjs";
import { footprintsOverlap } from "./planar-footprints.mjs";
import { isRecord, requireValid } from "./road-map.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";

const EPS = 1e-8;
const MAX_SPEED_MPS = 1.2;
const ease = u => u ** 3 * (10 + u * (-15 + 6 * u));
const easeRate = u => 30 * (u * (1 - u)) ** 2;

function outsidePathsClear(envelope, holding, context, id) {
  const { lanes, map, buildRoute, movements, profiles } = context;
  const widths = (types, width) => [Math.max(width ?? 0, ...types.map(type => profiles.get(type)?.width ?? 0)),
    Math.max(1.5, ...types.map(type => profiles.get(type)?.height ?? 1.5))];
  const guard = (route, [width, height], label) => {
    requireValid(projectRoadsideStops(route, [envelope], width / 2, height).length === 0,
      `Waiting area ${id} transfer overlaps ${label}`);
  };
  for (const lane of lanes.values()) {
    if (!holding.has(lane.id)) guard(buildRoute([lane.id]), widths(lane.allowed_types, lane.width_m), `lane ${lane.id}`);
    for (const targetId of lane.successors) {
      const route = buildRoute([lane.id, targetId]);
      const connector = route.parts.find(part => part.segment.location.lane_id === undefined);
      if (!connector) continue;
      const target = lanes.get(targetId);
      const types = lane.allowed_types.filter(type => target.allowed_types.includes(type));
      const movement = movements.get(connector.segment.location.movement_id);
      const width = movement?.width_m ?? Math.min(lane.width_m ?? Infinity, target.width_m ?? Infinity);
      guard({ parts: [connector] }, widths(types, Number.isFinite(width) ? width : 0), `connector ${movement?.id ?? targetId}`);
    }
  }
  const paths = (map.crosswalks ?? []).map(row => ({ id: row.id, points: row.path_m, width: Math.max(0.5, row.pedestrian_flow?.width_m ?? 0) }));
  if (map.pedestrian_network) {
    const nodes = new Map(map.pedestrian_network.nodes.map(row => [row.id, row.position_m]));
    for (const row of map.pedestrian_network.links) if (row.crosswalk_id === undefined) {
      paths.push({ id: row.id, points: row.path_m ?? [nodes.get(row.from_node_id), nodes.get(row.to_node_id)], width: 0.5 });
    }
  }
  for (const { id: pathId, points, width } of paths) {
    const route = compileRoutes({ lanes: [{ id: pathId, centerline_m: points, successors: [] }], movements: [] })([pathId]);
    guard(route, [width, 1.5], `pedestrian path ${pathId}`);
  }
  requireValid(!(map.path_conflicts ?? []).some(row => row.paths.some(path => path.some(part => holding.has(part.lane_id)))),
    `Waiting area ${id} transfer cannot share a holding lane with an external path reservation`);
}

function compileSlotTransfer(box, from, target, sourceSlot, targetSlot, context, contains) {
  const { buildRoute, movements } = context;
  const [a, b] = [from, target].map(row => buildRoute([row.lane]).parts[0].segment);
  const start = sourceSlot.position_m, end = targetSlot.position_m;
  const forward = a.spans[0].direction, lateralAxis = [-forward[1], forward[0]];
  const delta = end.map((value, axis) => value - start[axis]);
  const along = delta[0] * forward[0] + delta[1] * forward[1];
  const across = delta[0] * lateralAxis[0] + delta[1] * lateralAxis[1];
  if (Math.abs(delta[2]) >= EPS || !b.spans[0].direction.every((value, axis) => Math.abs(value - forward[axis]) < EPS) ||
      along <= EPS || along < Math.abs(across) - EPS || Math.abs(across) <= EPS) return null;
  const radius = Math.max(Math.hypot(from.length, from.width), Math.hypot(target.length, target.width)) / 2;
  const point = (station, offset) => [
    start[0] + forward[0] * station + lateralAxis[0] * offset,
    start[1] + forward[1] * station + lateralAxis[1] * offset, start[2],
  ];
  requireValid([-radius, along + radius].every(y => [Math.min(0, across) - radius, Math.max(0, across) + radius]
    .every(x => contains(point(y, x)))), `Waiting area ${box.id} transfer footprint does not fit inside the box`);
  const actor = { id: box.id, position_m: point(along / 2, across / 2),
    yaw_rad: Math.atan2(forward[1], forward[0]), length_m: along + 2 * radius, width_m: Math.abs(across) + 2 * radius,
    height_m: Math.max(from.height, target.height) };
  const envelope = { actor, ...roadsideBody(actor) };
  outsidePathsClear(envelope, new Set([from.lane, target.lane]), context, box.id);
  const branch = (area, slot) => {
    const approach = movements.get(area.entry).incoming_lane_id;
    const outlet = movements.get(area.exit).outgoing_lane_id;
    return { area, slot, approach, outlet, parts: buildRoute([area.lane, outlet]).parts.slice(1) };
  };
  return { source: branch(from, sourceSlot), target: branch(target, targetSlot), segments: [a, b], along, across, envelope, forward, lateralAxis, start,
    duration: 1.875 * Math.hypot(along, 1.875 * across) / MAX_SPEED_MPS };
}

export function compileWaitingTransfers(box, group, context, contains) {
  const settings = Array.isArray(box.in_box_transfer) ? box.in_box_transfer : [box.in_box_transfer];
  requireValid(settings.length > 0, `Waiting area ${box.id} needs a directed in-box transfer`);
  const links = new Set(), result = [];
  for (const setting of settings) {
    requireValid(isRecord(setting) && Object.keys(setting).length === 2 && typeof setting.from_channel_id === "string" &&
      typeof setting.to_channel_id === "string", `Waiting area ${box.id} needs a directed in-box transfer`);
    const from = group.find(row => row.channel === setting.from_channel_id);
    const target = group.find(row => row.channel === setting.to_channel_id);
    requireValid(from && target && from !== target, `Waiting area ${box.id} transfer requires two distinct rows`);
    const link = JSON.stringify([from.channel, target.channel]);
    requireValid(!links.has(link), `Waiting area ${box.id} has a duplicated in-box transfer link`);
    links.add(link);
    const paths = from.slots.flatMap(sourceSlot => target.slots.map(targetSlot =>
      compileSlotTransfer(box, from, target, sourceSlot, targetSlot, context, contains)).filter(Boolean));
    requireValid(paths.length > 0, `Waiting area ${box.id} transfer needs a forward slot in a parallel level row`);
    result.push(...paths);
  }
  return result;
}

function overlapsEnvelope(envelope, other) {
  return envelope.base < other.top - EPS && other.base < envelope.top - EPS && footprintsOverlap(envelope.body, other.body);
}

function hitsEnvelope({ envelope }, obstacles, agent, tick) {
  return obstacles.some(row => row.actor.id !== agent.id && (row.clearTick === undefined || row.clearTick > tick) &&
    (row.footprints ?? [row]).some(other => overlapsEnvelope(envelope, other)));
}

function hitsResident({ source, target, envelope, forward }, agents, current) {
  return agents.some(agent => {
    const state = agent.waitingArea;
    if (agent.id === current.id || !state || (state.area !== source.area && state.area !== target.area)) return false;
    if (state.stage !== "waiting" || agent.speed !== 0 || Math.abs(agent.position - state.center) > EPS) return true;
    return overlapsEnvelope(envelope, roadsideBody({ id: agent.id, position_m: state.slot.position_m,
      yaw_rad: Math.atan2(forward[1], forward[0]), length_m: agent.profile.length, width_m: agent.profile.width,
      height_m: agent.profile.height }));
  });
}

function branchBlocked(branch, motion) {
  return motion.traffic.closed.has(branch.outlet) || branch.parts.some(({ segment }) => motion.occupied.get(segment)?.length);
}

function alternative(agent, transfer, scenario, closed) {
  const { target } = transfer;
  const { waitingAreas, network, buildRoute, canClearMergeOutlet, mergeGuard, pathConflicts } = scenario;
  const { route, type, profile } = agent;
  const index = route.laneIds.indexOf(transfer.source.approach);
  if (index <= 0) return null;
  const prefix = [...route.laneIds.slice(0, index), target.approach, target.area.lane];
  if (!network.allowsRoute(prefix, type)) return null;
  const excludedLanes = new Set([...prefix, ...closed, ...waitingAreas.incompatibleLanes(type, profile)]);
  const tail = network.findRoute(target.outlet, route.laneIds.at(-1), type, { prefixLanes: prefix, excludedLanes });
  if (!tail) return null;
  const ids = [...prefix, ...tail];
  if (new Set(ids).size !== ids.length || !network.allowsRoute(ids, type)) return null;
  const next = buildRoute(ids);
  if (!waitingAreas.supportsRoute(next, type, profile) || !canClearMergeOutlet(next, profile) ||
    mergeGuard?.canReroute(agent, next) === false) return null;
  const enter = next.transitions[index], exit = next.transitions[index + 1];
  const slot = target.slot, center = enter.exit + slot.station;
  const half = profile.length / 2;
  if (pathConflicts && [agent, { ...agent, route: next, position: center }].some(row =>
    pathConflicts.protectsPlacement(row, row.position - half, row.position + half))) return null;
  return { route: next, state: { area: target.area, slot, center, entryLine: enter.entry, exitLine: exit.entry, stage: "waiting" } };
}

function eventFor(type, agent, { source, target }) {
  return { type, agent_id: agent.id, waiting_area_id: source.area.id, channel_id: source.area.channel, slot: source.slot.slot,
    target_channel_id: target.area.channel, target_slot: target.slot.slot };
}

export function planWaitingTransfers(agents, scenario, motion, obstacles, events) {
  const transfers = motion.waitingAreas?.transfers;
  if (!transfers?.size) return agents;
  const reservedBoxes = new Set(agents.filter(agent => agent.waitingArea?.transfer).map(agent => agent.waitingArea.area.id));
  const earliest = (a, b) => (a.originalRequestTick ?? a.tick) - (b.originalRequestTick ?? b.tick) ||
    (a.id < b.id ? -1 : Number(a.id > b.id));
  const candidates = agents.filter(agent => {
    const state = agent.waitingArea;
    return transfers.has(state?.area) && !state.transfer && state.stage === "waiting" && agent.speed === 0 &&
      Math.abs(agent.position - state.center) <= EPS && !agent.parking && !agent.transit && !agent.vehicleFailure &&
      !agent.roadIncidentIds?.length && !agent.boundaryExternal && !agent.laneChange && !agent.requiredTransfer &&
      !agent.emergencyLateral && !agent.offset_m && !agent.redEntry && !agent.yellowEntry && !agent.yellowBehavior;
  }).sort(earliest);
  const updates = new Map();
  for (const agent of candidates) {
    const state = agent.waitingArea;
    if (reservedBoxes.has(state.area.id)) continue;
    const claims = motion.waitingAreaClaims.get(state.area.id);
    if (state.area.slots.find(slot => claims.has(slot.slot)) !== state.slot) continue;
    for (const transfer of transfers.get(state.area)) {
      const { source, target, segments } = transfer;
      const last = target.area.slots.findLastIndex(slot => claims.has(slot.slot));
      if (source.slot !== state.slot || target.area.slots[last + 1] !== target.slot ||
          !branchBlocked(source, motion) || branchBlocked(target, motion) ||
          segments.some(segment => motion.traffic.closed.has(segment.location.lane_id)) ||
          hitsEnvelope(transfer, obstacles, agent, motion.tick) || hitsResident(transfer, agents, agent)) continue;
      const next = alternative(agent, transfer, scenario, motion.traffic.closed);
      if (!next) continue;
      claims.set(next.state.slot.slot, { id: agent.id, stage: "transferring" });
      reservedBoxes.add(state.area.id);
      events.push(eventFor("box_transfer_start", agent, transfer));
      updates.set(agent.id, { ...agent, waitingArea: { ...state, stage: "transferring", transfer: { spec: transfer, next, elapsed: 0, clockRate: 0 } } });
      break;
    }
  }
  return updates.size ? agents.map(agent => updates.get(agent.id) ?? agent) : agents;
}

export function reserveWaitingTransfer(occupied, agent) {
  const transfer = agent.waitingArea?.transfer;
  if (!transfer) return false;
  for (const segment of transfer.spec.segments) {
    appendRoadOccupancy(occupied, segment, { id: agent.id, from: 0, until: segment.length, speed_mps: 0,
      braking_mps2: agent.profile.braking, gap_m: agent.profile.gap });
  }
  return true;
}

export function waitingTransferPose(state, pose) {
  if (!state?.transfer) return pose;
  const { spec, elapsed, clockRate } = state.transfer;
  const { start, along, across, duration, forward, lateralAxis } = spec;
  const ratio = elapsed / duration;
  const u = ease(ratio), rate = clockRate * easeRate(ratio) / duration;
  const lateral = across * ease(u);
  const lateralRate = across * easeRate(u);
  const position_m = [0, 1].map(axis => start[axis] + along * u * forward[axis] + lateral * lateralAxis[axis]);
  const tangent = [0, 1].map(axis => along * forward[axis] + lateralRate * lateralAxis[axis]);
  return { ...pose, position_m: [...position_m, start[2]], yaw_rad: Math.atan2(tangent[1], tangent[0]),
    velocity_mps: [...tangent.map(value => value * rate), 0] };
}

// `capability` (Task 7D, resolution 6, census table 3 rows 3.2 and 3.3): the vehicle's braking capability in "off"; undefined under "pre-g27".
// In "off" the clock rate falls by at most capability·dt / MAX_SPEED_MPS per tick, so a block or a zero cap (an incident or a failure) is a
// target the transfer brakes to at capability, not an instant stop. Under "pre-g27" the clock rate is the target, as before.
export function advanceWaitingTransfer(agent, motion, obstacles, events, cap, capability = undefined) {
  const { waitingArea: state } = agent;
  const transfer = state?.transfer;
  if (!transfer) return undefined;
  const { spec, next } = transfer;
  const blocked = spec.segments.some(segment => motion.traffic.closed.has(segment.location.lane_id)) ||
    hitsEnvelope(spec, obstacles, agent, motion.tick);
  const target = blocked ? 0 : Math.min(1, cap / MAX_SPEED_MPS);
  const clockRate = capability === undefined ? target : Math.max(target, transfer.clockRate - capability * motion.dt / MAX_SPEED_MPS);
  const elapsed = Math.min(spec.duration, transfer.elapsed + clockRate * motion.dt);
  if (elapsed >= spec.duration - EPS) {
    events.push(eventFor("box_transfer_end", agent, spec));
    return { ...agent, route: next.route, position: next.state.center, speed: 0, wait: "waiting_area_stop", waitingArea: next.state };
  }
  const waitingArea = { ...state, transfer: { ...transfer, elapsed, clockRate } };
  const pose = waitingTransferPose(waitingArea, poseAt(agent.route, agent.position, 0));
  return { ...agent, speed: Math.hypot(...pose.velocity_mps), wait: blocked ? "waiting_area_transfer_blocked" : null, waitingArea };
}
