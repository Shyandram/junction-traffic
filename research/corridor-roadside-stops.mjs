import { nativeCore } from "../physics/native-core.js";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { basisFor } from "./range-sensors.mjs";
import { indexIds, requireValid } from "./road-map.mjs";
import { poseAt } from "./route-geometry.mjs";
import { bodyBoundsFor } from "./vehicle-body-bounds.mjs";

const KINDS = new Set(["curb-parking", "illegal-stop", "obstruction"]);
const EPS = 1e-8;
const nativeRoadsideProjection = nativeCore?.projectRoadsideOccupancy;
if (nativeCore && typeof nativeRoadsideProjection !== "function") throw new Error("JUNCTION_NATIVE_CORE must export projectRoadsideOccupancy");
const SPAN_STRIDE = 9, SEGMENT_STRIDE = 7, BOX_STRIDE = 8, OCCUPANCY_STRIDE = 6;

function clip(range, origin, rate, min, max) {
  if (rate === 0) return origin > min + EPS && origin < max - EPS;
  const first = (min - origin) / rate;
  const last = (max - origin) / rate;
  range[0] = Math.max(range[0], Math.min(first, last));
  range[1] = Math.min(range[1], Math.max(first, last));
  return range[1] > range[0] + EPS;
}

function projections(segment, halfWidth, height, body, base, top, curve) {
  const results = [];
  for (const span of segment.spans) {
    const [x, y, z] = span.start;
    const [dx, dy, dz] = span.direction;
    const planar = Math.hypot(dx, dy);
    if (planar <= EPS) continue;
    // Adjacent butt-ended spans leave a wedge outside each turn. Mitred lanes reserve it as well.
    const extension = curve ? curve.cornerExtension / planar : 0;
    const range = [span.offset > 0 ? -extension : 0, span.end - span.offset + (span.end < segment.length ? extension : 0)];
    const gradeAllowance = extension * 0.3;
    if (!clip(range, z, dz, base - height - gradeAllowance, top + gradeAllowance)) continue;
    const u = dx / planar, v = dy / planar;
    const across = (body.y - y) * u - (body.x - x) * v;
    const alignment = Math.abs(u * body.ux + v * body.uy);
    const skew = Math.abs(u * body.uy - v * body.ux);
    const lateralRadius = body.halfWidth * alignment + body.halfLength * skew;
    const minLateral = across - lateralRadius, maxLateral = across + lateralRadius;
    if (minLateral >= halfWidth - EPS || maxLateral <= -halfWidth + EPS) continue;
    // A lane cross section is a lateral line segment translated along the span.
    // Clip the distance where that section intersects the stationary rectangle.
    const axes = [[u, v], [body.ux, body.uy], [-body.uy, body.ux]];
    const hits = axes.every(([nx, ny]) => {
      const radius = body.halfLength * Math.abs(nx * body.ux + ny * body.uy) +
        body.halfWidth * Math.abs(ny * body.ux - nx * body.uy) + halfWidth * Math.abs(ny * u - nx * v);
      return clip(range, (x - body.x) * nx + (y - body.y) * ny, dx * nx + dy * ny, -radius, radius);
    });
    if (hits) {
      if (curve) {
        // Conservatively block the whole lane over the object's projection onto the same
        // station axis used by the moving bodies' padded envelopes.
        return [curve.obstacleInterval(body)];
      }
      results.push({ from: span.offset + range[0], until: span.offset + range[1],
        min_lateral_m: minLateral, max_lateral_m: maxLateral });
    }
  }
  return results;
}

function projectionFor(road) {
  if (!nativeRoadsideProjection) {
    return (boxes, mapHit) => road.flatMap(entry => boxes.flatMap(({ body, base, top }) =>
      projections(entry.segment, entry.halfWidth, entry.height, body, base, top, entry.curve).map(interval => mapHit(entry, interval))));
  }
  const spanCount = road.reduce((count, { segment }) => count + segment.spans.length, 0);
  const spans = new Float64Array(spanCount * SPAN_STRIDE);
  const segments = new Float64Array(road.length * SEGMENT_STRIDE);
  let nextSpan = 0;
  road.forEach(({ segment, halfWidth, height, curve }, index) => {
    segments.set([nextSpan, segment.spans.length, segment.length, halfWidth, height, curve ? curve.cornerExtension : 0, curve ? 1 : 0],
      index * SEGMENT_STRIDE);
    for (const { start: [x, y, z], direction: [dx, dy, dz], offset, end } of segment.spans) {
      spans.set([x, y, z, dx, dy, dz, Math.hypot(dx, dy), offset, end], nextSpan * SPAN_STRIDE);
      nextSpan += 1;
    }
  });
  let footprints;
  return (boxes, mapHit) => {
    if (!boxes.length || !road.length) return [];
    const size = boxes.length * BOX_STRIDE;
    if (!footprints || footprints.length < size) footprints = new Float64Array(size);
    boxes.forEach(({ body: { x, y, ux, uy, halfLength, halfWidth }, base, top }, index) => {
      footprints.set([x, y, ux, uy, halfLength, halfWidth, base, top], index * BOX_STRIDE);
    });
    const packed = nativeRoadsideProjection(spans, segments, footprints.subarray(0, size));
    const hits = [];
    for (let i = 0; i < packed.length; i += OCCUPANCY_STRIDE) {
      const entry = road[packed[i]];
      // The curve converts the planar hit to its contiguous station axis.
      const interval = entry.curve ? entry.curve.obstacleInterval(boxes[packed[i + 1]].body) : {
        from: packed[i + 2], until: packed[i + 3], min_lateral_m: packed[i + 4], max_lateral_m: packed[i + 5],
      };
      hits.push(mapHit(entry, interval));
    }
    return hits;
  };
}

