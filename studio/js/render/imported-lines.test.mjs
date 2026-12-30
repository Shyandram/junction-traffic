// Lines between the lanes of maps imported from OpenStreetMap (imported-lines.js).
import assert from "node:assert/strict";
import test from "node:test";
import { beforeStop, importedNeighbours, lineRules } from "./imported-lines.js";
import { MARKING_SPEC, planLaneMarkings } from "./road-markings.js";
import { laneGeometry } from "./scene-builder.js";

const TAIPEI = { origin_lat: 25.0, origin_lon: 121.5 }, LONDON = { origin_lat: 51.5, origin_lon: -0.12 }, CHICAGO = { origin_lat: 41.85, origin_lon: -87.66 };
const W = 3.25;
// One lane from x0 to x1 (x1 < x0 runs west) whose centre is at y.
const lane = (id, seg, dir, index, count, y, x0 = 0, x1 = 100, extra = {}) => ({ id, centerline_m: [[x0, y, 0], [(x0 + x1) / 2, y, 0], [x1, y, 0]], width_m: W, allowed_types: ["car", "motorcycle"],
  successors: [], source_way_id: 1, source_segment_id: seg, source_direction: dir, source_lane_index: index, source_lane_count: count, source_highway: "primary", source_name: "A", source_speed_mps: 13.9, ...extra });
const plan = (lanes, { stops = [], frame = TAIPEI, side = "right", options } = {}) => {
  const map = { lanes, stop_lines: stops.map(id => ({ lane_id: id })), coordinate_frame: frame, import_metadata: { driving_side: side } };
  return planLaneMarkings(map, new Map(lanes.map(item => [item.id, laneGeometry(item)])), options).lines;
};
const length = line => line.points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - line.points[i][0], p[1] - line.points[i][1]), 0);
const total = (lines, style) => Math.round(lines.filter(line => line.style === style).reduce((sum, line) => sum + length(line), 0));
const styles = lines => [...new Set(lines.map(line => line.style))].sort();
const y = line => line.points[0][1];
// Three eastbound lanes, index 0 on the right (south); the road's inner edge is at y = 6.5 + W / 2.
const three = extra => [0, 1, 2].map(i => lane(`e${i}`, "s", "forward", i, 3, i * W, 0, 100, extra));

test("three lanes of a one-way road: two dashed lane lines, solid only at the two outer edges", () => {
  const lines = plan(three());
  assert.deepEqual(styles(lines), ["edge", "lane_dashed"]);
  assert.deepEqual(lines.filter(line => line.style === "lane_dashed").map(y).sort((a, b) => a - b), [W / 2, 1.5 * W]);
  assert.deepEqual(lines.filter(line => line.style === "edge").map(y).sort((a, b) => a - b), [-W / 2, 2.5 * W]);
});

test("neighbours come from the geometry, whichever side the index counts from", () => {
  const lanes = three(), flipped = [0, 1, 2].map(i => lane(`f${i}`, "t", "forward", i, 3, 40 - i * W));
  const near = importedNeighbours([...lanes, ...flipped], new Map([...lanes, ...flipped].map(item => [item.id, laneGeometry(item)])));
  assert.deepEqual(near.get("e1"), { right: "e0", left: "e2" });
  assert.deepEqual(near.get("f1"), { left: "f0", right: "f2" });
});

test("§167: the last 30 m before a stop line are double solid, also across a short last piece; roads leaving stay dashed", () => {
  const lines = plan(three(), { stops: ["e0", "e1", "e2"] });
  assert.equal(total(lines, "lane_dashed"), 2 * 70);
  assert.equal(total(lines, "lane_double_solid"), 2 * 2 * 30);
  const near = lines.filter(line => line.style === "lane_double_solid");
  assert(near.every(line => line.points[0][0] > 69.9 && line.points.at(-1)[0] > 99.9));
  const first = [0, 1].map(i => lane(`a${i}`, "a", "forward", i, 2, i * W, 0, 100, { successors: [`b${i}`] })), last = [0, 1].map(i => lane(`b${i}`, "b", "forward", i, 2, i * W, 100, 112));
  const tails = beforeStop([...first, ...last], [{ lane_id: "b0" }, { lane_id: "b1" }], 30);
  assert.equal(tails.get("b0"), 30);
  assert.equal(Math.round(tails.get("a0")), 18);
  const split = plan([...first, ...last], { stops: ["b0", "b1"] });
  assert.equal(total(split, "lane_double_solid"), 2 * 30);
  assert.equal(total(split, "lane_dashed"), 82);
});

