import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { frontage } from "./frontage.js";
import { buildScenery as readOsm } from "./osm-scenery.js";
import { buildScenery } from "../render/scenery.js";
import { STRIDE } from "../render/geometry.js";

// A road 8 m wide running east along y = 0, as the carriageway lays it.
const road = (more = {}) => ({ roads: [{ id: 1, highway: "residential", surface: "asphalt", left: [[0, 4], [40, 4]], right: [[0, -4], [40, -4]], centre: [[0, 0], [40, 0]] }], kerbs: [],
  contains: p => p[0] >= 0 && p[0] <= 40 && Math.abs(p[1]) <= 4, ...more });
const house = (y0, y1) => ({ footprint: [[10, y0], [30, y0], [30, y1], [10, y1]] });
const ys = quads => quads.flatMap(q => q.points.map(p => p[1]));

test("a covered side ditch runs along each edge of a road the map gives neither kerb nor footway", () => {
  const { ditches } = frontage(road(), {});
  assert.equal(Math.min(...ys(ditches.filter(q => q.points[0][1] > 0))), 4);
  assert.equal(Math.max(...ys(ditches)), 4.4);
  assert.equal(Math.min(...ys(ditches)), -4.4);
});

test("the ground between the ditch and a house front near the road is paved, and only as far as the front", () => {
  const { paving } = frontage(road(), { buildings: [house(7, 12)] });
  assert.ok(paving.length > 5);
  assert.ok(paving.every(q => q.points.every(p => p[0] >= 9 && p[0] <= 31)), "no house, no forecourt");
  assert.equal(Math.min(...ys(paving)), 4.4);
  assert.ok(Math.max(...ys(paving)) <= 7.01 && Math.max(...ys(paving)) >= 6.7);
  assert.equal(frontage(road(), { buildings: [house(20, 30)] }).paving.length, 0, "a house 16 m back");
});

test("nothing is laid where the map says what is there", () => {
  const north = out => [...out.ditches, ...out.paving].filter(q => q.points[0][1] > 0 && q.points[0][0] > 12 && q.points[0][0] < 28);
  const buildings = [house(7, 12)];
  assert.deepEqual(north(frontage(road({ kerbs: [{ inner: [[0, 4], [40, 4]] }] }), { buildings })), []);
  assert.deepEqual(north(frontage(road(), { buildings, sidewalks: [{ line: [[0, 5.2], [40, 5.2]], width: 2 }] })), []);
  assert.deepEqual(north(frontage(road(), { buildings, areas: [{ kind: "grass", polygon: [[0, 4], [40, 4], [40, 7], [0, 7]] }] })), []);
  assert.ok(north(frontage(road(), { buildings, areas: [{ kind: "residential", polygon: [[0, 4], [40, 4], [40, 7], [0, 7]] }] })).length, "zoning says nothing of the surface");
});

test("a Taiwanese town's scene draws them, above the yard ground and below the road; other towns do not", () => {
  const buildings = Array.from({ length: 30 }, (_, i) => ({ id: i, footprint: [[i * 1.3, 7], [i * 1.3 + 1, 7], [i * 1.3 + 1, 12], [i * 1.3, 12]], height: 7, levels: 2 }));
  const laid = (country, details = true) => {
    const { flat } = buildScenery({ street: { country, things: [] }, buildings }, { carriageway: { ...road(), discs: [], paint: [], areas: [] }, details });
    let n = 0;
    for (let o = 0; o < flat.length; o += STRIDE) if (Math.abs(flat[o + 2] - 0.0035) < 1e-4) n++;
    return n;
  };
  assert.ok(laid("TW") > 100);
  assert.equal(laid("GB"), 0);
  assert.equal(laid("TW", false), 0, "it goes with the other inferred things");
});

test("a drain the map puts in a tunnel or under cover is not drawn as water through the street", () => {
  const way = (id, tags) => [{ type: "way", id, nodes: [1, 2], tags: { waterway: "drain", ...tags } }];
  const read = tags => readOsm({ elements: [{ type: "node", id: 1, lat: 24.8, lon: 120.97 }, { type: "node", id: 2, lat: 24.801, lon: 120.97 }, ...way(9, tags)] }, { lat: 24.8, lon: 120.97 }).water.length;
  assert.equal(read({}), 1);
  for (const tags of [{ tunnel: "yes" }, { tunnel: "culvert" }, { covered: "yes" }, { layer: "-1" }]) assert.equal(read(tags), 0, JSON.stringify(tags));
});

test("the layer list names the roadside among the inferred things it switches", () => {
  const page = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  assert.match(page.split("\n").find(line => line.includes('data-toggle="buildingDetails"')), /加蓋邊溝與臨路鋪面/);
});

test("one station that finds no front does not open a hole in a forecourt", () => {
  // A gap of 1 m between two houses of one row.
  const front = (x0, x1) => ({ footprint: [[x0, 7], [x1, 7], [x1, 12], [x0, 12]] });
  const { paving } = frontage(road(), { buildings: [front(10, 19.5), front(20.5, 30)] });
  assert.ok(paving.some(q => q.points[0][1] > 0 && q.points[0][0] <= 20 && q.points[1][0] >= 20));
});

test("the status line says the kerb beside a separate pavement is inferred, and no switch is said to hide what it does not", () => {
  // The kerb and the traffic islands are drawn whether the inferred building details are on or off.
  const page = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  assert.doesNotMatch(page.split("\n").find(line => line.includes('data-toggle="buildingDetails"')), /路緣石|交通島/);
  const lines = readFileSync(new URL("../main.js", import.meta.url), "utf8").split("\n");
  const kerb = lines.filter(line => line.includes("分開繪製的人行道旁的路緣石"));
  assert.equal(kerb.length, 1);
  assert.doesNotMatch(kerb[0], /可在「圖層」關閉/);
});
