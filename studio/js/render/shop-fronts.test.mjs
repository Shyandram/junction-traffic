// Shopfronts and large walls of mapped buildings (scenery.js, building-abroad.js, wall-textures.js).
import assert from "node:assert/strict";
import test from "node:test";

import { buildScenery as importScenery } from "../scenery/osm-scenery.js";
import { shopLook } from "./building-grounds.js";
import { MATERIAL, STRIDE } from "./geometry.js";
import { buildScenery } from "./scenery.js";
import { SCHEME, SCHEME_STEP, addDownpipes, wallScheme } from "./wall-scheme.js";
import { BLINDS, BLIND_SHARE, DARK_KEYS, GROUND, SHOP_LOOKS, STONE_BASE, hex } from "./wall-looks.js";
import { WALL_GLSL } from "./wall-textures.js";

const building = (facts = {}) => ({ id: 1, footprint: [[0, 0], [12, 0], [12, 14], [0, 14]], height: 7.4, levels: 2, kind: "retail", variation: 0.3, ...facts });
const town = (buildings, country = "GB", more = {}) => ({ buildings, street: { country, things: [] },
  road_data: { streets: [{ line: [[-60, -8], [60, -8]], tags: { highway: "primary" } }] }, ...more });
// The paints of the boards over British and American shop windows (building-abroad.js).
const FASCIA = ["#1f3a33", "#22304a", "#5b1f22", "#26262a", "#d8d2c4", "#3d4a2a"].map(hex);
// Every vertex that is drawn: the walls, then what is made once the signs are placed.
function vertices(scenery, options = { details: true }, signs = []) {
  const data = buildScenery(scenery, options), done = data.finish(signs);
  const meshes = [data.solids, done.front.solids, ...done.detail.map(chunk => chunk.make().solids)];
  return meshes.flatMap(mesh => Array.from({ length: mesh.length / STRIDE }, (_, i) => {
    const v = mesh.subarray(i * STRIDE, (i + 1) * STRIDE), length = Math.hypot(v[3], v[4], v[5]);
    return { x: v[0], y: v[1], z: v[2], material: Math.floor(length - 1 + 0.001), rgb: [v[6], v[7], v[8]] };
  }));
}

test("no green or blue face is drawn with stone or concrete grain, and a British shop's board is smooth paint", () => {
  for (let k = 0; k < 8; k++) {
    const all = vertices(town([building({ id: k + 1, variation: k / 8 })])), grainy = all.filter(v => v.material === MATERIAL.concrete);
    assert(grainy.every(({ rgb: [r, g, b] }) => g <= r + 0.031 && b <= r + 0.031), `building ${k}`);
    const board = all.filter(v => FASCIA.some(tone => tone.every((c, i) => Math.abs(c - v.rgb[i]) < 1e-3)));
    assert(board.length > 0 && board.every(v => v.material === MATERIAL.generic), `board of building ${k}`);
  }
});

test("a painted hoarding is smooth and a concrete wall keeps its grain", () => {
  const panel = vertices({ street: { country: "GB", things: [] }, barriers: [{ kind: "hoarding", line: [[0, 0], [8, 0]] }, { kind: "wall", line: [[0, 4], [8, 4]] }] }, {});
  const board = panel.filter(v => v.y < 1 && v.z > 2.3 && v.rgb[2] > v.rgb[0] + 0.1);
  assert(board.length > 0 && board.every(v => v.material !== MATERIAL.concrete));
  assert(panel.some(v => v.y > 3 && v.material === MATERIAL.concrete));
});

// The ground storey of each shop on a British street: the looks its room faces carry, or null where it is shuttered.
function rooms(scenery, signs = []) {
  const data = buildScenery(scenery, { details: true }), done = data.finish(signs), found = [];
  for (const mesh of [done.front, ...done.detail.map(chunk => chunk.make())]) for (let i = 0; i < mesh.solids.length / STRIDE; i++) {
    const [seed, facts] = [mesh.walls[i * 8 + 6], mesh.walls[i * 8 + 5]], ground = Math.floor(facts / 8 + 1e-4);
    if (facts % 8 === 7 && (ground === GROUND.lobby || ground === GROUND.shutter)) found.push({ x: mesh.solids[i * STRIDE], y: mesh.solids[i * STRIDE + 1], look: ground === GROUND.shutter ? null : Math.floor(seed * SHOP_LOOKS),
      key: ground === GROUND.shutter ? null : Math.floor(((seed * SHOP_LOOKS) % 1 - 0.02) / 0.96 * 16) });
  }
  return found;
}

