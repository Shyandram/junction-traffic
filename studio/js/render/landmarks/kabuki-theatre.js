// The front of the Kabukiza theatre (歌舞伎座, rebuilt 2013) at Higashi-Ginza: two white wings with a tiled hip-and-gable roof turned to
// the street, the recessed middle under a long roof with its row of red lanterns, the curved porch gable (唐破風) and the low tiled
// roof along the pavement. d: the numbers of landmarks.json. The tower and everything behind are the city model's.
// Left out: the theatre's crest, its name, the banners and the posters (plain fields here).
import { drawRoof, sweptRoof } from "./shape.js";
import { gableWalls, slopeRidges } from "./swept.js";

const WHITE = "#e6e1d5", PALE = "#d5cfc1", TILE = "#6b6e70", RIB = "#5c5f61", EDGE = "#55585a", RED = "#a3202a", GOLD = "#c39a3c", DARK = "#2a2320", WOOD = "#5a3a28", PURPLE = "#4a2a63", LANTERN = "#c5242c";
const NIGHT = 0.1; // [assumed] the walls are floodlit in the evening

export function kabukiTheatre(m, d, { ring }) {
  const g = frame(m, d, ring), over = d.eaves_overhang;
  for (const [side, back] of [[-1, d.left_depth], [1, d.right_depth]]) wing(g, d, side, back);
  middle(g, d);
  porch(g, d);
  // Under the roofs and behind the walls, so that nothing stands open: the theatre's own block up to the garden's edge.
  const w = d.front_width / 2 - over;
  g.paint("bare_concrete", PALE).block(-w, w, -d.podium_depth, -d.middle_roof_depth, 0, d.ridge_height - 0.1);
  g.paint("plain", "#3f5a33").block(-d.middle_width / 2 + 1, d.middle_width / 2 - 1, -d.middle_roof_depth - 1.3, -d.middle_roof_depth - 0.5, d.ridge_height - 0.1, d.ridge_height + 0.8); // the garden's hedge
}

// The front line of the outline (its two far corners): s from its middle, o 0 on it.
const line = (d, ring) => d.front_corners.map(i => ring[i]);
function frame(m, d, ring) {
  const [a, b] = line(d, ring), l = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  return Object.assign(Object.create(Object.getPrototypeOf(m)), m, { origin: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], u, n: [u[1], -u[0]] });
}

const flat = colour => (shape, hole, head, o) => shape.paint("plain", colour).plate([[hole.s - hole.w / 2, o, hole.z0], [hole.s + hole.w / 2, o, hole.z0], [hole.s + hole.w / 2, o, hole.z1], [hole.s - hole.w / 2, o, hole.z1]], { out: [0, 1, 0] });
const window_ = (shape, hole, head, o) => shape.glazing(hole, head, o, { frame: "#7c2026", bars: [3, 0], wide: 0.07, night: 0.35, border: 0.11 });
const lattice = (shape, hole, head, o) => shape.glazing(hole, head, o, { frame: WOOD, bars: [9, 1], wide: 0.05, night: 0.5, border: 0.1 });
// A row of paper lanterns between s0 and s1, their middles at z.
function lanterns(g, s0, s1, o, z, { r = 0.19, step = 0.56 } = {}) {
  const n = Math.max(1, Math.round((s1 - s0) / step));
  for (let k = 0; k < n; k++) {
    const s = s0 + (s1 - s0) * (k + 0.5) / n;
    g.paint("plain", LANTERN, 0.7).turn([s, o], [[r * 0.6, z - r * 1.15], [r, z - r * 0.5], [r, z + r * 0.5], [r * 0.6, z + r * 1.15]], 8, { caps: false });
    g.paint("plain", "#1f1a18").turn([s, o], [[r * 0.62, z + r * 1.1], [r * 0.62, z + r * 1.35]], 6, { smooth: false });
  }
}
const stud = (g, s, o, z) => g.paint("plain", GOLD).turn([s, o], [[0.13, z - 0.13], [0.13, z + 0.13]], 6, { smooth: false });
const curve = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n);

