// GINZA PLACE at Ginza 4-chome: a white skin of folded panels with a diamond opening in each, drawn tall at the top and small below,
// parted by three glazed storeys and a terrace at the corner. d: the numbers of landmarks.json. Only the street fronts; the walls
// behind and the roofs are the city model's. Left out: the names on it (dark or plain fields here).
import { random } from "../wall-looks.js";
import { Line } from "./along.js";
import { Shape } from "./shape.js";

const SKIN = "#e6e7e5", BLIND = "#8b8f93", FRAME = "#26282a", SOFFIT = "#d9d4c8", DARK = "#1b1d20", NIGHT = 0.1; // lit by the street at night [assumed]

export function latticeTower(m, d, { ring }) {
  m.flood = NIGHT;
  const line = new Line(d.front_corners.map(i => ring[i]));
  // Half columns, a whole number to each straight stretch, so that the skin folds where the building does.
  const stops = [0], turns = [0];
  for (let i = 1; i < line.s.length; i++) {
    const long = line.s[i] - line.s[i - 1], n = Math.round(long / (d.column_width / 2));
    for (let k = 1; k <= n; k++) stops.push(line.s[i - 1] + long * k / n);
    turns.push(stops.length - 1);
  }
  if (stops.length % 2 === 0) stops.splice(-1, 0, (stops.at(-2) + stops.at(-1)) / 2); // whole columns in all
  const last = stops.length - 1, g = new Shape(m.w, { origin: [0, 0], u: [1, 0], base: m.base, seed: m.seed, flood: NIGHT });
  const way = i => { const [a, b] = [line.at(stops[Math.max(0, Math.ceil(i) - 1)]), line.at(stops[Math.min(last, Math.floor(i) + 1)])], l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l]; };
  const at = i => { const k = Math.min(last - 1, Math.floor(i)); return line.at(stops[k] + (stops[k + 1] - stops[k]) * (i - k)); };
  const p = (i, o, z) => { const [x, y] = at(i), n = way(i); return [x + n[0] * o, -(y + n[1] * o), z]; };
  const out = i => { const n = way(i); return [n[0], -n[1], 0]; };

  // One panel: folded in from its rim to the opening, the two upper edges of the opening seen from below, and what closes it.
  const panel = (i, low, z, high, wide, tall, { glass, lit }) => {
    const rim = [[i, high], [i - 1, z], [i, low], [i + 1, z]], hole = [[i, z + (high - z) * tall], [i - wide, z], [i, z - (z - low) * tall], [i + wide, z]], face = out(i);
    g.paint("plain", SKIN);
    for (let k = 0; k < 4; k++) { const j = (k + 1) % 4; g.plate([p(rim[k][0], 0.12, rim[k][1]), p(rim[j][0], 0.12, rim[j][1]), p(hole[j][0], 0, hole[j][1]), p(hole[k][0], 0, hole[k][1])], { out: face }); }
    g.paint("plain", lit ? "#d8d5ea" : "#b9bab9", lit);
    for (const k of [1, 3]) g.plate([p(...[hole[0][0], 0, hole[0][1]]), p(hole[k][0], 0, hole[k][1]), p(hole[k][0], -0.25, hole[k][1]), p(hole[0][0], -0.25, hole[0][1])], { out: [0, 0, -1] });
    if (glass) g.paint("glass", "#ffc98a", glass); else g.paint("plain", BLIND);
    g.plate(hole.map(([s, up]) => p(s, -0.25, up)), { out: face });
  };
  // Rows of panels between two heights, every other row half a column along; the rims' gaps at the edges are filled flat.
  const lattice = (from, to, foot, top, heights, look) => {
    const zs = [foot, ...heights.map(t => foot + (top - foot) * t), top], flat = (a, b, c, i) => g.paint("plain", SKIN).plate([a, b, c].map(([s, z]) => p(s, 0.12, z)), { out: out(i) });
    for (let r = 1; r < zs.length - 1; r++) {
      const shift = (from + r) % 2 ? 1 : 0, first = from + 1 + ((from + 1 + shift) % 2), [low, z, high] = [zs[r - 1], zs[r], zs[r + 1]];
      for (let i = first; i <= to - 1; i += 2) panel(i, low, z, high, ...look(r / (zs.length - 1), i, r));
      if (first > from + 1) flat([from, low], [from + 1, z], [from, high], from + 1);
      if ((to - 1 - first) % 2) flat([to, low], [to - 1, z], [to, high], to - 1);
      for (const [edge, own] of [[foot, r === 1], [top, r === zs.length - 2]]) if (own) {
        for (let i = first; i <= to + 1; i += 2) { const [a, b, c] = [Math.max(from, i - 2), Math.min(to, i), i - 1]; if (c > from - 1 && c < to + 1 && b > a) flat([a, edge], [b, edge], [Math.max(from, Math.min(to, c)), z], Math.min(to, c)); }
      }
    }
  };
  const pick = (i, r, salt) => random(m.seed, i * 131 + r * 17 + salt);
  const [gf, f2, f2t, f3, f3t, v, vt, band, top] = [d.ground_top, d.window_1, d.window_1_top, d.window_2, d.window_2_top, d.terrace, d.terrace_top, d.band, d.top];

  lattice(0, last, vt, band, d.upper_rows.map(t => 1 - t).reverse(), (t, i, r) => {
    const rows = d.upper_rows.length, high = rows - r, clear = high === 0 ? Math.abs(i - last / 2) < last * 0.36 : (high === 1 || high === 3) && pick(i, r, 1) < 0.2;
    return [0.44 - 0.04 * t, 0.42 + 0.1 * t, { glass: clear ? (pick(i, r, 2) < 0.4 ? 0.55 : 0.05) : 0, lit: pick(i, r, 3) < 0.3 && t < 0.75 ? 0.55 : 0 }];
  });
  const count = d.lower_rows, spread = Array.from({ length: count + 1 }, (_, k) => 0.55 + 0.55 * Math.sin(Math.PI * (k + 0.5) / (count + 1))), sum = spread.reduce((a, b) => a + b);
  const lower = spread.slice(0, -1).map((_, k) => spread.slice(0, k + 1).reduce((a, b) => a + b) / sum);
  lattice(0, last, f3t, v, lower, (t, i, r) => [0.36, 0.4, { glass: 0, lit: pick(i, r, 3) < 0.35 ? 0.55 : 0 }]);
  lattice(0, last, band, top, [0.5], () => [0.42, 0.78, { glass: 0, lit: 0 }]);
  const small = n => Array.from({ length: n }, (_, k) => (k + 1) / (n + 1)), tight = () => [0.34, 0.36, { glass: 0, lit: 0 }];
  lattice(0, last, f2t, f3, small(3), tight);
  lattice(0, last, gf, f2, small(3), tight);
  lattice(0, 4, f2, f2t, small(5), tight);
  // The line under the top storeys, and the edges of the skin.
  g.paint("plain", "#c9c3b6");
  for (let i = 0; i < last; i++) for (const [z0, z1, o0, o1, face] of [[band - 0.14, band + 0.14, 0.2, 0.2, out(i + 0.5)], [band - 0.14, band - 0.14, 0, 0.2, [0, 0, -1]], [top, top, -0.35, 0.12, [0, 0, 1]]]) g.plate([p(i, o0, z0), p(i + 1, o0, z0), p(i + 1, o1, z1), p(i, o1, z1)], { out: face });

  // A glazed storey: panes between upright bars, set back, under a soffit and over a sill.
  const storey = (from, to, z0, z1, back, { night, room, every = 1, soffit = SOFFIT, lamps = NIGHT, seeds = 4 }) => {
    for (let i = from; i < to; i++) {
      const rows = Math.max(1, Math.ceil((z1 - z0) / 2.8)), face = out(i + 0.5), up = k => z0 + (z1 - z0) * k / rows;
      g.seed = random(m.seed, 900 + Math.floor(i / seeds) + Math.round(z0 * 10));
      g.paint("glass", room, night);
      for (let k = 0; k < rows; k++) g.plate([p(i, -back, up(k)), p(i + 1, -back, up(k)), p(i + 1, -back, up(k + 1)), p(i, -back, up(k + 1))], { out: face });
      g.seed = m.seed;
      if (back > 0.05) {
        g.paint("plain", soffit, lamps).plate([p(i, 0.12, z1), p(i + 1, 0.12, z1), p(i + 1, -back, z1), p(i, -back, z1)], { out: [0, 0, -1] });
        if (z0 > 0.1) g.paint("plain", "#8f8f8c").plate([p(i, 0.12, z0), p(i + 1, 0.12, z0), p(i + 1, -back, z0), p(i, -back, z0)], { out: [0, 0, 1] });
      }
      g.paint("plain", FRAME);
      const half = 0.035;
      if ((i - from) % every === 0) g.plate([p(i, 0.04 - back, z0), p(i + 2 * half, 0.04 - back, z0), p(i + 2 * half, 0.04 - back, z1), p(i, 0.04 - back, z1)], { out: face });
      for (const z of [z0, z1 - 0.1]) g.plate([p(i, 0.04 - back, z), p(i + 1, 0.04 - back, z), p(i + 1, 0.04 - back, z + 0.1), p(i, 0.04 - back, z + 0.1)], { out: face });
    }
  };
  const side = (i, back0, back1, z0, z1, colour, look) => g.paint("plain", colour).plate([p(i, -back0, z0), p(i, -back1, z0), p(i, -back1, z1), p(i, -back0, z1)], { out: look });
  const dark = (from, to, z0, z1) => { for (let i = from; i < to; i++) g.paint("plain", DARK, 0.02).plate([p(i, -0.02, z0), p(i + 1, -0.02, z0), p(i + 1, -0.02, z1), p(i, -0.02, z1)], { out: out(i + 0.5) }); };
  const along = (i, sign) => { const n = way(i); return [-n[1] * sign, -n[0] * sign, 0]; };
  storey(0, last, 0, gf, 0.7, { night: 0.42, room: "#ffe9c8", every: 2, soffit: "#5a5a58" });
  storey(4, last, f2, f2t, 0.12, { night: 0.36, room: "#e6e9f6" });
  dark(0, 5, f3, f3t); dark(last - 3, last, f3, f3t);
  storey(5, last - 3, f3, f3t, 0.35, { night: 0.36, room: "#ffce8e" });
  const [a, b] = [turns[1] + 1, turns.at(-2) - 1], deep = d.terrace_depth;
  storey(0, a, v, vt, 0.3, { night: 0.3, room: "#ffd9a6" }); storey(b, last, v, vt, 0.3, { night: 0.4, room: "#ffc47a" });
  storey(a, b, v, vt, deep, { night: 0.45, room: "#ffe2b8", soffit: "#cfc3ae", lamps: 0.45 });
  side(a, 0.3, deep, v, vt, "#3b3d40", along(a, -1)); side(b, 0.3, deep, v, vt, "#3b3d40", along(b, 1));
  // The terrace's glass rail, seen by its edge only.
  for (let i = a; i < b; i++) g.paint("plain", "#9fb0b8").plate([p(i, 0, v + 1.08), p(i + 1, 0, v + 1.08), p(i + 1, 0, v + 1.14), p(i, 0, v + 1.14)], { out: out(i + 0.5) });
  for (const [i, sign] of [[0, 1], [last, -1]]) for (const [z0, z1, back] of [[0, gf, 0.7], [f3, f3t, 0.35], [v, vt, 0.3]]) side(i, -0.12, back, z0, z1, SKIN, along(i, sign));
}

// Whether a face of the city model's shape is what this model stands for: an upright one along the street fronts.
latticeTower.covers = (points, d, { ring }) => {
  const zs = points.map(p => p[2]), corners = d.front_corners.map(i => ring[i]);
  const near = p => corners.slice(1).some((b, i) => {
    const a = corners[i], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t) < 0.4;
  });
  return Math.max(...zs) - Math.min(...zs) > 1 && points.every(near);
};
