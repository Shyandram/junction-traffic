import test from "node:test";
import assert from "node:assert/strict";
import { islandGrounds, pockets } from "./pockets.js";
import { buildScenery as readOsm } from "./osm-scenery.js";
import { buildScenery } from "../render/scenery.js";
import { STRIDE } from "../render/geometry.js";
import { readFileSync } from "node:fs";

const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const at = (quads, x, y) => quads.some(q => x >= q[0][0] && x <= q[2][0] && y >= q[0][1] && y <= q[2][1]);
// A crossroads mouth: two strips of road with a slot of ground 2 m wide and 6 m deep between them, joined at its head.
const slot = [rect(0, 0, 9, 10), rect(11, 0, 20, 10), rect(0, 10, 20, 16)];

test("a narrow slot of ground left between pieces of road is road", () => {
  const fill = pockets(slot, {});
  for (const [x, y] of [[10, 9], [10, 5], [9.1, 2]]) assert.ok(at(fill, x, y), `${x},${y}`);
  assert.ok(!at(fill, 10, -1) && !at(fill, -1, 5) && !at(fill, 5, 17), "nothing is added outside the road");
});

test("a slot the map kerbs, or says something of, is left as it is", () => {
  for (const blocked of [{ lines: [[[9, 0], [9, 10]]] }, { rings: [rect(9.2, 2, 10.8, 8)] }]) assert.equal(pockets(slot, blocked).length, 0, JSON.stringify(blocked));
});

test("open ground between roads is not a pocket, however narrow its mouth", () => {
  const ring = [rect(0, 0, 30, 4), rect(0, 26, 30, 30), rect(0, 4, 4, 26), rect(26, 4, 30, 26)];
  assert.equal(pockets(ring, {}).length, 0, "the middle of a block or roundabout");
  assert.equal(pockets([rect(0, 0, 20, 8), rect(0, 14, 20, 22)], {}).length, 0, "two roads 6 m apart");
});

test("the scene lays asphalt in the slot between two drawn roads", () => {
  const strip = (x0, x1) => ({ id: x0, highway: "residential", surface: "asphalt", left: [[x0, 0], [x0, 10]], right: [[x1, 0], [x1, 10]], centre: [[(x0 + x1) / 2, 0], [(x0 + x1) / 2, 10]] });
  const carriageway = { roads: [strip(0, 9), strip(11, 20)], joins: [], discs: [], areas: [], paint: [], kerbs: [], contains: () => false };
  const { flat } = buildScenery({}, { carriageway });
  let n = 0;
  for (let o = 0; o < flat.length; o += STRIDE) if (Math.abs(flat[o + 2] - 0.0038) < 1e-4 && flat[o] > 8.5 && flat[o] < 11.5) n++;
  assert.ok(n > 0);
});

test("a splitter island the map draws only as a footway across it stays ground", () => {
  const read = readOsm({ elements: [{ type: "node", id: 1, lat: 51.75, lon: -1.245 }, { type: "node", id: 2, lat: 51.75, lon: -1.2449 },
    { type: "way", id: 9, nodes: [1, 2], tags: { highway: "footway", footway: "traffic_island" } }] }, { lat: 51.75, lon: -1.245 });
  assert.equal(read.islands.length, 1);
  const strip = (x0, x1) => ({ id: x0, highway: "residential", surface: "asphalt", left: [[x0, 0], [x0, 10]], right: [[x1, 0], [x1, 10]], centre: [[(x0 + x1) / 2, 0], [(x0 + x1) / 2, 10]] });
  const filled = (roads, islands) => {
    const { flat } = buildScenery({ islands }, { carriageway: { roads, joins: [], discs: [], areas: [], paint: [], kerbs: [], contains: () => false } });
    let n = 0;
    for (let o = 0; o < flat.length; o += STRIDE) if (Math.abs(flat[o + 2] - 0.0038) < 1e-4) n++;
    return n;
  };
  assert.equal(filled([strip(0, 9), strip(11, 20)], [[[8, 5], [12, 5]]]), 0);
  assert.equal(filled([strip(0, 9), { ...strip(11, 20), highway: "service" }], []), 0, "the mouth of a service way is left as the map draws it");
});

const box = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const around = [box(0, 0, 20, 7), box(0, 13, 20, 20), box(0, 7, 7, 13), box(13, 7, 20, 13)]; // a 6 m square inside road
const area = ring => Math.abs(ring.reduce((sum, [x, y], i) => sum + x * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * y, 0)) / 2;

test("ground the road closes in around a mapped traffic island is one outline", () => {
  const rings = islandGrounds(around, [[[8, 10], [12, 10]], [[10, 8], [10, 12]]]);
  assert.equal(rings.length, 1, "two walks over one island");
  assert.ok(Math.abs(area(rings[0]) - 36) < 5, String(area(rings[0])));
  assert.ok(rings[0].length <= 8, `a plain outline, not a staircase: ${rings[0].length}`);
});

