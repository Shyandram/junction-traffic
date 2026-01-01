import assert from "node:assert/strict";
import test from "node:test";

import { compareWinchRecovery } from "./corridor-winch-recovery-demo.mjs";
import { createWinchPull } from "./corridor-winch-pull.mjs";

const setup = { distance_m: 4, mass_kg: 1000, slack_m: 0.5, drum_speed_mps: 1,
  static_coefficient: 0.3, sliding_coefficient: 0.2, winch_limit_n: 9000, cable_limit_n: 8000, anchor_limit_n: 5000 };
const close = (actual, expected) => assert(Math.abs(actual - expected) < 1e-8, `${actual} differs from ${expected}`);

test("slack produces no tension and insufficient anchor capacity cannot initiate motion", () => {
  const stalled = createWinchPull({ ...setup, anchor_limit_n: 2500 });
  const slack = stalled.sample(0.2);
  assert.equal(slack.phase, "taking_slack");
  close(slack.remaining_slack_m, 0.3);
  close(slack.tension_n, 0);
  const held = stalled.sample(3);
  assert.equal(held.phase, "stalled");
  close(held.distance_m, 0);
  close(held.speed_mps, 0);
  close(held.tension_n, 2500);
  assert.equal(stalled.duration_s, null);
});

test("force-limited pull, drum cruise, and friction-only coast conserve energy", () => {
  const pull = createWinchPull(setup);
  const friction = 0.2 * 1000 * 9.81;
  const acceleration = (5000 - friction) / 1000;
  const speedTime = 1 / acceleration;
  const brakeTime = 1000 / friction;
  close(pull.duration_s, 0.5 + 4 + 0.5 * (speedTime + brakeTime));
  const early = pull.sample(0.6);
  close(early.acceleration_mps2, acceleration);
  close(early.distance_m, 0.5 * acceleration * 0.1 ** 2);
  close(early.tension_n, 5000);
  const cruise = pull.sample(2);
  assert.equal(cruise.phase, "drum_limited");
  close(cruise.speed_mps, 1);
  close(cruise.tension_n, friction);
  const coast = pull.sample(pull.duration_s - 0.05);
  assert.equal(coast.phase, "coasting");
  close(coast.tension_n, 0);
  close(coast.acceleration_mps2, -friction / 1000);
  for (let time = 0; time < pull.duration_s; time += 0.03) {
    const { speed_mps, line_work_j, friction_work_j } = pull.sample(time);
    close(line_work_j - friction_work_j, 500 * speed_mps ** 2);
  }
  const stopped = pull.sample(pull.duration_s + 0.1);
  assert.equal(stopped.phase, "stopped");
  close(stopped.distance_m, 4);
  close(stopped.speed_mps, 0);
  close(stopped.friction_work_j, friction * 4);
  close(stopped.line_work_j, friction * 4);
});

test("a short pull can stop below drum speed and respects each capacity", () => {
  const pull = createWinchPull({ ...setup, distance_m: 0.04, winch_limit_n: 4200, cable_limit_n: 4000 });
  assert.equal(pull.tension_limit_n, 4000);
  assert(pull.peak_speed_mps > 0 && pull.peak_speed_mps < 1);
  close(pull.sample(pull.duration_s).distance_m, 0.04);
  assert.throws(() => createWinchPull({ ...setup, sliding_coefficient: 0.4 }), /friction/i);
});

test("the capped anchor holds the original vehicle on the road until reinforcement", () => {
  const { firm, reinforced, reinforcement_tick } = compareWinchRecovery();
  assert.equal(firm.demand_sha256, reinforced.demand_sha256);
  assert.equal(firm.stalled_ticks, 0);
  assert(reinforced.stalled_ticks > 0);
  assert.equal(reinforced.breakaway_tick, reinforcement_tick);
  assert(firm.breakaway_tick < reinforced.breakaway_tick);
  assert(firm.main_clear_tick < reinforced.main_clear_tick);
  assert(firm.exits.follower < reinforced.exits.follower);
  assert.equal(firm.exits.elevated, reinforced.exits.elevated);
  assert.equal(firm.exits.adjacent, reinforced.exits.adjacent);
  for (const run of [firm, reinforced]) {
    assert.deepEqual(run.removed, ["wreck", "winch-truck"]);
    assert.equal(run.requested, run.removed.length + Object.keys(run.exits).length);
    assert(run.main_clear_tick < run.road_clear_tick && run.road_clear_tick < run.stop_tick && run.stop_tick < run.clear_tick);
    assert.deepEqual(run.wreck_lanes, ["ground", "recovery-shoulder"]);
    assert.equal(run.audit.overlapping_frames, 0);
    assert.equal(run.audit.swept_actors.overlapping_intervals, 0);
    assert.equal(run.audit.swept_actors.inconclusive_intervals, 0);
    close(run.line_work_j, 1500 * 9.81 * 0.27 * 8);
    close(run.max_speed_mps, 0.8);
    close(run.max_tension_n, 8500);
  }
});
