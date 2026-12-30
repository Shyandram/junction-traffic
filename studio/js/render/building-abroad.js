// British and American street buildings: what the map does not say of them. All of it is INFERRED from the building's kind,
// the country, its storeys and the street it faces, is typical and NOT the real building, and goes with the same switch as
// the Taiwanese parts. A mapped roof shape, material or colour wins. Sizes and shares are ASSUMED; the forms follow
// photographs on Wikimedia Commons: "150 Fishpool Street, St Albans, April 2024", "128-132 Fishpool Street, St Albans,
// April 2024", "ENG Oxford Cowley Road 019", "Numbers 9 To 15 And Attached Railings" (Great Ormond Street), "Chicago
// Two-Flat (33343782035)" and "Emerald Avenue and 32nd Street, Bridgeport, Chicago, IL; Nov. 2023 (54832902009)".
import { countryData } from "../countries/index.js";
import { footprintIndex, recess, streetFinder } from "../scenery/building-front.js";
import { shopLook } from "./building-grounds.js";
import { MATERIAL } from "./geometry.js";
import { houseOf, houseRoof, mainFront, slopesFor } from "./house-look.js";
import { PORCH, addPorch, along as wallPoint, free } from "./house-parts.js";
import { DARK_KEYS, GROUND, SHOP_LOOKS, WALL_MATERIALS, random, roomSeed } from "./wall-looks.js";

const SHOP_M = 6;                        // the frontage of one mapped shop
// Brick paints, one per building, so that every face, bay and unit of it matches. Chosen in CIE L*C*h against brick patches
// of the reference photographs relative to their pavement: Chicago's from dark red through muted brown to orange and the buff
// of common brick; British browns, reds and yellow stock. Shares are ASSUMED. Only for buildings without a type of house
// (scenery/house-types.js): larger ones, offices, schools.
// A window-shape code no window has: the wall shader varies a British or American shop room's light by it.
export const ABROAD_ROOM = 7;
const NO_UNITS = new Set(["roof", "carport", "greenhouse", "construction", "shed", "garage", "garages", "parking", "church", "cathedral"]);
const TREAD_M = 0.3, DOOR_M = 1.3;
const BAY = { wide: 2.7, front: 1.45, out: 0.6 };
const HOMES = new Set(["yes", "house", "terrace", "semidetached_house", "detached", "residential", "apartments", "dormitory"]);
const HOUSES = new Set(["house", "detached", "semidetached_house"]);
const SHOPS = new Set(["retail", "supermarket", "commercial", "kiosk"]);
const PITCHED = new Set([...HOMES, "retail", "pub"]);                            // GB, up to PITCH_STOREYS
const PLAIN = new Set(["office", "industrial", "warehouse", "shed", "garage", "garages", "roof", "service", "carport",
  "greenhouse", "construction", "church", "cathedral", "school", "hospital", "train_station", "stadium", "parking", "hangar"]);
const PITCH_STOREYS = 3, PITCH_AREA = 450;
const SLATE = ["#4a4e55", "#55585c", "#7a4a39", "#6e4436"]; // slate and clay tile
const FASCIA = ["#1f3a33", "#22304a", "#5b1f22", "#26262a", "#d8d2c4", "#3d4a2a"];
const AWNINGS = ["#7a1f24", "#1f4a38", "#24365e", "#c9b890", "#4a4a4e"];
const STUCCO = "#d9d2c0", STONE_TRIM = "#c9c0ae";

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
const area = ring => ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
const along = (a, b) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return { l, t: [(b[0] - a[0]) / l, (b[1] - a[1]) / l] }; };
const weighted = (list, value) => { let sum = 0; for (const [name, weight] of list) if (value < (sum += weight)) return name; return list[0][0]; };

// The number that houses built together share (scenery/house-types.js).
const rowOf = building => building.row ?? building.variation ?? 0.5;

