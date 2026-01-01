import assert from "node:assert/strict";
import test from "node:test";

import { buildStudioPackage } from "../../../port/suite/v1/studio-package.mjs";
import { compileScenario } from "../../builder/compile.mjs";
import { egoControls } from "../../builder/events.mjs";
import { VEHICLES } from "../../builder/vehicles.mjs";
import { addScriptRow, defaultDestination, placeEgo, removeEgo, removeScriptRow, scriptRowView, setEgo, setScriptRow } from "./builder-ego.js";
import { drawRoad, setControlType, setEntry } from "./builder-edit.js";
import { laneFrame, locateLane } from "./builder-lanes.js";
import { newScenario, roadById } from "./builder-model.js";
import { snapPoint } from "./builder-snap.js";

const draw = (doc, ...points) => drawRoad(doc, points.map(([x, y]) => snapPoint(doc, [x, y], { scale: 4 }))).doc;
function crossing() {
  let doc = draw(newScenario({ id: "ego" }), [-150, 0], [150, 0]);
  doc = draw(doc, [0, -150], [0, 150]);
  const centre = doc.nodes.find(node => Math.abs(node.x) < 0.01 && Math.abs(node.y) < 0.01).id;
  doc = setControlType(doc, centre, "signal").doc;
  const west = doc.nodes.find(node => node.x < -100).id;
  doc = setEntry(doc, west, { vehicles_per_hour: 60 }).doc;
  return doc;
}
const compiled = doc => { const result = compileScenario(doc); assert.ok(result.ok, JSON.stringify(result.report.issues.filter(i => i.level === "block"))); return result; };

test("a click on the lane places the ego there with the lane's own station and a reachable destination", () => {
  const doc = crossing();
  const report = compileScenario(doc).report;
  const spot = locateLane(doc, [-100, -1.6], { scale: 4 });
  assert.deepEqual([spot.direction, spot.lane_index], ["forward", 0]);
  const placed = placeEgo(doc, spot, { report });
  assert.equal(placed.ok, true);
  const ego = placed.doc.ego;
  assert.deepEqual([ego.road, ego.direction, ego.lane_index], [spot.road, "forward", 0]);
  assert.ok(Math.abs(ego.s_m - 50) < 0.5, `100 m from the west end, minus nothing: ${ego.s_m}`);
  assert.equal(ego.type, "car");
  assert.equal(ego.speed_mps, 0);
  assert.ok(placed.doc.nodes.find(node => node.id === ego.destination)?.kind === "end");
  assert.notEqual(ego.destination, placed.doc.nodes.find(node => node.x < -100).id, "the destination is ahead, not behind");
  assert.ok(compiled(placed.doc).files["actions.jsonl"], "an ego makes the package carry actions.jsonl");
});

test("the ego's station is clamped so the whole body lies on the lane, and a second click moves the same ego", () => {
  const doc = crossing();
  const report = compileScenario(doc).report;
  const first = placeEgo(doc, locateLane(doc, [-149.9, -1.6], { scale: 4 }), { report }).doc;
  assert.ok(first.ego.s_m >= VEHICLES.car.length_m, `front at least one body length from the start: ${first.ego.s_m}`);
  const withSpeed = setEgo(first, { speed_mps: 7, desired_mps: 12 }).doc;
  const moved = placeEgo(withSpeed, locateLane(withSpeed, [-40, -1.6], { scale: 4 }), { report }).doc;
  assert.equal(moved.ego.speed_mps, 7, "speed survives a move");
  assert.ok(moved.ego.s_m > first.ego.s_m);
  assert.equal(removeEgo(moved).doc.ego, undefined);
  assert.equal(setEgo(moved, { speed_mps: -1 }).ok, false);
  assert.equal(setEgo(moved, { destination: "nope" }).ok, false);
  assert.equal(setEgo(moved, { desired_mps: null }).doc.ego.desired_mps, undefined);
});

test("a backward-lane click uses the road's far end as its start", () => {
  const doc = crossing();
  const report = compileScenario(doc).report;
  const spot = locateLane(doc, [-100, 1.6], { scale: 4 });
  assert.equal(spot.direction, "backward");
  const ego = placeEgo(doc, spot, { report }).doc.ego;
  const lane = report.lanes.find(row => row.road === ego.road && row.direction === "backward" && row.index === 0);
  assert.ok(ego.s_m > 0 && ego.s_m <= lane.length_m);
  const frame = laneFrame(doc, roadById(doc, ego.road), "backward", 0, ego.s_m + lane.start_trim_m);
  assert.ok(Math.hypot(frame.point[0] + 100, frame.point[1] - 1.625) < 1, "the drawn ego sits where it was clicked");
});

