import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { buildScenery } from "../scenery/osm-scenery.js";
import { mergeOsm, surroundingsFor } from "../scenery/surroundings.js";
import { PLACES } from "../places.js";
import { zebraPlan } from "./junction-paint.js";
import { buildScene } from "./scene-builder.js";
import { MATERIAL } from "./geometry.js";
import { crossingPaint, cycleCrossingMarks, onCarriageway, streetMarks } from "./street-markings.js";

const ROOT = new URL("../../../", import.meta.url);
const GB = { lat: 51.5, lon: -0.13, elevation_m: 0 }, US = { lat: 41.856, lon: -87.66, elevation_m: 0 }, TW = { lat: 25.006, lon: 121.312, elevation_m: 0 };
const M = 1 / 111320;
// A way of nodes given in metres east/north of the origin.
function osm(origin, ...ways) {
  const elements = [];
  let id = 1;
  for (const { points, tags, nodeTags = {} } of ways) {
    const nodes = points.map(([x, y], i) => {
      elements.push({ type: "node", id: id, lat: origin.lat + y * M, lon: origin.lon + x * M / Math.cos(origin.lat * Math.PI / 180), ...(nodeTags[i] && { tags: nodeTags[i] }) });
      return id++;
    });
    if (points[0].join() === points.at(-1).join()) nodes[nodes.length - 1] = nodes[0];
    elements.push({ type: "way", id: id++, nodes, tags });
  }
  return { elements };
}
const lane = (id, way, from, to, direction = "forward") => ({ id, source_way_id: way, source_direction: direction, width_m: 3.25,
  centerline_m: [[...from, 0], [...to, 0]] });
const geometries = lanes => new Map(lanes.map(l => [l.id, { center: l.centerline_m, width: l.width_m }]));

test("surroundings files match their records, stay apart from the traffic snapshots and are offered by location", async () => {
  const withThem = PLACES.filter(place => place.surroundings);
  assert.deepEqual(withThem.map(place => place.id).sort(), ["place-a05", "place-bridge-tunnel", "place-chicago-pilsen", "place-london-bloomsbury",
    "place-london-hammersmith", "place-oxford-the-plain"]);
  for (const place of withThem) {
    const bytes = await readFile(new URL(place.surroundings, ROOT));
    const record = JSON.parse(await readFile(new URL(place.surroundings.replace(/json$/, "record.json"), ROOT)));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), record.file.sha256, place.id);
    assert.match(record.source.query, /way\["building"\]/);
    assert.ok(record.source.downloaded_at && record.source.raw_sha256);
    assert.equal(surroundingsFor({ lat: place.lat, lon: place.lon }), place.surroundings);
  }
  assert.equal(surroundingsFor({ lat: 48.85, lon: 2.35 }), null);
});

test("merging keeps one of each element and the traffic snapshot's tags", () => {
  const merged = mergeOsm({ elements: [{ type: "way", id: 1, nodes: [], tags: { lanes: "2" } }] },
    { elements: [{ type: "way", id: 1, nodes: [], tags: { lanes: "3" } }, { type: "node", id: 1, lat: 0, lon: 0 }] });
  assert.equal(merged.elements.length, 2);
  assert.equal(merged.elements.find(e => e.type === "way").tags.lanes, "2");
});

test("a multipolygon whose outer ring is several ways is stitched, and its courtyard stays open", () => {
  const data = osm(GB, { points: [[0, 0], [30, 0], [30, 30]], tags: {} }, { points: [[30, 30], [0, 30], [0, 0]], tags: {} },
    { points: [[10, 10], [20, 10], [20, 20], [10, 20], [10, 10]], tags: {} });
  const ids = data.elements.filter(e => e.type === "way").map(e => e.id);
  // the two halves meet in equal places but different node ids: join them on shared ids as OSM does
  const [a, b] = data.elements.filter(e => e.type === "way");
  b.nodes[0] = a.nodes.at(-1); b.nodes[b.nodes.length - 1] = a.nodes[0];
  data.elements.push({ type: "relation", id: 99, tags: { type: "multipolygon", building: "yes" },
    members: [{ type: "way", ref: ids[0], role: "outer" }, { type: "way", ref: ids[1], role: "outer" }, { type: "way", ref: ids[2], role: "inner" }] });
  const [building] = buildScenery(data, GB, { country: "GB" }).buildings;
  assert.ok(building, "the ring was joined");
  let area = 0;
  building.footprint.forEach((p, i, ring) => { const q = ring[(i + 1) % ring.length]; area += p[0] * q[1] - q[0] * p[1]; });
  assert.ok(Math.abs(Math.abs(area / 2) - 800) < 20, `900 m2 less the 100 m2 courtyard, got ${area / 2}`);
});

test("heights and rail gauge follow the country where the map gives none; Taiwan is as before", () => {
  const house = { points: [[0, 0], [8, 0], [8, 8], [0, 8], [0, 0]], tags: { building: "house" } };
  const rail = { points: [[0, 20], [50, 20]], tags: { railway: "rail" } };
  assert.equal(buildScenery(osm(TW, house, rail), TW).buildings[0].height, 5);
  assert.equal(buildScenery(osm(GB, { ...house, tags: { building: "train_station", indoor: "corridor" } }), GB, { country: "GB" }).buildings.length, 0, "a floor plan");
  assert.equal(buildScenery(osm(TW, house, rail), TW).railways[0].gauge_m, undefined);
  const british = buildScenery(osm(GB, house), GB, { country: "GB" }).buildings[0];
  assert.deepEqual([british.levels, british.height, british.levels_typical], [2, 6, true], "two storeys to the eaves; the roof stands on them (building-abroad.test.mjs)");
  assert.equal(buildScenery(osm(GB, rail), GB, { country: "GB" }).railways[0].gauge_m, 1.435);
});

