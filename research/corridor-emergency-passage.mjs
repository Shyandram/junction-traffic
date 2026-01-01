import { clippedSegmentInterval } from "./corridor-weather.mjs";
import { compileEmergencyCurve, compileParallelEmergencyCurve, compileSurveyedEmergencyCurve } from "./corridor-emergency-curve.mjs";
import { appendRoadOccupancy } from "./corridor-native-occupancy.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { indexIds, isRecord, isVector, requireValid } from "./road-map.mjs";
import { poseAt, routePartAt } from "./route-geometry.mjs";

const EPS = 1e-8;
const ALIGNMENT_TOLERANCE_M = 0.05;
const DECK_CLEARANCE_M = 4;
const DECK_BAND = { min_m: [-Infinity, -Infinity, -DECK_CLEARANCE_M], max_m: [Infinity, Infinity, DECK_CLEARANCE_M] };
const PEDESTRIAN_WIDTH_M = 0.5;
const DEFAULTS = {
  lateral_speed_mps: 0.8,
  lateral_clearance_m: 0.2,
  edge_clearance_m: 0.1,
  yield_speed_mps: 2.5,
  pass_speed_mps: 7,
};

const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const difference = (a, b) => a.map((value, i) => value - b[i]);
const sameHeading = (a, b) => a.every((value, i) => Math.abs(value - b[i]) <= EPS);

function straightBand(route, start, end, axis) {
  return start >= -EPS && end <= route.length + EPS && route.parts[0].segment.spans.every(span =>
    span.end <= start + EPS || span.offset >= end - EPS || sameHeading(span.direction, axis));
}

function adjacentBand(source, adjacent, axis) {
  const origin = poseAt(source.route, source.start, 0).position_m;
  const headingLength = Math.hypot(axis[0], axis[1]);
  const normal = [-axis[1] / headingLength, axis[0] / headingLength, 0];
  for (const span of adjacent.route.parts[0].segment.spans) {
    if (!sameHeading(span.direction, axis)) continue;
    const delta = difference(origin, span.start);
    const along = dot(delta, axis);
    const start = span.offset + along;
    if (start < span.offset - EPS || start > span.end + EPS) continue;
    const end = start + source.end - source.start;
    if (!straightBand(adjacent.route, start, end, axis)) continue;
    const across = -dot(delta, normal);
    const separation = (source.width + adjacent.width) / 2;
    // Corresponding stations must describe one shared cross-section even on a grade.
    if (Math.abs(delta[2] - along * axis[2]) > ALIGNMENT_TOLERANCE_M ||
        Math.abs(Math.abs(across) - separation) > ALIGNMENT_TOLERANCE_M) continue;
    return { ...adjacent, start, end, stationShift: start - source.start, across };
  }
}

function laneGeometry(id, lanes, buildRoute) {
  const { width_m: width } = lanes.get(id) ?? {};
  if (!Number.isFinite(width) || width <= 0) return;
  const route = buildRoute([id]);
  return { id, width, route, segment: route.parts[0].segment };
}

