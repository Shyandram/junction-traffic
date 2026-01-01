import assert from "node:assert/strict";
import test from "node:test";

import { createVdMergeOccupancyAudit } from "./vd-merge-occupancy.mjs";

test("distinguishes protection-line demand, a straddling vehicle, and outlet clearance", () => {
  const lane = (id, from, to, successors) => ({ id, centerline_m: [from, to], successors, allowed_types: ["car"] });
  const map = { movements: [], lanes: [
    lane("a", [-20, 0, 0], [0, 0, 0], ["out"]),
    lane("b", [0, -20, 0], [0, 0, 0], ["out"]),
    lane("out", [0, 0, 0], [20, 0, 0], []),
  ], merge_zones: [{ approach_lane_ids: ["a", "b"], target_lane_id: "out", hold_distance_m: 6,
    approach_hold_by_type_m: { a: { car: 4 } }, outlet_clearance_m: 4 }] };
  const audit = createVdMergeOccupancyAudit(map, 100_000_000, 1);
  const pose = (id, lane_id, s_m, speed = 0) => ({ id, lane_id, s_m, length_m: 4, type: "car", velocity_mps: [speed, 0, 0] });
  const waiter = pose("b1", "b", 12);
  const entry = { type: "merge_zone_enter", approach_lane_id: "a", target_lane_id: "out", agent_id: "a1" };
  function step(tick, agents, events = []) {
    audit.step({ observation: { tick, agents }, events });
  }
  step(1, []);
  step(2, [pose("a1", "a", 14), waiter]);
  step(3, [pose("a1", "a", 15, 1), waiter], [entry]);
  step(4, [pose("a1", "out", 1), waiter]);
  step(5, [pose("a1", "out", 4, 1), waiter]);
  step(6, [pose("a1", "out", 6), pose("b1", "b", 12, 1)]);
  const report = audit.result();
  assert.equal(report.measured_ticks, 5);
  assert.deepEqual(report.by_target_lane.out.phase_ticks, {
    clear: { without_stopped_at_hold: 1, with_stopped_at_hold: 1 },
    before_seam_clearance: { without_stopped_at_hold: 0, with_stopped_at_hold: 2 },
    outlet_clearance: { without_stopped_at_hold: 0, with_stopped_at_hold: 1 },
  });
  assert.deepEqual(report.by_target_lane.out.stopped_at_hold_ticks, { a: 1, b: 4 });
  assert.deepEqual(report.by_target_lane.out.entries_by_approach_lane, { a: 1, b: 0 });
});
