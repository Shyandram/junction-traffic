import assert from "node:assert/strict";
import test from "node:test";

import { compareEgoBraking, createEgoBrakingReplay } from "./corridor-ego-braking-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

test("an ego braking pulse propagates through its lane and leaves adjacent traffic unchanged", () => {
  const baseline = createEgoBrakingReplay("baseline");
  const brake = createEgoBrakingReplay("brake");
  assert.deepEqual(baseline.scenario, brake.scenario);
  assert.deepEqual(brake.actions.map(({ speed_caps, ...rest }) => rest), baseline.actions);
  const result = compareEgoBraking();
  const { ego, follower, "second-follower": second, adjacent } = result.actors;
  assert.equal(ego.first_slower_tick, result.start_tick);
  assert(ego.first_slower_tick < follower.first_slower_tick && follower.first_slower_tick < second.first_slower_tick);
  assert(ego.peak_speed_reduction_mps > follower.peak_speed_reduction_mps &&
    follower.peak_speed_reduction_mps > second.peak_speed_reduction_mps && second.peak_speed_reduction_mps > 0);
  assert.deepEqual(adjacent, { first_slower_tick: null, peak_speed_reduction_mps: 0, exit_delay_ticks: 0 });
  assert.deepEqual([result.baseline_completed, result.brake_completed, result.emergency_brakes], [4, 4, 0]);
  assert(result.gaps.every(row => row.brake_gap_m > 0 && row.brake_gap_m < row.baseline_gap_m));
});

test("a short headway preserves body clearance through a full braking pulse", () => {
  const { scenario, actions } = createEgoBrakingReplay("brake");
  scenario.manifest.closed_loop.leader_headway_s = 0.5;
  const world = new CorridorWorld();
  world.reset(scenario);
  let egoStopped = false;
  let completed = 0;
  for (const action of actions) {
    if (action.target_tick >= 31 && action.target_tick <= 90) action.speed_caps = [{ agent_id: "ego", max_speed_mps: 0 }];
    const frame = world.step(action);
    const lane = frame.observation.agents.filter(actor => actor.lane_id === "main")
      .sort((a, b) => a.position_m[0] - b.position_m[0]);
    for (let i = 1; i < lane.length; i++) {
      assert(lane[i].position_m[0] - lane[i - 1].position_m[0] >= 4.5 + 1.7 - 1e-8);
    }
    egoStopped ||= lane.some(actor => actor.id === "ego" && actor.velocity_mps[0] === 0);
    completed += frame.boundary.exited.length;
  }
  assert(egoStopped);
  assert.equal(completed, 4);
});
