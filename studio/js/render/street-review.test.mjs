// Review findings on the mapped streets: each test is one thing that was drawn wrong or not at all.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { buildScenery as importScenery, loadScenery } from "../scenery/osm-scenery.js";
import { crossingStyle } from "../scenery/road-marks.js";
import { PLACES } from "../places.js";
import { STRIDE } from "./geometry.js";
import { Occupancy, footwayLift, sceneryProps } from "./props.js";
import { buildScenery } from "./scenery.js";
import { buildScene } from "./scene-builder.js";
import { mappedArrows, streetMarks } from "./street-markings.js";
import { placeStreet } from "./street-furniture.js";

const GB = { lat: 51.5, lon: -0.13, elevation_m: 0 }, TW = { lat: 25.006, lon: 121.312, elevation_m: 0 };
const M = 1 / 111320;
const node = (origin, id, x, y, tags) => ({ type: "node", id, lat: origin.lat + y * M, lon: origin.lon + x * M / Math.cos(origin.lat * Math.PI / 180), ...(tags && { tags }) });
const way = (id, nodes, tags) => ({ type: "way", id, nodes, tags });
const lane = (id, source, from, to) => ({ id, source_way_id: source, source_direction: "forward", width_m: 3.25, centerline_m: [[...from, 0], [...to, 0]] });
const geometries = lanes => new Map(lanes.map(l => [l.id, { center: l.centerline_m, width: l.width_m }]));
const britain = map => ({ map: { coordinate_frame: { origin: GB }, import_metadata: { driving_side: "left" }, ...map } });
const points = mesh => Array.from({ length: mesh.length / STRIDE }, (_, i) => [mesh[i * STRIDE], mesh[i * STRIDE + 1], mesh[i * STRIDE + 2]]);
const bounds = list => [0, 1].map(k => [Math.min(...list.map(p => p[k])), Math.max(...list.map(p => p[k]))]);

// Two lanes eastwards (the first is left of travel) ending at stop lines, each with a straight movement.
function approach() {
  const lanes = [lane("l", 40, [-60, 1.625], [0, 1.625]), lane("r", 40, [-60, -1.625], [0, -1.625]), lane("lo", 41, [10, 1.625], [40, 1.625]), lane("ro", 41, [10, -1.625], [40, -1.625])];
  return { lanes, stop_lines: ["l", "r"].map(id => ({ id: `s${id}`, lane_id: id, line_m: id === "l" ? [[0, 0, 0], [0, 3.25, 0]] : [[0, -3.25, 0], [0, 0, 0]] })),
    movements: [["l", "lo"], ["r", "ro"]].map(([a, b]) => ({ id: a, incoming_lane_id: a, outgoing_lane_id: b })) };
}

test("lane arrows show the mapped turn:lanes, left to right, in the British 4 m shape; a slight turn has no 1038 arrow", () => {
  const map = approach(), turns = [{ id: 40, tags: { "turn:lanes": "left|slight_right" } }];
  const { polygons, arrows, unplaced } = mappedArrows(map, geometries(map.lanes), turns, { country: "GB" });
  assert.deepEqual(arrows, [{ laneId: "l", turns: ["left"], tail: [-19, 1.625, 0] }]);
  assert.ok(unplaced.some(u => u.kind === "arrow" && /slight_right/.test(u.why)), JSON.stringify(unplaced));
  assert.ok(unplaced.some(u => u.kind === "arrow_conflict" && u.id === 40), "the tag says left, the simulated lane only goes on");
  const [x, y] = bounds(polygons.flat());
  assert.ok(Math.abs(x[1] - x[0] - 4) < 0.01 && Math.abs(x[1] + 15) < 0.01, `TSM ch.5 table 9-1: 4 m long, 15 m before the line: ${x}`);
  assert.ok(Math.abs(y[1] - y[0] - 0.75) < 0.01 && y[1] > 1.625 + 0.4, `figure 9-1: 750 mm, head to the left: ${y}`);
});

test("a tag whose lane count differs from the simulated lanes draws nothing", () => {
  const map = approach();
  const result = mappedArrows(map, geometries(map.lanes), [{ id: 40, tags: { "turn:lanes": "left|through|right" } }], { country: "GB" });
  assert.equal(result.polygons.length, 0);
  assert.match(result.unplaced[0].why, /3 .*2/);
  const elsewhere = mappedArrows(map, geometries(map.lanes), [{ id: 77, tags: { "turn:lanes": "left" } }], { country: "GB" });
  assert.deepEqual(elsewhere.unplaced, [{ kind: "arrow", id: 77, why: "no simulated stop line" }]);
});

