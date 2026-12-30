// CPU mesh builder. Vertex layout: position(3) normal(3) color(4) = 10 floats.
// Color alpha above 1.5 marks an emissive (unlit) vertex; its real alpha is (a - 2).
import { hexToRgb, v3 } from "./math.js";

export const STRIDE = 10;

// Surface material ids for the realistic shader. They travel in the length of the normal
// (|n| = 1 + material + parameter), which the lighting normalizes away, so the default look is unchanged.
export const MATERIAL = {
  generic: 0, asphalt: 1, paint: 2, concrete: 3, ground: 4, paver: 5, metal: 6, wall: 7, water: 8, area: 9,
  roof: 10, gravel: 11,
  // Concrete that the realistic view tells apart (surface-textures.js): kerb stones and the ground of open lots. Codes of their
  // own, because the fraction of a code varies across smoothly shaded faces (scenery.js shadedQuad).
  kerb: 12, yard: 13,
};

// A 90 mm steel rail head with a shallow crown, expressed as lateral offset and height below its top.
export const RAIL_HEAD = [[-0.045, -0.017], [-0.037, -0.004], [-0.024, 0],
  [0.024, 0], [0.037, -0.004], [0.045, -0.017]];

export class MeshBuilder {
  constructor() {
    this.data = [];
    this.material = 0; // set before emitting geometry; may carry a fractional parameter (e.g. wall floor height / 10)
  }

  get vertexCount() {
    return this.data.length / STRIDE;
  }

  vertex(p, n, c) {
    const s = 1 + this.material;
    this.data.push(p[0], p[1], p[2], n[0] * s, n[1] * s, n[2] * s, c[0], c[1], c[2], c[3]);
  }

  triangle(a, b, c, color, normal) {
    const n = normal ?? v3.normalize(v3.cross(v3.sub(b, a), v3.sub(c, a)));
    this.vertex(a, n, color);
    this.vertex(b, n, color);
    this.vertex(c, n, color);
  }

  quad(a, b, c, d, color, normal) {
    const n = normal ?? v3.normalize(v3.cross(v3.sub(b, a), v3.sub(c, a)));
    this.triangle(a, b, c, color, n);
    this.triangle(a, c, d, color, n);
  }

  // A quad of a round thing, shaded smoothly: a normal for each corner. Between two normals the length that carries the material
  // shrinks, so half a unit is added to it (metal and generic paint have no parameter there).
  smoothQuad(corners, normals, color) {
    const material = this.material;
    this.material = Math.floor(material) + 0.5;
    for (const i of [0, 1, 2, 0, 2, 3]) this.vertex(corners[i], normals[i], color);
    this.material = material;
  }

  // A round pipe along a path that lies in one plane; `across` is square to that plane.
  pipe(path, radius, color, endRadius = radius, across = [0, 0, 1], sides = 14) {
    const rings = path.map((point, i) => {
      const along = v3.normalize(v3.sub(path[Math.min(i + 1, path.length - 1)], path[Math.max(i - 1, 0)])), u = v3.normalize(v3.cross(along, across));
      const r = radius + (endRadius - radius) * i / (path.length - 1);
      return Array.from({ length: sides }, (_, k) => {
        const angle = 2 * Math.PI * k / sides, n = v3.add(v3.scale(u, Math.cos(angle)), v3.scale(across, Math.sin(angle)));
        return { n, at: v3.add(point, v3.scale(n, r)) };
      });
    });
    for (let i = 1; i < rings.length; i++) for (let k = 0; k < sides; k++) {
      const next = (k + 1) % sides, four = [rings[i - 1][k], rings[i][k], rings[i][next], rings[i - 1][next]];
      this.smoothQuad(four.map(v => v.at), four.map(v => v.n), color);
    }
  }

  // Strip between two equally sized point lists (left, right), facing up.
  strip(left, right, color, lift = 0) {
    for (let i = 1; i < left.length; i++) {
      const a = lifted(right[i - 1], lift);
      const b = lifted(right[i], lift);
      const c = lifted(left[i], lift);
      const d = lifted(left[i - 1], lift);
      let n = v3.normalize(v3.cross(v3.sub(b, a), v3.sub(c, a)));
      if (n[2] < 0) {
        this.quad(a, d, c, b, color, v3.scale(n, -1));
      } else {
        this.quad(a, b, c, d, color, n);
      }
    }
  }

