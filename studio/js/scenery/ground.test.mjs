import assert from "node:assert/strict";
import test from "node:test";
import { buildScenery as read } from "./osm-scenery.js";
import { mappedParking, parkVehicles } from "./parked.js";
import { homeYards, weeds } from "./yards.js";
import { buildScenery as draw } from "../render/scenery.js";
import { placeStreet } from "../render/street-furniture.js";
import { SURFACE } from "../render/surface-textures.js";

// A small OSM document: ways as lists of [east, north] metres round 25 N 121 E.
function osm(ways) {
  const elements = [];
  let id = 0;
  for (const { tags, points, closed } of ways) {
    const nodes = points.map(([x, y]) => { elements.push({ type: "node", id: ++id, lat: 25 + y / 110750, lon: 121 + x / 100950 }); return id; });
    elements.push({ type: "way", id: 1000 + id, nodes: closed ? [...nodes, nodes[0]] : nodes, tags });
  }
  return { elements };
}
const square = (x, y, size) => [[x, y], [x + size, y], [x + size, y + size], [x, y + size]];
const scenery = ways => read(osm(ways), { lat: 25, lon: 121 }, { country: "TW" });

test("a building site is fenced, but not along the edge two sites share; brownfield and construction are told apart", () => {
  const found = scenery([{ tags: { landuse: "construction" }, points: square(0, 0, 20), closed: true },
    { tags: { landuse: "construction" }, points: square(20, 0, 20), closed: true }, { tags: { landuse: "brownfield" }, points: square(60, 0, 40), closed: true }]);
  assert.deepEqual(found.areas.map(a => a.kind).sort(), ["brownfield", "construction", "construction"]);
  const fence = found.barriers.filter(b => b.kind === "hoarding");
  assert(fence.every(b => b.line.every((p, i) => !i || !(Math.abs(p[0] - 20) < 0.3 && Math.abs(b.line[i - 1][0] - 20) < 0.3))), "no fence between the two");
  const length = fence.reduce((sum, b) => sum + b.line.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - b.line[i][0], p[1] - b.line[i][1]), 0), 0);
  assert(Math.abs(length - 120) < 1, `${length}`);
  const made = draw(found, {});
  assert.equal(made.counts.barriers, fence.length);
  assert(weeds(found.areas.find(a => a.kind === "brownfield")).length > 2);
});

test("a pitch is turf unless the map says hard or the game is played on hard ground; a sports centre is not painted", () => {
  const pitch = tags => scenery([{ tags, points: square(0, 0, 20), closed: true }]).areas.map(a => a.kind);
  assert.deepEqual(pitch({ leisure: "pitch" }), ["pitch"]);
  assert.deepEqual(pitch({ leisure: "pitch", sport: "soccer", surface: "artificial_turf" }), ["pitch"]);
  assert.deepEqual(pitch({ leisure: "pitch", sport: "basketball" }), ["court"]);
  assert.deepEqual(pitch({ leisure: "pitch", surface: "asphalt", sport: "tennis" }), ["court"]);
  assert.deepEqual(pitch({ leisure: "sports_centre" }), []);
});

test("homes get a plot of their own round them, the same every time", () => {
  const found = scenery([{ tags: { building: "house" }, points: square(0, 0, 8), closed: true }, { tags: { building: "retail" }, points: square(30, 0, 8), closed: true }]);
  const [yard, ...rest] = homeYards(found, "TW");
  assert.equal(rest.length, 0);
  assert(Math.min(...yard.polygon.map(p => p[0])) < -3 && Math.max(...yard.polygon.map(p => p[0])) > 11);
  assert.deepEqual(homeYards(found, "TW"), [yard]);
});

