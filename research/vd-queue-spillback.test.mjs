import assert from "node:assert/strict";
import test from "node:test";
import { createVdSpillbackTrace } from "./vd-queue-spillback.mjs";

const map = {
  lanes: [
    { id: "entry", centerline_m: [[0, 0, 0], [20, 0, 0]], successors: ["approach"] },
    { id: "approach", centerline_m: [[20, 0, 0], [45, 0, 0]], successors: ["out"] },
    { id: "out", centerline_m: [[45, 0, 0], [70, 0, 0]], successors: [] },
  ],
  movements: [],
  merge_zones: [{ target_lane_id: "out", approach_lane_ids: ["approach"] }],
};
const vehicle = (id, lane_id, s_m, wait_reason, speed = 0) =>
  ({ id, lane_id, s_m, wait_reason, type: "car", length_m: 4, velocity_mps: [speed, 0, 0] });

test("traces a close slow queue through a unique successor to its merge wait", () => {
  const trace = createVdSpillbackTrace(map, 5);
  trace.sample(1, [
    vehicle("rear", "entry", 8, "queue"),
    vehicle("second", "entry", 14, "queue"),
    vehicle("third", "entry", 20, "queue"),
    vehicle("head", "approach", 6, "merge_queue"),
  ], new Map([["entry", 3]]));
  const result = trace.result().by_entry_lane.entry;
  assert.equal(result.pending_samples, 1);
  assert.equal(result.traced_to_merge_samples, 1);
  assert.deepEqual(result.by_terminal, [{ reason: "merge_queue", lane_id: "approach", merge_target_lane_id: "out",
    samples: 1, first_tick: 1, max_vehicles: 4 }]);
});

test("keeps moving, widely separated, and missing queues distinct", () => {
  const trace = createVdSpillbackTrace(map, 5);
  const pending = new Map([["entry", 1]]);
  trace.sample(1, [], pending);
  trace.sample(2, [vehicle("moving", "entry", 8, null, 8)], pending);
  trace.sample(3, [vehicle("rear", "entry", 8, "queue"), vehicle("head", "entry", 19, "merge_yield")], pending);
  trace.sample(4, [], new Map([["entry", 0]]));
  const result = trace.result().by_entry_lane.entry;
  assert.equal(result.pending_samples, 3);
  assert.equal(result.traced_to_merge_samples, 0);
  assert.deepEqual(result.by_terminal.map(row => row.reason), ["no_entry_blocker", "moving_vehicle", "queue_gap"]);
});
