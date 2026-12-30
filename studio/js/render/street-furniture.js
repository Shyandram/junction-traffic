// The mapped trees and street furniture (scenery/street-things.js): where each can stand, and how it is drawn.
// Benches, hydrants and the generic tree are baked Poly Haven CC0 models (scripts/street-assets/build.py), the named street trees
// are grown by scripts/street-assets/trees.py, all in assets/street; without that folder they are not drawn. The rest are built here from typical British, US and Taiwanese sizes (assumed; the map records the place).
import { countryData, keepsLeft } from "../countries/index.js";
import { COMMON, InstancedModel, LOC, REAL, program } from "./gl.js";
import { Occupancy, footwayLift } from "./props.js";
import { TemplateBuilder } from "./template-builder.js";
import { picture } from "./texture-load.js";
import { hides, placeCanopy } from "../scenery/canopy.js";
import { parkVehicles } from "../scenery/parked.js";

// --- placement -------------------------------------------------------------------------------------

// Ground each thing needs: half its footprint, along and across the way it faces (m).
const FOOT = { bench: [0.35, 0.9], bench_backless: [0.35, 0.9], bin: [0.3, 0.3], bollard: [0.1, 0.1], bollard_wood: [0.1, 0.1],
  post_box: [0.3, 0.3], phone_k6: [0.46, 0.46], bus_stop: [0.25, 0.05], shelter: [0.7, 1.7], hydrant: [0.15, 0.15], gate: [0.05, 0.6], vending: [0.35, 0.5] };
const FACES_ROAD = new Set(["bench", "bench_backless", "post_box", "bus_stop", "phone_k6", "bin"]);

// Model heights (assets/street/index.json), used until the models have loaded.
const TREE_M = { tree: 4.827, tree_plane: 14, tree_plane_b: 14, tree_camphor: 9.5, tree_palm: 12,
  tree_banyan: 9, tree_mantaly: 11,
  tree_cypress: 10, tree_kaizuka: 4.5 };
for (const kind of Object.keys(TREE_M)) FOOT[kind] = [0.2, 0.2];
// Heights where the map gives none, from young to grown street specimens of each kind (assumed).
const USUAL_M = { tree: [6, 11], tree_plane: [10, 17], tree_plane_b: [10, 17], tree_camphor: [7, 11], tree_palm: [9, 15],
  tree_banyan: [7, 11], tree_mantaly: [7, 12],
  tree_cypress: [7, 13], tree_kaizuka: [3, 6] };
const TAXA = [[/platan|plane/i, "tree_plane"], [/cinnamom|camphor|樟/i, "tree_camphor"],
  [/roystonea|arecaceae|palm|椰/i, "tree_palm"], [/ficus (microcarpa|retusa)|(?:^| )正?榕樹?(?: |$)/i, "tree_banyan"],
  [/terminalia mantaly|小葉欖仁|細葉欖仁/i, "tree_mantaly"],
  [/leyland|cuprocyparis|cupressocyparis|^cupressus$/i, "tree_cypress"], [/龍柏|kaizu[ck]a/i, "tree_kaizuka"]];
// The cypress drawn is Leyland's, for its names and the bare genus (assumed: London's survey says only "cypress species").
// A needleleaved tree of no named kind: the conifer most met with where a published list says which. London: cypresses (i-Tree Eco
// 2014, 3.6 % of all trees, the only conifer among the commonest). Using a city's list for its country is assumed. The needle-leaved
// kind and the mix where the map names none are in countries/.

export function treeKind(tree, country, seed) {
  const kind = tree.taxon ? TAXA.find(([name]) => name.test(tree.taxon))?.[1] ?? "tree"
    : tree.needles ? countryData(country).trees.needle ?? "tree" : countryData(country).trees.usual?.find(([, up]) => seed < up)[0] ?? "tree";
  return kind === "tree_plane" && seed * 97 % 1 < 0.5 ? "tree_plane_b" : kind;
}

// Crown radius and the height of the lowest leaves at the nominal height, for what must be seen past a tree (sign-places.js).
const CROWN = { tree: [3.9, 1.35], tree_plane: [5.3, 4.6], tree_plane_b: [5.3, 4.6], tree_camphor: [4.9, 2.8], tree_palm: [4.8, 8.3],
  tree_banyan: [4.6, 4.0], tree_mantaly: [4.2, 3.4],
  tree_cypress: [1.85, 0.8], tree_kaizuka: [1.0, 0.5] };
// Of placeStreet().placed. The outer part of a crown is thin enough to see through: 0.7 of the radius counts (assumed).
export const treeCrowns = placed => Object.entries(CROWN).flatMap(([kind, [r, foot]]) =>
  (placed?.[kind] ?? []).map(t => ({ x: t.x, y: t.y, r: 0.7 * r * t.sx, foot: foot * t.sz })));

function inside([x, y], ring) {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) within = !within;
  }
  return within;
}

// The smallest rectangle round a ring, along one of its edges.
function box(ring) {
  let best = null;
  for (let i = 1; i < ring.length; i++) {
    const yaw = Math.atan2(ring[i][1] - ring[i - 1][1], ring[i][0] - ring[i - 1][0]), c = Math.cos(yaw), s = Math.sin(yaw);
    const u = ring.map(p => p[0] * c + p[1] * s), v = ring.map(p => p[1] * c - p[0] * s);
    const [u0, u1, v0, v1] = [Math.min(...u), Math.max(...u), Math.min(...v), Math.max(...v)];
    if (!best || (u1 - u0) * (v1 - v0) < best.length * best.width) {
      const mu = (u0 + u1) / 2, mv = (v0 + v1) / 2;
      best = { position: [mu * c - mv * s, mu * s + mv * c], yaw, length: u1 - u0, width: v1 - v0 };
    }
  }
  return best;
}

