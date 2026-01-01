import assert from "node:assert/strict";
import test from "node:test";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { corridorVehicleFootprint, corridorVehicleProfile } from "./corridor-world.mjs";

const CAR = corridorVehicleFootprint("car");
const ARTICULATED = { ...corridorVehicleFootprint("articulated_vehicle"), height_m: corridorVehicleProfile("articulated_vehicle").height };

test("wide-proxy overlap is detected across bins while a higher road layer stays separate", () => {
  const audit = createCorridorFootprintAudit();
  const body = (id, lane_id, position_m) => ({ id, lane_id, position_m, yaw_rad: 0, ...ARTICULATED, valid: true });
  const first = body("a", "ground-a", [17, -1, 0]);
  const adjacent = body("b", "ground-b", [18, 1, 0]);
  const bridge = body("c", "bridge", [17, -1, 5]);
  audit.step([first, bridge]);
  audit.step([first, adjacent, bridge]);
  audit.step([adjacent, first]);
  assert.deepEqual(audit.result(), { frames_checked: 3, overlapping_frames: 2, unique_vehicle_pairs: 1,
    lane_pairs: { '["ground-a","ground-b"]': 1 } });
});

test("transfer audit checks both the active and handoff frames on the same lane", () => {
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true });
  const first = { id: "a", lane_id: "road", position_m: [0, 0, 0], yaw_rad: 0, ...CAR, valid: true };
  const other = { ...first, id: "b", position_m: [2, 0, 0] };
  audit.step([{ ...first, lane_change: { progress: 0.9 } }, other]);
  audit.step([first, other], new Set([first.id]));
  audit.step([first, other]);
  assert.deepEqual(audit.result().lane_changes, { frames_checked: 3, frames_with_active_or_finishing_transfer: 2,
    overlapping_frames: 2, unique_vehicle_pairs: 1 });
  assert.equal(audit.result().unique_vehicle_pairs, 0);
});

test("can audit pair overlap on distinct internal intersection movements", () => {
  const audit = createCorridorFootprintAudit({ includeMovements: true });
  const first = { id: "a", movement_id: "through-1", position_m: [0, 0, 0], yaw_rad: 0, ...CAR, valid: true };
  const other = { ...first, id: "b", movement_id: "through-2", position_m: [0, 1, 0] };
  audit.step([first, other]);
  assert.equal(audit.result().unique_vehicle_pairs, 1);
  assert.deepEqual(audit.result().lane_pairs, { '["movement:through-1","movement:through-2"]': 1 });
});

test("same-lane contact counts when full section auditing is requested", () => {
  const audit = createCorridorFootprintAudit({ includeSameSection: true });
  const first = { id: "a", lane_id: "approach", position_m: [0, 0, 0], yaw_rad: 0, ...CAR, valid: true };
  const other = { ...first, id: "b", position_m: [3, 0, 0] };
  audit.step([first, other]);
  assert.equal(audit.result().unique_vehicle_pairs, 1);
  assert.equal(audit.result().lane_pairs['["approach","approach"]'], 1);
});

test("retains the first cross-lane contact with reproducible footprint poses", () => {
  const audit = createCorridorFootprintAudit({ captureWitnesses: true });
  const a = { id: "first", type: "car", lane_id: "left", s_m: 14, position_m: [14, 0, 0], yaw_rad: 0,
    ...CAR, valid: true };
  const b = { ...a, id: "second", lane_id: "right", s_m: 15, position_m: [15, 1, 0] };
  audit.step([a]);
  audit.step([b, a]);
  audit.step([{ ...a, position_m: [14.1, 0, 0] }, b]);
  const witness = audit.result().first_overlap_by_lane_pair['["left","right"]'];
  assert.equal(witness.frame, 2);
  assert.deepEqual(witness.bodies.map(({ lane_id, s_m, position_m }) => [lane_id, s_m, position_m]),
    [["left", 14, [14, 0, 0]], ["right", 15, [15, 1, 0]]]);
});

test("audits lane-change contacts between frames while ignoring agents seen only once", () => {
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true });
  const actor = (id, x, z = 0) => ({ id, type: "motorcycle", lane_id: "lane", position_m: [x, 0, z],
    yaw_rad: 0, length_m: 2, width_m: 0.75, valid: true });
  audit.step([{ ...actor("rider", -5), lane_change: { progress: 0 } }, actor("leader", 0), actor("upper", 0, 5)]);
  audit.step([actor("rider", 5), actor("leader", 0), actor("new", 0), actor("upper", 0, 5)], new Set(["rider"]));
  assert.equal(audit.result().lane_changes.overlapping_frames, 0);
  assert.deepEqual(audit.result().swept_lane_changes, { intervals_with_transfer: 1, overlapping_intervals: 1,
    inconclusive_intervals: 0, unique_overlapping_pairs: 1 });
});

test("detects between-frame overlap involving a selected turn without linking an absent or elevated body", () => {
  const audit = createCorridorFootprintAudit({ includeMovements: true, captureWitnesses: true, sweptActor: actor => actor.id === "turn" });
  const actor = (id, x, z = 0) => ({ id, movement_id: id, position_m: [x, 0, z], yaw_rad: 0, length_m: 2, width_m: 0.75, valid: true });
  audit.step([actor("turn", -5), actor("through", 0), actor("bridge", 0, 5)]);
  audit.step([actor("turn", 5), actor("through", 0), actor("bridge", 0, 5), actor("new", 0, 10)]);
  audit.step([actor("through", 0)]);
  audit.step([actor("turn", -5), actor("through", 0)]);
  const report = audit.result();
  assert.equal(report.unique_vehicle_pairs, 0);
  assert.equal(report.swept_actors.intervals_with_selected_actor, 1);
  assert.equal(report.swept_actors.overlapping_intervals, 1);
  assert.equal(report.swept_actors.inconclusive_intervals, 0);
  assert.equal(report.swept_actors.unique_overlapping_pairs, 1);
  const witness = report.swept_actors.first_overlap;
  assert.equal(witness.end_frame, 2);
  assert.equal(witness.fraction, 0.5);
  assert.deepEqual(witness.bodies.map(body => body.before.id), ["through", "turn"]);
});

test("a crosswalk pedestrian participates in selected actor sweeps without a lane id", () => {
  const audit = createCorridorFootprintAudit({ includeMovements: true, includeCrosswalks: true, sweptActor: actor => actor.id === "turn" });
  const pose = { valid: true, position_m: [0, 0, 0], yaw_rad: 0, length_m: 1, width_m: 1 };
  const walker = { ...pose, id: "walk", type: "pedestrian", crosswalk_id: "C" };
  const turn = { ...pose, id: "turn", type: "car", movement_id: "turn", position_m: [-3, 0, 0] };
  audit.step([walker, turn]);
  audit.step([walker, { ...turn, position_m: [3, 0, 0] }]);
  assert.equal(audit.result().unique_vehicle_pairs, 0);
  assert.equal(audit.result().swept_actors.unique_overlapping_pairs, 1);
  assert.deepEqual(audit.result().swept_actors.pairs_by_type, { '["car","pedestrian"]': 1 });
});