  // Axis-aligned-in-local-frame box placed at center with yaw. Faces get simple lighting via normals.
  box(center, size, yaw, color, { top = true, bottom = false } = {}) {
    const [cx, cy, cz] = center;
    const [hx, hy, hz] = [size[0] / 2, size[1] / 2, size[2] / 2];
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const corner = (x, y, z) => [cx + x * cos - y * sin, cy + x * sin + y * cos, cz + z];
    const p = [
      corner(-hx, -hy, -hz), corner(hx, -hy, -hz), corner(hx, hy, -hz), corner(-hx, hy, -hz),
      corner(-hx, -hy, hz), corner(hx, -hy, hz), corner(hx, hy, hz), corner(-hx, hy, hz),
    ];
    if (top) this.quad(p[4], p[5], p[6], p[7], color);
    if (bottom) this.quad(p[0], p[3], p[2], p[1], color);
    this.quad(p[0], p[1], p[5], p[4], color);
    this.quad(p[1], p[2], p[6], p[5], color);
    this.quad(p[2], p[3], p[7], p[6], color);
    this.quad(p[3], p[0], p[4], p[7], color);
  }

  // Prism with `sides` faces around the segment from → to, radius tapering to `endRadius`, with end caps: the
  // limbs of articulated figures (struck pedestrians), which can point in any direction.
  limb(from, to, radius, color, endRadius = radius, sides = 6) {
    const axis = v3.sub(to, from);
    const length = v3.length(axis);
    if (length < 1e-6) return;
    const dir = v3.scale(axis, 1 / length);
    const u = v3.normalize(v3.cross(dir, Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
    const w = v3.cross(dir, u);
    const around = angle => v3.add(v3.scale(u, Math.cos(angle)), v3.scale(w, Math.sin(angle)));
    const ring = (center, r) => Array.from({ length: sides }, (_, k) => v3.add(center, v3.scale(around(k / sides * Math.PI * 2), r)));
    const a = ring(from, radius), b = ring(to, endRadius);
    for (let k = 0; k < sides; k++) {
      const next = (k + 1) % sides;
      this.quad(a[k], a[next], b[next], b[k], color, around((k + 0.5) / sides * Math.PI * 2));
    }
    const back = v3.scale(dir, -1);
    for (let k = 1; k < sides - 1; k++) {
      this.triangle(a[0], a[k + 1], a[k], color, back);
      this.triangle(b[0], b[k], b[k + 1], color, dir);
    }
  }

  // Flat polygon (fan triangulation, fine for the convex shapes in scene maps).
  polygon(points, color, lift = 0) {
    for (let i = 1; i < points.length - 1; i++) {
      const a = lifted(points[0], lift);
      const b = lifted(points[i], lift);
      const c = lifted(points[i + 1], lift);
      const n = v3.normalize(v3.cross(v3.sub(b, a), v3.sub(c, a)));
      if (n[2] < 0) this.triangle(a, c, b, color, v3.scale(n, -1));
      else this.triangle(a, b, c, color, n);
    }
  }

  // Thin flat band along a polyline (markings, stop lines, guide lines).
  band(points, width, color, lift = 0.03, dash = null) {
    if (points.length < 2) return;
    if (!dash) {
      const { left, right } = offsetPolyline(points, width / 2, -width / 2);
      this.strip(left, right, color, lift);
      return;
    }
    const [on, off] = dash;
    for (const piece of dashPolyline(points, on, off)) {
      const { left, right } = offsetPolyline(piece, width / 2, -width / 2);
      this.strip(left, right, color, lift);
    }
  }

  append(other) {
    for (const value of other.data) this.data.push(value);
  }

  toArray() {
    return new Float32Array(this.data);
  }
}

export function lifted(point, lift) {
  return lift ? [point[0], point[1], (point[2] ?? 0) + lift] : [point[0], point[1], point[2] ?? 0];
}

export function color(hex, alpha = 1) {
  return [...hexToRgb(hex), alpha];
}

export function emissive(hex, alpha = 1) {
  return [...hexToRgb(hex), alpha + 2];
}

export function polylineLength(points) {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  return length;
}

// Horizontal left/right offset of a polyline using mitered vertex normals (left is +offset).
export function offsetPolyline(points, leftOffset, rightOffset) {
  const left = [];
  const right = [];
  const count = points.length;
  for (let i = 0; i < count; i++) {
    let before = Math.max(0, i - 1), after = Math.min(count - 1, i + 1);
    const sameStation = point => point[0] === points[i][0] && point[1] === points[i][1];
    while (before > 0 && sameStation(points[before])) before--;
    while (after < count - 1 && sameStation(points[after])) after++;
    const prev = points[before], next = points[after];
    let dx = next[0] - prev[0];
    let dy = next[1] - prev[1];
    let length = Math.hypot(dx, dy) || 1;
    dx /= length;
    dy /= length;
    let nx = -dy;
    let ny = dx;
    let miter = 1;
    if (!sameStation(prev) && !sameStation(next)) {
      const ax = points[i][0] - prev[0];
      const ay = points[i][1] - prev[1];
      const al = Math.hypot(ax, ay) || 1;
      const nax = -ay / al;
      const nay = ax / al;
      const cos = nax * nx + nay * ny;
      miter = 1 / Math.max(0.35, cos);
    }
    const z = points[i][2] ?? 0;
    left.push([points[i][0] + nx * leftOffset * miter, points[i][1] + ny * leftOffset * miter, z]);
    right.push([points[i][0] + nx * rightOffset * miter, points[i][1] + ny * rightOffset * miter, z]);
  }
  return { left, right };
}

// Resample a polyline at a fixed number of points by arc length (keeps z).
export function resample(points, count) {
  const total = polylineLength(points);
  if (total === 0 || points.length < 2) return Array.from({ length: count }, () => [...points[0]]);
  const out = [];
  let segment = 1;
  let travelled = 0;
  for (let k = 0; k < count; k++) {
    const target = total * k / (count - 1);
    while (segment < points.length - 1) {
      const length = Math.hypot(points[segment][0] - points[segment - 1][0], points[segment][1] - points[segment - 1][1]);
      if (travelled + length >= target) break;
      travelled += length;
      segment++;
    }
    const a = points[segment - 1];
    const b = points[segment];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const t = Math.min(1, Math.max(0, (target - travelled) / length));
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * t]);
  }
  return out;
}