const across = (country, tags, nodeTags) => {
  const origin = country === "GB" ? GB : US;
  return buildScenery(osm(origin, { points: [[0, -5], [0, 0], [0, 5]], tags: { highway: "footway", footway: "crossing", ...tags }, nodeTags }), origin, { country }).crossings[0];
};

test("British and American crossings are painted by what the map says", () => {
  assert.equal(across("GB", { crossing: "traffic_signals", "crossing:markings": "dots" }).style, "studs");
  assert.equal(across("GB", { crossing: "zebra" }).style, "zebra");
  assert.equal(across("GB", { crossing_ref: "pelican" }).style, "studs");
  assert.equal(across("GB", { crossing: "uncontrolled" }).zebra, false, "no markings are recorded");
  assert.equal(across("GB", { crossing: "unmarked" }).zebra, false);
  assert.equal(across("GB", {}).zebra, false);
  assert.equal(across("GB", {}, { 1: { highway: "crossing", crossing_ref: "zebra" } }).style, "zebra", "the node on the way says so");
  assert.equal(across("US", { "crossing:markings": "lines" }).style, "lines");
  assert.equal(across("US", { "crossing:markings": "zebra" }).style, "bars");
  assert.equal(across("US", { "crossing:markings": "ladder" }).style, "ladder");
  assert.equal(across("US", { crossing: "unmarked" }).zebra, false);
});

test("crossing paint keeps each country's sizes; the Taiwanese bars are unchanged", () => {
  const road = [lane("a", 1, [-20, -1.625], [20, -1.625]), lane("b", 1, [20, 1.625], [-20, 1.625], "backward")];
  const line = [[0, -6], [0, 6]];
  const [tw] = zebraPlan(line, road, geometries(road));
  assert.ok(tw.bars.every(bar => Math.abs(Math.hypot(bar[1][0] - bar[0][0], bar[1][1] - bar[0][1]) - 4) < 1e-9));
  const size = (style) => zebraPlan(line, road, geometries(road), crossingPaint(style))[0].bars.map(bar =>
    [Math.hypot(bar[1][0] - bar[0][0], bar[1][1] - bar[0][1]), Math.hypot(bar[2][0] - bar[1][0], bar[2][1] - bar[1][1])]);
  assert.ok(size("zebra").every(([long, wide]) => long >= 2.4 && wide >= 0.5 && wide <= 0.715), "TSM ch.6 16.2.8-9");
  assert.ok(size("studs").every(([long, wide]) => long >= 0.095 && long <= 0.11 && wide >= 0.095 && wide <= 0.11), "TSM ch.6 15.9.2");
  assert.equal(size("lines").length, 2);
  assert.ok(size("lines").every(([long, wide]) => long >= 0.15 && long <= 0.61 && wide > 6), "MUTCD 3C.03");
  assert.ok(size("bars").every(([, wide]) => wide >= 0.3 && wide <= 0.61), "MUTCD 3C.06");
  assert.equal(size("ladder").length, size("bars").length + 2);
});

const bounds = polygon => [0, 1].map(k => [Math.min(...polygon.map(p => p[k])), Math.max(...polygon.map(p => p[k]))]);

test("give way: TSM 1003A double broken line and 1023A triangle in the lane that gives way only", () => {
  const road = [lane("in", 7, [-40, -1.625], [0, -1.625]), lane("out", 7, [0, 1.625], [-40, 1.625], "backward")];
  const { polygons, unplaced } = streetMarks({ lanes: road }, geometries(road), { give_way: [{ position: [0, 0], yaw: 0 }] }, { country: "GB" });
  assert.equal(unplaced.length, 0);
  assert.ok(polygons.length > 3 && polygons.every(({ points }) => bounds(points)[1][1] <= 0.01), "nothing in the other lane");
  const xs = polygons.flatMap(({ points }) => points.map(p => p[0]));
  assert.ok(Math.max(...xs) <= 0.2 && Math.min(...xs) < -6 && Math.min(...xs) > -7.5, `line, gap, 3.75 m triangle: ${Math.min(...xs)}`);
});

test("advanced stop line: drawn ahead of the simulated stop line at the mapped node, only where 4-7.5 m fit", () => {
  const road = [lane("in", 7, [-40, -1.625], [0, -1.625])];
  const map = { lanes: road, stop_lines: [{ id: "s", lane_id: "in", line_m: [[0, -3.25, 0], [0, 0, 0]] }] };
  const at = x => streetMarks(map, geometries(road), { asl: [{ id: 5, position: [x, 0] }] }, { country: "GB" });
  const placed = at(5.6);
  assert.equal(placed.unplaced.length, 0);
  const second = placed.polygons.find(({ points }) => Math.abs(bounds(points)[0][0] - 5.5) < 0.11 && Math.abs(bounds(points)[0][1] - 5.7) < 0.11);
  assert.ok(second, "a 200 mm line at the node");
  assert.ok(Math.abs(bounds(second.points)[1][1] - bounds(second.points)[1][0] - 3.25) < 0.01);
  assert.ok(placed.polygons.length > 3, "cycle symbol in the box");
  for (const x of [2, 12, -5]) assert.deepEqual([at(x).polygons.length, at(x).unplaced.length], [0, 1], `node at ${x} m`);
});

