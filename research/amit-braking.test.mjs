import assert from "node:assert/strict";
import test from "node:test";

import { createApproachBrakingAudit, createBrakingPairObserver } from "./amit-braking.mjs";

function observations({ followerBrakes = false, missingAt, leaveAt, cutInAt, skipAt, missingFrameAt, until = 35 } = {}) {
  const observer = createBrakingPairObserver({ origin: [0, 0], direction: [1, 0], step_ns: 100_000_000 });
  let lead = -48, follower = -67;
  for (let tick = 0; tick <= until; tick++) {
    const leadSpeed = Math.max(6, 10 - 0.4 * Math.max(0, tick - 5));
    const followSpeed = followerBrakes ? Math.max(6, 10 - 0.4 * Math.max(0, tick - 9)) : 10;
    const car = (id, x, speed, y = 0) => ({ id, type: "car", valid: true, position_m: [x, y, 0], yaw_rad: 0,
      velocity_mps: [speed, 0, 0], length_m: 4.5 });
    if (tick !== skipAt) observer.step({ tick, frameObserved: tick !== missingFrameAt, agents: [
      car("lead", tick === leaveAt ? 0 : lead, leadSpeed),
      ...(tick === cutInAt ? [car("cut-in", lead - 7, 10)] : []),
      car("adjacent", lead - 4, 10, 3.5),
      ...(tick === missingAt ? [] : [car("follower", follower, followSpeed)]),
    ] });
    lead += leadSpeed / 10;
    follower += followSpeed / 10;
  }
  return observer.result();
}

test("measures a delayed following response and excludes the adjacent lane", () => {
  const [event, ...rest] = observations({ followerBrakes: true });
  assert.equal(rest.length, 0);
  assert.equal(event.leader_id, "lead");
  assert.equal(event.follower_id, "follower");
  assert.equal(event.outcome, "slowed");
  assert.equal(event.response_tick - event.leader_tick, 4);
});

test("separates no measured response from a pair lost during the response window", () => {
  assert.equal(observations()[0].outcome, "no_response");
  assert.equal(observations({ missingAt: 12 })[0].outcome, "censored");
});

test("separates missing tracks, window exits, new leaders, skipped frames and unfinished recordings", () => {
  for (const [settings, reason] of [
    [{ missingAt: 12 }, "track_missing"], [{ leaveAt: 12 }, "outside_window"], [{ cutInAt: 12 }, "leader_changed"],
    [{ skipAt: 12 }, "frame_gap"], [{ missingFrameAt: 12 }, "frame_gap"], [{ until: 11 }, "recording_end"],
  ]) {
    const [event] = observations(settings);
    assert.equal(event.outcome, "censored");
    assert.equal(event.censor_reason, reason);
    assert.equal(event.last_pair_tick, 11);
  }
});