function compileLayout(row, lanes, buildRoute) {
  const { id, mode, responder_lane_id, adjacent_lane_id, source_s_m, surveyed_seam_tolerance_m: surveyedTolerance } = row;
  const source = laneGeometry(responder_lane_id, lanes, buildRoute);
  requireValid(source && (mode === "same-lane" || mode === "lane-line") &&
    Array.isArray(source_s_m) && source_s_m.length === 2 && source_s_m.every(Number.isFinite) &&
    source_s_m[0] >= 0 && source_s_m[0] < source_s_m[1] && source_s_m[1] <= source.route.length,
  `Invalid emergency passage: ${id}`);
  [source.start, source.end] = source_s_m;
  const surveyed = surveyedTolerance !== undefined;
  requireValid(!surveyed || mode === "lane-line" && Number.isFinite(surveyedTolerance) && surveyedTolerance >= 0 && surveyedTolerance <= 0.25,
    `Surveyed seam tolerance requires a lane-line passage and a value from 0 to 0.25 m: ${id}`);
  source.stationShift = 0;
  const candidate = adjacent_lane_id !== undefined && responder_lane_id !== adjacent_lane_id &&
    laneGeometry(adjacent_lane_id, lanes, buildRoute);
  const axis = poseAt(source.route, source.start, 1).velocity_mps;
  if (surveyed || !straightBand(source.route, source.start, source.end, axis)) {
    requireValid(mode === "lane-line" || adjacent_lane_id === undefined, `Emergency curve ${id} has an unsupported adjacent lane`);
    requireValid([source.id, adjacent_lane_id].every(laneId => lanes.get(laneId)?.filtering === undefined),
      `Emergency curve ${id} cannot share a motorcycle filtering lane`);
    source.curve = compileEmergencyCurve(source, id, { paired: mode === "lane-line", surveyedAdjacent: surveyed ? candidate?.segment : undefined });
  } else requireValid(Math.abs(axis[2]) <= 0.15, `Emergency passage grade exceeds its limit: ${id}`);
  requireValid(mode !== "lane-line" || adjacent_lane_id !== undefined, `Emergency lane-line passage requires an adjacent lane: ${id}`);
  let adjacent;
  if (adjacent_lane_id !== undefined) {
    if (candidate) adjacent = surveyed ? compileSurveyedEmergencyCurve(source, candidate, id, surveyedTolerance) :
      source.curve ? compileParallelEmergencyCurve(source, candidate, id) : adjacentBand(source, candidate, axis);
    requireValid(adjacent, `Expected aligned same-level adjacent lanes in emergency passage: ${id}`);
  }
  const seam = mode === "lane-line" ? {
    segment: adjacent.segment,
    station_shift_m: adjacent.stationShift,
    lateral_shift_m: -adjacent.across,
    source_width_m: source.width,
    adjacent_width_m: adjacent.width,
    ...(adjacent.projection ?? { toAdjacent: station => station + adjacent.stationShift, toSource: station => station - adjacent.stationShift }),
  } : undefined;
  return { id, mode, source, adjacent, seam };
}

function positiveWidth(width) {
  return Number.isFinite(width) && width > 0 ? width : 0;
}

function passageStrip({ source, adjacent, seam }, { from = source.start, until = source.end, before = 0, after = 0 } = {}) {
  const { position_m: origin, velocity_mps: axis } = poseAt(source.route, from, 1);
  const horizontal = Math.hypot(axis[0], axis[1]);
  const forward = [axis[0] / horizontal, axis[1] / horizontal, 0];
  const left = [-forward[1], forward[0], 0];
  const length = (until - from) * horizontal + before + after;
  const padding = adjacent?.outerPadding ?? 0;
  const min = seam ? Math.min(-source.width / 2, adjacent.across - adjacent.width / 2 - padding) : -source.width / 2;
  const max = seam ? Math.max(source.width / 2, adjacent.across + adjacent.width / 2 + padding) : source.width / 2;
  const center = [length / 2 - before, (min + max) / 2, 0];
  const body = footprint({ position_m: center, yaw_rad: 0, length_m: length, width_m: max - min });
  return { body, center, project(point) {
    const delta = difference(point, origin);
    const s = dot(delta, forward);
    return [s, dot(delta, left), delta[2] - s * axis[2] / horizontal];
  } };
}

function pathIntersectsStrip(strip, points, width) {
  if (!Array.isArray(points)) return false;
  return points.slice(1).some((point, index) => {
    const previous = points[index];
    if (!isVector(previous) || !isVector(point)) return false;
    const from = strip.project(previous);
    const delta = difference(strip.project(point), from);
    const interval = clippedSegmentInterval(DECK_BAND, from, delta);
    if (!interval) return false;
    const [start, end] = interval;
    const middle = (start + end) / 2;
    const position_m = from.map((value, axis) => value + middle * delta[axis]);
    const swept = footprint({ position_m, yaw_rad: Math.atan2(delta[1], delta[0]), width_m: width,
      length_m: (end - start) * Math.hypot(delta[0], delta[1]) });
    return footprintsOverlap(strip.body, swept);
  });
}

