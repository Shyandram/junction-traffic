import { requireValid } from "./road-map.mjs";

function path(points, location, speedLimit) {
  const spans = [];
  let length = 0;
  for (let index = 1; index < points.length; index++) {
    const start = [...points[index - 1]];
    const delta = points[index].map((value, axis) => value - start[axis]);
    const distance = Math.hypot(...delta);
    if (distance === 0) continue;
    const end = length + distance;
    requireValid(Number.isFinite(end) && end > length, "Invalid route path length");
    spans.push({ start, direction: delta.map(value => value / distance), offset: length, end });
    length = end;
  }
  return { spans, length, location, ...(speedLimit !== undefined && { speed_limits: [{ from: 0, until: length, cap: speedLimit }] }) };
}

function indexAt(parts, distance) {
  let low = 0;
  let high = parts.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (distance < parts[middle].end) high = middle;
    else low = middle + 1;
  }
  return low;
}

export function compileRoutes(map) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, {
    line: lane.centerline_m,
    segment: path(lane.centerline_m, { lane_id: lane.id }),
    links: new Map(),
  }]));
  const movements = new Map();
  for (const movement of map.movements) {
    const key = JSON.stringify([movement.incoming_lane_id, movement.outgoing_lane_id]);
    const alternatives = movements.get(key) ?? [];
    alternatives.push(movement);
    movements.set(key, alternatives);
  }
  for (const lane of map.lanes) {
    const from = lanes.get(lane.id);
    for (const successor of lane.successors) {
      const to = lanes.get(successor);
      const alternatives = movements.get(JSON.stringify([lane.id, successor])) ?? [];
      requireValid(alternatives.length <= 1, `Ambiguous movement: ${lane.id} -> ${successor}`);
      const movement = alternatives[0];
      const location = movement ? { movement_id: movement.id } : { from_lane_id: lane.id, to_lane_id: successor };
      const segment = path([from.line.at(-1), ...(movement?.path_m ?? []), to.line[0]], location, movement?.speed_limit_mps);
      requireValid(segment.speed_limits === undefined || segment.length > 0, `Movement speed limit requires a nonzero path: ${movement?.id}`);
      from.links.set(successor, segment);
    }
  }

  return function buildRoute(laneIds) {
    const parts = [];
    const transitions = [];
    let length = 0;
    function append(segment) {
      if (segment.length === 0) return;
      const end = length + segment.length;
      requireValid(Number.isFinite(end) && end > length, "Invalid corridor route length");
      parts.push({ segment, offset: length, end });
      length = end;
    }
    for (let index = 0; index < laneIds.length; index++) {
      const id = laneIds[index];
      if (index > 0) {
        const connector = lanes.get(laneIds[index - 1]).links.get(id);
        const entry = length;
        append(connector);
        transitions.push({ nextLane: id, entry, exit: length, movementId: connector.location.movement_id });
      }
      append(lanes.get(id).segment);
    }
    return { parts, length, transitions, laneIds,
      ...(parts.some(({ segment }) => segment.speed_limits !== undefined) && { has_movement_speed_limits: true }) };
  };
}

export function routePartAt(route, position) {
  return route.parts[indexAt(route.parts, position)];
}

export function poseAt(route, position, speed, includePitch = false) {
  const part = routePartAt(route, position);
  const along = position - part.offset;
  const { start, direction, offset } = part.segment.spans[indexAt(part.segment.spans, along)];
  return {
    ...part.segment.location,
    s_m: along,
    position_m: start.map((value, axis) => value + direction[axis] * (along - offset)),
    yaw_rad: Math.atan2(direction[1], direction[0]),
    ...(includePitch && { pitch_rad: Math.atan2(direction[2], Math.hypot(direction[0], direction[1])) }),
    velocity_mps: direction.map(value => value * speed),
  };
}

export function visitRouteSections(route, from, to, visit) {
  for (let index = indexAt(route.parts, from); index < route.parts.length; index++) {
    const part = route.parts[index];
    if (part.offset > to) break;
    visit(part);
  }
}