export function roadsideBody(actor) {
  const { pitch_rad: pitch = 0, roll_rad: roll = 0, height_m: height = 1.5,
    position_m: [x, y, z], yaw_rad: yaw } = actor;
  if (pitch === 0 && roll === 0 && actor.body_bounds_m === undefined) return { body: footprint(actor), base: z, top: z + height };
  const { min, max } = bodyBoundsFor(actor, height);
  const axes = basisFor(yaw, pitch, roll);
  const radii = min.map((value, axis) => (max[axis] - value) / 2);
  const center = min.map((value, axis) => value + radii[axis]);
  const radiusOn = ([nx, ny, nz]) => axes.reduce((sum, [ax, ay, az], index) =>
    sum + radii[index] * Math.abs(nx * ax + ny * ay + nz * az), 0);
  const [cx, cy, cz] = [x, y, z].map((value, axis) => axes.reduce((sum, direction, local) => sum + direction[axis] * center[local], value));
  const vertical = radiusOn([0, 0, 1]);
  const heading = [Math.cos(yaw), Math.sin(yaw), 0];
  const lateral = [-heading[1], heading[0], 0];
  return { body: footprint({ ...actor, position_m: [cx, cy, cz], length_m: 2 * radiusOn(heading), width_m: 2 * radiusOn(lateral) }),
    base: cz - vertical, top: cz + vertical };
}

function sweptRoadsideBodies(from, to) {
  let envelope = to;
  let rotationRadius = Math.hypot(to.length_m / 2, to.width_m / 2, to.height_m);
  if (from.body_bounds_m !== undefined || to.body_bounds_m !== undefined || from.length_m !== to.length_m ||
    from.width_m !== to.width_m || (from.height_m ?? 1.5) !== (to.height_m ?? 1.5)) {
    // Without physical substeps, the union covers the two shapes and their interpolated bounds.
    const first = bodyBoundsFor(from), last = bodyBoundsFor(to);
    const min = first.min.map((value, axis) => Math.min(value, last.min[axis]));
    const max = first.max.map((value, axis) => Math.max(value, last.max[axis]));
    envelope = { ...to, body_bounds_m: { min, max } };
    rotationRadius = Math.hypot(...min.map((value, axis) => Math.max(Math.abs(value), Math.abs(max[axis]))));
  }
  const movement = to.position_m.map((value, axis) => value - from.position_m[axis]);
  const distance = Math.hypot(...movement);
  requireValid(Number.isFinite(distance), `Invalid accident vehicle displacement: ${to.id}`);
  const angle = key => {
    const delta = (to[key] ?? 0) % (2 * Math.PI) - (from[key] ?? 0) % (2 * Math.PI);
    return Math.atan2(Math.sin(delta), Math.cos(delta));
  };
  const yaw = angle("yaw_rad"), pitch = angle("pitch_rad"), roll = angle("roll_rad");
  if (distance === 0 && yaw === 0 && pitch === 0 && roll === 0) return [roadsideBody(envelope)];
  // Keep a bounded number of intervals. Each proxy covers its whole interval even at the limit.
  const rotation = Math.abs(yaw) + Math.abs(pitch) + Math.abs(roll);
  const count = Math.min(32, Math.max(1, Math.ceil(distance / 2), Math.ceil(rotation / (Math.PI / 12))));
  const rotationPad = rotation / (2 * count) * rotationRadius;
  const halfTravel = movement.map(value => value / (2 * count));
  return Array.from({ length: count }, (_, i) => {
    const t = (i + 0.5) / count;
    const { body, base, top } = roadsideBody({ ...envelope,
      position_m: from.position_m.map((value, axis) => value + t * movement[axis]),
      yaw_rad: (from.yaw_rad % (2 * Math.PI)) + t * yaw,
      pitch_rad: (from.pitch_rad ?? 0) + t * pitch, roll_rad: ((from.roll_rad ?? 0) % (2 * Math.PI)) + t * roll });
    const [dx, dy, dz] = halfTravel;
    const halfLength = body.halfLength + Math.abs(dx * body.ux + dy * body.uy) + rotationPad;
    const halfWidth = body.halfWidth + Math.abs(dy * body.ux - dx * body.uy) + rotationPad;
    const verticalPad = Math.abs(dz) + rotationPad;
    const radius = Math.hypot(halfLength, halfWidth);
    const sweepBase = base - verticalPad, sweepTop = top + verticalPad;
    requireValid([body.x, body.y, radius, sweepBase, sweepTop].every(Number.isFinite), `Invalid swept vehicle footprint: ${to.id}`);
    return { body: { ...body, halfLength, halfWidth, radius }, base: sweepBase, top: sweepTop };
  });
}