test("no island outline where the ground runs out into the open, or is too large, or is road to the traffic", () => {
  const walk = [[[8, 10], [12, 10]]];
  assert.deepEqual(islandGrounds(around.slice(0, 3), walk), []);
  assert.deepEqual(islandGrounds([box(0, 0, 80, 7), box(0, 57, 80, 64), box(0, 7, 7, 57), box(73, 7, 80, 57)], [[[30, 30], [34, 30]]]), []);
  assert.deepEqual(islandGrounds(around, walk, { onRoad: () => true }), []);
});

test("the island is raised with its kerb in the scene", () => {
  const strip = (ring, id) => ({ id, highway: "residential", surface: "asphalt", left: [ring[3], ring[2]], right: [ring[0], ring[1]], centre: [ring[0], ring[1]] });
  const carriageway = { roads: around.map(strip), joins: [], discs: [], areas: [], paint: [], kerbs: [], contains: () => false };
  const top = islands => {
    const { solids } = buildScenery({ islands }, { carriageway });
    let n = 0;
    for (let o = 0; o < solids.length; o += STRIDE) if (solids[o + 2] > 0.1 && solids[o] > 7 && solids[o] < 13 && solids[o + 1] > 7 && solids[o + 1] < 13) n++;
    return n;
  };
  assert.equal(top([]), 0);
  assert.ok(top([[[8, 10], [12, 10]]]) > 0);
});

// Two halves of a road 2 m apart, each with its kerb on the side facing the other.
const halves = [box(0, 0, 30, 6), box(0, 8, 30, 14)], facing = [[[0, 6], [30, 6]], [[0, 8], [30, 8]]];

test("narrow ground between two kerbs is a raised strip, and between one kerb and the road it is not", () => {
  const backs = [[[0, 6.2], [30, 6.2]], [[0, 7.8], [30, 7.8]]];
  const strip = pockets(halves, { kerbs: facing, backs }).raised;
  assert.equal(strip.length, 1, "one strip");
  assert.ok(strip[0].every(([x, y]) => x < 0.6 || x > 29.4 || Math.abs(y - 6.2) < 1e-6 || Math.abs(y - 7.8) < 1e-6), "its edges run along the backs of the kerbs, not in steps");
  const ys = strip.flatMap(ring => ring.map(p => p[1]));
  assert.ok(Math.min(...ys) > 5.5 && Math.max(...ys) < 8.5, `between the kerbs: ${Math.min(...ys)} to ${Math.max(...ys)}`);
  assert.ok(Math.max(...strip.flatMap(ring => ring.map(p => p[0]))) > 29);
  assert.deepEqual(pockets(halves, { kerbs: facing.slice(0, 1) }).raised, []);
  assert.deepEqual(pockets(halves, {}).raised, []);
  assert.deepEqual(pockets(halves, { kerbs: facing, rings: [box(10, 6.5, 12, 7.5)] }).raised, [], "something the map draws stands in it");
  assert.deepEqual(pockets(halves, { kerbs: facing, onRoad: () => true }).raised, [], "traffic drives there");
});

test("the strip is drawn at kerb height in the scene", () => {
  const strip = (y0, y1, id) => ({ id, highway: "primary", surface: "asphalt", left: [[0, y1], [30, y1]], right: [[0, y0], [30, y0]], centre: [[0, (y0 + y1) / 2], [30, (y0 + y1) / 2]] });
  const kerbs = [{ inner: facing[0], outer: [[0, 6.2], [30, 6.2]] }, { inner: facing[1], outer: [[0, 7.8], [30, 7.8]] }];
  const { solids } = buildScenery({}, { carriageway: { roads: [strip(0, 6, 1), strip(8, 14, 2)], joins: [], discs: [], areas: [], paint: [], kerbs, contains: () => false } });
  let top = 0;
  for (let o = 0; o < solids.length; o += STRIDE) if (solids[o + 2] > 0.1 && solids[o + 1] > 6.3 && solids[o + 1] < 7.7) top++;
  assert.ok(top > 0);
});

test("where traffic drives across the narrow ground, the opening is surfaced as road, not left bare", () => {
  const halves = [[[0, 0], [30, 0], [30, 6], [0, 6]], [[0, 8], [30, 8], [30, 14], [0, 14]]];
  const kerbs = [[[0, 6], [30, 6]], [[0, 8], [30, 8]]];
  const out = pockets(halves, { kerbs, onRoad: x => x > 12 && x < 18 });
  assert.equal(out.raised.length, 2, "the strip stops at both sides of the opening");
  const covered = (x, y) => out.some(q => x >= q[0][0] && x <= q[1][0] && y >= q[0][1] && y <= q[2][1]);
  for (let x = 12.2; x < 17.9; x += 0.3) for (const y of [6.2, 7, 7.8]) assert.ok(covered(x, y), `road at ${x.toFixed(1)}, ${y}`);
});