test("script rows: form view <-> scenario row, brake is a negative acceleration, order is kept by start time", () => {
  let doc = placeEgo(crossing(), locateLane(crossing(), [-100, -1.6], { scale: 4 }), {}).doc;
  doc = addScriptRow(doc, { from_s: 5, until_s: 8, action: "brake", value: 3 }).doc;
  doc = addScriptRow(doc, { from_s: 1, action: "target_speed_mps", value: 6 }).doc;
  assert.deepEqual(doc.ego.script, [{ from_s: 1, target_speed_mps: 6 }, { from_s: 5, until_s: 8, acceleration_mps2: -3 }]);
  assert.deepEqual(scriptRowView(doc.ego.script[1]), { from_s: 5, until_s: 8, action: "brake", value: 3 });
  doc = setScriptRow(doc, 1, { action: "lateral_target_m", value: -0.5 }).doc;
  assert.deepEqual(doc.ego.script[1], { from_s: 5, until_s: 8, lateral_target_m: -0.5 });
  doc = setScriptRow(doc, 1, { until_s: null }).doc;
  assert.equal(doc.ego.script[1].until_s, undefined);
  assert.equal(setScriptRow(doc, 1, { until_s: 2 }).ok, false, "end must be after start");
  assert.equal(addScriptRow(doc, { from_s: -1, action: "target_speed_mps", value: 1 }).ok, false);
  assert.equal(addScriptRow(doc, { from_s: 1, action: "teleport", value: 1 }).ok, false);
  assert.equal(removeScriptRow(doc, 0).doc.ego.script.length, 1);
  assert.equal(addScriptRow(removeEgo(doc).doc, { from_s: 1, action: "brake", value: 1 }).ok, false, "no ego, no script");
});

test("the script rows compile to the same actions.jsonl rows as the studio E2 cell (lateral nudge) and the shared mapping", () => {
  const e2 = buildStudioPackage("e2", "off");
  const nudge = e2.build.eventScript[0];
  let doc = placeEgo(crossing(), locateLane(crossing(), [-100, -1.6], { scale: 4 }), {}).doc;
  doc = setEgo(doc, { speed_mps: 8 }).doc;
  doc = addScriptRow(doc, { from_s: nudge.from_tick / 10, until_s: nudge.to_tick / 10, action: "lateral_target_m", value: nudge.action.lateral_target_m }).doc;
  doc = addScriptRow(doc, { from_s: 10, until_s: 12, action: "target_speed_mps", value: 4 }).doc;
  doc = addScriptRow(doc, { from_s: 20, until_s: 21, action: "brake", value: 2.5 }).doc;
  doc = addScriptRow(doc, { from_s: 30, until_s: 31, action: "max_speed_mps", value: 5 }).doc;
  const rows = compiled(doc).files["actions.jsonl"].trim().split("\n").map(line => JSON.parse(line));
  const at = tick => rows[tick - 1];
  for (let tick = nudge.from_tick; tick <= nudge.to_tick; tick++) {
    const reference = e2.actions.find(row => row.target_tick === tick);
    assert.deepEqual(at(tick).lateral_targets, reference.lateral_targets, `tick ${tick} matches the studio cell`);
  }
  assert.equal(at(nudge.to_tick + 1).lateral_targets, undefined);
  assert.deepEqual(at(100).target_speeds, egoControls({ target_speed_mps: 4 }, "ego").target_speeds);
  assert.deepEqual(at(200).accelerations, egoControls({ acceleration_mps2: -2.5 }, "ego").accelerations);
  assert.deepEqual(at(300).speed_caps, egoControls({ max_speed_mps: 5 }, "ego").speed_caps);
  assert.equal(at(1).arrivals[0].id, "ego");
  assert.equal(at(1).arrivals[0].entry_speed_mps, 8);
});

test("defaultDestination follows the lane's direction to the nearest end node", () => {
  const doc = crossing();
  const road = doc.roads.find(r => doc.nodes.find(n => n.id === r.from).x < -100 || doc.nodes.find(n => n.id === r.to).x < -100);
  const dest = defaultDestination(doc, road.id, road.from === doc.nodes.find(n => n.x < -100).id ? "forward" : "backward");
  assert.ok(dest && doc.nodes.find(n => n.id === dest).kind === "end");
});
