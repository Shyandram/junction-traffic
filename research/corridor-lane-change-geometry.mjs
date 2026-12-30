import { requireValid } from "./road-map.mjs";
import { poseAt } from "./route-geometry.mjs";

const EPS = 1e-7;
const PATH_MARGIN_M = 2.75;
const VERTICAL_CLEARANCE_M = 4;
const LOCAL_DISTANCE_M = 10;
const ENDPOINT_ALLOWANCE_M = 0.75;
const MAX_HEADING_DIFF = Math.cos(8 * Math.PI / 180);
const COMPACT_YAW_SLOPE = Math.tan(Math.PI / 6);
const QUINTIC_MAX_SLOPE = 1.875;
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const minus = (a, b) => a.map((value, i) => value - b[i]);
const divided = (vector, divisor) => vector.map(value => value / divisor);

function intersectsInterior(a, b, limits) {
  let first = 0;
  let last = 1;
  for (let i = 0; i < limits.length; i++) {
    const [min, max] = limits[i];
    const change = b[i] - a[i];
    if (Math.abs(change) <= EPS) {
      if (a[i] <= min + EPS || a[i] >= max - EPS) return false;
      continue;
    }
    const t0 = (min - a[i]) / change;
    const t1 = (max - a[i]) / change;
    first = Math.max(first, Math.min(t0, t1));
    last = Math.min(last, Math.max(t0, t1));
    if (last - first <= EPS) return false;
  }
  return true;
}

function intersectsPath(points, project, limits) {
  let previous = project(points[0]);
  for (const point of points.slice(1)) {
    const next = project(point);
    if (intersectsInterior(previous, next, limits)) return true;
    previous = next;
  }
  return false;
}

function lineSlice(part, start, end) {
  if (end <= start + EPS) return null;
  const { route, spans } = part;
  return [position(route, start), ...spans.filter(span => span.offset > start && span.offset < end).map(span => span.start), position(route, end)];
}

// [min x, min y, max x, max y] of a path.
const boxes = new WeakMap();
const boxOf = points => boxes.get(points) ?? boxes.set(points, points.reduce(([x0, y0, x1, y1], [x, y]) =>
  [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)], [Infinity, Infinity, -Infinity, -Infinity])).get(points);

function validateClearPaths(otherPaths, own, origin, axis, normal, bounds, id) {
  // No point of the interval lies further out from its start than this, whatever its height (|axis z| <= 0.15).
  const reach = 1 + 1.2 * bounds.flat().reduce((sum, value) => sum + Math.abs(value), 0);
  const far = ([x0, y0, x1, y1]) => x0 > origin[0] + reach || x1 < origin[0] - reach || y0 > origin[1] + reach || y1 < origin[1] - reach;
  const project = point => {
    const offset = minus(point, origin);
    const forward = dot(offset, axis);
    return [forward, dot(offset, normal), offset[2] - forward * axis[2]];
  };
  const paths = otherPaths.filter(path => !far(boxOf(path.points)));
  for (const { part, start, end } of own) {
    const before = lineSlice(part, 0, Math.max(0, start));
    const after = lineSlice(part, Math.min(part.route.length, end), part.route.length);
    if (before) paths.push({ id: part.lane, points: before });
    if (after) paths.push({ id: part.lane, points: after });
  }
  for (const path of paths) {
    requireValid(!intersectsPath(path.points, project, bounds), `${path.id} crosses lane-change interval: ${id}`);
  }
}

const position = (route, station) => poseAt(route, station, 0).position_m;

// then: the lanes the interval runs on into (driven car only); the stations then count along all of them.
function interval(lane, bounds, buildRoute, id, then = []) {
  const route = buildRoute([lane, ...then]);
  requireValid(Array.isArray(bounds) && bounds.length === 2 && bounds.every(Number.isFinite) &&
    bounds[0] >= 0 && bounds[0] < bounds[1] && bounds[1] <= route.length, `Invalid lane-change interval: ${id}`);
  const [start, end] = bounds;
  return { lane, start, end, route,
    spans: route.parts.flatMap(part => part.segment.spans.map(span => ({ ...span, offset: part.offset + span.offset, end: part.offset + span.end }))) };
}

function straightAxis(part, id) {
  const origin = position(part.route, part.start);
  const axis = divided(minus(position(part.route, part.end), origin), part.end - part.start);
  requireValid(Math.abs(Math.hypot(...axis) - 1) <= EPS && Math.abs(axis[2]) <= 0.15 &&
    part.spans.every(span => span.end <= part.start || span.offset >= part.end ||
      span.direction.every((value, i) => Math.abs(value - axis[i]) <= EPS)), `Expected straight aligned lane-change geometry: ${id}`);
  return { origin, axis };
}

