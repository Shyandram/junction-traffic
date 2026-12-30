import assert from "node:assert/strict";
import test from "node:test";

import { buildScenery as importScenery } from "../scenery/osm-scenery.js";
import { STRIDE } from "./geometry.js";
import { buildScenery } from "./scenery.js";
import { shopLook, signed } from "./building-grounds.js";
import { SHADE_ANGLES, glowGrid, glowSteps, lit, shadeRow, shopSources, wallIndex } from "./lamp-shade.js";
import { GROUND } from "./wall-looks.js";
import { openingTop, shopSignSteps, shopSigns } from "../scenery/shop-signs.js";

const building = (facts = {}) => ({ id: 1, footprint: [[0, 0], [12, 0], [12, 14], [0, 14]], height: 13.4, levels: 4, kind: "yes", variation: 0.3, ...facts });
const town = (b, country = "TW") => ({ buildings: [b], street: { country, things: [] }, road_data: { streets: [{ line: [[-60, -8], [60, -8]], tags: { highway: "primary" } }] } });
const points = data => Array.from({ length: data.solids.length / STRIDE }, (_, i) => [...data.solids.slice(i * STRIDE, i * STRIDE + 3)]);
// Everything drawn: the walls, then the ground floors and parts made once the signs are placed.
const drawn = (scenery, options, signs = []) => {
  const data = buildScenery(scenery, options), done = data.finish(signs);
  const made = done.detail.map(chunk => chunk.make());
  return { ...data, all: [...points(data), ...points(done.front)], done, parts: made.flatMap(points) };
};

test("with the details off a building is drawn exactly as before; outside Taiwan, Britain and America it has the same shape and plain walls", () => {
  const plain = buildScenery(town(building())), off = buildScenery(town(building()), { details: false });
  assert.deepEqual(off.solids, plain.solids);
  assert.deepEqual(off.walls, plain.walls);
  const other = buildScenery(town(building(), "other"), { details: true }), place = mesh => mesh.filter((_, i) => i % STRIDE < 3);
  assert.deepEqual(place(other.solids), place(plain.solids));
  assert.deepEqual(plain.frontages, []);
});

test("a Taiwanese shop street's ground floor stands back under the storeys above, with nothing outside the outline", () => {
  const data = drawn(town(building()), { details: true }), all = data.all;
  assert(all.every(([x, y]) => x > -0.07 && x < 12.07 && y > -0.07 && y < 14.07));
  assert(all.some(([, y, z]) => Math.abs(y - 3.5) < 0.1 && z < 0.2), "the set-back front reaches the ground");
  assert(all.some(([, y, z]) => y < 0.1 && z > 13), "the storeys above stay on the street line");
  const [front] = data.frontages;
  assert.equal(front.ground, "arcade");
  assert(front.clear >= 3 && front.recess === 3.5 && front.inferred);
  // Between the columns and the set-back front there is only floor and ceiling.
  assert(!all.some(([x, y, z]) => x > 1.5 && x < 3 && y > 0.8 && y < 3.3 && z > 0.3 && z < front.clear - 0.1));
});

test("an untagged height grows so that the arcade has its clear height; a measured one is kept", () => {
  const top = facts => buildScenery(town(building(facts)), { details: true }).lightBuildings[0].height; // the walls, not what stands on the roof
  assert(Math.abs(top({ height: 9, levels: 3 }) - 10.9) < 1e-4);
  assert.equal(top({ height: 9, levels: 3, measured: true }), 9);
});

test("the import says which heights were measured", () => {
  const nodes = [[0, 0], [0, 1e-4], [1e-4, 1e-4]].map(([lat, lon], i) => ({ type: "node", id: i + 1, lat, lon }));
  const way = (id, tags) => ({ type: "way", id, nodes: [1, 2, 3, 1], tags });
  const { buildings } = importScenery({ elements: [...nodes, way(9, { building: "yes", height: "12" }), way(10, { building: "yes", "building:levels": "3" })] }, { lat: 0, lon: 0 });
  assert.deepEqual(buildings.map(b => b.measured), [true, undefined]);
});