// A long front reads as several houses: units of about a house's width, broken on the window grid, each a tone of its own.
const TONES = [1, 0.9, 1.14, 0.95, 1.07];
export function frontUnits(country, total, bay, seed, unit = countryData(country).abroad?.unit_m) {
  const bays = Math.max(1, Math.round(total / bay)), count = Math.min(bays, Math.round(total / unit));
  if (count < 2) return null;
  const width = total / bays, edges = Array.from({ length: count + 1 }, (_, k) => Math.round(k * bays / count) * width);
  // Two neighbours never share a tone.
  const first = Math.floor(random(seed, 81) * TONES.length), step = 1 + Math.floor(random(seed, 82) * (TONES.length - 1));
  return { edges, tone: k => TONES[(first + k * step) % TONES.length] };
}

// The stretches of a front of length l that are a shop's: spans (from, to) from mapped shops and signs, widened to whole
// units. -> [[from, to, shop], ...] covering the front; cuts: where units meet.
export function shopStretches(l, spans, cuts) {
  const edges = [0, ...cuts.filter(c => c > 0.3 && c < l - 0.3), l];
  const out = [];
  for (let k = 0; k + 1 < edges.length; k++) {
    const from = edges[k], to = edges[k + 1];
    const here = spans.filter(([s, e]) => Math.min(e, to) - Math.max(s, from) > Math.min(1, (e - s) / 2));
    const trade = here.find(span => span[2])?.[2]; // what the map says trades there, where it does
    out.push(trade ? [from, to, true, trade] : [from, to, here.length > 0]);
  }
  return out;
}

// What a large flat roof carries: a stair or lift house and a few air-handling units, along the roof's longest side, well
// back from its edge. -> [{ x, y, t, w (along t), d, h, tone, type }]
const BACK_M = 2, ROOF_AREA = 150, PER_M2 = 200, MOST_UNITS = 7;
export function unitPlan(ring, seed, covered = () => false) {
  const size = Math.abs(area(ring));
  if (size < ROOF_AREA) return [];
  let side = [ring[0], ring[1]];
  ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]; if (along(a, b).l > along(...side).l) side = [a, b]; });
  const { t } = along(...side), v = [-t[1], t[0]];
  const s = ring.map(p => p[0] * t[0] + p[1] * t[1]), c = ring.map(p => p[0] * v[0] + p[1] * v[1]);
  const s0 = Math.min(...s), c0 = Math.min(...c), width = Math.max(...s) - s0, depth = Math.max(...c) - c0;
  const within = (x, y) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  const near = (x, y) => ring.some((a, i) => {
    const b = ring[(i + 1) % ring.length], dx = b[0] - a[0], dy = b[1] - a[1], k = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - a[0] - dx * k, y - a[1] - dy * k) < BACK_M;
  });
  const parts = [], wanted = Math.min(MOST_UNITS, 1 + Math.floor(size / PER_M2));
  for (let k = 0; k < wanted * 4 && parts.length < wanted; k++) {
    const r = j => random(seed, 100 + k * 7 + j);
    const stair = !parts.length, w = stair ? 2.6 + 1.4 * r(0) : 1 + 2.4 * r(0), d = stair ? 2.4 + r(1) : 0.9 + 1.3 * r(1);
    const sc = s0 + width * r(2), cc = c0 + depth * r(3), x = t[0] * sc + v[0] * cc, y = t[1] * sc + v[1] * cc;
    const clear = [-1, 0, 1].every(i => [-1, 0, 1].every(j => {
      const px = x + t[0] * i * w / 2 + v[0] * j * d / 2, py = y + t[1] * i * w / 2 + v[1] * j * d / 2;
      return within(px, py) && !near(px, py) && !covered(px, py);
    })) && parts.every(q => Math.hypot(q.x - x, q.y - y) > (Math.max(q.w, q.d) + Math.max(w, d)) / 2 + 0.5);
    if (clear) parts.push({ type: stair ? "stair" : "unit", x, y, t, w, d, h: stair ? 2.2 + 0.7 * r(4) : 0.6 + 0.9 * r(4), tone: r(5) });
  }
  return parts;
}