test("a mapped shop's room is its trade's, unnamed ones differ by a fixed draw, and some are shuttered", () => {
  for (const [trade, look] of [["restaurant", 1], ["bank", 2], ["clothes", 3], ["convenience", 0]]) {
    const found = rooms(town([building()], "GB", { shops: [{ id: 9, position: [6, 1], name: null, trade, level: null }] }));
    assert(found.length > 0 && found.every(room => room.look === look), `${trade}: ${found.map(r => r.look)}`);
  }
  assert(rooms(town([building()], "GB", { vacant: [{ id: 9, position: [6, 1], name: null, trade: "vacant" }] })).every(room => room.look === null));
  const narrow = k => building({ id: k + 1, variation: k / 60, footprint: [[0, 0], [8, 0], [8, 14], [0, 14]] });
  const many = Array.from({ length: 60 }, (_, k) => new Set(rooms(town([narrow(k)])).map(r => r.look)));
  assert(many.every(looks => looks.size === 1), "one shop, one room, however many bays");
  assert.deepEqual(new Set(many.map(looks => [...looks][0])), new Set([0, 1, 2, 3, null]));
  assert.deepEqual(rooms(town([building()])), rooms(town([building()])));
});

test("the map's trade comes before the words on a sign", () => {
  assert.equal(shopLook("", "cafe"), 1);
  assert.equal(shopLook("Smith & Sons", "optician"), 2);
  assert.equal(shopLook("五金行", null), 0);
  assert.equal(shopLook("時尚服飾"), 3);
});

test("shops the map calls vacant hang no sign and are kept apart", () => {
  const nodes = [[1e-5, 0, "vacant"], [0, 1e-5, "books"]].map(([lat, lon, shop], i) => ({ type: "node", id: i + 1, lat, lon, tags: { shop, name: "X" } }));
  const scenery = importScenery({ elements: nodes }, { lat: 0, lon: 0 });
  assert.deepEqual([scenery.shops.map(s => s.trade), scenery.vacant.map(s => s.trade)], [["books"], ["vacant"]]);
});

// The schemes on the upper walls of one building: the fourth look number's part from SCHEME_STEP up.
function schemes(scenery) {
  const data = buildScenery(scenery, { details: true }), found = new Set();
  for (let i = 0; i < data.solids.length / STRIDE; i++) if (data.walls[i * 8 + 2] > 1.5 && data.solids[i * STRIDE + 2] > 7) found.add(Math.floor(data.walls[i * 8 + 7] / SCHEME_STEP));
  return [...found];
}

test("large British and American walls are composed differently from building to building, one scheme to a building", () => {
  const block = (k, country) => town([building({ id: k + 1, variation: k / 40, kind: "office", levels: 4, height: 13.4, material: "brick" })], country);
  for (const country of ["GB", "US"]) {
    const all = Array.from({ length: 40 }, (_, k) => schemes(block(k, country)));
    assert(all.every(found => found.length === 1 && found[0] > 0), `${country}: ${JSON.stringify(all.slice(0, 5))}`);
    assert(new Set(all.map(found => found[0])).size > 10);
    assert.deepEqual(schemes(block(3, country)), schemes(block(3, country)));
  }
  assert.deepEqual(schemes(block(3, "TW")), [0]);
  assert.deepEqual(schemes(town([building({ kind: "house", levels: 2 })])), [0]);
});

test("of the house types only the large blocks are composed, and keep their own bands", () => {
  const look = { layer: 0, seed: 0.3 };
  for (let k = 0; k < 40; k++) {
    const scheme = wallScheme("US", { kind: "retail", house: "us_block" }, { ...look, seed: k / 40 }, 2, {});
    assert(scheme > 0 && !(scheme & (SCHEME.courses | SCHEME.attic)), String(scheme));
  }
  assert.equal(wallScheme("GB", { kind: "house", house: "gb_victorian" }, look, 3, {}), 0);
  assert.equal(wallScheme("US", { kind: "yes", house: "us_frame" }, look, 3, {}), 0);
});

