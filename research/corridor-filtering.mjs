import { isRecord, isVector, requireValid } from "./road-map.mjs";
import { nativeRoadFiltering } from "./corridor-native-occupancy.mjs";

const TOLERANCE_M = 1e-8;
const MARKING_ELEVATION_TOLERANCE_M = 0.3;
const defaults = {
  max_lateral_speed_mps: 0.8,
  max_filter_speed_mps: 4,
  edge_clearance_m: 0.1,
  lateral_clearance_m: 0.15,
  longitudinal_clearance_m: 0.45,
  lookahead_m: 9,
  return_margin_m: 4,
  min_speed_advantage_mps: 0.5,
};
const fields = new Set(["width_m", "side", "start_s_m", "end_s_m", "seam_lane_id", ...Object.keys(defaults)]);

const nonnegative = value => Number.isFinite(value) && value >= 0;
const positive = value => nonnegative(value) && value > 0;

function reachesBox(start, end, low, high) {
  let entry = 0;
  let exit = 1;
  for (let axis = 0; axis < 3; axis++) {
    const movement = end[axis] - start[axis];
    if (movement === 0) {
      if (start[axis] < low[axis] || start[axis] > high[axis]) return false;
      continue;
    }
    const first = (low[axis] - start[axis]) / movement;
    const last = (high[axis] - start[axis]) / movement;
    entry = Math.max(entry, Math.min(first, last));
    exit = Math.min(exit, Math.max(first, last));
    if (entry > exit) return false;
  }
  return true;
}

function checkMarkings(map, id, [origin, end], length, settings) {
  const cosine = (end[0] - origin[0]) / length;
  const sine = (end[1] - origin[1]) / length;
  const local = ([x, y, z]) => {
    const east = x - origin[0];
    const north = y - origin[1];
    return [east * cosine + north * sine, north * cosine - east * sine, z - origin[2]];
  };
  const low = [settings.start_s_m, -settings.width_m / 2, -MARKING_ELEVATION_TOLERANCE_M];
  const high = [settings.end_s_m, settings.width_m / 2, MARKING_ELEVATION_TOLERANCE_M];
  const markers = [
    ...(map.stop_lines ?? []).map(stop => ({ id: stop.id, kind: "stop line", points: stop.line_m })),
    ...(map.crosswalks ?? []).map(walk => ({ id: walk.id, kind: "crosswalk", points: walk.path_m })),
  ];
  for (const marker of markers) {
    if (!Array.isArray(marker.points) || ![...marker.points].every(isVector)) continue;
    const points = marker.points.map(local);
    requireValid(!points.slice(1).some((point, index) => reachesBox(points[index], point, low, high)),
      `Motorcycle filtering zone for ${id} overlaps ${marker.kind} ${marker.id}`);
  }
}

export function compileLaneFiltering(map) {
  requireValid(Array.isArray(map?.lanes), "Expected lanes for motorcycle filtering");
  const compiled = new Map();
  for (const { id, centerline_m: geometry, width_m: laneWidth = Infinity, filtering } of map.lanes) {
    if (filtering === undefined) continue;
    const error = `Invalid motorcycle filtering settings for lane ${id}`;
    requireValid(isRecord(filtering) && positive(filtering.width_m) && Object.keys(filtering).every(key => fields.has(key)), error);
    requireValid(Array.isArray(geometry) && geometry.length === 2 && isVector(geometry[0]) && isVector(geometry[1]) &&
      geometry[0][2] === geometry[1][2], `Motorcycle filtering requires a straight, level two-point lane: ${id}`);
    const length = Math.hypot(geometry[1][0] - geometry[0][0], geometry[1][1] - geometry[0][1]);
    const settings = { ...defaults, ...filtering, width_m: Math.min(laneWidth, filtering.width_m) };
    const { width_m, side, start_s_m, end_s_m, max_filter_speed_mps, max_lateral_speed_mps, edge_clearance_m,
      lateral_clearance_m, longitudinal_clearance_m, lookahead_m, return_margin_m, min_speed_advantage_mps } = settings;
    requireValid(positive(length) && positive(width_m) && (side === "left" || side === "right") &&
      nonnegative(start_s_m) && Number.isFinite(end_s_m) && end_s_m > start_s_m && end_s_m < length &&
      [max_filter_speed_mps, max_lateral_speed_mps, lookahead_m].every(positive) &&
      [edge_clearance_m, lateral_clearance_m, longitudinal_clearance_m, return_margin_m, min_speed_advantage_mps].every(nonnegative) &&
      edge_clearance_m < width_m / 2 && return_margin_m < end_s_m - start_s_m, error);
    checkMarkings(map, id, geometry, length, settings);
    compiled.set(id, settings);
  }
  return compiled;
}

function overlaps(from, until, otherFrom, otherUntil, clearance) {
  return from < otherUntil + clearance - TOLERANCE_M && until > otherFrom - clearance + TOLERANCE_M;
}

function centered() {
  return { offset_m: 0, leader_id: null, pass_completed: false, gate_gap_m: Infinity, speed_limit_mps: Infinity };
}