// Densify long straight segments so curved offsets and elevation read smoothly.
export function densify(points, maxStep = 6) {
  const out = [lifted(points[0], 0)];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const pieces = Math.max(1, Math.ceil(length / maxStep));
    for (let k = 1; k <= pieces; k++) {
      const t = k / pieces;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * t]);
    }
  }
  return out;
}

export function dashPolyline(points, on, off) {
  const pieces = [];
  let current = [lifted(points[0], 0)];
  let drawing = true;
  let remaining = on;
  for (let i = 1; i < points.length; i++) {
    let a = lifted(points[i - 1], 0);
    const b = lifted(points[i], 0);
    let length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (length > 1e-6) {
      const step = Math.min(length, remaining);
      const t = step / length;
      const point = v3.lerp(a, b, t);
      if (drawing) current.push(point);
      length -= step;
      remaining -= step;
      a = point;
      if (remaining <= 1e-6) {
        if (drawing && current.length > 1) pieces.push(current);
        drawing = !drawing;
        remaining = drawing ? on : off;
        current = [point];
      }
    }
  }
  if (drawing && current.length > 1) pieces.push(current);
  return pieces;
}

// Piece of a polyline between arc lengths s0 and s1 (clamped), keeping z.
export function slicePolyline(points, s0, s1) {
  if (!(points?.length >= 2)) return [];
  const lo = Math.max(0, Math.min(s0, s1));
  const hi = Math.max(s0, s1);
  const out = [poseAlong(points, lo).position];
  let travelled = 0;
  for (let i = 1; i < points.length; i++) {
    travelled += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    if (travelled > lo && travelled < hi) out.push(lifted(points[i], 0));
    if (travelled >= hi) break;
  }
  out.push(poseAlong(points, Math.min(hi, polylineLength(points))).position);
  return out;
}

// Arc length of the point on a polyline closest to `point` (horizontal), and that distance.
export function nearestStation(points, point) {
  let best = { s: 0, distance: Infinity };
  let travelled = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
    const t = length ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (length * length))) : 0;
    const ex = a[0] + dx * t - point[0], ey = a[1] + dy * t - point[1];
    // No nearer than either of its parts: most segments are passed over without the root.
    if (ex < best.distance && -ex < best.distance && ey < best.distance && -ey < best.distance) {
      const distance = Math.hypot(ex, ey);
      if (distance < best.distance) best = { s: travelled + t * length, distance };
    }
    travelled += length;
  }
  return best;
}

// Pose along a polyline at arc length s: position and heading.
export function poseAlong(points, s) {
  let travelled = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (travelled + length >= s || i === points.length - 1) {
      const t = length ? Math.min(1, Math.max(0, (s - travelled) / length)) : 0;
      return {
        position: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * t],
        yaw: Math.atan2(b[1] - a[1], b[0] - a[0]),
      };
    }
    travelled += length;
  }
  return { position: lifted(points[0], 0), yaw: 0 };
}
