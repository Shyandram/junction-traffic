import assert from "node:assert/strict";
import test from "node:test";

import { trial } from "./traffic-roadside-peek.mjs";

test("visibility of a single reference point does not declare a hidden approaching vehicle clear", () => {
  const input = { step: 0.1, parkStation: 21, parkWidth: 1.85, parkShift: 0, oncoming: true, probe: true };
  assert.equal(trial(input).decision, "sight-established");
  const guarded = trial({ ...input, survey: "corridor" });
  assert.notEqual(guarded.decision, "sight-established");
  assert(guarded.returned_s > guarded.decision_s);
  assert.equal(guarded.samples.at(-1).offset_m, 0);
  assert.equal(guarded.overlapping_frames, 0);
  assert.deepEqual(trial({ ...input, survey: "corridor" }), guarded);
});

test("a probe returns when its full in-lane offset still leaves the road obscured", () => {
  for (const step of [0.05, 0.1, 0.2]) {
    const trialResult = trial({ step, parkStation: 17, parkWidth: 2.45, parkShift: 0.2, oncoming: false, probe: true, survey: "corridor" });
    assert.equal(trialResult.decision, "withdraw-occluded");
    assert(trialResult.peak_offset_m <= 0.675 + 1e-9);
    assert(trialResult.samples.every((row, index, samples) => index === 0 ||
      Math.abs(row.offset_m - samples[index - 1].offset_m) <= 0.5 * step + 1e-9));
    assert.equal(trialResult.samples.at(-1).offset_m, 0);
    assert.equal(trialResult.overlapping_frames, 0);
  }
});
