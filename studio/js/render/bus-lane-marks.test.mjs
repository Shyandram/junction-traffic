// Bus lanes as they are painted (bus-lane-marks.js): 道路交通標誌標線號誌設置規則 §174, §175; Traffic Signs Manual ch.3 9.3, ch.11 11.7.
import assert from "node:assert/strict";
import test from "node:test";
import { busLaneSymbols, busSetbacks } from "./bus-lane-marks.js";
import { importedNeighbours, isBusLane } from "./imported-lines.js";
import { MARKING_SPEC, planLaneMarkings } from "./road-markings.js";
import { buildScene, laneGeometry } from "./scene-builder.js";

const TAIPEI = { origin_lat: 25.0, origin_lon: 121.5 }, LONDON = { origin_lat: 51.5, origin_lon: -0.12 };
const W = 3.25, BUS = { allowed_types: ["bus"] };
// One eastbound lane (x = station, the driver's right is -y) whose centre is at y.
const lane = (id, index, count, y, x0 = 0, x1 = 100, extra = {}) => ({ id, centerline_m: [[x0, y, 0], [(x0 + x1) / 2, y, 0], [x1, y, 0]], width_m: W, allowed_types: ["car", "motorcycle"],
  successors: [], source_way_id: 1, source_segment_id: extra.seg ?? "s", source_direction: "forward", source_lane_index: index, source_lane_count: count, source_highway: "primary", source_name: "A", source_speed_mps: 13.3, ...extra });
const mapOf = (lanes, { frame = TAIPEI, side = "right", stops = [], signals = stops, movements = [] } = {}) => ({ lanes, coordinate_frame: frame, import_metadata: { driving_side: side }, movements,
  stop_lines: stops.map(id => ({ id: `stop:${id}`, lane_id: id })), signal_groups: signals.length ? [{ id: "g", stop_line_ids: signals.map(id => `stop:${id}`) }] : [] });
const geometriesOf = map => new Map(map.lanes.map(item => [item.id, laneGeometry(item)]));
const plan = map => planLaneMarkings(map, geometriesOf(map)).lines;
const symbols = (map, options) => busLaneSymbols(map, geometriesOf(map), options);
const span = points => [Math.min(...points.map(p => p[0])), Math.max(...points.map(p => p[0])), Math.min(...points.map(p => p[1])), Math.max(...points.map(p => p[1]))];
const xs = line => [line.points[0][0], line.points.at(-1)[0]].map(Math.round);
const at = (lines, y) => lines.filter(line => Math.abs(line.points[0][1] - y) < 1e-6);
// Taipei: eastbound, the bus lane at the median is the leftmost (greatest y).
const taipei = (extra = {}) => [lane("a", 0, 3, 0), lane("b", 1, 3, W), lane("c", 2, 3, 2 * W, 0, 100, { ...BUS, ...extra })];
// London: drive on the left, so the nearside (kerb) is the left of travel (+y); `near` puts the bus lane there, else offside.
const london = (near = true, extra = {}) => [lane("a", 0, 2, 0, 0, 100, near ? {} : BUS), lane("b", 1, 2, W, 0, 100, near ? BUS : {})]
  .map(item => ({ ...item, ...(isBusLane(item) && extra) }));
const GB = { frame: LONDON, side: "left" };

test("a bus lane is one that takes a bus and no car", () => {
  assert(isBusLane({ allowed_types: ["bus", "bicycle"] }) && isBusLane(BUS));
  assert(!isBusLane({ allowed_types: ["car", "bus"] }) && !isBusLane({ allowed_types: ["motorcycle"] }) && !isBusLane({}));
});

test("§174: double solid white between a bus lane and the general lane, and no lane line under it", () => {
  const lines = plan(mapOf(taipei()));
  const between = at(lines, 1.5 * W);
  assert.deepEqual(between.map(line => [line.style, line.offset]), [["lane_double_solid", 0.1], ["lane_double_solid", -0.1]]);
  assert(between.every(line => xs(line).join() === "0,100"));
  assert.deepEqual(at(lines, 0.5 * W).map(line => line.style), ["lane_dashed"]);
});

test("between two bus lanes the ordinary lane line stays", () => {
  const lanes = taipei();
  lanes[1].allowed_types = ["bus"];
  assert.deepEqual(at(plan(mapOf(lanes)), 1.5 * W).map(line => line.style), ["lane_dashed"]);
});

test("TSM 9.3.2: one continuous 250 mm line, 300 mm from 40 mph, whichever side the bus lane is on", () => {
  for (const near of [true, false]) {
    const lines = at(plan(mapOf(london(near), GB)), W / 2);
    assert.deepEqual(lines.map(line => line.style), ["gb_bus"]);
    assert.deepEqual(xs(lines[0]), [0, 100]);
  }
  assert.equal(MARKING_SPEC.gb_bus.width, 0.25);
  assert.equal(MARKING_SPEC.gb_bus.dash, null);
  assert.deepEqual(at(plan(mapOf(london(true, { source_speed_mps: 17.9 }), GB)), W / 2).map(line => line.style), ["gb_bus_wide"]);
  assert.equal(MARKING_SPEC.gb_bus_wide.width, 0.30);
});