test("some unnamed shops on an open pavement have an awning, never one whose shop has a name's sign", () => {
  const stands = found => found.filter(v => v.y < -0.6 && v.y > -0.85 && v.z > 1.5 && v.z < 3).length > 0;
  const narrow = k => building({ id: k + 1, variation: k / 40, footprint: [[0, 0], [8, 0], [8, 14], [0, 14]] });
  const open = Array.from({ length: 40 }, (_, k) => stands(vertices(town([narrow(k)]))));
  assert(open.some(Boolean) && !open.every(Boolean), `${open.filter(Boolean).length} of 40`);
  const sign = { kind: "fascia", center: [4, -0.1, 3], out: [0, -1], u: [1, 0], w: 6, h: 0.6, depth: 0.12, text: "X" };
  assert(Array.from({ length: 40 }, (_, k) => k).every(k => !stands(vertices(town([narrow(k)]), { details: true }, [sign]))));
});

test("a shop the map puts there or that has a sign never has its lights off, and its bays share one sixteenth", () => {
  const keys = (k, shops) => new Set(rooms(town([building({ id: k + 1, variation: k / 60, footprint: [[0, 0], [8, 0], [8, 14], [0, 14]] })], "GB", { shops }))
    .filter(room => room.key !== null).map(room => room.key));
  const all = Array.from({ length: 60 }, (_, k) => keys(k, []));
  assert(all.every(found => found.size <= 1) && all.some(found => [...found][0] < DARK_KEYS));
  for (let k = 0; k < 60; k++) { // the front the mapped shop is on
    const front = rooms(town([building({ id: k + 1, variation: k / 60, footprint: [[0, 0], [8, 0], [8, 14], [0, 14]] })], "GB", { shops: [2, 6].map(x => ({ id: x, position: [x, 1], name: null, trade: "cafe", level: null })) }))
      .filter(room => room.key !== null && Math.abs(room.y) < 0.3 && room.x > 0.5 && room.x < 7.5);
    assert(front.length > 0 && front.every(room => room.key >= DARK_KEYS), `${k}: ${front.map(room => room.key)}`);
  }
});

test("rainwater pipes stand where two window bays meet", () => {
  const made = [], w = { quad: (...p) => made.push(p[0][0]) };
  addDownpipes(w, [0, 0], [30, 0], 0, 9, () => false, { from: 1, total: 31 }, 2.4);
  const wide = 31 / 13;
  assert(made.length > 0 && made.every(x => Math.abs((x + 1) / wide - Math.round((x + 1) / wide)) * wide < 0.06));
});

test("a stall riser leaves a doorway", () => {
  let seen = 0;
  for (let k = 0; k < 30; k++) {
    const low = vertices(town([building({ id: k + 1, variation: k / 30, footprint: [[0, 0], [8, 0], [8, 14], [0, 14]] })]))
      .filter(v => Math.abs(v.y) < 0.06 && v.z < 0.6);
    const at = low.find(v => v.z > 0.29)?.y; // a riser stands just proud of the wall
    const spans = low.filter(v => Math.abs(v.y - at) < 0.002).map(v => v.x);
    if (!spans.length) continue;
    seen++;
    const quads = []; // two triangles to a quad
    for (let i = 0; i < spans.length; i += 6) quads.push([Math.min(...spans.slice(i, i + 6)), Math.max(...spans.slice(i, i + 6))]);
    quads.sort((a, b) => a[0] - b[0]);
    assert(quads.slice(1).some((q, i) => q[0] - quads[i][1] > 0.9), `building ${k}: ${JSON.stringify(quads)}`);
  }
  assert(seen > 3, String(seen));
});

// What the wall shader draws cannot be run here: these look at its source and at the colours it is given.
test("blinds are muted cloth behind few shops, and the stone of a ground storey is a warm mid tone", () => {
  assert(BLIND_SHARE <= 0.15 && BLINDS.every(tone => Math.max(...tone) - Math.min(...tone) <= 0.16));
  assert(BLINDS.every(tone => WALL_GLSL.includes(`vec3(${tone.join(", ")})`)));
  const [r, g, b] = STONE_BASE;
  assert(r > g && g > b && r < 0.3 && WALL_GLSL.includes(`vec3(${STONE_BASE.join(", ")})`));
});

test("tables stand with chairs, nothing is written on a menu board, and a service door is one plain leaf", () => {
  assert(WALL_GLSL.includes("float boxHit(") && WALL_GLSL.includes("to each chair"));
  assert(!WALL_GLSL.includes("Lines of writing"));
  assert(WALL_GLSL.includes("else if (service)") && WALL_GLSL.includes("floor(cell.x) == 1.0 + 3.0 * every"));
});
