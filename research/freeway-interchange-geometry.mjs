// Geometry shared by the F1 connectors and signalised terminal movements.
import { CHORD_TOLERANCE_M, densifyAlignment } from './freeway-geometry.mjs';

const TAU = 2 * Math.PI;
export const GEOMETRY_EPSILON = 1e-9; // floating-point tolerance for coincident shapes and zero lengths
const origin = { x: 0, y: 0, z: 0, heading_rad: 0 };
const finite = (value) => Number.isFinite(value);
const cross = (ax, ay, bx, by) => ax * by - ay * bx;
const line = (length_m) => ({ kind: 'line', length_m });
const arc = (length_m, curvature_per_m) => ({ kind: 'arc', length_m, curvature_per_m });
const spiral = (length_m, curvature_start_per_m, curvature_end_per_m) =>
  ({ kind: 'clothoid', length_m, curvature_start_per_m, curvature_end_per_m });
const positiveElements = (elements) => elements.filter(({ length_m }) => length_m > GEOMETRY_EPSILON);
const fitError = (id, reason) => new Error(`connector ${id} does not fit: ${reason}`);

export const validateCurveSizes = (radius, spiralLength) => {
  if (!(finite(radius) && radius > 0)) throw new Error('connector radius_m must be positive and finite');
  if (!(finite(spiralLength) && spiralLength >= 0)) throw new Error('connector spiral_length_m must be nonnegative and finite');
};

function bend(radius, spiralLength, deflection) {
  const curvature = Math.sign(deflection) / radius;
  const arcLength = radius * Math.abs(deflection) - spiralLength;
  return positiveElements([spiral(spiralLength, 0, curvature), arc(arcLength, curvature), spiral(spiralLength, curvature, 0)]);
}

function assertClosure(id, start, end, elements) {
  const final = densifyAlignment(start, elements).centerline_m.at(-1);
  if (Math.hypot(final[0] - end.x, final[1] - end.y) > CHORD_TOLERANCE_M) {
    throw new Error(`internal: connector ${id} does not close at its destination`);
  }
}

export function filletConnector(id, start, end, { radius_m: radius, spiral_length_m: spiralLength, turn }) {
  validateCurveSizes(radius, spiralLength);
  if (turn !== 'left' && turn !== 'right') throw new Error(`connector ${id} needs turn left or right`);
  const sign = turn === 'left' ? 1 : -1;
  const headingChange = sign * (end.heading_rad - start.heading_rad);
  const angle = ((headingChange % TAU) + TAU) % TAU;
  const spiralAngle = spiralLength / (2 * radius);
  const sx = Math.cos(start.heading_rad), sy = Math.sin(start.heading_rad);
  const ex = Math.cos(end.heading_rad), ey = Math.sin(end.heading_rad);
  const det = cross(sx, sy, ex, ey);
  if (Math.abs(det) <= GEOMETRY_EPSILON || angle < 2 * spiralAngle - GEOMETRY_EPSILON) {
    throw fitError(id, 'parallel tangents or deflection shorter than the transition angles');
  }
  const dx = end.x - start.x, dy = end.y - start.y;
  const d0 = cross(dx, dy, ex, ey) / det;
  const d1 = cross(sx, sy, dx, dy) / det;
  const [xs, ys] = spiralLength === 0 ? [0, 0] : densifyAlignment(origin, [spiral(spiralLength, 0, 1 / radius)]).centerline_m.at(-1);
  const shift = ys - radius * (1 - Math.cos(spiralAngle));
  const abscissa = xs - radius * Math.sin(spiralAngle);
  const tangent = (radius + shift) * Math.tan(angle / 2) + abscissa;
  const a = d0 - tangent, b = d1 - tangent;
  if (Math.min(a, b) < -GEOMETRY_EPSILON) throw fitError(id, `needs T=${tangent} m, has ${Math.min(d0, d1)} m`);
  const delta = sign * angle;
  const elements = positiveElements([line(a), ...bend(radius, spiralLength, delta), line(b)]);
  assertClosure(id, start, end, elements);
  const output = { elements, T_m: tangent, a_m: Math.max(0, a), b_m: Math.max(0, b), delta_rad: delta };
  if (angle > Math.PI) {
    const curvature = sign / radius;
    const halfArc = arc((radius * angle - spiralLength) / 2, curvature);
    output.halves = [
      positiveElements([line(a), spiral(spiralLength, 0, curvature), halfArc]),
      positiveElements([{ ...halfArc }, spiral(spiralLength, curvature, 0), line(b)])
    ];
  }
  return output;
}