function polygonIntersectsStrip(strip, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3 || ![...polygon].every(isVector)) return false;
  if (pathIntersectsStrip(strip, [...polygon, polygon[0]], 0)) return true;
  const ring = polygon.map(strip.project);
  if (ring.some(([, , z]) => Math.abs(z) >= DECK_CLEARANCE_M)) return false;
  // An enclosing polygon has no edge inside the strip.
  const [x, y] = strip.center;
  let inside = false;
  for (const [index, [x1, y1]] of ring.entries()) {
    const [x2, y2] = ring[(index + 1) % ring.length];
    if ((y1 > y) !== (y2 > y) && x < x1 + (x2 - x1) * (y - y1) / (y2 - y1)) inside = !inside;
  }
  return inside;
}

function laneSlice(lane, start, end) {
  if (end - start <= EPS) return [];
  return [poseAt(lane.route, start, 0).position_m,
    ...lane.segment.spans.filter(span => span.offset > start && span.offset < end).map(span => span.start),
    poseAt(lane.route, end, 0).position_m];
}

export function validatePassageSpace(layout, map, lanes, buildRoute, label = "Emergency passage") {
  const { source, adjacent, seam } = layout;
  const halfPassage = seam ? Math.abs(adjacent.across) + adjacent.width / 2 + (adjacent.outerPadding ?? 0) : source.width / 2;
  const cornerExtension = (source.curve?.cornerExtension ?? 0) * halfPassage / (source.width / 2);
  const strips = source.curve ? source.segment.spans.flatMap(span => {
    const from = Math.max(span.offset, source.start), until = Math.min(span.end, source.end);
    return until - from <= EPS ? [] : [passageStrip(layout, { from, until,
      before: from > source.start ? cornerExtension : 0,
      after: until < source.end ? cornerExtension : 0 })];
  }) : [passageStrip(layout)];
  const hitsPath = (points, width) => strips.some(strip => pathIntersectsStrip(strip, points, width));
  const check = (kind, id, intersects) => requireValid(!intersects, `${label} ${layout.id} intersects ${kind} ${id}`);
  const own = [source, adjacent].filter(Boolean);
  if (source.curve) requireValid(!(map.lane_change_zones ?? []).some(zone => own.some(lane =>
    zone.source_lane_id === lane.id || zone.target_lane_id === lane.id)), `Emergency curve ${layout.id} cannot share a lane-change zone`);
  for (const lane of own) {
    // Join the immediately contiguous portion of the same curve. Its cross-sections
    // can touch the mitred end cap; all bodies on this lane share the swept envelope.
    const runout = (lane.curve?.contiguousRunout ?? 0) * halfPassage / (lane.width / 2);
    const prefix = laneSlice(lane, 0, Math.max(0, lane.start - runout));
    const suffix = laneSlice(lane, Math.min(lane.route.length, lane.end + runout), lane.route.length);
    check("lane", `${lane.id} outside its managed interval`,
      hitsPath(prefix, lane.width) || hitsPath(suffix, lane.width));
  }
  for (const lane of lanes.values()) {
    if (!own.some(part => part.id === lane.id)) {
      check("lane", lane.id, hitsPath(lane.centerline_m, positiveWidth(lane.width_m)));
    }
    for (const target of lane.successors) {
      const connector = buildRoute([lane.id, target]).parts.find(({ segment }) => segment.location.lane_id === undefined)?.segment;
      if (!connector) continue;
      const id = connector.location.movement_id ?? `${lane.id} -> ${target}`;
      const explicit = map.movements.find(row => row.id === id);
      const width = positiveWidth(explicit?.width_m) || Math.max(positiveWidth(lane.width_m), positiveWidth(lanes.get(target).width_m));
      const last = connector.spans.at(-1);
      const end = last.start.map((value, axis) => value + (last.end - last.offset) * last.direction[axis]);
      const path = [...connector.spans.map(span => span.start), end];
      check("connector", id, hitsPath(path, width));
    }
  }
  for (const row of map.crosswalks ?? []) {
    const width = Math.max(PEDESTRIAN_WIDTH_M, positiveWidth(row.pedestrian_flow?.width_m));
    check("crosswalk", row.id, hitsPath(row.path_m, width) || strips.some(strip => polygonIntersectsStrip(strip, row.polygon_m)));
  }
  const pedestrian = map.pedestrian_network;
  if (pedestrian) {
    const nodes = new Map(pedestrian.nodes.map(row => [row.id, row.position_m]));
    for (const link of pedestrian.links) {
      if (link.crosswalk_id !== undefined) continue;
      const path = link.path_m ?? [nodes.get(link.from_node_id), nodes.get(link.to_node_id)];
      check("pedestrian link", link.id, hitsPath(path, PEDESTRIAN_WIDTH_M));
    }
  }
  for (const row of map.stop_lines ?? []) check("stop line", row.id, hitsPath(row.line_m, 0));
}

