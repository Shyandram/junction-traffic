// The buildings of a Japanese city centre: fronts, sign columns, roof plant, subway entrances, the two landmarks and the hail cab.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { countryData } from "../countries/index.js";
import { attachLandmarks, landmarkWords } from "../scenery/landmarks.js";
import { buildScenery as readScenery } from "../scenery/osm-scenery.js";
import { stationEntrances } from "../scenery/city-model.js";
import { shopSigns, wallFront } from "../scenery/shop-signs.js";
import { LIMITS, floorsOf } from "../scenery/sign-columns.js";
import { fleet } from "./fleet/catalogue.js";
import { CITY, CITY_BASE, cityLook } from "./city-fronts.js";
import { pickMesh } from "./mesh-assets.js";
import { buildScenery as draw } from "./scenery.js";
import { paintShop, shopSpec } from "./shop-sign-layer.js";
import { wallRuns } from "./wall-looks.js";

const box = (id, x0, y0, x1, y1, more = {}) => ({ id, footprint: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], height: 24, min_height: 0, levels: 7, kind: "commercial", variation: (id * 0.37) % 1, ...more });
const street = { id: 1, line: [[-100, 0], [100, 0]], tags: { highway: "primary" } };
// A closed row on the north side of a street.
const row = () => Array.from({ length: 10 }, (_, i) => box(i + 1, -60 + 12 * i, 8, -48 + 12 * i, 24));
const place = (country, buildings) => ({ buildings, street: { country }, road_data: { streets: [street] } });
// The wall data of every wall vertex: { x, y, layer, opening, ground }.
const walls = drawn => Array.from({ length: drawn.walls.length / 8 }, (_, i) => ({ x: drawn.solids[i * 10], y: drawn.solids[i * 10 + 1], z: drawn.solids[i * 10 + 2], layer: drawn.walls[i * 8 + 4], opening: drawn.walls[i * 8 + 5] % 8, ground: Math.floor(drawn.walls[i * 8 + 5] / 8), facts: drawn.walls[i * 8 + 7] }));

test("only Japan has the city fronts and the sign columns", () => {
  assert.deepEqual([countryData("JP").wallRegion, countryData("JP").shopSigns], [4, "columns"]);
  for (const country of ["TW", "GB", "US", null]) {
    assert.notEqual(countryData(country).wallRegion, 4);
    assert.ok(!walls(draw(place(country, row()), { details: true })).some(v => v.layer >= CITY_BASE), `${country}`);
  }
});

test("a row in a city centre: shops at the street, several kinds of front, plain walls between neighbours", () => {
  const seen = walls(draw(place("JP", row()), { details: true })).filter(v => v.layer >= CITY_BASE), kinds = new Set(seen.map(v => v.layer - CITY_BASE));
  assert.ok(kinds.size >= 4, `kinds ${[...kinds]}`);
  const south = seen.filter(v => Math.abs(v.y - 8) < 0.05 && v.layer !== CITY_BASE + CITY.side);
  assert.ok(south.length > 0 && south.every(v => v.ground > 0), "every street front has a shop floor");
  assert.ok(seen.filter(v => Math.abs(v.y - 24) < 0.05 && v.layer === CITY_BASE + CITY.side).length > 0, "the backs are plain");
});

test("a shed or a building site is no city building, and what a landmark leaves over is all of one kind", () => {
  const house = box(1, 0, 0, 12, 10);
  for (const kind of ["shed", "construction", "roof"]) assert.equal(cityLook({ ...house, kind }, 7), null);
  assert.equal(cityLook(house, 1), null);
  const block = box(1, 0, 0, 3, 3, { levels: 3, height: 10.5 }), plain = cityLook(block, 3);
  assert.deepEqual([plain.front, plain.shops], ["side", false], "a block of 9 m2 is plain");
  for (const small of [block, box(1, 0, 8, 5, 13, { levels: 1, height: 3.5 })]) {
    const seen = walls(draw(place("JP", [small]), { details: true })).filter(v => v.layer >= CITY_BASE);
    assert.ok(seen.length > 0 && seen.every(v => v.layer === CITY_BASE + CITY.side && v.opening === 1), "bare: no window by lot either");
  }
  const rest = cityLook(house, 20, null, { front: "ribbon", colour: "#ffffff" });
  assert.deepEqual([rest.front, rest.round, rest.shops, rest.colour.map(Math.round)], ["ribbon", true, false, [1, 1, 1]]);
});

test("a flat block has plant on its roof; a building with a measured shape has not", () => {
  const top = building => { const drawn = draw(place("JP", [building]), { details: true }); let z = 0; for (let i = 2; i < drawn.solids.length; i += 10) z = Math.max(z, drawn.solids[i]); return z; };
  assert.ok(top(box(1, 0, 8, 20, 28)) > 25.5);
  const shape = { points: [[0, 8, 0], [20, 8, 0], [20, 28, 0], [0, 28, 0], [0, 8, 24], [20, 8, 24], [20, 28, 24], [0, 28, 24]], roof: [[4, 5, 6, 7]], wall: [[0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]] };
  assert.ok(top(box(1, 0, 8, 20, 28, { shape })) < 24.01);
});

