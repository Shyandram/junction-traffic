import assert from "node:assert/strict";
import test from "node:test";

import { runJunctionLaneChoice } from "./traffic-lane-choice-benchmark.mjs";

test("bounded cooperation asks only the blocking target-lane follower to ease off", () => {
  const spec = { id: "cooperation", sourceSpeed: 4, targetSpeed: 12, rearSpeed: 12, frontGap: 30, rearGap: 10 };
  const baseline = runJunctionLaneChoice(spec, 0.1, "projected-space", false, { cooperationExperiment: true });
  const candidate = runJunctionLaneChoice(spec, 0.1, "projected-space", false, { cooperativeDeceleration: 1 });
  assert.deepEqual(candidate.initial, baseline.initial);
  assert(candidate.cooperation.length > 0);
  assert(candidate.cooperation.every(row => row.follower === "target-rear" && row.requested_deceleration_mps2 <= 1 + 1e-8));
  assert.equal(Object.keys(candidate.exits).length, 5);
  assert.equal(candidate.footprints.overlapping_frames, 0);
});

test("a gap forecast helps a slower blocker create a usable opening and skips a faster blocker", () => {
  const spec = { id: "forecast", sourceSpeed: 3, targetSpeed: 8, rearSpeed: 7, frontGap: 18, rearGap: 5, tailGap: 22 };
  for (const step of [0.05, 0.1, 0.2]) {
    const options = { cooperationExperiment: true };
    const baseline = runJunctionLaneChoice(spec, step, "projected-space", false, options);
    const run = rearSpeed => runJunctionLaneChoice({ ...spec, rearSpeed }, step, "projected-space", false,
      { ...options, cooperativeDeceleration: 1, forecast: true });
    const candidate = run(spec.rearSpeed);
    assert.deepEqual(candidate.initial, baseline.initial);
    assert.equal(candidate.changes.length, 1);
    // The unaided gap is marginal: at 0.2 s steps the baseline always finds it, at 0.05 s it never does, and at 0.1 s it
    // depends on the body size (with the 4.63 × 1.78 m car it finds it at 4.4 s; with 4.5 × 1.85 m it did not).
    if (step === 0.05) assert.equal(baseline.changes.length, 0);
    if (baseline.changes.length === 0) {
      assert(candidate.cooperation.length > 0);
      assert(candidate.detector_s.ego < baseline.detector_s.ego);
    } else {
      assert.equal(baseline.changes.length, 1);
      assert.equal(candidate.cooperation.length, 0);
      assert.equal(candidate.detector_s.ego, baseline.detector_s.ego);
    }
    assert(candidate.detector_s["target-tail"] - baseline.detector_s["target-tail"] < 1.5);
    assert.equal(candidate.safety_brakes, 0);
    assert.equal(candidate.footprints.swept_lane_changes.overlapping_intervals, 0);
    assert.equal(run(13).cooperation.length, 0);
  }
});

test("an optional overtaking return uses the cleared original lane and preserves both vehicle streams", () => {
  const spec = { id: "return", sourceSpeed: 4, targetSpeed: 6, rearSpeed: 9, frontGap: 18, rearGap: 18 };
  const baseline = runJunctionLaneChoice(spec, 0.1, "projected-space");
  const candidate = runJunctionLaneChoice(spec, 0.1, "projected-space", true);
  assert.deepEqual(candidate.initial, baseline.initial);
  assert.deepEqual(baseline.changes.map(({ from, to }) => [from, to]), [[0, 1]]);
  assert.deepEqual(candidate.changes.map(({ from, to }) => [from, to]), [[0, 1], [1, 0]]);
  assert.equal(Object.keys(candidate.exits).length, 5);
  assert.equal(candidate.safety_brakes, 0);
  assert.equal(candidate.footprints.overlapping_frames, 0);
  assert.equal(candidate.footprints.swept_lane_changes.overlapping_intervals, 0);
});

test("overtaking return holds when the overtaken car cannot absorb the new rear envelope", () => {
  const spec = { id: "tight-return", sourceSpeed: 4, targetSpeed: 6, rearSpeed: 9, frontGap: 30, rearGap: 18 };
  const candidate = runJunctionLaneChoice(spec, 0.1, "projected-space", true);
  assert.equal(Object.keys(candidate.exits).length, 5);
  assert.equal(candidate.safety_brakes, 0);
  assert.equal(candidate.footprints.overlapping_frames, 0);
});
