// 旗山天后宮 (1824): a one-storey Taiwanese temple. The front hall, open behind its columns, under a roof whose ridge is in three parts with
// swallowtail ends; brick walls with a door on either side; two more halls behind, brick wings with their gables to the front.
import { drawRoof, sweptRoof } from "./shape.js";
import { gableWalls, slopeRidges, swallowRidge } from "./swept.js";

const BRICK = "#8a4f41", TILE = "#7c4f41", RIB = "#6b4236", RED = "#64251f", STONE = "#87857b", TEAL = "#2c4f54", BAND = "#5f7c7e", CAP = "#2a3d5c", PINK = "#a58a82", GOLD = "#8f7440";
const tiles = { tile: TILE, ribTile: RIB, material: "roof", rib: 0.3, ribR: 0.075, under: RED, edge: RED, thick: 0.2 };

export function temple(m, d, { long, deep }) {
  const [a, b] = [d.hall_from, d.hall_to], c = (a + b) / 2, half = (b - a) / 2, eaves = d.eaves_height, rise = d.ridge_height - eaves;
  const depth = d.front_hall_depth / 2, hall = m.turned(0, c, deep - depth);
  frontHall(hall, d, half, depth);
  roofed(hall, { half, depth, eaves, rise, three: true });

  // --- the halls behind (their height and depth assumed), and the low roofs that join them to the wings
  const back = deep - 2 * depth, main = m.turned(0, c, back - 1.6 - 3.9), rear = m.turned(0, c, -deep + 2.6);
  box(main, half - 0.3, 3.6, eaves + 0.9); roofed(main, { half: half - 0.1, depth: 3.9, eaves: eaves + 0.7, rise: rise + 0.5 });
  box(rear, half - 0.3, 2.3, eaves + 0.4); roofed(rear, { half: half - 0.1, depth: 2.6, eaves: eaves + 0.2, rise });
  m.paint("brick", BRICK).block(-long + 0.4, long - 0.4, -deep + 0.4, d.slit_foot, 0, 3.1);
  m.paint("roof", "#6f5a50").plate([[-long + 0.4, -deep + 0.4, 3.12], [long - 0.4, -deep + 0.4, 3.12], [long - 0.4, d.slit_foot, 3.12], [-long + 0.4, d.slit_foot, 3.12]], { out: [0, 0, 1] });

  // --- the wings, gable to the front, and the walls with a door between them and the front hall
  for (const [s0, s1] of [[-long, d.south_wing_to], [d.north_wing_from, long]]) {
    const w = (s1 - s0) / 2, wing = m.turned(90, (s0 + s1) / 2, 0), high = Math.min(1.7, w * 0.62), roof = sweptRoof({ long: deep - 0.1, deep: w + 0.15, gable: 0, rise: high, sag: 0.12, at: 3.3 });
    for (const [turn, l, o] of [[0, deep - 0.4, w], [180, deep - 0.4, w]]) wing.turned(turn).paint("brick", BRICK).wall(-l, l, 0, 3.45, [], { o });
    const face = m.turned(0, (s0 + s1) / 2, 0);
    for (const turn of [0, 180]) face.turned(turn).paint("brick", BRICK).wall(-w, w, 0, 3.35, turn ? [] : [{ s: 0, w: 0.9, z0: 1.3, z1: 2.4 }], { o: deep - 0.4, depth: 0.2, reveal: STONE, fill: (q, hole, head, at) => q.glazing(hole, head, at, { frame: "#4d5a4c", bars: [4, 0], night: 0.25 }) });
    face.paint("bare_concrete", STONE).block(-w, w, deep - 0.4, deep - 0.36, 0, 0.9);
    drawRoof(wing, roof, { ...tiles, across: 5, down: 3 });
    gableWalls(wing, { ...roof, end: deep - 0.4 }, { material: "brick", colour: BRICK });
    wing.paint("plain", RED).bar([[-deep, 0, 3.3 + high], [deep, 0, 3.3 + high]], 0.24, 0.28);
    for (const e of [-1, 1]) for (const o of [-1, 1]) wing.paint("plain", "#c0b4a4").bar([[e * (deep - 0.2), o * (w + 0.15), 3.36], [e * (deep - 0.2), 0, 3.4 + high]], 0.2, 0.12);
  }
  for (const [s0, s1] of [[d.south_wing_to, a], [b, d.north_wing_from]]) gateWall(m.turned(0, (s0 + s1) / 2, deep - 0.55), (s1 - s0) / 2);
}