function wing(g, d, side, back) {
  const c = side * (d.front_width / 2 - d.wing_width / 2), half = d.wing_width / 2, w = half - d.eaves_overhang, o = -d.front_overhang, eaves = d.eaves_height, k = g.turned(0, c, 0), wall = eaves + 0.35;
  const row = (z0, z1, holes, fill) => k.paint("plaster", WHITE, NIGHT).wall(-w, w, z0, z1, holes, { o, depth: 0.3, reveal: PALE, fill });
  row(0, 4.7, [-1, 0, 1].map(i => ({ s: i * w * 0.62, w: 2.3, z0: 0.05, z1: 2.7 })), lattice);
  row(4.7, 8.4, [{ s: 0, w: 2.4, z0: 5.35, z1: 7.65 }], window_);
  row(8.4, 12.2, [{ s: 0, w: 2.4, z0: 9.2, z1: 11.35 }], window_);
  row(12.2, wall, [{ s: 0, w: 2.2, z0: 12.95, z1: 13.55 }], flat(DARK));
  k.paint("plaster", WHITE, NIGHT);
  for (const s of [-1, 1]) k.plate([[s * w, o, 0], [s * w, -back + 0.5, 0], [s * w, -back + 0.5, wall], [s * w, o, wall]], { out: [s, 0, 0] });
  // The frame of the wall: round posts, beams between them, gilt studs where they cross.
  const posts = [-w + 0.3, -w * 0.36, w * 0.36, w - 0.3];
  for (const s of posts) k.paint("plain", WHITE, NIGHT).turn([s, o + 0.05], [[0.36, 4.9], [0.36, eaves - 0.9]], 12, { caps: false });
  for (const [z, out] of [[4.75, 0.2], [8.15, 0.14], [11.85, 0.14], [eaves - 1.15, 0.2]]) {
    k.paint("plain", PALE, NIGHT).block(-w - 0.05, w + 0.05, o, o + out, z, z + 0.32, { caps: [true, true] });
    for (const s of posts) stud(k, s, o + 0.38, z + 0.16);
  }
  // Brackets under the eaves, stepping out, and the beam they carry.
  k.paint("plain", WHITE, NIGHT);
  for (const s of posts) for (let i = 0; i < 3; i++) {
    const z = eaves - 0.85 + i * 0.32;
    k.block(s - 0.16, s + 0.16, o, o + 0.55 + 0.42 * i, z, z + 0.24, { caps: [true, true] });
    k.block(s - 0.35 - 0.16 * i, s + 0.35 + 0.16 * i, o + 0.3 + 0.42 * i, o + 0.55 + 0.42 * i, z + 0.05, z + 0.26, { caps: [true, true] });
  }
  k.block(-half + 0.9, half - 0.9, o + 1.2, o + 1.45, eaves + 0.12, eaves + 0.36, { caps: [true, true] });
  // The balcony with its red rail.
  const b = w * 0.66;
  k.paint("plain", WHITE, NIGHT).block(-b, b, o, o + 1.05, 8.45, 8.66, { caps: [true, true] });
  for (const s of [-b + 0.6, b - 0.6]) for (let i = 0; i < 2; i++) k.block(s - 0.45 + 0.15 * i, s + 0.45 - 0.15 * i, o, o + 0.85 - 0.4 * i, 8.2 - 0.26 * i, 8.45 - 0.26 * i, { caps: [true, true] });
  k.paint("plain", RED, 0.05);
  for (const [z, more] of [[8.75, 0], [9, 0], [9.3, 0.35]]) { k.block(-b - more, b + more, o + 0.92, o + 1.02, z, z + 0.09, { caps: [true, true] }); for (const s of [-1, 1]) k.block(s * (b - 0.05) - 0.05, s * (b - 0.05) + 0.05, o, o + 0.95 + more, z, z + 0.09, { caps: [true, true] }); }
  for (const s of curve(-b + 0.06, b - 0.06, 5)) k.block(s - 0.05, s + 0.05, o + 0.92, o + 1.02, 8.66, 9.32);

  // The roof: its ridge runs back from the street, the gable to the front.
  const l = back / 2, r = k.turned(90, 0, -l), roof = sweptRoof({ long: l, deep: half, gable: d.gable_inset, rise: d.ridge_height - eaves - 0.3, sag: 0.38, lift: 0.75, reach: 5.5, at: eaves + 0.3 });
  drawRoof(r, roof, { tile: TILE, ribTile: RIB, material: "roof", rib: 0.36, ribR: 0.07, across: 9, down: 6, verge: 0.55, under: PALE, edge: EDGE, thick: 0.24, lit: 0 });
  gableWalls(r, roof, { colour: WHITE, lit: NIGHT });
  slopeRidges(r, roof, { material: "roof", colour: RIB, wide: 0.34, tall: 0.34, verge: 0.45, flick: 0.2 });
  // Rafter ends under the eaves.
  r.paint("plain", WHITE, NIGHT);
  for (const s of curve(-l + 0.5, l - 0.5, Math.round(back / 0.6))) for (const q of [-1, 1]) r.block(s - 0.08, s + 0.08, q > 0 ? half - 1.6 : -half + 0.15, q > 0 ? half - 0.15 : -half + 1.6, eaves + 0.04 + roof.corner(s, half - 0.4), eaves + 0.17 + roof.corner(s, half - 0.4), { caps: [true, false] });
  for (const q of curve(-half + 0.5, half - 0.5, Math.round(half * 2 / 0.6))) r.block(-l + 0.15, -l + 1.6, q - 0.08, q + 0.08, eaves + 0.04 + roof.corner(l - 0.4, q), eaves + 0.17 + roof.corner(l - 0.4, q), { caps: [true, false] });
  // Barge boards, white with gilt at the top and the feet, and the pendant under the ridge.
  const plane = -roof.end - 0.55, slope = (from, to, drop) => curve(from, to, 6).map(x => [plane, 0, roof.at + roof.up(x) - drop].map((v, i) => i === 1 ? roof.deep - x : v));
  for (const q of [-1, 1]) {
    const run = (from, to) => slope(from, to, 0.62).map(p => [p[0], p[1] * q, p[2]]);
    r.paint("plain", WHITE, NIGHT).bar(run(roof.gable, roof.deep), 0.14, 0.52);
    r.paint("plain", GOLD, 0.04);
    for (const [a, z] of [[roof.gable, roof.gable + 1.1], [roof.deep - 1, roof.deep]]) r.bar(run(a, z).map(p => [p[0] - 0.03, p[1], p[2] + 0.06]), 0.14, 0.36);
  }
  const top = roof.at + roof.up(roof.deep);
  r.paint("plain", WHITE, NIGHT).plate([[plane - 0.1, -0.5, top - 0.9], [plane - 0.1, 0, top - 1.75], [plane - 0.1, 0.5, top - 0.9], [plane - 0.1, 0, top - 0.6]], { out: [-1, 0, 0] });
  stud(r, plane - 0.16, 0, top - 1);
  // A beam across the gable's foot, a dark vent over it.
  const foot = roof.at + roof.up(roof.gable), wide = (roof.deep - roof.gable) * 0.5;
  r.paint("plain", PALE, NIGHT).block(-roof.end - 0.12, -roof.end + 0.1, -wide, wide, foot + 0.25, foot + 0.5, { caps: [true, true] });
  // The ridge, and the demon tile at its street end.
  r.paint("roof", RIB).block(-roof.end - 0.6, l - 1, -0.26, 0.26, top - 0.1, top + 0.5);
  r.paint("roof", EDGE).block(-roof.end - 0.65, l - 1, -0.34, 0.34, top + 0.5, top + 0.62, { caps: [true, true] });
  demon(r, -roof.end - 0.72, top + 0.15, 1);
}

