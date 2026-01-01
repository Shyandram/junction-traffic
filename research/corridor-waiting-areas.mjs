import { projectRoadsideStops, roadsideBody } from "./corridor-roadside-stops.mjs";
import { routePathsWithin } from "./corridor-movement-clearance.mjs";
import { compileWaitingTransfers } from "./corridor-waiting-transfer.mjs";
import { footprint, footprintsOverlap, sweptPlanarFootprints } from "./planar-footprints.mjs";
import { indexIds, isId, isVector, requireValid, waitingAreaChannels } from "./road-map.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";

const EPS = 1e-8;
const MAX_ALIGNMENT_SLOPE = 0.5;
const cross = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

function branchEnvelope(route, { length, width, height }) {
  const swept = sweptPlanarFootprints(route, { length_m: length, width_m: width });
  const spans = route.parts.flatMap(({ segment }) => segment.spans);
  const rectangles = spans.map((span, index) => {
    const z = span.start[2];
    const end = z + (span.end - span.offset) * span.direction[2];
    return { body: swept[index], base: Math.min(z, end), top: Math.max(z, end) + height };
  });
  // Enclose the changing heading at internal bends as well as straight translation.
  const diameter = Math.hypot(length, width);
  for (const [index, span] of spans.entries()) {
    const previous = spans[index - 1];
    if (previous && span.direction.some((value, axis) => Math.abs(value - previous.direction[axis]) > EPS)) {
      rectangles.push({ body: footprint({ position_m: span.start, yaw_rad: 0, length_m: diameter, width_m: diameter }),
        base: span.start[2], top: span.start[2] + height });
    }
  }
  return rectangles;
}

function prepareBranch(move, laneId, shape, { lanes, buildRoute }) {
  const { id, incoming_lane_id: incoming, outgoing_lane_id: outgoing } = move;
  const route = buildRoute([incoming, outgoing]);
  const lane = buildRoute([laneId]);
  const laneWidth = Math.max(shape.width, lanes.get(laneId).width_m ?? shape.width);
  const link = route.parts.find(row => row.segment.location.movement_id === id);
  return { laneId, id, route, lane: branchEnvelope(lane, { ...shape, width: laneWidth }),
    connector: link ? branchEnvelope({ parts: [{ ...link, offset: 0, end: link.segment.length }], length: link.segment.length }, shape) : [] };
}

function prepareBranches(area, context) {
  const paths = new Map();
  for (const stage of ["entry", "exit"]) {
    const move = context.movements.get(area[stage]);
    const laneId = stage === "entry" ? move.incoming_lane_id : move.outgoing_lane_id;
    paths.set(stage, prepareBranch(move, laneId, area, context));
  }
  return paths;
}

function requireClearBranchLanes(first, second, id) {
  const assertClear = (first, second, left, right) => {
    requireValid(!first.some(x => second.some(y => x.base < y.top - EPS && y.base < x.top - EPS && footprintsOverlap(x.body, y.body))),
      `Waiting area ${id} has unprotected paths ${left} and ${right}`);
  };
  assertClear(first.lane, second.lane, first.laneId, second.laneId);
  assertClear(first.lane, second.connector, first.laneId, second.id);
  assertClear(second.lane, first.connector, second.laneId, first.id);
}

function requireSeparatedBranches(a, b, id) {
  for (const [firstStage, first] of a) for (const [secondStage, second] of b) {
    if (firstStage === secondStage && first.laneId === second.laneId) continue;
    requireClearBranchLanes(first, second, id);
  }
}

