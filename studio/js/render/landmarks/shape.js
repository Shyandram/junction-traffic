// What the landmarks (landmarks.js) are put together from: plates, blocks, turned columns, walls with arched openings and
// curved roofs, in a frame of the building's own. s runs along its front (to the right as one looks at it), o outward from the
// frame's origin, z up from its foot, in metres. Everything is written with the solids of the scenery (scenery.js Writer).
import { MATERIAL } from "../geometry.js";
import { WALL_MATERIALS, hex } from "../wall-looks.js";

const norm = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const mix = (a, b, t) => a + (b - a) * t;
// The highest pane the wall shader's shop front draws, less its frame, and a pane wide enough to have no bars of its own.
const PANE_M = 2.8, PANE_W = 60;

export class Shape {
  // origin: [x, y] of the frame, u: the way along the front in the scene, base: the height of the foot. flood: `lit` of whatever
  // is not glass, for a building that floodlights shine on by night.
  constructor(w, { origin, u, base = 0, seed = 0.5, flood = 0 }) {
    Object.assign(this, { w, origin, u, n: [u[1], -u[0]], base, seed, flood });
    this.paint("plain", [0.5, 0.5, 0.5]);
  }
  // The same building seen from another side: the frame moved to (s, o) and turned (degrees, counter-clockwise from above).
  turned(degrees, s = 0, o = 0) {
    const a = degrees * Math.PI / 180, c = Math.cos(a), q = Math.sin(a), [x, y] = this.at([s, o, 0]);
    return new Shape(this.w, { origin: [x, y], u: [this.u[0] * c - this.u[1] * q, this.u[0] * q + this.u[1] * c], base: this.base, seed: this.seed, flood: this.flood });
  }
  at([s, o, z]) { return [this.origin[0] + this.u[0] * s + this.n[0] * o, this.origin[1] + this.u[1] * s + this.n[1] * o, this.base + z]; }
  way([s, o, z]) { return [this.u[0] * s + this.n[0] * o, this.u[1] * s + this.n[1] * o, z]; }

  // material: a wall material (WALL_MATERIALS), "glass", or a MATERIAL name; "plain" is plain paint. lit: how much of its colour it
  // gives off by night (lamps on it, or a room behind it).
  paint(material, colour, lit = 0) {
    this.layer = material === "glass" ? 0 : WALL_MATERIALS.indexOf(material);
    this.glass = material === "glass";
    this.code = this.glass || this.layer >= 0 ? MATERIAL.wall : material === "plain" ? 0 : MATERIAL[material];
    this.rgb = typeof colour === "string" ? hex(colour) : colour;
    this.alpha = 1 + Math.min(0.49, (lit || (this.glass ? 0 : this.flood)) / 2);
    return this;
  }

