// 新竹東寧宮 (1952): a wide porch towards the street on carved stone columns, its roof in steps: a name board in the middle under a roof
// of its own, a little roofed box at either side; the halls behind it. d: the numbers of landmarks.json.
import { drawRoof, sweptRoof } from "./shape.js";
import { slopeRidges, swallowRidge } from "./swept.js";
import { box, dragon, roofed, saints } from "./temple.js";

const RED = "#6c2822", TILE = "#7b4c38", RIB = "#6c4030", BLUE = "#4f6b75", PALE = "#a9a690", STONE = "#75766f", GOLD = "#94783f", BRICK = "#84594a";
const tiles = { tile: TILE, ribTile: RIB, material: "roof", rib: 0.28, ribR: 0.07, under: RED, edge: RIB, thick: 0.16, across: 6, down: 3 };
const ridge = { body: BLUE, band: "#7d6a50", cap: "#58757f" };

export function templePorch(at, d, frame) {
  const m = at.turned(0, d.moved_along, 0), long = frame.long - d.narrowed, { deep } = frame; // off the lane beside it
  const front = d.porch_front, back = front - d.porch_depth, c = d.column_from_centre, e = d.outer_column_from_centre, eaves = d.eaves_height, side = d.side_eaves_height;
  const p = m.turned(0, 0, front);
  m.paint("bare_concrete", "#8d8a80").block(-long + 0.2, long - 0.2, back, front + 0.5, 0, 0.12);
  // --- the middle: columns with dragons coiled about them, a painted beam, the roof, the name board and its own roof
  for (const s of [-1, 1]) {
    p.paint("concrete", STONE).turn([s * c, -0.4], [[0.52, 0.12], [0.5, 0.42], [0.36, 0.5], [0.36, eaves - 0.75]], 10);
    p.bar(Array.from({ length: 19 }, (_, i) => { const a = i * 0.75 * s; return [s * c + Math.cos(a) * 0.4, -0.4 + Math.sin(a) * 0.4, 0.7 + i * (eaves - 1.8) / 18]; }), 0.2, 0.2);
    p.paint("plain", RED, 0.12).block(s * c - 0.28, s * c + 0.28, -0.68, -0.12, eaves - 0.75, eaves).turn([s * e, -0.4], [[0.24, 0.12], [0.24, side]], 12);
    p.turn([s * c, 0.2 - d.porch_depth], [[0.22, 0.12], [0.22, eaves - 0.6]], 10);
  }
  for (const [a, b, colour] of [[-c, -c + 2.6, BLUE], [-c + 2.6, c - 2.6, PALE], [c - 2.6, c, BLUE]]) p.paint("plain", colour, 0.2).block(a, b, -0.55, -0.25, eaves - 0.72, eaves - 0.1, { caps: [true, true] });
  p.paint("plain", BLUE, 0.2);
  for (const s of [-1, 1]) p.plate([[s * (c - 0.2), -0.3, eaves - 0.72], [s * (c - 1.5), -0.3, eaves - 0.72], [s * (c - 0.2), -0.3, eaves - 1.15]], { out: [0, 1, 0] }); // the brackets
  small(p.turned(0, 0, -0.95), c + 0.55, 1.35, eaves, 0.75, 0.12);
  const board = d.board_half_width, z = eaves + 0.45, top = d.upper_eaves_height;
  p.paint("plain", RED, 0.12).block(-board, board, -1.7, -0.6, z, top);
  p.paint("plain", GOLD, 0.2).block(-1.1, 1.1, -0.6, -0.54, z + 0.25, top - 0.22);
  p.paint("plain", "#1c2a3c", 0.25).block(-1, 1, -0.6, -0.5, z + 0.35, top - 0.32);
  for (const s of [-1, 1]) p.paint("plain", BLUE, 0.2).block(s * 1.68 - 0.5, s * 1.68 + 0.5, -0.6, -0.53, z + 0.27, top - 0.24).paint("plain", "#a7b3ae", 0.2).block(s * 1.68 - 0.3, s * 1.68 + 0.3, -0.53, -0.5, z + 0.42, top - 0.42);
  small(p.turned(0, 0, -1.15), board + 0.65, 1.2, top, 0.55, 0.16);
  const crest = top + 0.45, r = p.turned(0, 0, -1.15);
  swallowRidge(r, { half: board + 0.1, z: crest, sag: 0.4, tall: 0.5, horn: 0.95, ...ridge });
  for (const s of [-1, 1]) dragon(r, s * 0.7, s * (board - 0.3), q => crest + 0.54 + 0.4 * (q / (board + 0.1)) ** 2, "#4a5c4a");
  saints(r, crest + 0.52, 0.8);
  figures(r, -0.8, 0.8, t => crest + 0.48 + 0.03 * (2 * t - 1) ** 2, 9); figures(r.turned(0, 0, 0.24), -board, board, t => crest + 0.05, 30);
  // the ridges beside the board, their outer ends drawn up
  for (const s of [-1, 1]) {
    const from = board + 0.15, l = p.turned(0, 0, -0.95), line = Array.from({ length: 9 }, (_, i) => { const t = i / 8; return [s * (from + (c - 0.1 - from) * t), 0, eaves + 0.62 + 0.75 * t ** 2.6]; });
    l.paint("plain", BLUE).bar(line, 0.3, t => 0.42 * (1 - 0.45 * t)); l.paint("plain", "#7d6a50").bar(line.map(q => [q[0], 0, q[2] + 0.1]), 0.36, 0.16); l.paint("plain", "#58757f").bar(line.map((q, i) => [q[0], 0, q[2] + 0.42 * (1 - 0.45 * i / 8)]), 0.4, 0.07);
    figures(l, s * from, s * (c - 0.2), t => eaves + 0.98 + 0.7 * t ** 2.6, 14);
    // --- the side bays: a lower roof, and on it a box with a roof of its own
    const w = p.turned(0, s * (c + e) / 2 + s * 0.45, -0.95), half = (e - c) / 2 + 0.75;
    w.paint("plain", PALE, 0.15).block(-half + 0.35, half - 0.35, 0.35, 0.65, side - 0.5, side - 0.08, { caps: [true, true] });
    small(w, half, 1.25, side, 0.55, 0.1);
    w.paint("plain", RED, 0.12).block(-0.62, 0.62, -0.75, 0.35, side + 0.3, d.side_upper_eaves_height); w.paint("plain", PALE, 0.15).block(-0.3, 0.3, 0.35, 0.4, side + 0.6, d.side_upper_eaves_height - 0.2);
    small(w.turned(0, 0, -0.2), 1.05, 0.95, d.side_upper_eaves_height, 0.42, 0.14);
    const v = w.turned(0, 0, -0.2), up = d.side_upper_eaves_height + 0.36;
    swallowRidge(v, { half: 0.72, z: up, sag: 0.25, tall: 0.32, wide: 0.26, horn: 0.7, ...ridge });
    figures(v, -0.6, 0.6, t => up + 0.3 + 0.25 * (2 * t - 1) ** 2, 9);
  }
  // --- under the porch: its ceiling, lanterns, a censer, and the hall's doorways, lit by night
  m.paint("concrete", "#6d6961").block(-long + 0.3, long - 0.3, back, front - 1.9, side - 0.05, side + 0.12, { caps: [false, true] });
  m.paint("plain", "#5c2a20", 0.35).plate([[-long + 0.3, back, side - 0.06], [long - 0.3, back, side - 0.06], [long - 0.3, front - 0.6, side - 0.06], [-long + 0.3, front - 0.6, side - 0.06]], { out: [0, 0, -1] });
  for (const s of [-1, 1]) p.paint("plain", "#b0732a", 0.9).turn([s * 2.35, -0.9], [[0.1, eaves - 1.95], [0.3, eaves - 1.8], [0.34, eaves - 1.5], [0.3, eaves - 1.2], [0.1, eaves - 1.05]], 10);
  p.paint("plain", "#7d6738").turn([0, -1.6], [[0.22, 0.12], [0.18, 0.5], [0.42, 0.72], [0.5, 1], [0.44, 1.15], [0.5, 1.22]], 14);
  const hall = m.turned(0, 0, back), doors = [-4.4, 0, 4.4].map(s => ({ s, w: s ? 1.9 : 3, z0: 0.12, z1: 3.1 }));
  hall.paint("plain", "#5a2a22", 0.3).wall(-long + 0.4, long - 0.4, 0.12, side + 0.1, doors, { depth: 0.5, reveal: RED, fill: (q, hole, head, o) => q.paint("plain", "#5b2c17", 0.95).plate([[hole.s - hole.w / 2, o, hole.z0], [hole.s + hole.w / 2, o, hole.z0], [hole.s + hole.w / 2, o, hole.z1], [hole.s - hole.w / 2, o, hole.z1]], { out: [0, 1, 0] }) });
  for (const s of [-2.35, 2.35]) hall.paint("plain", STONE, 0.15).block(s - 0.35, s + 0.35, 0, 0.12, 0.12, 3.2).paint("plain", GOLD, 0.25).block(s - 0.16, s + 0.16, 0.12, 0.15, 0.8, 3);
  // --- the halls behind, their height and depth assumed
  const room = back + deep, near = m.turned(0, 0, back - room * 0.26 - 0.1), far = m.turned(0, 0, -deep + room * 0.21);
  box(near, long - 0.5, room * 0.24, side + 0.5); roofed(near, { half: long - 0.55, depth: room * 0.25, eaves: side + 0.4, rise: d.hall_ridge_height - side - 0.4 });
  box(far, long - 0.5, room * 0.19, side + 0.2); roofed(far, { half: long - 0.55, depth: room * 0.2, eaves: side + 0.1, rise: d.hall_ridge_height - side - 0.4 });
  m.paint("brick", BRICK).block(-long + 0.5, long - 0.5, -deep + room * 0.38, back - room * 0.5, 0, 3); 
}