function protectQueueFork(fork, id, context) {
  const { lanes, movements, profiles, permitted } = context;
  const links = new Map([...movements.values()].filter(move => move.incoming_lane_id === fork.id).map(move => [move.outgoing_lane_id, move]));
  const paths = fork.successors.flatMap(laneId => {
    const profilesOnLink = lanes.get(laneId).allowed_types.filter(type => fork.allowed_types.includes(type))
      .map(type => profiles.get(type)).filter(Boolean);
    if (!profilesOnLink.length) return [];
    const move = links.get(laneId);
    requireValid(move, `Waiting area ${id} queue fork requires an explicit connector to ${laneId}`);
    const shape = { length: Math.max(...profilesOnLink.map(body => body.length)), width: Math.max(...profilesOnLink.map(body => body.width)),
      height: Math.max(...profilesOnLink.map(body => body.height ?? 1.5)) };
    const path = prepareBranch(move, laneId, shape, context);
    requireValid(path.connector.length, `Waiting area ${id} queue fork connector ${move.id} requires a nonzero path`);
    if (!permitted.has(move.id)) permitted.set(move.id, { conflicts: new Set() });
    return [path];
  });
  // Treat the short shared stem and diverging connectors as one reservation until complete vehicle clearance.
  for (const [index, first] of paths.entries()) for (const second of paths.slice(index + 1)) {
    requireClearBranchLanes(first, second, id);
    permitted.get(first.id).conflicts.add(second.id);
    permitted.get(second.id).conflicts.add(first.id);
  }
}

function containInPolygon(polygon, level, id) {
  const error = `Expected a convex, level waiting area polygon: ${id}`;
  requireValid(Array.isArray(polygon) && polygon.length >= 3 && [...polygon].every(p => isVector(p) && Math.abs(p[2] - level) <= EPS), error);
  const edges = polygon.map((a, i) => [a, polygon[(i + 1) % polygon.length]]);
  const winding = Math.sign(edges.reduce((sum, [a, b]) => sum + cross(a, b, polygon[0]), 0));
  const contains = point => edges.every(([a, b]) => winding * cross(a, b, point) >= -EPS);
  requireValid(winding !== 0 && new Set(polygon.map(p => p.slice(0, 2).join(","))).size === polygon.length && polygon.every(contains), error);
  return contains;
}

function fitsChannel(area, type, profile) {
  return area.types.includes(type) && profile.length <= area.length && profile.width <= area.width &&
    (profile.height ?? 1.5) <= area.height && profile.gap <= area.gapLimit + EPS;
}

function requireIsolatedHoldingLane({ id, route, holding, entry, exit, activeSlots, length, width, height }, context) {
  const { map, lanes, movements, profiles, buildRoute } = context;
  const strip = (from, until, width_m) => {
    const actor = { id, ...poseAt(route, (from + until) / 2, 0), length_m: until - from, width_m, height_m: height };
    return [{ actor, ...roadsideBody(actor) }];
  };
  const full = strip(0, route.length, holding.width_m);
  const parked = strip(activeSlots.at(-1).station - length / 2, activeSlots[0].station + length / 2, width);
  const guard = (part, laneWidth, laneHeight, name, boxes = full) => {
    if (!part) return;
    requireValid(projectRoadsideStops({ parts: [part] }, boxes, laneWidth / 2, laneHeight).length === 0,
      `Waiting area ${id} overlaps ${name}`);
  };
  const dimensions = (types, width_m) => [Math.max(width_m ?? 0, ...types.map(type => profiles.get(type)?.width ?? 0)),
    Math.max(1.5, ...types.map(type => profiles.get(type)?.height ?? 1.5))];
  for (const lane of lanes.values()) {
    if (lane.id !== holding.id) guard(buildRoute([lane.id]).parts[0], ...dimensions(lane.allowed_types, lane.width_m), `lane ${lane.id}`);
    for (const next of lane.successors) {
      const part = buildRoute([lane.id, next]).parts.find(row => row.segment.location.lane_id === undefined);
      const movement = part?.segment.location.movement_id;
      const own = movement === entry || movement === exit;
      const destination = lanes.get(next);
      const types = lane.allowed_types.filter(type => destination.allowed_types.includes(type));
      const width = movements.get(movement)?.width_m ?? (lane.width_m === undefined || destination.width_m === undefined
        ? lane.width_m ?? destination.width_m : Math.min(lane.width_m, destination.width_m));
      guard(part, ...dimensions(types, width), `movement ${movement ?? `${lane.id} -> ${next}`}`, own ? parked : full);
    }
  }
  const paths = (map.crosswalks ?? []).map(row => ({ id: row.id, points: row.path_m, width: Math.max(0.5, row.pedestrian_flow?.width_m ?? 0) }));
  if (map.pedestrian_network) {
    const nodes = new Map(map.pedestrian_network.nodes.map(row => [row.id, row.position_m]));
    for (const link of map.pedestrian_network.links) if (link.crosswalk_id === undefined) {
      paths.push({ id: link.id, points: link.path_m ?? [nodes.get(link.from_node_id), nodes.get(link.to_node_id)], width: 0.5 });
    }
  }
  for (const { id, points, width } of paths) {
    const walk = compileRoutes({ lanes: [{ id, centerline_m: points, successors: [] }], movements: [] });
    guard(walk([id]).parts[0], width, 1.5, `pedestrian path ${id}`);
  }
}