// Nothing is moved off what blocks it: a thing that would stand in a lane, on a mapped road or crossing or inside a building is
// left out and counted (derived trees, whose position is only estimated, may move: scenery/canopy.js). occupancy:
// buildOccupancy() of the simulated map. contains: the drawn carriageway; sight: sightlines() of the signal heads.
// -> { placed: { kind: [{x,y,z,yaw,sx,sy,sz,phase}] }, omitted, canopy, parked, parking }
// groundZ: the ground's height, or a function (x, y) of it where the land is not flat.
export function placeStreet(scenery, occupancy, groundZ, { models = {}, contains = null, sight = [], land = null } = {}) {
  const street = scenery?.street ?? { things: [], canopies: [], undrawn: {}, country: null };
  const crossings = new Occupancy(16), footways = new Occupancy(16), roads = new Occupancy(16), lift = footwayLift(scenery);
  for (const road of scenery?.roads ?? []) roads.addPolyline(road.line, road.half);
  for (const crossing of scenery?.crossings ?? []) crossings.addPolyline(crossing.line, 2);
  for (const walk of scenery?.sidewalks ?? []) footways.addPolyline(walk.line, 0.1);
  const buildings = (scenery?.buildings ?? []).filter(b => (b.min_height ?? 0) < 0.5);
  const placed = {}, omitted = {};
  const ground = typeof groundZ === "function" ? groundZ : () => groundZ;
  const heightAt = (x, y) => ground(x, y) + lift(x, y); // the one place these things take the ground's height from
  const blocked = (p, clearance) => occupancy?.blocked(p[0], p[1], clearance) || crossings.blocked(p[0], p[1], clearance);
  const why = (kind, position, yaw, [along, across]) => {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (const [u, v] of [[0, 0], [along, across], [along, -across], [-along, across], [-along, -across]]) {
      const p = [position[0] + c * u - s * v, position[1] + s * u + c * v];
      if (blocked(p, 0)) return `${kind} in a lane or crossing`;
      if (kind !== "gate" && roads.blocked(p[0], p[1], 0)) return `${kind} on a mapped road`;
      if (kind !== "gate" && buildings.some(b => inside(p, b.footprint))) return `${kind} inside a building`;
    }
    return null;
  };
  // Stops and shelters face the road their buses use; other things the nearest road or footway.
  const towards = (p, motor) => {
    const found = [occupancy?.nearest(p[0], p[1], 25), roads.nearest(p[0], p[1], 25), motor ? null : footways.nearest(p[0], p[1], 8)].filter(n => n && n.distance > 0.2).sort((a, b) => a.distance - b.distance)[0];
    return found ? Math.atan2(found.y - p[1], found.x - p[0]) : null;
  };
  const put = (kind, position, yaw, extra = {}) => {
    const reason = why(kind, position, yaw, FOOT[kind]);
    if (reason) { omitted[reason] = (omitted[reason] ?? 0) + 1; return false; }
    (placed[kind] ??= []).push({ x: position[0], y: position[1], z: heightAt(position[0], position[1]), yaw, sx: 1, sy: 1, sz: 1, phase: 0, ...extra });
    return true;
  };
  // Trees: a model for the mapped or usual kind, turned, sized to the mapped or typical height and a little wider or narrower
  // from tree to tree.
  (scenery?.trees ?? []).forEach((tree, i) => {
    const seed = tree.seed ?? (i * 0.6180339887) % 1, kind = treeKind(tree, street.country, seed);
    // street-things gives 6-11 m by identity where unmapped: the same share of the kind's own range.
    const [low, high] = USUAL_M[kind], tall = tree.mapped || tree.seed === undefined ? tree.height : low + (tree.height - 6) / 5 * (high - low);
    const s = tall / (models[kind]?.height_m ?? TREE_M[kind]), wide = s * (0.88 + 0.24 * (seed * 31 % 1));
    // `inferred`: the map names no kind here, so which tree stands is an inference.
    put(kind, tree.position, seed * 53 % 1 * Math.PI * 2, { sx: wide, sy: wide, sz: s, phase: seed, ...(!tree.taxon && { inferred: true }) });
  });
  const canopy = scenery?.canopy ? placeDerived(scenery, { occupancy, crossings, roads, contains, sight, land, heightAt, models, country: street.country }, placed) : null;
  const canopies = [];
  for (const canopy of street.canopies) {
    const r = box(canopy.polygon), c = Math.cos(r.yaw), s = Math.sin(r.yaw);
    let clear = r.length > 0.5 && r.width > 0.5;
    for (let u = -0.5; u <= 0.5 && clear; u += 0.125) for (const v of [-0.5, 0, 0.5]) {
      clear &&= !blocked([r.position[0] + c * u * r.length - s * v * r.width, r.position[1] + s * u * r.length + c * v * r.width], 0);
    }
    if (!clear) { omitted["shelter roof over a lane"] = (omitted["shelter roof over a lane"] ?? 0) + 1; continue; }
    canopies.push(r);
    (placed.canopy ??= []).push({ x: r.position[0], y: r.position[1], z: ground(...r.position), yaw: r.yaw, sx: r.length, sy: r.width, sz: 1, phase: 0 });
    // Posts along both long sides, at most 6 m apart (typical).
    const bays = Math.max(1, Math.ceil((r.length - 0.6) / 6));
    for (let k = 0; k <= bays; k++) for (const v of [-0.4, 0.4]) {
      const u = (k / bays - 0.5) * (r.length - 0.6), x = r.position[0] + c * u - s * v * r.width, y = r.position[1] + s * u + c * v * r.width;
      if (roads.blocked(x, y, 0)) { omitted["shelter post on a mapped road"] = (omitted["shelter post on a mapped road"] ?? 0) + 1; continue; }
      (placed.canopy_post ??= []).push({ x, y, z: heightAt(x, y), yaw: r.yaw, sx: 1, sy: 1, sz: 1, phase: 0 });
    }
  }
  for (const thing of street.things) {
    const road = towards(thing.position, thing.kind === "bus_stop"), side = thing.along === undefined ? null : thing.along + Math.PI / 2;
    // Mapped direction first; a bench way runs along its seat; else the thing faces the nearest road or footway (assumed).
    let yaw = thing.yaw ?? (side !== null ? (road !== null && Math.cos(road - side) < 0 ? side + Math.PI : side)
      : FACES_ROAD.has(thing.kind) ? road ?? 0 : 0);
    const kind = thing.kind;
    // A drink machine backs on to what is behind it: the building if one stands there, else the road, facing the pavement [assumed].
    if (kind === "vending" && thing.yaw === null && road !== null) {
      const behind = [thing.position[0] - Math.cos(road) * 1.2, thing.position[1] - Math.sin(road) * 1.2];
      yaw = buildings.some(b => inside(behind, b.footprint)) ? road : road + Math.PI;
    }
    // Two benches mapped together face the same way, or back-and-front they would cut through each other.
    const beside = thing.yaw === null && kind.startsWith("bench") && placed[kind]?.find(b => Math.hypot(b.x - thing.position[0], b.y - thing.position[1]) < 2);
    if (beside) yaw = beside.yaw;
    if (kind === "post_box" && !countryData(street.country).postBox) continue;
    const stood = put(kind, thing.position, yaw, thing.kind === "gate" ? { sz: thing.height / 1.2 } : {});
    if (stood && thing.shelter && !canopies.some(r => Math.hypot(r.position[0] - thing.position[0], r.position[1] - thing.position[1]) < 8)) {
      // The mapped point is the pole; the shelter stands just behind it, away from the road (assumed).
      put("shelter", [thing.position[0] - Math.cos(yaw) * 1.0, thing.position[1] - Math.sin(yaw) * 1.0], yaw);
    }
  }
  if (countryData(street.country).tactile) placeTactile(scenery, { roads, buildings, lift, heightAt, noTactile: street.noTactile ?? [] }, placed);
  const { parked, parking } = placeParked(scenery, { occupancy, crossings, roads, contains, heightAt, placed });
  return { placed, omitted, canopy, parked, parking };
}

