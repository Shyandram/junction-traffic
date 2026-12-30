// 旗山武德殿 (1934): a Japanese hall for martial arts. White panels in a stone-coloured frame on a high foot, latticed windows, a grey tiled
// hip-and-gable roof with wide eaves, and a porch with a gable of its own. The mapped outline is taken to be the roofs'.
import { drawRoof, sweptRoof } from "./shape.js";
import { gableWalls, slopeRidges } from "./swept.js";

const PANEL = "#d9d6cc", FRAME = "#a89c84", TILE = "#5c5e5f", RIB = "#525455", WOOD = "#7e4a30", DARK = "#2c241f", RIDGE = "#d4d4cf";

export function martialHall(m, d, { long, deep }) {
  const over = d.eaves_overhang, front = deep - d.porch_projection, mid = (front - deep) / 2, D = (front + deep) / 2; // the main roof, without the porch
  const hall = m.turned(0, 0, mid), w = long - over, q = D - over, foot = d.foot_height, eaves = d.eaves_height, wall = eaves + 0.35;
  const lattice = (shape, hole, head, at) => shape.glazing(hole, head, at, { frame: DARK, bars: hole.z1 - hole.z0 > 1 ? [6, 8] : [9, 0], wide: 0.05, night: 0.35, border: 0.09 });
  const door = (shape, hole, head, at) => { shape.paint("plain", "#3a2a22").plate([[hole.s - hole.w / 2, at, hole.z0], [hole.s + hole.w / 2, at, hole.z0], [hole.s + hole.w / 2, at, hole.z1], [hole.s - hole.w / 2, at, hole.z1]], { out: [0, 1, 0] });
    shape.paint("plain", "#241a15"); for (let k = 1; k < 4; k++) { const s = hole.s - hole.w / 2 + hole.w * k / 4; shape.block(s - 0.025, s + 0.025, at, at + 0.04, hole.z0, hole.z1); } };

  // --- the walls: one side at a time, as the bays of the frame
  const side = (shape, l, o, windows, entrance, posts) => {
    shape.paint("bare_concrete", FRAME).block(-l - 0.25, l + 0.25, o - 0.3, o + 0.25, 0, 0.42);
    shape.block(-l - 0.1, l + 0.1, o - 0.3, o + 0.1, 0.42, foot);
    const low = windows.map(([s, width]) => ({ s, w: width, z0: foot + 0.12, z1: foot + 0.68 })), high = windows.map(([s, width]) => ({ s, w: width, z0: foot + 1.12, z1: d.window_head_height }));
    const gate = entrance ? [{ s: 0, w: entrance, z0: foot, z1: d.window_head_height - 0.35 }] : [];
    const fill = (a, hole, head, at) => (hole.s === 0 && entrance ? door : lattice)(a, hole, head, at);
    shape.paint("plaster", PANEL, 0.03).wall(-l, l, foot, foot + 0.95, [...low, ...gate.map(g => ({ ...g, z1: foot + 0.95 }))], { o, depth: 0.22, reveal: FRAME, fill });
    shape.paint("plaster", PANEL, 0.03).wall(-l, l, foot + 0.95, wall, [...high, ...gate.map(g => ({ ...g, z0: foot + 0.95 }))], { o, depth: 0.22, reveal: FRAME, fill });
    shape.paint("bare_concrete", FRAME);
    const beam = (z0, z1, out) => { for (const [a, b] of entrance && z0 < d.window_head_height - 0.4 ? [[-l, -entrance / 2], [entrance / 2, l]] : [[-l, l]]) shape.block(a, b, o, o + out, z0, z1, { caps: [true, true] }); };
    beam(foot + 0.72, foot + 1.02, 0.1); beam(d.window_head_height + 0.05, d.window_head_height + 0.38, 0.1); beam(wall - 0.55, wall - 0.12, 0.13);
    for (const s of posts) shape.block(s - 0.17, s + 0.17, o, o + 0.12, foot, wall - 0.1);
    for (const s of [-l, l]) shape.block(s - 0.24, s + 0.24, o - 0.1, o + 0.16, foot, wall - 0.05);
    for (const s of posts) shape.block(s - 0.27, s + 0.27, o, o + 0.18, wall - 0.75, wall - 0.55, { caps: [true, true] });
  };
  const bays = [[-7.4, 1.75], [-5.2, 1.75], [5.2, 1.75], [7.4, 1.75]], posts = [8.55, 6.3, 4.1, 2.35].flatMap(s => [s, -s]);
  side(hall, w, q, bays, 3.3, posts);
  side(hall.turned(180), w, q, [...bays, [-2.6, 1.75], [2.6, 1.75], [0, 1.75]], 0, [8.55, 6.3, 4, 1.4].flatMap(s => [s, -s]));
  for (const turn of [90, -90]) {
    const end = hall.turned(turn);
    side(end, q, w, [[-3.7, 2], [3.7, 2]], 2.2, [5.1, 2.35, 1.3].flatMap(s => [s, -s]));
    end.paint("roof", TILE).skin([[-1.9, w, 4.35], [1.9, w, 4.35], [1.9, w + 1.1, 4.0], [-1.9, w + 1.1, 4.0]], [[-1.9, w, 4.45], [1.9, w, 4.45], [1.9, w + 1.1, 4.1], [-1.9, w + 1.1, 4.1]], { caps: [true, true] });
    for (let k = 0; k < 5; k++) end.paint("bare_concrete", FRAME).block(-1.4, 1.4, w, w + 0.4 + 0.3 * k, 0, foot - foot * k / 5);
  }

  // --- the main roof
  const roof = sweptRoof({ long, deep: D, gable: d.gable_inset, rise: d.ridge_height - eaves, sag: 0.3, lift: 0.4, reach: 6, at: eaves });
  const tiles = { tile: TILE, ribTile: RIB, material: "roof", rib: 0.36, ribR: 0.06, under: WOOD, edge: "#4a4b4c", thick: 0.2 };
  drawRoof(hall, roof, { ...tiles, across: 10, down: 6, verge: 0.55 });
  gables(hall, roof, 0.55);
  slopeRidges(hall, roof, { material: "roof", colour: RIB, wide: 0.3, tall: 0.26, verge: 0.4, flick: 0.12 });
  ridge(hall, roof.end + 0.5, d.ridge_height);
  rafters(hall, roof, w, q);

  // --- the porch: the same roof turned, its gable to the front, running back into the main one
  const reach = deep - mid, back = 1.2, half = d.porch_roof_width / 2, porch = hall.turned(90, 0, 0);
  const pl = (reach - back) / 2, place = porch.turned(0, -(back + pl), 0); // s of this frame runs from the front (negative) back into the hall
  const small = sweptRoof({ long: pl, deep: half, gable: 1.35, rise: d.porch_rise, sag: 0.32, lift: 0.4, reach: 3.5, at: eaves - 0.15 });
  drawRoof(place, small, { ...tiles, across: 8, down: 5, verge: 0.45 });
  gables(place, small, 0.45);
  slopeRidges(place, small, { material: "roof", colour: RIB, wide: 0.28, tall: 0.24, verge: 0.3, flick: 0.12 });
  ridge(place, small.end + 0.4, eaves - 0.15 + d.porch_rise);
  rafters(place, small, pl - 1.3, half - 1.3);

  // --- under it: a raised floor with steps, paired posts on plinths, beams
  const p = hall.turned(0), out = reach - 1.35, pw = d.porch_posts_width / 2, floor = d.porch_floor_height;
  p.paint("bare_concrete", FRAME).block(-pw - 0.3, pw + 0.3, q, out + 0.35, 0, floor);
  for (let k = 0; k < 3; k++) p.block(-pw + 0.4 - 0.35 * k, pw - 0.4 + 0.35 * k, out + 0.3, out + 0.75 + 0.42 * k, 0, floor - floor * (k + 1) / 4);
  for (let k = 0; k < 2; k++) p.block(-1.9, 1.9, q, q + 0.75 - 0.35 * k, floor, floor + (foot - floor) * (k + 1) / 2);
  for (const s of [-1, 1]) {
    for (const [ds, o] of [[0, out], [1.05, out], [0, out - 1.05], [0, q + 0.5]]) {
      const x = s * (pw - 0.3 - ds);
      p.paint("bare_concrete", FRAME).block(x - 0.19, x + 0.19, o - 0.19, o + 0.19, floor + 0.22, eaves - 0.35);
      p.block(x - 0.32, x + 0.32, o - 0.32, o + 0.32, eaves - 0.75, eaves - 0.55, { caps: [true, true] });
    }
    p.block(s * (pw - 0.85) - 0.95, s * (pw - 0.85) + 0.95, out - 0.4, out + 0.4, floor, floor + 0.22);
    p.block(s * (pw - 0.3) - 0.14, s * (pw - 0.3) + 0.14, q, out, eaves - 0.55, eaves - 0.15, { caps: [true, true] });
    p.block(s * (pw - 0.3) - 0.13, s * (pw - 0.3) + 0.13, q, out, eaves - 1.45, eaves - 1.2, { caps: [true, true] });
  }
  p.block(-pw, pw, out - 0.16, out + 0.16, eaves - 0.55, eaves - 0.15, { caps: [true, true] });
  p.block(-pw + 0.1, pw - 0.1, out - 0.14, out + 0.14, eaves - 1.45, eaves - 1.2, { caps: [true, true] });
  p.paint("plain", WOOD, 0.12).plate([[-pw, q, eaves - 0.1], [pw, q, eaves - 0.1], [pw, out, eaves - 0.1], [-pw, out, eaves - 0.1]], { out: [0, 0, -1] });
}

