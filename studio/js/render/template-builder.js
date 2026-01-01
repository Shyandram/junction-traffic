// Box-based template builder and the shared parts (lamps, wheels, colours) used by every agent template.
// Templates live in a unit box (x forward [-0.5, 0.5], y left [-0.5, 0.5], z up [0, 1]); see models.js.
import { hexToRgb, v3 } from "./math.js";

export class TemplateBuilder {
  constructor() {
    this.data = [];
  }

  face(points, color, part) {
    const n = v3.normalize(v3.cross(v3.sub(points[1], points[0]), v3.sub(points[2], points[0])));
    const rgb = typeof color === "string" ? hexToRgb(color) : color;
    for (const index of [0, 1, 2, 0, 2, 3]) {
      const p = points[index];
      this.data.push(p[0], p[1], p[2], n[0], n[1], n[2], rgb[0], rgb[1], rgb[2], 1, part);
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

  result() {
    return new Float32Array(this.data);
  }
}

export const GLASS = "#25333a";
export const TYRE = "#1d2122";
export const DARK = "#2c3236";
export const SKIN = "#d6b08b";
export const TRIM = "#8d9294";

export function lamps(b, front, rear, z0, z1, width = 0.3) {
  b.box([front - 0.012, -width - 0.08, z0], [front + 0.006, -width + 0.06, z1], "#ffffff", 3);
  b.box([front - 0.012, width - 0.06, z0], [front + 0.006, width + 0.08, z1], "#ffffff", 3);
  b.box([rear - 0.006, -width - 0.1, z0], [rear + 0.012, -width + 0.06, z1], "#ffffff", 2);
  b.box([rear - 0.006, width - 0.06, z0], [rear + 0.012, width + 0.1, z1], "#ffffff", 2);
  b.box([rear - 0.006, -0.5, z0], [rear + 0.012, -0.44, z1], "#ffffff", 4);
  b.box([rear - 0.006, 0.44, z0], [rear + 0.012, 0.5, z1], "#ffffff", 4);
  b.box([front - 0.012, -0.5, z0], [front + 0.006, -0.44, z1], "#ffffff", 4);
  b.box([front - 0.012, 0.44, z0], [front + 0.006, 0.5, z1], "#ffffff", 4);
}

export function wheels(b, axles, radius, inset = 0.0, width = 0.14) {
  for (const x of axles) {
    for (const side of [-1, 1]) {
      const y0 = side < 0 ? -0.5 + inset : 0.5 - inset - width;
      b.box([x - radius * 0.5, y0, 0], [x + radius * 0.5, y0 + width, radius], TYRE, 0);
    }
  }
}