// Parked cars and scooters (scenery/parked.js): clear of every simulated lane and crossing, of houses, water, trees and
// posts; a kerbside one stands on the mapped street it is tagged on, the others off every road.
function placeParked(scenery, { occupancy, crossings, roads, contains, heightAt, placed }) {
  if (!scenery?.parking) return { parked: [], parking: null };
  const solid = new Occupancy(16);
  for (const building of scenery.buildings ?? []) if ((building.min_height ?? 0) < 0.5) solid.addPolygon(building.footprint);
  for (const body of scenery.water ?? []) if (body.polygon) solid.addPolygon(body.polygon);
  const trunks = Object.values(placed).flat();
  const clear = ([x, y]) => !(occupancy?.blocked(x, y, 0.5) || crossings.blocked(x, y, 0.5) || solid.blocked(x, y, 0.2) || trunks.some(t => Math.hypot(t.x - x, t.y - y) < 0.9));
  const onRoad = p => Boolean(contains ? contains(p, 0) : roads.blocked(p[0], p[1], 0));
  // A kerbside row is measured from the drawn road's edge and may stand on it; a lot's bays may not.
  const kerbside = parkVehicles({ lots: [], moto: [], kerbs: scenery.parking.kerbs }, { blocked: p => !clear(p), road: onRoad, leftSide: keepsLeft(scenery.street?.country) });
  const off = parkVehicles({ ...scenery.parking, kerbs: [] }, { blocked: p => !clear(p) || onRoad(p),
    walk: p => { const n = roads.nearest(p[0], p[1], 25); return n && n.distance > 0.2 ? Math.atan2(n.y - p[1], n.x - p[0]) + Math.PI / 2 : null; } });
  const parked = [...kerbside.vehicles, ...off.vehicles].map((v, i) => ({ id: `parked:${i}`, type: v.type, parked: true, position_m: [v.position[0], v.position[1], heightAt(...v.position)],
    yaw_rad: v.yaw, length_m: v.size[0], width_m: v.size[1], height_m: v.size[2] }));
  return { parked, parking: { lot: off.counts.lot, kerb: kerbside.counts.kerb, motorcycle: off.counts.motorcycle } };
}

const BUSH_M = 3;
// The trees of the height map that the map does not have: of the country's usual kinds, as tall and as wide as measured
// (no more than 1.6 times wider or narrower than the model's shape, so that it still reads as a tree; assumed).
function placeDerived(scenery, { occupancy, crossings, roads, contains, sight, land, heightAt, models, country }, placed) {
  const solid = new Occupancy(16), water = new Occupancy(16), rails = new Occupancy(16);
  for (const building of scenery.buildings ?? []) if ((building.min_height ?? 0) < 0.5) solid.addPolygon(building.footprint);
  for (const body of scenery.water ?? []) if (body.polygon) water.addPolygon(body.polygon); else if (body.line) water.addPolyline(body.line, (body.width ?? 2.5) / 2);
  for (const rail of scenery.railways ?? []) if (!rail.tunnel && !rail.bridge) rails.addPolyline(rail.line, 1.8);
  const shape = tree => {
    // On open land not street trees but wood: camphor and other broadleaves, usual on Taiwan's low hills (assumed).
    const kind = !land ? treeKind({}, country, tree.seed) : tree.seed < 0.5 ? "tree_camphor" : "tree", high = models[kind]?.height_m ?? TREE_M[kind];
    const sz = tree.height / (land && tree.height < BUSH_M ? high - 0.8 * CROWN[kind][1] : high);
    const sx = Math.max(0.6 * sz, Math.min(1.6 * sz, tree.crown / CROWN[kind][0]));
    return { kind, sx, sz };
  };
  const blocked = (tree, [x, y]) => {
    const grown = land?.grown?.(x, y);
    if (land && (land.treeless(x, y, grown) || grown < 0.1)) return "rock, river or tunnel mouth";
    // In a wood by the road the crown too stays off the lanes; a street tree's may reach over them.
    if (land && occupancy?.blocked(x, y, 0.8 * shape(tree).sx * CROWN[shape(tree).kind][0])) return "lane or crossing";
    if (occupancy?.blocked(x, y, 0.4) || crossings.blocked(x, y, 0.4)) return "lane or crossing";
    if (roads.blocked(x, y, 0.3) || contains?.([x, y], 0.3)) return "carriageway";
    const { kind, sx, sz } = shape(tree), [r, foot] = CROWN[kind];
    if (solid.blocked(x, y, 0.3)) return "building";
    // The thick of a crown would stand through the wall (0.6 of its radius; assumed).
    if (solid.blocked(x, y, Math.max(0.8, 0.6 * r * sx))) return "wall";
    if (water.blocked(x, y, 0)) return "water";
    if (rails.blocked(x, y, 0)) return "railway";
    if (!sight.length) return null;
    const z = heightAt(x, y);
    return hides(sight, { x, y, r: 0.7 * r * sx, foot: z + foot * sz, top: z + tree.height }) ? "hides a signal head" : null;
  };
  const found = placeCanopy(scenery.canopy.trees, { mapped: (scenery.trees ?? []).map(tree => tree.position), blocked });
  for (const tree of found.placed) {
    const { kind, sx, sz } = shape(tree), [x, y] = tree.position;
    // A bush (under 3 m) is a crown down on the ground: the trunk stands in it (assumed).
    const bush = land && tree.height < BUSH_M ? 0.8 * CROWN[kind][1] * sz : 0;
    (placed[kind] ??= []).push({ x, y, z: heightAt(x, y) - bush, yaw: tree.seed * 53 % 1 * Math.PI * 2, sx, sy: sx, sz, phase: tree.seed, inferred: true, derived: true, ...(land && { wood: true }) });
  }
  return found.counts;
}