  // A flat plate through `points` (convex, in order). out: a direction its lit side faces; without one, away from `from`.
  plate(points, { out = null, from = null } = {}) {
    const p = points.map(q => this.at(q));
    let n = [0, 0, 0];
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      n = [n[0] + (a[1] - b[1]) * (a[2] + b[2]), n[1] + (a[2] - b[2]) * (a[0] + b[0]), n[2] + (a[0] - b[0]) * (a[1] + b[1])];
    }
    if (Math.hypot(...n) < 1e-9) return;
    n = norm(n);
    const mid = [0, 1, 2].map(k => p.reduce((sum, q) => sum + q[k], 0) / p.length);
    const facing = out ? this.way(out) : from ? mid.map((v, k) => v - this.at(from)[k]) : n;
    if (dot(n, facing) < 0) n = n.map(v => -v);
    const { w } = this;
    w.material = this.code;
    w.face = null;
    if (this.layer >= 0) {
      if (Math.abs(n[2]) > 0.9999) n = [0, 0.03, Math.sign(n[2]) * 0.99955]; // the wall shader has no tangent on a dead level plate
      const t = norm([-n[1], n[0], 0]), b = cross(n, t);
      if (this.glass) {
        // A pane: the middle of the shader's undivided shop front, which mirrors the sky and shows a dark room.
        const low = Math.min(...p.map(q => dot(q, b))), c = dot(mid, t);
        w.face = { o: t.map((v, k) => v * (c - PANE_W / 2) + b[k] * (low - 0.05)), t, b, bayW: PANE_W, floorH: 3.6, look: [0, 8 * 2, this.seed, 1] };
      } else w.face = { o: [this.origin[0], this.origin[1], this.base], t, b, bayW: 50, floorH: 50, look: [this.layer, 0, this.seed, 1025] };
    }
    for (let i = 2; i < p.length; i++) for (const q of [p[0], p[i - 1], p[i]]) w.vertex(...q, ...n, this.rgb, this.alpha);
    w.face = null;
  }

  // Ring to ring (same number of corners, each [s, o, z]), with the ends closed where asked.
  skin(low, high, { caps = [false, true] } = {}) {
    const centre = [0, 1, 2].map(k => [...low, ...high].reduce((sum, q) => sum + q[k], 0) / (low.length * 2));
    low.forEach((a, i) => { const j = (i + 1) % low.length; this.plate([a, low[j], high[j], high[i]], { from: [centre[0], centre[1], (a[2] + high[i][2]) / 2] }); });
    if (caps[0]) this.plate(low, { out: [0, 0, -1] });
    if (caps[1]) this.plate(high, { out: [0, 0, 1] });
    return this;
  }
  block(s0, s1, o0, o1, z0, z1, { taper = 0, caps = [z0 > 0.05, true] } = {}) {
    const ring = (z, d) => [[s0 + d, o0 + d, z], [s1 - d, o0 + d, z], [s1 - d, o1 - d, z], [s0 + d, o1 - d, z]];
    return this.skin(ring(z0, 0), ring(z1, taper), { caps });
  }
  // An upright through [s, o] with `sides` faces: profile [[radius, z], ...] from the foot up. smooth: a turned column.
  turn([s, o], profile, sides = 8, { smooth = true, phase = 0, caps = true } = {}) {
    if (!smooth || this.layer >= 0) {
      const ring = ([r, z]) => Array.from({ length: sides }, (_, i) => { const a = phase + 2 * Math.PI * i / sides; return [s + Math.cos(a) * r, o + Math.sin(a) * r, z]; });
      for (let k = 1; k < profile.length; k++) this.skin(ring(profile[k - 1]), ring(profile[k]), { caps: [false, caps && k === profile.length - 1] });
      return this;
    }
    const { w } = this, scale = (1.006 + this.code) / Math.cos(Math.PI / sides); // the material rides on the normal's length, shortest halfway between two
    w.material = this.code;
    w.face = null;
    for (let k = 1; k < profile.length; k++) {
      const [r0, z0] = profile[k - 1], [r1, z1] = profile[k], l = Math.hypot(r1 - r0, z1 - z0) || 1, up = (r0 - r1) / l, out = (z1 - z0) / l;
      const corner = (r, z, i) => { const a = phase + 2 * Math.PI * i / sides, d = [Math.cos(a), Math.sin(a)]; return [this.at([s + d[0] * r, o + d[1] * r, z]), this.way([d[0] * out, d[1] * out, up])]; };
      for (let i = 0; i < sides; i++) {
        const [a, b, c, d] = [corner(r0, z0, i), corner(r0, z0, i + 1), corner(r1, z1, i + 1), corner(r1, z1, i)];
        for (const [q, n] of [a, b, c, a, c, d]) w.vertex(...q, ...n, this.rgb, this.alpha, scale);
      }
    }
    if (caps) { const [r, z] = profile.at(-1); if (r > 0.02) this.plate(Array.from({ length: sides }, (_, i) => [s + Math.cos(phase + 2 * Math.PI * i / sides) * r, o + Math.sin(phase + 2 * Math.PI * i / sides) * r, z]), { out: [0, 0, 1] }); }
    return this;
  }
  // A bar of square section (wide across, tall upward) along a line of points.
  bar(line, wide, tall, { foot = 0 } = {}) {
    const rings = line.map((p, i) => {
      const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const [ds, d0] = l > 1e-6 ? [(b[0] - a[0]) / l, (b[1] - a[1]) / l] : [1, 0], [wd, tl] = [wide, tall].map(v => typeof v === "function" ? v(i / (line.length - 1)) : v);
      return [[-1, 0], [1, 0], [1, 1], [-1, 1]].map(([side, up]) => [p[0] - d0 * side * wd / 2, p[1] + ds * side * wd / 2, p[2] + foot + up * tl]);
    });
    for (let i = 1; i < rings.length; i++) this.skin(rings[i - 1], rings[i], { caps: [i === 1, i === rings.length - 1] });
    return this;
  }

  // A wall in the plane o from s0 to s1, z0 to z1, with openings side by side: [{ s (its middle), w, z0, z1, rise }]; rise: how far its arched
  // head goes up over z1 - rise (0: square). Behind each a pane, set back `depth`: fill(shape, opening, outline) draws it.
  wall(s0, s1, z0, z1, openings = [], { o = 0, depth = 0.25, reveal = null, fill = null } = {}) {
    const wall = [this.rgb, this.alpha];
    let from = s0;
    for (const hole of [...openings].sort((a, b) => a.s - b.s)) {
      const l = hole.s - hole.w / 2, r = hole.s + hole.w / 2, head = arch(hole), foot = Math.max(z0, hole.z0);
      if (l > from + 1e-3) this.plate([[from, o, z0], [l, o, z0], [l, o, z1], [from, o, z1]], { out: [0, 1, 0] });
      if (foot > z0 + 1e-3) this.plate([[l, o, z0], [r, o, z0], [r, o, foot], [l, o, foot]], { out: [0, 1, 0] });
      for (let i = 1; i < head.length; i++) this.plate([[head[i - 1][0], o, head[i - 1][1]], [head[i][0], o, head[i][1]], [head[i][0], o, z1], [head[i - 1][0], o, z1]], { out: [0, 1, 0] });
      if (reveal) this.rgb = typeof reveal === "string" ? hex(reveal) : reveal;
      this.plate([[l, o, foot], [l, o - depth, foot], [l, o - depth, head[0][1]], [l, o, head[0][1]]], { out: [1, 0, 0] });
      this.plate([[r, o, foot], [r, o - depth, foot], [r, o - depth, head[0][1]], [r, o, head[0][1]]], { out: [-1, 0, 0] });
      if (foot > 0.05) this.plate([[l, o, foot], [r, o, foot], [r, o - depth, foot], [l, o - depth, foot]], { out: [0, 0, 1] });
      for (let i = 1; i < head.length; i++) this.plate([[head[i - 1][0], o, head[i - 1][1]], [head[i][0], o, head[i][1]], [head[i][0], o - depth, head[i][1]], [head[i - 1][0], o - depth, head[i - 1][1]]], { out: [0, 0, -1] });
      this.rgb = wall[0];
      if (fill) {
        const kept = { ...this };
        fill(this, { ...hole, z0: foot }, head, o - depth);
        Object.assign(this, kept);
      }
      from = r;
    }
    if (s1 > from + 1e-3) this.plate([[from, o, z0], [s1, o, z0], [s1, o, z1], [from, o, z1]], { out: [0, 1, 0] });
  }
  // Glass in an opening: panes no higher than the shader's, bars of `frame` colour before them. bars: [upright, level] counts.
  // night: the room's light.
  glazing(hole, head, o, { frame = "#3c3a36", bars = [1, 2], wide = 0.05, night = 0.5, room = "#ffc98a", border = 0.08 } = {}) {
    const { s, w, z0, z1 } = hole, l = s - w / 2, spring = head[0][1];
    this.paint("glass", room, night);
    const rows = Math.max(1, Math.ceil((spring - z0) / PANE_M));
    for (let k = 0; k < rows; k++) this.plate([[l, o, mix(z0, spring, k / rows)], [l + w, o, mix(z0, spring, k / rows)], [l + w, o, mix(z0, spring, (k + 1) / rows)], [l, o, mix(z0, spring, (k + 1) / rows)]], { out: [0, 1, 0] });
    for (let i = 1; i < head.length; i++) if (z1 > spring + 1e-3) this.plate([[head[i - 1][0], o, spring], [head[i][0], o, spring], [head[i][0], o, head[i][1]], [head[i - 1][0], o, head[i - 1][1]]], { out: [0, 1, 0] });
    this.paint("plain", frame);
    const top = x => { const i = Math.max(1, head.findIndex(p => p[0] >= x - 1e-6)), [a, b] = [head[i - 1], head[i]]; return mix(a[1], b[1], (x - a[0]) / (b[0] - a[0] || 1)); };
    const strip = (a, b, c, d) => this.plate([[a, o + 0.03, c], [b, o + 0.03, c], [b, o + 0.03, d], [a, o + 0.03, d]], { out: [0, 1, 0] });
    for (let k = 1; k <= bars[0]; k++) { const x = l + w * k / (bars[0] + 1); strip(x - wide / 2, x + wide / 2, z0, top(x)); }
    for (let k = 1; k <= bars[1]; k++) { const z = mix(z0, spring, k / (bars[1] + (z1 > spring + 1e-3 ? 0 : 1))); strip(l, l + w, z - wide / 2, z + wide / 2); }
    if (border) { strip(l, l + border, z0, top(l + border)); strip(l + w - border, l + w, z0, top(l + w - border)); strip(l, l + w, z0, z0 + border); }
  }
  // A moulding round an opening's head (and down its sides to `foot`), standing `out` off the wall.
  moulding(hole, o, { wide = 0.18, out = 0.08, foot = null, key = 0 } = {}) {
    const head = arch(hole), over = arch({ ...hole, w: hole.w + 2 * wide, z1: hole.z1 + wide, rise: hole.rise ? hole.rise + wide : 0 });
    const inner = [...(foot === null ? [] : [[head[0][0], foot]]), ...head, ...(foot === null ? [] : [[head.at(-1)[0], foot]])];
    const outer = [...(foot === null ? [] : [[over[0][0], foot]]), ...over, ...(foot === null ? [] : [[over.at(-1)[0], foot]])];
    for (let i = 1; i < inner.length; i++) {
      const [a, b, c, d] = [inner[i - 1], inner[i], outer[i], outer[i - 1]];
      this.plate([[a[0], o + out, a[1]], [b[0], o + out, b[1]], [c[0], o + out, c[1]], [d[0], o + out, d[1]]], { out: [0, 1, 0] });
      this.plate([[d[0], o, d[1]], [c[0], o, c[1]], [c[0], o + out, c[1]], [d[0], o + out, d[1]]], { from: [hole.s, o, hole.z0] });
      this.plate([[a[0], o, a[1]], [b[0], o, b[1]], [b[0], o + out, b[1]], [a[0], o + out, a[1]]], { out: [hole.s - (a[0] + b[0]) / 2, 0, hole.z0 - (a[1] + b[1]) / 2] });
    }
    if (key) this.skin([[hole.s - key * 0.36, o, hole.z1 - 0.06], [hole.s + key * 0.36, o, hole.z1 - 0.06], [hole.s + key * 0.36, o + out * 2, hole.z1 - 0.06], [hole.s - key * 0.36, o + out * 2, hole.z1 - 0.06]],
      [[hole.s - key / 2, o, hole.z1 + wide * 1.5], [hole.s + key / 2, o, hole.z1 + wide * 1.5], [hole.s + key / 2, o + out * 2, hole.z1 + wide * 1.5], [hole.s - key / 2, o + out * 2, hole.z1 + wide * 1.5]], { caps: [true, true] });
  }
  // A round window on the wall plane o: a pane with a cross of bars, in a ring that stands out.
  oculus(s, z, r, o, { ring = this.rgb, frame = "#cfc9b6", night = 0.4, wide = 0.2 } = {}) {
    const disc = (q, d) => Array.from({ length: 16 }, (_, i) => [s + Math.cos(i * Math.PI / 8) * q, o + d, z + Math.sin(i * Math.PI / 8) * q]);
    const [a, b, c] = [disc(r, 0.09), disc(r + wide, 0.09), disc(r + wide, 0)];
    this.paint("bare_concrete", ring);
    a.forEach((p, i) => { const j = (i + 1) % 16; this.plate([p, a[j], b[j], b[i]], { out: [0, 1, 0] }); this.plate([b[i], b[j], c[j], c[i]], { from: [s, o, z] }); });
    this.paint("glass", "#ffc98a", night).plate(disc(r, 0.03), { out: [0, 1, 0] });
    this.paint("plain", frame);
    for (const [w, h] of [[0.03, r], [r, 0.03]]) this.plate([[s - w, o + 0.05, z - h], [s + w, o + 0.05, z - h], [s + w, o + 0.05, z + h], [s - w, o + 0.05, z + h]], { out: [0, 1, 0] });
  }
  // A clock face on the wall plane o: a pale disc, twelve strokes and two hands (ten past ten: it does not run). lit at night.
  dial(s, z, r, o, { face = "#e9e4d6", ink = "#1d1c1b", rim = "#2b2a28", night = 0.7 } = {}) {
    const ring = (q, d) => Array.from({ length: 20 }, (_, i) => [s + Math.sin(i * Math.PI / 10) * q, o + d, z + Math.cos(i * Math.PI / 10) * q]);
    this.paint("plain", rim).plate(ring(r * 1.1, 0.02), { out: [0, 1, 0] });
    this.paint("plain", face, night).plate(ring(r, 0.035), { out: [0, 1, 0] });
    this.paint("plain", ink);
    const stroke = (angle, from, to, wide) => {
      const d = [Math.sin(angle), Math.cos(angle)], e = [d[1] * wide / 2, -d[0] * wide / 2], p = (q, k) => [s + d[0] * q + e[0] * k, o + 0.05, z + d[1] * q + e[1] * k];
      this.plate([p(from, -1), p(to, -1), p(to, 1), p(from, 1)], { out: [0, 1, 0] });
    };
    for (let k = 0; k < 12; k++) stroke(k * Math.PI / 6, r * 0.74, r * 0.93, r * (k % 3 ? 0.05 : 0.09));
    stroke(-Math.PI / 3 + 0.09, -r * 0.12, r * 0.5, r * 0.09);
    stroke(Math.PI / 3, -r * 0.15, r * 0.74, r * 0.06);
  }
}