export const box = (m, l, q, h) => { for (const [turn, w, o] of [[0, l, q], [180, l, q], [90, q, l], [-90, q, l]]) m.turned(turn).paint("brick", BRICK).wall(-w, w, 0, h, [], { o }); };

// A roof with its gables at the ends and swallowtail ridges; three: the ridge in three parts, the middle one higher.
export function roofed(m, { half, depth, eaves, rise, three = false }) {
  const roof = sweptRoof({ long: half + 0.25, deep: depth + 0.35, gable: 0, rise, sag: 0.35, lift: 0.3, reach: 3, at: eaves });
  drawRoof(m, roof, { ...tiles, across: 8, down: 5 });
  gableWalls(m, { ...roof, end: half }, { material: "brick", colour: BRICK });
  slopeRidges(m, roof, { colour: RED, cap: TEAL, wide: 0.3, tall: 0.26, verge: -0.05 });
  const z = eaves + rise - 0.08, style = { body: TEAL, band: BAND, cap: CAP };
  swallowRidge(m, { half: half + 0.1, z, sag: three ? 0.75 : 0.45, tall: 0.42, horn: three ? 1.05 : 0.8, ...style });
  if (!three) return;
  const mid = half * 0.47, up = z + 0.52;
  swallowRidge(m, { half: mid, z: up, sag: 0.28, tall: 0.36, horn: 0.95, ...style });
  for (const s of [-1, 1]) { // the two short ridges that come down the tiles where the middle part ends
    const line = Array.from({ length: 5 }, (_, i) => { const p = roof.slope(0, roof.deep * (1 - 0.72 * i / 4)); return [s * mid, p[1], p[2]]; });
    m.paint("plain", RED).bar(line, 0.22, 0.3).paint("plain", TEAL).bar(line.map(p => [p[0], p[1], p[2] + 0.3]), 0.3, 0.07);
    m.paint("plain", TEAL).block(s * mid - 0.24, s * mid + 0.24, line[4][1] - 0.1, line[4][1] + 0.3, line[4][2], line[4][2] + 0.62, { taper: 0.08 });
    m.paint("plain", GOLD).block(s * mid - 0.12, s * mid + 0.12, line[4][1], line[4][1] + 0.2, line[4][2] + 0.62, line[4][2] + 0.9, { taper: 0.05 });
    dragon(m, s * 0.55, s * (mid - 0.35), q => up + 0.4 + 0.28 * (q / mid) ** 2, "#44594a");
  }
  saints(m, up + 0.38, 0.5);
}

// The three robed old men (福祿壽) in the middle of a ridge, the middle one taller.
export function saints(m, z, tall) {
  for (const [s, h, robe] of [[-0.3, 0.85, "#4a5a5e"], [0, 1, "#66583c"], [0.3, 0.85, "#6b4038"]]) {
    const k = h * tall;
    m.paint("plain", robe).turn([s, 0], [[0.23, z], [0.19, z + 0.35 * k], [0.2, z + 0.62 * k], [0.09, z + 0.74 * k]].map(([r, q]) => [r * tall, q]), 8);
    m.paint("plain", "#8d7b68").turn([s, 0], [[0.07, z + 0.72 * k], [0.1, z + 0.8 * k], [0.09, z + 0.9 * k]].map(([r, q]) => [r * tall, q]), 8);
    m.paint("plain", "#4a443c").turn([s, 0], [[0.095, z + 0.9 * k], [0.07, z + 0.97 * k], [0.02, z + k]].map(([r, q]) => [r * tall, q]), 8);
  }
}