test("TSM 9.3.10, ch.6 6.11.3: at signals the line stops short by twice the 7 s minimum green", () => {
  const map = mapOf(london(true), { ...GB, stops: ["a", "b"] });
  const lines = at(plan(map), W / 2);
  assert.deepEqual(lines.map(line => [line.style, ...xs(line)]), [["gb_bus", 0, 86], ["gb_warning", 86, 100]]);
  assert.equal(busSetbacks(map, geometriesOf(map)).get("b"), 14);
});

test("TSM 9.3.10 d: up to the stop line where the bus lane goes on and nothing turns across it", () => {
  const lanes = london(true, { successors: ["on"] });
  lanes.push(lane("on", 1, 2, W, 120, 200, { ...BUS, seg: "t" }));
  const map = mapOf(lanes, { ...GB, stops: ["a", "b"] });
  assert.equal(busSetbacks(map, geometriesOf(map)).get("b"), 0);
  // a left turn from the general lane crosses the nearside bus lane
  map.lanes.push(lane("side", 0, 1, 40, 110, 110, { seg: "u", centerline_m: [[110, 10, 0], [110, 60, 0]] }));
  map.movements = [{ incoming_lane_id: "a", outgoing_lane_id: "side" }];
  assert.equal(busSetbacks(map, geometriesOf(map)).get("b"), 14);
});

// The bus lane goes on past `gap` metres of unpainted ground; a side road (way 2) may leave there.
const beyond = (sideRoad) => {
  const lanes = london(true, { successors: ["on"] });
  lanes.push(lane("on", 1, 2, W, 120, 200, { ...BUS, seg: "t", source_way_id: 3 }));
  if (sideRoad) lanes.push(lane("side", 0, 1, 40, 110, 110, { seg: "u", source_way_id: 2, centerline_m: [[110, 10, 0], [110, 60, 0]] }));
  return mapOf(lanes, { ...GB, movements: [{ incoming_lane_id: "b", outgoing_lane_id: "on" }, ...(sideRoad ? [{ incoming_lane_id: "a", outgoing_lane_id: "side" }] : [])] });
};

test("TSM 9.3.13, figure 9-1: 10 m before a side road a nearside lane's line ends, with no line in the gap", () => {
  const map = beyond(true);
  assert.equal(busSetbacks(map, geometriesOf(map)).get("b"), 10);
  assert.deepEqual(at(plan(map), W / 2).filter(line => line.points[0][0] < 100).map(line => [line.style, ...xs(line)]), [["gb_bus", 0, 90]]);
});

test("TSM 9.3.9: where the road only goes on as another way there is no junction and no set-back", () => {
  const map = beyond(false);
  assert.equal(busSetbacks(map, geometriesOf(map)).get("b"), 0);
  assert.equal(busSetbacks(mapOf(london(true), GB), geometriesOf(mapOf(london(true), GB))).get("b"), 0);
});

test("§174: on a piece too short for a second diamond the name is still written where the lane goes on beyond the junction", () => {
  const short = extra => lane("c", 2, 3, 2 * W, 0, 29, { ...BUS, ...extra });
  const goesOn = [lane("a", 0, 3, 0, 0, 29), lane("b", 1, 3, W, 0, 29), short({ successors: ["on"] }), lane("on", 2, 3, 2 * W, 50, 80, { ...BUS, seg: "t" })];
  assert.deepEqual(symbols(mapOf(goesOn)).filter(item => item.laneId === "c").map(item => item.kind), ["diamond", "text"]);
  assert.deepEqual(symbols(mapOf([...goesOn.slice(0, 2), short()])).map(item => item.kind), ["diamond"]);
});

test("§174, §175: a diamond at the start, then every 31.5 m, with 公車專用 between each two, 公 farthest", () => {
  const items = symbols(mapOf(taipei()));
  const diamonds = items.filter(item => item.kind === "diamond"), words = items.filter(item => item.kind === "text");
  assert(items.every(item => item.laneId === "c"));
  assert.deepEqual(diamonds.map(item => item.from), [1, 32.5, 64, 95.5]);
  const [x0, x1, y0, y1] = span(diamonds[0].polygons.flat());
  assert(Math.abs(x1 - x0 - 2.5) < 1e-6 && Math.abs(y1 - y0 - 1) < 1e-6 && Math.abs((y0 + y1) / 2 - 2 * W) < 1e-6);
  assert.deepEqual(words.map(item => [item.text, item.from, item.to]), [["公車專用", 11.5, 24.5], ["公車專用", 43, 56], ["公車專用", 74.5, 87.5]]);
  const glyphs = words[0].glyphs;
  assert.deepEqual(glyphs.map(glyph => glyph.char), ["用", "專", "車", "公"]);
  for (const [i, glyph] of glyphs.entries()) {
    const [a, b, c, d] = span(glyph.polygons.flat());
    assert(a >= 11.5 + i * 3.5 - 0.15 && b <= 11.5 + i * 3.5 + 2.65, `${glyph.char} ${a} ${b}`);
    assert(d - c > 0.8 && d - c <= 1.1, `${glyph.char} width ${d - c}`);
  }
});