function compileStraight(source, target, paths, id, compact) {
  const from = straightAxis(source, id);
  const to = straightAxis(target, id);
  const shift = target.start - source.start;
  const lateral = minus(to.origin, from.origin);
  const width = Math.hypot(...lateral);
  requireValid(Math.abs(source.end + shift - target.end) <= EPS &&
    from.axis.every((value, i) => Math.abs(value - to.axis[i]) <= EPS) &&
    Math.abs(lateral[2]) <= EPS && Math.abs(dot(lateral, from.axis)) <= EPS && width >= 3 && width <= 5,
  `Expected aligned adjacent lane-change intervals: ${id}`);
  const own = [source, target].map(part => ({ part, start: part.start, end: part.end }));
  validateClearPaths(paths, own, from.origin, from.axis, divided(lateral, width),
    [[0, source.end - source.start], [-PATH_MARGIN_M, width + PATH_MARGIN_M], [-VERTICAL_CLEARANCE_M, VERTICAL_CLEARANCE_M]], id);
  return { width, axis: from.axis, lateral, maxRatio: 1, minRatio: 1, targetAt: station => station + shift, ratioAt: () => 1,
    ...(compact && { compactRun: QUINTIC_MAX_SLOPE * width / (COMPACT_YAW_SLOPE * Math.hypot(...from.axis.slice(0, 2))),
      targetNormalRate: 0 }) };
}

function piecewiseMap(stations, index) {
  function spanAt(station) {
    let low = 0;
    let high = stations.length - 2;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (station < stations[middle + 1][index]) high = middle;
      else low = middle + 1;
    }
    return low;
  }
  const ratios = stations.slice(1).map((point, i) => (point[1 - index] - stations[i][1 - index]) / (point[index] - stations[i][index]));
  return {
    ratios,
    ratioAt: station => ratios[spanAt(station)],
    stationAt(station) {
      const i = spanAt(station);
      return stations[i][1 - index] + (station - stations[i][index]) * ratios[i];
    },
  };
}

function validateNearbyDirection(cells, current, direction, key, id) {
  for (let i = cells.length - 1; i >= 0 && cells[i].end >= current - LOCAL_DISTANCE_M; i--) {
    requireValid(dot(cells[i][key], direction) >= MAX_HEADING_DIFF, `Excess curvature near lane-change station: ${id}`);
  }
}

function compactRunInCell(axis, otherAxis, across, offsets, ratio) {
  const sourceForward = Math.hypot(axis[0], axis[1]);
  const along = [axis[0] / sourceForward, axis[1] / sourceForward, 0];
  const targetForward = ratio * dot(otherAxis, along);
  const targetSide = ratio * Math.abs(dot(otherAxis, across));
  // Bound both signs of the lateral slope relative to the local source tangent.
  const slack = Math.min(sourceForward * COMPACT_YAW_SLOPE, targetForward * COMPACT_YAW_SLOPE - targetSide);
  const transition = Math.max(...offsets.map(offset => Math.abs(dot(offset, across)) + COMPACT_YAW_SLOPE * Math.abs(dot(offset, along))));
  return slack > 0 ? QUINTIC_MAX_SLOPE * transition / slack : Infinity;
}