function compileChannel(box, row, slotOffset, context) {
  const { lanes, movements, buildRoute, permitted, profiles, map } = context;
  const { id, entry_signal_group_id: entrySignal, exit_signal_group_id: exitSignal, allowed_types: types } = box;
  const { entry_movement_id: entry, exit_movement_id: exit, slot_centers_m: centers } = row;
  const channel = box.channels ? row.id : undefined;
  const entryMove = movements.get(entry), exitMove = movements.get(exit);
  const holding = lanes.get(entryMove?.outgoing_lane_id);
  const entryPermit = permitted.get(entry), exitPermit = permitted.get(exit);
  requireValid(holding && exitMove?.incoming_lane_id === holding.id && entryMove.incoming_lane_id !== holding.id &&
    exitMove.outgoing_lane_id !== holding.id && entrySignal !== exitSignal && entryPermit?.groupId === entrySignal && exitPermit?.groupId === exitSignal,
  `Invalid two-stage waiting area movements or signals: ${id}`);
  const dedicated = [...lanes.values()].filter(lane => lane.successors.includes(holding.id));
  requireValid(dedicated.length === 1 && dedicated[0].id === entryMove.incoming_lane_id && holding.successors.length === 1 &&
    holding.successors[0] === exitMove.outgoing_lane_id && holding.filtering === undefined && !(map.lane_change_zones ?? []).some(zone =>
      zone.source_lane_id === holding.id || zone.target_lane_id === holding.id), `Waiting area ${id} requires a dedicated holding lane`);
  requireValid(!(map.emergency_pullovers ?? []).some(row => row.refuge_lane_id === holding.id),
    `Waiting area ${id} cannot be an emergency refuge`);
  requireValid(!(map.emergency_passages ?? []).some(row => row.responder_lane_id === holding.id || row.adjacent_lane_id === holding.id),
    `Waiting area ${id} cannot double as a lateral emergency passage`);
  requireValid(Array.isArray(types) && types.length > 0 && new Set(types).size === types.length && [...types].every(type =>
    isId(type) && profiles.has(type) && holding.allowed_types.includes(type)) && holding.allowed_types.every(type => types.includes(type)),
  `Invalid waiting area vehicle types: ${id}`);
  requireValid(![entryPermit, exitPermit].some(permit => permit.allowConcurrentFollowers || permit.railCrossing || permit.singleLane ||
    permit.flashStopControl || permit.junction), `Conflicting control policy on waiting area ${id}`);

  const route = buildRoute([holding.id]);
  const spans = route.parts[0].segment.spans;
  const { start, direction } = spans[0];
  requireValid(Math.abs(direction[2]) <= EPS && spans.every(span => span.direction.every((value, axis) => Math.abs(value - direction[axis]) <= EPS)),
    `Expected a straight, level holding lane for waiting area ${id}`);
  const contains = containInPolygon(box.polygon_m, start[2], id);
  const bodies = types.map(type => profiles.get(type));
  const length = Math.max(...bodies.map(body => body.length)), width = Math.max(...bodies.map(body => body.width));
  const height = Math.max(...bodies.map(body => body.height ?? 1.5));
  const gap = Math.max(...bodies.map(body => body.gap));
  const lateral = [-direction[1], direction[0]];
  const pointAt = (station, offset) => start.map((value, axis) => axis === 2 ? value :
    value + station * direction[axis] + offset * lateral[axis]);
  const fitsRectangle = (station, offset, halfLength, halfWidth) =>
    [-1, 1].every(a => [-1, 1].every(b => contains(pointAt(station + a * halfLength, offset + b * halfWidth))));
  requireValid(Number.isFinite(holding.width_m) && holding.width_m >= width,
    `Holding lane is too narrow for waiting area ${id}`);
  requireValid(Array.isArray(centers) && centers.length > 0 && [...centers].every(isVector), `Missing numbered slots in waiting area ${id}`);
  const slots = centers.map((position_m, index) => {
    const slot = slotOffset + index;
    const delta = position_m.map((value, axis) => value - start[axis]);
    const station = delta[0] * direction[0] + delta[1] * direction[1];
    const offset = delta[0] * lateral[0] + delta[1] * lateral[1];
    const error = `Slot ${slot} must fit the vehicle inside waiting area ${id}`;
    requireValid(Math.abs(delta[2]) <= EPS && station > length / 2 + EPS && station < route.length - length / 2 - EPS &&
      fitsRectangle(station, offset, length / 2, width / 2), error);
    const result = { slot, station, position_m: [...position_m] };
    if (Math.abs(offset) <= EPS) return result;
    const radius = Math.hypot(length, width) / 2;
    const shiftStart = radius, shiftEnd = route.length - radius;
    const distance = Math.min(station - shiftStart, shiftEnd - station);
    // The quintic steering profile reaches its maximum slope at its midpoint.
    const slope = 1.875 * Math.abs(offset) / distance;
    requireValid(distance > EPS && slope <= MAX_ALIGNMENT_SLOPE, error);
    const halfWidth = Math.min(radius, width / 2 + length / 2 * Math.sin(Math.atan(slope)));
    requireValid(Math.abs(offset) + halfWidth <= holding.width_m / 2 + EPS &&
      [shiftStart, shiftEnd].every(s => [0, offset].every(t => fitsRectangle(s, t, radius, halfWidth))), error);
    return { ...result, alignment: { offset, start: shiftStart, end: shiftEnd, radius } };
  });
  const clearance = (a, b) => (a.alignment?.radius ?? length / 2) + (b.alignment?.radius ?? length / 2);
  requireValid(slots.every((slot, i) => i === 0 || slots[i - 1].station - slot.station >= clearance(slots[i - 1], slot) + gap - EPS),
    `Waiting area ${id} needs front-to-back slot order and vehicle clearance`);
  const capacity = row.capacity ?? slots.length;
  requireValid(Number.isSafeInteger(capacity) && capacity >= 1 && capacity <= slots.length, `Invalid waiting area capacity: ${id}`);
  const activeSlots = slots.slice(0, capacity);
  const gapLimit = activeSlots.slice(1).reduce((limit, slot, index) => Math.min(limit,
    activeSlots[index].station - slot.station - clearance(activeSlots[index], slot)), Infinity);
  const parkedWidth = width + 2 * Math.max(...activeSlots.map(slot => Math.abs(slot.alignment?.offset ?? 0)));
  requireIsolatedHoldingLane({ id, route, holding, entry, exit, activeSlots, length, width: parkedWidth, height }, context);

  return { id, channel, entry, exit, entrySignal, exitSignal, lane: holding.id, length, width, height, gapLimit, types, slots: activeSlots,
    requireNewExitGreen: box.require_new_exit_green === true };
}

