const EPS = 1e-7;
const horizontalDistance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const interpolate = (a, b, fraction) => a.map((value, axis) => value + (b[axis] - value) * fraction);

export function siteExtent(area, project) {
  const { bounds, half_size_m: half, origin: { lat, lon } } = area;
  if (!bounds) return [[-half, -half], [half, half]];
  return [
    [project({ lat, lon: bounds.minlon })[0], project({ lat: bounds.minlat, lon })[1]],
    [project({ lat, lon: bounds.maxlon })[0], project({ lat: bounds.maxlat, lon })[1]],
  ];
}

export function inSiteExtent(point, [min, max]) {
  return point[0] >= min[0] && point[0] <= max[0] && point[1] >= min[1] && point[1] <= max[1];
}

function clipInterval(a, b, [min, max]) {
  let start = 0;
  let end = 1;
  for (const axis of [0, 1]) {
    const delta = b[axis] - a[axis];
    if (Math.abs(delta) < EPS) {
      if (a[axis] < min[axis] || a[axis] > max[axis]) return null;
      continue;
    }
    const left = (min[axis] - a[axis]) / delta;
    const right = (max[axis] - a[axis]) / delta;
    start = Math.max(start, Math.min(left, right));
    end = Math.min(end, Math.max(left, right));
  }
  return end > start ? [start, end] : null;
}

export function clipSiteRoad(vertices, bound) {
  const extent = typeof bound === "number" ? [[-bound, -bound], [bound, bound]] : bound;
  const pieces = [];
  let piece = [];
  function finish() {
    if (piece.length >= 2) pieces.push(piece);
    piece = [];
  }
  for (let index = 1; index < vertices.length; index++) {
    const first = vertices[index - 1], last = vertices[index];
    const interval = clipInterval(first.point, last.point, extent);
    if (!interval) {
      finish();
      continue;
    }
    const [start, end] = interval;
    if (horizontalDistance(first.point, last.point) * (end - start) < EPS) continue;
    if (start > 0) finish();
    if (!piece.length) piece.push(start === 0 ? first : { id: null, point: interpolate(first.point, last.point, start) });
    piece.push(end === 1 ? last : { id: null, point: interpolate(first.point, last.point, end) });
    if (end < 1) finish();
  }
  finish();
  return pieces;
}

export function roadLength(points) {
  return points.slice(1).reduce((length, point, index) => length + horizontalDistance(points[index], point), 0);
}

export function trimRoad(points, startM, endM) {
  const result = [];
  const limit = roadLength(points) - endM;
  let offset = 0;
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1], b = points[index];
    const length = horizontalDistance(a, b);
    if (length < EPS) continue;
    const start = Math.max(startM, offset), end = Math.min(limit, offset + length);
    if (end - start > EPS) {
      if (!result.length) result.push(interpolate(a, b, (start - offset) / length));
      result.push(interpolate(a, b, (end - offset) / length));
    }
    offset += length;
  }
  return result;
}

export function offsetSiteRoad(points, offsetM, { preserveVertices = false } = {}) {
  if (offsetM === 0) return points;
  const normals = points.slice(1).map((point, i) => {
    const length = horizontalDistance(points[i], point);
    return [-(point[1] - points[i][1]) / length, (point[0] - points[i][0]) / length];
  });
  const result = [];
  for (const [index, [x, y, z]] of points.entries()) {
    const after = normals[Math.min(index, normals.length - 1)];
    const before = normals[Math.max(0, index - 1)];
    const [nx, ny] = [before[0] + after[0], before[1] + after[1]];
    const divisor = 1 + before[0] * after[0] + before[1] * after[1];
    const [dx, dy] = divisor > 0.5 ? [nx / divisor, ny / divisor] : after;
    const point = [x + dx * offsetM, y + dy * offsetM, z];
    if (preserveVertices || !result.length || horizontalDistance(result.at(-1), point) > EPS) result.push(point);
  }
  return result;
}
