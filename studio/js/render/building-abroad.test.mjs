import assert from "node:assert/strict";
import test from "node:test";
import { buildScenery as importScenery } from "../scenery/osm-scenery.js";
import { shopSigns } from "../scenery/shop-signs.js";
import { STRIDE } from "./geometry.js";
import { buildScenery } from "./scenery.js";
import { GROUND, WALL_MATERIALS } from "./wall-looks.js";

const degrees = m => m / 111320; // on the equator a degree is this either way
// One building `plan` (metres) south of nothing: a residential street runs along y = -8.
function town(country, tags, plan = [[0, 0], [11, 0], [11, 9], [0, 9]]) {
  const elements = [], node = ([x, y]) => { const id = elements.length + 1; elements.push({ type: "node", id, lat: degrees(y), lon: degrees(x) }); return id; };
  const ids = plan.map(node);
  elements.push({ type: "way", id: 900, nodes: [...ids, ids[0]], tags });
  elements.push({ type: "way", id: 901, nodes: [node([-20, -8]), node([40, -8])], tags: { highway: "residential" } });
  const scenery = importScenery({ elements }, { lat: 0, lon: 0 }, { country });
  scenery.road_data = { streets: [{ line: [[-20, -8], [40, -8]], tags: { highway: "residential" } }] };
  scenery.street = { country };
  return scenery;
}
const points = mesh => { const out = []; for (let i = 0; i < mesh.length; i += STRIDE) out.push([mesh[i], mesh[i + 1], mesh[i + 2]]); return out; };
const made = (scenery, details = true) => {
  const result = buildScenery(scenery, { details }), codes = new Set(), { front } = result.finish([]);
  for (const walls of [result.walls, front.walls]) for (let i = 0; i < walls.length; i += 8) if (walls[i + 3] > 0) codes.add(Math.floor(Math.round(walls[i + 5]) / 8));
  return { result, all: [...points(result.solids), ...points(front.solids)], codes };
};
const house = { building: "house", "building:levels": "2" };

test("a British house gets a pitched roof with its ridge along the street, chimneys and a front door", () => {
  const off = made(town("GB", house), false), on = made(town("GB", house));
  const top = mesh => Math.max(...mesh.map(p => p[2]));
  assert(top(on.all) > top(off.all) + 1.5, "roof and stacks stand over the two storeys");
  const ridge = on.all.filter(p => Math.abs(p[2] - (on.result.lightBuildings[0].height + 3.8)) < 0.5);
  assert(ridge.some(p => Math.abs(p[1] - 4.5) < 0.7), "the ridge runs along x, over the middle of the depth");
  assert(on.codes.has(GROUND.house), "a front door");
  assert(!off.codes.has(GROUND.house));
});

test("a mapped flat roof stays flat; an American flats block has a cornice on the street front only", () => {
  const flat = made(town("GB", { ...house, "roof:shape": "flat" }));
  assert(Math.max(...flat.all.map(p => p[2])) < flat.result.lightBuildings[0].height + 1.6, "nothing but stacks over it");
  const us = made(town("US", { building: "yes", "building:levels": "3" }));
  const eaves = us.result.lightBuildings[0].height;
  const out = us.all.filter(p => Math.abs(p[2] - eaves + 0.3) < 0.5 && (p[1] < -0.2 || p[1] > 9.2 || p[0] < -0.2 || p[0] > 11.2));
  assert(out.length && out.every(p => p[1] < 0), "over the street front, nowhere else");
  assert(us.codes.has(GROUND.house));
});

test("abroad there is no Taiwanese part: no shutter, arcade or sheet-metal", () => {
  for (const country of ["GB", "US"]) {
    const { codes, result } = made(town(country, { building: "retail", "building:levels": "3" }));
    assert(codes.has(GROUND.lobby) || codes.has(GROUND.shutter), "a shop front is glass with a room behind it, or closed");
    assert(!codes.has(GROUND.open));
    assert.equal(result.frontages.length, 0);
  }
});