test("a small unmeasured building over a mapped subway stair is its entrance, one storey high", () => {
  const list = [box(1, 0, 0, 4, 8, { kind: "yes" }), box(2, 50, 0, 54, 8, { kind: "yes" }), box(3, 0, 20, 30, 50, { kind: "yes" }), box(4, 0, 9, 4, 14, { kind: "yes", measured: true }), box(5, 5, 5, 8, 9, { kind: "roof" })];
  stationEntrances(list, [[2, 7], [10, 30]]);
  assert.deepEqual(list.map(b => b.kind), ["station_entrance", "yes", "yes", "yes", "station_entrance"]);
  assert.ok(list[0].height < 3.5 && list[0].levels === 1);
  let top = 0;
  const drawn = draw(place("JP", [list[0]]), { details: true });
  for (let i = 2; i < drawn.solids.length; i += 10) top = Math.max(top, drawn.solids[i]);
  assert.ok(Math.abs(top - list[0].height) < 0.01);
});

const front = (building, more = {}) => ({ ...wallFront(building.footprint, wallRuns(building.footprint), { id: building.id, kind: building.kind, variation: building.variation, base: 0, floorH: 3.4, storeys: 7, ground: 1, opening: 1, photo: false, eave: 23.8, bay: 3 }), ...more });
const hung = (buildings, shops = [], more = {}, onRoad = () => false) => shopSigns({ country: "JP", fronts: buildings.map(b => front(b, more)), buildings, shops, streets: [street], onRoad });
const shop = (name, x, level) => ({ id: name, position: [x, 12], name, trade: "restaurant", level });

test("levels are counted from the street as the map does", () => {
  assert.deepEqual([floorsOf(null), floorsOf("2"), floorsOf("-1"), floorsOf("0;1"), floorsOf("2-4"), floorsOf("屋上")], [[0], [2], [-1], [0, 1], [2, 3, 4], [0]]);
});

test("a sign column: a mapped shop upstairs has the panel of its storey, no name is made up, and the city's limits hold", () => {
  const houses = row(), { signs, counts } = hung(houses, [shop("喫茶 三番", -54, "2"), shop("靴の店", -42, null)]);
  const panel = signs.find(s => s.text === "喫茶 三番"), board = signs.find(s => s.text === "靴の店");
  assert.equal(panel.kind, "blade");
  assert.ok(panel.center[2] > 2 * 3.4 && panel.center[2] < 3 * 3.4, "beside the third storey");
  assert.equal(board.kind, "fascia");
  assert.ok(signs.every(s => (s.source === "mapped") === (s.text !== "")), "the others are blank");
  assert.ok(counts.blank > 0 && counts.inferred === 0 && counts.mapped === 2);
  for (const s of signs.filter(s => s.kind === "blade")) {
    assert.ok(8 - (s.center[1] - s.w / 2) <= LIMITS.reach + 1e-6, "reach");
    assert.ok(s.center[2] - s.h / 2 >= LIMITS.overWalk - 1e-6 && s.center[2] + s.h / 2 <= 23.8, "height");
  }
  const over = hung(houses, [], {}, () => true).signs.filter(s => s.kind === "blade");
  assert.ok(over.length > 0 && over.every(s => s.center[2] - s.h / 2 >= LIMITS.overRoad - 1e-6), "higher over a road");
  const small = Array.from({ length: 40 }, (_, i) => box(i + 1, -90 + 4 * i, 8, -87 + 4 * i, 11)), larger = small.map(b => ({ ...b, footprint: b.footprint.map(([x, y]) => [x, y > 9 ? 24 : y]) }));
  assert.ok(hung(small).signs.length === 0 && hung(larger).signs.length > 0, "none on a block of 9 m2");
  assert.equal(hung(houses, [shop("靴の店", -54, null)], { landmark: true }).signs.length, 0, "none on a landmark's front");
});

test("a Japanese panel is written upright down its middle, a long mark turned; a blank one has no letters", () => {
  const calls = [], ctx = new Proxy({}, { get: (_, name) => (...args) => { calls.push([name, ...args]); }, set: () => true }), tile = { x: 0, y: 0, w: 40, h: 160 };
  paintShop(ctx, tile, { text: "バー", vertical: true, bg: "#fff", fg: "#000", style: "solid", script: "ja" });
  assert.deepEqual(calls.filter(c => c[0] === "fillText").map(c => c[1]), ["バ", "ー"]);
  assert.equal(calls.filter(c => c[0] === "rotate").length, 1);
  calls.length = 0;
  paintShop(ctx, tile, { text: "", vertical: true, bg: "#fff", fg: "#000", style: "block", script: "ja" });
  assert.equal(calls.filter(c => c[0] === "fillText").length, 0);
  assert.ok(calls.filter(c => c[0] === "fillRect").length >= 2);
  assert.equal("script" in shopSpec({ text: "店", vertical: true, bg: "#fff", fg: "#000", w: 1, h: 3 }).spec, false, "other countries' tiles keep their key");
});