// The head of an opening, left to right: [[s, z], ...]. A round arch or a flatter one, by its rise over its width; point: a pointed arch.
export function arch({ s, w, z1, rise = 0, point = false }, steps = point ? 6 : 10) {
  if (!rise) return [[s - w / 2, z1], [s + w / 2, z1]];
  if (point) {
    const h = w / 2, r = (h * h + rise * rise) / w; // each side an arc about a point on the springing line
    return Array.from({ length: steps + 1 }, (_, i) => { const x = -h + w * i / steps; return [s + x, z1 - rise + Math.sqrt(Math.max(0, r * r - (Math.abs(x) + r - h) ** 2))]; });
  }
  const h = w / 2, tall = rise >= h, r = tall ? h : (h * h + rise * rise) / (2 * rise), spring = z1 - rise;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const x = tall ? -h * Math.cos(Math.PI * i / steps) : -h + w * i / steps;
    return [s + x, tall ? spring + rise * Math.sin(Math.PI * i / steps) : spring + Math.sqrt(Math.max(0, r * r - x * x)) - (r - rise)];
  });
}

// A curved roof on a rectangle, of the East Asian kinds: long: half its length at the eaves (along s), deep: half its depth, gable: how far
// in from the end eaves the gable stands (0: gables at the ends; deep: hips all the way), rise: eaves to ridge, sag: 0 a straight slope, up to 1
// hollow, lift: how much the corners turn up, within `reach` metres of them. at: height of the eaves.
export function sweptRoof({ long, deep, gable = 0, rise, sag = 0.4, lift = 0, reach = 4, at = 0 }) {
  const up = x => { const t = Math.max(0, Math.min(1, x / deep)); return rise * ((1 - sag) * t + sag * t * t); };
  const corner = (s, o) => { const d = Math.hypot(long - Math.abs(s), deep - Math.abs(o)); return lift * Math.max(0, 1 - d / reach) ** 2; };
  const height = (s, o) => at + up(gable > 0 ? Math.min(deep - Math.abs(o), Math.abs(s) > long - gable ? long - Math.abs(s) : Infinity) : deep - Math.abs(o)) + corner(s, o);
  const end = long - gable; // the gables' plane
  return { long, deep, gable, end, at, rise, up, corner, height,
    slope: (s, x) => [s, deep - x, at + up(x) + corner(s, deep - x)], // x metres in from the front eaves
    hip: (o, x) => [long - x, o, at + up(x) + corner(long - x, o)] };
}