test("British zebra: give-way lines, zig-zags and beacons; shared-lane symbols only on mapped ways", () => {
  const road = [lane("a", 1, [-40, -1.625], [40, -1.625]), lane("b", 1, [40, 1.625], [-40, 1.625], "backward")];
  const zebras = zebraPlan([[0, -6], [0, 6]], road, geometries(road), crossingPaint("zebra")).map(plan => ({ ...plan, style: "zebra" })); // as buildScene passes them
  const marks = streetMarks({ lanes: road }, geometries(road), {}, { country: "GB", zebras });
  assert.equal(marks.beacons.length, 2);
  assert.ok(marks.beacons.every(([x, y]) => Math.abs(y) > 3.25 && Math.abs(x) < 3), "globes stand off the carriageway");
  const xs = marks.polygons.flatMap(({ points }) => points.map(p => p[0]));
  assert.ok(Math.max(...xs) > 15 && Math.min(...xs) < -15, "eight 2 m marks each way (TSRGD S14 Part 2 item 52)");
  assert.ok(marks.polygons.every(({ points }) => Math.max(...points.map(p => Math.abs(p[1]))) <= 3.25));
  assert.equal(streetMarks({ lanes: road }, geometries(road), {}, { country: "US", zebras: [] }).polygons.length, 0);
  const shared = streetMarks({ lanes: road }, geometries(road), { shared_ways: [1] }, { country: "US" });
  assert.ok(shared.polygons.length > 0 && shared.polygons.every(({ points }) => points.every(p => Math.abs(Math.abs(p[1]) - 1.625) < 0.8)));
  assert.equal(streetMarks({ lanes: road }, geometries(road), { shared_ways: [2] }, { country: "US" }).polygons.length, 0);
});

test("give way once where lane pieces follow one another; zig-zags go on over the next piece; no paint off the road", () => {
  const pieces = [lane("a", 7, [-40, -1.625], [-1, -1.625]), lane("b", 7, [-1, -1.625], [30, -1.625])];
  const once = streetMarks({ lanes: [pieces[0]] }, geometries([pieces[0]]), { give_way: [{ position: [0, 0], yaw: 0 }] }, { country: "GB" }).polygons.length;
  const twice = streetMarks({ lanes: pieces }, geometries(pieces), { give_way: [{ position: [0, 0], yaw: 0 }, { position: [0.4, -0.3], yaw: 0 }] }, { country: "GB" }).polygons.length;
  assert.equal(twice, once);
  const split = [lane("near", 1, [-8, -1.625], [8, -1.625]), lane("far", 1, [8, -1.625], [40, -1.625])];
  const zebras = [{ style: "zebra", line: [[0, -3.25], [0, 0]], yaw: 0, width: 3.25, laneIds: ["near"] }];
  const xs = streetMarks({ lanes: split }, geometries(split), {}, { country: "GB", zebras }).polygons.flatMap(({ points }) => points.map(p => p[0]));
  assert.ok(Math.max(...xs) > 15, `${Math.max(...xs)}`);
  const on = onCarriageway({ lanes: split }, geometries(split));
  assert.deepEqual([on([20, -1.6]), on([20, 1]), on([50, -1.6])], [true, false, false]);
});

test("zig-zags run on past a mouth no road joins, and end at the mouth of a crossroads", () => {
  const piece = (id, way, name, from, to, start, end) => ({ ...lane(id, way, from, to), source_name: name, source_highway: "primary", source_start_node: start, source_end_node: end });
  const move = (id, a, b) => ({ id, incoming_lane_id: a.id, outgoing_lane_id: b.id, source_node_id: "n", path_m: [a.centerline_m.at(-1), b.centerline_m[0]] });
  const west = piece("w", 1, "A", [-40, -1.625], [-6, -1.625], "w", "n"), east = piece("e", 1, "A", [6, -1.625], [40, -1.625], "n", "e");
  const south = piece("s", 2, "B", [0, -40], [0, -8], "s", "n"), north = piece("t", 2, "B", [0, 8], [0, 40], "n", "t");
  const zebras = [{ style: "zebra", line: [[-18, -3.25], [-18, 0]], yaw: 0, width: 3.25, laneIds: ["w"] }];
  const reach = (lanes, movements) => Math.max(...streetMarks({ lanes, movements }, geometries(lanes), {}, { country: "GB", zebras }).polygons.flatMap(({ points }) => points.map(p => p[0])));
  const open = reach([west, east], [move("m", west, east)]);
  assert.ok(open > -1, `${open}`);
  const crossed = reach([west, east, south, north], [move("m", west, east), move("b", south, north)]);
  assert.ok(crossed <= -5.6, `${crossed}`); // the lane ends at -6; a row may stand 0.3 m beyond (onCarriageway)
});

test("zig-zags end where their road meets another, though no lane or junction path says so", () => {
  // Road A is mapped only (no lanes), crossed at x = -4 by road B, mapped only as well.
  const mapped = [{ path: [[-40, -1.625, 0], [40, -1.625, 0]], width: 3.25 }, { path: [[-4, -30, 0], [-4, 30, 0]], width: 6 }];
  const zebras = [{ style: "zebra", line: [[-18, -3.25], [-18, 0]], yaw: 0, width: 3.25, laneIds: [] }];
  const xs = streetMarks({ lanes: [] }, new Map(), {}, { country: "GB", zebras, mapped }).polygons.flatMap(({ points }) => points.map(p => p[0]));
  assert.ok(Math.max(...xs) <= -6.6 && Math.max(...xs) > -12, `${Math.max(...xs)}`);
});

test("zig-zags: a zebra wider than its lane keeps the rows that have a mapped road under them", () => {
  const road = lane("z", 1, [-40, -1.625], [40, -1.625]), mapped = [{ path: [[-40, 0, 0], [40, 0, 0]], width: 7 }];
  const zebras = [{ style: "zebra", line: [[0, -3.5], [0, 3.5]], yaw: 0, width: 7, laneIds: ["z"] }];
  const ys = streetMarks({ lanes: [road] }, geometries([road]), {}, { country: "GB", zebras, mapped }).polygons.filter(({ points }) => points.some(p => Math.abs(p[0]) > 10)).flatMap(({ points }) => points.map(p => p[1]));
  assert.ok(Math.max(...ys) > 2.5, `${Math.max(...ys)}`);
});