export function compileWaitingAreas(map, buildRoute, permitted, profiles) {
  const rows = map.waiting_areas ?? [];
  indexIds(rows, "waiting area");
  if (!rows.length) return null;
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const movements = new Map(map.movements.map(move => [move.id, move]));
  const context = { lanes, movements, buildRoute, permitted, profiles, map };
  const groups = new Map(rows.map(box => {
    let offset = 0;
    const channels = waitingAreaChannels(box).map(row => {
      const channel = compileChannel(box, row, offset, context);
      offset += row.slot_centers_m.length;
      return channel;
    });
    return [box.id, channels];
  }));
  const channels = [...groups.values()].flat();
  const byLane = new Map(channels.map(area => [area.lane, area]));
  const byEntry = new Map(channels.map(area => [area.entry, area]));
  const byExit = new Map(channels.map(area => [area.exit, area]));
  const transfers = new Map();
  for (const box of rows) {
    if (box.in_box_transfer === undefined) continue;
    const group = groups.get(box.id);
    const compiled = compileWaitingTransfers(box, group, context, containInPolygon(box.polygon_m, group[0].slots[0].position_m[2], box.id));
    for (const transfer of compiled) {
      const source = transfer.source.area;
      if (!transfers.has(source)) transfers.set(source, []);
      transfers.get(source).push(transfer);
    }
  }
  const queueChoices = new Map();
  for (const { id, queue_choice_lane_id: forkId } of rows) {
    if (forkId === undefined) continue;
    const group = groups.get(id), fork = lanes.get(forkId);
    const branches = group.map(area => ({ area, approach: movements.get(area.entry).incoming_lane_id,
      outlet: movements.get(area.exit).outgoing_lane_id }));
    requireValid(fork && branches.length >= 2 && new Set(branches.map(row => row.approach)).size === branches.length &&
      branches.every(row => fork.successors.includes(row.approach)) && !queueChoices.has(forkId),
    `Waiting area ${id} queue choice requires a distinct common fork lane for its approaches`);
    protectQueueFork(fork, id, context);
    queueChoices.set(forkId, branches);
  }
  requireValid(byLane.size === channels.length && byEntry.size === channels.length && byExit.size === channels.length &&
    [...byEntry.keys()].every(id => !byExit.has(id)), "Waiting areas must use distinct holding lanes and controlled movements");
  // Separate stages as before. Only serialize same-stage channels whose vehicle envelopes can meet.
  const protect = (a, b) => {
    permitted.get(a).conflicts.add(b);
    permitted.get(b).conflicts.add(a);
  };
  for (const group of groups.values()) {
    for (const a of group) for (const b of group) protect(a.entry, b.exit);
    if (group.length < 2) continue;
    const paths = new Map(group.map(area => [area, prepareBranches(area, context)]));
    for (const [index, a] of group.entries()) for (const b of group.slice(index + 1)) {
      const first = paths.get(a), second = paths.get(b);
      requireSeparatedBranches(first, second, a.id);
      const width = (Math.hypot(a.length, a.width) + Math.hypot(b.length, b.width)) / 2;
      for (const stage of ["entry", "exit"]) {
        if (routePathsWithin(first.get(stage).route, second.get(stage).route, width, a.height, b.height)) protect(a[stage], b[stage]);
      }
    }
  }
  return { byLane, byEntry, byExit, queueChoices, transfers,
    incompatibleLanes(type, profile) {
      return channels.filter(area => !fitsChannel(area, type, profile)).map(area => area.lane);
    },
    supportsRoute(route, type, profile) {
      let previousExit = -Infinity;
      return route.laneIds.every((id, index) => {
        const area = byLane.get(id);
        if (!area) return true;
        const entry = route.transitions[index - 1], exit = route.transitions[index];
        if (entry?.movementId !== area.entry || exit?.movementId !== area.exit || entry.entry - previousExit < profile.length - EPS ||
          route.length - exit.entry < profile.length - EPS) return false;
        previousExit = exit.entry;
        return fitsChannel(area, type, profile);
      });
    },
    claims(agents) {
      const claims = new Map([...groups.keys()].map(id => [id, new Map()]));
      for (const { id, waitingArea } of agents) if (waitingArea) {
        const group = claims.get(waitingArea.area.id);
        group.set(waitingArea.slot.slot, { id, stage: waitingArea.stage });
        if (waitingArea.transfer) group.set(waitingArea.transfer.next.state.slot.slot, { id, stage: waitingArea.stage });
      }
      return claims;
    },
    observe(agents) {
      const claims = this.claims(agents);
      return Object.fromEntries([...groups].map(([id, group]) => {
        const slots = group.flatMap(area => area.slots.map(({ slot, position_m }) => {
          const owner = claims.get(id).get(slot);
          return { slot, position_m: [...position_m], agent_id: owner?.id ?? null, ...(owner && { stage: owner.stage }),
            ...(area.channel !== undefined && { channel_id: area.channel }) };
        }));
        return [id, { capacity: slots.length, slots }];
      }));
    },
  };
}