export function addRoofUnits(w, parts, roofZ, wallColour) {
  w.face = null;
  for (const { type, x, y, t, w: wide, d, h, tone } of parts) {
    const corner = (s, c) => [x + t[0] * s - t[1] * c, y + t[1] * s + t[0] * c];
    const box = (ws, ds) => [corner(-ws / 2, -ds / 2), corner(ws / 2, -ds / 2), corner(ws / 2, ds / 2), corner(-ws / 2, ds / 2)];
    if (type === "stair") {
      w.material = MATERIAL.concrete;
      block(w, box(wide, d), roofZ, roofZ + h, wallColour.map(c => c * 0.85));
      block(w, box(wide + 0.25, d + 0.25), roofZ + h, roofZ + h + 0.15, [0.34, 0.33, 0.32]);
    } else {
      w.material = MATERIAL.metal;
      const grey = 0.42 + 0.3 * tone;
      block(w, box(wide, d), roofZ + 0.2, roofZ + 0.2 + h, [grey, grey, grey * 0.97]);
      block(w, box(wide * 0.5, d * 0.5), roofZ + 0.2 + h, roofZ + 0.32 + h, [0.22, 0.23, 0.24]); // the fan
    }
  }
}

// (x, y) -> whether it is within reach(footway) of a mapped footway's middle. By 4 m cells: asked many times over.
function footwayIndex(sidewalks, reach) {
  const cells = new Map(), cell = v => Math.floor(v / 4);
  for (const walk of sidewalks) for (let i = 1; i < walk.line.length; i++) {
    const a = walk.line[i - 1], b = walk.line[i], r = reach(walk);
    for (let x = cell(Math.min(a[0], b[0]) - r); x <= cell(Math.max(a[0], b[0]) + r); x++)
      for (let y = cell(Math.min(a[1], b[1]) - r); y <= cell(Math.max(a[1], b[1]) + r); y++)
        cells.get(`${x},${y}`)?.push([a, b, r]) ?? cells.set(`${x},${y}`, [[a, b, r]]);
  }
  return (x, y) => (cells.get(`${cell(x)},${cell(y)}`) ?? []).some(([a, b, r]) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t) < r;
  });
}