test("nothing is put out before a front that stands on the footway", () => {
  const scenery = town("US", { building: "yes", "building:levels": "3" });
  scenery.sidewalks = [{ line: [[-20, -0.7], [40, -0.7]] }];
  const { all } = made(scenery);
  assert(!all.some(p => p[1] < -0.35 && p[1] > -2 && p[2] < 3 && p[0] > -1 && p[0] < 12), "no steps or bay on the walk");
});

test("abroad only a mapped name makes a sign, and no trade is made up", () => {
  const front = buildScenery(town("GB", { building: "retail", "building:levels": "3" }), { details: true }).fronts;
  const streets = [{ line: [[-20, -8], [40, -8]], tags: { highway: "residential" } }];
  const signs = shop => shopSigns({ country: "GB", fronts: front, shops: shop, streets, buildings: [] }).signs;
  assert.deepEqual(signs([]), []);
  assert.deepEqual(signs([{ id: 5, position: [5, 1], name: null, trade: "bakery" }]), []);
  const named = signs([{ id: 5, position: [5, 1], name: "Gail's", trade: "bakery" }]);
  assert.deepEqual(named.map(s => [s.kind, s.text, s.source]), [["fascia", "Gail's", "mapped"]]);
});

test("the storeys over a street front keep their windows", () => {
  const { result } = made(town("GB", house));
  let windows = 0;
  for (let i = 0; i < result.walls.length; i += 8) if (result.walls[i + 3] > 0 && result.solids[i / 8 * STRIDE + 2] > 4 && result.solids[i / 8 * STRIDE + 1] < 0.1) windows++;
  assert(windows >= 2, "wall data on the upper front");
});

test("a long American front has bay windows up its storeys and steps to its doors", () => {
  const { all } = made(town("US", { building: "yes", "building:levels": "3" }, [[0, 0], [60, 0], [60, 9], [0, 9]]));
  assert(all.some(p => Math.abs(p[1] + 0.6) < 0.06 && p[2] > 6), "bays stand out up to the top storey");
  assert(all.some(p => Math.abs(p[1] + 0.9) < 0.05 && p[2] < 1), "steps");
});

test("no bay window and no long flight of steps stands on a footway as wide as it is drawn", () => {
  // The path's middle is 1.6 m from the front: 2.5 m wide it reaches 0.35 m from the wall, 1.2 m wide a bay is clear of it.
  const out = (width, there) => { const scenery = town("US", { building: "yes", "building:levels": "3" }, [[0, 0], [60, 0], [60, 9], [0, 9]]);
    scenery.sidewalks = [{ line: [[-20, -1.6], [80, -1.6]], width }]; return made(scenery).all.some(there); };
  const bay = p => Math.abs(p[1] + 0.6) < 0.06 && p[2] > 6;
  assert.deepEqual([out(2.5, bay), out(1.2, bay)], [false, true]);
});

test("the fronts come in the frames after the walls, and until then no front shows a hole", () => {
  const { result } = made(town("GB", house));
  // Triangles of the front wall (y = 0) that reach the ground.
  const low = mesh => { const all = points(mesh); let n = 0; for (let i = 0; i < all.length; i += 3) { const t = all.slice(i, i + 3); if (t.every(p => Math.abs(p[1]) < 0.1) && t.some(p => p[2] < 1)) n++; } return n; };
  assert(low(result.holding.solids) >= 2, "a wall stands at the foot meanwhile");
  assert.equal(low(result.solids), 0, "the walls leave the ground storey to the front");
});

const layers = scenery => { const { result } = made(scenery), out = new Set(), { front } = result.finish([]);
  for (const walls of [result.walls, front.walls]) for (let i = 0; i < walls.length; i += 8) if (walls[i + 3] > 0) out.add(Math.round(walls[i + 4]));
  return out; };

test("a low American building is brick, light or dark, never the concrete photograph", () => {
  const seen = new Set();
  for (let id = 0; id < 30; id++) {
    const scenery = town("US", { building: "yes", "building:levels": "3" });
    scenery.buildings[0].id = id; scenery.buildings[0].variation = id / 30;
    for (const layer of layers(scenery)) seen.add(layer);
  }
  assert(seen.has(WALL_MATERIALS.indexOf("brick")) && seen.has(WALL_MATERIALS.indexOf("brick_dark")));
  assert(!seen.has(WALL_MATERIALS.indexOf("bare_concrete")) && !seen.has(WALL_MATERIALS.indexOf("stone")));
});

