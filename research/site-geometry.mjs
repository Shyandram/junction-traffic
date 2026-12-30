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

// A mapped road turns at points; a vehicle turns along a curve. Each vertex turning more than a path's samples do
// (BEND_RAD) is rounded by an arc: the widest whose ends stay on the two segments
// (half of one that ends at another vertex: what is left between two arcs, or an arc and a slight bend, must be long enough
// for an offset lane not to turn back on itself) and which leaves the mapped line by no more than `aside`, so that a lane stays inside its carriageway. Where that radius is
// under `least` the vertex stays as mapped. -> { points, tight: metres from the start of each such vertex }.
const BEND_RAD = 6 * Math.PI / 180;
export function smoothBends(points, least, aside) {
  const road = points.filter((p, i) => !i || horizontalDistance(points[i - 1], p) > 1e-3);
  const turns = road.map((p, i) => {
    if (!i || i === road.length - 1) return 0;
    const [a, b] = [road[i - 1], road[i + 1]], turn = Math.atan2(b[1] - p[1], b[0] - p[0]) - Math.atan2(p[1] - a[1], p[0] - a[0]);
    return Math.atan2(Math.sin(turn), Math.cos(turn));
  });
  const out = [road[0]], tight = [];
  let along = 0;
  for (let i = 1; i < road.length - 1; i++) {
    const p = road[i], turn = Math.abs(turns[i]);
    along += horizontalDistance(road[i - 1], p);
    if (turn <= BEND_RAD) { out.push(p); continue; }
    const share = j => j === 0 || j === road.length - 1 ? 1 : 2;
    const room = Math.min(horizontalDistance(road[i - 1], p) / share(i - 1), horizontalDistance(p, road[i + 1]) / share(i + 1));
    const radius = Math.min(room / Math.tan(turn / 2), aside / (1 / Math.cos(turn / 2) - 1));
    if (!(radius >= least)) { out.push(p); tight.push(along); continue; }
    const tangent = radius * Math.tan(turn / 2), steps = Math.ceil(turn / BEND_RAD * 2);
    const from = interpolate(p, road[i - 1], tangent / horizontalDistance(p, road[i - 1])), to = interpolate(p, road[i + 1], tangent / horizontalDistance(p, road[i + 1]));
    const h = Math.atan2(p[1] - from[1], p[0] - from[0]), sign = Math.sign(turns[i]);
    for (let k = 0; k <= steps; k++) {
      const swept = turn * k / steps, chord = 2 * radius * Math.sin(swept / 2), heading = h + sign * swept / 2;
      const z = from.length > 2 ? [from[2] + (to[2] - from[2]) * k / steps] : [];
      out.push(k === steps ? to : [from[0] + chord * Math.cos(heading), from[1] + chord * Math.sin(heading), ...z]);
    }
  }
  if (road.length > 1) out.push(road.at(-1));
  // Where two arcs meet, a few centimetres can be left between them, which a lane offset inwards runs backwards over: a
  // point that close to the last one is dropped (half a sample of the tightest arc, shorter than any the arcs have).
  const gap = out.length > road.length ? least * BEND_RAD / 2 : 1e-3, kept = [out[0]];
  for (const p of out.slice(1, -1)) if (horizontalDistance(kept.at(-1), p) > gap) kept.push(p);
  if (out.length > 1) {
    if (kept.length > 1 && horizontalDistance(kept.at(-1), out.at(-1)) <= gap) kept.pop();
    kept.push(out.at(-1));
  }
  return { points: kept, tight };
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