// A small tiled roof, its gables open to the sides, with ridges down its edges.
function small(m, half, depth, at, rise, lift) {
  const roof = sweptRoof({ long: half, deep: depth, gable: 0, rise, sag: 0.35, lift, reach: 1.4, at });
  drawRoof(m, roof, tiles);
  slopeRidges(m, roof, { colour: BLUE, cap: "#6b4a34", wide: 0.18, tall: 0.16, verge: -0.02 });
}

// The small coloured figures and flowers a ridge is crowded with, as they show from the street: a close, uneven frieze of broken tiles.
function figures(m, s0, s1, height, count) {
  const colours = ["#4f6a5a", "#7a6c4c", "#6b463c", "#4c6370", "#8b846e", "#5d5058", "#6f7a5c"], n = Math.round(count * 1.6), w = Math.abs(s1 - s0) / n;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n, s = s0 + (s1 - s0) * t, z = height(t) - 0.03, k = (i * 7 + i * i * 3) % 11, tall = 0.1 + 0.022 * k;
    m.paint("plain", colours[(i * 5 + k) % 7]).block(s - w * 0.62, s + w * 0.62, -0.13 + 0.006 * k, 0.09 + 0.006 * k, z, z + tall, { taper: w * (0.2 + 0.035 * k) });
  }
}