// A dragon lying along a ridge, as far as it shows from the street: low loops of its body out of the ridge, growing from the tail, and at the
// other end its neck arched over, the head looking back along the ridge. ridge(s): the ridge's top.
export function dragon(m, tail, neck, ridge, colour, fringe = "#75503a") {
  const way = Math.sign(neck - tail), n = 36, body = [], long = neck - way * 0.45 - tail, loops = Math.max(2, Math.round(Math.abs(long) / 0.62));
  for (let i = 0; i <= n; i++) { const t = i / n, s = tail + long * t; body.push([s, ridge(s) - 0.1 + (0.22 + 0.14 * t) * Math.sin(Math.PI * loops * t) ** 2]); }
  const foot = ridge(neck), at = points => points.map(([out, up]) => [neck + way * out, foot + up]);
  const arch = at([[0.02, -0.12], [0.14, 0], [0.2, 0.14], [0.2, 0.28], [0.13, 0.4], [0.01, 0.47], [-0.13, 0.48], [-0.26, 0.44]]);
  for (const [line, side, thick] of [[body, way, t => 0.05 + 0.05 * Math.min(1, 2 * t)], [arch, -way, t => 0.12 - 0.02 * t]]) {
    coil(m.paint("plain", colour), line, thick);
    coil(m.paint("plain", fringe), line, t => 0.4 * thick(t), t => side * 0.95 * thick(t)); // the fringe down its back
  }
  // the head: brow, a long snout, the jaw a little open; the mane behind it
  coil(m.paint("plain", colour), at([[-0.2, 0.46], [-0.3, 0.44], [-0.4, 0.37], [-0.52, 0.31], [-0.64, 0.29], [-0.7, 0.27]]), t => 0.12 + 0.05 * Math.sin(Math.PI * Math.min(1, t * 1.6)) - 0.07 * t);
  coil(m, at([[-0.34, 0.3], [-0.46, 0.2], [-0.58, 0.16]]), t => 0.055 - 0.025 * t);
  for (const [out, up] of [[-0.1, 0.72], [0.04, 0.64], [-0.06, 0.3], [-0.2, 0.18]]) coil(m.paint("plain", fringe), at([[-0.3, 0.45], [(out - 0.3) / 2, (up + 0.45) / 2 + 0.02], [out, up]]), t => 0.1 - 0.085 * t);
}

// A round body along a line of points [s, z]; aside: how far to the left of the line.
function coil(m, line, radius, aside = () => 0) {
  const last = line.length - 1, rings = line.map(([s, z], i) => {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(last, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]), n = [(a[1] - b[1]) / l, (b[0] - a[0]) / l], r = radius(i / last), off = aside(i / last);
    return Array.from({ length: 7 }, (_, k) => { const w = 2 * Math.PI * k / 7, d = off + r * Math.cos(w); return [s + n[0] * d, r * Math.sin(w), z + n[1] * d]; });
  });
  for (let i = 1; i <= last; i++) m.skin(rings[i - 1], rings[i], { caps: [i === 1, i === last] });
}

export function frontHall(m, d, half, depth, { lions = true } = {}) {
  const top = d.eaves_height + 0.02, back = depth - d.porch_depth, floor = 0.32, k = Math.min(1, half / 5); // k: a narrower front, its doors closer
  m.paint("bare_concrete", STONE).block(-half, half, -depth, depth - 0.1, 0, floor);
  m.block(-half + 0.3, half - 0.3, depth - 0.1, depth + 0.25, 0, floor / 2);
  // the recessed wall: a wide door in the middle, two at the sides, carved windows between, a stone foot
  const doors = [{ s: 0, w: 1.75 * k, z0: floor, z1: 3 }, { s: -3.35 * k, w: 1.25 * k, z0: floor, z1: 2.9 }, { s: 3.35 * k, w: 1.25 * k, z0: floor, z1: 2.9 }];
  m.paint("plain", RED, 0.25).wall(-half + 0.3, half - 0.3, floor, top, doors, { o: back, depth: 0.35, reveal: RED, fill: (q, hole, head, at) => q.paint("plain", hole.s ? "#3a1a14" : "#4a1f16", hole.s ? 0.5 : 0.9).plate([[hole.s - hole.w / 2, at, hole.z0], [hole.s + hole.w / 2, at, hole.z0], [hole.s + hole.w / 2, at, hole.z1], [hole.s - hole.w / 2, at, hole.z1]], { out: [0, 1, 0] }) });
  for (const s of [-1, 1]) {
    m.paint("bare_concrete", STONE, 0.12).block(s * 1.75 * k - 0.72 * k, s * 1.75 * k + 0.72 * k, back, back + 0.08, floor, 1.35);
    m.paint("plain", "#31504b", 0.3).block(s * 1.75 * k - 0.42 * k, s * 1.75 * k + 0.42 * k, back, back + 0.06, 1.6, 2.85);
    m.paint("plain", GOLD, 0.3).block(s * 1.02 * k - 0.09, s * 1.02 * k + 0.09, back, back + 0.06, 0.9, 3).block(s * 2.58 * k - 0.09, s * 2.58 * k + 0.09, back, back + 0.06, 0.9, 3);
    // the columns, and the walls' decorated ends
    m.paint("concrete", STONE).turn([s * d.column_from_centre, depth - 0.45], [[0.3, floor], [0.3, 0.6], [0.2, 0.68], [0.2, 1.4]], 12).paint("plain", GOLD, 0.15).turn([s * d.column_from_centre, depth - 0.45], [[0.21, 1.4], [0.21, 2.4]], 12).paint("plain", RED, 0.15).turn([s * d.column_from_centre, depth - 0.45], [[0.18, 2.4], [0.18, top]], 12);
    const e = s * (half - 0.4);
    m.paint("brick", BRICK).block(e - 0.4, e + 0.4, -depth, depth - 0.15, 0, top - 0.3);
    m.paint("bare_concrete", PINK).block(e - 0.45, e + 0.45, depth - 0.15, depth, 0.3, 2.7); m.paint("bare_concrete", STONE).block(e - 0.45, e + 0.45, depth - 0.2, depth + 0.05, 0, 0.9);
    m.paint("plain", TEAL).block(e - 0.5, e + 0.5, depth - 0.3, depth + 0.1, 2.7, 3.05); m.paint("plain", "#c9c4b4").block(e - 0.42, e + 0.42, depth - 0.3, depth + 0.02, 3.05, top - 0.1);
    if (lions) lion(m, s * (half - 0.55), depth + 1.1);
  }
  m.paint("brick", BRICK).block(-half, half, -depth, -depth + 0.2, 0, top);
  m.paint("plain", "#37584f", 0.2).block(-half + 0.8, half - 0.8, depth - 0.6, depth - 0.3, top - 0.55, top, { caps: [true, true] });
  m.paint("plain", GOLD, 0.2).block(-half + 0.8, half - 0.8, depth - 0.3, depth - 0.27, top - 0.42, top - 0.3);
  m.paint("plain", "#94402f", 0.35).block(-d.column_from_centre + 0.25, d.column_from_centre - 0.25, depth - 0.3, depth - 0.24, top - 1.05, top - 0.5); // the embroidered cloth
  m.paint("plain", RED, 0.3).plate([[-half, back, top], [half, back, top], [half, depth, top], [-half, depth, top]], { out: [0, 0, -1] });
}

