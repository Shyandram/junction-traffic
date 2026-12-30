// How a type of house (scenery/house-types.js) is drawn: its wall and windows, which walls carry them, and how its roof
// slopes. What the map says of a building's material, colour or roof wins. INFERRED, not the real building.
import { countryData } from "../countries/index.js";
import { TYPES, choose } from "../scenery/house-types.js";
import { BAY, DRESS, OPENING, WALL_MATERIALS, hex, random } from "./wall-looks.js";

export const houseOf = building => TYPES[building.house] ?? null;
const own = building => building.variation ?? 0.5, row = building => building.row ?? own(building);
const dir = (ring, i) => { const a = ring[i], b = ring[(i + 1) % ring.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return { l, t: [(b[0] - a[0]) / l, (b[1] - a[1]) / l] }; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];

// look: wallLook's for the kind; mapped: the map's colour or null.
export function houseLook(type, building, look, mapped) {
  if (!type?.walls) return look;
  const said = building.material ? WALL_MATERIALS[look.plain] : null;
  const walls = said ? type.walls.filter(([material]) => material === said) : type.walls;
  const out = { ...look, opening: OPENING[type.opening], bay: BAY[type.opening], dress: DRESS[type.dress] ?? 0 };
  if (mapped || !walls.length) { // the wall is the map's; boards and timber go with a wall of their own
    if (["laps", "timber"].includes(type.dress)) out.dress = 0;
    return look.layer < WALL_MATERIALS.length ? out : look;
  }
  const [material, paint] = choose(walls, random(row(building), 14)), layer = WALL_MATERIALS.indexOf(material);
  const colour = hex(paint).map(v => v * (0.94 + 0.12 * random(own(building), 15)));
  if (type.dress === "laps" && material !== "plaster") out.dress = DRESS.lintels;
  return { ...out, layer, plain: layer, colour, plainColour: colour, tint: true };
}

// Which edge is the front: of those on a street, the one the house is shallowest behind in America (its narrow end), the
// longest elsewhere; without a street the longest wall that is not against a neighbour. fronts, party: per edge.
export function mainFront(type, ring, fronts, party = []) {
  const edges = ring.map((_, i) => ({ i, ...dir(ring, i) }));
  const width = ({ t }) => { const s = ring.map(p => dot(p, t)); return Math.max(...s) - Math.min(...s); };
  const street = edges.filter(({ i, l }) => fronts[i] && l >= 2.6);
  if (!street.length) return (edges.some(e => !party[e.i]) ? edges.filter(e => !party[e.i]) : edges).reduce((a, b) => b.l > a.l ? b : a).i;
  if (!countryData(type?.country).abroad?.porchFront) return street.reduce((a, b) => b.l > a.l ? b : a).i;
  const least = Math.min(...street.map(width));
  return street.filter(e => width(e) < least + 0.5).reduce((a, b) => b.l > a.l ? b : a).i;
}

// -> { slopes, pitch, most, colours } for roofOver (roof-shape.js), or null for a flat roof.
export function houseRoof(type, building, ring, front) {
  if (!type?.roof) return null;
  let plan = Array.isArray(type.roof.plan) ? type.roof.plan[Math.floor(random(own(building), 16) * type.roof.plan.length)] : type.roof.plan;
  if (building.roof_mapped) plan = { gabled: plan === "gable" ? "gable" : "along", hipped: "hip", "half-hipped": "hip", pyramidal: "hip", mansard: "hip" }[building.roof] ?? "flat";
  return plan === "flat" ? null : { slopes: slopesFor(plan, ring, front), pitch: 0.8, ...type.roof };
}
export function slopesFor(plan, ring, front) {
  const { t } = dir(ring, front), out = [t[1], -t[0]], n = ring.length;
  if (plan === "hip") return ring.map(() => true);
  if (plan === "gable") return ring.map((_, i) => Math.abs(dot(dir(ring, i).t, t)) < 0.7); // walls along the street and behind stay upright
  // Eaves to the street: upright are the walls that leave the front range at its two ends; a wing behind has its own slopes.
  const face = Math.max(...ring.map(p => dot(p, out)));
  const near = i => dot(ring[i], out) > face - 2.5;
  return ring.map((_, i) => { const e = dir(ring, i); return !(Math.abs(dot(e.t, t)) < 0.5 && e.l > 2.5 && (near(i) || near((i + 1) % n))); });
}

const before = (ring, i, built, out) => { const { l, t } = dir(ring, i); return built(ring[i][0] + t[0] * l / 2 + t[1] * out, ring[i][1] + t[1] * l / 2 - t[0] * out); };
export const partyWalls = (ring, built) => ring.map((_, i) => before(ring, i, built, 0.4));

// What each wall is: { front, party, close } — on the main front, against a neighbour, within a gangway of one.
export function wallsOf(ring, front, fronts, party, built, onStreet = () => false) {
  const main = dir(ring, front).t;
  return ring.map((a, i) => {
    const { l, t } = dir(ring, i);
    return { front: Boolean(fronts[i]) && dot(t, main) > 0.8, street: Boolean(fronts[i] || onStreet(a, ring[(i + 1) % ring.length], ring)), party: party[i], close: !party[i] && before(ring, i, built, 1.8), l };
  });
}