function vehicleState(agent, lane) {
  if (agent.laneChange || agent.parking || agent.vehicleFailure || agent.roadIncidentIds?.length) return;
  const part = routePartAt(agent.route, agent.position);
  if (part.segment !== lane.segment) return;
  const center = agent.position - part.offset;
  const envelope = lane.curve?.extent(agent.profile);
  const halfLength = envelope?.radius ?? agent.profile.length / 2;
  if (center - halfLength < lane.start - EPS || center + halfLength > lane.end + EPS) return;
  return { agent, lane, center, halfLength, halfWidth: envelope?.lateral ?? agent.profile.width / 2 };
}

function edgeOffset(vehicle, clearance) {
  return Math.max(0, vehicle.lane.width / 2 - vehicle.halfWidth - clearance);
}

function roomToRecenter(vehicle, target, speedLimit, lateralSpeed) {
  const offset = Math.max(Math.abs(target), Math.abs(vehicle.agent.offset_m ?? 0));
  const runout = Math.max(vehicle.agent.speed, speedLimit) * offset / lateralSpeed;
  return vehicle.center + vehicle.halfLength + runout <= vehicle.lane.end + EPS;
}

function planRow(layout, vehicle, responder, action, target, speedLimit, laneChangeZoneIds = []) {
  return {
    passage_id: layout.id,
    responder_id: responder.agent.id,
    action,
    segment: vehicle.lane.segment,
    lane_end_s_m: vehicle.lane.end,
    target_offset_m: target,
    speed_limit_mps: speedLimit,
    lane_change_zone_ids: laneChangeZoneIds,
    ...(vehicle.lane.curve && { curve: vehicle.lane.curve }),
    ...(action === "pass_lane_line" && { seam: layout.seam }),
  };
}

