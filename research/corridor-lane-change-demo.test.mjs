import assert from "node:assert/strict";
import test from "node:test";

import { runLaneChangeDemo } from "./corridor-lane-change-demo.mjs";

test("paired runs take early, late, and terminal fallback paths without footprint overlaps", () => {
  const result = runLaneChangeDemo();
  assert.deepEqual(Object.keys(result.cases), ["early", "late", "blocked"]);
  const { early, late, blocked } = result.cases;

  for (const { fixed, strategic } of Object.values(result.cases)) {
    assert.equal(fixed.demand_sha256, strategic.demand_sha256);
    assert.equal(fixed.lane_change.start, null);
    for (const run of [fixed, strategic]) {
      assert.equal(run.footprint_audit.overlapping_frames, 0);
      assert.equal(run.completed, run.requested);
    }
  }

  assert(early.strategic.lane_change.start);
  assert(early.strategic.lane_change.end);
  assert(early.strategic.lateral_onset_x_m < early.fixed.lateral_onset_x_m);
  assert(late.strategic.lane_change.start);
  assert(late.strategic.lane_change.end);
  assert(late.strategic.lane_change.blocked[0]?.tick < late.strategic.lane_change.start.tick);
  assert(late.strategic.lateral_onset_x_m > early.strategic.lateral_onset_x_m);
  assert(late.strategic.lateral_onset_x_m < late.fixed.lateral_onset_x_m);
  assert(blocked.strategic.lane_change.intent);
  assert(blocked.strategic.lane_change.blocked.length);
  assert.equal(blocked.strategic.lane_change.start, null);
  assert.equal(blocked.strategic.lateral_onset_x_m, blocked.fixed.lateral_onset_x_m);
  assert.deepEqual(runLaneChangeDemo(), result);
});