test("a building part keeps its mapped gable", () => {
  const scenery = town("GB", { "building:part": "yes", "building:levels": "2", "roof:shape": "gabled" });
  scenery.buildings[0].rank = 0;
  const off = made(scenery, false), on = made(scenery);
  const roof = mesh => mesh.filter(p => Math.abs(p[1] - 4.5) < 0.3 && p[2] > 6).length;
  assert(roof(off.all) > 0);
  assert(roof(on.all) > 0, "the ridge is still there");
});

test("terrace houses share their wall material and keep their own doors and curtains", () => {
  const two = town("GB", house);
  const other = { ...two.buildings[0], id: 901, variation: 0.91, footprint: two.buildings[0].footprint.map(([x, y]) => [x + 11, y]) };
  two.buildings[0].variation = 0.13;
  two.buildings.push(other);
  const { result } = made(two), { front } = result.finish([]), seeds = [new Set(), new Set()], walls = [new Set(), new Set()];
  for (const mesh of [result, front]) for (let v = 0; v * 8 < mesh.walls.length; v++) if (mesh.walls[v * 8 + 3] > 0) {
    const x = mesh.solids[v * STRIDE], k = x < 10 ? 0 : x > 12 ? 1 : null;
    if (k !== null && mesh.solids[v * STRIDE + 2] > 3.5) { seeds[k].add(mesh.walls[v * 8 + 6].toFixed(3)); walls[k].add(Math.round(mesh.walls[v * 8 + 4])); }
  }
  assert.notDeepEqual([...seeds[0]].sort(), [...seeds[1]].sort());
  assert.deepEqual([...walls[0]].sort(), [...walls[1]].sort());
});

test("a shop sign never hangs over house windows", () => {
  const { result } = made(town("GB", house));
  const signs = [{ kind: "fascia", center: [5.5, -0.1, 3], out: [0, -1], u: [1, 0], w: 3, h: 0.5, depth: 0.1, text: "Plain Barber" }];
  const { front } = result.finish(signs);
  let glazed = false;
  for (let i = 0; i < front.walls.length; i += 8) glazed ||= front.walls[i + 3] > 0 && Math.floor(Math.round(front.walls[i + 5]) / 8) === GROUND.glazing;
  assert(!glazed, "the shop has a room behind it");
  assert(vertices(result, front).some(v => v.ground === GROUND.lobby));
  assert.equal(result.fronts[0].ground, GROUND.glazing, "the sign is hung over a shop head, not over windows");
});

test("chimneys stand on houses, not on a great block or a glass front", () => {
  // A stack's pots are the only terracotta this red.
  const pots = (tags, plan) => { const { result } = made(town("GB", tags, plan)), { front } = result.finish([]);
    return [result.solids, front.solids].some(mesh => { for (let i = 0; i < mesh.length; i += STRIDE) if (Math.abs(mesh[i + 6] - 0.62) < 0.005 && Math.abs(mesh[i + 7] - 0.34) < 0.005) return true; return false; }); };
  assert(pots({ building: "yes", "building:levels": "3", "roof:shape": "flat" }));
  assert(!pots({ building: "yes", "building:levels": "3", "roof:shape": "flat" }, [[0, 0], [40, 0], [40, 30], [0, 30]]));
  assert(!pots({ building: "yes", "building:levels": "4", "building:material": "glass" }));
});

test("a roof goes on top of mapped storeys, and on a type's usual storeys", () => {
  const top = tags => Math.max(...made(town("GB", tags)).all.map(p => p[2]));
  assert(top({ building: "house", "building:levels": "2" }) > 9);
  assert.equal(town("GB", { building: "house" }).buildings[0].height, 6, "two storeys to the eaves where the map says nothing");
  assert(top({ building: "house" }) > 9 && top({ building: "house" }) < 11);
  assert(top({ building: "house", height: "7" }) < 8.4, "7 m with its roof, and a stack");
});