function chooseFilteringReference(agent, settings, local_s_m, occupied, dt) {
  const { id, length_m: length, width_m: width, speed_mps: speed, offset_m: offset = 0, leader_id: tracked = null } = agent;
  const { side, width_m: laneWidth, start_s_m, end_s_m, return_margin_m, edge_clearance_m, lateral_clearance_m,
    longitudinal_clearance_m, max_lateral_speed_mps, max_filter_speed_mps, lookahead_m, min_speed_advantage_mps } = settings;
  const halfWidth = width / 2;
  const rear = local_s_m - length / 2;
  const front = local_s_m + length / 2;
  const nearEnd = front >= end_s_m - return_margin_m - TOLERANCE_M;
  const edgeDistance = laneWidth / 2 - edge_clearance_m - halfWidth;
  const edge = edgeDistance * (side === "left" ? 1 : -1);
  let target = 0;
  let leader = null;
  let passCompleted = false;

  if (offset === 0) {
    if (rear < start_s_m - TOLERANCE_M || nearEnd || edgeDistance <= TOLERANCE_M) return centered();
    let candidate;
    for (const item of occupied) {
      if (item.id === id || item.from < front - TOLERANCE_M || item.from > front + lookahead_m ||
          !overlaps(-halfWidth, halfWidth, item.min_lateral_m, item.max_lateral_m, lateral_clearance_m)) continue;
      if (!candidate || item.from < candidate.from || (item.from === candidate.from && item.id < candidate.id)) candidate = item;
    }
    const possibleSpeed = Math.min(max_filter_speed_mps, agent.cruise_mps ?? max_filter_speed_mps);
    if (candidate?.type !== "car" || !nonnegative(candidate.speed_mps) ||
        candidate.speed_mps + min_speed_advantage_mps >= possibleSpeed ||
        overlaps(edge - halfWidth, edge + halfWidth, candidate.min_lateral_m, candidate.max_lateral_m, lateral_clearance_m)) return centered();
    if (speed > max_filter_speed_mps) return { ...centered(), speed_limit_mps: max_filter_speed_mps };
    leader = candidate.id;
    target = edge;
  } else if (tracked !== null) {
    let leaderFront = -Infinity;
    for (const item of occupied) {
      if (item.id === tracked) leaderFront = Math.max(leaderFront, item.until);
    }
    if (leaderFront !== -Infinity) {
      passCompleted = rear >= leaderFront + longitudinal_clearance_m - TOLERANCE_M;
      if (!passCompleted) {
        leader = tracked;
        if (!nearEnd) target = edge;
      }
    }
  }

  const travel = max_lateral_speed_mps * dt;
  let next = Math.abs(target - offset) <= travel + TOLERANCE_M ? target : offset + Math.sign(target - offset) * travel;
  if (next !== offset) {
    const min = Math.min(offset, next) - halfWidth;
    const max = Math.max(offset, next) + halfWidth;
    if (occupied.some(item => item.id !== id && overlaps(rear, front, item.from, item.until, longitudinal_clearance_m) &&
        overlaps(min, max, item.min_lateral_m, item.max_lateral_m, lateral_clearance_m))) next = offset;
  }
  if (next === 0) leader = null;
  const movingThroughSide = offset !== 0 || next !== 0;
  return { offset_m: next, leader_id: leader, pass_completed: passCompleted,
    gate_gap_m: movingThroughSide ? Math.max(0, end_s_m - front) : Infinity,
    speed_limit_mps: movingThroughSide ? max_filter_speed_mps : Infinity };
}

export function chooseFiltering(agent, { settings, local_s_m, occupied, segment, dt, rearClearance, frontClearance }) {
  if (!settings || agent.type !== "motorcycle") return centered();
  const intervals = occupied.get(segment) ?? [];
  const decision = nativeRoadFiltering(occupied, segment, agent, settings, local_s_m, dt) ??
    chooseFilteringReference(agent, settings, local_s_m, intervals, dt);
  const offset = agent.offset_m ?? 0;
  if (Math.abs(decision.offset_m) >= Math.abs(offset)) return decision;

  const rear = local_s_m - agent.length_m / 2;
  const front = local_s_m + agent.length_m / 2;
  const halfWidth = agent.width_m / 2;
  const { lateral_clearance_m: clearance } = settings;
  const blocked = intervals.some(item => {
    if (item.id === agent.id || overlaps(offset - halfWidth, offset + halfWidth, item.min_lateral_m, item.max_lateral_m, clearance) ||
      !overlaps(decision.offset_m - halfWidth, decision.offset_m + halfWidth, item.min_lateral_m, item.max_lateral_m, clearance)) return false;
    if (frontClearance && item.from >= front - TOLERANCE_M) return item.from - front < frontClearance() - TOLERANCE_M;
    return rearClearance && item.filteringFollower && item.until <= rear + TOLERANCE_M &&
      rear - item.until < rearClearance(item.filteringFollower) - TOLERANCE_M;
  });
  return blocked ? { ...decision, offset_m: offset } : decision;
}
