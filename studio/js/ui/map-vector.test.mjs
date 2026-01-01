import assert from "node:assert/strict";
import { test } from "node:test";

import { contrastRatio } from "./map-core.js";
import { lineWidth, parseHighways, ROAD_BASE, roadStyle, snapshotUrl, vectorBounds, VECTOR_MIN_ZOOM, VECTOR_PALETTES } from "./map-vector.js";

// A synthetic OSM API 0.6 JSON object, written here (no place snapshot is read by the tests).
const OSM = { elements: [
  { type: "node", id: 1, lat: 10, lon: 20 }, { type: "node", id: 2, lat: 10.001, lon: 20 }, { type: "node", id: 3, lat: 10.001, lon: 20.001 },
  { type: "node", id: 4, lat: 10.002, lon: 20.001, tags: { highway: "traffic_signals" } },
  { type: "way", id: 100, nodes: [1, 2, 3], tags: { highway: "primary", name: "Main" } },
  { type: "way", id: 101, nodes: [2, 4], tags: { highway: "footway", bridge: "yes", layer: "1" } },
  { type: "way", id: 102, nodes: [3, 4], tags: { highway: "service", tunnel: "yes" } },
  { type: "way", id: 103, nodes: [1, 3], tags: { highway: "residential", layer: "-1" } },
  { type: "way", id: 104, nodes: [1, 99], tags: { highway: "residential" } },          // 99 is missing: one point is left, dropped
  { type: "way", id: 105, nodes: [1, 2], tags: { building: "yes" } },                    // not a road
  { type: "way", id: 106, nodes: [1, 2], tags: { highway: "proposed" } },                // not built
  { type: "way", id: 107, geometry: [{ lat: 11, lon: 21 }, { lat: 11.001, lon: 21.001 }], tags: { highway: "tertiary" } }, // inline geometry
  { type: "relation", id: 200, members: [], tags: { highway: "primary" } },
  { type: "way", id: 108, nodes: [], tags: { highway: "primary" } },
] };

test("vector: the highway parser reads only way geometry and tags and drops ways without geometry", () => {
  const ways = parseHighways(OSM);
  assert.deepEqual(ways.map(way => way.id), [100, 101, 102, 103, 107]);
  assert.deepEqual(ways[0].points, [[10, 20], [10.001, 20], [10.001, 20.001]]);
  assert.equal(ways[0].highway, "primary");
  assert.deepEqual(ways.map(way => [way.bridge, way.tunnel]), [[false, false], [true, false], [false, true], [false, true], [false, false]],
    "bridge=yes is a bridge; tunnel=yes or layer<0 is a tunnel");
  assert.deepEqual(ways[4].points, [[11, 21], [11.001, 21.001]], "inline way geometry is used when there are no node refs");
  assert.deepEqual(parseHighways({}), []);
  assert.deepEqual(parseHighways(null), []);
});

test("vector: line width follows w(z)=base*1.35^(z-16), clamped to [0.4, 3*base]", () => {
  assert.equal(VECTOR_MIN_ZOOM, 16);
  for (const [highway, base] of [["motorway", 2.2], ["trunk", 2.2], ["primary", 1.8], ["secondary", 1.4], ["tertiary", 1], ["residential", 1],
    ["unclassified", 1], ["service", 0.6], ["track", 0.6], ["footway", 0.5], ["path", 0.5], ["cycleway", 0.5]]) {
    assert.equal(ROAD_BASE[highway], base, highway);
    assert.ok(Math.abs(lineWidth(highway, 16) - Math.max(0.4, base)) < 1e-9, `${highway} at z16`);
    assert.ok(Math.abs(lineWidth(highway, 18) - Math.min(3 * base, base * 1.35 ** 2)) < 1e-9, `${highway} at z18`);
  }
  assert.equal(lineWidth("service", 12), 0.4, "small zooms clamp to 0.4");
  assert.equal(lineWidth("primary", 25), 3 * 1.8, "large zooms clamp to 3 x base");
  assert.equal(lineWidth("primary_link", 16), ROAD_BASE.primary, "a link takes its parent's class");
  assert.equal(lineWidth("something-new", 16), 1, "an unknown class is drawn like a residential street");
});

test("vector: footways are dashed 4 on 3 off, tunnels are dashed, bridges get a 1 px casing", () => {
  const way = (highway, extra = {}) => ({ id: 1, highway, points: [[0, 0], [1, 1]], bridge: false, tunnel: false, ...extra });
  assert.deepEqual(roadStyle(way("footway"), 17, "ink").dash, [4, 3]);
  assert.deepEqual(roadStyle(way("cycleway"), 17, "ink").dash, [4, 3]);
  assert.deepEqual(roadStyle(way("primary", { tunnel: true }), 17, "ink").dash, [4, 3]);
  assert.deepEqual(roadStyle(way("primary"), 17, "ink").dash, []);
  const bridge = roadStyle(way("primary", { bridge: true }), 17, "ink");
  assert.equal(bridge.casing, bridge.width + 2, "1 px each side");
  assert.equal(roadStyle(way("primary"), 17, "ink").casing, 0);
  assert.equal(roadStyle(way("primary"), 17, "night").color, "#8fa3b8", "night main roads, section 4.3");
  assert.equal(roadStyle(way("residential"), 17, "night").color, "#3a4654", "night minor roads");
  assert.equal(roadStyle(way("primary"), 17, "ink").color, "#1f2328", "ink road colour");
});

test("vector: the palettes keep road colours legible against their paper (3:1 for lines)", () => {
  for (const [name, palette] of Object.entries(VECTOR_PALETTES)) {
    assert.ok(contrastRatio(palette.major, palette.paper) >= 3, `${name} major`);
  }
  assert.equal(VECTOR_PALETTES.night.paper, "#0f141a");
  assert.equal(VECTOR_PALETTES.ink.paper, "#f4f1ea");
});

test("vector: bounds cover every way and snapshot URLs use the manifest path as a query value", () => {
  const ways = parseHighways(OSM);
  assert.deepEqual(vectorBounds(ways), { minlat: 10, maxlat: 11.001, minlon: 20, maxlon: 21.001 });
  assert.equal(vectorBounds([]), null);
  assert.equal(snapshotUrl("research/fixtures/place-a05/osm.json"), "/studio-api/map/snapshot?path=research%2Ffixtures%2Fplace-a05%2Fosm.json");
});