// The inferred parts of a British or American town, or null elsewhere. over(x, y): nothing may be put there.
export function abroadTown(scenery, { carriageway = null, onRoad = () => false, posts = [] }) {
  const country = scenery?.street?.country;
  const own = countryData(country).abroad;
  if (!own) return null;
  const standing = (scenery.buildings ?? []).filter(b => !(b.min_height >= 2));
  const built = footprintIndex(standing.map(b => b.footprint));
  const street = streetFinder(scenery.road_data?.streets ?? [], standing.map(b => b.footprint));
  const shops = [...scenery.shops ?? [], ...scenery.vacant ?? []];
  const walk = footwayIndex(scenery.sidewalks ?? [], () => 0.6), paved = footwayIndex(scenery.sidewalks ?? [], ({ width = 1.2 }) => Math.max(0.6, width / 2)), known = new WeakMap(); // ring -> its fronts (asked twice)
  const over = (x, y) => onRoad(x, y, 0.2) || Boolean(carriageway?.contains([x, y], 0.2)) || walk(x, y)
    || posts.some(p => Math.hypot(p[0] - x, p[1] - y) < 2) || built(x, y);

  const parts = standing.filter(b => b.rank !== undefined).map(b => ({ part: b, at: footprintIndex([b.footprint]) })), tall = b => b.height ?? (b.levels ?? 2) * 3.1 + 1;
  const above = parts.length ? footprintIndex(parts.map(p => p.part.footprint)) : () => false;
  return {
    country,
    over,
    blocked: (x, y) => over(x, y) || paved(x, y), // the same, with footways as wide as they are drawn: for what stands far out or high up
    built,
    street,
    // Whether a taller part of a building stands over (x, y): nothing of a lower roof shows there.
    covered: (building, x, y) => above(x, y) && parts.some(({ part, at }) => part.id !== building.id && tall(part) > tall(building) + 0.5 && at(x, y)),
    // Gives a brick look its paint colour (the map's own colour wins).
    paint(building, look, mapped) {
      const palette = own.bricks[WALL_MATERIALS[look.layer]];
      if (mapped || !palette || houseOf(building)) return look;
      const colour = rgb(weighted(palette, random(rowOf(building), 14)));
      return { ...look, colour, plainColour: colour, tint: true };
    },
    units(building, ring, seed) {
      return NO_UNITS.has(building.kind) ? [] : unitPlan(ring, seed, (x, y) => this.covered(building, x, y));
    },
    // Where on the front a-b (length l) mapped shops trade or stand empty, as [from, to, shop= or amenity= value].
    shopSpans(a, b, l) {
      const { t } = along(a, b);
      return shops.map(shop => {
        const x = shop.position[0] - a[0], y = shop.position[1] - a[1], s = x * t[0] + y * t[1], out = x * t[1] - y * t[0];
        return s > 0 && s < l && out < 2 && out > -9 ? [Math.max(0, s - SHOP_M / 2), Math.min(l, s + SHOP_M / 2), shop.trade] : null;
      }).filter(Boolean);
    },
    made: { houses: 0, doors: 0, raised: 0, bayable: 0, bays: 0, shops: 0 }, // what was put up, for the counts
    // The building as wallLook reads it: a low one takes its row's wall unless the map names its own.
    wall(building, storeys) {
      if (building.material || building.colour || PLAIN.has(building.kind) || storeys > 6 || houseOf(building)) return building;
      return { ...building, material: weighted(own.walls, random(rowOf(building), 1)) }; // its own colour, doors and curtains
    },
    // -> per edge "shop" | "home" | null (no street front).
    fronts(building, ring) {
      let made = known.get(ring);
      if (!made) known.set(ring, made = this.look(building, ring));
      return made;
    },
    look(building, ring) {
      const kind = building.kind ?? "yes", type = houseOf(building);
      if (PLAIN.has(kind) && kind !== "office" || Math.abs(area(ring)) < 30 || type?.opening === "blank") return ring.map(() => null);
      const found = ring.map((a, i) => {
        const b = ring[(i + 1) % ring.length], { l } = along(a, b);
        if (l < 2.6 || !street(a, b, ring)) return null;
        // A university house of a terrace's size is most often one of the terrace (assumed).
        const home = HOMES.has(kind) || HOUSES.has(kind) || kind === "university" && Math.abs(area(ring)) <= PITCH_AREA;
        return building.shop || SHOPS.has(kind) || type?.shop ? "shop" : home && !type?.quiet ? "home" : null;
      });
      if (!type || !found.includes("home")) return found;
      // A house has its door on one side, not on every street it touches.
      const front = mainFront(type, ring, found), { t } = along(ring[front], ring[(front + 1) % ring.length]);
      return found.map((use, i) => {
        const s = along(ring[i], ring[(i + 1) % ring.length]).t;
        return use === "home" && (s[0] * t[0] + s[1] * t[1] < 0.8 || type.porch && i !== front) ? null : use;
      });
    },
    // -> { slopes, pitch, most } for roofOver (roof-shape.js) | null (flat). A mapped shape wins over inference.
    roof(building, ring, storeys, front) {
      const kind = building.kind ?? "yes", type = houseOf(building);
      if (type) return houseRoof(type, building, ring, front);
      if (building.roof_mapped) return ["flat", "skillion"].includes(building.roof) ? null : { slopes: slopesFor(building.roof === "gabled" ? "along" : "hip", ring, front), pitch: 0.75 };
      const pitched = own.pitchedRoofs ? PITCHED.has(kind) && storeys <= PITCH_STOREYS && Math.abs(area(ring)) <= PITCH_AREA
        : HOUSES.has(kind) && storeys <= PITCH_STOREYS; // American flats and two-flats are flat behind a parapet
      return pitched ? { slopes: slopesFor("along", ring, front), pitch: 0.75 } : null;
    },
    roofColour(building) {
      const colours = houseOf(building)?.roof?.colours ?? SLATE;
      return rgb(colours[Math.floor(random(rowOf(building), 12) * colours.length)]);
    },
    // British brick and stone houses carry chimney stacks.
    chimneys: (building, ring, storeys) => houseOf(building) ? Boolean(houseOf(building).chimneys) : own.chimneys && !PLAIN.has(building.kind) && storeys >= 2 && storeys <= 6 && Math.abs(area(ring)) <= PITCH_AREA,
    // A projecting cornice under the parapet of an American flat-roofed front.
    cornice: (building, ring, storeys) => houseOf(building) ? Boolean(houseOf(building).cornice) && storeys >= 2 : own.cornice && !PLAIN.has(building.kind) && storeys >= 2 && storeys <= 6 && Math.abs(area(ring)) >= 45,
  };
}