// Yellow tactile paving, on raised pavement only: a pad before each end of a mapped crossing, unless the map says that crossing has
// none [assumed]. No lines along pavements: the map does not say where they run, and guessed ones read as yellow road lines.
function placeTactile(scenery, { roads, buildings, lift, heightAt, noTactile }, placed) {
  const lay = (kind, x, y, yaw) => (placed[kind] ??= []).push({ x, y, z: heightAt(x, y), yaw, sx: 1, sy: 1, sz: 1, phase: 0 });
  const on = (x, y) => lift(x, y) > 0.02 && !roads.blocked(x, y, 0) && !buildings.some(b => inside([x, y], b.footprint));
  for (const crossing of scenery?.crossings ?? []) {
    const line = crossing.line;
    if (crossing.zebra === false || !(line?.length >= 2) || noTactile.some(p => Math.hypot(p[0] - line[0][0], p[1] - line[0][1]) < 1 || Math.hypot(p[0] - line.at(-1)[0], p[1] - line.at(-1)[1]) < 1)) continue;
    for (const [end, next] of [[line[0], line[1]], [line.at(-1), line.at(-2)]]) {
      const yaw = Math.atan2(end[1] - next[1], end[0] - next[0]);
      // The first pavement beyond the end, within 6 m.
      for (let d = -1; d <= 6; d += 0.25) {
        const x = end[0] + Math.cos(yaw) * d, y = end[1] + Math.sin(yaw) * d;
        if (!on(x, y)) continue;
        lay("tactile_pad", x + Math.cos(yaw) * 0.4, y + Math.sin(yaw) * 0.4, yaw);
        break;
      }
    }
  }
}

// --- built models (metres; x faces, y along, z up) -------------------------------------------------

const BLACK = "#1c1e1f", STEEL = "#8d9194", RED = "#a3141c", WHITE = "#e8e8e4", GLASS = "#3a474c";