// 鬼瓦: the ornament that closes a ridge, seen from the street as a shield with a curl at each side. In a frame whose -s is the street.
function demon(r, s, z, size) {
  r.paint("roof", EDGE);
  const outline = [[-0.62, -0.25], [-0.8, 0], [-0.55, 0.2], [-0.5, 0.62], [-0.3, 0.72], [-0.2, 1], [0, 1.12], [0.2, 1], [0.3, 0.72], [0.5, 0.62], [0.55, 0.2], [0.8, 0], [0.62, -0.25]].map(([o, up]) => [o * size, up * size]);
  for (let i = 1; i < outline.length; i++) {
    const [a, b] = [outline[i - 1], outline[i]];
    r.plate([[s, 0, z], [s, a[0], z + a[1]], [s, b[0], z + b[1]]], { out: [-1, 0, 0] });
    r.plate([[s, a[0], z + a[1]], [s, b[0], z + b[1]], [s + 0.3, b[0], z + b[1]], [s + 0.3, a[0], z + a[1]]], { from: [s, 0, z + 0.3] });
  }
  r.paint("roof", RIB).turn([s - 0.02, 0], [[0.3 * size, z + 0.15], [0.34 * size, z + 0.42], [0.2 * size, z + 0.7]], 8, { smooth: false });
}

