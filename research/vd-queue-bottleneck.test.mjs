import assert from "node:assert/strict";
import test from "node:test";

import { createVdQueueBottleneckAudit } from "./vd-queue-bottleneck.mjs";

test("tracks a queue until it clears and accounts for stopped poses by physical lane", () => {
  const arrivals = [
    { id: "a", tick: 1, start_lane_id: "in-a" },
    { id: "b", tick: 1, start_lane_id: "in-b" },
    { id: "c", tick: 3, start_lane_id: "in-a" },
  ];
  const audit = createVdQueueBottleneckAudit(arrivals, 1e9);
  const pose = (id, speed, wait_reason) => ({ id, lane_id: "merge", velocity_mps: [speed, 0, 0], wait_reason });
  const spawn = agent_id => ({ type: "spawn", agent_id });
  function step(tick, pending, agents, events) {
    audit.step({ observation: { tick, pending: { car: pending }, agents }, events });
  }
  step(1, 1, [pose("b", 0, "merge_yield")], [spawn("b")]);
  step(2, 0, [pose("a", 4), pose("b", 0, "queue")], [spawn("a")]);
  step(3, 1, [pose("a", 0), pose("b", 0, "queue")], []);
  step(4, 1, [pose("a", 4), pose("b", 4)], []);
  const report = audit.result();
  assert.deepEqual(report.by_entry_lane["in-a"], { requested: 2, admitted: 1, pending_at_end: 1, max_pending: 1,
    queue_vehicle_seconds: 3, first_pending_tick: 1, pending_since_tick: 3, longest_nonempty_s: 2 });
  assert.equal(report.by_entry_lane["in-b"].first_pending_tick, null);
  assert.deepEqual(report.on_road_by_lane.merge, { stopped_vehicle_seconds: 4, max_stopped: 2, stopped_at_end: 0,
    stopped_by_reason_vehicle_seconds: { merge_yield: 1, queue: 2, unclassified: 1 } });
});