test("the scene paints no arrow in Britain without a mapped tag, the mapped one with it, and 200 mm stop lines", () => {
  const scene = britain(approach());
  const bare = buildScene(scene), mapped = buildScene(scene, { marks: { turn_lanes: [{ id: 40, tags: { "turn:lanes": "left|through" } }] } });
  assert.deepEqual(bare.laneArrows, []);
  assert.deepEqual(mapped.laneArrows.map(a => a.turns), [["left"], ["through"]]);
  assert.ok(mapped.opaque.length > bare.opaque.length, "the arrows are painted, not only listed");
  const line = built => bounds(points(built.opaque).filter(p => Math.abs(p[2] - 0.04) < 0.001 && Math.abs(p[0]) < 1 && Math.abs(p[1] - 3.25) < 0.05))[0];
  const at = line(bare);
  assert.ok(Math.abs(at[1] - at[0] - 0.2) < 0.02, `TSM ch.6 4.2.1: ${at}`);
});

test("the scene paints the mapped give-way line and stands the zebra beacons", () => {
  const scene = britain({ lanes: [lane("a", 1, [-40, 0], [40, 0])] });
  const bare = buildScene(scene), given = buildScene(scene, { marks: { give_way: [{ id: 1, position: [30, 0], yaw: 0 }] } });
  assert.ok(given.opaque.length > bare.opaque.length, "give-way line painted");
  const zebra = buildScene(scene, { crossings: [{ line: [[0, -5], [0, 5]], zebra: true, style: "zebra" }] });
  const globes = points(zebra.opaque).filter(p => p[2] > 2.5 && p[2] < 2.8);
  assert.ok(globes.some(p => p[1] > 1.6) && globes.some(p => p[1] < -1.6), "a globe at each end");
});

test("a mapped zebra crossing node is painted when no crossing way covers it", () => {
  const road = [node(GB, 1, -20, 0), node(GB, 3, 20, 0), way(10, [1, 2, 3], { highway: "residential" })];
  const zebra = { highway: "crossing", crossing: "uncontrolled", crossing_ref: "zebra" };
  const at = (tags, origin = GB, country = "GB", more = []) => importScenery({ elements: [node(origin, 1, -20, 0), node(origin, 2, 0, 0, tags), node(origin, 3, 20, 0), road[2], ...more] },
    origin, { country }).crossings;
  const [made] = at(zebra);
  assert.ok(made, "painted from the node");
  assert.equal(made.style, "zebra");
  const [x, y] = bounds(made.line);
  assert.ok(x[1] - x[0] < 0.01 && y[1] - y[0] >= 5.5, `across the road: ${JSON.stringify(made.line)}`);
  assert.equal(at({ highway: "crossing", crossing: "uncontrolled" }).length, 0, "no marking recorded");
  assert.equal(at({ highway: "crossing" }, TW, null).length, 0, "Taiwan untouched: ways only");
  assert.equal(at(zebra, GB, "GB", [node(GB, 4, 0, -4), node(GB, 5, 0, 4), way(11, [4, 2, 5], { highway: "footway", footway: "crossing", crossing_ref: "zebra" })]).length, 1);
});

test("marked with lines and no signals records neither zebra nor studs", () => {
  const nodes = new Map(), style = tags => crossingStyle({ nodes: [], tags }, nodes, "GB");
  assert.equal(style({ crossing: "marked", "crossing:markings": "lines" }).zebra, false);
  assert.equal(style({ crossing: "traffic_signals", "crossing:markings": "lines" }).style, "studs");
});

test("mapped Belisha globes are drawn where mapped, instead of assumed ones", () => {
  const scenery = importScenery({ elements: [node(GB, 1, 1, 4, { highway: "street_lamp", traffic_sign: "yellow_globe" })] }, GB, { country: "GB" });
  assert.equal(scenery.lamps.length, 1, "the pole still carries its lamp");
  assert.equal(scenery.marks.belisha.length, 1);
  const road = [lane("a", 1, [-40, 0], [40, 0])];
  const zebras = [{ style: "zebra", line: [[0, -1.6], [0, 1.6]], yaw: 0, width: 3.25, laneIds: ["a"] }];
  const { beacons } = streetMarks({ lanes: road }, geometries(road), { belisha: [[1, 4]] }, { country: "GB", zebras });
  assert.deepEqual(beacons.map(b => b.slice(0, 2)), [[1, 4]]);
});

