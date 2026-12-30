// The walls of buildings in the middle of a large Japanese city (country files: wallRegion 4). Outline, height, storeys and use are
// measured where the place has a city model; the wall itself is not: which kind of front, its material, colours, windows and shops
// are ASSUMED, drawn by lot from the building's use and size, typical and NOT the real building. The forms are those of ordinary
// Ginza streets in photographs on Wikimedia Commons (looked at only): "Chuo-dori Ginza.jpg" (Gary, CC BY-SA 2.0), "Ginza street
// (3209082787).jpg" (Yoshikazu TAKADA, CC BY 2.0), "Yurakucho - Yurakucho11067.jpg" (lumoplank, CC0), "Ginza Wako 20241021.jpg"
// (Supanut Arun, CC BY 4.0). Drawn by the wall shader (city-fronts-glsl.js).
import { footprintIndex, streetFinder } from "../scenery/building-front.js";
import { TINY_M2 } from "../scenery/sign-columns.js";
import { GROUND, WALL_MATERIALS, hex, random } from "./wall-looks.js";

export const CITY_REGION = 4, CITY_BASE = 32, MATERIAL_STEP = 2048; // vLook: layer 32 + kind; facts: storeys + 1024 + 2048 * material
// curtain: glass between slim bars; ribbon: a band of windows to a storey; bays: one wide window between piers; fins: upright blades
// over glass; solid: panels with a few slits; side: the plain wall beside a neighbour; punched: small windows two to a bay.
export const CITY = { curtain: 0, ribbon: 1, bays: 2, fins: 3, solid: 4, side: 5, punched: 6 };
const SMOOTH = "plaster"; // drawn as panels with joints, not as render
const MODULE = { curtain: [1.2, 1.8], ribbon: [1.5, 2], bays: [3, 4.6], fins: [2.8, 3.6], solid: [3.2, 4], side: [3, 3], punched: [2.8, 3.4] };

// Which kind of front a use gets, by weight; low: up to 5 storeys.
const KINDS = {
  office: [["ribbon", 0.24], ["bays", 0.36], ["curtain", 0.2], ["punched", 0.12], ["fins", 0.08]],
  commercial: [["bays", 0.36], ["curtain", 0.24], ["solid", 0.14], ["fins", 0.12], ["ribbon", 0.14]],
  hotel: [["punched", 0.5], ["bays", 0.3], ["fins", 0.2]],
  homes: [["bays", 0.5], ["punched", 0.5]],
  low: [["bays", 0.6], ["punched", 0.25], ["solid", 0.15]],
};
const TILE = ["#8d7566", "#a08876", "#bfae97", "#d6cfc1", "#75685e", "#dcd8ce", "#b3a58f", "#6f5348", "#9c9890", "#c9c2b4"], STONE = ["#b9b1a2", "#d2c9b8", "#8e8a84", "#c4b8a4", "#5a5855"];
const PANEL = ["#e4e3de", "#d8d6cf", "#a9abab", "#7f8385", "#3b3e41", "#2c2d30", "#cdbfa6", "#eceae4", "#6f6152"];
const METAL = ["#c4c8c9", "#e2e3e1", "#8f9496", "#4a4d50", "#6f6152", "#b8a98f"];
const SKINS = { // [material, its paints] by kind, by weight
  curtain: [[SMOOTH, METAL, 1]], fins: [[SMOOTH, METAL, 1]], solid: [["stone", STONE, 0.4], [SMOOTH, PANEL, 0.6]],
  ribbon: [["tile", TILE, 0.45], [SMOOTH, PANEL, 0.4], ["stone", STONE, 0.15]], bays: [["tile", TILE, 0.45], [SMOOTH, PANEL, 0.4], ["stone", STONE, 0.15]],
  punched: [["tile", TILE, 0.7], [SMOOTH, PANEL, 0.3]],
};
const weighted = (list, value) => { let sum = 0; for (const row of list) if (value < (sum += row.at(-1))) return row; return list.at(-1); };
const pick = (list, value) => list[Math.min(list.length - 1, Math.floor(value * list.length))];
const SHEDS = new Set(["garage", "garages", "shed", "roof", "carport", "hut", "service", "construction", "industrial", "warehouse", "temple", "church", "station_entrance"]);
const HOMES = new Set(["apartments", "residential", "house", "dormitory"]);

const area = ring => Math.abs(ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);

/** What a building's walls are, or null where it is no city building (a shed, a site). mapped: the map's colour [r, g, b].
 *  rest: what is left of a building whose front is a landmark's model: walls of this { front, colour }. */