function compileCurved(source, target, paths, pairs, id, compact) {
  requireValid(Array.isArray(pairs) && pairs.length >= 2 && pairs.every((pair, i) =>
    Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite) &&
    (i === 0 || pair[0] > pairs[i - 1][0] + EPS && pair[1] > pairs[i - 1][1] + EPS)), `Invalid lane-change station pairs: ${id}`);
  requireValid(pairs[0][0] === source.start && pairs[0][1] === target.start &&
    pairs.at(-1)[0] === source.end && pairs.at(-1)[1] === target.end, `Lane-change station pairs must match both interval endpoints: ${id}`);
  const table = pairs.map(pair => [...pair]);
  const forward = piecewiseMap(table, 0);
  const backward = piecewiseMap(table, 1);
  const minRatio = forward.ratios.reduce((min, ratio) => Math.min(min, ratio), Infinity);
  const maxRatio = forward.ratios.reduce((max, ratio) => Math.max(max, ratio), 0);
  requireValid(minRatio >= 0.85 && maxRatio <= 1.15, `Invalid lane-change station pairs scale: ${id}`);
  const breaks = [source.start, source.end, ...table.map(pair => pair[0]), ...source.spans.map(span => span.offset),
    ...target.spans.map(span => backward.stationAt(span.offset))].filter(s => s > source.start + EPS && s < source.end - EPS).sort((a, b) => a - b);
  const stations = [source.start];
  for (const value of breaks) if (value > stations.at(-1) + EPS) stations.push(value);
  stations.push(source.end);
  const cells = [];
  let side = null;
  let width = 0;
  let compactRun = 0;
  let targetNormalRate = 0;
  for (let i = 1; i < stations.length; i++) {
    const start = stations[i - 1];
    const end = stations[i];
    const targetStart = forward.stationAt(start);
    const targetEnd = forward.stationAt(end);
    const from = position(source.route, start);
    const to = position(source.route, end);
    const targetFrom = position(target.route, targetStart);
    const targetTo = position(target.route, targetEnd);
    const axis = poseAt(source.route, (start + end) / 2, 1).velocity_mps;
    const otherAxis = poseAt(target.route, (targetStart + targetEnd) / 2, 1).velocity_mps;
    requireValid(dot(axis, otherAxis) >= MAX_HEADING_DIFF && Math.abs(axis[2]) <= 0.15 && Math.abs(otherAxis[2]) <= 0.15,
      `Incompatible lane-change station headings: ${id}`);
    validateNearbyDirection(cells, start, axis, "axis", id);
    validateNearbyDirection(cells, start, otherAxis, "otherAxis", id);
    cells.push({ end, axis, otherAxis });
    const across = divided([-axis[1], axis[0], 0], Math.hypot(axis[0], axis[1]));
    const offsets = [minus(targetFrom, from), minus(targetTo, to)];
    side ??= Math.sign(dot(offsets[0], across));
    const normal = across.map(value => value * side);
    const widths = offsets.map(offset => dot(offset, normal));
    const separations = offsets.map(([x, y]) => Math.hypot(x, y));
    // In an arc, the sampled tangent is a chord; its perpendicular projection understates station separation.
    requireValid(offsets.every((offset, j) => widths[j] > 0 && separations[j] >= 3 - EPS && separations[j] <= 5 + EPS &&
      Math.abs(offset[2]) <= 0.25 + EPS && Math.abs(dot(offset, axis)) <= 0.5 + EPS && Math.abs(dot(offset, otherAxis)) <= 0.5 + EPS),
    `Expected aligned adjacent lane-change stations: ${id}`);
    width = Math.max(width, ...separations);
    if (compact) {
      const ratio = forward.ratioAt((start + end) / 2);
      compactRun = Math.max(compactRun, compactRunInCell(axis, otherAxis, across, offsets, ratio));
      targetNormalRate = Math.max(targetNormalRate, ratio * Math.abs(dot(otherAxis, across)));
    }
    const forwardOffsets = [0, end - start, dot(minus(targetFrom, from), axis), dot(minus(targetTo, from), axis)];
    // Nearby pieces of the paired rails pass through the strip by design.
    // Keep the exemption local in station and bounded at the zone endpoints.
    const own = [[source, start, end], [target, targetStart, targetEnd]].map(([part, first, last]) => ({ part,
      start: Math.max(part.start - ENDPOINT_ALLOWANCE_M, first - LOCAL_DISTANCE_M),
      end: Math.min(part.end + ENDPOINT_ALLOWANCE_M, last + LOCAL_DISTANCE_M),
    }));
    validateClearPaths(paths, own, from, axis, normal, [[Math.min(...forwardOffsets), Math.max(...forwardOffsets)],
      [-PATH_MARGIN_M, Math.max(...widths) + PATH_MARGIN_M], [-VERTICAL_CLEARANCE_M - 0.25, VERTICAL_CLEARANCE_M + 0.25]], id);
  }
  return { curved: true, width, maxRatio, minRatio, targetAt: forward.stationAt, ratioAt: forward.ratioAt,
    ...(compact && { compactRun, targetNormalRate }) };
}

export function compileLaneChangeGeometry(row, buildRoute, paths, compact = false) {
  const source = interval(row.source_lane_id, row.source_s_m, buildRoute, row.id, row.source_then);
  const target = interval(row.target_lane_id, row.target_s_m, buildRoute, row.id, row.target_then);
  const geometry = row.station_pairs_m === undefined ? compileStraight(source, target, paths, row.id, compact) :
    compileCurved(source, target, paths, row.station_pairs_m, row.id, compact);
  requireValid(!compact || Number.isFinite(geometry.compactRun), `No feasible compact lane-change heading: ${row.id}`);
  return { source, target, ...geometry };
}