test("balconies, cages, canopies and units stand on street fronts only, above the walk, no farther than 0.8 m out", () => {
  const data = drawn(town(building()), { details: true }), parts = data.parts;
  assert(parts.length > 100);
  assert(parts.every(([x, y, z]) => y > -0.8 && y < 0.07 && x > -0.01 && x < 12.01 && z > 3), "the south front only"); // (drawn a few cm inside its outline)
  assert(data.done.detail.every(chunk => chunk.radius > 0));
  assert.equal(drawn(town(building())).done.detail.length, 0);
  // Nothing stands out over a carriageway or by a signal post.
  assert.equal(drawn(town(building()), { details: true, onRoad: (x, y) => y < 0 }).parts.length, 0);
  assert.equal(drawn(town(building()), { details: true, posts: [[6, -2, 0]] }).parts.length, 0);
});

test("over a shop front the wall is left free for its signboard, up to 0.7 m above the ground storey", () => {
  const data = drawn(town(building()), { details: true }), [front] = data.frontages;
  assert(data.parts.every(p => p[2] >= front.floorH + 0.7));
});

// The shop use of each frontage of the south front: the wall look's ground code by where the frontage starts.
const groundsAt = front => {
  const out = new Map();
  for (let i = 0; i < front.solids.length / STRIDE; i++) if (front.solids[i * STRIDE + 2] < 5) out.set(Math.round(front.solids[i * STRIDE] * 10) / 10, Math.floor(front.walls[i * 8 + 5] / 8));
  return out;
};

test("the floor under a shop sign is an open shop; a shop street's other frontages are shutters or doors", () => {
  const sign = { kind: "fascia", center: [2, -0.1, 3.5], out: [0, -1], w: 3, source: "inferred" };
  const data = buildScenery(town(building({ footprint: [[0, 0], [13.5, 0], [13.5, 14], [0, 14]] })), { details: true });
  const bare = groundsAt(data.finish([]).front), hung = groundsAt(data.finish([sign]).front);
  assert([...bare.values()].every(code => code === GROUND.shutter || code === GROUND.door), "no house windows");
  assert.equal(hung.get(0), GROUND.open);
  assert([...hung].filter(([x]) => x > 4.6).every(([, code]) => code !== GROUND.open), "only under the sign");
  const [front] = data.fronts;
  assert.equal(openingTop(front), data.frontages[0].clear, "signs hang from the arcade's ceiling up");
});

test("shop signs placed on an inferred front each have an open shop under them", () => {
  const scenery = town(building({ footprint: [[0, 0], [30, 0], [30, 14], [0, 14]], kind: "retail" }));
  const data = buildScenery(scenery, { details: true });
  const { signs } = shopSigns({ country: "TW", fronts: data.fronts, streets: scenery.road_data.streets, buildings: scenery.buildings });
  assert(signs.length);
  const { front } = data.finish(signs);
  assert(signs.filter(s => s.kind === "fascia").every(s => signed([s], data.fronts[0].faces[0], s.center[0] - 0.5, s.center[0] + 0.5)));
  assert([...groundsAt(front).values()].includes(GROUND.open));
});

const codes = front => new Set(Array.from({ length: front.solids.length / STRIDE }, (_, i) => i).filter(i => front.solids[i * STRIDE + 2] < 5).map(i => Math.floor(front.walls[i * 8 + 5] / 8)));

test("a sign on a wall with no inferred front still gets an open shop under it", () => {
  const data = buildScenery(town(building()), { details: true });
  const sign = { kind: "fascia", center: [6, 14.1, 3.5], out: [0, 1], w: 3, source: "mapped" }; // the back, no street
  const { front } = data.finish([sign]);
  const at = Array.from({ length: front.solids.length / STRIDE }, (_, i) => i)
    .filter(i => front.solids[i * STRIDE + 1] > 13.9 && Math.floor(front.walls[i * 8 + 5] / 8) === GROUND.open);
  assert(at.length >= 6);
  assert(Math.max(...at.map(i => front.solids[i * STRIDE + 2])) <= sign.center[2] + 0.01);
  assert(at.every(i => front.solids[i * STRIDE + 1] > data.fronts[0].faces[0].a[1] + 13.9), "just in front of the wall");
});