test("zig-zags stop short of a stop line; no give-way triangle beyond the lane", () => {
  const road = lane("z", 1, [-8, -1.625], [40, -1.625]);
  const zebras = [{ style: "zebra", line: [[0, -3.25], [0, 0]], yaw: 0, width: 3.25, laneIds: ["z"] }];
  const reach = stops => Math.max(...streetMarks({ lanes: [road] }, geometries([road]), {}, { country: "GB", zebras, stops }).polygons.flatMap(({ points }) => points.map(p => p[0])));
  const stop = x => [{ lane_id: "z", line_m: [[x, -3.25], [x, 0]] }];
  assert.ok(reach([]) > 18);
  assert.ok(reach(stop(12)) <= 11.1 && reach(stop(12)) > 9, `${reach(stop(12))}`); // TSM ch.6 15.8.12: 1 m short of the line
  assert.equal(streetMarks({ lanes: [road] }, geometries([road]), {}, { country: "GB", zebras, stops: stop(5) }).polygons.every(({ points }) => points.every(p => p[0] < 4.1)), true);
  const short = lane("s", 7, [-3, -1.625], [-1, -1.625]);
  const marks = streetMarks({ lanes: [short] }, geometries([short]), { give_way: [{ id: 5, position: [0, 0], yaw: 0 }] }, { country: "GB" });
  assert.ok(marks.polygons.every(({ points }) => points.every(p => p[0] > -2)), "the lines only");
  assert.deepEqual(marks.unplaced.map(u => [u.kind, u.id]), [["give_way_triangle", 5]]);
});

test("zig-zags: a zebra mapped wider than its lane keeps the rows that have road under them", () => {
  const road = lane("z", 1, [-40, -1.625], [40, -1.625]);
  const zebras = [{ style: "zebra", line: [[0, -3.25], [0, 1.5]], yaw: 0, width: 4.75, laneIds: ["z"] }];
  const xs = streetMarks({ lanes: [road] }, geometries([road]), {}, { country: "GB", zebras }).polygons.flatMap(({ points }) => points.map(p => p[0]));
  assert.ok(Math.max(...xs) > 18 && Math.min(...xs) < -18);
});

test("zig-zags: a row that runs out of road does not shorten the other (TSM ch.6 15.8.13)", () => {
  const lanes = [lane("z", 1, [-40, -1.625], [40, -1.625]), lane("y", 2, [4.5, 1.625], [-4.5, 1.625])];
  const zebras = [{ style: "zebra", line: [[0, -3.25], [0, 3.25]], yaw: 0, width: 6.5, laneIds: ["z"] }];
  const points = streetMarks({ lanes }, geometries(lanes), {}, { country: "GB", zebras }).polygons.flatMap(p => p.points);
  assert.ok(Math.max(...points.filter(p => p[1] < -1).map(p => p[0])) > 18);
});

test("a cycle crossing is drawn by its country's rule: the walking crossing's tags decide which, and none is made up", () => {
  const way = (tags, nodeTags) => ({ points: [[0, -5], [0, 5]], tags: { highway: "cycleway", cycleway: "crossing", ...tags }, nodeTags });
  const read = (origin, country, tags, nodeTags) => buildScenery(osm(origin, way(tags, nodeTags)), origin, { country });
  // Taiwan (設置規則 §186-1): two lines, cycle symbols; a shared path too.
  assert.deepEqual(read(TW, null, { "crossing:markings": "yes", segregated: "no" }).cycle_crossings.map(c => c.rule), ["TW"]);
  assert.equal(read(TW, null, {}).cycle_crossings.length, 0, "nothing says it is painted");
  // Britain: a signalled cycle-only crossing has squares (diagram 1055.3); a shared one is a Toucan with studs; a
  // cycle track that only gives way has nothing across the road.
  const signalled = { crossing: "traffic_signals", "crossing:markings": "dots" };
  assert.deepEqual(read(GB, "GB", { ...signalled, foot: "no" }).cycle_crossings.map(c => c.rule), ["GB"]);
  const toucan = read(GB, "GB", { ...signalled, foot: "designated" });
  assert.deepEqual([toucan.cycle_crossings.length, toucan.crossings.map(c => c.style)], [0, ["studs"]]);
  const giveWay = read(GB, "GB", { crossing: "marked", "crossing:markings": "lines", foot: "no" });
  assert.deepEqual([giveWay.cycle_crossings.length, giveWay.crossings.length], [0, 0]);
  // United States (MUTCD 9E.13): crosswalk markings.
  const us = read(US, "US", { "crossing:markings": "yes" });
  assert.deepEqual([us.cycle_crossings.length, us.crossings.map(c => c.style)], [0, ["lines"]]);
});

test("cycle crossing paint stays on the road: Taiwan's two solid lines and symbols, Britain's squares", () => {
  const onRoad = ([x, y]) => Math.abs(y) < 4;
  const tw = cycleCrossingMarks({ line: [[0, -6], [0, 6]], rule: "TW" }, onRoad);
  const xs = tw.bars.flat().map(p => p[0]);
  assert.ok(Math.abs(Math.max(...xs) - 0.7) < 1e-6 && Math.abs(Math.min(...xs) + 0.7) < 1e-6, "1.2 m apart, 10 cm lines");
  assert.ok(tw.bars.flat().every(p => Math.abs(p[1]) < 4.2));
  assert.ok(tw.symbols.length > 0 && tw.symbols.flat().every(p => Math.abs(p[1]) < 4));
  const gb = cycleCrossingMarks({ line: [[0, -6], [0, 6]], rule: "GB" }, onRoad);
  const [first] = gb.bars;
  assert.ok(Math.abs(Math.hypot(first[1][0] - first[0][0], first[1][1] - first[0][1]) - 0.4) < 1e-6 && gb.bars.length < 24);
  assert.equal(gb.symbols.length, 0);
});