function build(kind, country) {
  const b = new TemplateBuilder(), tube = (from, to, r, colour, end = r, sections = 12) => b.tube(from, to, r, colour, 0, { endRadius: end, sections });
  const post = (x, y, h, r, colour) => tube([x, y, 0], [x, y, h], r, colour);
  if (kind === "bollard") { post(0, 0, 0.9, 0.075, BLACK); tube([0, 0, 0.9], [0, 0, 1.0], 0.085, BLACK, 0.04); tube([0, 0, 0.78], [0, 0, 0.83], 0.082, WHITE); }
  if (kind === "bollard_wood") { b.box([-0.075, -0.075, 0], [0.075, 0.075, 0.92], "#6b4a2f"); b.box([-0.075, -0.075, 0.92], [0.075, 0.075, 1.0], "#6b4a2f", 0, { taperX: [0.04, 0.04], taperY: 0.04 }); }
  if (kind === "bin") {
    post(0, 0, 0.82, 0.25, BLACK); tube([0, 0, 0.82], [0, 0, 1.0], 0.17, "#08090a"); tube([0, 0, 1.0], [0, 0, 1.08], 0.28, BLACK, 0.2);
    tube([0, 0, 0.72], [0, 0, 0.76], 0.256, "#b39243");
    for (const a of [0, 2.09, 4.19]) post(0.235 * Math.cos(a), 0.235 * Math.sin(a), 1.0, 0.016, BLACK);
  }
  if (kind === "post_box" && countryData(country).postBox === "pillar") { // pillar box: about 1.5 m above ground
    post(0, 0, 0.14, 0.255, BLACK); post(0, 0, 1.34, 0.24, RED); tube([0, 0, 1.34], [0, 0, 1.4], 0.29, RED); tube([0, 0, 1.4], [0, 0, 1.52], 0.27, RED, 0.07);
    b.box([0.215, -0.11, 1.18], [0.245, 0.11, 1.22], "#050505"); b.box([0.225, -0.08, 0.84], [0.247, 0.08, 1.02], WHITE);
  }
  if (kind === "post_box" && countryData(country).postBox === "collection") { // collection box
    for (const x of [-0.22, 0.22]) for (const y of [-0.2, 0.2]) b.box([x - 0.03, y - 0.03, 0], [x + 0.03, y + 0.03, 0.16], "#10275a");
    b.box([-0.27, -0.25, 0.16], [0.27, 0.25, 1.0], "#173f8a");
    b.loft([1.0, 1.1, 1.17, 1.2].map((z, i) => { const x = [0.27, 0.23, 0.15, 0.04][i]; return [[-x, -0.25, z], [x, -0.25, z], [x, 0.25, z], [-x, 0.25, z]]; }), "#173f8a");
    b.box([0.27, -0.16, 0.9], [0.285, 0.16, 0.94], "#050505");
  }
  if (kind === "post_box" && countryData(country).postBox === "jp") { // a red box on one leg, two slots under a shallow roof
    post(0, 0, 0.62, 0.06, "#8a1416"); b.box([-0.2, -0.26, 0.6], [0.2, 0.26, 1.28], "#c4161c"); b.box([-0.22, -0.28, 1.28], [0.23, 0.28, 1.34], "#a3141c");
    for (const y of [-0.14, 0.14]) b.box([0.2, y - 0.1, 1.14], [0.215, y + 0.1, 1.17], "#050505");
    b.box([0.2, -0.18, 0.76], [0.207, 0.18, 0.98], WHITE);
  }
  if (kind === "vending") { // a drink machine 1.0 wide, 0.7 deep, 1.83 high, with no maker's marks [sizes assumed]
    b.box([-0.35, -0.5, 0], [0.35, 0.5, 1.83], "#dfe1de"); b.box([0.35, -0.45, 0.9], [0.357, 0.45, 1.75], GLASS);
    for (const z of [0.98, 1.25, 1.52]) {
      for (let y = -0.38; y <= 0.381; y += 0.152) b.box([0.357, y - 0.033, z], [0.365, y + 0.033, z + 0.18], ["#c4362c", "#2f63a8", "#e0d9c2", "#3d7a4a"][Math.round((y + 0.38) / 0.152 + z * 7) % 4]);
      b.box([0.35, -0.45, z - 0.06], [0.37, 0.45, z - 0.03], STEEL);
    }
    b.box([0.35, -0.4, 0.2], [0.36, 0.4, 0.42], "#1c1e1f"); b.box([0.35, 0.2, 0.55], [0.362, 0.42, 0.82], STEEL);
  }
  if (kind === "tactile_pad") { // blocks 30 cm square with dots
    b.box([-0.3, -0.9, 0], [0.3, 0.9, 0.006], "#d9a514");
    for (let v = -0.75; v <= 0.751; v += 0.3) for (const u of [-0.15, 0.15]) b.box([u - 0.05, v - 0.05, 0.006], [u + 0.05, v + 0.05, 0.011], "#e8b81f");
  }
  if (kind === "phone_k6") { // Giles Gilbert Scott's K6: 0.91 m square, 2.51 m high, 3 x 8 panes
    b.box([-0.46, -0.46, 0], [0.46, 0.46, 0.12], "#3a3a38");
    b.box([-0.4, -0.4, 0.12], [0.4, 0.4, 2.04], GLASS);
    for (const x of [-0.42, 0.42]) for (const y of [-0.42, 0.42]) b.box([x - 0.045, y - 0.045, 0.1], [x + 0.045, y + 0.045, 2.1], RED);
    for (const turn of [0, 1, 2, 3]) {
      const face = (u0, u1, z0, z1, colour, out = 0.412) => {
        const c = [1, 0, -1, 0][turn], s = [0, 1, 0, -1][turn];
        const a = [c * 0.39 - s * u0, s * 0.39 + c * u0], d = [c * out - s * u1, s * out + c * u1];
        b.box([Math.min(a[0], d[0]), Math.min(a[1], d[1]), z0], [Math.max(a[0], d[0]), Math.max(a[1], d[1]), z1], colour);
      };
      face(-0.38, 0.38, 0.12, 0.42, RED);
      for (let row = 0; row <= 8; row++) face(-0.38, 0.38, 0.42 + row * 0.19, 0.445 + row * 0.19, RED);
      for (const u of [-0.375, -0.14, 0.115, 0.35]) face(u, u + 0.025, 0.42, 1.96, RED);
      face(-0.38, 0.38, 1.96, 2.04, RED); face(-0.29, 0.29, 2.09, 2.2, WHITE, 0.462);
    }
    b.box([-0.45, -0.45, 2.04], [0.45, 0.45, 2.24], RED);
    b.loft([[0.45, 2.24], [0.4, 2.35], [0.29, 2.44], [0.12, 2.5]].map(([x, z]) => [[-x, -x, z], [x, -x, z], [x, x, z], [-x, x, z]]), RED);
  }
  if (kind === "bus_stop") {
    post(0, 0, 2.85, 0.038, countryData(country).busStop === "flag-pole" ? "#7d8285" : STEEL);
    if (countryData(country).busStop === "flag-pole") { b.box([0.03, -0.015, 2.62], [0.45, 0.015, 2.85], RED); b.box([0.03, -0.015, 2.42], [0.45, 0.015, 2.62], WHITE); b.box([0.03, -0.02, 1.3], [0.28, 0.02, 1.72], WHITE); }
    else if (countryData(country).busStop === "plate") { b.box([0.03, -0.012, 2.6], [0.33, 0.012, 2.85], "#1b4f9c"); b.box([0.03, -0.012, 2.2], [0.33, 0.012, 2.6], WHITE); }
    else { b.box([0.03, -0.015, 2.3], [0.43, 0.015, 2.85], "#1f5fa8"); b.box([0.06, -0.018, 1.2], [0.4, 0.018, 2.25], WHITE); }
  }
  if (kind === "shelter") { // frame and roof; the glass is a separate see-through part
    for (const y of [-1.65, 0, 1.65]) post(-0.55, y, 2.35, 0.035, BLACK);
    for (const y of [-1.65, 1.65]) post(0.45, y, 2.35, 0.035, BLACK);
    b.box([-0.72, -1.8, 2.35], [0.68, 1.8, 2.45], "#52575a");
    for (const z of [0.25, 2.1]) { b.box([-0.57, -1.65, z], [-0.53, 1.65, z + 0.05], BLACK); for (const y of [-1.65, 1.65]) b.box([-0.55, y - 0.02, z], [0.0, y + 0.02, z + 0.05], BLACK); }
    b.box([-0.5, -1.1, 0.45], [-0.3, 1.1, 0.5], "#7b5a3a"); for (const y of [-0.9, 0.9]) b.box([-0.53, y - 0.03, 0.42], [-0.3, y + 0.03, 0.45], BLACK);
  }
  if (kind === "canopy") b.box([-0.5, -0.5, 2.9], [0.5, 0.5, 3.05], "#777c7f", 0, { bottom: true }); // unit roof, scaled to the mapped outline
  if (kind === "canopy_post") post(0, 0, 2.9, 0.06, "#3c4144");
  if (kind === "gate") { // iron railing gate 1.2 m wide in the mapped wall or fence
    for (const y of [-0.62, 0.62]) b.box([-0.05, y - 0.04, 0], [0.05, y + 0.04, 1.3], BLACK);
    for (let y = -0.52; y <= 0.521; y += 0.104) post(0, y, 1.18, 0.009, BLACK);
    for (const z of [0.14, 1.05]) b.box([-0.012, -0.58, z], [0.012, 0.58, z + 0.04], BLACK);
  }
  return b.result();
}
export const builtModel = build;

