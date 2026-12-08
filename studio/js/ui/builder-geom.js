// Plane geometry for the road builder editor: points are [x, y] metres. Pure functions, no DOM.

export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function polylineLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += dist(points[i - 1], points[i]);
  return total;
}

// Nearest point of segment ab to p: { point, t (0..1), distance }.
export function projectOnSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2));
  const point = [a[0] + dx * t, a[1] + dy * t];
  return { point, t, distance: dist(p, point) };
}

// Nearest point of a polyline to p: { point, s (arc length from the start), index (segment), distance }.
export function projectOnPolyline(p, points) {
  let best = null, run = 0;
  for (let i = 1; i < points.length; i++) {
    const hit = projectOnSegment(p, points[i - 1], points[i]);
    const segment = dist(points[i - 1], points[i]);
    if (!best || hit.distance < best.distance - 1e-12) best = { point: hit.point, s: run + segment * hit.t, index: i - 1, distance: hit.distance };
    run += segment;
  }
  return best;
}

export function pointAtS(points, s) {
  let run = 0;
  for (let i = 1; i < points.length; i++) {
    const segment = dist(points[i - 1], points[i]);
    if (s <= run + segment || i === points.length - 1) {
      const t = segment === 0 ? 0 : Math.min(1, Math.max(0, (s - run) / segment));
      return { point: [points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t], index: i - 1 };
    }
    run += segment;
  }
  return { point: points[0], index: 0 };
}

// Proper intersection of segments p1p2 and q1q2: { point, t, u } (t along p, u along q), or null (parallel or apart).
export function segmentIntersection(p1, p2, q1, q2) {
  const rx = p2[0] - p1[0], ry = p2[1] - p1[1], sx = q2[0] - q1[0], sy = q2[1] - q1[1];
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) < 1e-12) return null;
  const qx = q1[0] - p1[0], qy = q1[1] - p1[1];
  const t = (qx * sy - qy * sx) / denominator, u = (qx * ry - qy * rx) / denominator;
  if (t < -1e-12 || t > 1 + 1e-12 || u < -1e-12 || u > 1 + 1e-12) return null;
  return { point: [p1[0] + rx * t, p1[1] + ry * t], t, u };
}

// Every crossing of two polylines: [{ point, sA, sB }] sorted by sA.
export function polylineIntersections(a, b) {
  const out = [];
  let runA = 0;
  for (let i = 1; i < a.length; i++) {
    const lengthA = dist(a[i - 1], a[i]);
    let runB = 0;
    for (let j = 1; j < b.length; j++) {
      const lengthB = dist(b[j - 1], b[j]);
      const hit = segmentIntersection(a[i - 1], a[i], b[j - 1], b[j]);
      if (hit) out.push({ point: hit.point, sA: runA + lengthA * hit.t, sB: runB + lengthB * hit.u });
      runB += lengthB;
    }
    runA += lengthA;
  }
  out.sort((x, y) => x.sA - y.sA);
  return out.filter((row, i) => !i || dist(row.point, out[i - 1].point) > 1e-6);
}

// Compass-free bearing: radians counter-clockwise from east, in [0, 2 pi).
export function bearing(from, to) {
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  return angle < 0 ? angle + 2 * Math.PI : angle;
}

export function boundsOf(points) {
  if (!points.length) return null;
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

export const round3 = value => Math.round(value * 1000) / 1000;

// Offsets a polyline to its left by `d` metres (negative: right), with mitred joins (the mitre is limited to 3 x |d|).
export function offsetPolyline(points, d) {
  if (points.length < 2) return points.map(p => [...p]);
  const normals = [];
  for (let i = 1; i < points.length; i++) {
    const length = dist(points[i - 1], points[i]) || 1;
    normals.push([-(points[i][1] - points[i - 1][1]) / length, (points[i][0] - points[i - 1][0]) / length]);
  }
  return points.map((point, i) => {
    const before = normals[Math.max(0, i - 1)], after = normals[Math.min(normals.length - 1, i)];
    let nx = before[0] + after[0], ny = before[1] + after[1];
    const length = Math.hypot(nx, ny);
    if (length < 1e-9) return [point[0] + before[0] * d, point[1] + before[1] * d];
    nx /= length; ny /= length;
    const cosHalf = Math.max(nx * before[0] + ny * before[1], 1 / 3);
    return [point[0] + nx * d / cosHalf, point[1] + ny * d / cosHalf];
  });
}

// The part of a polyline between arc length `from` and `to`.
export function sliceByS(points, from, to) {
  const total = polylineLength(points);
  const [a, b] = [Math.max(0, from), Math.min(total, to)];
  if (b - a < 1e-9) return [];
  const out = [pointAtS(points, a).point];
  let run = 0;
  for (let i = 1; i < points.length - 1; i++) {
    run += dist(points[i - 1], points[i]);
    if (run > a + 1e-9 && run < b - 1e-9) out.push(points[i]);
  }
  out.push(pointAtS(points, b).point);
  return out;
}
