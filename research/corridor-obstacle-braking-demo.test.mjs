import assert from "node:assert/strict";
import test from "node:test";

import { compareObstacleBraking } from "./corridor-obstacle-braking-demo.mjs";

test("a sudden obstacle or fallen participant causes braking without a secondary contact", () => {
  const report = compareObstacleBraking();
  const { baseline, obstacle, vehicle, pedestrian } = report.cases;
  assert.equal(baseline.agents.ego.first_hard_brake_tick, null);
  for (const result of [obstacle, vehicle, pedestrian]) {
    const { ego, follower, "second-follower": tail, adjacent } = result.agents;
    assert(ego.first_hard_brake_tick >= report.first_input_tick);
    assert(follower.first_hard_brake_tick > ego.first_hard_brake_tick);
    assert.equal(tail.first_hard_brake_tick, null);
    assert(follower.first_brake_tick > ego.first_brake_tick);
    assert(tail.first_brake_tick > follower.first_brake_tick);
    assert.equal(adjacent.first_brake_tick, null);
    assert.equal(adjacent.exit_tick, baseline.agents.adjacent.exit_tick);
    assert(ego.exit_tick > baseline.agents.ego.exit_tick);
    assert(follower.exit_tick > baseline.agents.follower.exit_tick);
    assert.equal(result.traffic_contacts, 0);
    assert(Object.values(result.agents).every(agent => agent.safety_brake_ticks === 0));
    assert.equal(result.footprint_audit.overlapping_frames, 0);
    assert.equal(result.footprint_audit.overlapping_intervals, 0);
    assert.equal(result.footprint_audit.inconclusive_intervals, 0);
  }
  assert(vehicle.agents.ego.first_brake_tick < report.landing_tick);
  assert.equal(obstacle.agents.ego.first_brake_tick, report.landing_tick);
});