test("Britain: a crossing under signals is marked by studs, not stripes (TSM ch.6 11)", () => {
  const road = { id: "r", centerline_m: [[0, 0, 0], [40, 0, 0]], width_m: 3.5 };
  // the longest side of any painted triangle within 3 m of the crossing
  const longest = crosswalk => {
    const data = buildScene({ map: { lanes: [road], crosswalks: [crosswalk], coordinate_frame: { origin: GB }, import_metadata: { driving_side: "left" } } }, { showGuides: false }).opaque;
    let longest = 0;
    for (let i = 0; i < data.length; i += 30) {
      const p = [0, 10, 20].map(o => data.slice(i + o, i + o + 3));
      if (p.every(([x, y, z]) => Math.abs(x - 20) < 3 && Math.abs(y) < 1.7 && Math.abs(z - 0.035) < 1e-4))
        longest = Math.max(longest, ...p.map((q, k) => Math.hypot(q[0] - p[(k + 1) % 3][0], q[1] - p[(k + 1) % 3][1])));
    }
    return longest;
  };
  const crossing = { id: "c", path_m: [[20, -5, 0], [20, 5, 0]] };
  assert.ok(longest(crossing) > 1, `${longest(crossing)}`);
  const signalled = longest({ ...crossing, signal_group_id: "g" });
  assert.ok(signalled > 0.05 && signalled < 0.2, `${signalled}`);
});

test("zig-zags run on across the mouth of a side road on one side (TSM ch.6 15.8.11), and stop at the major road a minor one ends in (15.8.12)", () => {
  const zebra = x => [{ style: "zebra", line: [[x, -3.25], [x, 0]], yaw: 0, width: 3.25, laneIds: [] }];
  const xs = (mapped, x) => streetMarks({ lanes: [] }, new Map(), {}, { country: "GB", zebras: zebra(x), mapped }).polygons.flatMap(({ points }) => points.map(p => p[0]));
  const own = { path: [[-40, -1.625, 0], [40, -1.625, 0]], width: 3.25 };
  const side = { path: [[-4, -30, 0], [-4, -1.625, 0]], width: 6 };
  assert.ok(Math.max(...xs([own, side], -18)) > -1, `${Math.max(...xs([own, side], -18))}`);
  // Our road ends at x = 0 in a road going through.
  const ends = { path: [[-40, -1.625, 0], [0, -1.625, 0]], width: 3.25 }, major = { path: [[0, -30, 0], [0, 30, 0]], width: 7 };
  assert.ok(Math.max(...xs([ends, major], -8)) <= -3.4);
});

test("a stand-alone signalled crossing: zig-zags from the stop line back on the approach, from the studs on the exit; no give way, no globe", () => {
  const road = [lane("a", 1, [-40, -1.625], [40, -1.625]), lane("b", 1, [40, 1.625], [-40, 1.625], "backward")];
  const zebras = [{ style: "signal", line: [[0, -3.25], [0, 3.25]], yaw: 0, width: 6.5, laneIds: ["a", "b"] }];
  const stops = [{ lane_id: "a", line_m: [[-4, -3.25], [-4, 0]] }, { lane_id: "b", line_m: [[4, 0], [4, 3.25]] }];
  const marks = streetMarks({ lanes: road }, geometries(road), {}, { country: "GB", zebras, stops });
  assert.equal(marks.beacons.length, 0);
  const left = marks.polygons.filter(({ points }) => points.every(p => p[1] < -2)).flatMap(({ points }) => points.map(p => p[0]));
  assert.ok(Math.min(...left) < -18, "approach: eight marks behind the line");
  assert.ok(Math.max(...left) > 16, "exit");
  assert.ok(!left.some(x => x > -4.1 && x < 1.5), `${left.filter(x => x > -4.1 && x < 1.5)}`);
});

test("a British zebra with no signals is striped from the surroundings though the simulated map has the crossing", () => {
  const road = { id: "r", centerline_m: [[-40, 0, 0], [40, 0, 0]], width_m: 3.5, allowed_types: ["car"] };
  const map = { lanes: [road], crosswalks: [{ id: "c", path_m: [[0, -3, 0], [0, 3, 0]] }], coordinate_frame: { origin: GB }, import_metadata: { driving_side: "left" } };
  const built = buildScene({ map }, { showGuides: false, crossings: [{ line: [[0, -3], [0, 3]], zebra: true, style: "zebra" }] });
  assert.deepEqual(built.zebras.map(zebra => zebra.style), ["zebra"]);
});

test("zig-zags that would end in a side road's mouth go on to its far kerb (TSM ch.6 15.8.11)", () => {
  const own = { path: [[-60, -1.625, 0], [60, -1.625, 0]], width: 3.25 }, side = { path: [[-19, -30, 0], [-19, -1.625, 0]], width: 6 };
  const zebras = [{ style: "zebra", line: [[0, -3.25], [0, 0]], yaw: 0, width: 3.25, laneIds: [] }];
  const xs = streetMarks({ lanes: [] }, new Map(), {}, { country: "GB", zebras, mapped: [own, side] }).polygons.flatMap(({ points }) => points.map(p => p[0]));
  assert.ok(Math.min(...xs) <= -22 && Math.min(...xs) > -25, `${Math.min(...xs)}`);
});

