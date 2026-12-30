import { EMERGENCY_SIGNAL_SOURCE } from "./corridor-emergency-signal-plan.mjs";
import { compileReturnStationProjection } from "./corridor-physics-return.mjs";
import { indexIds, isId, isRecord, isVector, requireValid } from "./road-map.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";
import { compilePedestrianNetwork } from "./pedestrian-network.mjs";
import { ruleState } from "./signal-timeline.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";

const BODY_M = 0.5;
const LATERAL_GAP_M = 0.1;
const HALF_BODY_M = BODY_M / 2;
const PEDESTRIAN_HEIGHT_M = 1.5;
const POSITION_TOLERANCE_M = 1e-8;
const RETURN_POSITION_M = 0.15;
const RETURN_ANGLE_RAD = 0.08;

function compileConflictBands(rows = [], path, conflicts, id) {
  const error = `Invalid conflict band for crosswalk ${id}`;
  requireValid(Array.isArray(rows), error);
  if (!rows.length) return { whole: [...new Set(conflicts)], bands: [[], []] };
  requireValid(path.length === 2 && path[0][2] === path[1][2], error);
  const length = Math.hypot(path[1][0] - path[0][0], path[1][1] - path[0][1]);
  const byId = new Map();
  for (const row of rows) {
    const { movement_id: movement, start_s_m: start, end_s_m: end, yield_approach_m: yieldApproach = 0,
      yield_preview_s: preview = 0, yield_preview_stop_s: stopPreview = 0 } = row ?? {};
    requireValid(conflicts.includes(movement) && !byId.has(movement) && Number.isFinite(start) &&
      Number.isFinite(end) && start >= 0 && end > start && end <= length &&
      Number.isFinite(yieldApproach) && yieldApproach >= 0 && Number.isFinite(preview) && preview >= 0 &&
      Number.isFinite(stopPreview) && stopPreview >= 0 && stopPreview <= preview, error);
    byId.set(movement, { movement, start, end, yieldApproach, preview, stopPreview });
  }
  const forward = [...byId.values()];
  return { whole: [...new Set(conflicts)].filter(movement => !byId.has(movement)),
    bands: [forward, forward.map(band => ({ ...band, start: length - band.end, end: length - band.start }))] };
}

function intersectsBand(before, after, { start, end }) {
  return after + HALF_BODY_M > start + POSITION_TOLERANCE_M &&
    before - HALF_BODY_M < end - POSITION_TOLERANCE_M;
}

function protectBands(bands, before, after, blocked) {
  for (const band of bands) if (!band.whole && intersectsBand(before, after + band.yieldApproach, band)) blocked.add(band.movement);
}

// `shared` (P-Q4, "off" only): { explained: Set of movement ids, onShared(movement, walkerId) }. A walker and a committed vehicle that already share a band throw in
// pre-g27 (`shared` undefined). In "off" a co-occupancy that an already recorded pedestrian_crossing_overrun of that movement's vehicle explains does not throw: the walker
// keeps walking (ruling 1b-AL) and onShared records the co-occupancy (a collision of the vehicle and the person). Any other co-occupancy still throws.
// `pathHeld` ("off", review P C-1 variant): receives the movements of declared bands (joined with their vehicle path region) whose reserved vehicle's path the walker is
// still wholly outside, where pre-g27 would throw; the walker holds at the region's edge (C-AL1) instead of sharing the band, and does not lock that movement (C-AL2).
function bandLimit(bands, position, predicted, vehicleMovements, blocked, continuousMovements, shared, walkerId, pathHeld) {
  let limit = predicted;
  for (const band of bands) {
    if (!vehicleMovements.has(band.movement) || !intersectsBand(position, limit, band)) continue;
    // C-AL2 ("off"): a whole crosswalk's path region holds a walker outside a reserved vehicle's path; a walker already in it keeps walking, as before (1b-AI protects it)
    if (band.whole) {
      if (!intersectsBand(position, position, band)) limit = Math.max(position, band.start - HALF_BODY_M);
      continue;
    }
    if (shared?.explained.has(band.movement) && intersectsBand(position, position, band)) {
      // ruling 1b-AL: a walker already in the band is protected by 1b-AI, so it keeps walking and the vehicle yields (a held walker would wait for a car that waits for it).
      shared.onShared(band.movement, walkerId);
      if (continuousMovements.has(band.movement)) blocked.add(band.movement);
      continue;
    }
    // review P (C-1 variant, "off"): a walker in the declared band but wholly outside the reserved vehicle's path region (the vehicle committed while the walker, held by
    // its body, did not lock the movement) holds at the region's edge instead; a walker beyond the region walks on
    if (pathHeld && band.path && intersectsBand(position, position, band) &&
      (position <= band.path.entry + POSITION_TOLERANCE_M || position >= band.path.exit - POSITION_TOLERANCE_M)) {
      if (position <= band.path.entry + POSITION_TOLERANCE_M) {
        limit = Math.min(limit, Math.max(position, band.path.entry));
        pathHeld.add(band.movement);
      }
      continue;
    }
    requireValid(!intersectsBand(position, position, band), `Pedestrian and committed vehicle share band ${band.movement}`);
    if (continuousMovements.has(band.movement)) blocked.add(band.movement);
    limit = Math.max(position, band.start - HALF_BODY_M);
  }
  return limit;
}

function directedRoute(column, direction) {
  return direction === 1 ? column.forward : column.reverse;
}

function activeRoadsideRange(range, tick) {
  return range.clearTick === undefined || tick < range.clearTick;
}

function roadsideLimit(ranges, position, predicted, tick) {
  let limit = predicted;
  for (const range of ranges ?? []) {
    if (activeRoadsideRange(range, tick) && intersectsBand(position, limit, range)) {
      limit = Math.max(position, range.start - HALF_BODY_M);
    }
  }
  return limit;
}

function columnPaths(path, flow, id) {
  if (flow === undefined) return { paths: [path], spacing: Infinity };
  const error = `Invalid pedestrian flow for crosswalk ${id}`;
  requireValid(isRecord(flow), error);
  const { width_m: width, columns, following_gap_m: gap } = flow;
  requireValid(Number.isFinite(width) && Number.isSafeInteger(columns) && columns >= 1 &&
    columns <= 64 && width / columns >= BODY_M + LATERAL_GAP_M && Number.isFinite(gap) && gap >= 0, error);
  const [start, end] = path;
  requireValid(path.length === 2 && start[2] === end[2], `${error}: expected a straight level path`);
  const dx = end[0] - start[0], dy = end[1] - start[1];
  const length = Math.hypot(dx, dy);
  const paths = Array.from({ length: columns }, (_, index) => {
    const offset = (index + 0.5 - columns / 2) * width / columns;
    return path.map(([x, y, z]) => [x - dy / length * offset, y + dx / length * offset, z]);
  });
  return { paths, spacing: BODY_M + gap };
}