export function compileEmergencyPassage(map, buildRoute, settings = {}) {
  const rows = map.emergency_passages === undefined ? [] : map.emergency_passages;
  indexIds(rows, "emergency passage");
  if (!rows.length) return null;
  requireValid(isRecord(settings), "Expected emergency passage settings");
  const { lateral_speed_mps, lateral_clearance_m, edge_clearance_m, yield_speed_mps, pass_speed_mps } = { ...DEFAULTS, ...settings };
  requireValid([lateral_speed_mps, yield_speed_mps, pass_speed_mps].every(value => Number.isFinite(value) && value > 0) &&
    [lateral_clearance_m, edge_clearance_m].every(value => Number.isFinite(value) && value >= 0), "Invalid emergency passage settings");
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const layouts = rows.map(row => compileLayout(row, lanes, buildRoute));
  const intervals = new Map();
  const curves = new Map();
  for (const layout of layouts) {
    validatePassageSpace(layout, map, lanes, buildRoute);
    for (const lane of [layout.source, layout.adjacent].filter(Boolean)) {
      const prior = intervals.get(lane.id) ?? [];
      requireValid(!prior.length || !lane.curve && !curves.has(lane.id), `Emergency curve needs an exclusive managed lane: ${lane.id}`);
      requireValid(!prior.some(other => lane.start < other.end - EPS && other.start < lane.end - EPS),
        `Overlapping emergency passage intervals on lane: ${lane.id}`);
      prior.push(lane);
      intervals.set(lane.id, prior);
      if (lane.curve) curves.set(lane.id, lane.curve);
    }
  }

  function plan(agents, { closed, laneChangeOptions, readyByDriver, signals }) {
    const result = new Map();
    const responders = [...signals].filter(([, signal]) => signal.active && signal.siren).map(([id]) => id);
    if (!responders.length) return result;
    const byId = new Map(agents.map(agent => [agent.id, agent]));
    const priorities = new Map();
    for (const layout of layouts) {
      const { source, adjacent, mode } = layout;
      if (closed.has(source.id) || mode === "lane-line" && closed.has(adjacent.id)) continue;
      const openAdjacent = adjacent && !closed.has(adjacent.id) ? adjacent : undefined;
      for (const responderId of responders) {
        const agent = byId.get(responderId);
        const responder = agent && vehicleState(agent, source);
        if (!responder) continue;
        const towardSeam = Math.sign(openAdjacent?.across ?? 0);
        const responderEdge = edgeOffset(responder, edge_clearance_m);
        let hasSqueeze = false;
        for (const [driverId, sources] of readyByDriver) {
          if (!sources.includes(responderId) || signals.get(driverId)?.active) continue;
          const driverAgent = byId.get(driverId);
          if (!driverAgent) continue;
          const driver = vehicleState(driverAgent, source) ?? (openAdjacent && vehicleState(driverAgent, openAdjacent));
          if (!driver) continue;
          const station = driver.lane === source ? driver.center : layout.seam?.toSource(driver.center) ?? driver.center - driver.lane.stationShift;
          const distance = station - responder.center;
          if (distance + driver.halfLength + responder.halfLength <= EPS) continue;
          const rightEdge = edgeOffset(driver, edge_clearance_m);
          const sameLane = driver.lane === source;
          const action = mode === "lane-line" ? "open_lane_line" : sameLane ? "pull_right" : "open_gap";
          const target = mode === "lane-line" ? (sameLane ? -towardSeam : towardSeam) * rightEdge : sameLane ? -rightEdge : 0;
          if (!roomToRecenter(driver, target, yield_speed_mps, lateral_speed_mps)) continue;
          hasSqueeze ||= sameLane && responderEdge + rightEdge + EPS >= responder.halfWidth + driver.halfWidth + lateral_clearance_m;
          const prior = priorities.get(driverId);
          if (prior && (prior.distance < Math.abs(distance) || prior.distance === Math.abs(distance) && prior.responderId < responderId)) continue;
          const zoneIds = mode === "same-lane" && sameLane && openAdjacent ? laneChangeOptions(driverAgent)
            .filter(option => option.target_lane_id === openAdjacent.id &&
              driver.center >= option.source_s_m[0] - EPS && driver.center < option.source_s_m[1])
            .map(option => option.zone_id) : [];
          result.set(driverId, planRow(layout, driver, responder, action, target, yield_speed_mps, zoneIds));
          priorities.set(driverId, { distance: Math.abs(distance), responderId });
        }

        if (mode === "lane-line") {
          const target = towardSeam * source.width / 2;
          const fits = responder.halfWidth + edge_clearance_m <= Math.min(source.width / 2, adjacent.width) + EPS;
          if (fits && roomToRecenter(responder, target, pass_speed_mps, lateral_speed_mps)) {
            result.set(responderId, planRow(layout, responder, responder, "pass_lane_line", target, pass_speed_mps));
          }
        } else if (hasSqueeze && roomToRecenter(responder, responderEdge, pass_speed_mps, lateral_speed_mps)) {
          result.set(responderId, planRow(layout, responder, responder, "pass_same_lane", responderEdge, pass_speed_mps));
        }
      }
    }
    return result;
  }

  // G27 1b C-MZ1 rev 5.1 D1 (world.fork()): the compiled layouts (lanes, seams with their station maps, curves) are registered as immutable and the
  // instance is shared: plan is a pure function of its arguments, and a vehicle's lateral state (agent.emergencyLateral) refers to the layouts' seams.
  const api = {
    managedLanes: new Set(intervals.keys()), curves, plan, fork,
    lateral_speed_mps, lateral_clearance_m, edge_clearance_m, yield_speed_mps, pass_speed_mps,
  };
  function fork({ register }) {
    register(layouts);
    register(intervals);
    return api;
  }
  return api;
}