test("cars are parked where the map says, clear of lanes, the same every time, and not where it says none", () => {
  const found = scenery([{ tags: { amenity: "parking" }, points: square(0, 0, 40), closed: true },
    { tags: { amenity: "parking", parking: "underground" }, points: square(60, 0, 40), closed: true },
    { tags: { highway: "residential", "parking:left": "lane", "parking:right": "no" }, points: [[0, 100], [100, 100]] }]);
  assert.equal(found.parking.lots.length, 1);
  assert.deepEqual(found.parking.kerbs.map(k => k.sign), [1]);
  const road = ([, y]) => Math.abs(y - 100) < 5;
  const { vehicles, counts } = parkVehicles(found.parking, { blocked: ([x]) => x > 70, road });
  const lot = vehicles.filter(v => v.position[1] < 50), kerb = vehicles.filter(v => v.position[1] > 50);
  assert(counts.lot[0] > 5 && lot.length === counts.lot[0]);
  assert(lot.every(v => v.position[0] > 0 && v.position[0] < 40 && v.position[1] > 0 && v.position[1] < 40));
  assert(kerb.length > 3 && kerb.every(v => v.position[1] > 103 && v.position[1] < 105 && v.position[0] < 68), "left of an eastward road, inside its edge");
  assert.deepEqual(parkVehicles(found.parking, { blocked: () => false, road }), parkVehicles(found.parking, { blocked: () => false, road }));
});

test("placeStreet keeps parked vehicles off the simulated lanes", () => {
  const found = scenery([{ tags: { amenity: "parking" }, points: square(0, 0, 40), closed: true }]);
  const lane = { blocked: (x, y, clearance) => Math.abs(y - 20) < 4 + clearance, nearest: () => null };
  const { parked } = placeStreet(found, lane, 2);
  assert(parked.length > 3);
  assert(parked.every(v => Math.abs(v.position_m[1] - 20) > 4 + v.width_m / 2 && v.position_m[2] === 2 && v.parked));
});

test("outside the US a plot that reaches a street is paved, not grassed", () => {
  const buildings = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, kind: "house", footprint: [[i * 20, 0], [i * 20 + 8, 0], [i * 20 + 8, 8], [i * 20, 8]] }));
  const grassed = (country, street) => homeYards({ buildings }, country, street).filter(yard => yard.surface === SURFACE.grass).length;
  assert(grassed("GB") > 5);
  assert.equal(grassed("GB", (x, y) => y < -1), 0);
  assert.equal(grassed("US", (x, y) => y < -1), grassed("US"));
});

test("in Taiwan the plot rule draws no turf, and plots are not all one paving", () => {
  const buildings = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, kind: "house", footprint: [[i * 20, 0], [i * 20 + 8, 0], [i * 20 + 8, 8], [i * 20, 8]] }));
  for (const country of ["TW", null]) {
    const yards = homeYards({ buildings }, country);
    assert.equal(yards.filter(yard => yard.surface === SURFACE.grass).length, 0);
    assert(new Set(yards.map(yard => yard.colour)).size > 3);
    assert(yards.some(yard => yard.asphalt) && yards.some(yard => !yard.asphalt));
  }
});

test("a mapped ground has its own surface and an edge at its boundary, open where a way or a building stands on it", () => {
  const found = scenery([{ tags: { amenity: "school" }, points: square(0, 0, 40), closed: true },
    { tags: { highway: "footway" }, points: [[20, -5], [20, 5]] },
    { tags: { building: "yes" }, points: square(35, 35, 10), closed: true },
    { tags: { landuse: "religious" }, points: square(100, 0, 20), closed: true }]);
  assert.deepEqual(found.areas.map(area => area.kind).sort(), ["religious", "school"]);
  const edges = found.barriers.filter(barrier => String(barrier.id).includes("-edge-"));
  assert.deepEqual([...new Set(edges.map(edge => edge.kind))].sort(), ["fence", "wall"]);
  const passes = p => edges.some(({ line }) => line.slice(1).some((b, i) => {
    const a = line[i], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) < 0.5;
  }));
  assert(passes([10, 0]), "walled along the boundary");
  assert(!passes([20, 0]), "open where the footway goes in");
  assert(!passes([40, 40]), "open where a building stands");
});