export function availableWaitingSlot(area, claims, agent) {
  if (agent.waitingArea) return undefined;
  // A rear occupant makes the empty positions ahead of it physically unreachable.
  const occupants = claims.get(area.id);
  const last = area.slots.findLastIndex(({ slot }) => occupants.has(slot));
  return area.slots[last + 1];
}

export function waitingAreaExtent(state, half) {
  return state?.slot.alignment?.radius ?? half;
}

export function waitingAreaPose(state, position, pose) {
  const alignment = state?.slot.alignment;
  if (!alignment) return pose;
  const { slot, center } = state;
  const station = position - center + slot.station;
  const { offset, start, end } = alignment;
  if (station <= start || station >= end) return pose;
  const approaching = station <= slot.station;
  const distance = approaching ? slot.station - start : end - slot.station;
  const fraction = (approaching ? station - start : end - station) / distance;
  const lateral = offset * fraction ** 3 * (10 - 15 * fraction + 6 * fraction ** 2);
  const slope = (approaching ? 1 : -1) * offset * 30 * (fraction * (1 - fraction)) ** 2 / distance;
  const [vx, vy] = pose.velocity_mps;
  const [x, y, z] = pose.position_m;
  return { ...pose, lateral_offset_m: lateral, yaw_rad: pose.yaw_rad + Math.atan(slope),
    position_m: [x - Math.sin(pose.yaw_rad) * lateral, y + Math.cos(pose.yaw_rad) * lateral, z],
    velocity_mps: [vx - vy * slope, vy + vx * slope, pose.velocity_mps[2]] };
}