// Draws it: tiles as plates with a round rib every `rib` metres, the hips, and the underside. verge: how far the tiles pass the gable;
// inner: how far in from the eaves it goes (a skirt round an upper storey stops at that storey's walls).
export function drawRoof(shape, roof, { tile, ribTile = tile, material = "roof", rib = 0.32, ribR = 0.06, across = 7, down = 5, under = null, verge = 0, thick = 0.14, edge = null, lit = 0, inner = roof.deep }) {
  const { long, deep, end } = roof, gable = Math.min(roof.gable, inner);
  for (const side of [1, -1]) {
    const put = p => [p[0], p[1] * side, p[2]], half = x => gable && x < roof.gable ? long - x : end + (gable ? verge : 0);
    const stops = [...new Set([...Array.from({ length: down + 1 }, (_, i) => inner * i / down), ...(gable ? [gable] : [])])].sort((a, b) => a - b);
    shape.paint(material, tile, lit);
    for (let i = 1; i < stops.length; i++) {
      const [a, b] = [stops[i - 1], stops[i]], wide = [half(a + 1e-6), half(b - 1e-6)];
      for (let j = 0; j < across; j++) {
        // finer towards the ends, where the corners turn up
        const f = k => { const t = 2 * k / across - 1; return Math.sign(t) * (1 - (1 - Math.abs(t)) ** 1.6); };
        shape.plate([roof.slope(wide[0] * f(j), a), roof.slope(wide[0] * f(j + 1), a), roof.slope(wide[1] * f(j + 1), b), roof.slope(wide[1] * f(j), b)].map(put), { out: [0, side, 1.5] });
      }
    }
    const count = Math.max(2, Math.round(2 * long / rib));
    if (rib) for (let k = 0; k <= count; k++) {
      const s = -long + 2 * long * k / count, to = Math.min(inner, Math.abs(s) <= end + (gable ? verge : 0) ? deep : long - Math.abs(s));
      if (to > 0.3) ribbon(shape, Array.from({ length: down + 1 }, (_, i) => put(roof.slope(s, to * i / down))), [1, 0], ribR, material, ribTile, lit);
    }
    if (gable) {
      const flip = p => [p[0] * side, p[1], p[2]];
      shape.paint(material, tile, lit);
      const n = Math.max(2, Math.round(down * gable / inner) + 1), wide = 5;
      for (let i = 0; i < n; i++) for (let j = 0; j < wide; j++) {
        const f = k => { const t = 2 * k / wide - 1; return Math.sign(t) * (1 - (1 - Math.abs(t)) ** 1.6); }, [a, b] = [gable * i / n, gable * (i + 1) / n];
        shape.plate([roof.hip((deep - a) * f(j), a), roof.hip((deep - a) * f(j + 1), a), roof.hip((deep - b) * f(j + 1), b), roof.hip((deep - b) * f(j), b)].map(flip), { out: [side, 0, 1.5] });
      }
      const many = Math.max(2, Math.round(2 * deep / rib));
      if (rib) for (let k = 0; k <= many; k++) {
        const o = -deep + 2 * deep * k / many, to = Math.min(gable, deep - Math.abs(o));
        if (to > 0.3) ribbon(shape, Array.from({ length: 4 }, (_, i) => flip(roof.hip(o, to * i / 3))), [0, 1], ribR, material, ribTile, lit);
      }
    }
  }
  // The edge all round, and the boards seen from below: a little under the tiles, up the same slope.
  const steps = 14, ends = Array.from({ length: steps + 1 }, (_, k) => 2 * k / steps - 1).map(t => Math.sign(t) * (1 - (1 - Math.abs(t)) ** 1.6));
  const loop = (x, drop) => [...ends.map(t => [t * (long - x), deep - x]), ...ends.slice(1).map(t => [long - x, -t * (deep - x)]),
    ...ends.slice(1).map(t => [-t * (long - x), -(deep - x)]), ...ends.slice(1, -1).map(t => [-(long - x), t * (deep - x)])].map(([s, o]) => [s, o, roof.at + roof.up(gable ? x : 0) + roof.corner(s, o) - drop]);
  if (gable) {
    shape.paint(material, edge ?? ribTile, lit).skin(loop(0, thick), loop(0, -0.02), { caps: [false, false] });
    if (under) { const far = Math.min(gable, 2.6), [a, b] = [loop(0, thick), loop(far, thick + 0.05)]; shape.paint("plain", under, lit); a.forEach((p, i) => { const j = (i + 1) % a.length; shape.plate([p, a[j], b[j], b[i]], { out: [0, 0, -1] }); }); }
  } else for (const side of [1, -1]) {
    shape.paint(material, edge ?? ribTile, lit);
    for (let i = 1; i < ends.length; i++) {
      const [p, q] = [ends[i - 1], ends[i]].map(t => { const [s, o, z] = roof.slope(t * long, 0); return [s, o * side, z]; });
      shape.plate([[p[0], p[1], p[2] - thick], [q[0], q[1], q[2] - thick], q, p], { out: [0, side, 0] });
    }
  }
}

// A half-round rib of tiles down a slope: two leaning faces.
function ribbon(shape, line, [ds, d0], r, material, tile, lit) {
  shape.paint(material, tile, lit);
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]], off = (p, k, up) => [p[0] + ds * k * r, p[1] + d0 * k * r, p[2] + up];
    shape.plate([off(a, -1, 0), off(b, -1, 0), off(b, 0, r * 1.3), off(a, 0, r * 1.3)], { out: [-ds, -d0, 0.8] });
    shape.plate([off(a, 1, 0), off(b, 1, 0), off(b, 0, r * 1.3), off(a, 0, r * 1.3)], { out: [ds, d0, 0.8] });
  }
}