function compileCrosswalks(map) {
  requireValid(isRecord(map), "Expected a pedestrian crossing map");
  const rows = map.crosswalks === undefined ? [] : map.crosswalks;
  indexIds(rows, "crosswalk");
  const knownMovements = indexIds(map.movements, "movement");
  const knownSignals = indexIds(map.signal_groups, "signal group");
  const movementIds = new Set();
  const wholeMovementIds = new Set();
  const signalIds = new Set();
  const pseudoLanes = [];
  const crossings = new Map();
  for (const row of rows) {
    const { id, path_m: path, signal_group_id: signalId, conflict_movement_ids: conflicts } = row;
    const pathError = `Invalid path for crosswalk ${id}`;
    requireValid(Array.isArray(path) && path.length >= 2 && isVector(path[0]), pathError);
    for (let index = 1; index < path.length; index++) {
      requireValid(isVector(path[index]), pathError);
      const segment = Math.hypot(...path[index].map((value, axis) => value - path[index - 1][axis]));
      requireValid(Number.isFinite(segment) && segment > 0, pathError);
    }
    if (signalId != null) {
      requireValid(knownSignals.has(signalId), `Unknown signal ${signalId} for crosswalk ${id}`);
      signalIds.add(signalId);
    }
    requireValid(Array.isArray(conflicts), `Expected conflict movements for crosswalk ${id}`);
    for (const movement of conflicts) {
      requireValid(knownMovements.has(movement), `Unknown movement ${movement} for crosswalk ${id}`);
      movementIds.add(movement);
    }
    const { paths, spacing } = columnPaths(path, row.pedestrian_flow, id);
    const columns = paths.map((centerline, index) => {
      const forward = `forward:${index}:${id}`, reverse = `reverse:${index}:${id}`;
      pseudoLanes.push(
        { id: forward, centerline_m: centerline, successors: [] },
        { id: reverse, centerline_m: [...centerline].reverse(), successors: [] },
      );
      return { forward, reverse };
    });
    const protection = compileConflictBands(row.conflict_bands, path, conflicts, id);
    for (const movement of protection.whole) wholeMovementIds.add(movement);
    crossings.set(id, { signalId, ...protection, columns, spacing });
  }
  const buildRoute = compileRoutes({ lanes: pseudoLanes, movements: [] });
  for (const crossing of crossings.values()) {
    crossing.columns = crossing.columns.map(({ forward, reverse }) => ({
      forward: buildRoute([forward]), reverse: buildRoute([reverse]),
    }));
  }
  return { crossings, movementIds, wholeMovementIds, signalIds };
}

function crossingEvent(type, pedestrian, detail = {}) {
  return { type, agent_id: pedestrian.id, agent_type: "pedestrian", crosswalk_id: pedestrian.crosswalkId,
    ...(pedestrian.boundaryExternal && { boundary_external: true }), ...detail };
}

function nextWaitingIndex(state, signalState, tick, canEnterCrosswalk, allowRed) {
  const green = signalState === null || signalState === "green";
  if (!green && (!allowRed || signalState !== "red" || tick >= state.redUntil)) return -1;
  for (let index = state.head; index < state.queue.length; index++) {
    const waiting = state.queue[index];
    if ((green || waiting.redEntryUntil > tick) && canEnterCrosswalk(waiting)) return index;
  }
  return -1;
}

function recordRedConflictEntry(walker, bands, from, to, signalId, signalState, events) {
  if (!walker.reportRedConflict) return;
  const movement_ids = bands.filter(band => intersectsBand(from, to, band)).map(band => band.movement);
  if (!movement_ids.length) return;
  walker.reportRedConflict = false;
  events.push(crossingEvent("pedestrian_conflict_entry", walker.pedestrian, { signal_group_id: signalId,
    signal_state: signalState, movement_ids }));
}

function snapshot({ pedestrian, position, route, speed, roadsideWaiting, waitReason, refugeId }, refugeForLink) {
  const { id, crosswalkId } = pedestrian;
  const { position_m, yaw_rad, velocity_mps, lane_id } = poseAt(route, position, speed);
  const refuge = refugeId ?? refugeForLink?.(lane_id);
  return {
    id, source_track_id: id, type: "pedestrian", valid: true, length_m: BODY_M, width_m: BODY_M,
    position_m, yaw_rad, velocity_mps, ...(crosswalkId === undefined ? { walk_link_id: lane_id } : { crosswalk_id: crosswalkId }),
    ...(refuge && { refuge_id: refuge }), ...(pedestrian.boundaryExternal && { boundary_external: true }),
    ...((roadsideWaiting || waitReason) && { wait_reason: roadsideWaiting ? "roadside_stop" : waitReason }),
  };
}

function stepDistance(pedestrian, dt, pace) {
  if (!pace) return pedestrian.speed * dt;
  return Math.max(0, Math.min(pedestrian.speed, pace.requested_speed_cap_mps) * dt - pace.distance_m);
}

// Ruling 1b-AL ("off" only, `gapAccepts` defined): a walker that is not a red-light runner and that FIRST tries to enter a conflict band waits at the band edge if an
// approaching vehicle, which has not reserved the movement, cannot stop before the walker's body. A walker already in the band is not judged again (ruling 1b-AI protects it).
// C-AL1/C-AL2: in "off" the band is the declared band joined with the movement's vehicle path region on this walker route (`pathBands`), so the edge is the last pose whose body
// is wholly outside both, and the judged body is the walker's next-step body when that body is in the vehicle path (otherwise a body inside the path region).
// Review P (x 59.9, C-AL1): a walker already in the declared band whose body is still wholly outside the movement's vehicle path region is judged again when its step
// would put its body into that region, and a refused step holds at the region's edge (`path.entry`).
function gapLimit(bands, from, limit, vehicleMovements, gapAccepts, walker) {
  let result = limit;
  walker.gapHeld = undefined;
  for (const band of bands) {
    if (vehicleMovements.has(band.movement)) continue;
    const entersPath = band.path !== undefined && intersectsBand(from, from, band) && from <= band.path.entry && result > band.path.entry;
    if (!entersPath && (intersectsBand(from, from, band) || !intersectsBand(from, result, band))) continue;
    const { pedestrian, route } = walker;
    if (!gapAccepts(band.movement, snapshot({ pedestrian, position: judgedPosition(band, result), route, speed: 0 }))) {
      result = entersPath ? Math.max(from, band.path.entry) : Math.max(from, band.start - HALF_BODY_M);
      (walker.gapHeld ??= new Set()).add(band.movement);
    }
  }
  return result;
}

