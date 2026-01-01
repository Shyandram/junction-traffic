// Per-lane marking overrides (lane left_marking / right_marking) and the junction's paint toggles. Maps that do not set
// them must keep the derived markings: fixtures/sandbox-marking-plans.json is planLaneMarkings for every sandbox
// scene's defaults, captured before the overrides existed. Its junction entry was regenerated once when the default
// junction moved to sourced geometry (4.5 m lanes per U §2.2.3, stop line and crosswalk per R §170/§185): the same
// lines (12 edge, 8 double-yellow strokes) at the new coordinates; the other scenes' entries are unchanged.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SCENARIOS, settingsFor } from "../../sandbox/scenarios.js";
import { MARKING_SPEC, planLaneMarkings } from "./road-markings.js";
import { buildScene, laneGeometry } from "./scene-builder.js";

const FIXTURE = new URL("./fixtures/sandbox-marking-plans.json", import.meta.url);
const geometriesOf = map => new Map(map.lanes.map(lane => [lane.id, laneGeometry(lane)]));

test("every sandbox scene's default markings are unchanged", () => {
  const expected = JSON.parse(readFileSync(FIXTURE, "utf8"));
  for (const scenario of SCENARIOS) {
    const { map } = scenario.create(settingsFor(scenario));
    assert.deepEqual(JSON.parse(JSON.stringify(planLaneMarkings(map, geometriesOf(map)))), expected[scenario.id], scenario.id);
  }
});

const count = (lines, style) => lines.filter(line => line.style === style).length;
const lengthOf = points => points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point[0] - points[i][0], point[1] - points[i][1]), 0);
const straight = (id, y, extra = {}) => ({ id, centerline_m: [[0, y, 0], [100, y, 0]], width_m: 3.5, ...extra });

test("new styles: §167 double white solid and an unsourced single yellow solid", () => {
  assert.deepEqual(MARKING_SPEC.lane_double_solid, { color: "white", width: 0.10, gap: 0.10, dash: null, source: "§167" });
  assert.deepEqual(MARKING_SPEC.centre_solid, { color: "yellow", width: 0.10, dash: null, source: null });
});

test("a left_marking string replaces the derived lane line; 'none' paints nothing", () => {
  const map = { lanes: [straight("a", 0, { adjacent_left_id: "b" }), straight("b", 3.5, { adjacent_right_id: "a" })] };
  const base = planLaneMarkings(map, geometriesOf(map)).lines;
  assert.equal(count(base, "lane_dashed"), 1);
  map.lanes[0].left_marking = "lane_double_solid";
  const solid = planLaneMarkings(map, geometriesOf(map)).lines;
  assert.equal(count(solid, "lane_dashed"), 0);
  assert.deepEqual(solid.filter(line => line.style === "lane_double_solid").map(line => line.offset), [0.1, -0.1]);
  map.lanes[0].left_marking = "none";
  const none = planLaneMarkings(map, geometriesOf(map)).lines;
  assert.equal(none.length, base.length - 1);
  assert.equal(count(none, "edge"), 2);
});

test("a left_marking list paints each station range in its own style", () => {
  const map = { lanes: [straight("a", 0, { adjacent_left_id: "b",
    left_marking: [{ style: "lane_dashed", from_m: 0, to_m: 70 }, { style: "lane_double_solid", from_m: 70, to_m: 100 }] }),
  straight("b", 3.5, { adjacent_right_id: "a" })] };
  const { lines } = planLaneMarkings(map, geometriesOf(map));
  const dashed = lines.filter(line => line.style === "lane_dashed");
  const solid = lines.filter(line => line.style === "lane_double_solid");
  assert.equal(dashed.length, 1);
  assert.equal(solid.length, 2);
  assert(Math.abs(lengthOf(dashed[0].points) - 70) < 1e-6);
  assert(solid.every(line => Math.abs(lengthOf(line.points) - 30) < 1e-6 && Math.abs(line.points[0][0] - 70) < 1e-6));
});

test("a centre override from either opposite lane is painted once; right_marking replaces the roadway edge", () => {
  const opposite = (marking, side) => {
    const east = straight("east", -1.75);
    const west = { id: "west", centerline_m: [[100, 1.75, 0], [0, 1.75, 0]], width_m: 3.5 };
    if (side === "east") east.left_marking = marking; else west.left_marking = marking;
    const map = { lanes: [east, west] };
    return planLaneMarkings(map, geometriesOf(map)).lines;
  };
  assert.equal(count(opposite(undefined, "east"), "centre_double"), 2);
  for (const side of ["east", "west"]) {
    const lines = opposite("centre_solid", side);
    assert.equal(count(lines, "centre_solid"), 1, side);
    assert.equal(count(lines, "centre_double"), 0, side);
    const none = opposite("none", side);
    assert.equal(count(none, "centre_double") + count(none, "centre_solid"), 0, side);
  }
  const map = { lanes: [straight("a", 0, { right_marking: "none" })] };
  assert.equal(count(planLaneMarkings(map, geometriesOf(map)).lines, "edge"), 1);
});

const junction = SCENARIOS.find(scene => scene.id === "junction");
const junctionScene = overrides => junction.create(settingsFor(junction, overrides));

test("multi-lane junction: a 30 m double white solid before each stop line, dashed upstream", () => {
  const { map } = junctionScene({ lanesPerApproach: 2, solidBeforeStop: 30 });
  const { lines } = planLaneMarkings(map, geometriesOf(map));
  const solid = lines.filter(line => line.style === "lane_double_solid");
  assert.equal(solid.length, 8, "four approaches, two strokes each");
  assert(solid.every(line => Math.abs(lengthOf(line.points) - 30) < 1e-6));
  assert.equal(count(lines, "lane_dashed"), 8, "four incoming dividers upstream of the solid section and four outgoing ones");
  assert.equal(count(lines, "centre_double"), 8);
});

test("junction scene: one vehicle signal pole per approach, and stop lines / crosswalks can be left unpainted", () => {
  const vehicleHeads = built => built.signalHeads.filter(head => head.kind === "vehicle" && head.stopId);
  for (const settings of [{}, { lanesPerApproach: 2 }, { lanesPerApproach: 3, leftTurnLane: "on" }]) {
    const scene = junctionScene(settings);
    const heads = vehicleHeads(buildScene(scene));
    assert.equal(heads.length, 4, JSON.stringify(settings));
    const kerb = new Set(scene.map.stop_lines.filter(stop => !scene.map.lanes.find(lane => lane.id === stop.lane_id).adjacent_right_id).map(stop => stop.id));
    assert(heads.every(head => kerb.has(head.stopId)), "the pole stands at the kerb lane's stop line");
    // The per-frame signal band (renderer.js draws it along head.line) still covers every lane of the approach.
    const lanes = new Map(scene.map.lanes.map(lane => [lane.id, lane]));
    for (const head of heads) {
      const stop = scene.map.stop_lines.find(item => item.id === head.stopId);
      let lane = lanes.get(stop.lane_id);
      while (lane.adjacent_left_id) lane = lanes.get(lane.adjacent_left_id);
      const leftmost = scene.map.stop_lines.find(item => item.lane_id === lane.id);
      assert.deepEqual(head.line, [leftmost.line_m[0], stop.line_m.at(-1)], head.stopId);
    }
  }
  const painted = buildScene(junctionScene({})).opaque.length;
  assert(buildScene(junctionScene({ stopLineMarking: "off" })).opaque.length < painted);
  assert(buildScene(junctionScene({ crosswalkMarking: "off" })).opaque.length < painted);
});