test("the status line says the raised strips between kerbs are inferred, where the scene has one", () => {
  const road = (y0, y1) => ({ id: y0, highway: "residential", surface: "asphalt", left: [[0, y1], [30, y1]], right: [[0, y0], [30, y0]], centre: [[0, (y0 + y1) / 2], [30, (y0 + y1) / 2]] });
  const kerb = (inner, outer) => ({ inner: [[0, inner], [30, inner]], outer: [[0, outer], [30, outer]] });
  const carriageway = { roads: [road(0, 6), road(8, 14)], joins: [], discs: [], areas: [], paint: [], kerbs: [kerb(6, 6.15), kerb(8, 7.85)], contains: () => false };
  assert.equal(buildScenery({}, { carriageway }).counts.medianStrips, 1);
  assert.match(readFileSync(new URL("../main.js", import.meta.url), "utf8"), /drawn\?\.medianStrips \? "路緣石之間的窄地/);
});

test("where traffic cuts into one side of the narrow ground, what is left stays raised, with a face along the cut", () => {
  const halves = [[[0, 0], [30, 0], [30, 6], [0, 6]], [[0, 8], [30, 8], [30, 14], [0, 14]]];
  const kerbs = [[[0, 6], [30, 6]], [[0, 8], [30, 8]]], backs = [[[0, 6.15], [30, 6.15]], [[0, 7.85], [30, 7.85]]];
  const out = pockets(halves, { kerbs, backs, onRoad: (x, y) => x > 12 && x < 18 && y < 7.2 });
  const inRing = (ring, x, y) => ring.reduce((hit, a, i) => { const b = ring.at(i - 1); return (a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0] ? !hit : hit; }, false);
  for (let x = 12.5; x < 17.6; x += 0.5) assert.ok(out.raised.some(r => inRing(r, x, 7.6)), `raised beside the far kerb at ${x}`);
  assert.ok(!out.raised.some(r => inRing(r, 15, 6.5)), "not where traffic drives");
  assert.ok(out.faces.some(([a, b]) => Math.min(a[0], b[0]) < 15 && Math.max(a[0], b[0]) > 15 && a[1] > 6.9 && a[1] < 7.6), "a face along the cut");
});

// A median between two halves of a road that run at a slant to the grid, with traffic crossing its far end obliquely.
const TILT = 17 * Math.PI / 180, turned = ([x, y]) => [x * Math.cos(TILT) - y * Math.sin(TILT), x * Math.sin(TILT) + y * Math.cos(TILT)];
const local = (x, y) => [x * Math.cos(TILT) + y * Math.sin(TILT), y * Math.cos(TILT) - x * Math.sin(TILT)];
const slanted = () => {
  const half = (y0, y1) => rect(0, y0, 60, y1).map(turned), line = y => [[0, y], [60, y]].map(turned);
  const crossing = (x, y) => { const [u, v] = local(x, y); return u > 40 + (v - 1.25) * 0.8; };
  return pockets([half(-6, 0), half(2.5, 8.5)], { kerbs: [line(0), line(2.5)], backs: [line(0.15), line(2.35)], onRoad: crossing }).raised;
};
// Turns between a short edge along the grid's one direction and a short edge along its other: a staircase.
const gridSteps = ring => {
  const way = ring.map((q, i) => { const a = ring.at(i - 1), dx = Math.abs(q[0] - a[0]), dy = Math.abs(q[1] - a[1]); return Math.hypot(dx, dy) > 1.5 ? null : dy < 1e-6 ? "h" : dx < 1e-6 ? "v" : null; });
  return way.filter((k, i) => k && way.at(i - 1) && k !== way.at(i - 1)).length;
};

test("a raised strip's outline takes its sides from the kerbs and its cut end from the traffic, not from the grid", () => {
  const rings = slanted();
  assert.equal(rings.length, 1);
  const [ring] = rings;
  assert.equal(gridSteps(ring), 0);
  for (const p of ring) {
    const [u, v] = local(...p);
    assert.ok(v > 0.1 && v < 2.4, `between the kerb stones: ${u} ${v}`);
    if (u > 2 && u < 37) assert.ok(Math.min(Math.abs(v - 0.15), Math.abs(v - 2.35)) < 0.02, `on a kerb's back: ${u} ${v}`);
    assert.ok(u < 40 + (v - 1.25) * 0.8 + 0.02, `clear of the traffic: ${u} ${v}`);
  }
  assert.ok(Math.max(...ring.map(p => local(...p)[0])) > 38.5, "up to the traffic");
});

test("a raised strip ends in a rounded nose", () => {
  const [ring] = slanted();
  ring.forEach((b, i) => {
    const a = ring.at(i - 1), c = ring[(i + 1) % ring.length];
    let turn = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]);
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    assert.ok(Math.abs(turn) < 50 * Math.PI / 180, `a corner of ${Math.round(turn * 180 / Math.PI)} degrees at ${local(...b).map(v => v.toFixed(2))}`);
  });
});