// the walker position whose body is judged: the next-step pose when its body is in the movement's vehicle path, else a pose inside the path region, else (no path region on
// this route) the declared band's middle, as before
function judgedPosition(band, position) {
  if (!band.path) return (band.start + band.end) / 2;
  return position > band.path.entry && position < band.path.exit ? position : band.path.inside;
}

// C-AL1, C-AL2 ("off"): the body-centre stations of `route` at which a walker's body touches each movement's vehicle path (`pathHits(actor)`: the movements whose vehicle path the
// body touches). Sampled every half body (a region a body can touch is longer than a body, so no region is missed) and bisected at both edges: `entry` is the last pose before
// the region whose body is wholly outside the path, `exit` the first after it, `inside` a sampled pose in it.
function pathRegions(route, movements, pathHits) {
  const at = position => pathHits(snapshot({ pedestrian: { id: "path-probe" }, position, route, speed: 0 }));
  const samples = [];
  for (let index = 0; index * HALF_BODY_M < route.length; index++) samples.push(index * HALF_BODY_M);
  samples.push(route.length);
  const hits = samples.map(at);
  const regions = new Map();
  for (const movement of movements) {
    const inside = samples.flatMap((position, index) => hits[index].has(movement) ? [index] : []);
    if (!inside.length) continue;
    const edge = (touching, clear) => {
      for (let iteration = 0; iteration < 40; iteration++) {
        const middle = (touching + clear) / 2;
        if (at(middle).has(movement)) touching = middle;
        else clear = middle;
      }
      return clear;
    };
    const first = inside[0], last = inside.at(-1);
    regions.set(movement, { entry: first === 0 ? -Infinity : edge(samples[first], samples[first - 1]),
      exit: last === samples.length - 1 ? Infinity : edge(samples[last], samples[last + 1]), inside: samples[inside[inside.length >> 1]] });
  }
  return regions;
}

// C-AK1 ("off"): a walker does not step into a vehicle body already on its way (the vehicles' step-start footprints). It stops at the last pose of its step whose body touches
// none (11 samples like the contact sweep, then bisection); a walker whose body already touches one holds.
function touchesVehicle(vehicleBodies, walker, position) {
  const body = snapshot({ ...walker, position, speed: 0 });
  const shape = footprint(body);
  return vehicleBodies.some(vehicle => Math.abs(vehicle.z - body.position_m[2]) < PEDESTRIAN_HEIGHT_M && footprintsOverlap(shape, vehicle.body));
}

function vehicleBodyLimit(vehicleBodies, walker, from, to) {
  if (!vehicleBodies?.length || !(to > from)) return to;
  const touches = position => touchesVehicle(vehicleBodies, walker, position);
  if (touches(from)) return from;
  const steps = 10;
  let hit = -1;
  for (let index = 1; index <= steps; index++) if (touches(from + (to - from) * index / steps)) { hit = index; break; }
  if (hit < 0) return to;
  let low = from + (to - from) * (hit - 1) / steps, high = from + (to - from) * hit / steps;
  for (let iteration = 0; iteration < 40; iteration++) {
    const middle = (low + high) / 2;
    if (touches(middle)) high = middle;
    else low = middle;
  }
  return low;
}

function advanceColumn(column, crossing, dt, vehicleMovements, blocked, continuousMovements, events, tick, roadsideByRoute, signalState,
  finishedCrossings, paceById, shared, gapAccepts, bandsOf, vehicleBodies) {
  const { spacing } = crossing;
  let leaderPosition = null;
  let cleared = 0;
  for (const walker of column) {
    const { pedestrian, route } = walker;
    const limit = leaderPosition === null ? route.length : leaderPosition - spacing;
    const from = walker.position;
    const declared = crossing.bands[pedestrian.direction === 1 ? 0 : 1];
    const bands = bandsOf ? bandsOf(crossing, route, pedestrian.direction) : declared;
    const pace = paceById?.get(pedestrian.id);
    const predicted = from + Math.min(stepDistance(pedestrian, dt, pace), Math.max(0, limit - from));
    const roadside = roadsideLimit(roadsideByRoute.get(route), from, predicted, tick);
    const pathHeld = vehicleBodies ? new Set() : undefined;
    const held = bandLimit(bands, from, roadside, vehicleMovements, blocked, continuousMovements, shared, pedestrian.id, pathHeld);
    if (walker.runner) walker.gapHeld = undefined; // a runner is not gap-judged; only the C-1 hold below marks it, for this tick
    const gapped = gapAccepts && !walker.runner ? gapLimit(bands, from, held, vehicleMovements, gapAccepts, walker) : held;
    walker.position = gapped;
    if (vehicleBodies) {
      walker.position = vehicleBodyLimit(vehicleBodies, walker, from, gapped);
      walker.stepFrom = from;
      // review P C-1: a step into a band the walker is not in, whose crossing a vehicle body blocks (the step-start footprints, judged up to the pose where the body has
      // left the band), holds at that band's edge (the C-AL1 boundary): the walker does not enter the band and, held outside the path because entry is unsafe (like a
      // gap hold, C-AL2), does not lock its movement beside a car that waits for it. The step is cut whenever it is (C-AK1); the band edge holds it before the band.
      for (const band of bands) {
        if (intersectsBand(from, from, band) || !intersectsBand(from, gapped, band)) continue;
        const across = band.end + HALF_BODY_M;
        if (vehicleBodyLimit(vehicleBodies, walker, from, Math.max(gapped, across)) >= Math.max(gapped, across)) continue;
        walker.position = Math.min(walker.position, Math.max(from, band.start - HALF_BODY_M));
        (walker.gapHeld ??= new Set()).add(band.movement);
      }
      walker.stepTo = walker.position;
    }
    // Review P (C-1 variant): a walker whose step a vehicle body cuts never locks that vehicle's movement. A band of a movement on the remaining route of a body that
    // cuts the step (each body alone: the step ends before `gapped`), whose path region the walker's post-step body is outside, is not protected by this walker; it is
    // marked held for that movement, like a gap hold (C-AL2).
    let unlocked;
    if (pathHeld?.size) for (const band of bands) if (pathHeld.has(band.movement)) {
      (unlocked ??= new Set()).add(band);
      (walker.gapHeld ??= new Set()).add(band.movement);
    }
    if (vehicleBodies && walker.position < gapped) {
      const holders = vehicleBodies.filter(vehicle => vehicle.movements && vehicleBodyLimit([vehicle], walker, from, gapped) < gapped);
      for (const band of bands) {
        if (band.path && walker.position > band.path.entry + POSITION_TOLERANCE_M && walker.position < band.path.exit - POSITION_TOLERANCE_M) continue;
        if (!holders.some(vehicle => vehicle.movements.has(band.movement))) continue;
        (unlocked ??= new Set()).add(band);
        (walker.gapHeld ??= new Set()).add(band.movement);
      }
    }
    protectBands(unlocked ? bands.filter(band => !unlocked.has(band)) : bands, from, walker.position, blocked);
    recordRedConflictEntry(walker, declared, from, walker.position, crossing.signalId, signalState, events);
    walker.roadsideWaiting = roadside < predicted && roadside <= from + POSITION_TOLERANCE_M;
    if (pace) pace.distance_m += walker.position - from;
    walker.speed = pace || Number.isFinite(spacing) || declared.length || roadside < predicted || walker.position !== roadside
      ? (walker.position - from) / dt : pedestrian.speed;
    leaderPosition = walker.position;
    if (walker.position >= route.length - Number.EPSILON * route.length * 8) {
      cleared++;
      if (pedestrian.trip) {
        events.push(crossingEvent("pedestrian_crosswalk_exit", pedestrian));
      } else events.push(crossingEvent("despawn", pedestrian, { reason: "crosswalk_cleared", ...(pedestrian.boundaryExternal && {
        direction: pedestrian.direction, position_m: poseAt(route, route.length, 0).position_m,
      }) }));
      if (pedestrian.trip || pedestrian.destinationRefuge !== undefined) finishedCrossings.push(pedestrian);
    }
  }
  if (cleared) column.splice(0, cleared);
}