// A four-sided box from ring corners (counter-clockwise) between z0 and z1, with its top.
function block(w, ring, z0, z1, colour) {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], { t } = along(a, b);
    w.quad([a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1], colour, [t[1], -t[0], 0]);
  }
  w.quad(...ring.map(([x, y]) => [x, y, z1]), colour, [0, 0, 1]);
}
// A point s metres along the wall from a, out metres in front of it.
const at = (a, t, s, out = 0) => [a[0] + t[0] * s + t[1] * out, a[1] + t[1] * s - t[0] * out];

const CLOSED_SHARE = 0.1;
// The board over a shop's windows and what goes with it, drawn four ways (all assumed): plain; with mouldings along it; with
// consoles at its ends; with a canvas awning under it. Some stand on a stall riser. A mapped name is hung on the board
// (scenery/shop-signs.js), so nothing here stands further out than its back.
function addShopBoard(w, town, { a, t, l, base, head, top, seed, signed, shut, flat }) {
  const form = Math.floor(random(seed, 42) * 4), tone = rgb(FASCIA[Math.floor(random(seed, 41) * FASCIA.length)]);
  const high = Math.min(top, base + head + [0.55, 0.45, 0.65, 0.4][form]), trim = tone.map(v => v > 0.6 ? v * 0.6 : v * 0.7 + 0.24);
  flat(0.12, l - 0.12, base + head, high, 0.015, tone);
  if (form === 1) { flat(0.12, l - 0.12, high - 0.07, high, 0.03, trim); flat(0.12, l - 0.12, base + head, base + head + 0.05, 0.03, trim); }
  if (form === 2) for (const s of [0.02, l - 0.2]) flat(s, s + 0.18, base + head - 0.3, high + 0.06, 0.05, trim);
  const count = Math.max(1, Math.round(l / 4.5)), wide = l / count; // the bays of the windows below
  // One bay holds the doorway: the riser stops either side of its middle third.
  const entry = Math.floor(random(seed, 46) * count);
  if (!shut && random(seed, 43) < 0.5) for (let k = 0; k < count; k++) {
    const from = k * wide + 0.22, to = (k + 1) * wide - 0.22, mid = (k + 0.5) * wide, half = Math.max(0.55, (wide - 0.44) / 6);
    for (const [s0, s1] of k === entry ? [[from, mid - half], [mid + half, to]] : [[from, to]])
      if (s1 - s0 > 0.1) flat(s0, s1, base, base + 0.3 + 0.25 * random(seed, 44), 0.012, tone);
  }
  const out = 0.75, from = 0.25, to = l - 0.25, low = base + head - 0.45;
  if (form !== 3 || signed || to - from < 1.5 || [from, l / 2, to].some(s => town.over(...at(a, t, s, out)))) return;
  const p = (s, o, z) => [...at(a, t, s, o), z], cloth = rgb(AWNINGS[Math.floor(random(seed, 45) * AWNINGS.length)]);
  w.material = MATERIAL.generic;
  w.quad(p(from, out, low), p(to, out, low), p(to, 0.02, base + head), p(from, 0.02, base + head), cloth);
  w.quad(p(from, out, low - 0.18), p(to, out, low - 0.18), p(to, out, low), p(from, out, low), cloth, [t[1], -t[0], 0]);
  for (const [s, side] of [[from, -1], [to, 1]]) w.tri(p(s, 0.02, low), p(s, out, low), p(s, 0.02, base + head), cloth.map(v => v * 0.8), [t[0] * side, t[1] * side, 0]);
}

