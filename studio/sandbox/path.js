// Route geometry for the sandbox: a polyline built from lane centerlines and movement paths, with
// arc length, pose, projection of world points into (s, d) and per-piece lane lookup.

export class RoutePath {
  constructor(points, pieces) {
    this.points = points;
    this.pieces = pieces; // { kind: "lane" | "movement", id, s0, s1, lane }
    this.cum = [0];
    for (let i = 1; i < points.length; i++) {
      this.cum.push(this.cum[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    }
    this.length = this.cum.at(-1);
  }

  segmentAt(s) {
    let low = 0;
    let high = this.cum.length - 2;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.cum[mid] <= s) low = mid;
      else high = mid - 1;
    }
    return Math.max(0, low);
  }

  pose(s) {
    const clamped = Math.max(0, Math.min(this.length, s));
    const i = this.segmentAt(clamped);
    const a = this.points[i];
    const b = this.points[i + 1] ?? a;
    const length = (this.cum[i + 1] ?? this.cum[i]) - this.cum[i];
    const t = length > 0 ? (clamped - this.cum[i]) / length : 0;
    const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const dz = (b[2] ?? 0) - (a[2] ?? 0);
    // Extrapolate beyond the ends along the end segments.
    const extra = s - clamped;
    return {
      x: a[0] + (b[0] - a[0]) * t + Math.cos(yaw) * extra,
      y: a[1] + (b[1] - a[1]) * t + Math.sin(yaw) * extra,
      z: (a[2] ?? 0) + dz * t,
      yaw,
      pitch: length > 0 ? Math.atan2(dz, length) : 0,
    };
  }

  // World pose with lateral offset d (left positive).
  offsetPose(s, d) {
    const pose = this.pose(s);
    return { ...pose, x: pose.x - Math.sin(pose.yaw) * d, y: pose.y + Math.cos(pose.yaw) * d };
  }

  // Curvature magnitude near s from heading change over a window.
  curvature(s, window = 6) {
    const a = this.pose(s - window / 2).yaw;
    const b = this.pose(s + window / 2).yaw;
    return Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a))) / window;
  }

  pieceAt(s) {
    const pieces = this.pieces;
    if (pieces.length < 6) {
      for (const piece of pieces) if (s >= piece.s0 - 1e-6 && s < piece.s1) return piece;
      return pieces[pieces.length - 1];
    }
    // Pieces tile the path in order: binary search on s0.
    let low = 0;
    let high = pieces.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (pieces[mid].s0 - 1e-6 <= s) low = mid;
      else high = mid - 1;
    }
    return pieces[low];
  }

  // Closest point within [from, to] arc length range. Returns { s, d, distance, z }.
  project(x, y, from = 0, to = this.length) {
    let best = null;
    const start = this.segmentAt(Math.max(0, from));
    const end = this.segmentAt(Math.min(this.length, to));
    for (let i = start; i <= end && i < this.points.length - 1; i++) {
      const a = this.points[i];
      const b = this.points[i + 1];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const length2 = dx * dx + dy * dy;
      if (length2 === 0) continue;
      let t = ((x - a[0]) * dx + (y - a[1]) * dy) / length2;
      const extendStart = i === 0;
      const extendEnd = i === this.points.length - 2;
      t = Math.max(extendStart ? -2 : 0, Math.min(extendEnd ? 3 : 1, t));
      const px = a[0] + dx * t;
      const py = a[1] + dy * t;
      const distance = Math.hypot(x - px, y - py);
      if (!best || distance < best.distance) {
        const length = Math.sqrt(length2);
        best = {
          s: this.cum[i] + t * length,
          d: (dx * (y - a[1]) - dy * (x - a[0])) / length,
          distance,
          z: (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * Math.max(0, Math.min(1, t)),
          yaw: Math.atan2(dy, dx),
        };
      }
    }
    return best;
  }

  // Arc lengths where the path crosses a 2D segment [p, q].
  crossings(p, q) {
    const hits = [];
    for (let i = 0; i < this.points.length - 1; i++) {
      const hit = segmentIntersection(this.points[i], this.points[i + 1], p, q);
      if (hit) hits.push(this.cum[i] + hit.t * (this.cum[i + 1] - this.cum[i]));
    }
    return hits;
  }

  // Arc length ranges inside a polygon (sampled).
  insideRanges(polygon, step = 0.5) {
    const ranges = [];
    let start = null;
    for (let s = 0; s <= this.length; s += step) {
      const { x, y } = this.pose(s);
      const inside = pointInPolygon(x, y, polygon);
      if (inside && start === null) start = s;
      if (!inside && start !== null) {
        ranges.push([start, s]);
        start = null;
      }
    }
    if (start !== null) ranges.push([start, this.length]);
    return ranges;
  }
}

export function segmentIntersection(a, b, c, d) {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const sx = d[0] - c[0];
  const sy = d[1] - c[1];
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) < 1e-9) return null;
  const qx = c[0] - a[0];
  const qy = c[1] - a[1];
  const t = (qx * sy - qy * sx) / denominator;
  const u = (qx * ry - qy * rx) / denominator;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u };
}

export function pointInPolygon(x, y, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function pushPoints(target, points) {
  for (const point of points) {
    const last = target.at(-1);
    const p = [point[0], point[1], point[2] ?? 0];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.05) target.push(p);
  }
}

// Build a route path from lane ids, inserting the movement that joins consecutive lanes when present.
export function buildRoutePath(map, laneIds) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const points = [];
  const pieces = [];
  const length = () => {
    let total = 0;
    for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    return total;
  };
  for (let i = 0; i < laneIds.length; i++) {
    const lane = lanes.get(laneIds[i]);
    if (!lane?.centerline_m?.length) throw new Error(`沙盒路線找不到車道 ${laneIds[i]}`);
    if (i > 0) {
      const movement = (map.movements ?? []).find(item => item.incoming_lane_id === laneIds[i - 1] && item.outgoing_lane_id === laneIds[i]);
      if (movement?.path_m?.length >= 2) {
        const s0 = length();
        pushPoints(points, movement.path_m);
        pieces.push({ kind: "movement", id: movement.id, movement, lane: lanes.get(laneIds[i - 1]), s0, s1: length() });
      }
    }
    const s0 = length();
    pushPoints(points, lane.centerline_m);
    pieces.push({ kind: "lane", id: lane.id, lane, s0, s1: length() });
  }
  // Pieces share endpoints; fix ranges so they tile the path.
  for (let i = 0; i < pieces.length - 1; i++) pieces[i].s1 = pieces[i + 1].s0;
  pieces.at(-1).s1 = Infinity;
  return new RoutePath(points, pieces);
}