export function reverseConnector(id, start, end, { radius_m: radius, spiral_length_m: spiralLength }) {
  validateCurveSizes(radius, spiralLength);
  const headingChange = end.heading_rad - start.heading_rad;
  if (Math.abs(Math.sin(headingChange)) > GEOMETRY_EPSILON || Math.cos(headingChange) < 0) {
    throw fitError(id, 'reverse connector needs parallel poses pointing in the same direction');
  }
  const dx = end.x - start.x, dy = end.y - start.y;
  const c = Math.cos(start.heading_rad), s = Math.sin(start.heading_rad);
  const along = dx * c + dy * s;
  const lateral = -dx * s + dy * c;
  const offset = Math.abs(lateral);
  if (offset <= GEOMETRY_EPSILON && along > 0) {
    return { elements: [line(along)], T_m: 0, a_m: along, b_m: 0, delta_rad: 0 };
  }
  const sense = Math.sign(lateral);
  const shape = (angle) => {
    const elements = [...bend(radius, spiralLength, sense * angle), ...bend(radius, spiralLength, -sense * angle)];
    const point = elements.length ? densifyAlignment(origin, elements).centerline_m.at(-1) : [0, 0, 0];
    return { elements, x: point[0], y: Math.abs(point[1]) };
  };
  let low = spiralLength / radius;
  let high = Math.PI / 2;
  if (low >= high || offset < shape(low).y - GEOMETRY_EPSILON || offset > shape(high).y + GEOMETRY_EPSILON) {
    throw fitError(id, `no reverse curve can supply a lateral offset of ${offset} m`);
  }
  while (high - low > GEOMETRY_EPSILON) {
    const angle = (low + high) / 2;
    if (shape(angle).y < offset) low = angle;
    else high = angle;
  }
  const angle = (low + high) / 2;
  const solved = shape(angle);
  const a = along - solved.x;
  if (a < -GEOMETRY_EPSILON) throw fitError(id, `needs ${solved.x} m of lead, has ${along} m`);
  const elements = positiveElements([line(a), ...solved.elements]);
  assertClosure(id, start, end, elements);
  return { elements, T_m: solved.x, a_m: Math.max(0, a), b_m: 0, delta_rad: sense * angle };
}

export const same = (a, b) => Math.abs(a - b) <= GEOMETRY_EPSILON;
export const clampUnit = (value) => Math.min(1, Math.max(0, value));
const withinUnit = (value) => value >= -GEOMETRY_EPSILON && value <= 1 + GEOMETRY_EPSILON;
export const interpolate = (from, to, fraction) => from + (to - from) * fraction;

function pathShape(record, points, kind) {
  let station = 0;
  const segments = points.slice(1).map((end, index) => {
    const start = points[index];
    const dx = end[0] - start[0], dy = end[1] - start[1], dz = end[2] - start[2];
    const length = Math.hypot(dx, dy, dz);
    const segment = { index, start, end, dx, dy, dz, length, station, horizontal: Math.hypot(dx, dy) };
    station += length;
    return segment;
  });
  return { ...record, kind, length: station, segments: segments.filter((segment) => segment.horizontal > GEOMETRY_EPSILON) };
}

function intersections(a, b) {
  const ox = b.start[0] - a.start[0], oy = b.start[1] - a.start[1];
  const det = cross(a.dx, a.dy, b.dx, b.dy);
  if (Math.abs(det) > GEOMETRY_EPSILON * a.horizontal * b.horizontal) {
    const f = cross(ox, oy, b.dx, b.dy) / det;
    const g = cross(ox, oy, a.dx, a.dy) / det;
    return withinUnit(f) && withinUnit(g) ? { f: clampUnit(f), g: clampUnit(g) } : null;
  }
  if (Math.abs(cross(ox, oy, a.dx, a.dy)) > GEOMETRY_EPSILON * a.horizontal) return null;
  const f0 = (ox * a.dx + oy * a.dy) / a.horizontal ** 2;
  const f1 = f0 + (b.dx * a.dx + b.dy * a.dy) / a.horizontal ** 2;
  const first = Math.max(0, Math.min(f0, f1)), last = Math.min(1, Math.max(f0, f1));
  if (last < first - GEOMETRY_EPSILON) return null;
  const start = { f: clampUnit(first), g: clampUnit((first - f0) / (f1 - f0)) };
  if (same(first, last)) return start;
  return { start, end: { f: clampUnit(last), g: clampUnit((last - f0) / (f1 - f0)) } };
}

function crossingPoint(a, b, { f, g }) {
  return {
    x: a.start[0] + a.dx * f, y: a.start[1] + a.dy * f,
    z_a: a.start[2] + a.dz * f, z_b: b.start[2] + b.dz * g,
    s: a.station + a.length * f, t: b.station + b.length * g
  };
}