test("a stand-alone crossing's zig-zags run along the kerbs, though its mapped line reaches past them", () => {
  const road = [{ id: "a", centerline_m: [[-40, -1.75, 0], [40, -1.75, 0]], width_m: 3.5 }, { id: "b", centerline_m: [[40, 1.75, 0], [-40, 1.75, 0]], width_m: 3.5 }];
  const map = { lanes: road, crosswalks: [{ id: "c", signal_group_id: "g", path_m: [[0, -7, 0], [0, 7, 0]] }], coordinate_frame: { origin: GB }, import_metadata: { driving_side: "left" } };
  const data = buildScene({ map }, { showGuides: false }).opaque;
  const ys = new Set();
  for (let i = 0; i < data.length; i += 10) if (Math.abs(data[i] - 15) < 6 && Math.abs(Math.hypot(data[i + 3], data[i + 4], data[i + 5]) - (1 + MATERIAL.paint)) < 1e-6 && data[i + 2] > 0.02) ys.add(Math.round(data[i + 1]));
  assert.ok([...ys].some(y => y <= -2) && [...ys].some(y => y >= 2), `${[...ys]}`);
});

test("the give-way line stands 1.1 m from the stripes though the lane ends short of the crossing (TSM ch.6 16.2.11)", () => {
  const short = lane("a", 1, [-40, -1.625], [-5.3, -1.625]);
  const zebras = [{ style: "zebra", line: [[0, -3.25], [0, 0]], yaw: 0, width: 3.25, laneIds: ["a"] }];
  const give = streetMarks({ lanes: [short] }, geometries([short]), {}, { country: "GB", zebras }).polygons
    .filter(({ points }) => Math.abs(points[0][0] - points[2][0]) < 0.25 && Math.abs(points[0][1] - points[2][1]) > 0.3).flatMap(({ points }) => points.map(p => p[0]));
  assert.ok(give.length > 0 && Math.abs(Math.max(...give) + 2.5) < 0.05, `${Math.max(...give)}`);
});

// TSM ch.6 15.8.17: no other marking in a controlled area. The lanes are cut into pieces, as imports cut them.
test("no other line stands within a crossing's zig-zags, whole dashes too, on lanes that do not reach the crossing", () => {
  const piece = (id, from, to, y, direction) => ({ id, centerline_m: [[from, y, 0], [to, y, 0]], width_m: 3.5, source_way_id: 1, source_segment_id: 1, source_direction: direction, source_lane_index: 0, source_lane_count: 1, source_highway: "tertiary", source_speed_mps: 13 });
  const road = [piece("a1", -60, -9, 1.75, "forward"), piece("a2", -9, 3, 1.75, "forward"), piece("a3", 3, 11, 1.75, "forward"), piece("a4", 11, 60, 1.75, "forward"),
    piece("b1", 60, 14, -1.75, "backward"), piece("b2", 14, -15, -1.75, "backward"), piece("b3", -15, -60, -1.75, "backward")];
  const movements = [["a1", "a2"], ["a2", "a3"], ["a3", "a4"], ["b1", "b2"], ["b2", "b3"]].map(([from, to]) => {
    const [a, b] = [road.find(item => item.id === from), road.find(item => item.id === to)];
    return { id: `${from}-${to}`, incoming_lane_id: from, outgoing_lane_id: to, path_m: [a.centerline_m.at(-1), b.centerline_m[0]] };
  });
  const map = { lanes: road, movements, crosswalks: [{ id: "c", signal_group_id: "g", path_m: [[0, -3.5, 0], [0, 3.5, 0]] }], coordinate_frame: { origin: GB }, import_metadata: { driving_side: "left" } };
  const lineVertices = built => {
    const own = built.street.polygons.flatMap(({ points }) => points), drawn = v => own.some(p => Math.hypot(p[0] - v[0], p[1] - v[1]) < 0.01);
    const out = [], data = built.opaque;
    for (let i = 0; i < data.length; i += 30) {
      const tri = [0, 10, 20].map(k => data.slice(i + k, i + k + 6));
      if (Math.abs(Math.hypot(tri[0][3], tri[0][4], tri[0][5]) - 1 - MATERIAL.paint) > 1e-3) continue;
      if (!tri.every(drawn)) out.push(...tri);
    }
    return out;
  };
  const bare = buildScene({ map: { ...map, crosswalks: [] } }, { showGuides: false });
  assert.ok(lineVertices(bare).some(v => Math.abs(v[1]) < 0.2 && Math.abs(v[0] - 16) < 3), "the road has a centre line without the crossing");
  const built = buildScene({ map }, { showGuides: false });
  const reach = built.street.polygons.flatMap(({ points }) => points.map(p => p[0]));
  const from = Math.min(...reach), to = Math.max(...reach);
  assert.ok(from < -18 && to > 18, `zig-zags stand: ${from} to ${to}`);
  // A line's strip has its corners at its two ends only: a dash that spans an end of the area has them on both sides of it.
  const inside = lineVertices(built).filter(v => v[0] > from + 0.02 && v[0] < to - 0.02 && Math.abs(v[0]) > 3 && Math.abs(v[1]) < 3.4);
  assert.deepEqual(inside.map(v => `${v[0].toFixed(1)},${v[1].toFixed(1)}`), []);
  const centre = lineVertices(built).filter(v => Math.abs(v[1]) < 0.2);
  assert.ok(centre.some(v => v[0] > to) && centre.some(v => v[0] < from), "the centre line goes on beyond");
  // Whole dashes of the 2 m mark / 4 m gap line, none cut short at an end of the area.
  const lengths = centre.filter((_, i) => i % 6 === 0).map((_, i) => { const xs = centre.slice(i * 6, i * 6 + 6).map(v => v[0]); return +(Math.max(...xs) - Math.min(...xs)).toFixed(2); })
    .filter(length => length > 0);
  assert.ok(Math.max(...lengths) === 2, `gb_centre dashes: ${[...new Set(lengths)]}`);
});

// Marks (four corners, 100 mm wide) and terminal lines (600 x 200 mm) of the zig-zags, as [along, across] corners.
const zigzags = marks => {
  const boxes = marks.polygons.filter(({ points }) => points.length === 4).map(({ points }) => ({ xs: points.map(p => p[0]), ys: points.map(p => p[1]) }))
    .map(({ xs, ys }) => ({ x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }));
  return { marks: boxes.filter(b => Math.abs(b.y1 - b.y0 - 0.5) < 1e-6 && b.x1 - b.x0 > 0.9), terminals: boxes.filter(b => Math.abs(b.y1 - b.y0 - 0.6) < 1e-6 && Math.abs(b.x1 - b.x0 - 0.2) < 1e-6) };
};
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 0.006, `${what}: ${a} for ${b}`);