test("a lamp takes the mapped direction and height; without a direction it faces the road", () => {
  const data = { elements: [node(TW, 1, 0, 8, { highway: "street_lamp", direction: "345", height: "3.5" }), node(TW, 2, 30, 40, { highway: "street_lamp" }),
    node(TW, 3, 20, 50), node(TW, 4, 40, 50), way(9, [3, 4], { highway: "residential" })] };
  const scenery = importScenery(data, TW);
  const { instances, lamps } = sceneryProps(scenery, new Occupancy(16), 0);
  const [tall, plain] = [0, 1].map(i => instances.streetlight.slice(i * 16, i * 16 + 7));
  assert.ok(Math.abs(Math.cos(tall[3] - (90 - 345) * Math.PI / 180) - 1) < 1e-5, `direction: ${tall[3]}`);
  assert.ok(Math.abs(tall[6] - 3.5 / 7.747) < 1e-4, `height: ${tall[6]}`);
  assert.ok(Math.abs(lamps[2] - 7.42 * 3.5 / 7.747) < 1e-3, `light: ${lamps[2]}`);
  assert.ok(Math.abs(Math.sin(plain[3]) - 1) < 1e-3, `faces the road north of it: ${plain[3]}`);
  assert.equal(plain[6], 1);
});

test("a lamp on a mapped road without lanes is left out and counted; one on a footway stands a kerb higher", () => {
  const scenery = { roads: [{ line: [[-20, 0], [20, 0]], half: 2.75 }], sidewalks: [{ line: [[-20, 6], [20, 6]], width: 3 }],
    lamps: [{ position: [0, 0.9] }, { position: [5, 6] }] };
  const { instances, omitted } = sceneryProps(scenery, null, 1);
  assert.equal(instances.streetlight.length, 16);
  assert.ok(Math.abs(instances.streetlight[2] - 1.12) < 1e-6);
  assert.deepEqual(omitted, { "lamp on a mapped road": 1 });
  assert.equal(footwayLift(scenery)(5, 6), 0.12);
});

test("shared-lane symbols: one a lane position, on short lanes that end at no stop line, and every failure counted", () => {
  const pieces = [lane("a", 1, [0, 0], [8, 0]), lane("b", 1, [8, 0], [16, 0]), lane("tiny", 2, [0, 10], [1, 10]), lane("s", 3, [0, 20], [16, 20])];
  const stops = [{ lane_id: "s", line_m: [[16, 18.4], [16, 21.6]] }];
  const run = shared_ways => streetMarks({ lanes: pieces }, geometries(pieces), { shared_ways }, { country: "US", stops });
  const one = run([1]);
  assert.ok(one.polygons.length > 0 && one.unplaced.length === 0);
  const [x] = bounds(one.polygons.flatMap(p => p.points));
  assert.ok(x[1] - x[0] < 3.5, `one symbol over two lane pieces: ${x}`);
  const none = run([2, 3, 4]);
  assert.equal(none.polygons.length, 0);
  assert.deepEqual(none.unplaced.map(u => [u.id, u.why]).sort(), [[2, "no lane long enough"], [3, "no lane long enough"], [4, "no simulated lane"]]);
});

test("a building part whose levels start above the ground is raised", () => {
  const ring = [node(GB, 1, 0, 0), node(GB, 2, 8, 0), node(GB, 3, 8, 8), node(GB, 4, 0, 8)];
  const at = tags => importScenery({ elements: [...ring, way(9, [1, 2, 3, 4, 1], tags)] }, GB, { country: "GB" }).buildings[0].min_height;
  assert.equal(at({ "building:part": "residential", level: "1,2,3" }), 3.2);
  assert.equal(at({ building: "yes", level: "1-3" }), 3.2);
  assert.equal(at({ building: "yes", level: "0;1" }), 0);
});

test("a mapped barrier is left open where a road lies", () => {
  const { solids } = buildScenery({ barriers: [{ kind: "wall", line: [[0, 0], [20, 0]] }] }, { onRoad: x => x > 8 && x < 12 });
  const xs = points(solids).map(p => p[0]), spans = Array.from({ length: xs.length / 3 }, (_, i) => xs.slice(3 * i, 3 * i + 3));
  assert.ok(xs.some(x => x < 1) && xs.some(x => x > 19));
  assert.ok(!spans.some(t => Math.min(...t) < 10 && Math.max(...t) > 10), "no face crosses the road");
});