// --- drawing ---------------------------------------------------------------------------------------

const VERTEX = `
layout(location = 2) in vec2 aUv;
in vec3 aPos;
in vec3 aNormal;
in vec4 iPose; // x, y, z, yaw
in vec4 iDims; // scale, tint phase
uniform mat4 uViewProj;
uniform vec3 uEye;
out vec2 vUv;
out vec3 vNormal;
out vec3 vWorld;
out float vDistance;
out float vPhase;
void main() {
  float c = cos(iPose.w), s = sin(iPose.w);
  mat3 turn = mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0);
  vWorld = turn * (aPos * iDims.xyz) + iPose.xyz;
  vNormal = turn * (aNormal / iDims.xyz);
  vUv = aUv;
  vPhase = iDims.w;
  vDistance = distance(vWorld, uEye);
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;
// A cut-out texture thins with distance in its smaller mip levels, so its alpha is raised with the level: much for the old
// sparse atlases, little for the dense twig cards, which would otherwise fill into solid lobed shapes.
const CUT = `
uniform sampler2D uMap;
uniform float uCut;
uniform float uBoost; // how much alpha gains per mip level
uniform float uAlpha;
in vec2 vUv;
vec4 texel() {
  vec4 t = texture(uMap, vUv);
  if (uCut > 0.0) {
    vec2 size = vec2(textureSize(uMap, 0));
    vec2 dx = dFdx(vUv * size), dy = dFdy(vUv * size);
    float level = max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))));
    if (t.a * (1.0 + uBoost * level) < uCut) discard;
  }
  return t;
}`;
const fragment = () => `
precision highp float;
in vec3 vNormal;
in vec3 vWorld;
in float vDistance;
in float vPhase;
${COMMON}
${REAL}
${CUT}
uniform float uFar; // 1 on a tree's far cards
uniform float uRelief;   // 1 where the part has a normal map (uNormals)
uniform sampler2D uNormals;
out vec4 outColor;
void main() {
  vec4 t = texel();
  vec3 n = normalize(vNormal);
  if (uRelief > 0.5) { // each leaf's own lean, in the frame the card's uv spans on screen
    vec3 dp1 = dFdx(vWorld), dp2 = dFdy(vWorld);
    vec2 du1 = dFdx(vUv), du2 = dFdy(vUv);
    vec3 face = normalize(cross(dp1, dp2));
    vec3 p2 = cross(dp2, face), p1 = cross(face, dp1);
    vec3 across = p2 * du1.x + p1 * du2.x, down = p2 * du1.y + p1 * du2.y;
    float size = sqrt(max(max(dot(across, across), dot(down, down)), 1e-12));
    vec3 lean = texture(uNormals, vUv).xyz * 2.0 - 1.0;
    n = normalize(n + 0.8 * (across * lean.x - down * lean.y) / size);
    // A leaf seen from behind its normal would gleam white at the grazing angle: turn it towards the viewer.
    vec3 toEye = normalize(uEye - vWorld);
    n = normalize(n + toEye * max(0.0, 0.5 - dot(n, toEye)));
    // A card seen edge on smears its leaves into long blades.
    if (abs(dot(face, toEye)) < 0.28) discard;
  }
  vec3 albedo = toLinear(t.rgb) * (uCut > 0.0 ? 0.9 + 0.2 * vPhase : 1.0);
  if (uFar > 0.5) {
    // Of the two upright cards only the one facing the viewer more is drawn (two trunks otherwise), neither when seen from
    // well above; the flat card only from above. The pictures have no shading of their own, so they are lit and darkened here.
    vec3 face = normalize(cross(dFdx(vWorld), dFdy(vWorld))), view = normalize(uEye - vWorld);
    if (abs(face.z) > 0.7 ? abs(view.z) < 0.5 : abs(dot(face.xy, normalize(view.xy))) < 0.7071 || abs(dot(face, view)) < 0.3) discard;
    // Half toward the viewer: a flat-up card seen level would gleam with the sun's grazing reflection.
    n = normalize(vec3(normalize(uEye - vWorld).xy * 0.7, 0.7));
    albedo *= 0.27;
  }
  float wet = uVolumeCount > 0 ? max(uSurface.x, volumeWet(vWorld)) : uSurface.x;
  albedo *= 1.0 - 0.25 * min(wet, 1.0);
  if (normalize(vNormal).z > 0.6) albedo = mix(albedo, vec3(0.6, 0.63, 0.68), 0.75 * uSurface.z);
  // A far card would lie in the shadow of its own tree's flat card: take its light from a crown's width towards the sun.
  // Light comes through thin leaves: their shadows are taken from a little way towards the sun, and the sky adds more.
  vec3 at = uFar > 0.5 ? vWorld + uLight * 5.0 : vWorld + uLight * (uRelief > 0.5 ? 2.0 : 0.0);
  vec3 color;
  if (uRelief > 0.5) { // leaves: matt, or thousands of them turn silver in the sun (and one shadow lookup, not two)
    color = albedo * 0.78 * (uLightColor * max(dot(n, uLight), 0.0) * shadowAt(at, n) + 1.2 * mix(uAmbGround, uAmbSky, 0.5 + 0.5 * n.z));
    if (uNight > 0.01) color += localLights(vWorld, n, normalize(uEye - vWorld), albedo, 0.0, 0.0) * uNight;
  } else color = lit(albedo, n, at, mix(0.12, 0.6, max(min(wet, 1.0), 1.0 - uAlpha)), 0.02, uAlpha < 1.0 ? 0.3 : 0.0, 1.0);
  outColor = vec4(tonemap(realFog(color, vWorld, vDistance)), uAlpha);
}`;
const DEPTH = `
precision highp float;
${CUT}
out vec4 outColor;
void main() { texel(); outColor = vec4(1.0); }`;

export async function loadStreetAssets(base = "assets/street", fetcher = globalThis.fetch) {
  try {
    const index = await fetcher(`${base}/index.json`);
    if (!index.ok) return null;
    const { models } = await index.json();
    const textures = {};
    for (const model of Object.values(models)) {
      const answer = await fetcher(`${base}/${model.file}`);
      if (!answer.ok) throw new Error(`${model.file}: HTTP ${answer.status}`);
      model.data = new Float32Array(await answer.arrayBuffer());
      for (const part of [...(model.near ?? []), ...(model.far ?? [])]) {
        for (const name of [part.texture, part.normal].filter(Boolean)) textures[name] ??= await picture(`${base}/${name}`);
      }
    }
    return { models, textures };
  } catch (error) {
    console.info("Street models unavailable:", error);
    return null;
  }
}

const NORMAL_UNIT = 11; // the other units: shadow 1, surfaces and walls 2-7, noise 8, lamp shade and glow 9-10
const NEAR_TREE_M = 90, DERIVED_NEAR = 0.5, WOOD_NEAR = 0.3, TREE_SIGHT_M = 900, SIGHT_M = { bench: 250, bench_backless: 250, hydrant: 200 };
// See-through panes of the shelter (x faces the road): back and the two ends.
const PANES = [[[-0.55, -1.65], [-0.55, 1.65]], [[-0.55, -1.65], [0.0, -1.65]], [[-0.55, 1.65], [0.0, 1.65]]];

// How far the vertices (32 bytes each) of a model's parts reach from its foot: out, and up at its scale of 1.
export function reachOf(vertices, parts) {
  let out = 0, low = 0, high = 0;
  for (const { first, count } of parts) for (let i = first * 8; i < (first + count) * 8; i += 8) {
    out = Math.max(out, Math.hypot(vertices[i], vertices[i + 1]));
    low = Math.min(low, vertices[i + 2]);
    high = Math.max(high, vertices[i + 2]);
  }
  return { out, low, high };
}
// Which of the instances can be in the picture of a view projection: the ball round each against the picture's four sides.
export function inPicture(instances, { out, low, high }, m) {
  const sides = [[1, 0], [-1, 0], [1, 1], [-1, 1]].map(([sign, row]) => {
    const [a, b, c, d] = [0, 4, 8, 12].map(k => m[k + 3] + sign * m[k + row]);
    return [a, b, c, d, Math.hypot(a, b, c)];
  });
  return instances.filter(({ x, y, z, sx, sy, sz }) => {
    const up = z + (low + high) / 2 * sz, ball = Math.hypot(out * Math.max(sx, sy), (high - low) / 2 * sz);
    return sides.every(([a, b, c, d, long]) => a * x + b * y + c * up + d >= -ball * long);
  });
}

export class StreetLayer {
  constructor(gl, programs) {
    this.gl = gl;
    this.programs = programs;
    this.solid = new Map();   // built models: kind -> InstancedModel
    this.textured = [];       // { instances, level, parts, buffer, count, vao }
    this.assets = null;
    this.state = "idle";
    this.data = null;
    this.nearTreeM = NEAR_TREE_M;
    this.signature = "";
    this.omitted = {};
    this.counts = {};
  }

  load() {
    if (this.state !== "idle") return;
    this.state = "loading";
    loadStreetAssets().then(assets => {
      this.state = assets ? "ready" : "absent";
      this.assets = assets;
      if (assets && this.data) this.upload(this.data);
    });
  }

  dispose() {
    for (const model of this.solid.values()) model.dispose();
    this.solid.clear();
    for (const t of this.textured) { this.gl.deleteBuffer(t.buffer); this.gl.deleteVertexArray(t.vao); }
    this.textured = [];
    this.data = null;
    this.signature = "";
    this.counts = {};
  }

  // data: placeStreet() output; country picks the look of post boxes and bus stops.
  setData(data, country) {
    this.dispose();
    this.data = { ...data, country };
    this.omitted = data.omitted;
    this.upload(this.data);
  }

  upload({ placed, country }) {
    const { gl } = this;
    for (const [kind, list] of Object.entries(placed)) {
      this.counts[kind] = list.length;
      if (this.assets?.models[kind]) continue;
      if (kind in TREE_M || ["bench", "bench_backless", "hydrant"].includes(kind) || this.solid.has(kind)) continue;
      const template = build(kind, country);
      if (!template.length) continue;
      const model = new InstancedModel(gl, this.programs, template);
      model.upload(new Float32Array(list.flatMap(i => [i.x, i.y, i.z, i.yaw, i.sx, i.sy, i.sz, 0, 1, 1, 1, 0, 0, 0, 0, 0])), list.length);
      this.solid.set(kind, model);
    }
    if (!this.assets) return;
    this.textures ??= Object.fromEntries(Object.entries(this.assets.textures).map(([name, image]) => [name, this.texture(image, name.endsWith(".png"))]));
    this.white ??= this.texture(new ImageData(new Uint8ClampedArray([120, 140, 150, 255]), 1, 1), false);
    const add = (instances, vertices, parts, level, glass = false) => {
      const vao = gl.createVertexArray(), geometry = gl.createBuffer(), buffer = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, geometry);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
      for (const [location, size, offset] of [[LOC.aPos, 3, 0], [LOC.aNormal, 3, 12], [2, 2, 24]]) {
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, 32, offset);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, instances.length * 32, gl.DYNAMIC_DRAW);
      for (const [location, offset] of [[LOC.iPose, 0], [LOC.iDims, 16]]) {
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, 4, gl.FLOAT, false, 32, offset);
        gl.vertexAttribDivisor(location, 1);
      }
      gl.bindVertexArray(null);
      this.textured.push({ instances, close: [], reach: level === "near" ? reachOf(vertices, parts) : null, level, parts, vao, buffer, count: 0, glass, staging: new Float32Array(instances.length * 8) });
    };
    for (const [kind, list] of Object.entries(placed)) {
      const model = this.assets.models[kind];
      if (model) for (const level of ["near", "far"]) if (model[level]) add(list, model.data, model[level], model.far ? level : "all");
      if (model) this.textured.filter(t => t.instances === list).forEach(t => t.sight = kind in TREE_M ? TREE_SIGHT_M : SIGHT_M[kind] ?? 300);
      if (kind === "shelter") {
        const quads = PANES.flatMap(([a, b]) => {
          const n = [a[1] === b[1] ? 0 : 1, a[1] === b[1] ? 1 : 0, 0];
          return [[a, 0.3], [b, 0.3], [b, 2.1], [a, 0.3], [b, 2.1], [a, 2.1]].flatMap(([p, z]) => [p[0], p[1], z, ...n, 0.5, 0.5]);
        });
        add(list, new Float32Array(quads), [{ first: 0, count: 18, texture: null, cutout: false }], "all", true);
      }
    }
    this.signature = "";
  }

  texture(image, cutout) {
    const { gl } = this;
    const handle = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    if (cutout) {
      // The atlas tiles bleed into each other in the smallest levels.
      gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_MAX_LOD, 4);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    return handle;
  }

  // Which instances each level draws from here; buffers are refilled only when that changes.
  update(eye, lodScale) {
    const key = `${Math.round(eye[0] / 3)},${Math.round(eye[1] / 3)},${Math.round(eye[2] / 3)},${lodScale.toFixed(2)},${this.textured.length}`;
    if (key === this.signature) return;
    this.signature = key;
    for (const t of this.textured) {
      const shown = [];
      for (const i of t.instances) {
        const d = Math.hypot(i.x - eye[0], i.y - eye[1], i.z - eye[2]);
        // The height map's trees are many: they turn cheap at half the distance, those of a wood sooner.
        const near = this.nearTreeM * (i.wood ? WOOD_NEAR : i.derived ? DERIVED_NEAR : 1) * lodScale;
        if (d > (t.sight ?? 250) * lodScale || t.level !== "all" && (d < near) !== (t.level === "near")) continue;
        shown.push(i);
      }
      if (t.reach) t.close = shown; // sent for each picture, what is in it (cull)
      else this.send(t, shown);
    }
  }

  send(t, shown) {
    const { gl } = this;
    shown.forEach((i, n) => t.staging.set([i.x, i.y, i.z, i.yaw, i.sx, i.sy, i.sz, i.phase], n * 8));
    t.count = shown.length;
    if (t.count) { gl.bindBuffer(gl.ARRAY_BUFFER, t.buffer); gl.bufferSubData(gl.ARRAY_BUFFER, 0, t.staging, 0, t.count * 8); }
  }

  // The built models, under the agent program (colour or shadow pass) already in use.
  drawSolid() {
    for (const model of this.solid.values()) model.draw();
  }

  // The full models of trees are thousands of triangles each: of them only those in the picture are drawn.
  cull(viewProj) {
    for (const t of this.textured) if (t.reach) this.send(t, inPicture(t.close, t.reach, viewProj));
  }

  // The textured models in the realistic view. apply(program) sets the frame's uniforms and uses it.
  drawTextured(apply, viewProj) {
    if (!this.textured.length) return;
    this.cull(viewProj);
    this.program ??= program(this.gl, VERTEX, fragment());
    const u = apply(this.program);
    const { gl } = this;
    this.drawParts(u, false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    this.drawParts(u, true);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  drawDepth(viewProj) {
    if (!this.textured.length) return;
    this.cull(viewProj);
    this.depth ??= program(this.gl, VERTEX, DEPTH);
    const { gl } = this;
    gl.useProgram(this.depth.handle);
    gl.uniformMatrix4fv(this.depth.uniforms.uViewProj, false, viewProj);
    this.drawParts(this.depth.uniforms, false);
  }

  drawParts(u, glass) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0);
    if (u.uMap) gl.uniform1i(u.uMap, 0);
    if (u.uAlpha) gl.uniform1f(u.uAlpha, glass ? 0.22 : 1);
    for (const t of this.textured) {
      if (!t.count || t.glass !== glass) continue;
      gl.bindVertexArray(t.vao);
      for (const part of t.parts) {
        // Far parts marked `lit` are geometry lit like the near level; the others are pictures of the tree (see the shader).
        if (u.uFar) gl.uniform1f(u.uFar, t.level === "far" && !part.lit ? 1 : 0);
        if (u.uRelief) {
          gl.uniform1f(u.uRelief, part.normal ? 1 : 0);
          gl.uniform1i(u.uNormals, NORMAL_UNIT);
          if (part.normal) {
            gl.activeTexture(gl.TEXTURE0 + NORMAL_UNIT);
            gl.bindTexture(gl.TEXTURE_2D, this.textures[part.normal]);
            gl.activeTexture(gl.TEXTURE0);
          }
        }
        gl.bindTexture(gl.TEXTURE_2D, part.texture ? this.textures[part.texture] : this.white);
        gl.uniform1f(u.uCut, part.cutout ? 0.4 : 0);
        if (u.uBoost) gl.uniform1f(u.uBoost, part.boost ?? (part.normal ? 0.08 : 0.3));
        gl.drawArraysInstanced(gl.TRIANGLES, part.first, part.count, t.count);
      }
    }
  }
}