// The ground storey of one street front, between the corners a and b, and what stands before it. look: wallLook's;
// face(o, t, bayW, floor, floorH, layer): the wall data for a stretch whose bays start at o.
export function addAbroadFront(w, town, { a, b, base, floorH, storeys, look, colour, plainColour, use, seed, face, type = null, roofColour, trade = null, signed = false }) {
  const { l, t } = along(a, b), n = [t[1], -t[0], 0], top = base + floorH, { country } = town, own = countryData(country).abroad;
  const brick = [WALL_MATERIALS.indexOf("brick"), WALL_MATERIALS.indexOf("brick_dark")].includes(look.layer);
  // London stucco: the ground storey of a tall brick house is rendered and painted.
  const stucco = own.stucco && use === "home" && storeys >= 3 && brick && (!type || Boolean(type.stucco));
  const layer = stucco ? WALL_MATERIALS.indexOf("plaster") : look.layer < WALL_MATERIALS.length ? look.layer : look.plain;
  const paint = stucco ? rgb(STUCCO) : look.layer < WALL_MATERIALS.length ? colour : plainColour;
  const wall = (s0, s1, z0, z1, bayW, floor, out = 0, h = floorH, z = base, painted = stucco, own, opening) => {
    if (s1 - s0 < 0.02) return;
    const p = at(a, t, s0, out), q = at(a, t, s1, out);
    w.material = MATERIAL.wall;
    w.face = face([p[0], p[1], z], [t[0], t[1], 0], bayW, floor, h, layer, painted, own, opening);
    w.quad([p[0], p[1], z0], [q[0], q[1], z0], [q[0], q[1], z1], [p[0], p[1], z1], paint, n);
    w.face = null;
  };
  const flat = (s0, s1, z0, z1, out, tone) => {
    const p = at(a, t, s0, out), q = at(a, t, s1, out);
    w.material = MATERIAL.generic; // a painted board, red and cream ones too: smooth
    w.face = null;
    w.quad([p[0], p[1], z0], [q[0], q[1], z0], [q[0], q[1], z1], [p[0], p[1], z1], tone, n);
  };
  if (use === "shop") {
    town.made.shops++;
    const count = Math.max(1, Math.round(l / 4.5)), head = Math.min(floorH - 0.5, 3);
    // One stretch is one shop: one room, one board. Its room is the mapped trade's, or a fixed draw; some with no name are
    // closed behind a shutter (share assumed). No trade or name is written that the map does not give.
    const shut = trade === "vacant" || !trade && !signed && l <= 12 && random(seed, 30) < CLOSED_SHARE; // never a whole long front
    const kind = trade ? shopLook("", trade) : Math.floor(random(seed, 33) * SHOP_LOOKS);
    // One sixteenth for all its bays; a shop with a trade or a name's sign keeps its lights on.
    const first = trade || signed ? DARK_KEYS : 0, key = first + Math.floor(random(seed, 31) * (16 - first));
    for (let k = 0; k < count; k++) wall(k * l / count, (k + 1) * l / count, base, top, l / count, shut ? GROUND.shutter : GROUND.lobby, 0, floorH, base, false,
      shut ? random(seed, 31 + k) : roomSeed(kind, (key + 0.05 + 0.9 * random(seed, 131 + k)) / 16), ABROAD_ROOM);
    addShopBoard(w, town, { a, t, l, base, head, top, seed, signed, shut, flat });
    return;
  }
  const houses = Math.max(1, Math.round(l / (type?.unit ?? own.house_m))), unit = l / houses, spot = wallPoint(a, t);
  // A timber porch across the front, where nothing stands or runs there.
  const porch = type?.porch && l > 4 && free(town.blocked, spot, 0, l, PORCH.deep + 1.2);
  for (let k = 0; k < houses; k++) {
    town.made.houses++;
    const from = k * unit, rest = unit - DOOR_M;
    if (rest < 0.8) { wall(from, from + unit, base, top, unit, GROUND.same); continue; }
    // Door at one side of the house, windows beside it; a pair of houses mirrors its doors.
    const left = (k + Math.floor(random(seed, 51) * 2)) % 2 === 0;
    const door = left ? from + 0.15 : from + unit - 0.15 - DOOR_M, start = left ? door + DOOR_M : from;
    const end = left ? from + unit : door;
    // The longest flight that fits before the door.
    const steps = porch ? { rise: PORCH.floor, count: 0 } : [...(type?.stoop ? [{ rise: 1.05, count: 6, on: town.blocked }] : []), own.steps]
      .find(({ count, on = town.over }) => [0, 0.5, 1].every(i => [0.5, 1].every(j => !on(...at(a, t, door + i * DOOR_M, (TREAD_M * count + 0.1) * j)))));
    const raised = Boolean(steps), rise = steps?.rise ?? 0;
    if (porch) addPorch(w, a, t, 0.1, l - 0.1, door + DOOR_M / 2, base, roofColour ?? rgb(SLATE[0]), seed);
    town.made.doors++;
    if (raised) town.made.raised++;
    wall(from, Math.min(door, start), base, top, unit, GROUND.blank);
    wall(Math.max(door + DOOR_M, end), from + unit, base, top, unit, GROUND.blank);
    wall(start, end, base, top, (end - start) / Math.max(1, Math.floor((end - start) / 1.8)), GROUND.same);
    wall(door, door + DOOR_M, base, base + rise, DOOR_M, GROUND.blank);
    wall(door, door + DOOR_M, base + rise, top, DOOR_M, GROUND.house, 0, floorH - rise, base + rise, stucco, random(seed, 70 + k));
    if (rise) for (let i = 0; i < steps.count; i++) {
      const depth = TREAD_M * (steps.count - i);
      w.material = MATERIAL.concrete;
      w.face = null;
      block(w, [at(a, t, door, depth), at(a, t, door + DOOR_M, depth), at(a, t, door + DOOR_M), at(a, t, door)],
        base + rise * i / steps.count, base + rise * (i + 1) / steps.count, [0.6, 0.58, 0.54]);
    }
    // A canted bay window: up the whole front in Chicago, the lower two storeys of a British house.
    const floors = own.bayFullHeight || countryData(type?.country).abroad?.tallTypeBays && storeys > 3 && type.bay ? storeys : storeys <= 3 ? Math.min(2, storeys) : 0;
    const centre = (start + end) / 2;
    if (!floors || end - start < BAY.wide + 0.2 || porch || random(seed, 52 + k) > (type ? type.bay ?? 0 : own.bayShare)) continue;
    town.made.bayable++;
    if (![-BAY.wide / 2, 0, BAY.wide / 2].every(s => !town.blocked(...at(a, t, centre + s, BAY.out + 0.15)))) continue;
    const corner = [at(a, t, centre - BAY.wide / 2), at(a, t, centre - BAY.front / 2, BAY.out), at(a, t, centre + BAY.front / 2, BAY.out), at(a, t, centre + BAY.wide / 2)];
    const high = base + floors * floorH;
    town.made.bays++;
    for (let i = 0; i < 3; i++) {
      const p = corner[i], q = corner[i + 1], side = along(p, q);
      w.material = MATERIAL.wall;
      w.face = face([p[0], p[1], base], [side.t[0], side.t[1], 0], side.l, GROUND.same, floorH, look.layer < WALL_MATERIALS.length ? look.layer : look.plain, false);
      w.quad([p[0], p[1], base], [q[0], q[1], base], [q[0], q[1], high], [p[0], p[1], high], colour, [side.t[1], -side.t[0], 0]);
      w.face = null;
      // Stone bands between the storeys, as under the sills and over the lintels: without them a bay is lost in its wall.
      w.material = MATERIAL.concrete;
      const x = side.t[1] * 0.04, y = -side.t[0] * 0.04;
      for (let k = 1; k <= floors; k++) {
        const z = base + k * floorH - 0.3;
        w.quad([p[0] + x, p[1] + y, z], [q[0] + x, q[1] + y, z], [q[0] + x, q[1] + y, z + 0.3], [p[0] + x, p[1] + y, z + 0.3], rgb(STONE_TRIM), [side.t[1], -side.t[0], 0]);
      }
    }
    w.material = MATERIAL.concrete;
    w.quad(...corner.map(([x, y]) => [x, y, high]), rgb(STONE_TRIM), [0, 0, 1]);
  }
}