test("zig-zags to diagram 1001.3: 500 mm over all, 250 mm from the kerb, a terminal line, the middle row where the centre line would be", () => {
  const road = [{ id: "a", centerline_m: [[-40, -1.25, 0], [40, -1.25, 0]], width_m: 4.5 }, { id: "b", centerline_m: [[40, 2.25, 0], [-40, 2.25, 0]], width_m: 2.5 }];
  const zebras = [{ style: "zebra", line: [[0, -3.5], [0, 3.5]], yaw: 0, width: 7, laneIds: ["a", "b"] }];
  const found = zigzags(streetMarks({ lanes: road }, geometries(road), {}, { country: "GB", zebras }));
  const side = found.marks.filter(b => b.x0 > 0), rows = [...new Set(side.map(b => b.y0.toFixed(2)))].sort((a, b) => a - b);
  assert.deepEqual(rows, ["-3.25", "0.75", "2.75"], "250 mm from each kerb, and on the line between the lanes");
  const row = side.filter(b => Math.abs(b.y0 + 3.25) < 1e-6).sort((a, b) => a.x0 - b.x0);
  assert.equal(row.length, 8);
  near(row[0].x0, 2.85, "150 mm past the give way line, whose far edge is 2.7 m out");
  near(row[0].x1 - row[0].x0, 1.979, "a 2 m mark along the road");
  near(row[1].x0 - row[0].x1, 0.15, "gap");
  const [end] = found.terminals.filter(b => b.x0 > 0 && b.y0 < -3);
  near(end.x0 - row.at(-1).x1, 0.15, "the terminal line's gap");
  near(end.x1, 2.5 + 17.585, "the marked length of eight marks");
});

test("short rows of zig-zags take their number of marks from table 15-2, the lower one on a boundary", () => {
  const road = [lane("a", 1, [-40, -1.75], [40, -1.75]), lane("b", 1, [40, 1.75], [-40, 1.75], "backward")];
  const zebras = [{ style: "zebra", line: [[0, -3.5], [0, 3.5]], yaw: 0, width: 7, laneIds: ["a", "b"] }];
  // A stop line `at` metres out leaves 1 m clear: the marked length, from the give way line's near edge, is at - 3.5.
  const count = at => zigzags(streetMarks({ lanes: road }, geometries(road), {}, { country: "GB", zebras, stops: [{ lane_id: "a", line_m: [[at, -3.5], [at, 0]] }] }))
    .marks.filter(b => b.x0 > 0 && b.y0 < -3).length;
  for (const [length, marks] of [[2.6, 0], [2.8, 2], [4.5, 2], [4.6, 3], [9, 4], [13.1, 7], [15.5, 7], [15.6, 8]]) assert.equal(count(length + 3.5), marks, `${length} m`);
});

test("a road 6 m or less has the warning line of diagram 1004 where a wider one has the middle zig-zag (TSM ch.6 15.8.3)", () => {
  const made = (width, fast) => {
    const road = [lane("a", 1, [-40, -width / 4], [40, -width / 4]), lane("b", 1, [40, width / 4], [-40, width / 4], "backward")]
      .map(item => ({ ...item, width_m: width / 2, ...(fast && { source_speed_mps: 25 }) }));
    const zebras = [{ style: "zebra", line: [[0, -width / 2], [0, width / 2]], yaw: 0, width, laneIds: ["a", "b"] }];
    const marks = streetMarks({ lanes: road }, geometries(road), {}, { country: "GB", zebras });
    const dashes = marks.polygons.map(({ points }) => ({ xs: points.map(p => p[0]), ys: points.map(p => p[1]) }))
      .filter(({ xs, ys }) => Math.min(...xs) > 0 && Math.max(...ys.map(Math.abs)) < 0.06).map(({ xs }) => [Math.min(...xs), Math.max(...xs)]).sort((a, b) => a[0] - b[0]);
    return { marks, dashes };
  };
  const narrow = made(5.8);
  near(narrow.dashes[0][0], 2.85, "from 150 mm past the give way line");
  assert.deepEqual(narrow.dashes.map(([a, b]) => +(b - a).toFixed(2)), [4, 4, 4]);
  near(narrow.dashes[1][0] - narrow.dashes[0][1], 2, "gap");
  assert.ok(narrow.dashes.at(-1)[1] <= narrow.marks.controlled.find(area => area.yaw === 0).reach);
  assert.equal(zigzags(narrow.marks).marks.filter(b => b.x0 > 0 && Math.abs(b.y0 + 0.25) < 0.01).length, 0, "no middle zig-zag");
  assert.deepEqual(made(5.8, true).dashes.map(([a, b]) => +(b - a).toFixed(2)), [6, 6], "over 40 mph: 1004.1");
  assert.deepEqual(made(6.5).dashes, []);
});

test("on a narrow mapped road with no lanes, the warning line takes the place of the painted centre line", () => {
  const zebras = [{ style: "zebra", line: [[0, -3], [0, 3]], yaw: 0, width: 6, laneIds: [] }];
  const dash = x => ({ color: "white", points: [[x, -0.05], [x + 4, -0.05], [x + 4, 0.05], [x, 0.05]] });
  const made = centrePaint => streetMarks({ lanes: [] }, new Map(), {}, { country: "GB", zebras, mapped: [{ path: [[-40, 0], [40, 0]], width: 6 }], centrePaint })
    .polygons.filter(({ points }) => Math.min(...points.map(p => p[0])) > 2.6 && points.every(p => Math.abs(p[1]) < 0.06)).length;
  assert.equal(made([dash(3), dash(9), dash(15)]), 3);
  assert.equal(made([]), 0, "none where the road has no centre line");
});

