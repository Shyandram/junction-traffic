import assert from "node:assert/strict";
import test from "node:test";

import { runDestinationGroupDemo } from "./corridor-destination-group-demo.mjs";

test("equivalent outlets permit a lane change while preserving demand and trip identity", () => {
  const report = runDestinationGroupDemo();
  assert.deepEqual(Object.keys(report.cases), ["open", "preferred_closed"]);
  const { open, preferred_closed: closed } = report.cases;
  for (const { fixed, strategic } of Object.values(report.cases)) {
    assert.equal(fixed.demand_sha256, open.fixed.demand_sha256);
    assert.equal(strategic.demand_sha256, open.fixed.demand_sha256);
    assert.deepEqual(fixed.spawned_ids, ["left-car", "right-car"]);
    assert.deepEqual(strategic.spawned_ids, fixed.spawned_ids);
    assert.deepEqual(strategic.completed_ids, strategic.spawned_ids);
    assert.equal(fixed.footprint_audit.overlapping_frames, 0);
    assert.equal(strategic.footprint_audit.overlapping_frames, 0);
    assert(fixed.footprint_audit.paired_frames_checked > 0);
    assert(strategic.footprint_audit.paired_frames_checked > 0);
    assert.equal(fixed.handoff, null);
    assert.deepEqual(strategic.handoff.destination, {
      destination_group_id: "outlet",
      preferred_end_lane_id: "outlet-left",
      assigned_end_lane_id: "outlet-right",
    });
    assert.deepEqual(strategic.completions_by_lane, { "outlet-left": [], "outlet-right": ["left-car", "right-car"] });
    assert.deepEqual(strategic.unfinished_ids, []);
  }
  assert.deepEqual(open.fixed.completed_ids, open.fixed.spawned_ids);
  assert.deepEqual(open.fixed.completions_by_lane, { "outlet-left": ["left-car"], "outlet-right": ["right-car"] });
  assert.deepEqual(closed.fixed.completed_ids, ["right-car"]);
  assert.deepEqual(closed.fixed.completions_by_lane, { "outlet-left": [], "outlet-right": ["right-car"] });
  assert.deepEqual(closed.fixed.unfinished_ids, ["left-car"]);
  assert.deepEqual(runDestinationGroupDemo(), report);
});