test("a street thing with a mapped direction keeps it", () => {
  const { placed } = placeStreet({ street: { things: [{ id: 1, kind: "bench", position: [0, 0], yaw: 1.25 }], canopies: [], undrawn: {} } }, new Occupancy(16), 0);
  assert.equal(placed.bench[0].yaw, 1.25);
});

test("Studio loads the surroundings file beside the road snapshot of a known place", async () => {
  const place = PLACES.find(item => item.id === "place-a05"), asked = [], real = globalThis.fetch;
  globalThis.fetch = async url => {
    asked.push(decodeURIComponent(url));
    const file = decodeURIComponent(url).split("/osm-file/")[1];
    return { ok: true, json: async () => JSON.parse(await readFile(new URL(`../../../${file}`, import.meta.url))) };
  };
  try {
    const data = await loadScenery(`/studio-api/osm-file/${encodeURIComponent(place.snapshots[0].path)}`, { map: { coordinate_frame: { origin: { lat: place.lat, lon: place.lon } } } });
    assert.equal(data.surroundings, place.surroundings);
    assert.ok(asked.some(url => url.endsWith(place.surroundings)));
    assert.ok(data.buildings.length > 50);
  } finally { globalThis.fetch = real; }
});

test("a way mapped as a building passage is left open through the building, lined and roofed", () => {
  const ring = [node(GB, 1, -10, -10), node(GB, 2, 10, -10), node(GB, 3, 10, 10), node(GB, 4, -10, 10), node(GB, 5, -20, 0), node(GB, 6, 20, 0)];
  const data = importScenery({ elements: [...ring, way(9, [1, 2, 3, 4, 1], { building: "yes", "building:levels": "3" }), way(10, [5, 6], { highway: "service", tunnel: "building_passage" })] }, GB, { country: "GB" });
  assert.equal(data.passages.length, 1);
  const { solids } = buildScenery(data, { onRoad: (x, y) => Math.abs(y) < 3 });
  const tris = [];
  for (let i = 0; i < solids.length; i += STRIDE * 3) tris.push([0, 1, 2].map(k => [...solids.slice(i + k * STRIDE, i + k * STRIDE + 3)]));
  const doorway = tris.filter(t => t.every(p => Math.abs(Math.abs(p[0]) - 10) < 0.2) && t.every(p => Math.abs(p[1]) < 3.2) && t.some(p => p[2] < 4.4));
  assert.equal(doorway.length, 0, "no wall across the way");
  assert.ok(tris.some(t => t.every(p => Math.abs(p[2] - 4.5) < 0.01 && Math.abs(p[1]) < 3.4)), "a ceiling");
  const lining = tris.filter(t => t.every(p => Math.abs(Math.abs(p[1]) - 3.3) < 0.1) && t.some(p => p[2] < 0.1));
  assert.ok(lining.some(t => t[0][1] > 0) && lining.some(t => t[0][1] < 0), "both sides lined");
});

test("a footprint over a trench is cut back to the wall, one the trench runs through is left out", () => {
  const block = (id, y0, y1) => ({ id, footprint: [[0, y0], [10, y0], [10, y1], [0, y1]], height: 9, levels: 3, roof: "flat", variation: 0.5 });
  const trenches = [[[-5, -2], [-5, 2], [15, 2], [15, -2]]];
  const beside = buildScenery({ buildings: [block(1, 1, 8)] }, { trenches });
  assert.equal(beside.counts.trimmedAtTrench, 1);
  for (let i = 0; i < beside.solids.length; i += 10) assert(beside.solids[i + 1] > 1.7, `${beside.solids[i + 1]}`);
  assert.equal(buildScenery({ buildings: [block(2, -6, 8)] }, { trenches }).counts.leftOffTrench, 1);
});

test("an untagged way drawn clean through a building is a passage, a corner it only clips is not", () => {
  const ring = [node(GB, 1, -10, -10), node(GB, 2, 10, -10), node(GB, 3, 10, 10), node(GB, 4, -10, 10), node(GB, 5, -20, 0), node(GB, 6, 20, 0), node(GB, 7, 6, 14), node(GB, 8, 14, 6)];
  const scene = ways => importScenery({ elements: [...ring, way(9, [1, 2, 3, 4, 1], { building: "yes" }), ...ways] }, GB, { country: "GB" });
  assert.deepEqual(scene([way(10, [5, 6], { highway: "service" })]).passages.map(p => [p.building, p.inferred]), [[9, true]]);
  assert.equal(scene([way(11, [7, 8], { highway: "service" })]).passages.length, 0);
});