const root = new URL("../../../research/fixtures/place-tokyo-ginza/", import.meta.url), has = name => existsSync(new URL(name, root)), read = name => JSON.parse(readFileSync(new URL(name, root), "utf8"));
test("和光, 歌舞伎座 and GINZA PLACE of Ginza: found in the city model, their fronts modelled, the rest as measured", { skip: ["landmarks.json", "buildings.json", "shapes.json", "osm.json"].every(has) ? false : "the public copy has no landmarks.json" }, () => {
  const origin = { lat: 35.67035, lon: 139.76615, origin_lat: 35.67035, origin_lon: 139.76615 };
  const scenery = readScenery(read("osm.json"), origin, { country: "JP", cityModel: { ...read("buildings.json"), shapes: read("shapes.json").shapes, credit: "x" } }), data = read("landmarks.json");
  attachLandmarks(scenery.buildings, data);
  const own = scenery.buildings.filter(b => b.landmark?.model);
  assert.deepEqual(own.map(b => b.landmark.model).sort(), ["corner_store", "kabuki_theatre", "lattice_tower"]);
  // The notice stand before the theatre, a building of its own in the city model, is drawn by the theatre's model alone.
  const stand = scenery.buildings.find(b => b.landmark?.drawn_with);
  assert.equal(draw(place("JP", [stand]), { details: true }).solids.length, 0);
  // The tower's openings, a row for each height listed, small over the terrace and tall at the top.
  const tower = own.find(b => b.landmark.model === "lattice_tower"), { terrace_top, band, upper_rows } = tower.landmark.dimensions, solids = draw(place("JP", [tower]), { details: true }).solids, blind = [0x8b, 0x8f, 0x93].map(v => v / 255), rows = new Map();
  for (let i = 0; i < solids.length; i += 60) if (blind.every((v, k) => Math.abs(solids[i + 6 + k] - v) < 0.004)) rows.set(((solids[i + 2] + solids[i + 22]) / 2).toFixed(1), solids[i + 2] - solids[i + 22]);
  const upper = [...rows].filter(([z]) => z > terrace_top.value && z < band.value).sort((a, b) => a[0] - b[0]).map(row => row[1]);
  assert.ok(upper.length >= upper_rows.value.length && upper.every(tall => tall > 0.2) && upper.at(-1) > 3 * upper[0], upper.join());
  assert.match(landmarkWords(scenery.buildings), /正面依公開授權的照片自行建模，輪廓與總高取自城市模型/);
  for (const building of own) {
    const count = list => draw(place("JP", list), { details: true }).solids.length / 30, { landmark, ...plain } = building;
    const measured = Math.max(...building.shape.points.map(p => p[2])), drawn = draw(place("JP", [building]), { details: true });
    let top = 0;
    for (let i = 2; i < drawn.solids.length; i += 10) top = Math.max(top, drawn.solids[i]);
    assert.ok(top >= measured - 0.5, `${landmark.name}: ${top} m drawn, ${measured} m measured`);
    assert.ok(count([building]) > count([plain]) + 5000, `${landmark.name} has a model`);
    assert.ok(count([building]) < 60000, "and stays affordable");
    for (const row of Object.values(landmark.dimensions)) assert.ok(["map", "assumed"].includes(row.basis), "every dimension says what it rests on");
  }
});

const meshes = new URL("../../assets/meshes/index.json", import.meta.url);
test("about one car in five is a hail cab in Japan, and none elsewhere", { skip: !existsSync(meshes) }, () => {
  const { assets } = JSON.parse(readFileSync(meshes, "utf8"));
  const compiled = existsSync(new URL("../../../native/scene/assets.json",import.meta.url));
  // The original file mix, the public mix and the combined private mix share the same local rule.
  const samples = compiled ? [assets,fleet,[...assets,...fleet]] : [fleet];
  for (const models of samples) {
    const cabs = models.filter(m => m.key === "cab_jp" || m.hail);
    assert.ok(cabs.length && cabs.every(m => m.rhd));
    for (const variant of ["car.sedan","car.suv"]) for (const country of ["JP","TW","GB","US",null]) {
      const chosen = Array.from({ length:2000 },(_,i) => pickMesh(models,{ id:"site-trip-"+i,type:"car",variant,length_m:4.63 },false,country));
      const share = chosen.filter(m => cabs.includes(m)).length / chosen.length;
      if (country !== "JP") assert.equal(share,0);
      else {
        assert.ok(share > 0.15 && share < 0.25,String(share));
        for (const cab of cabs) assert.ok(chosen.includes(cab),cab.key);
      }
    }
  }
  if (compiled) assert.ok(assets.some(m => m.key === "cab_jp"));
});