export function cityLook(building, storeys, mapped = null, rest = null) {
  if (SHEDS.has(building.kind)) return null;
  const r = k => random(building.variation ?? 0.5, 40 + k), kind = building.kind ?? "yes";
  // Too small to be a house, or a hut of one storey [assumed]: bare walls.
  if (area(building.footprint) < (storeys < 2 ? HUT_M2 : TINY_M2)) return { front: "side", material: SMOOTH, colour: hex("#b5b4ae"), side: hex("#b5b4ae"), module: 3, seed: r(4), round: false, shops: false, tall: false, bare: true };
  if (storeys < 2) return null;
  if (rest) return { front: rest.front, material: SMOOTH, colour: hex(rest.colour), side: hex(rest.colour), module: MODULE[rest.front][0], seed: r(4), round: rest.front !== "side", shops: false, tall: false };
  const uses = kind === "hotel" ? KINDS.hotel : HOMES.has(kind) ? KINDS.homes : storeys <= 5 ? KINDS.low : kind === "commercial" || kind === "retail" ? KINDS.commercial : KINDS.office;
  const [front] = weighted(uses, r(0)), [material, paints] = weighted(SKINS[front], r(1)), [least, most] = MODULE[front];
  const colour = mapped ?? hex(pick(paints, r(2)));
  return {
    front, material, colour, module: least + (most - least) * r(3), seed: r(4),
    side: mapped ?? hex(pick(["#d9d6cd", "#c9c6bd", "#b5b4ae", "#dedbd2", "#a5a39d"], r(5))), // the plain walls, painted
    // A house among houses shows plain sides; a large one stands free and is the same all round.
    round: area(building.footprint) > 900, shops: !HOMES.has(kind) || storeys >= 4,
    tall: storeys >= 6 && (kind === "commercial" || kind === "retail") && r(6) < 0.4, // a shop front two storeys high
  };
}

const HUT_M2 = 40;
const RETURN_M = 3; // [assumed] a wall this short beside a street front belongs to it: its material, and no windows
/** The wall data of one stretch of wall (scenery.js Writer.face). street: "front" where it looks on a street, "return" for a short piece beside such a wall. */
export function cityFace(look, { a, t, from, total, base, storeys, floorH, street }) {
  const turned = street === "return";
  const front = street === "front" || look.round && !turned ? look.front : "side", wide = front === "bays" && total < 11 ? total / Math.max(1, Math.round(total / 6)) : look.module;
  // Shop fronts are whole modules: about 4.4 m each.
  const each = Math.max(1, Math.round(4.4 / wide)), shops = Math.max(1, Math.round(total / (each * wide)));
  const bays = total < each * wide * 0.75 ? Math.max(1, Math.round(total / wide)) : shops * each;
  const ground = street === "front" && look.shops && total > 1.2 ? GROUND.lobby : GROUND.blank;
  return { o: [a[0] - t[0] * from, a[1] - t[1] * from, base], t, b: [0, 0, 1], bayW: total / bays, floorH,
    look: [CITY_BASE + CITY[front], (turned || look.bare || look.tall && storeys > 2 && front !== "side" ? 1 : 0) + 8 * ground, look.seed, storeys + 1024 + MATERIAL_STEP * WALL_MATERIALS.indexOf(front === "side" && !turned ? SMOOTH : look.material)] };
}
export const cityPaint = (look, face) => face.look[0] === CITY_BASE + CITY.side && face.look[1] % 8 === 0 ? look.side : look.colour;

/** Which walls look on a street, asked by the walls of a whole place. */
export function cityStreets(scenery) {
  const rings = (scenery.buildings ?? []).filter(b => !(b.min_height >= 2)).map(b => b.footprint);
  const street = streetFinder(scenery.road_data?.streets ?? [], rings), built = footprintIndex(rings), known = new WeakMap();
  const touch = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.4;
  // (a, b): a wall counter-clockwise round `ring` -> "front", "return" (the short end of one) or null.
  return (a, b, ring) => {
    if (street(a, b, ring)) return "front";
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < 0.05 || l > 7) return null;
    if (!known.has(ring)) known.set(ring, ring.map((p, i) => [p, ring[(i + 1) % ring.length]]).filter(([p, q]) => street(p, q, ring)).flat());
    const out = [(b[1] - a[1]) / l, (a[0] - b[0]) / l], mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (!known.get(ring).some(p => touch(p, a) || touch(p, b))) return null;
    // Nothing before it, and turned to the street too: a chamfered corner. Else the end of the front.
    const open = ![1, 2.5, 4].some(d => built(mid[0] + out[0] * d, mid[1] + out[1] * d)), bend = known.get(ring).some((p, i, list) => i % 2 === 0 && (() => {
      const q = list[i + 1], k = Math.hypot(q[0] - p[0], q[1] - p[1]);
      return (touch(p, b) || touch(q, a)) && ((q[0] - p[0]) * (b[0] - a[0]) + (q[1] - p[1]) * (b[1] - a[1])) / (k * l) > 0.35;
    })());
    return open && bend ? "front" : l < RETURN_M ? "return" : null;
  };
}