// A stone or painted-metal cornice along one front, just under the parapet's top.
export function addCornice(w, town, a, b, top, seed) {
  const { l, t } = along(a, b);
  if ([0.1, l / 2, l - 0.1].some(s => town.over(...at(a, t, s, 0.3)))) return;
  w.face = null;
  w.material = MATERIAL.concrete;
  const tone = rgb(random(seed, 61) < 0.5 ? STONE_TRIM : "#4b3a33");
  for (const [out, z0, z1] of [[0.14, top - 0.55, top - 0.35], [0.28, top - 0.35, top - 0.12]]) {
    const p = at(a, t, 0, out), q = at(a, t, l, out);
    w.quad([p[0], p[1], z0], [q[0], q[1], z0], [q[0], q[1], z1], [p[0], p[1], z1], tone, [t[1], -t[0], 0]);
    w.quad([a[0], a[1], z0], [b[0], b[1], z0], [q[0], q[1], z0], [p[0], p[1], z0], tone, [0, 0, -1]);
    w.quad([p[0], p[1], z1], [q[0], q[1], z1], [b[0], b[1], z1], [a[0], a[1], z1], tone, [0, 0, 1]);
  }
}

// A brick chimney stack with its pots, centred on (x, y), its long side along t, from z0 up to z1.
export function addChimney(w, [x, y], t, z0, z1, brick) {
  const corner = (s, d) => [x + t[0] * s - t[1] * d, y + t[1] * s + t[0] * d];
  w.face = null;
  w.material = MATERIAL.concrete;
  block(w, [corner(-0.22, -0.55), corner(0.22, -0.55), corner(0.22, 0.55), corner(-0.22, 0.55)], z0, z1, brick);
  // Each pot is two crossed blades: a box apiece would be half of a town's vertices.
  for (const d of [-0.3, 0.05, 0.4]) for (const [p, q] of [[corner(-0.11, d), corner(0.11, d)], [corner(0, d - 0.11), corner(0, d + 0.11)]])
    w.quad([p[0], p[1], z1], [q[0], q[1], z1], [q[0], q[1], z1 + 0.32], [p[0], p[1], z1 + 0.32], [0.62, 0.34, 0.22]);
}

// A pitched band all round an outline that is not four-sided, with a flat top. -> the top's ring, or null if it does not fit.
export function skirtRoof(ring) {
  for (const run of [2.2, 1.5, 0.9]) {
    const inner = recess(ring, ring.map(() => true), run);
    if (inner) return { inner, rise: run * 0.75 };
  }
  return null;
}