function guardedCrossing(map, a, b, hit) {
  const aStart = same(hit.s, 0), aEnd = same(hit.s, a.length);
  const bStart = same(hit.t, 0), bEnd = same(hit.t, b.length);
  if (a.terminal_id && a.terminal_id === b.terminal_id &&
      a.incoming_lane_id === b.incoming_lane_id) return true;
  const next = (up, down) => up.successors?.includes(down.id) ||
    up.outgoing_lane_id === down.id || down.incoming_lane_id === up.id;
  if ((aEnd && bStart && next(a, b)) || (bEnd && aStart && next(b, a))) return true;
  if (a.id === b.id) return false;
  const byPath = (path, shapes, station) => path.some((span) =>
    (shapes.kind === 'lane' ? span.lane_id : span.movement_id) === shapes.id &&
    span.start_s_m <= station + GEOMETRY_EPSILON && station <= span.end_s_m + GEOMETRY_EPSILON);
  if (map.path_conflicts?.some(({ paths }) => paths.some((path, index) =>
    byPath(path, a, hit.s) && paths.some((other, j) => j !== index && byPath(other, b, hit.t))))) return true;
  return !!map.merge_zones?.some(({ approach_lane_ids: approaches, hold_distance_m: hold }) =>
    approaches.includes(a.id) && approaches.includes(b.id) &&
    a.length - hit.s <= hold + GEOMETRY_EPSILON && b.length - hit.t <= hold + GEOMETRY_EPSILON);
}

function crossingRows(map, a, b) {
  const points = [];
  const overlaps = [];
  for (const first of a.segments) {
    for (const second of b.segments) {
      if (a === b && second.index <= first.index + 1) continue;
      const hit = intersections(first, second);
      if (!hit) continue;
      if (hit.start) {
        const start = crossingPoint(first, second, hit.start);
        const end = crossingPoint(first, second, hit.end);
        if (!(guardedCrossing(map, a, b, start) && guardedCrossing(map, a, b, end))) overlaps.push({ start, end });
      } else {
        const point = crossingPoint(first, second, hit);
        if ((a !== b || !same(point.s, point.t)) && !guardedCrossing(map, a, b, point) &&
            !points.some((other) => same(other.s, point.s) && same(other.t, point.t))) points.push(point);
      }
    }
  }
  overlaps.sort((one, two) => one.start.s - two.start.s || one.start.t - two.start.t);
  const runs = [];
  for (const part of overlaps) {
    const group = runs.find((run) => {
      const tail = run.at(-1);
      const [dx, dy] = [tail.end.x - tail.start.x, tail.end.y - tail.start.y];
      const [ex, ey] = [part.end.x - part.start.x, part.end.y - part.start.y];
      const collinear = Math.abs(cross(dx, dy, ex, ey)) <= GEOMETRY_EPSILON * Math.hypot(dx, dy) * Math.hypot(ex, ey);
      return collinear && same(tail.end.s, part.start.s) && same(tail.end.t, part.start.t) &&
        Math.sign(tail.end.t - tail.start.t) === Math.sign(part.end.t - part.start.t);
    });
    if (group) group.push(part);
    else runs.push([part]);
  }
  const row = ({ x, y, z_a, z_b }, dz_m = Math.abs(z_a - z_b)) => ({ a: a.id, b: b.id, x, y, z_a, z_b, dz_m });
  const isOnOverlap = ({ s, t }) => overlaps.some(({ start, end }) =>
    s >= start.s - GEOMETRY_EPSILON && s <= end.s + GEOMETRY_EPSILON &&
    same(t, interpolate(start.t, end.t, (s - start.s) / (end.s - start.s))));
  const rows = points.filter((point) => !isOnOverlap(point)).map((point) => row(point));
  for (const run of runs) {
    const first = run[0].start, last = run.at(-1).end;
    const dx = last.x - first.x, dy = last.y - first.y;
    const along = ({ x, y }) => ((x - first.x) * dx + (y - first.y) * dy) / (dx * dx + dy * dy);
    const piece = run.find(({ end }) => along(end) >= 0.5);
    const startFraction = along(piece.start);
    const f = (0.5 - startFraction) / (along(piece.end) - startFraction);
    const atMiddle = Object.fromEntries(['x', 'y', 'z_a', 'z_b'].map((key) =>
      [key, interpolate(piece.start[key], piece.end[key], f)]));
    const minimum = Math.min(...run.map(({ start, end }) => {
      const from = start.z_a - start.z_b, to = end.z_a - end.z_b;
      return from * to <= 0 ? 0 : Math.min(Math.abs(from), Math.abs(to));
    }));
    rows.push(row(atMiddle, minimum));
  }
  return rows;
}

export function findCrossings(map) {
  const paths = [
    ...map.lanes.map((lane) => pathShape(lane, lane.centerline_m, 'lane')),
    ...(map.movements ?? []).map((movement) => pathShape(movement, movement.path_m, 'movement'))
  ];
  const output = [];
  for (const [index, path] of paths.entries()) {
    if (path.element_role === 'connector') output.push(...crossingRows(map, path, path));
    for (const other of paths.slice(index + 1)) output.push(...crossingRows(map, path, other));
  }
  return output;
}

// F1-R15. Lane-change clearance view, including the larger bound for station-pair zones. This is not bridge clearance.
export const CROSSING_GAP_M = 4.25;