function localCenter(agent, state) {
  const part = routePartAt(agent.route, agent.position);
  if (part.segment === state.segment) return agent.position - part.offset;
}

function lateralSweep(agent, state, offset, clearance) {
  const oldOffset = agent.offset_m ?? 0;
  const radius = state.curve?.extent(agent.profile).lateral ?? agent.profile.width / 2;
  return { segment: state.segment, min: Math.min(oldOffset, offset) - radius,
    max: Math.max(oldOffset, offset) + radius, clearance, ...(state.curve && { curve: true }) };
}

function adjacentSweep(state, lateral, from, until) {
  const { seam } = state;
  if (!seam) return;
  if (seam.toAdjacentBounds) {
    const projected = seam.toAdjacentBounds(from, until, lateral.min, lateral.max);
    return projected && { ...projected, segment: seam.segment, clearance: lateral.clearance, curve: lateral.curve };
  }
  const [min, max] = seam.lateralRange?.(lateral.min, lateral.max) ?? [lateral.min + seam.lateral_shift_m, lateral.max + seam.lateral_shift_m];
  if (seam.lateral_shift_m > 0 ? min >= seam.adjacent_width_m / 2 - EPS : max <= -seam.adjacent_width_m / 2 + EPS) return;
  return { segment: seam.segment, min, max, clearance: lateral.clearance, curve: lateral.curve };
}

function overlapsLaterally(interval, sweep) {
  // Occupancy without lateral bounds conservatively reserves the full lane.
  if (interval.min_lateral_m === undefined || interval.max_lateral_m === undefined || sweep.curve && !interval.curveEnvelope) return true;
  return !(interval.max_lateral_m + sweep.clearance <= sweep.min + EPS ||
    interval.min_lateral_m - sweep.clearance >= sweep.max - EPS);
}

function sweepBlocked(occupied, agent, sweep, from, until, onlyAheadOf) {
  return (occupied.get(sweep.segment) ?? []).some(interval => interval.id !== agent.id &&
    interval.until > from + EPS && interval.from < until - EPS && overlapsLaterally(interval, sweep) &&
    (onlyAheadOf === undefined || interval.center_m > onlyAheadOf + EPS ||
      Math.abs(interval.center_m - onlyAheadOf) <= EPS && interval.id < agent.id));
}

