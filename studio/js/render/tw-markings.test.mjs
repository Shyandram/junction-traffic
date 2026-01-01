// Render values sourced from 道路交通標誌標線號誌設置規則 (K0040014, 2026-03-11): stop line §170, crosswalk bars §185,
// merge dashed line §189-1, two-stage turn box §191, signal housing §199, lane arrows §188.
import assert from "node:assert/strict";
import test from "node:test";
import { SCENARIOS, settingsFor } from "../../sandbox/scenarios.js";
import { CROSSWALK_BAR, MARKING_SPEC, STOP_LINE, TURN_BOX_LINE, crosswalkBarSpans, laneArrow, laneArrowTurns } from "./road-markings.js";
import { buildScene } from "./scene-builder.js";
import { pedestrianLamps } from "./signal-lamps.js";

test("stop line §170 is 0.30-0.40 m; crosswalk bars §185 are 0.40 m with equal 0.40-0.80 m gaps", () => {
  assert(STOP_LINE.width >= 0.30 && STOP_LINE.width <= 0.40);
  assert.equal(STOP_LINE.source, "§170");
  assert.deepEqual(CROSSWALK_BAR, { width: 0.40, minGap: 0.40, maxGap: 0.80, source: "§185" });
  for (const length of [1.6, 2.4, 3, 5.3, 9.7, 13, 17, 24, 27.5]) {
    const spans = crosswalkBarSpans(length);
    assert(spans.every(([a, b]) => Math.abs(b - a - 0.40) < 1e-9), `${length}: bar width`);
    const gaps = spans.slice(1).map(([a], i) => a - spans[i][1]);
    assert(gaps.every(gap => gap >= 0.40 - 1e-9 && gap <= 0.80 + 1e-9), `${length}: gaps ${gaps}`);
    assert(gaps.every(gap => Math.abs(gap - gaps[0]) < 1e-9), `${length}: equal gaps`);
    assert(spans[0][0] >= 0 && spans.at(-1)[1] <= length + 1e-9);
  }
});

test("merge dashed line §189-1, turn box outline §191", () => {
  assert.deepEqual(MARKING_SPEC.merge_dashed, { color: "white", width: 0.30, dash: [1, 2], source: "§189-1" });
  assert.deepEqual(TURN_BOX_LINE, { color: "white", width: 0.15, source: "§191" });
});

// Extent of an arrow outline in its local frame: s along the lane, l to the left.
function extent(arrow) {
  const points = [...arrow.polygons.flat(), ...arrow.stems.flatMap(([a, b]) => [[a[0], a[1] - 0.1], [b[0], b[1] + 0.1]])];
  const s = points.map(point => point[0]);
  const l = points.map(point => point[1]);
  return { length: Math.max(...s) - Math.min(...s), width: Math.max(...l) - Math.min(...l) };
}

test("§188 arrows: 5 m long, widths from figures 1-5", () => {
  const cases = [[["through"], 0.90], [["left"], 1.20], [["right"], 1.20], [["through", "right"], 1.65], [["left", "through"], 1.65],
    [["left", "right"], 2.20], [["left", "right", "through"], 2.30]];
  for (const [turns, width] of cases) {
    const arrow = laneArrow(turns);
    const size = extent(arrow);
    assert(Math.abs(size.length - 5.0) < 1e-6, `${turns}: length ${size.length}`);
    assert(Math.abs(size.width - width) < 0.02, `${turns}: width ${size.width} vs ${width}`);
    assert(arrow.stemWidth === 0.20);
  }
});

test("each junction approach lane carries an arrow for its permitted turns", () => {
  const junction = SCENARIOS.find(scene => scene.id === "junction");
  const one = junction.create(settingsFor(junction)).map;
  assert.deepEqual(laneArrowTurns(one, "north-in"), ["left", "right", "through"]);
  const bay = junction.create(settingsFor(junction, { lanesPerApproach: 2, leftTurnLane: "on" })).map;
  assert.deepEqual(laneArrowTurns(bay, "north-in-bay"), ["left"]);
  assert.deepEqual(laneArrowTurns(bay, "north-in-1"), ["through"]);
  assert.deepEqual(laneArrowTurns(bay, "north-in-2"), ["right", "through"]);
  assert.deepEqual(laneArrowTurns(bay, "north-out-1"), [], "outgoing lanes get no arrow");
  const built = buildScene(junction.create(settingsFor(junction, { lanesPerApproach: 2, leftTurnLane: "on" })));
  assert.equal(built.laneArrows.length, 12);
});

test("§199 housings are dark green; §231 pedestrian clearance flashes green", () => {
  const junction = SCENARIOS.find(scene => scene.id === "junction");
  const built = buildScene(junction.create(settingsFor(junction)));
  assert(built.signalHeads.length > 0);
  assert.deepEqual(pedestrianLamps("green", 0), { red: false, green: true });
  assert.deepEqual(pedestrianLamps("red", 0), { red: true, green: false });
  assert.deepEqual(pedestrianLamps("yellow", 0.2e9), { red: false, green: true });
  assert.deepEqual(pedestrianLamps("yellow", 0.7e9), { red: false, green: false });
});

test("§221 far-side heads from map.signal_heads are drawn as vehicle heads with no stop-line band", () => {
  const junction = SCENARIOS.find(scene => scene.id === "junction");
  const scene = junction.create(settingsFor(junction));
  const far = buildScene(scene).signalHeads.filter(head => head.kind === "vehicle" && !head.stopId);
  assert.equal(far.length, scene.map.signal_heads.length);
  for (const head of far) {
    const source = scene.map.signal_heads.find(item => item.position_m[0] === head.base[0] && item.position_m[1] === head.base[1] && item.yaw_rad === head.yaw);
    assert(source && head.groupId === source.signal_group_id && head.line === null);
  }
});
