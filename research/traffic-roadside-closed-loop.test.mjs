import assert from "node:assert/strict";
import test from "node:test";

import { runRoadsideProbe } from "./traffic-roadside-closed-loop.mjs";

test("the driver brakes, probes within the lane and recenters before resuming", () => {
  const result = runRoadsideProbe({ step: 0.1, approachSpeed: 9, standoff: 10, shift: 0.2,
    parkedType: "car", traffic: null }, "creep");
  assert(result.stopped_s > 0);
  assert(result.probe_s >= result.stopped_s);
  assert(result.peak_offset_m > 0);
  assert(result.recentered_s > result.probe_s);
  assert(result.resume_s > result.recentered_s);
  assert.equal(result.safety_truncations, 0);
  assert.equal(result.footprint.swept_actors.overlapping_intervals, 0);
});

test("a side probe makes an approaching vehicle visible and withdraws", () => {
  for (const step of [0.05, 0.1, 0.2]) {
    const spec = { step, approachSpeed: 6, standoff: 6, shift: 0, parkedType: "car", traffic: { speed: 13, atStation: 9 } };
    const fixed = runRoadsideProbe(spec, "fixed");
    const candidate = runRoadsideProbe(spec, "side");
    assert.equal(fixed.decision, "withdraw-occluded");
    assert.equal(candidate.decision, "withdraw-for-traffic");
    assert(candidate.recentered_s > candidate.first_hazard_s && candidate.recentered_s < spec.traffic.atStation);
    assert(candidate.minimum_parked_gap_m >= 1.7);
    assert.equal(candidate.safety_truncations, 0);
    assert.equal(candidate.footprint.overlapping_frames, 0);
    assert.equal(candidate.footprint.swept_actors.overlapping_intervals, 0);
  }
});

test("a following car safely queues behind the probe and departs after the obstruction clears", () => {
  const result = runRoadsideProbe({ step: 0.1, approachSpeed: 6, standoff: 6, shift: 0,
    parkedType: "car", traffic: { speed: 13, atStation: 9 }, follower: true }, "creep");
  assert.equal(result.decision, "withdraw-for-traffic");
  assert(result.follower_minimum_gap_m >= 1.7 - 1e-8);
  assert(result.follower_completed_s >= result.completed_s);
  assert.equal(result.safety_truncations, 0);
  assert.equal(result.footprint.swept_actors.overlapping_intervals, 0);
});

test("a clear opposing corridor allows a full bypass and return ahead of the parked car", () => {
  const spec = { step: 0.1, approachSpeed: 6, standoff: 11, shift: 0.25, parkedType: "car",
    traffic: null, visibilityRange: 200, obstacleRelease: 25 };
  const result = runRoadsideProbe(spec, "verified-bypass");
  assert(result.bypass_started_s > result.stopped_s);
  assert(result.bypass_returned_s > result.bypass_started_s && result.bypass_returned_s < spec.obstacleRelease);
  assert.equal(result.safety_truncations, 0);
  assert.equal(result.footprint.swept_actors.overlapping_intervals, 0);
});

test("a second probe can wait for a directly observed oncoming vehicle to pass", () => {
  const spec = { step: 0.1, approachSpeed: 6, standoff: 11, shift: 0.25, parkedType: "car",
    traffic: { speed: 13, atStation: 12 }, visibilityRange: 220, obstacleRelease: 25 };
  assert.equal(runRoadsideProbe(spec, "verified-bypass").bypass_started_s, undefined);
  const retry = runRoadsideProbe({ ...spec, retryAfterPassing: true }, "verified-bypass");
  const timing = retry.events.find(event => event.type === "probe_restarted_after_passing")?.time;
  assert(retry.bypass_started_s > timing && timing > spec.traffic.atStation);
  assert.equal(retry.footprint.swept_actors.overlapping_intervals, 0);
});

test("an unobserved access inside the needed opposing corridor blocks entry", () => {
  const spec = { step: 0.1, approachSpeed: 6, standoff: 11, shift: 0.25, parkedType: "car", visibilityRange: 220,
    obstacleRelease: 25, traffic: null, unobservedAccessStation: 90 };
  const result = runRoadsideProbe(spec, "verified-bypass");
  assert.equal(result.bypass_started_s, undefined);
  assert(result.events.some(event => event.type === "bypass_held" && event.reason === "unobserved-access"));
  assert.equal(result.resume_s, 25);
});

test("an opposing vehicle that appears before the lateral commitment permits a safe withdrawal", () => {
  const spec = { step: 0.1, approachSpeed: 6, standoff: 11, shift: 0.25, parkedType: "car", visibilityRange: 220,
    obstacleRelease: 25, follower: true, traffic: { speed: 13, atStation: 12, appearsAt: 7.4 } };
  const result = runRoadsideProbe(spec, "verified-bypass");
  assert(result.bypass_withdrawal_s > result.bypass_started_s);
  assert(result.recentered_s > result.bypass_withdrawal_s);
  assert.equal(result.bypass_returned_s, undefined);
  assert.equal(result.safety_truncations, 0);
  assert.equal(result.footprint.swept_actors.overlapping_intervals, 0);
});

test("a rolling return clears the opposing lane after the original withdrawal window closes", () => {
  const probe = { step: 0.1, approachSpeed: 6, standoff: 17, shift: 0.25, parkedType: "car", visibilityRange: 220,
    obstacleRelease: 25, follower: true, traffic: { speed: 13, atStation: 15, appearsAt: 7.4 } };
  // The oncoming car appears 1.6 s into the bypass: the last tick at which a rolling return is still feasible. When the
  // bypass starts depends on the body sizes (the sight line past the parked car), so the time is read from a first run:
  // 5.8 s with the 4.5 × 1.85 m car (appearing at 7.4 s), 5.7 s with 4.63 × 1.78 m.
  const started = runRoadsideProbe(probe, "verified-bypass").events.find(event => event.type === "bypass_started").time;
  const spec = { ...probe, traffic: { ...probe.traffic, appearsAt: Number((started + 1.6).toFixed(1)) } };
  const baseline = runRoadsideProbe(spec, "verified-bypass");
  assert(baseline.footprint.swept_actors.overlapping_intervals > 0);
  const result = runRoadsideProbe({ ...spec, rollingWithdrawal: true }, "verified-bypass");
  assert(result.events.some(event => event.type === "bypass_rolling_withdrawal"));
  assert(result.recentered_s > spec.traffic.appearsAt && result.recentered_s < spec.traffic.atStation);
  assert(result.follower_minimum_gap_m >= 1.7 - 1e-8);
  assert.equal(result.bypass_returned_s, undefined);
  assert.equal(result.safety_truncations, 0);
  assert.equal(result.footprint.swept_actors.overlapping_intervals, 0);
});

test("the rolling return is declined when detected too late to stop behind the parked car", () => {
  const spec = { step: 0.1, approachSpeed: 6, standoff: 17, shift: 0.25, parkedType: "car", visibilityRange: 220,
    obstacleRelease: 25, follower: true, traffic: { speed: 13, atStation: 12, appearsAt: 10.5 }, rollingWithdrawal: true };
  const result = runRoadsideProbe(spec, "verified-bypass");
  assert.equal(result.bypass_withdrawal_s, undefined);
  assert(result.late_conflict_s > result.bypass_started_s);
});