export function advanceEmergencyOffset(agent, proposal, { occupied, dt, lateral_speed_mps, lateral_clearance_m, yield_speed_mps = DEFAULTS.yield_speed_mps }) {
  const oldOffset = agent.offset_m ?? 0;
  const state = proposal ?? (oldOffset !== 0 ? agent.emergencyLateral : undefined);
  if (!state || agent.laneChange) return null;
  const center = localCenter(agent, state);
  if (center === undefined) return null;
  const target = proposal?.target_offset_m ?? 0;
  const increment = lateral_speed_mps * dt;
  const change = target - oldOffset;
  let offset = Math.abs(change) <= increment ? target : oldOffset + Math.sign(change) * increment;
  let lateral = lateralSweep(agent, state, offset, lateral_clearance_m);
  const radius = state.curve?.extent(agent.profile).radius ?? agent.profile.length / 2;
  let speedLimit = proposal?.speed_limit_mps ?? Infinity;
  if (offset !== oldOffset) {
    const rear = center - radius;
    const front = center + radius + (agent.speed + agent.profile.acceleration * dt) * dt;
    const adjacent = adjacentSweep(state, lateral, rear, front);
    const adjacentRear = adjacent && (adjacent.from ?? state.seam.toAdjacent(rear));
    const adjacentFront = adjacent && (adjacent.until ?? state.seam.toAdjacent(front));
    if (sweepBlocked(occupied, agent, lateral, rear, front) || adjacent && sweepBlocked(occupied, agent, adjacent, adjacentRear, adjacentFront)) {
      // Once released, vehicles with matching cruise speeds can otherwise remain side by side.
      // The rearward vehicle yields longitudinally while both keep their lateral separation.
      if (!proposal && state.curve && (sweepBlocked(occupied, agent, lateral, rear, front, center) || adjacent &&
          sweepBlocked(occupied, agent, adjacent, adjacentRear, adjacentFront, state.seam.toAdjacent(center)))) speedLimit = yield_speed_mps;
      offset = oldOffset;
      lateral = lateralSweep(agent, state, offset, lateral_clearance_m);
    }
  }
  const boundaryRoom = oldOffset !== 0 || offset !== 0 ? Math.max(0, state.lane_end_s_m - center - radius) : Infinity;
  return { offset, lateral, state, speedLimit, boundaryRoom };
}

export function emergencySeamRoom(occupied, state, agent, offset, horizon, clearance) {
  if (!state.seam) return Infinity;
  const source = lateralSweep(agent, state, offset, clearance);
  const center = localCenter(agent, state);
  if (center === undefined) return Infinity;
  const front = center + (state.curve?.extent(agent.profile).radius ?? agent.profile.length / 2);
  const gap = agent.profile.gap;
  const limit = front + horizon + gap;
  const adjacent = adjacentSweep(state, source, front, limit);
  if (!adjacent) return Infinity;
  const adjacentFront = adjacent.from ?? state.seam.toAdjacent(front);
  const adjacentLimit = adjacent.until ?? state.seam.toAdjacent(limit);
  let room = Infinity;
  for (const interval of occupied.get(adjacent.segment) ?? []) {
    if (interval.id === agent.id || interval.until < adjacentFront - EPS || interval.from > adjacentLimit ||
        !overlapsLaterally(interval, adjacent)) continue;
    if (state.seam.toSourceBounds) {
      const min = Math.max(adjacent.min - clearance, interval.curveEnvelope ? interval.min_lateral_m : -Infinity);
      const max = Math.min(adjacent.max + clearance, interval.curveEnvelope ? interval.max_lateral_m : Infinity);
      if (min > max) continue;
      const projected = state.seam.toSourceBounds(interval.from, interval.until, min, max);
      if (projected) room = Math.min(room, projected.from - front - gap);
    } else room = Math.min(room, state.seam.toSource(interval.from) - front - gap);
  }
  return Math.max(0, room);
}

export function reserveEmergencySeam(occupied, state, agent, nextPosition, nextOffset) {
  if (!state?.seam) return;
  const center = localCenter(agent, state);
  if (center === undefined) return;
  const radius = state.curve?.extent(agent.profile).radius ?? agent.profile.length / 2;
  const rear = center - radius, front = center + (nextPosition - agent.position) + radius;
  const lateral = adjacentSweep(state, lateralSweep(agent, state, nextOffset, 0), rear, front);
  if (!lateral) return;
  const from = Math.max(0, lateral.from ?? state.seam.toAdjacent(rear));
  const until = Math.min(lateral.segment.length, lateral.until ?? state.seam.toAdjacent(front));
  if (until <= from) return;
  appendRoadOccupancy(occupied, lateral.segment, { id: agent.id, type: agent.type, from, until,
    min_lateral_m: lateral.min, max_lateral_m: lateral.max,
    ...(lateral.curve && { curveEnvelope: true, center_m: state.seam.toAdjacent(center) }),
    speed_mps: agent.speed, braking_mps2: agent.profile.braking, gap_m: agent.profile.gap });
}