test("a small university house on the street has a front door", () => {
  assert(made(town("GB", { building: "university", "building:levels": "3" })).codes.has(GROUND.house));
});

// Every vertex that carries wall data: where it is and what is drawn there.
function vertices(result, front = result.finish([]).front) {
  const out = [];
  for (const mesh of [result, front]) for (let i = 0; i * 8 < mesh.walls.length; i++) {
    const [, , bayW, , layer, code, seed, facts] = mesh.walls.subarray(i * 8, i * 8 + 8);
    if (bayW > 0) out.push({ p: [mesh.solids[i * STRIDE], mesh.solids[i * STRIDE + 1], mesh.solids[i * STRIDE + 2]],
      colour: [mesh.solids[i * STRIDE + 6], mesh.solids[i * STRIDE + 7], mesh.solids[i * STRIDE + 8]],
      layer: Math.round(layer), ground: Math.floor(Math.round(code) / 8), code: Math.round(code), seed, tinted: facts >= 1024 });
  }
  return out;
}
const long = [[0, 0], [60, 0], [60, 9], [0, 9]];
const flats = { building: "apartments", "building:levels": "3" };

test("a large flat roof carries units, back from its edge; a small house's does not", () => {
  for (const [country, kind] of [["US", "apartments"], ["GB", "school"]]) {
    const { all, result } = made(town(country, { building: kind, "building:levels": "3" }, [[0, 0], [30, 0], [30, 20], [0, 20]]));
    const over = all.filter(p => p[2] > result.lightBuildings[0].height + 0.3);
    assert(over.length >= 30, `${country} ${kind}: something stands on the roof`);
    assert(over.every(p => p[0] > 1.5 && p[0] < 28.5 && p[1] > 1.5 && p[1] < 18.5), "set back from the edge");
  }
  const small = made(town("US", { building: "yes", "building:levels": "2", "roof:shape": "flat" }, [[0, 0], [9, 0], [9, 9], [0, 9]]));
  assert(!small.all.some(p => p[2] > small.result.lightBuildings[0].height + 0.3));
});

test("abroad a flat roof is marked for seams; in Taiwan it is not", () => {
  const codes = country => new Set(vertices(made(town(country, flats, long)).result).filter(v => v.layer === 31).map(v => v.code));
  assert.deepEqual([...codes("US")], [1]);
  assert.deepEqual([...codes("TW")], [0]);
});

test("one mapped shop glazes its own stretch of a long front only", () => {
  const scenery = town("US", flats, long);
  scenery.shops = [{ id: 5, position: [30, 1], name: null, trade: "bakery" }];
  const all = vertices(made(scenery).result), shop = all.filter(v => v.ground === GROUND.lobby);
  assert(shop.length && shop.every(v => v.p[0] > 18 && v.p[0] < 42), "the shop's own stretch");
  const doors = all.filter(v => v.ground === GROUND.house).map(v => v.p[0]);
  assert(Math.min(...doors) < 15 && Math.max(...doors) > 45, "homes to both sides");
});

test("a building mapped as retail is a shop front all along, glazed or shuttered", () => {
  const all = vertices(made(town("GB", { building: "retail", "building:levels": "3" }, long)).result);
  const shop = all.filter(v => v.ground === GROUND.lobby || v.ground === GROUND.shutter), x = shop.map(v => v.p[0]);
  assert(Math.min(...x) < 1 && Math.max(...x) > 59);
  assert(!all.some(v => v.ground === GROUND.house || v.ground === GROUND.glazing));
});

test("a long brick front is split into units of different tone, with a pier between", () => {
  for (const country of ["GB", "US"]) {
    const scenery = town(country, flats, long);
    const { result, all } = made(scenery), upper = vertices(result).filter(v => Math.abs(v.p[1]) < 0.08 && v.p[2] > 4 && v.p[0] > 1 && v.p[0] < 59);
    assert(upper.every(v => v.tinted), "brick takes the unit's colour");
    const painted = vertices(made(town(country, { ...flats, "building:colour": "#884422" }, long)).result).filter(v => Math.abs(v.p[1]) < 0.08 && v.p[2] > 4 && v.p[0] > 1 && v.p[0] < 59);
    assert.equal(new Set(painted.map(v => v.colour.map(c => c.toFixed(3)).join())).size, 1, "a mapped colour stays one");
    assert(new Set(upper.map(v => v.colour.map(c => c.toFixed(3)).join())).size >= 3, `${country}: more than one tone`);
    assert(all.some(p => p[1] < -0.04 && p[1] > -0.1 && p[2] > 8 && p[0] > 3 && p[0] < 57), "a pier");
  }
});