// A stone lion on its block.
function lion(m, s, o) {
  m.paint("concrete", "#6d706a").block(s - 0.42, s + 0.42, o - 0.55, o + 0.55, 0, 0.75);
  m.turn([s, o - 0.12], [[0.32, 0.75], [0.36, 1.0], [0.27, 1.35], [0.2, 1.5]], 10).turn([s, o + 0.08], [[0.12, 1.32], [0.27, 1.45], [0.29, 1.65], [0.2, 1.85], [0.05, 1.93]], 10);
  for (const k of [-1, 1]) m.turn([s + k * 0.16, o + 0.3], [[0.1, 0.75], [0.08, 1.3]], 6);
}

// A brick wall with a red door, a tablet over it and a little ridge of its own.
function gateWall(m, half) {
  m.paint("brick", BRICK).wall(-half, half, 0, 3.1, [{ s: 0, w: 0.95, z0: 0.15, z1: 2.35 }], { o: 0.2, depth: 0.18, reveal: STONE, fill: (q, hole, head, at) => { q.paint("plain", "#8a2a28", 0.05).plate([[-0.48, at, hole.z0], [0.48, at, hole.z0], [0.48, at, hole.z1], [-0.48, at, hole.z1]], { out: [0, 1, 0] }); q.paint("plain", "#4a1512").block(-0.015, 0.015, at, at + 0.02, hole.z0, hole.z1); } });
  m.paint("brick", BRICK).wall(-half, half, 0, 3.1, [], { o: -0.2 });
  m.turned(180).paint("brick", BRICK).wall(-half, half, 0, 3.1, [], { o: 0.2 });
  m.paint("bare_concrete", STONE);
  for (const s of [-1, 1]) m.block(s * (half + 0.62) / 2 - (half - 0.62) / 2, s * (half + 0.62) / 2 + (half - 0.62) / 2, 0.2, 0.24, 0, 0.85).block(s * 0.75 - 0.11, s * 0.75 + 0.11, 0.2, 0.24, 1.1, 2.5);
  m.paint("plain", "#5b7fa0").block(-0.45, 0.45, 0.2, 0.25, 2.55, 2.95);
  m.paint("plain", TEAL).block(-half * 0.75, half * 0.75, -0.3, 0.32, 3.1, 3.45); m.paint("roof", TILE).block(-half, half, -0.35, 0.4, 3.08, 3.2, { caps: [true, true] });
  swallowRidge(m, { half: half * 0.68, z: 3.45, sag: 0.25, tall: 0.25, wide: 0.26, horn: 0.6, body: TEAL, band: BAND, cap: CAP });
}