function middle(g, d) {
  const half = d.middle_width / 2, o = -d.middle_setback, eaves = d.eaves_height, wall = eaves + 0.2;
  const row = (z0, z1, holes, fill) => g.paint("plaster", WHITE, NIGHT).wall(-half, half, z0, z1, holes, { o, depth: 0.3, reveal: PALE, fill });
  row(0, 4.7, curve(-6.4, 6.4, 4).map(s => ({ s, w: 2.4, z0: 0.05, z1: 2.9 })), lattice);
  row(4.7, 12, curve(-6.8, 6.8, 4).map(s => ({ s, w: 1.8, z0: 9.25, z1: 11.2 })), window_);
  g.paint("plaster", DARK).wall(-half, half, 12, wall, [], { o });
  for (const s of curve(-8.5, 8.5, 5)) g.paint("plain", WHITE, NIGHT).turn([s, o + 0.05], [[0.33, 4.9], [0.33, wall]], 10, { caps: false });
  for (const [z, out] of [[4.75, 0.2], [8.3, 0.12], [11.6, 0.16]]) g.paint("plain", PALE, NIGHT).block(-half, half, o, o + out, z, z + 0.32, { caps: [true, true] });
  // The gallery of lanterns under the eaves.
  g.paint("plain", RED, 0.05);
  for (const z of [12.05, 13.3]) g.block(-half, half, o + 0.5, o + 0.62, z, z + 0.14, { caps: [true, true] });
  lanterns(g, -half + 0.2, half - 0.2, o + 0.56, 12.75, { r: 0.23, step: 0.62 });
  g.paint("plain", WHITE, NIGHT);
  for (const s of curve(-8.5, 8.5, 5)) for (let i = 0; i < 2; i++) g.block(s - 0.16, s + 0.16, o, o + 0.7 + 0.5 * i, eaves - 0.75 + 0.35 * i, eaves - 0.48 + 0.35 * i, { caps: [true, true] });
  // The long roof between the wings; its other slope is under the garden.
  const reach = d.middle_roof_depth - d.middle_eaves, roof = sweptRoof({ long: half + 0.6, deep: reach, rise: d.ridge_height - eaves - 0.25, sag: 0.2, at: eaves + 0.2 });
  drawRoof(g.turned(0, 0, -d.middle_roof_depth), roof, { tile: TILE, ribTile: RIB, material: "roof", rib: 0.36, ribR: 0.07, across: 4, down: 5, edge: EDGE, thick: 0.24 });
  g.paint("plain", PALE, NIGHT).plate([[-half, -d.middle_eaves - 0.02, eaves - 0.05], [half, -d.middle_eaves - 0.02, eaves - 0.05], [half, o, eaves + 0.1], [-half, o, eaves + 0.1]], { out: [0, 0, -1] });
  g.paint("plain", WHITE, NIGHT);
  for (const s of curve(-half + 0.3, half - 0.3, 32)) g.block(s - 0.08, s + 0.08, -d.middle_eaves - 1.6, -d.middle_eaves - 0.1, eaves - 0.2, eaves - 0.06, { caps: [true, false] });
  // The low roof along the pavement, on both sides of the porch, with small lanterns under its edge.
  for (const side of [-1, 1]) {
    const [a, b] = [d.porch_width / 2 + 0.1, d.front_width / 2 - 0.3].map(v => v * side), [s0, s1] = [Math.min(a, b), Math.max(a, b)], back = -d.front_overhang, out = -0.15, high = 4.75, low = 3.7;
    g.paint("roof", TILE).plate([[s0, out, low], [s1, out, low], [s1, back, high], [s0, back, high]], { out: [0, 0.4, 1] });
    g.paint("plain", PALE, NIGHT).plate([[s0, out, low - 0.2], [s1, out, low - 0.2], [s1, back, low - 0.05], [s0, back, low - 0.05]], { out: [0, 0, -1] });
    g.paint("roof", EDGE).plate([[s0, out, low - 0.2], [s1, out, low - 0.2], [s1, out, low + 0.03], [s0, out, low + 0.03]], { out: [0, 1, 0] });
    for (const s of [s0, s1]) g.plate([[s, out, low - 0.2], [s, back, low - 0.05], [s, back, high], [s, out, low]], { out: [s === s0 ? -1 : 1, 0, 0] });
    g.paint("roof", RIB);
    for (const s of curve(s0 + 0.1, s1 - 0.1, Math.round((s1 - s0) / 0.36))) g.bar([[s, out, low], [s, back, high]], 0.13, 0.08);
    lanterns(g, s0 + 0.6, s1 - 0.6, out - 0.45, low - 0.5, { r: 0.13, step: 0.75 });
    g.paint("plain", WHITE, NIGHT);
    for (const s of curve(s0 + 0.5, s1 - 0.5, 4)) g.block(s - 0.12, s + 0.12, out - 0.55, out - 0.31, 0, low - 0.15);
    stand(g, side * d.stand_from_middle);
  }
}