// White in the gable, behind reddish boards that follow the tiles.
function gables(shape, roof, verge) {
  gableWalls(shape, roof, { colour: PANEL });
  for (const s of [-1, 1]) {
    for (const o of [-1, 1]) shape.paint("plain", WOOD).bar(Array.from({ length: 7 }, (_, i) => { const x = roof.gable + (roof.deep - roof.gable) * i / 6; return [s * (roof.end + verge - 0.12), o * (roof.deep - x), roof.at + roof.up(x) - 0.5]; }), 0.1, 0.42);
    const base = roof.at + roof.up(roof.gable), w = (roof.deep - roof.gable) * 0.55;
    shape.block(s * roof.end - 0.06, s * roof.end + 0.06, -w, w, base + 0.35, base + 0.55, { caps: [true, true] });
    shape.paint("plain", DARK).block(s * roof.end - 0.03, s * roof.end + 0.03, -w * 0.6, w * 0.6, base + 0.05, base + 0.35);
  }
}

// A straight ridge with a pale band and an ornament at each end.
function ridge(shape, half, z) {
  shape.paint("plain", RIDGE).block(-half, half, -0.17, 0.17, z - 0.12, z + 0.3);
  shape.paint("roof", RIB).block(-half - 0.05, half + 0.05, -0.24, 0.24, z + 0.3, z + 0.42, { caps: [true, true] });
  for (const s of [-1, 1]) shape.block(s * half - 0.16, s * half + 0.16, -0.34, 0.34, z - 0.25, z + 0.55, { taper: 0.05 }).block(s * half - 0.1, s * half + 0.1, -0.12, 0.12, z + 0.55, z + 0.9, { taper: 0.05 });
}

// The rafters under the eaves, their ends painted white.
function rafters(shape, roof, w, q) {
  for (const turn of [0, 90, 180, -90]) {
    const f = shape.turned(turn), [l, o, inner] = turn % 180 ? [roof.deep, roof.long, w] : [roof.long, roof.deep, q], n = Math.round(2 * l / 0.62);
    for (let k = 1; k < n; k++) {
      const s = -l + 2 * l * k / n, z = roof.at + roof.corner(...(turn % 180 ? [o, s] : [s, o])) - 0.3, from = Math.max(inner, o - (l - Math.abs(s)));
      if (o - 0.15 - from < 0.3) continue;
      f.paint("plain", WOOD).bar([[s, from, z + roof.up(o - from) - 0.04], [s, o - 0.15, z + roof.up(0.15) - 0.02]], 0.09, 0.11);
      f.paint("plain", "#dddcd4").plate([[s - 0.055, o - 0.14, z - 0.05], [s + 0.055, o - 0.14, z - 0.05], [s + 0.055, o - 0.14, z + 0.13], [s - 0.055, o - 0.14, z + 0.13]], { out: [0, 1, 0] });
    }
  }
}
