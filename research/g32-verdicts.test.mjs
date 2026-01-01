// G32 phase A Task 18: verdict functions (hard bound, range band, band_median bootstrap CI, no_event outcome collection).
import test from "node:test";
import assert from "node:assert/strict";
import {
  bandMedianVerdict,
  bandVerdict,
  baselineOutcomeRows,
  collectBaselineOutcomes,
  collectOutcomes,
  createLcg,
  DEFAULT_MIN_SAMPLES_BAND,
  HARD_BOUND_ABS_TOL,
  hardBoundVerdict,
  quantile,
} from "./g32/verdicts.mjs";

test("g32 hardBoundVerdict and bandVerdict edges", () => {
  assert.equal(HARD_BOUND_ABS_TOL, 1e-9);
  assert.equal(DEFAULT_MIN_SAMPLES_BAND, 5);
  assert.equal(hardBoundVerdict(7.6, 7.6), "pass");
  assert.equal(hardBoundVerdict(7.6 + 5e-16, 7.6), "pass"); // float differencing noise inside 1e-9
  assert.equal(hardBoundVerdict(7.6 + 2e-9, 7.6), "fail");
  assert.equal(hardBoundVerdict(7.61, 7.6), "fail");
  assert.equal(bandVerdict(1, { low: 1, high: 2 }), "pass");
  assert.equal(bandVerdict(2, { low: 1, high: 2 }), "pass");
  assert.equal(bandVerdict(2.01, { low: 1, high: 2 }), "fail");
  assert.equal(bandVerdict(0.99, { low: 1, high: 2 }), "fail");
  assert.throws(() => hardBoundVerdict(NaN, 7.6), TypeError);
  assert.throws(() => bandVerdict(1, { low: 3, high: 2 }), /low <= high/);
});

test("g32 bandMedianVerdict uses reference tolerance plus the simulation-side 95% CI of the median", () => {
  const tight = bandMedianVerdict([3, 3, 3, 3, 3], { median: 3.1, tolerance_ref: 0.2 });
  assert.equal(tight.verdict, "pass");
  assert.equal(tight.ci_half_width, 0);
  assert.equal(tight.n, 5);
  assert.ok(Math.abs(tight.diff - 0.1) < 1e-12);
  assert.ok(Math.abs(tight.tolerance_total - 0.2) < 1e-12);
  assert.equal(bandMedianVerdict([3, 3, 3, 3, 3], { median: 3.5, tolerance_ref: 0.2 }).verdict, "fail");

  // Pin exact CI half-width and tolerance_total for default seed=42, draws=10000
  const wide = bandMedianVerdict([1, 5, 1, 5, 1, 5, 3], { median: 3.6, tolerance_ref: 0.05 });
  assert.equal(wide.ci_half_width, 2);
  assert.equal(wide.tolerance_total, 2.05);
  assert.equal(wide.verdict, "pass"); // diff = 0.6 > tolerance_ref (0.05) passes only because of CI

  const seq = bandMedianVerdict([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], { median: 6.5, tolerance_ref: 0.1 });
  assert.equal(seq.ci_half_width, 3);
  assert.equal(seq.tolerance_total, 3.1);
  // tolerance_ref < diff <= tolerance_total: passes with CI, would fail with zero CI
  const ciDecisive = bandMedianVerdict([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], { median: 9.0, tolerance_ref: 0.1 });
  assert.ok(ciDecisive.diff > 0.1 && ciDecisive.diff <= ciDecisive.tolerance_total);
  assert.equal(ciDecisive.verdict, "pass");

  const empty = bandMedianVerdict([], { median: 1, tolerance_ref: 0.1 });
  assert.equal(empty.verdict, "not_evaluated");
  assert.equal(empty.n, 0);
  assert.equal(bandMedianVerdict([3, 3, 3, 3], { median: 3, tolerance_ref: 0.1 }, { min_samples: 5 }).verdict, "not_evaluated");
  assert.deepEqual(
    bandMedianVerdict([1, 2, 9], { median: 2, tolerance_ref: 0.1 }),
    bandMedianVerdict([1, 2, 9], { median: 2, tolerance_ref: 0.1 }),
  ); // seed 42, reproducible
  const input = [9, 1, 5];
  bandMedianVerdict(input, { median: 5, tolerance_ref: 0.1 }, { seed: 42, draws: 100 });
  assert.deepEqual(input, [9, 1, 5]);
});

test("g32 collectOutcomes skips no_event rows and counts them, never as a pass", () => {
  assert.deepEqual(
    collectOutcomes([
      { outcome: "ok", value: 1 },
      { outcome: "no_event", value: null },
      { outcome: "ok", value: 3 },
    ].map((r) => ({ ...r }))),
    { values: [1, 3], no_event: 1, invalid: 0, missing: 0 },
  );
  assert.deepEqual(
    collectOutcomes([
      { outcome: "no_event", value: 99 },
      { outcome: "invalid_rear_bypass", value: 5 },
      { outcome: "ok", value: null },
      { outcome: "ok", value: Infinity },
      { outcome: "ok", value: 2 },
    ]),
    { values: [2], no_event: 1, invalid: 1, missing: 2 },
  );
  assert.throws(() => collectOutcomes([{ outcome: "ok", value: NaN }]), TypeError);
});

test("g32 baselineOutcomeRows and collectBaselineOutcomes adapt runner rows", () => {
  const rows = [
    { id: "c1", case: {}, outcome: "ok", metrics: { ldbo_m: -0.25 } },
    { id: "c2", case: {}, outcome: "no_event", metrics: null },
    { id: "c3", case: {}, outcome: "invalid_rear_bypass", metrics: { ldbo_m: 1.5 } },
    { id: "c4", case: {}, outcome: "ok", metrics: { ldbo_m: null } },
  ];
  assert.deepEqual(baselineOutcomeRows(rows, (m) => m.ldbo_m), [
    { outcome: "ok", value: -0.25 },
    { outcome: "no_event", value: null },
    { outcome: "invalid_rear_bypass", value: null },
    { outcome: "ok", value: null },
  ]);
  assert.deepEqual(collectBaselineOutcomes(rows, (m) => m.ldbo_m), {
    values: [-0.25],
    no_event: 1,
    invalid: 1,
    missing: 1,
  });
});

test("g32 verdicts LCG and quantile match deterministic definitions", () => {
  const a = createLcg(42);
  assert.deepEqual([a(), a(), a()], [1083814273, 378494188, 2479403867]);
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([10, 20, 30, 40], 0.5), 25);
  assert.equal(quantile([10, 20, 30, 40, 50], 0.05), 12);
});
