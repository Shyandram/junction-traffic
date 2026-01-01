import { requireValid } from "./road-map.mjs";

const CLEARANCE_MARGIN_M = 0.00001;
const STATION_RESOLUTION_M = 0.05;
const difference = (a, b) => [a[0] - b[0], a[1] - b[1]];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];

function pointDistance(point, start, end) {
  const d = difference(end, start), p = difference(point, start);
  const squared = d[0] ** 2 + d[1] ** 2;
  const t = squared ? Math.max(0, Math.min(1, (d[0] * p[0] + d[1] * p[1]) / squared)) : 0;
  return Math.hypot(p[0] - d[0] * t, p[1] - d[1] * t);
}

function closeSegments(a, b, c, d, distance) {
  const ab = difference(b, a), cd = difference(d, c), ac = difference(c, a);
  const determinant = cross(ab, cd);
  if (determinant !== 0) {
    const s = cross(ac, cd) / determinant, t = cross(ac, ab) / determinant;
    if (s >= 0 && s <= 1 && t >= 0 && t <= 1) return true;
  }
  return Math.min(pointDistance(a, c, d), pointDistance(b, c, d), pointDistance(c, a, b), pointDistance(d, a, b)) <= distance;
}

const pointAlong = ({ start, direction }, distance) => start.map((value, axis) => value + direction[axis] * distance);
const spanEnd = span => pointAlong(span, span.end - span.offset);

export function routePathsWithin(first, second, distance, firstHeight, secondHeight) {
  const spans = (route, height) => route.parts.flatMap(({ segment }) => segment.spans.map(span => {
    const start = span.start, end = spanEnd(span);
    return { start, end, base: Math.min(start[2], end[2]), top: Math.max(start[2], end[2]) + height };
  }));
  const contenders = spans(second, secondHeight);
  return spans(first, firstHeight).some(a => contenders.some(b => a.base < b.top && b.base < a.top &&
    closeSegments(a.start, a.end, b.start, b.end, distance + CLEARANCE_MARGIN_M)));
}

function clearanceStation(owner, contender) {
  const radius = owner.radius + contender.radius + CLEARANCE_MARGIN_M;
  const close = (a, b) => contender.spans.some(({ start, finish }) => closeSegments(a, b, start, finish, radius));
  // A downstream lane that approaches the contender again cannot release early.
  if (owner.outlet.spans.some(span => close(span.start, spanEnd(span)))) return undefined;
  for (const span of owner.connector.spans.toReversed()) {
    const end = spanEnd(span);
    if (!close(span.start, end)) continue;
    let low = 0, high = span.end - span.offset;
    // If a suffix can touch the other rail, every larger suffix can touch it too.
    while (high - low > STATION_RESOLUTION_M) {
      const mid = (low + high) / 2;
      if (close(pointAlong(span, mid), end)) low = mid;
      else high = mid;
    }
    return span.offset + high;
  }
  return 0;
}

/** Map each eligible committed movement to center stations for releasing conflicting entries. */
export function compileMovementClearance(map, controls, crossings, buildRoute, profiles) {
  const enabled = map.geometric_movement_clearance;
  requireValid(enabled === undefined || typeof enabled === "boolean", "Invalid geometric movement clearance option");
  if (!enabled) return null;
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const lateralLanes = new Set((map.lane_change_zones ?? []).flatMap(row => [row.source_lane_id, row.target_lane_id]));
  const compatible = new Map();
  for (const { id, incoming_lane_id: incoming, outgoing_lane_id: outgoing } of map.movements) {
    const permit = controls.permitted.get(id);
    const inLane = lanes.get(incoming), outLane = lanes.get(outgoing);
    if (permit?.groupId === undefined || permit.yieldRule || permit.junction || permit.singleLane || permit.railCrossing ||
      permit.flashStopControl || permit.cautionSpeed !== undefined || crossings.has(id) || outLane.successors.length ||
      inLane.filtering || outLane.filtering || lateralLanes.has(incoming) || lateralLanes.has(outgoing)) continue;
    const route = buildRoute([incoming, outgoing]);
    if (route.parts.length !== 3) continue;
    const shapes = inLane.allowed_types.filter(type => outLane.allowed_types.includes(type)).map(type => profiles.get(type));
    if (!shapes.length || shapes.some(shape => !shape)) continue;
    const radius = Math.max(...shapes.map(shape => Math.hypot(shape.length, shape.width) / 2));
    const spans = route.parts.flatMap(({ segment }) => segment.spans.map(span => ({ start: span.start, finish: spanEnd(span) })));
    compatible.set(id, { outletId: outgoing, radius, spans, connector: route.parts[1].segment, outlet: route.parts[2].segment });
  }
  const result = new Map();
  for (const [id, owner] of compatible) {
    const clearances = new Map();
    for (const other of controls.permitted.get(id).conflicts) {
      const contender = compatible.get(other);
      if (!contender || owner.outletId === contender.outletId) continue;
      const station = clearanceStation(owner, contender);
      if (station !== undefined && station < owner.connector.length) clearances.set(other, station);
    }
    if (clearances.size) result.set(id, clearances);
  }
  return result.size ? result : null;
}
