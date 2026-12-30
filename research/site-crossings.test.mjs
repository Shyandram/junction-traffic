import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { importSiteOsm } from "./site-osm.mjs";
import { crossingStations, joinShortPieces, slideCut, stopClear } from "./site-crossings.mjs";
import { stopLineFaults } from "./site-crossings-check.mjs";
import { planSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";

const origin = { lat: 25, lon: 121.3, elevation_m: 0 };
const places = { TW: origin, US: { lat: 41.856, lon: -87.66, elevation_m: 0 }, GB: { lat: 51.52, lon: -0.13, elevation_m: 0 } };
// A road south to north over a side road at y = 0, with whatever else the test puts on it.
function cross({ at = origin, nodes = [], south = [], controls, road = { highway: "primary" } } = {}) {
  const node = (id, x, y, tags) => ({ type: "node", id, lat: at.lat + y / 110770, lon: at.lon + x / (111320 * Math.cos(at.lat * Math.PI / 180)), ...(tags && { tags }) });
  const way = (id, ids, tags) => ({ type: "way", id, nodes: ids, tags });
  return { version: 0.6, elements: [node(1, 0, -120), node(3, 0, 0, controls), node(4, 0, 120), node(5, -120, 0), node(6, 120, 0), ...nodes,
    way(100, [1, ...south, 3], road), way(101, [3, 4], road), way(102, [5, 3], { highway: "residential" }), way(103, [3, 6], { highway: "residential" })] };
}
const zebra = (y, tags = { highway: "crossing", crossing: "marked" }) => ({ type: "node", id: 13, lat: origin.lat + y / 110770, lon: origin.lon, tags });
const onRoad = (y, tags, at = origin) => ({ nodes: [{ ...zebra(y, tags), lat: at.lat + y / 110770, lon: at.lon }], south: [13] });
const load = (source, at = origin, options) => importSiteOsm(source, { origin: at, half_size_m: 110 },
  { drivingSide: at === places.GB ? "left" : "right", ...options }).map;
// Where the northbound approach ends: metres south of the side road.
const end = map => Math.min(...map.lanes.filter(lane => lane.source_way_id === 100 && lane.source_direction === "forward")
  .map(lane => -lane.centerline_m.at(-1)[1]));
const signals = { highway: "traffic_signals" };

test("the clearance is each country's: TW §170, MUTCD 3B.19, TSM ch.6", () => {
  assert.deepEqual([stopClear("TW"), stopClear("US"), stopClear("GB")].map(row => [+row.min.toFixed(2), +row.normal.toFixed(2)]),
    [[3.2, 4.2], [2.92, 2.92], [3.3, 4.6]]);
});

test("a signal mapped at the junction: the line moves before the crossing, the signal still holds the approach", () => {
  const map = load(cross({ controls: signals, ...onRoad(-12) }));
  assert.ok(Math.abs(end(map) - 16.2) < 0.05, `${end(map)}`);
  const held = new Set(map.signal_groups.flatMap(group => group.stop_line_ids));
  assert.ok(map.stop_lines.some(stop => stop.line_m[0][1] < -16 && held.has(stop.id)));
});

test("US signals and stop signs, and Taiwanese junctions without a sign, stop before the crossing too", () => {
  assert.ok(Math.abs(end(load(cross({ at: places.US, controls: signals, ...onRoad(-12, undefined, places.US) }), places.US)) - 14.92) < 0.05);
  assert.ok(Math.abs(end(load(cross({ controls: { highway: "stop", stop: "all" }, ...onRoad(-12) }))) - 16.2) < 0.05);
  assert.ok(Math.abs(end(load(cross(onRoad(-12)))) - 16.2) < 0.05);
});

test("a British give-way junction keeps its line at the mouth (TSM ch.3); its signals do not", () => {
  const at = places.GB, priority = load(cross({ at, ...onRoad(-12, undefined, at) }), at), plain = load(cross({ at }), at);
  assert.ok(Math.abs(end(priority) - end(plain)) < 0.01);
  assert.ok(Math.abs(end(load(cross({ at, controls: signals, ...onRoad(-12, undefined, at) }), at)) - 16.6) < 0.1);
});

test("an unpainted crossing, and one further off than a junction's own, move nothing", () => {
  const plain = end(load(cross({ controls: signals })));
  for (const extra of [onRoad(-12, { highway: "crossing", crossing: "unmarked" }), onRoad(-40)])
    assert.ok(Math.abs(end(load(cross({ controls: signals, ...extra }))) - plain) < 0.01);
});

// The places: their snapshot, the surroundings beside it, and the centre and half size Studio and the tests import them at.
const HSINCHU = "../studio/fixtures/hsinchu-station-800x600.json";
const PLACES = [
  ["place-a05", "25.006206,121.312167", 150], ["place-bridge-tunnel", "24.2203678,121.689306", 150],
  ["place-chicago-pilsen", "41.8560622,-87.6612638", 65], ["place-london-bloomsbury", "51.5238,-0.1295", 80],
  ["place-london-hammersmith", "51.4927889,-0.2248026", 80], ["place-oxford-the-plain", "51.75,-1.244", 100],
  ["place-a05-walk", "25.006206,121.312167", 150],
  ...["24.799852,120.9681426", "24.8042956,120.9752485", "24.8017991,120.9708961", "24.8057097,120.9737401"].map(at => [HSINCHU, at, 150]),
  [HSINCHU, "24.79966,120.96866", 60], [HSINCHU, "24.8037,120.9750", 50],
];
const read = path => readFileSync(new URL(path, import.meta.url));

// Still wrong, left until decided (the design note says why), by "way:piece:".

for (const [name, at, half] of PLACES) test(`${name} ${at}: no stop line on or past a crossing or inside a signalised junction, pedestrians on or off`, () => {
  const bytes = read(name === HSINCHU ? HSINCHU : `./fixtures/${name}/osm.json`);
  const beside = `./fixtures/${name}/surroundings.json`, around = name !== HSINCHU && existsSync(new URL(beside, import.meta.url)) ? read(beside) : undefined;
  const { area } = selectSite(at, half), drivingSide = area.origin.lat > 50 ? "left" : "right";
  const [off, on] = ["none", "few"].map(pedestrians => planSiteScenario(bytes, area, { drivingSide, pedestrians, walkSource: around }).map);
  for (const map of [off, on]) {
    const { past, internal } = stopLineFaults(map, JSON.parse(bytes), JSON.parse(around ?? bytes), area);
    assert.deepEqual({ past, internal }, { past: [], internal: [] });
  }
  // Pedestrians split a road at a mid-block crossing; every other stop line stays where it was.
  const lines = map => new Map(map.stop_lines.map(stop => [stop.id, stop.line_m.flat().map(v => v.toFixed(2)).join()]));
  const walking = lines(on);
  assert.deepEqual([...lines(off)].filter(([id, line]) => walking.has(id) && walking.get(id) !== line).map(([id]) => id), []);
});

// Road pieces along the x axis, nodes "a", "b", ... at the given stations; arms as site-osm has them.
function row(stations, { forward = 1, backward = 1 } = {}) {
  const pieces = stations.slice(1).map((x, i) => ({ key: `p${i}`, first: "abcdef"[i], last: "abcdef"[i + 1], points: [[stations[i], 0, 0], [x, 0, 0]],
    road: { roadClass: "road", layer: 0, forward, backward, way: { id: i + 1 } } }));
  const arms = new Map();
  for (const piece of pieces) for (const id of [piece.first, piece.last]) arms.set(id, [...(arms.get(id) ?? []), piece]);
  return { pieces, arms };
}
const spans = pieces => pieces.map(piece => [piece.points[0], piece.points.at(-1)].map(p => +p[0].toFixed(2)));

test("a piece too short for its line takes road from its neighbour, past the node", () => {
  const { pieces: [before, short], arms } = row([0, 60, 62]);
  assert.equal(slideCut(arms, short, "b", 10, () => true), true);
  assert.deepEqual(spans([before, short]), [[0, 50], [50, 62]]);
  assert.deepEqual([...short.covers].sort(), [1, 2]);
});

test("pieces closer than that shrink alike; a neighbour stored the other way round stays so", () => {
  const { pieces: [far, near, short], arms } = row([0, 60, 61, 63]);
  near.points.reverse(); [near.first, near.last] = [near.last, near.first];
  assert.equal(slideCut(arms, short, "c", 10, () => true), true);
  assert.deepEqual(spans([far, near, short]), [[0, 50.16], [51, 50.16], [51, 63]]);
});

test("one-way pieces stored either way match by travel direction", () => {
  const { pieces: [before, short], arms } = row([0, 60, 62], { backward: 0 });
  assert.equal(slideCut(arms, short, "b", 10, () => true), true);
  assert.deepEqual(spans([before, short]), [[0, 50], [50, 62]]);
});

test("no road is taken past a node that holds something, a fork, other travel directions or a road too short", () => {
  for (const [stations, change, held] of [[[0, 60, 62], () => {}, true], [[0, 60, 62], ({ arms }) => arms.get("b").push(arms.get("b")[0])],
    [[0, 60, 62], ({ pieces }) => { pieces[0].road.backward = 0; }], [[0, 14, 16], () => {}]]) {
    const made = row(stations);
    change(made);
    const before = spans(made.pieces);
    assert.equal(slideCut(made.arms, made.pieces[1], "b", 10, () => !held), false);
    assert.deepEqual(spans(made.pieces), before);
  }
});

test("a short piece something holds by reference takes its neighbour in; two held pieces stay apart", () => {
  const short = piece => Math.abs(piece.points.at(-1)[0] - piece.points[0][0]) < 9, { pieces } = row([0, 4, 60]);
  const segments = [...pieces], told = [];
  assert.equal(joinShortPieces(segments, short, () => true, piece => piece === pieces[0], (gone, kept, node, far) => told.push([gone, kept, node, far])), true);
  assert.deepEqual([segments, spans(segments), told], [[pieces[0]], [[0, 60]], [[pieces[1], pieces[0], "b", "c"]]]);
  const two = row([0, 4, 60]);
  assert.equal(joinShortPieces(two.pieces, short, () => true, () => true), false);
});

test("a piece shorter than a car is joined to its neighbour where nothing separates them", () => {
  const short = piece => Math.abs(piece.points.at(-1)[0] - piece.points[0][0]) < 9;
  const joined = (stations, options, free = () => true) => {
    const { pieces } = row(stations, options), segments = [...pieces];
    joinShortPieces(segments, short, free);
    return { segments, spans: spans(segments), covers: segments.map(piece => [...piece.covers ?? []].sort()) };
  };
  assert.deepEqual(joined([0, 60, 62]).spans, [[0, 62]]);
  assert.deepEqual(joined([0, 60, 62]).covers, [[1, 2]]);
  // A chain of crumbs, one stored the other way round, goes into the road beside it.
  const { pieces } = row([0, 60, 63, 65]), segments = [...pieces];
  pieces[1].points.reverse(); [pieces[1].first, pieces[1].last] = [pieces[1].last, pieces[1].first];
  assert.equal(joinShortPieces(segments, short, () => true), true);
  assert.deepEqual([spans(segments), segments[0].first, segments[0].last], [[[0, 65]], "a", "d"]);
  // What holds it apart: something at the node, other lanes, or no piece of it short.
  assert.equal(joined([0, 60, 62], {}, () => false).segments.length, 2);
  assert.equal(joined([0, 60, 120]).segments.length, 2);
  const { pieces: two } = row([0, 60, 62]);
  two[1].road = { ...two[1].road, forward: 2 };
  assert.equal(joinShortPieces(two, short, () => true), false);
  assert.equal(two.length, 2);
});

test("a line at a shallow angle crosses the road when it goes from one kerb to the other", () => {
  const road = [[0, 0], [60, 0]], slant = half => [[30 - half * 2.2, -half], [30 + half * 2.2, half]];   // 24 degrees
  assert.deepEqual(crossingStations(road, slant(5)), [], "without the kerbs, a shallow line runs alongside");
  assert.equal(crossingStations(road, slant(5), [-3.25, 3.25]).length, 1);
  assert.equal(crossingStations(road, slant(2), [-3.25, 3.25]).length, 0, "it stops in the middle of the road");
  assert.equal(crossingStations(road, [[10, -4], [50, -4]], [-3.25, 3.25]).length, 0);
});