/**
 * Task 7C, "off" only (the existing connector exclusion of waitingAreas, brought forward to step start): the waiting riders that must stay in their slot this step because a rider
 * whose exit connector conflicts with theirs (the compiled `conflicts`, close connectors only; distant connectors never conflict) is already on its way out (exit_approach or
 * leaving), or is also leaving this step and ranks ahead by `compare` (the one comparator of ruling 1b-AG, signed for this case by 1b-AO: earliest request tick, then lower id; never the processing order). Only riders eligible for release under the shared waitingAreaPlan conditions (the exit gate open and no pending next-green wait) can hold or be held by rank. Without
 * it the conflict is seen only when a rider's front reaches the exit line, too late to stop at capability. `exitOpen(agent)` is the rider's own exit gate at step start.
 */
export function waitingExitHolds(agents, conflictsOf, exitOpen, compare) {
  const held = new Set();
  const riders = agents.filter(agent => agent.waitingArea && ["waiting", "exit_approach", "leaving"].includes(agent.waitingArea.stage));
  const leaving = new Map(riders.filter(agent => agent.waitingArea.stage === "waiting").map(agent => [agent.id, exitOpen(agent)]));
  for (const rider of riders) {
    if (rider.waitingArea.stage !== "waiting" || !leaving.get(rider.id)) continue;
    const conflicts = conflictsOf(rider.waitingArea.area.exit);
    if (!conflicts?.size) continue;
    for (const other of riders) {
      if (other === rider || !conflicts.has(other.waitingArea.area.exit)) continue;
      if (other.waitingArea.stage !== "waiting" || (leaving.get(other.id) && compare(other, rider) < 0)) {
        held.add(rider.id);
        break;
      }
    }
  }
  return held;
}