test("TSM 9.3.8, 11.7: BUS LANE once, BUS farther than LANE, 1.6 m letters; 2.8 m over 40 mph", () => {
  const items = symbols(mapOf(london(), GB));
  assert.equal(items.length, 1);
  const [{ text, glyphs, from, to }] = items;
  assert.equal(text, "BUS LANE");
  assert.equal(glyphs.map(glyph => glyph.char).join(""), "LANEBUS");
  const near = span(glyphs.slice(0, 4).flatMap(glyph => glyph.polygons.flat())), far = span(glyphs.slice(4).flatMap(glyph => glyph.polygons.flat()));
  assert(Math.abs(near[1] - near[0] - 1.6) < 0.05 && Math.abs(far[1] - far[0] - 1.6) < 0.1 && far[0] > near[1]);
  assert(Math.abs(near[3] - near[2] - 2.17) < 0.35, `LANE ${near[3] - near[2]} m wide`);
  assert(to - from > 4 && to - from < 4.5);
  // not mirrored: L stands at the driver's left and its foot runs to the right (-y) at the near end
  const L = glyphs[0].polygons.flat(), foot = span(L.filter(p => p[0] < near[0] + 0.1)), top = span(L.filter(p => p[0] > near[1] - 0.1));
  assert(foot[2] < top[2] - 0.15 && Math.abs(foot[3] - top[3]) < 0.02, `foot ${foot} top ${top}`);
  const fast = symbols(mapOf(london(true, { source_speed_mps: 20 }), GB))[0];
  assert(fast.to - fast.from > 7);
});

test("no words or diamonds over a stop line, a crossing or other paint: they move on whole or are left out", () => {
  const stopLine = [[99, 2 * W - W / 2, 0], [99, 2 * W + W / 2, 0]];
  const zebra = [[0, 2 * W - 1, 0], [6, 2 * W - 1, 0], [6, 2 * W - 0.5, 0], [0, 2 * W - 0.5, 0]];
  const items = symbols(mapOf(taipei(), { stops: ["c"] }), { avoid: [stopLine, zebra] });
  assert(items.length && items.every(item => item.from >= 6 && item.to <= 98.5), JSON.stringify(items.map(item => [item.from, item.to])));
  const crossed = ([x]) => x < 6 || x > 40;
  assert(symbols(mapOf(taipei()), { crossed }).every(item => item.from >= 6 && item.to <= 40));
  assert.deepEqual(symbols(mapOf(taipei({ centerline_m: [[0, 2 * W, 0], [3, 2 * W, 0]] }))), []);
});

test("a road all of buses gets no BUS LANE in Britain, and a lane that takes cars gets nothing anywhere", () => {
  assert.deepEqual(symbols(mapOf([lane("c", 0, 1, 0, 0, 100, BUS)], GB)), []);
  assert(symbols(mapOf([lane("c", 0, 1, 0, 0, 100, BUS)])).some(item => item.text === "公車專用"));
  for (const options of [{}, GB]) {
    const map = mapOf([lane("a", 0, 2, 0), lane("b", 1, 2, W, 0, 100, { allowed_types: ["car", "motorcycle", "bus"] })], options);
    assert.deepEqual(symbols(map), []);
    assert(!plan(map).some(line => /bus|double/.test(line.style)));
  }
});

test("the built scene: asphalt under the bus lane, the blue only in the plain view's layer, one line, no zone dashes", () => {
  const map = mapOf(taipei());
  map.lane_change_zones = [{ id: "z", source_lane_id: "b", target_lane_id: "c", source_s_m: [0, 100], marking_style: "dashed" }];
  const built = buildScene({ map }, { showGuides: false });
  assert(built.plain.length > 0);
  const bare = buildScene({ map: mapOf(taipei()) }, { showGuides: false });
  assert.equal(built.opaque.length, bare.opaque.length);
  assert.equal(buildScene({ map: mapOf([lane("a", 0, 1, 0)]) }, {}).plain.length, 0);
});

test("past a mouth no side road reaches (class a) the bus lane is one lane: its name is not written again", () => {
  const map = beyond(false), words = mouths => symbols(map, { mouths }).map(item => item.text);
  map.lanes.push(lane("general", 0, 2, 0, 120, 200, { seg: "t", source_way_id: 3 }));   // beside the lane beyond, as before it
  assert.deepEqual(words([{ kind: "a", from: "b", to: "on" }]), ["BUS LANE"]);
  assert.deepEqual(words([{ kind: "b", from: "b", to: "on" }]), ["BUS LANE", "BUS LANE"]);
});
