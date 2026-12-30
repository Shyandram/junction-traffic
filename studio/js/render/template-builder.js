// Mesh template builder and the shared parts used by agents and roadside props.
// Templates live in a unit box (x forward [-0.5, 0.5], y left [-0.5, 0.5], z up [0, 1]); see models.js.
import { hexToRgb, v3 } from "./math.js";

export class TemplateBuilder {
  constructor() {
    this.data = [];
  }

  face(points, color, part, normals) {
    const n = v3.normalize(v3.cross(v3.sub(points[1], points[0]), v3.sub(points[2], points[0])));
    const rgb = typeof color === "string" ? hexToRgb(color) : color;
    for (let i = 1; i + 1 < points.length; i++) {
      for (const index of [0, i, i + 1]) {
        const p = points[index], normal = normals?.[index] ?? n;
        this.data.push(...p, ...normal, rgb[0], rgb[1], rgb[2], 1, part);
      }
    }
  }

  // Box from min to max corner, optionally tapered at the top (shrink x/y of top face).
  box(min, max, color, part = 0, { taperX = [0, 0], taperY = 0, bottom = false } = {}) {
    const [x0, y0, z0] = min;
    const [x1, y1, z1] = max;
    const b = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]];
    const t = [[x0 + taperX[0], y0 + taperY, z1], [x1 - taperX[1], y0 + taperY, z1],
      [x1 - taperX[1], y1 - taperY, z1], [x0 + taperX[0], y1 - taperY, z1]];
    this.face(t, color, part);
    if (bottom) this.face([b[0], b[3], b[2], b[1]], color, part);
    this.face([b[0], b[1], t[1], t[0]], color, part);
    this.face([b[1], b[2], t[2], t[1]], color, part);
    this.face([b[2], b[3], t[3], t[2]], color, part);
    this.face([b[3], b[0], t[0], t[3]], color, part);
  }

  loft(rings, color, part = 0, { capBottom = true, capTop = true, sideMaterial } = {}) {
    const last = rings.length - 1;
    if (capBottom) this.face(rings[0].slice().reverse(), color, part);
    if (capTop) this.face(rings[last], color, part);
    const normals = rings.map((ring, i) => ring.map((point, j) => {
      const previous = ring[(j + ring.length - 1) % ring.length];
      const next = ring[(j + 1) % ring.length];
      const along = v3.add(v3.normalize(v3.sub(point, previous)), v3.normalize(v3.sub(next, point)));
      const lower = rings[Math.max(i - 1, 0)][j], upper = rings[Math.min(i + 1, last)][j];
      const across = v3.add(v3.normalize(v3.sub(point, lower)), v3.normalize(v3.sub(upper, point)));
      const normal = v3.normalize(v3.cross(along, across));
      return v3.length(normal) > 0 ? normal : undefined;
    }));
    for (let i = 0; i < last; i++) {
      const lower = rings[i], upper = rings[i + 1];
      for (let j = 0; j < lower.length; j++) {
        const k = (j + 1) % lower.length;
        const material = sideMaterial?.(i, j);
        this.face([lower[j], lower[k], upper[k], upper[j]], material?.[0] ?? color, material?.[1] ?? part,
          [normals[i][j], normals[i][k], normals[i + 1][k], normals[i + 1][j]]);
      }
    }
  }

  roundedBox(min, max, color, part = 0, { radius = 0.05, sections = 3 } = {}) {
    const [x0, y0, z0] = min, [x1, y1, z1] = max;
    const r = Math.min(radius, (x1 - x0) * 0.45, (y1 - y0) * 0.45);
    const ring = z => roundedRectangle(x0, y0, x1, y1, z, r, sections);
    this.loft([ring(z0), ring(z1)], color, part);
  }

  ellipsoid(center, radii, color, part = 0, { sections = 12, rings = 6 } = {}) {
    const point = (angle, elevation) => [
      Math.cos(angle) * Math.cos(elevation), Math.sin(angle) * Math.cos(elevation), Math.sin(elevation),
    ];
    const mesh = Array.from({ length: rings - 1 }, (_, i) => Array.from({ length: sections }, (_, j) =>
      point(j * 2 * Math.PI / sections, (i + 1) * Math.PI / rings - Math.PI / 2)));
    const place = unit => unit.map((value, axis) => center[axis] + value * radii[axis]);
    const normal = unit => v3.normalize(unit.map((value, axis) => value / radii[axis]));
    const emit = units => {
      const paint = typeof color === "function" ? color(units) : color;
      this.face(units.map(place), paint, part, units.map(normal));
    };
    for (let j = 0; j < sections; j++) {
      const k = (j + 1) % sections;
      emit([[0, 0, -1], mesh[0][k], mesh[0][j]]);
      for (let i = 1; i < mesh.length; i++) emit([mesh[i - 1][j], mesh[i - 1][k], mesh[i][k], mesh[i][j]]);
      emit([mesh.at(-1)[j], mesh.at(-1)[k], [0, 0, 1]]);
    }
  }

  tube(from, to, radius, color, part = 0, { endRadius = radius, sections = 10 } = {}) {
    const axis = v3.sub(to, from);
    const length = v3.length(axis);
    if (length < 1e-6) return;
    const w = v3.scale(axis, 1 / length);
    const u = v3.normalize(v3.cross(w, Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
    const v = v3.cross(w, u);
    const radials = Array.from({ length: sections }, (_, j) => {
      const angle = j * 2 * Math.PI / sections;
      return v3.add(v3.scale(u, Math.cos(angle)), v3.scale(v, Math.sin(angle)));
    });
    const lower = radials.map(radial => v3.add(from, v3.scale(radial, radius)));
    const upper = radials.map(radial => v3.add(to, v3.scale(radial, endRadius)));
    const normals = radials.map(radial => v3.normalize(v3.add(radial, v3.scale(w, (radius - endRadius) / length))));
    for (let j = 0; j < sections; j++) {
      const k = (j + 1) % sections;
      this.face([lower[j], lower[k], upper[k], upper[j]], color, part, [normals[j], normals[k], normals[k], normals[j]]);
    }
    this.face(lower.slice().reverse(), color, part);
    this.face(upper, color, part);
  }

  wheel(x, y, radiusX, radiusZ, width, color, part = 0, { sections = 12, beveled = true } = {}) {
    const profile = beveled ? [
      [-0.5, 0.76], [-0.43, 0.94], [-0.25, 1], [0.25, 1], [0.43, 0.94], [0.5, 0.76],
    ] : [[-0.5, 1], [0.5, 1]];
    const tyre = profile.map(([offset, scale]) => Array.from({ length: sections }, (_, j) => {
      const angle = j * 2 * Math.PI / sections + (beveled ? 0 : Math.PI / 2);
      return [x + radiusX * scale * Math.cos(angle), y + offset * width, radiusZ * (1 - scale * Math.sin(angle))];
    }));
    this.loft(tyre, color, part);
  }

  result() {
    return new Float32Array(this.data);
  }
}

export function roundedRectangle(x0, y0, x1, y1, z, radius, sections = 3) {
  const corners = [[x1 - radius, y1 - radius], [x0 + radius, y1 - radius], [x0 + radius, y0 + radius], [x1 - radius, y0 + radius]];
  return corners.flatMap(([x, y], i) => Array.from({ length: sections + 1 }, (_, j) => {
    const angle = (i + j / sections) * Math.PI / 2;
    return [x + radius * Math.cos(angle), y + radius * Math.sin(angle), z];
  }));
}

export const GLASS = "#25333a";
export const TYRE = "#1d2122";
export const DARK = "#2c3236";
export const SKIN = "#d6b08b";
export const TRIM = "#8d9294";

export function lamps(b, front, rear, z0, z1, width = 0.3) {
  const z = (z0 + z1) / 2, radius = (z1 - z0) / 2;
  const sections = { sections: 8, rings: 4 };
  for (const side of [-1, 1]) {
    b.ellipsoid([front - 0.001, side * (width + 0.01), z], [0.028, 0.073, radius], "#ffffff", 3, sections);
    b.ellipsoid([rear + 0.001, side * (width + 0.02), z], [0.028, 0.080, radius], "#ffffff", 2, sections);
    b.ellipsoid([front - 0.049, side * 0.456, z], [0.028, 0.033, radius * 0.72], "#ffffff", 4, sections);
    b.ellipsoid([rear + 0.049, side * 0.456, z], [0.028, 0.033, radius * 0.72], "#ffffff", 4, sections);
  }
}

export const wheelCornerPart = (front, side) => 9 + (front ? 0 : 2) + (side < 0 ? 1 : 0);
export const UNTRACKED_WHEEL_PART = 13;

export function wheels(b, axles, radius, inset = 0.0, width = 0.14, verticalRadius = radius * 0.5) {
  for (const x of axles) {
    for (const side of [-1, 1]) {
      const y0 = side < 0 ? -0.5 + inset : 0.5 - inset - width;
      const part = axles.length === 2 ? wheelCornerPart(x === axles[1], side) : UNTRACKED_WHEEL_PART;
      b.wheel(x, y0 + width / 2, radius * 0.5, verticalRadius, width, TYRE, part);
    }
  }
}