test("an office front without signs stays glazed, not shuttered", () => {
  const data = buildScenery(town(building({ kind: "office" })), { details: true });
  const found = codes(data.finish([]).front);
  assert(found.has(GROUND.lobby) && !found.has(GROUND.shutter), [...found].join());
});

test("light reaches under an arcade and through a way into a house; the walls behind still stop it", () => {
  const data = buildScenery(town(building()), { details: true }), [house] = data.lightBuildings;
  const [front] = data.frontages;
  assert(front.recess > 3, "an arcade");
  const row = shadeRow([6, -5], data.lightBuildings), ahead = SHADE_ANGLES / 4 * 4; // looking north
  assert(Math.abs(row[ahead] - (5 + front.recess)) < 0.15, `first wall at the set-back front, not ${row[ahead]}`);
  assert(lit(row, [6, -5, 7], [6, 2, 0.15]), "the pavement under the arcade");
  assert(!lit(row, [6, -5, 7], [6, 20, 0.15]), "not behind the house");
  const through = wallIndex([{ ...house, openings: [{ line: [[6, -3], [6, 20]], half: 2 }] }]);
  assert(shadeRow([6, -5], null, 0, through)[ahead] > 1000, "open along the way through");
});

test("a lit shop front throws its own light from where it stands; a shutter throws none", () => {
  const sign = { kind: "fascia", center: [2, -0.1, 3.5], out: [0, -1], w: 3, lit: true, bg: "#ff0000", source: "inferred" };
  const data = buildScenery(town(building()), { details: true }), { lights } = data.finish([sign]);
  assert.equal(lights.length, 1, "only the open shop, not the shutters beside it");
  assert(lights[0].y > 3, "at the set-back front");
  const [light, box] = shopSources([sign], lights);
  assert.equal(light.y, lights[0].y);
  assert(box.colour[1] < light.colour[1] / 3, "the sign box is weak");
  assert.equal(shopSources([sign], []).length, 1);
  assert.equal(buildScenery(town(building())).finish([sign]).lights, null, "without inferred fronts the signs stand for the shops");
});

test("no flat sign is a thin strip", () => {
  const scenery = town(building({ footprint: [[0, 0], [30, 0], [30, 14], [0, 14]], kind: "retail" }));
  const { signs } = shopSigns({ country: "TW", fronts: buildScenery(scenery, { details: true }).fronts, streets: scenery.road_data.streets, buildings: scenery.buildings });
  assert(signs.filter(s => s.kind === "fascia").every(s => s.h >= 0.7));
});

test("until the signs are placed every inferred front shows closed shutters, never a hole", () => {
  const data = buildScenery(town(building()), { details: true }), { holding } = data;
  assert(data.frontages.length);
  assert.equal(holding.solids.length / STRIDE, data.frontages.length * 6);
  assert.deepEqual([...codes(holding)], [GROUND.shutter]);
  assert.equal(buildScenery(town(building())).holding.solids.length, 0);
});

test("made a piece at a time, signs, ground floors and shop light come out the same", () => {
  const scenery = town(building({ footprint: [[0, 0], [30, 0], [30, 14], [0, 14]], kind: "retail" }));
  const data = buildScenery(scenery, { details: true });
  const input = { country: "TW", fronts: data.fronts, streets: scenery.road_data.streets, buildings: scenery.buildings };
  let pieces = 0;
  const run = steps => { let step = steps.next(); while (!step.done) { pieces++; step = steps.next(); } return step.value; };
  const { signs } = run(shopSignSteps(input));
  assert.deepEqual(signs, shopSigns(input).signs);
  const stepped = run(data.finishSteps(signs)), whole = data.finish(signs);
  assert.deepEqual(stepped.front.solids, whole.front.solids);
  assert.deepEqual(stepped.lights, whole.lights);
  assert.deepEqual(run(glowSteps(shopSources(signs, whole.lights), data.lightBuildings)).data, glowGrid(shopSources(signs, whole.lights), data.lightBuildings).data);
  assert(pieces > signs.length);
});