// A wooden notice stand under a little roof of its own; its sheets are plain.
function stand(g, c) {
  const h = 2.9, w = 3.2;
  g.paint("plain", WOOD);
  for (const s of [-w, w]) for (const o of [0.6, 2.7]) g.block(c + s - 0.12, c + s + 0.12, o - 0.12, o + 0.12, 0, h);
  g.block(c - w, c + w, 2.6, 2.74, 0.95, 1.1, { caps: [true, true] }); g.block(c - w, c + w, 2.6, 2.74, 2.45, 2.6, { caps: [true, true] });
  g.paint("plain", "#3a2a20").block(c - w, c + w, 2.4, 2.68, 1.1, 2.45, { caps: [true, true] });
  ["#d9cfae", "#b9ac93", "#cfc4a8", "#a89a84"].forEach((colour, i) => { const s = c - w + 0.95 + i * (2 * w - 1.9) / 3; g.paint("plain", colour, 0.5).plate([[s - 0.6, 2.7, 1.18], [s + 0.6, 2.7, 1.18], [s + 0.6, 2.7, 2.38], [s - 0.6, 2.7, 2.38]], { out: [0, 1, 0] }); });
  g.paint("roof", EDGE).skin([[c - w - 0.3, 0.2, h], [c + w + 0.3, 0.2, h], [c + w + 0.3, 3.4, h], [c - w - 0.3, 3.4, h]], [[c - w - 0.2, 1.7, h + 0.6], [c + w + 0.2, 1.7, h + 0.6], [c + w + 0.2, 1.9, h + 0.6], [c - w - 0.2, 1.9, h + 0.6]], { caps: [true, true] });
}