test("counts approach exposure only for continuous moving pairs inside the shared gates", () => {
  const gate = x => ({ line_m: [[x, -2, 0], [x, 2, 0]], direction_xy: [1, 0] });
  const audit = createApproachBrakingAudit({ upstream: gate(-60), stop: gate(0) }, 100_000_000,
    [{ tick: 0, until_tick: 11, state: "green" }]);
  const car = (id, x, y, speed) => ({ id, type: "car", valid: true, position_m: [x, y, 0], yaw_rad: 0,
    velocity_mps: [speed, 0, 0], length_m: 4.5 });
  for (let tick = 0; tick <= 12; tick++) {
    const rearSpeed = tick < 11 ? 10 : 8;
    audit.step({ tick, agents: [
      car("lead", -44 + tick, 0, tick < 9 ? 10 : 8),
      car("follower", -60 + tick, 0, rearSpeed),
      car("outside", -52 + tick, 3, 10),
    ] });
  }
  const report = audit.result();
  assert.equal(report.totals.slowed, 1);
  assert.equal(report.by_signal_at_leader_sample.green.slowed, 1);
  assert.equal(report.by_pair["car/car"].median_delay_s, 0.2);
  assert(report.totals.at_risk_pair_seconds > 0 && report.totals.at_risk_pair_seconds < 1);
  assert.equal(report.totals.slowed_fraction_among_resolved, 1);
  const exposure = report.totals.pair_exposure;
  assert(exposure.paired_observation_seconds > exposure.eligible.pair_seconds);
  assert.equal(exposure.eligible.pair_seconds, report.totals.at_risk_pair_seconds);
  assert.equal(exposure.eligible.unique_pairs, 1);
  assert.deepEqual(exposure.eligible.net_gap_m, { p10: 11.5, p50: 11.5, p90: 11.5 });
  assert.equal(exposure.eligible.aligned_within_0_1_m_pair_seconds, exposure.eligible.pair_seconds);
  assert(exposure.excluded_pair_seconds.history_or_leader > 0);
  assert.equal(report.by_pair["car/car"].pair_exposure.eligible.pair_seconds, exposure.eligible.pair_seconds);
  assert.deepEqual(report.totals.response_by_horizon["0.5"], { slowed: 1, observed_without_slowing: 0, unknown: 0,
    lower_fraction: 1, upper_fraction: 1 });
});

test("eligibility diagnostics preserve lateral gaps and count low speeds separately from missing history", () => {
  const gate = x => ({ line_m: [[x, -2, 0], [x, 2, 0]], direction_xy: [1, 0] });
  const audit = createApproachBrakingAudit({ upstream: gate(-60), stop: gate(0) }, 100_000_000, []);
  const actor = (id, x, y, speed) => ({ id, type: "motorcycle", valid: true, position_m: [x, y, 0],
    yaw_rad: 0, velocity_mps: [speed, 0, 0], length_m: 2 });
  for (let tick = 0; tick <= 12; tick++) {
    audit.step({ tick, agents: [actor("front", -40 + tick, 0.25, 8),
      actor("back", -48 + tick, -0.75, tick >= 10 ? 3 : 8)] });
  }
  const exposure = audit.result().totals.pair_exposure;
  assert.equal(exposure.paired_observation_seconds, 1.3);
  assert.equal(exposure.excluded_pair_seconds.history_or_leader, 0.6);
  assert.equal(exposure.excluded_pair_seconds.speed_threshold, 0.3);
  assert.equal(exposure.eligible.pair_seconds, 0.4);
  assert.deepEqual(exposure.eligible.lateral_separation_m, { p10: 1, p50: 1, p90: 1 });
  assert.equal(exposure.eligible.aligned_within_0_1_m_pair_seconds, 0);
});

test("a shorter horizon can resolve an event censored later, while an earlier loss bounds the fraction", () => {
  const gate = x => ({ line_m: [[x, -2, 0], [x, 2, 0]], direction_xy: [1, 0] });
  const audit = createApproachBrakingAudit({ upstream: gate(-70), stop: gate(0) }, 100_000_000, []);
  const actor = (id, x, speed) => ({ id, position_m: [x, 0, 0], velocity_mps: [speed, 0, 0],
    yaw_rad: 0, length_m: 4, type: "car", valid: true });
  for (let tick = 0; tick <= 16; tick++) {
    audit.step({ tick, agents: [actor("lead", -45 + tick, tick < 8 ? 10 : 8),
      ...(tick < 15 ? [actor("rear", -62 + tick, 10)] : [])] });
  }
  const { totals } = audit.result();
  assert.deepEqual(totals.censored_by_reason, { track_missing: 1 });
  assert.deepEqual(totals.response_by_horizon["0.5"], { slowed: 0, observed_without_slowing: 1, unknown: 0,
    lower_fraction: 0, upper_fraction: 0 });
  assert.deepEqual(totals.response_by_horizon["1"], { slowed: 0, observed_without_slowing: 0, unknown: 1,
    lower_fraction: 0, upper_fraction: 1 });
});
