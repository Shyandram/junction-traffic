// 竹塹城迎曦門, the east gate of Hsinchu's walls: a stone base with a vaulted way through it, an open pavilion on top under a skirt
// roof, a small white storey and a hip-and-gable roof. d: the numbers of landmarks.json.
import { drawRoof, sweptRoof } from "./shape.js";
import { gableWalls, slopeRidges, swallowRidge } from "./swept.js";

const STONE = "#a5937a", CORNICE = "#cfc8b8", BRICK = "#8f5040", TILE = "#85503d", RIB = "#744131", RED = "#5c251f", WHITE = "#cdc7b9", BLUE = "#33416e", BAND = "#a9bcb6", POST = "#a08f76";

export function gate(m, d, { long, deep }) {
  const top = d.base_height, floor = top - 0.1, way = { s: 0, w: d.arch_width, z0: 0, z1: d.arch_height, rise: d.arch_width / 2 };
  // --- the base, its vault, the moulded cornice, and a low brick parapet with gaps
  for (const turn of [0, 180]) {
    const face = m.turned(turn);
    face.paint("stone", STONE, 0.1).wall(-long, long, 0, top - 0.5, [way], { o: deep, depth: turn ? 0 : 2 * deep, reveal: "#85765f" });
    face.paint("stone", "#96846b", 0.1).moulding(way, deep, { wide: 0.38, out: 0.04 });
    face.paint("stone", "#b3a489", 0.1).block(-0.85, 0.85, deep, deep + 0.05, d.arch_height + 0.5, d.arch_height + 1.05);
  }
  for (const turn of [90, -90]) m.turned(turn).paint("stone", STONE, 0.1).wall(-deep, deep, 0, top - 0.5, [], { o: long });
  m.paint("plaster", CORNICE, 0.12);
  m.block(-long - 0.06, long + 0.06, -deep - 0.06, deep + 0.06, top - 0.5, top - 0.3, { caps: [true, true] });
  m.block(-long - 0.16, long + 0.16, -deep - 0.16, deep + 0.16, top - 0.3, top, { caps: [true, true] });
  for (const [turn, l, o] of [[0, long, deep], [180, long, deep], [90, deep, long], [-90, deep, long]]) {
    const side = m.turned(turn), count = Math.round(2 * l / 2.9), step = 2 * l / count;
    side.paint("brick", BRICK, 0.1);
    for (let k = 0; k < count; k++) side.block(-l + step * k + (k ? 0.22 : 0), -l + step * (k + 1) - (k < count - 1 ? 0.22 : 0), o - 0.42, o - 0.04, top, top + 0.58);
  }
  // --- the pavilion: stone posts round the edge, red ones and beams round the middle, open between
  const eaves = d.lower_eaves_height, out = d.lower_overhang, L = long + out, D = deep + out, coreL = d.upper_length / 2, coreD = d.upper_depth / 2;
  const posts = [[-1, -1], [-0.45, -1], [0.45, -1], [1, -1], [-1, -0.36], [1, -0.36], [-1, 0.36], [1, 0.36], [-1, 1], [-0.45, 1], [0.45, 1], [1, 1]];
  for (const [a, b] of posts) {
    const s = a * (long - 0.75), o = b * (deep - 0.75);
    m.paint("concrete", POST, 0.2).turn([s, o], [[0.23, floor], [0.23, eaves + 0.5]], 8);
    m.paint("plain", RED, 0.2).bar([[s, o, eaves - 0.15], [s * (1 - 1.6 / long), o * (1 - 1.6 / deep), eaves - 0.15]], 0.16, 0.3);
    // the carved, hanging posts under the eaves
    const p = [a * (long + 0.35), b * (deep + 0.35)];
    m.paint("plain", "#8f9c98", 0.2).turn(p, [[0.03, eaves - 0.78], [0.14, eaves - 0.66], [0.15, eaves - 0.4], [0.1, eaves - 0.3]], 8);
    m.paint("plain", RED, 0.2).turn(p, [[0.1, eaves - 0.3], [0.1, eaves + 0.05]], 8);
  }
  m.paint("plain", RED, 0.2);
  for (const o of [-1, 1]) m.block(-long + 0.6, long - 0.6, o * (deep - 0.75) - 0.12, o * (deep - 0.75) + 0.12, eaves - 0.12, eaves + 0.35, { caps: [true, true] });
  for (const s of [-1, 1]) m.block(s * (long - 0.75) - 0.12, s * (long - 0.75) + 0.12, -deep + 0.6, deep - 0.6, eaves - 0.12, eaves + 0.35, { caps: [true, true] });
  for (const s of [-1, -0.38, 0.38, 1]) for (const o of [-1, 1]) m.turn([s * coreL, o * coreD], [[0.17, floor], [0.17, eaves + 1]], 8);
  for (const s of [-1, 1]) m.paint("plaster", WHITE, 0.2).block(s * coreL - 0.12, s * coreL + 0.12, -coreD, -coreD * 0.4, floor, eaves + 0.6).block(s * coreL - 0.12, s * coreL + 0.12, coreD * 0.4, coreD, floor, eaves + 0.6);
  m.paint("plain", "#5a2019", 0.35).plate([[-long + 1, -deep + 1, eaves + 0.42], [long - 1, -deep + 1, eaves + 0.42], [long - 1, deep - 1, eaves + 0.42], [-long + 1, deep - 1, eaves + 0.42]], { out: [0, 0, -1] });

  // --- the skirt roof, up to the upper storey, with its band of ridge
  const lower = sweptRoof({ long: L, deep: D, gable: D, rise: d.lower_rise * D / (D - coreD), sag: 0.28, lift: 0.55, reach: 3.2, at: eaves }), inner = D - coreD;
  const tiles = { tile: TILE, ribTile: RIB, material: "roof", rib: 0.34, ribR: 0.085, under: RED, edge: RED, thick: 0.24, lit: 0.05 };
  drawRoof(m, lower, { ...tiles, inner, across: 9, down: 3 });
  slopeRidges(m, lower, { colour: RED, cap: BLUE, inner, flick: 0.5, wide: 0.22, tall: 0.26 });
  const sill = eaves + lower.up(inner);
  const upperL = L - inner;
  m.paint("plain", BAND, 0.2).block(-upperL - 0.12, upperL + 0.12, -coreD - 0.12, coreD + 0.12, sill - 0.12, sill + 0.3);
  m.paint("plain", BLUE, 0.15).block(-upperL - 0.2, upperL + 0.2, -coreD - 0.2, coreD + 0.2, sill + 0.3, sill + 0.37, { caps: [true, true] });

  // --- the upper storey: white between red posts, a dark opening in each face
  const high = d.upper_eaves_height;
  for (const [turn, l, o] of [[0, upperL, coreD], [180, upperL, coreD], [90, coreD, upperL], [-90, coreD, upperL]]) {
    const side = m.turned(turn);
    side.paint("plaster", WHITE, 0.14).wall(-l, l, sill, high + 0.5, [{ s: 0, w: 0.95, z0: sill + 0.45, z1: high - 0.02 }], { o, depth: 0.3, reveal: RED, fill: (q, hole, head, at) => q.paint("plain", "#2a1a16", 0.3).plate([[-0.5, at, hole.z0], [0.5, at, hole.z0], [0.5, at, hole.z1], [-0.5, at, hole.z1]], { out: [0, 1, 0] }) });
    side.paint("plain", RED, 0.15);
    for (const s of l > 3 ? [-1, -0.36, 0.36, 1] : [-1, 1]) side.block(s * l - 0.13, s * l + 0.13, o - 0.1, o + 0.09, sill, high + 0.4);
    side.block(-l, l, o, o + 0.1, high - 0.02, high + 0.4, { caps: [true, true] });
  }
  const over = d.upper_overhang, upper = sweptRoof({ long: upperL + over, deep: coreD + over, gable: d.gable_inset, rise: d.upper_rise, sag: 0.42, lift: 0.5, reach: 2.6, at: high });
  drawRoof(m, upper, { ...tiles, across: 9, down: 5, verge: 0.3 });
  gableWalls(m, upper, { colour: "#e2ded2", lit: 0.12 });
  slopeRidges(m, upper, { colour: RED, cap: BLUE, flick: 0.45, verge: 0.3, wide: 0.24, tall: 0.26 });
  swallowRidge(m, { half: upper.end + 0.3, z: high + d.upper_rise - 0.1, sag: 0.4, tall: 0.5, horn: 0.75, body: RED, band: BAND, cap: BLUE });
}
