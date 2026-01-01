import assert from "node:assert/strict";
import test from "node:test";

import { fitAmitRedEntryRate } from "./amit-red-entry-fit.mjs";

const thresholds = { min_red_s: 3, clear_s: 0.5, approach_m: 12 };
const field = (decision_steps, crossed) => ({ type: "motorcycle", field: { eligibility: { decision_steps, crossed } } });
const clip = (recording_id, rows, step_ns = 100_000_000) => ({ recording_id, red_exposure_pairs: {
  step_ns, eligibility: thresholds, compliant: { pairs: rows },
} });

test("fit uses verified field decision steps from explicitly selected recordings only", () => {
  const report = { clips: [clip("A04-01", [field(4, true), field(5, false), field(1, true)]),
    clip("A04-02", [field(10, false)]), clip("A04-03", [field(500, false)])] };
  const fit = fitAmitRedEntryRate(report, ["A04-01", "A04-02"], { type: "motorcycle", seed: 7 });
  assert.equal(fit.attempt_rate_per_s_by_type.motorcycle, -Math.log1p(-0.1) / 0.1);
  assert.equal(fit.seed, 7);
  assert.deepEqual(fit.calibration.recordings, ["A04-01", "A04-02"]);
  assert.equal(fit.calibration.decision_steps, 20);
  assert.equal(fit.calibration.eligible_crossings, 2);
  assert.equal(fit.calibration.eligible_seconds, 2);
  assert.equal(fitAmitRedEntryRate(report, ["A04-02"]).attempt_rate_per_s_by_type.motorcycle, 0);
});

test("fit rejects unobserved, saturated or incompatible exposures", () => {
  const report = { clips: [clip("A04-01", [field(0, false)]), clip("A04-02", [field(1, true)]),
    clip("A04-03", [field(5, false)], 200_000_000)] };
  assert.throws(() => fitAmitRedEntryRate(report, ["A04-01"]), /finite estimate/);
  assert.throws(() => fitAmitRedEntryRate(report, ["A04-02"]), /finite estimate/);
  assert.throws(() => fitAmitRedEntryRate(report, ["A04-01", "A04-03"]), /share a step size/);
  assert.throws(() => fitAmitRedEntryRate(report, ["A03-01"]), /missing.*A03-01/i);
});