/** A rider that must see a new exit green (requireNewExitGreen) and has not yet seen the signal leave green still waits: it is not eligible for release (shared with waitingExitHolds, ruling 1b-AO). */
export function waitsForNextGreen(state, signals) {
  return state.stage === "waiting" && state.area.requireNewExitGreen && !state.exitWasNonGreen && signals[state.area.exitSignal].state === "green";
}

export function waitingAreaPlan(controller, claims, agent, signals, exitGate) {
  const { route, position, profile } = agent;
  let state = agent.waitingArea;
  if (state) {
    if (state.stage === "entering") return { state, gap: Math.max(0, state.center - position), reason: "waiting_area_stop" };
    if (waitsForNextGreen(state, signals)) return { state, gap: 0, reason: "waiting_area_next_green" };
    if (state.stage === "waiting" && state.area.requireNewExitGreen && !state.exitWasNonGreen) state = { ...state, exitWasNonGreen: true };
    const gate = state.stage === "waiting" ? exitGate(state.exitLine) : null;
    return { state, gap: gate?.reason ? 0 : Infinity, reason: gate?.reason, gate };
  }
  const transition = route.transitions.find(row => row.entry + EPS >= position + profile.length / 2 && controller.byEntry.has(row.movementId));
  if (!transition) return null;
  const area = controller.byEntry.get(transition.movementId);
  const slot = availableWaitingSlot(area, claims, agent);
  if (!slot) return null;
  const exitLine = route.transitions.find(row => row.movementId === area.exit).entry;
  const center = transition.exit + slot.station;
  return { state: { area, slot, center, exitLine, entryLine: transition.entry, stage: "entering" },
    gap: Math.max(0, center - position), reason: "waiting_area_stop" };
}

export function waitingAreaEvent(type, agentId, { area, slot }, fields = {}) {
  return { type, agent_id: agentId, waiting_area_id: area.id, slot: slot.slot,
    ...(area.channel !== undefined && { channel_id: area.channel }), ...fields };
}

export function finishWaitingAreaStep(agent, plan, position, speed, claims, events) {
  if (!plan) return undefined;
  const half = agent.profile.length / 2;
  let state = plan.state;
  const { area, slot } = state;
  if (!agent.waitingArea) {
    if (position + half <= state.entryLine + EPS) return undefined;
    claims.get(area.id).set(slot.slot, { id: agent.id, stage: state.stage });
    events.push(waitingAreaEvent("box_reserved", agent.id, state, { movement_id: area.entry, signal_group_id: area.entrySignal }));
  }
  if (state.stage === "entering" && position >= state.center - EPS && speed === 0) {
    state = { ...state, stage: "waiting" };
    events.push(waitingAreaEvent("box_enter", agent.id, state));
  } else if (state.stage === "waiting" && position > state.center + EPS) state = { ...state, stage: "exit_approach" };
  if (state.stage === "exit_approach" && position + half > state.exitLine + EPS) {
    state = { ...state, stage: "leaving" };
    events.push(waitingAreaEvent("box_release", agent.id, state, { movement_id: area.exit, signal_group_id: area.exitSignal }));
  }
  if (state.stage === "leaving" && position - half >= state.exitLine - EPS) {
    events.push(waitingAreaEvent("box_clear", agent.id, state));
    return undefined;
  }
  return state;
}