// The porch under its curved gable: high in the middle, hollow towards the ends.
function porch(g, d) {
  const half = d.porch_width / 2, front = d.porch_front, back = -d.middle_setback, low = d.porch_eaves_height, rise = d.porch_ridge_height - low;
  const up = s => low + rise * (0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, Math.abs(s) / half) ** 0.92)), stops = curve(-half, half, 24);
  for (let i = 1; i < stops.length; i++) {
    const [a, b] = [stops[i - 1], stops[i]];
    g.paint("roof", TILE).plate([[a, front, up(a)], [b, front, up(b)], [b, back, up(b)], [a, back, up(a)]], { out: [0, 0, 1] });
    g.paint("plain", PALE, NIGHT).plate([[a, front, up(a) - 0.55], [b, front, up(b) - 0.55], [b, back, up(b) - 0.55], [a, back, up(a) - 0.55]], { out: [0, 0, -1] });
    // The board under the edge: grey tile ends, white below, gilt in the middle and at the feet.
    g.paint("roof", EDGE).plate([[a, front, up(a) - 0.16], [b, front, up(b) - 0.16], [b, front, up(b) + 0.04], [a, front, up(a) + 0.04]], { out: [0, 1, 0] });
    g.paint("plain", WHITE, NIGHT).plate([[a, front - 0.05, up(a) - 0.6], [b, front - 0.05, up(b) - 0.6], [b, front - 0.05, up(b) - 0.16], [a, front - 0.05, up(a) - 0.16]], { out: [0, 1, 0] });
    const mid = Math.abs(a + b) / 2;
    if (mid < half * 0.26 || mid > half * 0.68 && mid < half * 0.9) g.paint("plain", GOLD, 0.06).plate([[a, front - 0.02, up(a) - 0.52], [b, front - 0.02, up(b) - 0.52], [b, front - 0.02, up(b) - 0.24], [a, front - 0.02, up(a) - 0.24]], { out: [0, 1, 0] });
  }
  for (const s of [-1, 1]) g.paint("plain", WHITE, NIGHT).plate([[s * half, front, low - 0.6], [s * half, back, low - 0.6], [s * half, back, low], [s * half, front, low]], { out: [s, 0, 0] });
  g.paint("roof", RIB);
  for (const o of curve(front - 0.1, back + 0.2, 11)) g.bar(stops.map(s => [s, o, up(s)]), 0.13, 0.08);
  g.block(-0.24, 0.24, back, front - 0.1, up(0) - 0.05, up(0) + 0.4);
  demon(g.turned(-90, 0, 0), -front - 0.05, up(0) + 0.1, 0.95);
  // The pendant under the middle, and the panel behind it.
  g.paint("plain", WHITE, NIGHT);
  const drop = [[-1.5, -0.55], [-0.95, -0.95], [-0.45, -0.9], [0, -1.35], [0.45, -0.9], [0.95, -0.95], [1.5, -0.55]];
  for (let i = 1; i < drop.length; i++) g.plate([[drop[i - 1][0], front - 0.1, up(0) - 0.5], [drop[i][0], front - 0.1, up(0) - 0.5], [drop[i][0], front - 0.1, up(0) + drop[i][1]], [drop[i - 1][0], front - 0.1, up(0) + drop[i - 1][1]]], { out: [0, 1, 0] });
  // Posts, beams, lanterns, and the purple curtain in two swags (no crest).
  const w = half - 0.75;
  for (const s of [-w, w]) for (const o of [front - 0.7, back + 0.6]) g.paint("plain", WHITE, NIGHT).turn([s, o], [[0.42, 0], [0.34, 0.25], [0.34, low - 0.7]], 12, { caps: false });
  g.paint("plain", WHITE, NIGHT).block(-w - 0.5, w + 0.5, front - 0.85, front - 0.55, 3.75, 4.15, { caps: [true, true] });
  g.paint("plain", RED, 0.05);
  for (const z of [4.3, 5.25]) g.block(-w, w, front - 0.72, front - 0.62, z, z + 0.1, { caps: [true, true] });
  lanterns(g, -w + 0.3, w - 0.3, front - 0.68, 4.82, { r: 0.2, step: 0.55 });
  g.paint("plain", PURPLE, 0.12);
  const hem = s => 2.35 + 0.75 * (2 * Math.abs(Math.abs(s) / w - 0.5)) ** 2, cloth = curve(-w + 0.3, w - 0.3, 24);
  for (let i = 1; i < cloth.length; i++) { const [a, b] = [cloth[i - 1], cloth[i]], fold = s => front - 0.7 + 0.05 * Math.sin(s * 9); g.plate([[a, fold(a), hem(a)], [b, fold(b), hem(b)], [b, fold(b), 3.75], [a, fold(a), 3.75]], { out: [0, 1, 0] }); }
  g.paint("plain", "#8d8a84").block(-half, half, back, front - 0.2, 0, 0.06);
}

// Whether a face of the city model's shape is what this model stands for: the walls and roofs of the theatre's front block.
kabukiTheatre.covers = (points, d, { ring }) => {
  const [a, b] = line(d, ring), l = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  const mean = k => points.reduce((sum, p) => sum + p[k], 0) / points.length, [x, y] = [mean(0) - a[0], mean(1) - a[1]], s = x * u[0] + y * u[1], depth = y * u[0] - x * u[1];
  const zs = points.map(p => p[2]), top = Math.max(...zs), low = Math.min(...zs);
  if (s < -0.8 || s > l + 0.8 || top > d.ridge_height + 0.3) return false;
  const reach = s < l / 2 ? d.left_depth + 1.5 : d.right_depth + 0.5;
  return low < 1 ? depth < 3.5 || (s < 1 || s > l - 1) && depth < 12 : low > 12.5 && depth < reach;
};