test("on a multi-lane approach the lane lines are zig-zags too (TSM ch.6 15.8.3)", () => {
  const rows = (width, ys) => {
    const road = ys.map(([y, way], i) => ({ ...lane(`l${i}`, 1, [-40 * way, y], [40 * way, y]), width_m: width / ys.length }));
    const zebras = [{ style: "zebra", line: [[0, -width / 2], [0, width / 2]], yaw: 0, width, laneIds: road.map(item => item.id) }];
    const marks = zigzags(streetMarks({ lanes: road }, geometries(road), {}, { country: "GB", zebras })).marks;
    // The right-hand guide line of each row on one side of the crossing.
    return [...new Set(marks.filter(b => b.x0 > 0).map(b => b.y0.toFixed(2)))].map(Number).sort((a, b) => a - b);
  };
  assert.deepEqual(rows(13, [[-4.875, 1], [-1.625, 1], [1.625, -1], [4.875, -1]]), [-6.25, -3.5, -0.25, 3, 5.75]);
  assert.deepEqual(rows(9.75, [[-3.25, 1], [0, 1], [3.25, 1]]), [-4.63, -1.88, 1.38, 4.13], "one-way: a row on each lane line");
  assert.deepEqual(rows(6, [[-1.5, 1], [1.5, 1]]), [-2.75, -0.25, 2.25], "a narrow multi-lane approach too");
  assert.deepEqual(rows(6, [[-1.5, 1], [1.5, -1]]), [-2.75, 2.25], "but a narrow two-way road has no middle row");
});

test("road symbols do not stand in a controlled area (TSM ch.6 15.7.7, 15.8.17)", () => {
  const zebras = [{ style: "zebra", line: [[0, 0.2], [0, 3.3]], yaw: 0, width: 3.1, laneIds: ["a"] }];
  // A shared lane's cycle symbol stands at the lane's middle, x.
  const made = (x, shared_ways) => {
    const road = [lane("a", 7, [x - 30, 1.75], [x + 30, 1.75])];
    return streetMarks({ lanes: road }, geometries(road), { shared_ways }, { country: "GB", zebras }).polygons.length;
  };
  assert.ok(made(8, []) > 20, "the zig-zags stand");
  assert.equal(made(8, [7]), made(8, []), "none 8 m from the crossing");
  assert.ok(made(28, [7]) > made(28, []), "one 28 m away");
});

// Painted corners that are no part of the crossing's own marks, within its zig-zags and between the kerb rows.
function strangers(map, options) {
  const built = buildScene({ map }, { showGuides: false, ...options });
  const own = built.street.polygons.filter(({ points }) => points.length === 4).flatMap(({ points }) => points), data = built.opaque, out = [];
  for (let i = 0; i < data.length; i += 30) {
    const tri = [0, 10, 20].map(k => data.slice(i + k, i + k + 6));
    if (Math.abs(Math.hypot(tri[0][3], tri[0][4], tri[0][5]) - 1 - MATERIAL.paint) > 1e-3) continue;
    if (!tri.every(v => own.some(p => Math.hypot(p[0] - v[0], p[1] - v[1]) < 0.01))) out.push(...tri);
  }
  const ends = built.street.controlled.map(({ mid, yaw, reach }) => mid[0] + Math.cos(yaw) * reach);
  return { out, from: Math.min(...ends), to: Math.max(...ends) };
}

test("bus lane words and lane arrows keep out of the zig-zags", () => {
  const piece = (id, from, to, y, extra) => ({ id, centerline_m: [[from, y, 0], [to, y, 0]], width_m: 3.5, source_way_id: 1, source_segment_id: 1, source_direction: "forward",
    source_lane_index: 0, source_lane_count: 2, source_highway: "tertiary", source_speed_mps: 13, ...extra });
  const road = [piece("a1", -90, -9, 1.75), piece("a2", -9, 80, 1.75, { source_segment_id: 2 }), piece("k1", -90, 3, 5.25, { source_lane_index: 1 }), piece("k2", 3, 80, 5.25, { source_segment_id: 2, source_lane_index: 1, allowed_types: ["bus"] })];
  const movements = [["a1", "a2"], ["k1", "k2"]].map(([from, to]) => ({ id: `${from}-${to}`, incoming_lane_id: from, outgoing_lane_id: to, path_m: [road.find(l => l.id === from).centerline_m.at(-1), road.find(l => l.id === to).centerline_m[0]] }));
  const map = { lanes: road, movements, crosswalks: [{ id: "c", signal_group_id: "g", path_m: [[0, 0, 0], [0, 7, 0]] }],
    stop_lines: [{ id: "s", lane_id: "a1", line_m: [[-9, 0, 0], [-9, 3.5, 0]] }], signal_groups: [{ id: "g", stop_line_ids: ["s"] }],
    coordinate_frame: { origin: GB }, import_metadata: { driving_side: "left" } };
  const { out, from, to } = strangers(map, { marks: { turn_lanes: [{ id: 1, tags: { "turn:lanes:forward": "through" } }] } });
  assert.deepEqual(out.filter(v => v[0] > from + 0.02 && v[0] < to - 0.02 && Math.abs(v[0]) > 3 && Math.abs(v[0] + 9) > 0.15).map(v => `${v[0].toFixed(1)},${v[1].toFixed(1)}`), []);
  assert.ok(out.some(v => v[0] > to && Math.abs(v[1] - 5.25) < 1.5), "BUS LANE is painted past the area");
  assert.ok(out.some(v => v[0] < from && Math.abs(v[1] - 1.75) < 0.5), "the arrow is painted before it");
});