test("most American brick is the lighter red-orange; dark brick is the lesser share", () => {
  let dark = 0, all = 0;
  for (let k = 0; k < 120; k++) {
    const scenery = town("US", { building: "yes", "building:levels": "3" });
    scenery.buildings[0].variation = k / 120;
    const layer = vertices(made(scenery).result).find(v => v.p[2] > 4).layer;
    all++; if (layer === WALL_MATERIALS.indexOf("brick_dark")) dark++;
  }
  assert(dark / all > 0.1 && dark / all < 0.35, `${dark} of ${all}`);
});

test("every brick face of one building takes the same colour source, and only the street side has piers", () => {
  const scenery = town("US", { building: "yes", "building:levels": "3", "building:material": "brick" }, [[0, 0], [8, 0], [8, 25], [0, 25]]);
  const { result, all } = made(scenery);
  assert(vertices(result).filter(v => v.layer === WALL_MATERIALS.indexOf("brick")).every(v => v.tinted));
  const side = town("US", flats, [[0, 0], [60, 0], [60, 25], [0, 25]]), out = made(side).all;
  assert(out.some(p => p[1] < -0.04 && p[1] > -0.1 && p[2] > 8 && p[0] > 3 && p[0] < 57), "piers on the street");
  assert(!out.some(p => p[1] > 25.04 && p[1] < 25.1 && p[2] > 8), "none behind");
});

test("a low flat roof carries units too; a canopy does not", () => {
  const plan = [[0, 0], [30, 0], [30, 20], [0, 20]];
  const over = tags => { const { all, result } = made(town("US", tags, plan)); return all.filter(p => p[2] > result.lightBuildings[0].height + 0.3).length; };
  assert(over({ building: "retail", "building:levels": "1" }) >= 30);
  assert.equal(over({ building: "roof", "building:levels": "1" }), 0);
});

// CIE L*, chroma and hue of an sRGB colour.
function lch([r, g, b]) {
  const [R, G, B] = [r, g, b].map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), y = f(0.2126 * R + 0.7152 * G + 0.0722 * B), z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, Math.hypot(500 * (x - y), 200 * (y - z)), Math.atan2(200 * (y - z), 500 * (x - y)) * 180 / Math.PI];
}

test("a town's brick is a spread of muted browns, buff, dark red and orange, not one red", () => {
  for (const country of ["US", "GB"]) {
    const seen = new Map();
    for (let k = 0; k < 80; k++) {
      const scenery = town(country, { building: "yes", "building:levels": "3", "building:material": "brick" });
      scenery.buildings[0].variation = k / 80;
      const colour = vertices(made(scenery).result).find(v => v.p[2] > 4 && (v.layer === WALL_MATERIALS.indexOf("brick") || v.layer === WALL_MATERIALS.indexOf("brick_dark"))).colour;
      seen.set(colour.map(c => c.toFixed(3)).join(), lch(colour));
    }
    const all = [...seen.values()], range = i => Math.max(...all.map(c => c[i])) - Math.min(...all.map(c => c[i]));
    assert(all.length >= 4, `${country}: ${all.length} bricks`);
    assert(all.every(c => c[1] < 28), `${country}: none vivid`);
    assert(range(2) >= 25, `${country}: hues from dark red to buff`);
    assert(range(0) >= 15, `${country}: dark to light`);
  }
});

test("shop rooms abroad are marked, each bay with its own seed", () => {
  const shop = vertices(made(town("US", { building: "retail", "building:levels": "3" }, long)).result).filter(v => v.ground === GROUND.lobby);
  assert(shop.every(v => v.code % 8 === 7));
  assert(new Set(shop.map(v => v.seed.toFixed(4))).size > 8);
});
