import assert from "node:assert/strict";
import test from "node:test";
import { summarizeVdMergeDiagnostics } from "./vd-merge-metrics.mjs";

test("measures service and headway without crossing a window reset", () => {
  const row = (tick, approach_lane_id) => ({ tick, approach_lane_id });
  const result = summarizeVdMergeDiagnostics([
    { crossings: [row(20, "main"), row(33, "main"), row(51, "ramp")], wait_vehicle_ticks: { merge_queue: 8, merge_yield: 2 } },
    { crossings: [row(12, "ramp"), row(31, "main")], wait_vehicle_ticks: { merge_queue: 10 } },
  ], 0.1);
  assert.deepEqual(result.crossings_by_approach, { main: 3, ramp: 2 });
  assert.equal(result.max_consecutive_same_approach, 2);
  assert.equal(result.merge_wait_vehicle_seconds, 2);
  assert.equal(result.discharge_headway.all.samples, 3);
  assert.equal(result.discharge_headway.same_approach.samples, 1);
  assert.equal(result.discharge_headway.changed_approach.samples, 2);
  assert.equal(result.discharge_headway.same_approach.p50_s, 1.3);
});