test("§183-1: a motorcycle-only slow lane is divided by one 10 cm solid line, a lane line in the last 60 m", () => {
  const lanes = three();
  lanes[0].allowed_types = ["motorcycle"];
  const lines = plan(lanes, { stops: ["e0", "e1", "e2"] });
  assert.deepEqual(lines.filter(line => line.style === "fast_slow").map(line => [y(line), Math.round(length(line))]), [[W / 2, 40]]);
  assert.equal(MARKING_SPEC.fast_slow.width, 0.10);
  assert.equal(total(lines, "lane_dashed"), 60 + 70);
});

test("divided road: yellow along the median inside the lane, white at the kerb; a lone one-way road has no yellow", () => {
  const other = [0, 1].map(i => lane(`w${i}`, "o", "forward", i, 2, 20 - i * W, 100, 0));
  const lines = plan([...three(), ...other]), yellow = lines.filter(line => line.style === "median_solid");
  assert.equal(yellow.length, 2);
  assert(yellow.every(line => line.offset === -0.20));
  assert.deepEqual(yellow.map(y).sort((a, b) => a - b), [2.5 * W, 20 - 1.5 * W]);
  assert(!plan(three()).some(line => line.style === "median_solid"));
  const street = other.map(item => ({ ...item, source_name: "B" }));
  assert(!plan([...three(), ...street]).some(line => line.style === "median_solid"), "a different street alongside is not the other carriageway");
});

const twoWay = (extra = {}, w = W) => [lane("n", "s", "forward", 0, 1, 0, 0, 100, { width_m: w, ...extra }), lane("o", "s", "backward", 0, 1, w, 100, 0, { width_m: w, ...extra })];
test("two-way roads: double yellow on main roads, dashed yellow on local streets of 6 m, none below or where the map says unmarked", () => {
  assert.equal(total(plan(twoWay()), "centre_double"), 200);
  const local = { source_highway: "residential", source_speed_mps: 8.3 };
  assert.equal(total(plan(twoWay(local)), "centre_dashed"), 100);
  const near = plan(twoWay(local), { stops: ["n"] });
  assert.deepEqual([total(near, "centre_dashed"), total(near, "centre_double")], [70, 60]);
  assert(near.filter(line => line.style === "centre_double").every(line => Math.min(...line.points.map(p => p[0])) > 69.9));
  assert.deepEqual(styles(plan(twoWay(local, 2.5))), ["edge"]);
  assert.deepEqual(styles(plan(twoWay(), { options: { unmarkedWays: new Set([1]) } })), ["edge"]);
  assert.deepEqual(plan(twoWay({ source_highway: "service" })), []);
});

test("Britain: white broken lines, longer marks before a stop line, traffic keeps left; no kerb lines up to 40 mph", () => {
  const slow = { source_speed_mps: 13.4 }, uk = { frame: LONDON, side: "left" };
  const lines = plan(three(slow), { ...uk, stops: ["e0", "e1", "e2"] });
  assert.deepEqual(styles(lines), ["gb_lane", "gb_warning"]);
  // Oncoming traffic on the right: the shared edge is each lane's right one.
  const road = [lane("n", "s", "forward", 0, 1, W, 0, 100, slow), lane("o", "s", "backward", 0, 1, 0, 100, 0, slow)];
  assert.deepEqual(plan(road, uk).map(line => [line.style, y(line), Math.round(length(line))]), [["gb_centre", W / 2, 100]]);
  assert.deepEqual(styles(plan(three({ source_speed_mps: 22.4 }), uk)), ["edge", "gb_lane_fast"]);
});

test("United States: white 10/30 ft lane lines, double yellow centre on through roads, nothing on local streets", () => {
  const us = { frame: CHICAGO };
  assert.deepEqual(styles(plan(three({ source_speed_mps: 13.4 }), us)), ["us_lane"]);
  assert.deepEqual(styles(plan(twoWay({ source_speed_mps: 13.4 }), us)), ["centre_double"]);
  assert.deepEqual(plan(twoWay({ source_highway: "residential", source_speed_mps: 11 }), us), []);
});

test("the country comes from the map's origin", () => {
  assert.equal(lineRules({ coordinate_frame: TAIPEI }), "TW");
  assert.equal(lineRules({ coordinate_frame: { origin: { lat: 51.75, lon: -1.24 } }, import_metadata: { driving_side: "left" } }), "GB");
  assert.equal(lineRules({ coordinate_frame: CHICAGO }), "US");
});
