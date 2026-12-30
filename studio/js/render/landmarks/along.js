// A front that follows a line on the ground (a rounded corner): the line by its length, one flat frame for each window or pier
// of it, and mouldings swept along it. Points [x, y] in the scene; the outside is on the right of the way along.
import { Shape } from "./shape.js";

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]], unit = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };

// The line through `points`: straight at both ends, a smooth curve through the points between the second and the last but one.
export function rounded(points, steps = 10) {
  const out = [points[0], points[1]], last = points.length - 2;
  const tangent = i => i <= 1 ? unit(sub(points[1], points[0])) : i >= last ? unit(sub(points[last + 1], points[last])) : unit(sub(points[i + 1], points[i - 1]));
  for (let i = 1; i < last; i++) {
    const a = points[i], b = points[i + 1], l = Math.hypot(...sub(b, a)), p = tangent(i), q = tangent(i + 1);
    for (let k = 1; k <= steps; k++) {
      const t = k / steps, u = 1 - t, h = [u * u * (1 + 2 * t), t * u * u * l, t * t * (3 - 2 * t), -t * t * u * l];
      out.push([0, 1].map(j => h[0] * a[j] + h[1] * p[j] + h[2] * b[j] + h[3] * q[j]));
    }
  }
  if (last > 1) out.push(points.at(-1)); else out.push(...points.slice(2));
  return new Line(out);
}

export class Line {
  constructor(points) {
    this.points = points;
    this.s = [0];
    for (let i = 1; i < points.length; i++) this.s.push(this.s[i - 1] + Math.hypot(...sub(points[i], points[i - 1])));
    this.length = this.s.at(-1);
  }
  at(s) {
    const i = Math.max(1, Math.min(this.points.length - 1, this.s.findIndex(v => v >= s) === -1 ? Infinity : this.s.findIndex(v => v >= s))), a = this.points[i - 1], b = this.points[i];
    const t = (s - this.s[i - 1]) / (this.s[i] - this.s[i - 1] || 1);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  // A frame with its middle halfway between s0 and s1 of the line, flat from the one to the other: { m, half }.
  frame(m, s0, s1) {
    const a = this.at(s0), b = this.at(s1), u = unit(sub(b, a));
    return { m: new Shape(m.w, { origin: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], u, base: m.base, seed: m.seed, flood: m.flood }), half: Math.hypot(...sub(b, a)) / 2 };
  }
  // profile [[out, z], ...] from the foot up, swept from s0 to s1 with the paint m has; ends: closed where it stops.
  sweep(m, profile, s0 = 0, s1 = this.length, { every = 1.2, ends = true } = {}) {
    const n = Math.max(1, Math.ceil((s1 - s0) / every)), stops = Array.from({ length: n + 1 }, (_, i) => s0 + (s1 - s0) * i / n);
    const g = Object.assign(new Shape(m.w, { origin: [0, 0], u: [1, 0], base: m.base, seed: m.seed, flood: m.flood }), { layer: m.layer, glass: m.glass, code: m.code, rgb: m.rgb, alpha: m.alpha });
    const rows = stops.map((s, i) => {
      const p = this.at(s), before = i ? unit(sub(p, this.at(stops[i - 1]))) : null, after = i < n ? unit(sub(this.at(stops[i + 1]), p)) : null;
      const t = unit([(before ?? after)[0] + (after ?? before)[0], (before ?? after)[1] + (after ?? before)[1]]), k = 1 / Math.max(0.6, t[0] * (after ?? before)[0] + t[1] * (after ?? before)[1]);
      return profile.map(([o, z]) => [p[0] + t[1] * o * k, -(p[1] - t[0] * o * k), z]);
    });
    for (let i = 0; i < n; i++) {
      const t = unit(sub(this.at(stops[i + 1]), this.at(stops[i])));
      for (let k = 1; k < profile.length; k++) {
        // The way a face of the profile looks: to the right of its own way up.
        const [dO, dZ] = [profile[k][0] - profile[k - 1][0], profile[k][1] - profile[k - 1][1]], out = [t[1] * dZ, t[0] * dZ, -dO];
        g.plate([rows[i][k - 1], rows[i + 1][k - 1], rows[i + 1][k], rows[i][k]], { out });
      }
    }
    if (ends) for (const [row, way] of [[rows[0], -1], [rows[n], 1]]) {
      const a = this.at(way < 0 ? s0 : s1 - 0.1), b = this.at(way < 0 ? s0 + 0.1 : s1), t = unit(sub(b, a));
      for (let k = 1; k < row.length; k++) if (Math.abs(profile[k][1] - profile[k - 1][1]) > 1e-3) {
        const base = way < 0 ? this.at(s0) : this.at(s1), inner = z => [base[0], -base[1], z];
        g.plate([inner(profile[k - 1][1]), row[k - 1], row[k], inner(profile[k][1])], { out: [t[0] * way, -t[1] * way, 0] });
      }
    }
    return this;
  }
}