test("the shop's inside follows its trade: food has tables, services a counter, goods shelves", () => {
  assert.equal(shopLook("牛肉麵店"), 1);
  for (const name of ["阿明機車行", "永大汽車", "輪胎行", "捷安特腳踏車"]) assert.equal(shopLook(name), 2, `${name}: a counter, not shelves of goods`);
  assert.equal(shopLook("美髮"), 2);
  assert.equal(shopLook("五金行"), 0);
  const sign = text => ({ kind: "fascia", center: [2, -0.1, 3.5], out: [0, -1], w: 3, text, source: "inferred" });
  const data = buildScenery(town(building()), { details: true });
  const seeds = text => {
    const { front } = data.finish([sign(text)]);
    return Array.from({ length: front.solids.length / STRIDE }, (_, i) => i).filter(i => Math.floor(front.walls[i * 8 + 5] / 8) === GROUND.open).map(i => Math.floor(front.walls[i * 8 + 6] * 3));
  };
  assert(seeds("便當").every(look => look === 1) && seeds("便當").length);
  assert(seeds("超商").every(look => look === 0));
});

test("each house keeps its own tiles down to the ground: front, columns and balconies", () => {
  const data = buildScenery(town(building({ footprint: [[0, 0], [30, 0], [30, 14], [0, 14]] })), { details: true });
  const { front } = data.finish([]);
  const tones = (buffer, keep) => new Set(Array.from({ length: buffer.length / STRIDE }, (_, i) => i).filter(i => keep(buffer.subarray(i * STRIDE, i * STRIDE + 3)))
    .map(i => [...buffer.subarray(i * STRIDE + 6, i * STRIDE + 9)].map(v => v.toFixed(3)).join()));
  assert(tones(front.solids, ([, y]) => y > 3).size >= 3, "the set-back front");
  assert(tones(data.solids, ([, y, z]) => y > 0.1 && y < 0.8 && z > 0.5 && z < 3.5).size >= 3, "the columns");
});

test("a sign out over the corner of an arcade opens the last wall before it", () => {
  const scenery = town(building({ footprint: [[0, 0], [30, 0], [30, 14], [0, 14]], kind: "retail" }));
  scenery.road_data.streets.push({ line: [[36, -20], [36, 40]], tags: { highway: "primary" } });
  const data = buildScenery(scenery, { details: true });
  const { front } = data.finish([{ kind: "fascia", center: [28, -0.1, 3.5], out: [0, -1], w: 3, text: "超商", source: "inferred" }]);
  assert([...codes(front)].includes(GROUND.open));
});

test("rooms are traced only behind inferred shops and lobbies, never behind a mapped or a foreign glazed front", () => {
  const british = town(building({ kind: "retail" }));
  british.street.country = "GB";
  for (const scenery of [british, town(building({ kind: "retail" }))]) {
    const data = buildScenery(scenery, scenery === british ? { details: true } : {});
    const ground = Array.from({ length: data.solids.length / STRIDE }, (_, i) => Math.floor(data.walls[i * 8 + 5] / 8));
    assert(!ground.includes(GROUND.lobby) && !ground.includes(GROUND.open));
  }
});

test("what stands on the roofs is made after the walls, and a small-part chunk a wall at a time", () => {
  const data = buildScenery(town(building()), { details: true }), bare = buildScenery(town(building()));
  const top = buffer => Math.max(...points({ solids: buffer }).map(p => p[2]));
  assert(top(data.solids) <= data.lightBuildings[0].height + 0.01, "no roof parts in the first step");
  const { front, detail } = data.finish([]);
  assert(top(front.solids) > data.lightBuildings[0].height + 1);
  assert(top(bare.finish([]).front.solids.length ? bare.finish([]).front.solids : new Float32Array(STRIDE)) === 0);
  const steps = detail[0].steps();
  let pieces = 0, step = steps.next();
  while (!step.done) { pieces++; step = steps.next(); }
  assert(pieces >= 1);
  assert.deepEqual(step.value.solids, detail[0].make().solids);
});
