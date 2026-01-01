// Plane geometry for the compiler. Points are [x, y, z] metres; everything is measured in the horizontal plane and z is
// interpolated along the path. Lane offsetting and trimming reuse research/site-geometry.mjs (read-only).
export { offsetSiteRoad as offsetPolyline, trimRoad as trimPolyline, roadLength as polylineLength } from "../../research/site-geometry.mjs";

export const EPS = 1e-9;
export const distance2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function heading(from, to) {
  return Math.atan2(to[1] - from[1], to[0] - from[0]);
}

// Signed deflection from heading a to heading b in (-pi, pi]; left turns are positive.
export function deflection(a, b) {
  const d = b - a;
  return Math.atan2(Math.sin(d), Math.cos(d));
}

// Drops repeated points (shorter than `tolerance` apart) so every segment has a direction.
export function dedupe(points, tolerance = 1e-6) {
  const out = [];
  for (const point of points) if (!out.length || distance2(out.at(-1), point) > tolerance) out.push(point);
  return out;
}

// Adds z by linear interpolation along arc length between the first and last z of `points` (x, y only in).
export function withLinearZ(points, z0, z1) {
  const total = points.slice(1).reduce((sum, point, i) => sum + distance2(points[i], point), 0);
  let run = 0;
  return points.map((point, i) => {
    if (i) run += distance2(points[i - 1], point);
    return [point[0], point[1], total > 0 ? z0 + (z1 - z0) * run / total : z0];
  });
}

// Parameters (p, q) with a + p*ha = b - q*hb (both headings are unit vectors), or null when the lines are parallel.
export function lineMeeting(a, ha, b, hb) {
  const cross = ha[0] * hb[1] - ha[1] * hb[0];
  if (Math.abs(cross) < 1e-9) return null;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const p = (dx * hb[1] - dy * hb[0]) / cross;
  const q = (ha[0] * dy - ha[1] * dx) / cross;
  return { p, q, point: [a[0] + p * ha[0], a[1] + p * ha[1]] };
}

// A circular arc of lane-centre radius `radius` tangent to the incoming line (through `a`, unit heading `ha`) and the
// outgoing line (through `b`, heading `hb`). The path starts exactly at `a` and ends exactly at `b`; any distance between
// the end points and the tangent points is covered by straight pieces lying on the two lines, so the arc is tangent to both
// lane centre lines. Returns { ok: false, reason } when the arc does not fit between the lane ends.
export function fillet(a, ha, b, hb, radius, { maxStepM = 1 } = {}) {
  const meeting = lineMeeting(a, ha, b, hb);
  const theta = deflection(Math.atan2(ha[1], ha[0]), Math.atan2(hb[1], hb[0]));
  if (!meeting || Math.abs(theta) < 1e-6) return { ok: false, reason: "parallel", theta };
  const { p, q, point } = meeting;
  const tangent = radius * Math.tan(Math.abs(theta) / 2);
  if (p < tangent - 1e-9 || q < tangent - 1e-9) return { ok: false, reason: "does_not_fit", theta, tangent, p, q };
  const start = [point[0] - ha[0] * tangent, point[1] - ha[1] * tangent];
  const end = [point[0] + hb[0] * tangent, point[1] + hb[1] * tangent];
  const side = Math.sign(theta);
  const centre = [start[0] - ha[1] * radius * side, start[1] + ha[0] * radius * side];
  const arcLength = radius * Math.abs(theta);
  const steps = Math.max(2, Math.ceil(arcLength / maxStepM));
  const base = Math.atan2(start[1] - centre[1], start[0] - centre[0]);
  const arc = [];
  for (let i = 0; i <= steps; i++) {
    const angle = base + side * Math.abs(theta) * i / steps;
    arc.push([centre[0] + radius * Math.cos(angle), centre[1] + radius * Math.sin(angle)]);
  }
  arc[0] = start;
  arc[steps] = end;
  const path = dedupe([[a[0], a[1]], ...arc, [b[0], b[1]]]);
  path[0] = [a[0], a[1]];
  path[path.length - 1] = [b[0], b[1]];
  return { ok: true, path, theta, tangent, p, q, centre, radius, arcLength, start, end };
}

function segmentDistance(p1, p2, q1, q2) {
  const d1 = [p2[0] - p1[0], p2[1] - p1[1]], d2 = [q2[0] - q1[0], q2[1] - q1[1]], r = [p1[0] - q1[0], p1[1] - q1[1]];
  const a = d1[0] * d1[0] + d1[1] * d1[1], e = d2[0] * d2[0] + d2[1] * d2[1], f = d2[0] * r[0] + d2[1] * r[1];
  let s, t;
  const c = d1[0] * r[0] + d1[1] * r[1];
  const b = d1[0] * d2[0] + d1[1] * d2[1];
  const denom = a * e - b * b;
  s = denom > EPS ? Math.min(1, Math.max(0, (b * f - c * e) / denom)) : 0;
  t = e > EPS ? (b * s + f) / e : 0;
  if (t < 0) { t = 0; s = a > EPS ? Math.min(1, Math.max(0, -c / a)) : 0; }
  else if (t > 1) { t = 1; s = a > EPS ? Math.min(1, Math.max(0, (b - c) / a)) : 0; }
  return Math.hypot(p1[0] + d1[0] * s - (q1[0] + d2[0] * t), p1[1] + d1[1] * s - (q1[1] + d2[1] * t));
}

// Smallest horizontal distance between two polylines (0 when they cross).
export function polylineDistance(a, b) {
  let best = Infinity;
  for (let i = 1; i < a.length; i++) for (let j = 1; j < b.length; j++) {
    const d = segmentDistance(a[i - 1], a[i], b[j - 1], b[j]);
    if (d < best) best = d;
    if (best < EPS) return 0;
  }
  return best;
}

// Distance of a point from a polyline's nearest point (horizontal).
export function pointToPolyline(point, line) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) best = Math.min(best, segmentDistance(point, point, line[i - 1], line[i]));
  return best;
}

// Smallest radius of curvature along a polyline, from the circumradius of consecutive vertex triples. Collinear runs are infinite.
export function minRadius(points) {
  let best = Infinity;
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    const ab = distance2(a, b), bc = distance2(b, c), ca = distance2(c, a);
    const area2 = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    if (area2 < 1e-12) continue;
    best = Math.min(best, ab * bc * ca / (2 * area2));
  }
  return best;
}
