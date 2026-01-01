// G32 phase A Task 18: pure acceptance verdict functions (hard bound, range band, band_median bootstrap CI, no_event collection).
// Own copy of createLcg (Numerical Recipes uint32 LCG) and quantile so lock C's import closure stays independent of parity/stats.mjs.
// Rules registered for Task 19/20 aggregation (design spec 6.4, G32A-32):
// - hardBoundVerdict allows HARD_BOUND_ABS_TOL = 1e-9 m/s^2 for float differencing noise when braking right at capability.
// - band_median and range_band rows require min_samples = 5 ok simulation cases (assumed definition); when n < min_samples,
//   the row verdict is "not_evaluated" (never "pass").
// - A "not_evaluated" verdict on any counts_in_overall row (including active rows with unresolved per_vehicle_trait thresholds)
//   is NOT a pass in the spec 6.4 overall microscopic-correctness check.

export const HARD_BOUND_ABS_TOL = 1e-9; // assumed: 1e-9 tolerance for float differencing noise on exact-capability runs
export const DEFAULT_MIN_SAMPLES_BAND = 5; // assumed (definition, G32A-32): minimum ok cases for non-degenerate band/bootstrap CI

const isNum = (x) => typeof x === "number" && Number.isFinite(x);

/** Seeded uint32 LCG (Numerical Recipes constants 1664525 and 1013904223). */
export function createLcg(seed) {
  if (!isNum(seed)) throw new TypeError("createLcg needs a finite numeric seed");
  let r = seed >>> 0;
  return () => {
    r = (Math.imul(1664525, r) + 1013904223) >>> 0;
    return r;
  };
}

/** Linear-interpolation empirical quantile in [0, 1]; returns null for an empty array. */
export function quantile(values, fraction) {
  if (!Array.isArray(values)) throw new TypeError("quantile needs an array of numbers");
  if (!isNum(fraction) || fraction < 0 || fraction > 1) throw new RangeError("quantile fraction must be in [0, 1]");
  if (!values.length) return null;
  for (const v of values) {
    if (!isNum(v)) throw new TypeError("quantile needs finite numbers");
  }
  const sorted = values.toSorted((a, b) => a - b);
  const index = (sorted.length - 1) * fraction;
  const lower = Math.floor(index);
  return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
}

/** Upper hard-bound verdict: pass iff value <= upper + abs_tol (default HARD_BOUND_ABS_TOL = 1e-9). */
export function hardBoundVerdict(value, upper, { abs_tol = HARD_BOUND_ABS_TOL } = {}) {
  if (!isNum(value) || !isNum(upper) || !isNum(abs_tol) || abs_tol < 0) {
    throw new TypeError("hardBoundVerdict needs finite numbers and non-negative abs_tol");
  }
  return value <= upper + abs_tol ? "pass" : "fail";
}

/** Inclusive range-band verdict: pass iff low <= value <= high. */
export function bandVerdict(value, { low, high }) {
  if (!isNum(value) || !isNum(low) || !isNum(high)) throw new TypeError("bandVerdict needs finite numbers");
  if (low > high) throw new Error("bandVerdict needs low <= high");
  return value >= low && value <= high ? "pass" : "fail";
}

/**
 * Median-only comparison (spec 6.1): compares the simulation median against the reference median with
 * total tolerance = tolerance_ref + 95% bootstrap CI half-width of the simulation median (LCG seed 42, 10000 draws).
 * Returns "not_evaluated" when n === 0 or n < min_samples.
 */
export function bandMedianVerdict(simValues, { median, tolerance_ref }, { seed = 42, draws = 10000, min_samples = 1 } = {}) {
  if (!Array.isArray(simValues)) throw new TypeError("bandMedianVerdict needs an array of simulation values");
  for (const v of simValues) {
    if (!isNum(v)) throw new TypeError("bandMedianVerdict needs finite simulation values");
  }
  if (!isNum(median) || !isNum(tolerance_ref) || tolerance_ref < 0) {
    throw new TypeError("bandMedianVerdict needs finite median and non-negative tolerance_ref");
  }
  if (!isNum(seed) || !Number.isInteger(draws) || draws < 1 || !Number.isInteger(min_samples) || min_samples < 1) {
    throw new TypeError("bandMedianVerdict needs a finite seed, positive integer draws and positive integer min_samples");
  }
  const n = simValues.length;
  if (n === 0 || n < min_samples) {
    return { verdict: "not_evaluated", diff: null, tolerance_total: null, ci_half_width: null, n };
  }
  const simMedian = quantile(simValues, 0.5);
  const rng = createLcg(seed);
  const medians = new Array(draws);
  const sample = new Array(n);
  for (let d = 0; d < draws; d++) {
    for (let k = 0; k < n; k++) {
      sample[k] = simValues[Math.floor((rng() / 2 ** 32) * n)];
    }
    medians[d] = quantile(sample, 0.5);
  }
  const ci_half_width = (quantile(medians, 0.975) - quantile(medians, 0.025)) / 2;
  const tolerance_total = tolerance_ref + ci_half_width;
  const diff = Math.abs(simMedian - median);
  const verdict = diff <= tolerance_total ? "pass" : "fail";
  return { verdict, diff, tolerance_total, ci_half_width, n };
}

/**
 * Collect finite numeric values ONLY from rows with outcome === "ok".
 * Counts outcome === "no_event" in no_event, any other non-"ok" outcome in invalid, and ok rows with null/non-finite
 * value in missing (throwing TypeError on NaN or non-numeric types).
 */
export function collectOutcomes(rows) {
  if (!Array.isArray(rows)) throw new TypeError("collectOutcomes needs an array of rows");
  const values = [];
  let no_event = 0;
  let invalid = 0;
  let missing = 0;
  for (const row of rows) {
    if (row === null || typeof row !== "object") throw new TypeError("collectOutcomes row must be an object");
    if (row.outcome === "no_event") {
      no_event += 1;
      continue;
    }
    if (row.outcome !== "ok") {
      invalid += 1;
      continue;
    }
    if (row.value === null || row.value === undefined) {
      missing += 1;
      continue;
    }
    if (typeof row.value !== "number" || Number.isNaN(row.value)) {
      throw new TypeError("collectOutcomes row.value must be a number or null");
    }
    if (!Number.isFinite(row.value)) {
      missing += 1;
      continue;
    }
    values.push(row.value);
  }
  return { values, no_event, invalid, missing };
}

/**
 * Adapt baseline runner rows ({ id, case, outcome, metrics }) into { outcome, value } rows for collectOutcomes.
 * extractValue(metrics, row) is evaluated only when row.outcome === "ok" and row.metrics != null.
 */
export function baselineOutcomeRows(baselineRows, extractValue) {
  if (!Array.isArray(baselineRows)) throw new TypeError("baselineOutcomeRows needs an array of baseline rows");
  if (typeof extractValue !== "function") throw new TypeError("baselineOutcomeRows needs an extractValue(metrics, row) function");
  return baselineRows.map((row) => {
    if (row === null || typeof row !== "object") throw new TypeError("baselineOutcomeRows row must be an object");
    if (row.outcome !== "ok" || row.metrics === null || row.metrics === undefined) {
      return { outcome: row.outcome, value: null };
    }
    return { outcome: "ok", value: extractValue(row.metrics, row) };
  });
}

/** Convenience adapter + collector from baseline runner rows ({ id, case, outcome, metrics }). */
export function collectBaselineOutcomes(baselineRows, extractValue) {
  return collectOutcomes(baselineOutcomeRows(baselineRows, extractValue));
}
