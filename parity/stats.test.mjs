import assert from "node:assert/strict";
import test from "node:test";
import { bootstrap, createLcg, drawIndex, halfWidth, pairedContrast, percentileInterval, quantile, stratifiedResample, wasserstein1 } from "./stats.mjs";

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;

test("the LCG reproduces the repo bootstrap sequence", () => {
  const r = createLcg(42);
  assert.deepEqual([r(), r(), r()], [1083814273, 378494188, 2479403867]);
});

test("drawIndex maps a uint32 draw onto [0, n)", () => {
  assert.equal(drawIndex(() => 0, 5), 0);
  assert.equal(drawIndex(() => 2 ** 32 - 1, 5), 4);
  assert.equal(drawIndex(() => 2 ** 31, 4), 2);
});

test("wasserstein1 matches hand-computed distances", () => {
  assert.equal(wasserstein1([0], [1]), 1);
  assert.equal(wasserstein1([0, 1], [1, 0]), 0);
  assert.ok(Math.abs(wasserstein1([0, 0, 1], [0, 1, 1]) - 1 / 3) < 1e-12);
  assert.equal(wasserstein1([], [1]), null);
  assert.equal(wasserstein1([1], []), null);
});

test("wasserstein1 rejects non-finite elements instead of coercing them", () => {
  assert.throws(() => wasserstein1([null, 1], [0]), TypeError);
  assert.throws(() => wasserstein1([0], [NaN]), TypeError);
  assert.throws(() => wasserstein1([Infinity], [0]), TypeError);
  assert.throws(() => wasserstein1(["1"], [0]), TypeError);
  assert.throws(() => wasserstein1([], [NaN]), TypeError);
  assert.equal(wasserstein1([], []), null);
});

test("wasserstein1 handles unequal sample sizes by integrating the CDF gap", () => {
  // F_a jumps to 1 at 0; F_b is 1/2 on [0, 2) and 1 from 2: |F_a - F_b| = 1/2 over a length of 2.
  assert.ok(Math.abs(wasserstein1([0], [0, 2]) - 1) < 1e-12);
  assert.equal(wasserstein1([1, 1, 1], [1]), 0);
});

test("quantile interpolates like amit-signal-acceptance", () => {
  assert.equal(quantile([4, 1, 3, 2], 0.5), 2.5);
  assert.equal(quantile([5], 0.975), 5);
  assert.equal(quantile([], 0.5), null);
});

test("identical blocks have zero half-width", () => {
  const { samples } = bootstrap(new Map([["c", [2, 2, 2]]]), pairs => mean(pairs.map(([, v]) => v)));
  assert.equal(halfWidth(samples), 0);
});

test("a two-block mean bootstrap gives half-width 1", () => {
  const { samples } = bootstrap(new Map([["c", [0, 2]]]), pairs => mean(pairs.map(([, v]) => v)));
  assert.deepEqual(percentileInterval(samples), [0, 2]);
  assert.equal(halfWidth(samples), 1);
});

test("stratified resampling never mixes strata", () => {
  const pairs = stratifiedResample(new Map([["b", [1, 2, 3]], ["a", [9]]]), createLcg(42));
  assert.deepEqual(pairs.map(([s]) => s), ["a", "b", "b", "b"]);
  assert.equal(pairs[0][1], 9);
  assert.ok(pairs.slice(1).every(([, v]) => [1, 2, 3].includes(v)));
});

test("pairedContrast counts null draws instead of producing NaN", () => {
  const out = pairedContrast(new Map([["c", [1, null]]]), p => p.some(([, v]) => v === null) ? null : 1, () => 0, { draws: 100 });
  assert.ok(out.null_draws > 0);
  assert.ok(out.interval.every(Number.isFinite) || out.interval.every(v => v === null));
});

test("a non-finite statistic is a null draw, not a sample", () => {
  const out = bootstrap(new Map([["c", [0, 1]]]), p => 1 / mean(p.map(([, v]) => v)), { draws: 200 });
  assert.ok(out.null_draws > 0);
  assert.ok(out.samples.every(Number.isFinite));
  assert.equal(out.samples.length + out.null_draws, 200);
});

test("pairedContrast is the same-resample difference with the stated point and block counts", () => {
  const strata = new Map([["b", [1, 3]], ["a", [10]]]);
  const total = pairs => pairs.reduce((sum, [, v]) => sum + v, 0);
  const out = pairedContrast(strata, total, p => total(p) / 2, { draws: 500 });
  assert.equal(out.point, 14 - 7);
  assert.equal(out.draws, 500);
  assert.equal(out.null_draws, 0);
  assert.deepEqual(out.blocks_by_stratum, { a: 1, b: 2 });
  assert.ok(out.interval[0] <= out.point && out.point <= out.interval[1]);
});

test("pairedContrast applies both statistics to one resample per draw", () => {
  const strata = new Map([["c", [1, 2, 3, 4, 5, 6]]]);
  const total = pairs => pairs.reduce((sum, [, v]) => sum + v, 0);
  const out = pairedContrast(strata, total, p => total(p), { draws: 300 });
  assert.equal(out.point, 0);
  assert.deepEqual(out.interval, [0, 0]);
  assert.equal(out.null_draws, 0);
});

test("an all-null bootstrap yields a null interval and half-width", () => {
  assert.deepEqual(percentileInterval([]), [null, null]);
  assert.equal(halfWidth([]), null);
});

test("the bootstrap is reproducible for a seed and differs across seeds", () => {
  const strata = new Map([["c", [0, 1, 2, 3, 4, 5]]]);
  const stat = pairs => mean(pairs.map(([, v]) => v));
  assert.deepEqual(bootstrap(strata, stat, { draws: 50 }), bootstrap(strata, stat, { draws: 50 }));
  assert.notDeepEqual(bootstrap(strata, stat, { draws: 50, seed: 7 }).samples, bootstrap(strata, stat, { draws: 50 }).samples);
});
