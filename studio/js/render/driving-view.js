import { nearestStation, polylineLength, poseAlong, slicePolyline } from "./geometry.js";

export const isDrivingView = mode => mode === "assist" || mode === "surround";

const VEHICLE_TYPES = new Set(["car", "motorcycle", "bicycle", "heavy_vehicle", "bus", "articulated_vehicle", "generic"]);
const LOOKAHEAD_M = 48;

export function drivingFocus(agents, selectedId, previousId) {
  const eligible = agent => VEHICLE_TYPES.has(agent.type) && !agent.objectKind && agent.valid !== false
    && agent.position_m?.length >= 3 && agent.position_m.every(Number.isFinite) && Number.isFinite(agent.yaw_rad);
  const find = id => id == null ? null : agents.find(agent => agent.id === id && eligible(agent));
  const active = agent => !agent.external && !agent.roadside_stop_kind && !agent.contact && eligible(agent);
  const previous = find(previousId);
  return find(selectedId) ?? (previous?.roadside_stop_kind ? null : previous)
    ?? agents.find(agent => agent.type !== "bicycle" && active(agent)) ?? agents.find(active)
    ?? previous ?? agents.find(eligible) ?? null;
}

function section(points, width) {
  const length = polylineLength(points);
  if (!(length > 0)) return null;
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    bounds[0] = Math.min(bounds[0], x);
    bounds[1] = Math.min(bounds[1], y);
    bounds[2] = Math.max(bounds[2], x);
    bounds[3] = Math.max(bounds[3], y);
  }
  return { points, length, width, bounds };
}

export function indexDrivingMap(map, geometries = new Map()) {
  const lanes = new Map();
  const movements = new Map();
  const outgoing = new Map();
  for (const lane of map.lanes ?? []) {
    const points = lane.centerline_m?.length >= 2 ? lane.centerline_m : geometries.get(lane.id)?.center;
    const part = points?.length >= 2 && section(points, geometries.get(lane.id)?.width ?? lane.width_m ?? 3.5);
    if (part) lanes.set(lane.id, { ...part, laneId: lane.id });
  }
  for (const movement of map.movements ?? []) {
    if (!(movement.path_m?.length >= 2)) continue;
    const part = section(movement.path_m, movement.width_m ?? lanes.get(movement.incoming_lane_id)?.width ?? 3.5);
    if (!part) continue;
    part.to = movement.outgoing_lane_id;
    movements.set(movement.id, part);
    if (!outgoing.has(movement.incoming_lane_id)) outgoing.set(movement.incoming_lane_id, []);
    outgoing.get(movement.incoming_lane_id).push(part);
  }
  return { lanes, movements, outgoing };
}

function matchObservedLane(index, agent) {
  const [x, y, z] = agent.position_m;
  let best = null;
  let secondScore = Infinity;
  for (const part of index.lanes.values()) {
    const [x0, y0, x1, y1] = part.bounds;
    const margin = Math.min(1.4, part.width * 0.4);
    if (x < x0 - margin || x > x1 + margin || y < y0 - margin || y > y1 + margin) continue;
    const near = nearestStation(part.points, agent.position_m);
    if (near.distance > margin) continue;
    const at = poseAlong(part.points, near.s);
    const dz = Math.abs(z - at.position[2]);
    if (dz > 0.85 || Math.cos(at.yaw - agent.yaw_rad) < 0.72) continue;
    const score = near.distance + dz;
    if (!best || score < best.score) {
      secondScore = best?.score ?? Infinity;
      best = { part, score };
    } else secondScore = Math.min(secondScore, score);
  }
  return best && secondScore - best.score >= 0.35 ? best.part : null;
}

export function drivingPath(index, agent, closedLanes = []) {
  if (!index || !agent || agent.contact || agent.damage?.disabled || agent.roadside_stop_kind
    || agent.behavior === "reversing" || agent.physics_state === "moving" || agent.physics_state === "settled") return null;
  const current = agent.movement_id ? index.movements.get(agent.movement_id)
    : agent.lane_id ? index.lanes.get(agent.lane_id) : matchObservedLane(index, agent);
  if (!current || closedLanes.includes(current.laneId)) return null;
  const near = nearestStation(current.points, agent.position_m);
  const pose = poseAlong(current.points, near.s);
  if (near.distance > current.width / 2 + 0.5
    || Math.abs(pose.position[2] - agent.position_m[2]) > 1.1
    || Math.cos(pose.yaw - agent.yaw_rad) < 0.4) return null;

  const route = Array.isArray(agent.route_lane_ids) ? agent.route_lane_ids : [];
  const nextIndex = route.indexOf(agent.movement_id ? current.to : agent.lane_id);
  let remaining = LOOKAHEAD_M;
  const points = [];
  const append = (part, start = 0) => {
    if (points.length) {
      const [x, y, z = 0] = part.points[0];
      const [lastX, lastY, lastZ] = points.at(-1);
      const gap = Math.hypot(x - lastX, y - lastY, z - lastZ);
      if (gap > 1.25 || gap >= remaining) return false;
      remaining -= gap;
    }
    const end = Math.min(part.length, start + remaining);
    if (end - start > 0.01) {
      const piece = slicePolyline(part.points, start, end);
      for (const point of piece) {
        const last = points.at(-1);
        if (!last || point.some((coordinate, i) => Math.abs(coordinate - last[i]) > 0.001)) points.push(point);
      }
    }
    remaining -= end - start;
    return remaining > 0.01;
  };
  append(current, near.s);
  let hasRoute = false;
  let canExtend = nextIndex >= 0 && remaining > 0.01;
  if (canExtend && agent.movement_id) {
    const to = index.lanes.get(current.to);
    const pointCount = points.length;
    canExtend = !!to && !closedLanes.includes(current.to) && append(to);
    hasRoute = points.length > pointCount;
  }
  if (canExtend) {
    for (let i = nextIndex; i + 1 < route.length && remaining > 0.01; i++) {
      if (closedLanes.includes(route[i + 1])) break;
      const to = index.lanes.get(route[i + 1]);
      const transitions = index.outgoing.get(route[i])?.filter(part => part.to === route[i + 1]);
      if (!to || transitions?.length !== 1) break;
      const pointCount = points.length;
      const canContinue = append(transitions[0]);
      hasRoute ||= points.length > pointCount;
      if (!canContinue || !append(to)) break;
    }
  }
  if (points.length < 2) return null;
  return { kind: hasRoute ? "route" : agent.movement_id ? "movement" : "lane", points };
}