export function compileRoadsideStops(map, buildRoute, profiles, duration, includeDisabled = false, curves) {
  const rows = map.roadside_stops === undefined ? [] : map.roadside_stops;
  indexIds(rows, "roadside stop");
  if (!rows.length && !includeDisabled) return { stops: [] };
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const road = new Map();
  function add(segment, types, width = 0) {
    if (!segment || road.has(segment)) return;
    const classes = types.map(type => profiles.get(type)).filter(Boolean);
    if (!classes.length) return;
    road.set(segment, { halfWidth: Math.max(width, ...classes.map(profile => profile.width)) / 2,
      height: Math.max(...classes.map(profile => profile.height ?? 1.5)), curve: curves?.get(segment.location.lane_id) });
  }
  for (const { id, successors, allowed_types: types, width_m: width } of lanes.values()) {
    add(buildRoute([id]).parts[0].segment, types, Number.isFinite(width) ? width : 0);
    for (const successor of successors) {
      const link = buildRoute([id, successor]).parts.find(({ segment }) => segment.location.lane_id === undefined);
      add(link?.segment, types.filter(type => lanes.get(successor).allowed_types.includes(type)));
    }
  }
  const projectOccupancy = projectionFor([...road].map(([segment, details]) => ({ segment, ...details })));
  function project(actor, profile, kind, previous) {
    const { body, base, top } = roadsideBody(actor);
    requireValid([body.x, body.y, body.radius, base, top].every(Number.isFinite), `Invalid stationary vehicle footprint: ${actor.id}`);
    const interval = { id: actor.id, type: actor.type, roadside_stop: true, speed_mps: 0,
      ...(profile && { braking_mps2: profile.braking, gap_m: profile.gap }), ...(kind && { [kind]: true }) };
    function occupiedBy(boxes) {
      return projectOccupancy(boxes, ({ segment }, bounds) => ({ segment, interval: { ...interval, ...bounds } }));
    }
    const projected = { actor, body, base, top, occupied: occupiedBy([{ body, base, top }]) };
    if (!previous) return projected;
    const footprints = sweptRoadsideBodies(previous, actor);
    return { ...projected, sweep: { actor, footprints, occupied: occupiedBy(footprints) } };
  }
  const stops = [];
  for (const { id, lane_id: laneId, type, s_m: station, lateral_offset_m: offset, kind, clear_tick: clearTick } of rows) {
    const lane = lanes.get(laneId), profile = profiles.get(type);
    requireValid(lane && profile && Number.isFinite(lane.width_m) && lane.width_m > 0 && KINDS.has(kind), `Invalid roadside stop ${id}`);
    const route = buildRoute([laneId]);
    const halfLength = profile.length / 2, halfWidth = profile.width / 2;
    requireValid(Number.isFinite(station) && station >= halfLength && station <= route.length - halfLength &&
      Number.isFinite(offset) && (clearTick === undefined || Number.isSafeInteger(clearTick) && clearTick > 0 && clearTick <= duration),
    `Invalid position or clearance tick for roadside stop ${id}`);
    const anchor = poseAt(route, station, 0, true);
    requireValid(Math.abs(anchor.pitch_rad) <= EPS, `Roadside stop ${id} requires a level parking surface`);
    requireValid(kind !== "curb-parking" || Math.abs(offset) - halfWidth >= lane.width_m / 2 - EPS,
      `Curb parking ${id} occupies the travel lane`);
    const [x, y, z] = anchor.position_m;
    const height = profile.height ?? 1.5;
    const actor = { ...anchor, id, type, source_track_id: id, valid: true, length_m: profile.length, width_m: profile.width,
      height_m: height, roadside_stop_kind: kind, lateral_offset_m: offset,
      position_m: [x - Math.sin(anchor.yaw_rad) * offset, y + Math.cos(anchor.yaw_rad) * offset, z] };
    const projected = project(actor, profile);
    requireValid(!stops.some(stop => projected.base < stop.top && projected.top > stop.base && footprintsOverlap(projected.body, stop.body)),
      `Roadside stops overlap at ${id}`);
    stops.push({ ...projected, clearTick });
  }
  return { stops, projectDisabled: (actor, profile, previous) => project(actor, profile, "disabled_vehicle", previous),
    projectObject: (actor, previous) => project(actor, undefined, actor.type === "pedestrian" ? "road_pedestrian" : "road_object", previous) };
}

export function projectRoadsideStops(route, stops, halfWidth, height) {
  if (!stops.length) return [];
  const project = projectionFor(route.parts.map(({ segment, offset }) => ({ segment, offset, halfWidth, height })));
  return stops.flatMap(({ actor, body, base, top, clearTick, footprints = [{ body, base, top }] }) =>
    project(footprints, ({ offset }, interval) => ({
      start: interval.from + offset, end: interval.until + offset, actorId: actor.id, clearTick,
    })));
}