const LOAD_WALKERS = Symbol("walker world fork load"); // the fork's loader (not part of the public api)

export function compileCorridorCrossings(map, requests = [], duration, walkClearance = new Set()) {
  requireValid(Number.isSafeInteger(duration) && duration > 0, "Invalid corridor duration for crossings");
  const { crossings, movementIds, wholeMovementIds, signalIds } = compileCrosswalks(map);
  const previewEnabled = [...crossings.values()].some(crossing => crossing.bands[0].some(band => band.preview > 0));
  indexIds(requests, "pedestrian request");
  const network = map.pedestrian_network === undefined ? null : compilePedestrianNetwork(map.pedestrian_network, map.crosswalks);
  const itinerarySchedule = [];
  const schedule = [];
  for (const { id, crosswalk_id: crosswalkId, origin_node_id: from, destination_node_id: to, tick, speed_mps: speed,
    direction, red_entry_until_tick: redEntryUntil } of requests) {
    requireValid(Number.isSafeInteger(tick) && tick >= 1 && tick <= duration, `Invalid tick for pedestrian ${id}`);
    requireValid(Number.isFinite(speed) && speed > 0, `Invalid speed for pedestrian ${id}`);
    if (from !== undefined || to !== undefined) {
      requireValid(network && crosswalkId === undefined && direction === undefined && redEntryUntil === undefined,
        `Invalid sidewalk trip for pedestrian ${id}`);
      const route = network.findRoute(from, to);
      requireValid(route, `No pedestrian route from ${from} to ${to} for ${id}`);
      itinerarySchedule.push({ id, tick, speed, stages: route.stages });
      continue;
    }
    const crossing = crossings.get(crosswalkId);
    requireValid(crossing, `Unknown crosswalk ${crosswalkId} for pedestrian ${id}`);
    requireValid(direction === undefined || direction === 1 || direction === -1, `Invalid direction for pedestrian ${id}`);
    requireValid(redEntryUntil === undefined || (crossing.signalId != null && Number.isSafeInteger(redEntryUntil) &&
      redEntryUntil > tick && redEntryUntil <= duration + 1), `Invalid red entry window for pedestrian ${id}`);
    schedule.push({ id, crosswalkId, tick, speed, direction: direction ?? 1, redEntryUntil,
      ...network?.refugesForCrosswalk(crosswalkId, direction ?? 1) });
  }
  schedule.sort((a, b) => a.tick - b.tick);
  itinerarySchedule.sort((a, b) => a.tick - b.tick);
  const routes = new Set(itinerarySchedule.flatMap(row => row.stages.flatMap(stage => stage.route ? [stage.route] : [])));
  for (const crossing of crossings.values()) {
    for (const { forward, reverse } of crossing.columns) {
      routes.add(forward);
      routes.add(reverse);
    }
  }

  // `pathHits` ("off" only): actor -> the movement ids whose vehicle path the actor's body touches (C-AL1, C-AL2)
  function createWorld(continuousMovements = new Set(), roadsideRangesFor, legacy = true, pathHits) {
    requireValid(roadsideRangesFor === undefined || typeof roadsideRangesFor === "function", "Invalid crossing roadside projection");
    requireValid(pathHits === undefined || !legacy && typeof pathHits === "function", "Invalid crossing vehicle path projection");
    // C-AL1, C-AL2 ("off"): per walker route, each declared band joined with its movement's vehicle path region, and a path-region band for each whole-crosswalk movement
    const effectiveBands = new Map();
    const bandsOf = pathHits && ((crossing, route, direction) => {
      let bands = effectiveBands.get(route);
      if (bands) return bands;
      const declared = crossing.bands[direction === 1 ? 0 : 1];
      const regions = pathRegions(route, [...declared.map(band => band.movement), ...crossing.whole], pathHits);
      const region = movement => {
        const path = regions.get(movement);
        return path && { path, start: path.entry + HALF_BODY_M, end: path.exit - HALF_BODY_M };
      };
      bands = [...declared.map(band => {
        const joined = region(band.movement);
        return joined ? { ...band, start: Math.min(band.start, joined.start), end: Math.max(band.end, joined.end), path: joined.path } : band;
      }), ...crossing.whole.flatMap(movement => {
        const joined = region(movement);
        return joined ? [{ movement, ...joined, yieldApproach: 0, preview: 0, stopPreview: 0, whole: true }] : [];
      })];
      effectiveBands.set(route, bands);
      return bands;
    });
    function compileRanges(project, initial = new Map()) {
      if (!project) return initial;
      const indexed = new Map(initial);
      for (const route of routes) {
        const ranges = project(route, { halfWidth: HALF_BODY_M, height: PEDESTRIAN_HEIGHT_M });
        requireValid(Array.isArray(ranges) && ranges.every(range => isRecord(range) && isId(range.actorId) &&
          Number.isFinite(range.start) && range.start >= 0 && Number.isFinite(range.end) &&
          range.end > range.start && range.end <= route.length + POSITION_TOLERANCE_M &&
          (range.clearTick === undefined || Number.isSafeInteger(range.clearTick) && range.clearTick > 0)),
        "Invalid roadside range for pedestrian route");
        if (ranges.length) indexed.set(route, [...(initial.get(route) ?? []), ...ranges]);
      }
      return indexed;
    }
    const fixedRoadside = compileRanges(roadsideRangesFor);
    let roadsideByRoute = fixedRoadside;
    const setDisabledRanges = project => { roadsideByRoute = compileRanges(project, fixedRoadside); };
    function entryOpen(column, direction, tick) {
      return !roadsideByRoute.get(directedRoute(column, direction))?.some(range =>
        activeRoadsideRange(range, tick) && intersectsBand(0, 0, range));
    }
    const stateById = new Map([...crossings].map(([id, crossing]) => [id, {
      queue: [], head: 0, redUntil: 0, columns: crossing.columns.map(() => []),
    }]));
    const relevant = new Set();
    let cursor = 0;
    let lastTick = 0;
    let pending = 0;
    let itineraryCursor = 0;
    const itineraryPending = new Map(), sidewalkActive = new Map(), curbWait = new Map();
    const sidewalkWaiting = new Map();
    const suspended = new Map();
    const refugeByPedestrian = new Map();
    const refugeCounts = new Map();

    function hasRefugeSpace(id, refuge) {
      return refuge === undefined || refugeByPedestrian.get(id) === refuge ||
        (refugeCounts.get(refuge) ?? 0) < network.refugeCapacities.get(refuge);
    }

    function canEnterCrosswalk({ id, entryRefuge, destinationRefuge }) {
      return hasRefugeSpace(id, entryRefuge) && hasRefugeSpace(id, destinationRefuge);
    }

    function reserveRefuge(id, refuge) {
      const before = refugeByPedestrian.get(id);
      if (before === refuge) return;
      if (before !== undefined) refugeCounts.set(before, refugeCounts.get(before) - 1);
      if (refuge === undefined) {
        refugeByPedestrian.delete(id);
      } else {
        refugeByPedestrian.set(id, refuge);
        refugeCounts.set(refuge, (refugeCounts.get(refuge) ?? 0) + 1);
      }
    }

    function routeForStage(stage) {
      return stage.route ?? directedRoute(crossings.get(stage.crosswalkId).columns[0], stage.direction);
    }

    function beginStage(trip, events, paceById) {
      const pedestrian = trip.request;
      const { id } = pedestrian;
      const stage = pedestrian.stages[trip.next];
      if (stage && !hasRefugeSpace(id, stage.entryRefuge)) {
        sidewalkWaiting.set(id, { pedestrian: { id, crosswalkId: stage.crosswalkId }, trip, route: routeForStage(stage),
          position: 0, speed: 0, waitReason: "refuge_full", waitingRefugeId: stage.entryRefuge });
        return;
      }
      sidewalkWaiting.delete(id);
      trip.next++;
      if (!stage) {
        reserveRefuge(id);
        events.push({ type: "despawn", agent_id: id, agent_type: "pedestrian", reason: "route_completed" });
      } else if (stage.route) {
        reserveRefuge(id, stage.entryRefuge);
        const speed = Math.min(pedestrian.speed, paceById?.get(id)?.requested_speed_cap_mps ?? Infinity);
        sidewalkActive.set(id, { pedestrian, trip, route: stage.route, position: 0, speed });
      } else {
        const { crosswalkId, direction, entryRefuge, refugeId, destinationRefuge } = stage;
        if (entryRefuge !== undefined) reserveRefuge(id, entryRefuge);
        const waiting = { id, speed: pedestrian.speed, crosswalkId, direction, trip, destinationRefuge };
        stateById.get(crosswalkId).queue.push(waiting);
        relevant.add(crosswalkId);
        const route = routeForStage(stage);
        curbWait.set(id, { pedestrian: waiting, route, position: 0, speed: 0, waitReason: "crosswalk_entry", refugeId });
      }
    }

    function stepSidewalks(tick, dt, events, paceById) {
      for (const walker of sidewalkWaiting.values()) beginStage(walker.trip, events, paceById);
      for (const walker of sidewalkActive.values()) {
        const { pedestrian, trip, route, position } = walker;
        const pace = paceById?.get(pedestrian.id);
        const predicted = Math.min(route.length, position + stepDistance(pedestrian, dt, pace));
        walker.position = roadsideLimit(roadsideByRoute.get(route), position, predicted, tick);
        if (pace) pace.distance_m += walker.position - position;
        walker.speed = (walker.position - position) / dt;
        walker.roadsideWaiting = walker.position < predicted && walker.speed === 0;
        if (walker.position >= route.length - POSITION_TOLERANCE_M) {
          sidewalkActive.delete(pedestrian.id);
          beginStage(trip, events, paceById);
        }
      }
      while (itinerarySchedule[itineraryCursor]?.tick === tick) {
        const pedestrian = itinerarySchedule[itineraryCursor++];
        itineraryPending.set(pedestrian.id, pedestrian);
        events.push({ type: "pedestrian_requested", agent_id: pedestrian.id, agent_type: "pedestrian" });
      }
      for (const pedestrian of itineraryPending.values()) {
        const { id, stages: [first] } = pedestrian;
        const route = routeForStage(first);
        if (!hasRefugeSpace(id, first.entryRefuge)) continue;
        if (roadsideByRoute.get(route)?.some(range => activeRoadsideRange(range, tick) && intersectsBand(0, 0, range))) continue;
        itineraryPending.delete(id);
        reserveRefuge(id, first.entryRefuge);
        events.push({ type: "spawn", agent_id: id, agent_type: "pedestrian" });
        beginStage({ request: pedestrian, next: 0 }, events, paceById);
      }
    }

    function prepareBoundaryArrivals(rows) {
      return rows.map(({ id, crosswalk_id: crosswalkId, direction, speed_mps: speed }) => {
        requireValid(crossings.has(crosswalkId), `Unknown crosswalk ${crosswalkId} for pedestrian ${id}`);
        return { id, crosswalkId, direction, speed, boundaryExternal: true, ...network?.refugesForCrosswalk(crosswalkId, direction) };
      });
    }

    function step({ tick, dt, signals, vehicleMovements, events, paceById, boundaryArrivals = [], overrunMovements, vehiclesOf, gapAccepts, vehicleBodies }) {
      // P-Q4 ("off"): a co-occupancy explained by a recorded pedestrian_crossing_overrun does not throw; the walker holds. The collision itself is recorded by the world
      // (ruling 1b-AK: the car-person contact, an incident), not here.
      const shared = legacy || !overrunMovements ? undefined : { explained: overrunMovements, onShared: () => {} };
      requireValid(tick === lastTick + 1 && tick <= duration, "Expected next pedestrian crossing tick");
      requireValid(Number.isFinite(dt) && dt > 0, "Invalid pedestrian crossing step duration");
      requireValid(vehicleMovements instanceof Set && Array.isArray(events), "Invalid crossing reservations or events");
      function enqueue(pedestrian) {
        const state = stateById.get(pedestrian.crosswalkId);
        state.queue.push(pedestrian);
        if (pedestrian.redEntryUntil !== undefined) state.redUntil = Math.max(state.redUntil, pedestrian.redEntryUntil);
        relevant.add(pedestrian.crosswalkId);
        pending++;
        events.push(crossingEvent("pedestrian_requested", pedestrian));
      }
      while (schedule[cursor]?.tick === tick) enqueue(schedule[cursor++]);
      for (const pedestrian of boundaryArrivals) enqueue(pedestrian);

      const blocked = new Set();
      const finishedCrossings = [];
      const mayEnter = paceById ? waiting => paceById.get(waiting.id)?.requested_speed_cap_mps !== 0 && canEnterCrosswalk(waiting)
        : canEnterCrosswalk;
      for (const id of relevant) {
        const crossing = crossings.get(id);
        const state = stateById.get(id);
        const signal = signals?.[crossing.signalId];
        // A walk group's clearance (cyclic v2, shown "yellow") admits nobody, exactly as the red it replaces did (as in world.cpp).
        const signalState = crossing.signalId == null ? null : signal?.state === "yellow" && walkClearance.has(crossing.signalId) ? "red" :
          ruleState(signal?.state ?? "unknown");
        const allowRed = signal?.source !== EMERGENCY_SIGNAL_SOURCE;
        let waitingIndex = nextWaitingIndex(state, signalState, tick, mayEnter, allowRed);
        let waiting = state.queue[waitingIndex];
        const mayStart = waiting &&
          (!roadsideByRoute.size || crossing.columns.some(column => entryOpen(column, waiting.direction, tick)));
        const occupied = state.columns.some(column => column.length);
        // C-AL2 ("off"): a walker that waits outside a whole crosswalk's vehicle path because entry is unsafe does not lock that movement (decided after the walkers move)
        const deferWhole = Boolean(bandsOf && gapAccepts && !legacy && crossing.whole.length);
        const present = deferWhole ? state.columns.flat() : [];
        if ((occupied || mayStart) && !deferWhole) {
          for (const movement of crossing.whole) blocked.add(movement);
        }
        // A column occupied at the start of the step cannot reverse direction mid-step.
        const oldDirections = state.columns.map(column => column[0]?.pedestrian.direction ?? 0);
        for (const column of state.columns) {
          advanceColumn(column, crossing, dt, vehicleMovements, blocked, continuousMovements, events, tick, roadsideByRoute, signalState,
            finishedCrossings, paceById, shared, legacy ? undefined : gapAccepts, legacy ? undefined : bandsOf, legacy ? undefined : vehicleBodies);
        }
        let admitted = 0;
        if (mayStart && !crossing.whole.some(movement => vehicleMovements.has(movement))) {
          while (waiting) {
            const { direction } = waiting;
            const bands = crossing.bands[direction === 1 ? 0 : 1];
            const usable = (column, index) => (oldDirections[index] === 0 ||
              (oldDirections[index] === direction && (column.at(-1)?.position ?? -1) >= crossing.spacing)) &&
              entryOpen(crossing.columns[index], direction, tick);
            const selected = direction === 1 ? state.columns.findIndex(usable) : state.columns.findLastIndex(usable);
            if (selected < 0) break;
            const route = directedRoute(crossing.columns[selected], direction);
            const entryBands = bandsOf && !legacy ? bandsOf(crossing, route, direction) : bands;
            const occupiedEntry = entryBands.filter(band => !band.whole && intersectsBand(0, 0, band) && vehicleMovements.has(band.movement));
            for (const { movement } of occupiedEntry) if (continuousMovements.has(movement)) blocked.add(movement);
            if (occupiedEntry.length) break;
            // review P C-1 ("off"): a walker whose start pose touches a vehicle body is not admitted (it waits at the curb and locks nothing)
            if (!legacy && vehicleBodies?.length && touchesVehicle(vehicleBodies, { pedestrian: waiting, route }, 0)) break;
            // ruling 1b-AL: a walker that starts inside a conflict band (a band at the crosswalk's first end) is judged at its start, unless it is a red-light runner;
            // C-AL1, C-AL2: the band joined with the vehicle path region, and a whole crosswalk whose start pose is already in a vehicle path
            if (gapAccepts && !legacy && signalState !== "red") {
              const refused = entryBands.filter(band => intersectsBand(0, 0, band) && !vehicleMovements.has(band.movement) &&
                !gapAccepts(band.movement, snapshot({ pedestrian: waiting, position: judgedPosition(band, 0), route, speed: 0 })));
              if (refused.length) break;
            }
            const pace = paceById?.get(waiting.id);
            const walker = { pedestrian: waiting, position: 0, route: directedRoute(crossing.columns[selected], direction),
              speed: Number.isFinite(crossing.spacing) || bands.length ? 0 :
                Math.min(waiting.speed, pace?.requested_speed_cap_mps ?? Infinity),
              ...(signalState === "red" && !legacy && { runner: true }), ...(signalState === "red" && bands.length && { reportRedConflict: true }) };
            state.columns[selected].push(walker);
            admitted++;
            protectBands(entryBands, 0, 0, blocked);
            oldDirections[selected] = direction;
            if (waitingIndex === state.head) state.head++;
            else state.queue.splice(waitingIndex, 1);
            reserveRefuge(waiting.id, waiting.destinationRefuge);
            if (waiting.trip) {
              curbWait.delete(waiting.id);
              events.push(crossingEvent("pedestrian_crosswalk_enter", waiting));
            } else {
              pending--;
              events.push(crossingEvent("spawn", waiting));
            }
            if (signalState === "red") {
              events.push(crossingEvent("pedestrian_signal_violation", waiting, { signal_group_id: crossing.signalId, signal_state: signalState }));
              recordRedConflictEntry(walker, bands, 0, 0, crossing.signalId, signalState, events);
            }
            waitingIndex = nextWaitingIndex(state, signalState, tick, mayEnter, allowRed);
            waiting = state.queue[waitingIndex];
          }
          if (state.head === state.queue.length) {
            state.queue = [];
            state.head = 0;
            state.redUntil = 0;
          }
        }
        // C-AL2, ruling C-AL3 (option A): in the deferred mode an admitted walker locks a whole movement anywhere on the crosswalk, unless it is held outside that movement's
        // path because entry is unsafe (the gap judgement, or the C-1 vehicle-body hold); a walker admitted this tick locks them all. A pending request, not yet admitted
        // (refused at its start pose, or waiting for any other reason), does not lock.
        if (deferWhole) for (const movement of crossing.whole) {
          if (present.some(walker => !walker.gapHeld?.has(movement)) || admitted) blocked.add(movement);
        }
        if (state.head === state.queue.length && state.columns.every(column => !column.length)) relevant.delete(id);
      }
      if (itinerarySchedule.length) stepSidewalks(tick, dt, events, paceById);
      for (const { id, trip } of finishedCrossings) {
        if (trip) beginStage(trip, events, paceById);
        else reserveRefuge(id);
      }
      lastTick = tick;
      return blocked;
    }

    function approachForecast(dt) {
      const forecast = new Map();
      for (const id of relevant) {
        const crossing = crossings.get(id);
        for (const column of stateById.get(id).columns) for (const { pedestrian, position, speed } of column) {
          if (speed <= POSITION_TOLERANCE_M) continue;
          for (const band of crossing.bands[pedestrian.direction === 1 ? 0 : 1]) {
            const distance = band.start - HALF_BODY_M - position;
            if (!band.preview || distance <= POSITION_TOLERANCE_M) continue;
            const begins = Math.max(0, distance - band.yieldApproach) / speed + dt;
            if (begins > band.preview) continue;
            const clears = (band.end + HALF_BODY_M - position) / speed + dt;
            if (!forecast.has(band.movement)) forecast.set(band.movement, []);
            forecast.get(band.movement).push({ begins, clears, stopPreview: band.stopPreview });
          }
        }
      }
      return forecast;
    }

    function policyInputs() {
      const participants = [];
      function add({ pedestrian, trip = pedestrian.trip, route, position }, stage) {
        const crossing = crossings.get(pedestrian.crosswalkId);
        const next = trip?.request.stages[trip.next];
        const signal = (crossing ?? crossings.get(next?.crosswalkId))?.signalId;
        participants.push({ agent_id: pedestrian.id, type: "pedestrian", stage,
          nominal_speed_mps: pedestrian.speed ?? trip.request.speed, stage_s_m: position,
          remaining_stage_m: Math.max(0, route.length - position),
          ...(crossing && { crosswalk_id: pedestrian.crosswalkId }),
          ...(next?.crosswalkId && { next_crosswalk_id: next.crosswalkId }),
          ...(signal != null && { signal_group_id: signal }),
        });
      }
      for (const id of relevant) {
        for (const column of stateById.get(id).columns) for (const walker of column) add(walker, "crossing");
      }
      for (const walker of sidewalkActive.values()) add(walker, "sidewalk");
      for (const walker of sidewalkWaiting.values()) add(walker, "refuge_wait");
      for (const walker of curbWait.values()) add(walker, "curb");
      return participants;
    }

    function observe() {
      const agents = [];
      const occupancy = new Map();
      for (const [refuge_id, capacity] of network?.refugeCapacities ?? []) {
        occupancy.set(refuge_id, { refuge_id, capacity, reserved: refugeCounts.get(refuge_id) ?? 0,
          reserved_agent_ids: [], approaching_agent_ids: [], waiting_agent_ids: [] });
      }
      for (const [id, refuge] of refugeByPedestrian) occupancy.get(refuge).reserved_agent_ids.push(id);
      function publish(walker, refugeForLink, waitingRefuge, crossingDestination) {
        const actor = snapshot(walker, refugeForLink);
        const reserved = refugeByPedestrian.get(actor.id);
        if (reserved !== undefined) {
          actor.reserved_refuge_id = reserved;
          if (reserved === crossingDestination) occupancy.get(reserved).approaching_agent_ids.push(actor.id);
        }
        if (waitingRefuge !== undefined) {
          actor.waiting_refuge_id = waitingRefuge;
          occupancy.get(waitingRefuge).waiting_agent_ids.push(actor.id);
        }
        agents.push(actor);
      }
      for (const id of relevant) {
        for (const column of stateById.get(id).columns) {
          for (const walker of column) publish(walker, undefined, undefined, walker.pedestrian.destinationRefuge);
        }
      }
      for (const walker of sidewalkActive.values()) publish(walker, network.refugeForLink);
      for (const walker of sidewalkWaiting.values()) publish(walker, undefined, walker.waitingRefugeId);
      for (const walker of curbWait.values()) {
        const { id, destinationRefuge } = walker.pedestrian;
        if (hasRefugeSpace(id, destinationRefuge)) publish(walker);
        else publish({ ...walker, waitReason: "refuge_full" }, undefined, destinationRefuge);
      }
      const refugeOccupancy = [...occupancy.values()];
      for (const row of refugeOccupancy) {
        row.reserved_agent_ids.sort();
        row.approaching_agent_ids.sort();
        row.waiting_agent_ids.sort();
      }
      return { agents, pending: pending + itineraryPending.size,
        ...(refugeOccupancy.length && { refuge_occupancy: refugeOccupancy }) };
    }
    function takeOver(ids) {
      if (!ids.size) return;
      const canceled = new Set();
      for (const id of ids) {
        reserveRefuge(id);
        itineraryPending.delete(id);
        sidewalkActive.delete(id);
        sidewalkWaiting.delete(id);
        const waiting = curbWait.get(id);
        if (!waiting) continue;
        curbWait.delete(id);
        canceled.add(waiting.pedestrian.crosswalkId);
      }
      for (const id of canceled) {
        const state = stateById.get(id);
        state.queue = state.queue.slice(state.head).filter(row => !ids.has(row.id));
        state.head = 0;
      }
      for (const crossing of relevant) {
        const state = stateById.get(crossing);
        state.columns = state.columns.map((column, columnIndex) => column.filter(walker => {
          const { id, boundaryExternal } = walker.pedestrian;
          if (!ids.has(id)) return true;
          if (boundaryExternal) suspended.set(id, { walker, columnIndex });
          return false;
        }));
      }
    }

    function prepareReturn(actor) {
      const saved = suspended.get(actor.id);
      requireValid(saved && saved.walker.pedestrian.crosswalkId === actor.crosswalk_id,
        `Pedestrian has no suspended crossing: ${actor.id}`);
      const { route } = saved.walker;
      const [projection] = compileReturnStationProjection(route)([actor.position_m]);
      const position = projection?.s_m;
      requireValid(Number.isFinite(position) && position < route.length - POSITION_TOLERANCE_M,
        `Pedestrian return requires a position on the original crossing: ${actor.id}`);
      const pose = poseAt(route, position, 0, true);
      const yaw = actor.yaw_rad - pose.yaw_rad;
      requireValid(Math.hypot(...pose.position_m.map((value, axis) => value - actor.position_m[axis])) <= RETURN_POSITION_M &&
        Math.abs(Math.atan2(Math.sin(yaw), Math.cos(yaw))) <= RETURN_ANGLE_RAD &&
        Math.abs(actor.pitch_rad - pose.pitch_rad) <= RETURN_ANGLE_RAD && Math.abs(actor.roll_rad) <= RETURN_ANGLE_RAD,
      `Pedestrian return requires an upright pose aligned with the original crossing: ${actor.id}`);
      return { ...saved, position, pose };
    }

    function resume({ walker, columnIndex, position, pose }, { tick, vehicleMovements, events }) {
      const { pedestrian, route } = walker;
      const { id, crosswalkId, direction, destinationRefuge } = pedestrian;
      const crossing = crossings.get(crosswalkId);
      const column = stateById.get(crosswalkId).columns[columnIndex];
      const facing = crossing.bands[direction === 1 ? 0 : 1];
      let reason;
      if (crossing.whole.some(move => vehicleMovements.has(move)) ||
          facing.some(band => vehicleMovements.has(band.movement) && intersectsBand(position, position, band))) reason = "committed_vehicle";
      else if (column.some(other => other.pedestrian.direction !== direction ||
          Math.abs(other.position - position) < crossing.spacing - POSITION_TOLERANCE_M)) reason = "crosswalk_column";
      else if (!hasRefugeSpace(id, destinationRefuge)) reason = "destination_refuge_full";
      else if (roadsideByRoute.get(route)?.some(range => range.actorId !== id &&
          activeRoadsideRange(range, tick) && intersectsBand(position, position, range))) reason = "obstruction";
      if (reason) {
        events.push(crossingEvent("pedestrian_physics_return_deferred", pedestrian, { reason }));
        return false;
      }
      const index = column.findIndex(other => other.position <= position);
      column.splice(index < 0 ? column.length : index, 0, { ...walker, position, speed: 0, roadsideWaiting: false });
      reserveRefuge(id, destinationRefuge);
      relevant.add(crosswalkId);
      suspended.delete(id);
      events.push(crossingEvent("pedestrian_physics_return", pedestrian, { position_m: pose.position_m }));
      return true;
    }
    function occupiedCrosswalks() {
      return new Set([...relevant].filter(id => stateById.get(id).columns.some(column => column.length)));
    }
    // 1b-AJ: the walkers on a crosswalk that started against a red signal (a scheduled red-light runner)
    function redRunnerIds() {
      const ids = new Set();
      // M-7: the persistent `runner` flag (a walker that started against a red signal), the same definition as ruling 1b-AL's exemption
      for (const id of relevant) for (const column of stateById.get(id).columns) for (const walker of column) if (walker.runner) ids.add(walker.pedestrian.id);
      return ids;
    }
    // C-AK1 ("off"): a walker in a confirmed contact stops at `fraction` of this tick's step (its first pose that does not overlap the vehicle). The fraction is of the
    // whole step (`stepTo`), so a second contact in the same tick does not compound it. Review P M-a: the walkers behind it in its column are clamped to the column spacing.
    function stopWalker(id, fraction) {
      for (const crosswalk of relevant) {
        const { spacing } = crossings.get(crosswalk);
        for (const column of stateById.get(crosswalk).columns) {
          const index = column.findIndex(walker => walker.pedestrian.id === id && walker.stepFrom !== undefined);
          if (index < 0) continue;
          const walker = column[index];
          walker.position = Math.min(walker.position, walker.stepFrom + (walker.stepTo - walker.stepFrom) * fraction);
          walker.speed = 0;
          let leader = walker.position;
          for (const follower of column.slice(index + 1)) {
            if (Number.isFinite(spacing) && follower.stepFrom !== undefined && follower.position > leader - spacing) {
              follower.position = Math.max(follower.stepFrom, leader - spacing);
              follower.speed = 0;
            }
            leader = follower.position;
          }
        }
      }
    }
    /**
     * G27 1b C-MZ1 rev 5.1 D1 (the whole-world fork): an independent walker world with a copy of every mutable value of this closure, taken between two
     * steps. `register(root)` marks the compiled, never-mutated objects as shared (crosswalks with their directed routes, the scheduled requests, the
     * sidewalk routes, the pedestrian network); `copy(value)` is the world's identity-preserving copy (a walker's `pedestrian` stays the queue entry it is).
     * `effectiveBands` is a pure memo by route and starts empty. A roadside projection set by the physics feed (setDisabledRanges) is not carried: the world
     * refuses the fork while physical actors exist, and this checks it.
     */
    function fork({ copy, register }) {
      requireValid(roadsideByRoute === fixedRoadside, "Walker fork with physics-projected roadside ranges (physical actors are not covered)");
      register({ crossings, schedule, itinerarySchedule, routes, network, fixedRoadside, continuousMovements });
      const state = copy({ stateById, relevant, cursor, lastTick, pending, itineraryCursor, itineraryPending, sidewalkActive, curbWait, sidewalkWaiting,
        suspended, refugeByPedestrian, refugeCounts });
      const next = createWorld(continuousMovements, roadsideRangesFor, legacy, pathHits);
      next[LOAD_WALKERS](state);
      return next;
    }
    function load(state) {
      ({ cursor, lastTick, pending, itineraryCursor } = state);
      const refill = (target, source) => { target.clear(); for (const entry of source) target instanceof Map ? target.set(...entry) : target.add(entry); };
      refill(stateById, state.stateById);
      refill(relevant, state.relevant);
      refill(itineraryPending, state.itineraryPending);
      refill(sidewalkActive, state.sidewalkActive);
      refill(curbWait, state.curbWait);
      refill(sidewalkWaiting, state.sidewalkWaiting);
      refill(suspended, state.suspended);
      refill(refugeByPedestrian, state.refugeByPedestrian);
      refill(refugeCounts, state.refugeCounts);
    }

    return { fork, [LOAD_WALKERS]: load, step, observe, policyInputs, approachForecast: previewEnabled ? approachForecast : undefined,
      occupiedCrosswalks, redRunnerIds, stopWalker, setDisabledRanges, takeOver, prepareBoundaryArrivals, prepareReturn, resume,
      discardSuspended: ids => { for (const id of ids) suspended.delete(id); } };
  }

  return { hasWalkers: crossings.size > 0 || itinerarySchedule.length > 0 || (network?.refugeCapacities.size ?? 0) > 0, movementIds, signalIds,
    localizedMovementIds: new Set([...movementIds].filter(id => !wholeMovementIds.has(id))), createWorld };
}
