// G12 F0 Task 13: the VF1-VF10 field-validation metrics for freeway templates (spec §8.3).
// Pure functions on plain series. Nothing here reads data, runs a simulation or fits a number: every threshold is a fixed constant from
// the spec. Until a G12-D15 holdout registration exists, every result is an in-sample diagnostic (spec §8.1, §8.3 statistics).
//
// Every metric returns { value, threshold, status, evidence_class, ...detail }. status is "pass", "fail", "incomplete", "not_judged" or
// "report_only" (VF1, VF2, VF7: limit retired).
// A missing or zero denominator, a missing side or an undefined spread is "not_judged", never a pass. F0-T13f: a metric is "pass" only
// when every part of its §8.3 criterion was judged; if the judged parts hold but one part could not be (VF5 without sub-segments, VF6
// without SUMO's value, VF10 with only some of VF1-VF5 and VF8), the status is "incomplete" and `missing` names the parts.
// Labels: [選擇] marks a choice that neither the spec nor the brief fixes; [cited ...] marks a rule taken from a named source. The second argument of every metric is
// `{ holdout_registration }` (see evidenceClass); VF4 also reads `{ data_source, role_confirmations }`, VF6 `{ sumo_value }`.
import { ksDistance } from "./freeway-equivalence-stats.mjs";

// Spec §8.3. Fixed before fitting: no step may change one of these from a comparison or a data output.
//   VF1 / VF7: WAPE <= 15% (project threshold, docs/engine-field-validation-results.md:1145).
//   VF2: flow-weighted speed MAE <= 5 km/h (same source).
//   VF3: hourly GEH < 5 for more than 85% of station-hours (FHWA 2004, via the spec).
//   VF5: activation and dissipation each within 10 minutes (中巨觀 V7, a proposal).
//   VF6: total variation <= 0.10 absolute ([選擇], no literature basis); the relative part (<= SUMO's equal-budget best) is separate.
//   VF9: any collision, teleport or vanished vehicle fails.
// VF4, VF8 and VF10 have no fixed number here: VF4 uses the FHWA criteria below, VF8 and VF10 compare with SUMO.
const deepFreeze = (value) => {
  for (const inner of Object.values(value)) if (inner && typeof inner === "object") deepFreeze(inner);
  return Object.freeze(value);
};
export const THRESHOLDS = deepFreeze({ VF1: 0.15, VF2: 5, VF3: { geh: 5, share: 0.85 }, VF5_minutes: 10, VF6_abs: 0.10, VF7: 0.15, VF9: 0 });

// Other fixed constants from the spec and FHWA-HOP-18-036 ch. 5 (R17): the criterion I and II band widths, the share inside each band,
// the N_T below which criterion I allows one point outside, the congestion speed (R16, docs/freeway-vd-study.md), the VF8 cell width.
const FHWA = Object.freeze({ I_sigmas: 1.96, I_share: 0.95, I_small_n: 20, II_sigmas: 1, II_share: 2 / 3, IV_fraction: 1 / 3 });
const LOW_SPEED_KPH = 40; // docs/freeway-vd-study.md:25 (below 40 km/h for at least two valid minutes), R16
const MIN_RUN_MINUTES = 2;
const VF8_BIN_M = 50; // spec §8.3: a position histogram in 50 m cells (Task 10 Q4 uses raw positions; [選擇] to follow the spec here)
// [選擇] A numeric guard, not a model value: float noise in "<=" tests on sums that are exact in decimal (0.1 + 0.2 style) must not flip a
// verdict. Same kind of guard as FLOAT_GUARD in freeway-equivalence-stats.mjs:472; far below any threshold's resolution.
const EPSILON = 1e-12; // [選擇] float guard, see above

const fail = (message) => { throw new Error(message); };
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const atMost = (x, limit) => x <= limit + EPSILON;
// VF1, VF2 and VF7 (flow 15 %, speed 5 km/h) give no verdict since 2026-12-22 (docs/evaluation-policy.md): the error is reported,
// with whether it exceeds the old limit. "report_only" is not a pass.
const retired = (value, limit) => ({ status: "report_only", exceeds_retired_limit: !atMost(value, limit) });
const atLeast = (x, limit) => x >= limit - EPSILON;
const isPlain = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/**
 * The evidence class of every result. A non-null registration needs the controller (F0 never produces one). Final-review m-2: no
 * registered, hashed holdout pool exists yet (G12-D15 (a)), so even a controller-confirmed registration throws until one does.
 */
export function evidenceClass({ holdout_registration } = {}) {
  if (holdout_registration === null || holdout_registration === undefined) return "in_sample_diagnostic";
  if (!(isPlain(holdout_registration) && typeof holdout_registration.id === "string" && holdout_registration.id !== "" && controllerConfirmed(holdout_registration))) {
    fail("a holdout registration needs { id, confirmed_by: \"controller\" }: controller confirms role");
  }
  fail("no holdout registration mechanism exists yet (G12-D15 (a)): out_of_sample cannot be issued in F0");
}

const controllerConfirmed = (confirmation) => confirmation?.confirmed_by === "controller";
const finish = (result, options) => ({ ...result, evidence_class: evidenceClass(options ?? {}) });
const notJudged = (threshold, detail = {}) => ({ value: null, threshold, status: "not_judged", ...detail });

// Parallel series with null for a missing value: the pair is dropped and counted. Anything else must be a finite number.
function pairUp(name, ...series) {
  const length = series[0].length;
  if (!series.every((s) => Array.isArray(s) && s.length === length)) fail(`${name}: series must be arrays of one length`);
  const kept = [];
  let skipped = 0;
  for (let i = 0; i < length; i += 1) {
    const row = series.map((s) => s[i]);
    if (row.some((x) => x === null || x === undefined)) { skipped += 1; continue; }
    if (!row.every(finite)) fail(`${name}: every value must be a finite number (index ${i})`);
    kept.push(row);
  }
  return { rows: kept, skipped };
}

function wape(name, simulated, observed) {
  const { rows, skipped } = pairUp(name, simulated, observed);
  const denominator = sum(rows.map(([, o]) => o));
  const simulatedTotal = sum(rows.map(([s]) => s)); // over the kept pairs only: an unpaired simulated value is not evidence of anything
  if (rows.length === 0 || !(denominator > 0)) return { value: null, n_pairs: rows.length, n_skipped: skipped, simulated_total: simulatedTotal };
  return { value: sum(rows.map(([s, o]) => Math.abs(s - o))) / denominator, n_pairs: rows.length, n_skipped: skipped, simulated_total: simulatedTotal };
}

/** VF1: WAPE of the 5-minute station flows, sum |sim - obs| / sum obs, <= 15%. */
export function vf1Flow({ simulated, observed }, options) {
  const { value, n_pairs, n_skipped } = wape("vf1Flow", simulated, observed);
  const threshold = THRESHOLDS.VF1;
  if (value === null) return finish(notJudged(threshold, { n_pairs, n_skipped }), options);
  return finish({ value, threshold, ...retired(value, threshold), n_pairs, n_skipped }, options);
}

/** VF2: flow-weighted MAE of the station speed, sum f |v_sim - v_obs| / sum f with f the observed flow, <= 5 km/h. */
export function vf2Speed({ observed_flow, observed_speed, simulated_speed }, options) {
  const { rows, skipped } = pairUp("vf2Speed", observed_flow, observed_speed, simulated_speed);
  const weight = sum(rows.map(([f]) => f));
  const threshold = THRESHOLDS.VF2;
  if (rows.some(([f]) => f < 0)) fail("vf2Speed: flows must not be negative");
  if (rows.length === 0 || !(weight > 0)) return finish(notJudged(threshold, { n_pairs: rows.length, n_skipped: skipped }), options);
  const value = sum(rows.map(([f, o, s]) => f * Math.abs(s - o))) / weight;
  return finish({ value, threshold, ...retired(value, threshold), n_pairs: rows.length, n_skipped: skipped }, options);
}

/** GEH = sqrt((E - V)^2 / ((E + V) / 2)) for hourly volumes E and V; 0 when both are 0. */
export function geh(e, v) {
  if (!(finite(e) && finite(v) && e >= 0 && v >= 0)) fail("geh: volumes must be finite and not negative");
  return e + v === 0 ? 0 : Math.sqrt(((e - v) ** 2) / ((e + v) / 2));
}

/**
 * VF3: the share of station-hours with GEH < 5, which must be > 85% (both strict). The volumes are hourly (spec §8.3 "小時化"): the
 * caller sums twelve consecutive 5-minute counts (or scales a shorter window) before the call; this function does not aggregate.
 */
export function vf3Geh({ simulated, observed }, options) {
  const { rows, skipped } = pairUp("vf3Geh", simulated, observed);
  const threshold = THRESHOLDS.VF3.share;
  if (rows.length === 0) return finish(notJudged(threshold, { geh: [], n_skipped: skipped }), options);
  const values = rows.map(([e, v]) => geh(e, v));
  const value = values.filter((g) => g < THRESHOLDS.VF3.geh).length / values.length;
  return finish({ value, threshold, status: value > threshold ? "pass" : "fail", geh: values, n_skipped: skipped }, options);
}

function checkDays(days, simulated) {
  if (!isPlain(days) || Object.keys(days).length === 0) fail("travel-time days must be an object with at least one day");
  const ids = Object.keys(days);
  const length = days[ids[0]]?.length;
  for (const id of ids) {
    const series = days[id];
    if (!Array.isArray(series) || series.length === 0 || series.length !== length) fail(`day "${id}": every day needs a series of the same length (${length})`);
    if (!series.every((x) => finite(x) && x >= 0)) fail(`day "${id}": every travel time must be a finite number, not negative`);
  }
  if (simulated !== undefined) {
    if (!Array.isArray(simulated) || simulated.length !== length) fail(`simulated series must have the days' length (${length})`);
    if (!simulated.every(finite)) fail("simulated series: every travel time must be a finite number");
  }
  return { ids, length };
}

/**
 * The representative day by FHWA Eqs. 5-7: average each interval across the cluster's days, take each day's absolute deviation from
 * that average as a percentage of it, and pick the day with the smallest total. Ties go to the first day in key order [選擇]; a mean of 0 at an interval contributes 0 [選擇].
 */
export function representativeDay(days) {
  const { ids, length } = checkDays(days);
  const mean = Array.from({ length }, (_, t) => sum(ids.map((id) => days[id][t])) / ids.length);
  const totals = ids.map((id) => sum(mean.map((m, t) => (m === 0 ? 0 : (Math.abs(days[id][t] - m) / m) * 100))));
  return ids[totals.indexOf(Math.min(...totals))];
}

const status3 = (statuses) => (statuses.includes("fail") ? "fail" : statuses.includes("not_judged") ? "not_judged" : "pass");

/**
 * VF4: travel time against FHWA-HOP-18-036 ch. 5 criteria I-IV (R17). `days` maps a day id to a series of per-interval travel times;
 * `representative_day` names one of them or is chosen by Eqs. 5-7. `value` is the mean absolute error to the representative day (the
 * left side of criterion III) [選擇], `threshold` is { bdae, systematic }. The overall status is a fail if any criterion fails, else
 * not_judged if any is, else a pass [選擇]. Critical intervals of criterion II come from the representative day's profile [cited FHWA
 * ch. 5: "the observed data profile for the representative day ... more than one time interval earlier or later"]; ties go to the
 * earliest interval [選擇]. One day (N_cluster < 2) leaves every criterion not_judged: Eq. 12
 * divides by N_cluster - 1, and the sample standard deviation of criteria I and II is undefined. Real multi-day input
 * (`data_source: "field"`) needs a role confirmation `{ confirmed_by: "controller" }` for every day: controller confirms role.
 */
export function vf4TravelTime({ days, representative_day, simulated }, options = {}) {
  const dataSource = options.data_source ?? "synthetic";
  if (dataSource !== "synthetic" && dataSource !== "field") fail(`vf4TravelTime: data_source must be "synthetic" or "field", got "${dataSource}"`);
  if (!Array.isArray(simulated)) fail("vf4TravelTime: simulated must be an array of per-interval travel times");
  const { ids, length } = checkDays(days, simulated);
  if (dataSource === "field") {
    for (const id of ids) {
      if (!controllerConfirmed(options.role_confirmations?.[id])) fail(`vf4TravelTime: field input needs a role confirmation for day "${id}": controller confirms role`);
    }
  }
  const rId = representative_day ?? representativeDay(days);
  if (!ids.includes(rId)) fail(`vf4TravelTime: representative_day "${rId}" is not one of the days`);
  const r = days[rId];
  const others = ids.filter((id) => id !== rId);
  const nCluster = ids.length;
  const undecided = { status: "not_judged", value: null };
  if (nCluster < 2) {
    return finish({ value: null, threshold: { bdae: null, systematic: null }, status: "not_judged", representative_day: rId, n_days: nCluster, sigma: null,
      criteria: { I: { ...undecided }, II: { ...undecided, critical_intervals: null }, III: { ...undecided }, IV: { ...undecided } } }, options);
  }
  // sigma(t): the sample standard deviation across all the cluster's days in interval t [推導, the chapter names neither days nor estimator].
  const sigma = Array.from({ length }, (_, t) => {
    const values = ids.map((id) => days[id][t]);
    const m = sum(values) / values.length;
    return Math.sqrt(sum(values.map((x) => (x - m) ** 2)) / (values.length - 1));
  });
  const deviation = simulated.map((s, t) => s - r[t]);
  // Criterion I: at least 95% of the simulated points within r +- 1.96 sigma; one point may fall outside when N_T < 20.
  const insideI = deviation.filter((d, t) => atMost(Math.abs(d), FHWA.I_sigmas * sigma[t])).length;
  const passI = length < FHWA.I_small_n ? length - insideI <= 1 : atLeast(insideI / length, FHWA.I_share);
  // Criterion II: at least two thirds within +- sigma, and both critical intervals within it. The critical intervals are the
  // highest-travel-time interval of the representative day and the highest one more than one interval away from it [cited FHWA ch. 5].
  const insideSigma = (t) => atMost(Math.abs(deviation[t]), FHWA.II_sigmas * sigma[t]);
  const firstMax = (candidates) => candidates.reduce((best, t) => (best === null || r[t] > r[best] ? t : best), null);
  const t1 = firstMax([...r.keys()]);
  const t2 = firstMax([...r.keys()].filter((t) => Math.abs(t - t1) > 1));
  const critical = t2 === null ? [t1] : [t1, t2];
  const insideII = deviation.filter((_, t) => insideSigma(t)).length;
  const passII = atLeast(insideII / length, FHWA.II_share) && critical.every(insideSigma);
  // Criteria III and IV (Eqs. 12-14): the BDAE threshold is the mean, over the other days, of their mean absolute difference from r.
  const bdae = sum(others.map((id) => sum(r.map((x, t) => Math.abs(x - days[id][t]))) / length)) / (nCluster - 1);
  const mae = sum(deviation.map(Math.abs)) / length;
  const meanError = sum(r.map((x, t) => x - simulated[t])) / length; // c_r - c~, the systematic error of Eq. 14
  const systematic = bdae * FHWA.IV_fraction;
  const criteria = {
    I: { status: passI ? "pass" : "fail", value: insideI / length, n_inside: insideI },
    II: { status: passII ? "pass" : "fail", value: insideII / length, n_inside: insideII, critical_intervals: critical },
    III: { status: atMost(mae, bdae) ? "pass" : "fail", value: mae },
    IV: { status: atMost(Math.abs(meanError), systematic) ? "pass" : "fail", value: meanError },
  };
  return finish({ value: mae, threshold: { bdae, systematic }, status: status3(Object.values(criteria).map((c) => c.status)),
    representative_day: rId, n_days: nCluster, sigma, criteria }, options);
}

// Runs of at least two consecutive minutes strictly below 40 km/h; a missing (null) minute cuts a run (the F-08 VD diagnostic, docs/freeway-vd-study.md).
function lowSpeedRuns(series, name) {
  const speed = (m) => series[m];
  series.forEach((x, m) => { if (x !== null && x !== undefined && !finite(x)) fail(`${name}: minute ${m} is not a finite speed`); });
  const isLow = (m) => finite(speed(m)) && speed(m) < LOW_SPEED_KPH;
  const isHigh = (m) => finite(speed(m)) && speed(m) >= LOW_SPEED_KPH;
  const runs = [];
  let start = null;
  for (let m = 0; m <= series.length; m += 1) {
    if (m < series.length && isLow(m)) {
      if (start === null) start = m;
    } else if (start !== null) {
      if (m - start >= MIN_RUN_MINUTES) runs.push({ start, end: m - 1, onset_observed: isHigh(start - 1), recovery_observed: isHigh(m) });
      start = null;
    }
  }
  if (runs.length === 0) return { runs, activation_min: null, dissipation_min: null, onset_observed: null, recovery_observed: null };
  const first = runs[0];
  const last = runs[runs.length - 1];
  return { runs, activation_min: first.start, dissipation_min: last.end, onset_observed: first.onset_observed, recovery_observed: last.recovery_observed };
}

/**
 * VF5: bottleneck activation and dissipation. Each side's per-minute station speeds (km/h, null for missing, minute 0 the same
 * instant on both sides) give the activation (the first minute of the first run of >= 2 minutes below 40 km/h) and the dissipation
 * (the last minute of the last run). `value` is the larger time difference, <= 10 minutes. A difference is not judged when either
 * side's onset (or recovery) lies outside the window. A bottleneck on one side only fails; on neither side it is not_judged [選擇].
 * When both sub-segments are named and differ, the result fails ("the location is in the same sub-segment", spec §8.3); without both
 * names that part is not judged and a result whose times pass is "incomplete" (F0-T13f).
 */
export function vf5Bottleneck({ observed_speed_kph, simulated_speed_kph, observed_subsegment, simulated_subsegment }, options) {
  if (!Array.isArray(observed_speed_kph) || !Array.isArray(simulated_speed_kph)) fail("vf5Bottleneck: both speed series must be arrays");
  const observed = lowSpeedRuns(observed_speed_kph, "observed_speed_kph");
  const simulated = lowSpeedRuns(simulated_speed_kph, "simulated_speed_kph");
  const threshold = THRESHOLDS.VF5_minutes;
  const named = observed_subsegment !== undefined && simulated_subsegment !== undefined;
  const sameSubsegment = named ? observed_subsegment === simulated_subsegment : null;
  const base = { observed, simulated, same_subsegment: sameSubsegment, activation_diff_min: null, dissipation_diff_min: null, missing: [] };
  const hasO = observed.runs.length > 0;
  const hasS = simulated.runs.length > 0;
  if (!hasO && !hasS) return finish({ ...base, value: null, threshold, status: sameSubsegment === false ? "fail" : "not_judged" }, options);
  if (hasO !== hasS || sameSubsegment === false) return finish({ ...base, value: null, threshold, status: "fail" }, options);
  const activation = observed.onset_observed && simulated.onset_observed ? Math.abs(observed.activation_min - simulated.activation_min) : null;
  const dissipation = observed.recovery_observed && simulated.recovery_observed ? Math.abs(observed.dissipation_min - simulated.dissipation_min) : null;
  const judged = [activation, dissipation].filter((x) => x !== null);
  const value = judged.length === 0 ? null : Math.max(...judged);
  let status = judged.some((x) => x > threshold) ? "fail" : judged.length < 2 ? "not_judged" : "pass";
  const missing = [];
  if (sameSubsegment === null) missing.push("subsegment"); // F0-T13f: the spec's "same sub-segment" part is not judged without both names
  if (status === "pass" && missing.length > 0) status = "incomplete";
  return finish({ ...base, activation_diff_min: activation, dissipation_diff_min: dissipation, value, threshold, status, missing }, options);
}

const hasLaneRules = (rules) => (Array.isArray(rules) ? rules.length > 0 : isPlain(rules) && Object.keys(rules).length > 0);

/**
 * VF6: the total variation 0.5 * sum_lane |p_sim - p_obs| of the lane-flow shares of each minute, weighted by the observed minute
 * total (docs/ankeng-lane-distribution-design.md:56, which spec §8.3 adopts), over the stations that have recorded
 * `station_lane_rules` (a station without them is skipped and listed). A minute counts when its observed total is positive and every
 * lane value is available; a minute with no simulated vehicles then scores the maximum error 1 (`sim_zero_minutes`, F0-T13e, per line
 * 56). Other minutes are excluded and counted (`skipped_minutes`). The spec's criterion has two parts: the absolute threshold (<= 0.10)
 * and Junction <= SUMO's equal-budget best group, given as `options.sumo_value`. Without it a result under 0.10 is "incomplete"
 * (F0-T13f). Lane i of `observed` and of `simulated` are the same lane (see bindStations lane_ids).
 */
export function vf6LaneShare({ stations }, options = {}) {
  if (!Array.isArray(stations)) fail("vf6LaneShare: stations must be an array");
  const skippedStations = [];
  let weighted = 0;
  let weight = 0;
  let skippedMinutes = 0;
  let simZeroMinutes = 0;
  let counted = 0;
  for (const station of stations) {
    if (!hasLaneRules(station.station_lane_rules)) { skippedStations.push(station.station_id); continue; }
    station.minutes.forEach(({ observed, simulated }, k) => {
      if (!Array.isArray(observed) || !Array.isArray(simulated) || observed.length !== simulated.length || observed.length === 0) {
        fail(`vf6LaneShare: station ${station.station_id} minute ${k}: observed and simulated need the same lane count`);
      }
      if ([...observed, ...simulated].some((x) => x === null || x === undefined)) { skippedMinutes += 1; return; }
      if (![...observed, ...simulated].every((x) => finite(x) && x >= 0)) fail(`vf6LaneShare: station ${station.station_id} minute ${k}: lane flows must be finite and not negative`);
      const total = sum(observed);
      const simTotal = sum(simulated);
      if (!(total > 0)) { skippedMinutes += 1; return; }
      let variation = 1;
      if (simTotal > 0) variation = 0.5 * sum(observed.map((o, i) => Math.abs(simulated[i] / simTotal - o / total)));
      else simZeroMinutes += 1;
      weighted += total * variation;
      weight += total;
      counted += 1;
    });
  }
  const threshold = THRESHOLDS.VF6_abs;
  const detail = { skipped_stations: skippedStations, skipped_minutes: skippedMinutes, sim_zero_minutes: simZeroMinutes, n_minutes: counted, missing: [] };
  if (counted === 0) return finish(notJudged(threshold, detail), options);
  const value = weighted / weight;
  const result = { value, threshold, status: atMost(value, threshold) ? "pass" : "fail", ...detail };
  if (options.sumo_value !== undefined) {
    if (!(finite(options.sumo_value) && options.sumo_value >= 0)) fail("vf6LaneShare: sumo_value must be a finite, non-negative number");
    result.relative_to_sumo = { sumo_value: options.sumo_value, pass: atMost(value, options.sumo_value) };
    if (!result.relative_to_sumo.pass) result.status = "fail";
  } else {
    result.missing.push("sumo_value");
    if (result.status === "pass") result.status = "incomplete";
  }
  return finish(result, options);
}

/**
 * VF7: the WAPE of the 5-minute flow of each vehicle class; every judged class must be <= 15%, `value` is the worst class [選擇]. A
 * class with simulated vehicles over pairs whose observed flow is 0 has an undefined WAPE: it is listed in `sim_only_classes` and the result fails [選擇].
 */
export function vf7Composition({ classes }, options) {
  if (!isPlain(classes)) fail("vf7Composition: classes must be an object");
  const threshold = THRESHOLDS.VF7;
  const perClass = {};
  const notJudgedClasses = [];
  const simOnlyClasses = [];
  for (const [name, { simulated, observed }] of Object.entries(classes)) {
    const { value, n_pairs, n_skipped, simulated_total } = wape(`vf7Composition ${name}`, simulated, observed);
    if (value === null) {
      // sim-only: at least one kept pair, observed 0 over all of them, simulated > 0 over them. No pair at all is not_judged.
      (n_pairs > 0 && simulated_total > 0 ? simOnlyClasses : notJudgedClasses).push(name);
      continue;
    }
    perClass[name] = { value, ...retired(value, threshold), n_pairs, n_skipped };
  }
  const judged = Object.values(perClass);
  const detail = { per_class: perClass, not_judged_classes: notJudgedClasses, sim_only_classes: simOnlyClasses };
  if (judged.length === 0 && simOnlyClasses.length === 0) return finish(notJudged(threshold, detail), options);
  const value = judged.length === 0 ? null : Math.max(...judged.map((c) => c.value));
  // A simulated class that was never observed has no WAPE at all; that stays a failure.
  const status = simOnlyClasses.length > 0 ? "fail" : "report_only";
  return finish({ value, threshold, status, exceeds_retired_limit: judged.some((c) => c.exceeds_retired_limit), ...detail }, options);
}

/**
 * VF8: the KS distance between the field's and Junction's lane-change and merge positions, binned to 50 m cells (spec §8.3), which
 * must be no larger than SUMO's KS distance to the field. `value` is Junction's, `threshold` SUMO's. Task 10's Q4 uses the raw
 * positions; this follows the spec's cells.
 */
export function vf8Positions({ field, junction, sumo }, options) {
  for (const [name, series] of [["field", field], ["junction", junction], ["sumo", sumo]]) {
    if (!Array.isArray(series) || !series.every(finite)) fail(`vf8Positions: ${name} must be an array of finite positions`);
  }
  if (field.length === 0 || junction.length === 0 || sumo.length === 0) return finish(notJudged(null, { bin_m: VF8_BIN_M }), options);
  const cells = (positions) => positions.map((x) => Math.floor(x / VF8_BIN_M));
  const f = cells(field);
  const value = ksDistance(f, cells(junction));
  const threshold = ksDistance(f, cells(sumo));
  return finish({ value, threshold, status: atMost(value, threshold) ? "pass" : "fail", bin_m: VF8_BIN_M }, options);
}

const count = (name, x) => { if (!(Number.isInteger(x) && x >= 0)) fail(`vf9SafetyConservation: ${name} must be a non-negative integer, got ${x}`); return x; };

/**
 * VF9: any collision, teleport or vanished vehicle fails. `vanished` is given, or comes from the two ledgers as
 * inserted - exited - in_network (a nonzero difference either way breaks conservation). Spec §8.3 says "兩本帳" (an integer trip ledger
 * and a real-valued vehicle-quantity ledger, meso-macro §6.4); F0 has no macro region, so only the integer end-of-run ledger exists here
 * and the second ledger is vacuous until F4.
 */
export function vf9SafetyConservation({ collisions, teleports, vanished, ledger }, options) {
  count("collisions", collisions);
  count("teleports", teleports);
  let lost;
  if (vanished !== undefined) lost = count("vanished", vanished);
  else if (ledger !== undefined) lost = count("ledger.inserted", ledger.inserted) - count("ledger.exited", ledger.exited) - count("ledger.in_network", ledger.in_network);
  else fail("vf9SafetyConservation: give vanished or the ledger { inserted, exited, in_network }");
  const value = collisions + teleports + Math.abs(lost);
  return finish({ value, threshold: THRESHOLDS.VF9, status: value === THRESHOLDS.VF9 ? "pass" : "fail", collisions, teleports, vanished: lost }, options);
}

// VF10 compares VF1-VF5 and VF8. The compared quantity of each is its `value`: lower is better, except VF3 (a share, higher is better).
// VF5's value is the larger of the two time differences. VF4 needs whole vf4TravelTime results (F0-T13c): Junction must pass every
// criterion I-IV that SUMO passes, and its MAE (the value) must be <= SUMO's.
const VF10_METRICS = ["VF1", "VF2", "VF3", "VF4", "VF5", "VF8"];
const HIGHER_IS_BETTER = new Set(["VF3"]);
const CRITERIA = ["I", "II", "III", "IV"];

/**
 * VF10: Junction must be no worse than SUMO on each of VF1-VF5 and VF8 (same data, budget and measurement). Values or whole metric
 * results. Precedence: any fail is a fail, else a metric given on one side only or not judged is not_judged, else a metric given on
 * neither side leaves the result "incomplete" with `missing` listing it (F0-T13f), else a pass. A result that itself failed without a
 * value (VF5: a bottleneck on one side only) is worse than any number [選擇], on either side symmetrically.
 */
export function vf10AgainstSumo({ junction, sumo }, options) {
  for (const [side, values] of [["junction", junction], ["sumo", sumo]]) {
    if (!isPlain(values)) fail(`vf10AgainstSumo: ${side} must be an object keyed by metric`);
    for (const key of Object.keys(values)) if (!VF10_METRICS.includes(key)) fail(`vf10AgainstSumo: ${key} is not compared (only ${VF10_METRICS.join(", ")})`);
  }
  const numberOf = (entry) => {
    const value = isPlain(entry) ? (entry.status === "not_judged" ? null : entry.value) : entry;
    return finite(value) ? value : null;
  };
  const failedWithoutValue = (entry) => isPlain(entry) && entry.status === "fail" && !finite(entry.value);
  const perMetric = {};
  const failing = [];
  const undecided = [];
  const missing = [];
  const carried = [];
  for (const key of VF10_METRICS) {
    const jRaw = junction[key];
    const sRaw = sumo[key];
    if (jRaw === undefined && sRaw === undefined) { missing.push(key); continue; }
    if (jRaw === undefined || sRaw === undefined) { perMetric[key] = { junction: numberOf(jRaw), sumo: numberOf(sRaw), status: "not_judged" }; undecided.push(key); continue; }
    // RI1: an input result that is itself incomplete leaves VF10 incomplete (its parts are listed as "VF5:subsegment"), unless something fails.
    for (const entry of [jRaw, sRaw]) {
      if (isPlain(entry) && entry.status === "incomplete") for (const part of entry.missing ?? ["unspecified"]) if (!carried.includes(`${key}:${part}`)) carried.push(`${key}:${part}`);
    }
    if (key === "VF4") {
      for (const [side, entry] of [["junction", jRaw], ["sumo", sRaw]]) {
        if (!(isPlain(entry) && isPlain(entry.criteria))) fail(`vf10AgainstSumo: VF4 on the ${side} side needs a whole vf4TravelTime result, not ${typeof entry}: the criteria I-IV are compared`);
      }
      if (jRaw.status === "not_judged" || sRaw.status === "not_judged") { perMetric.VF4 = { junction: numberOf(jRaw), sumo: numberOf(sRaw), status: "not_judged" }; undecided.push(key); continue; }
      const criteria = Object.fromEntries(CRITERIA.map((c) => {
        const sPass = sRaw.criteria[c].status === "pass";
        const jPass = jRaw.criteria[c].status === "pass";
        return [c, { junction: jRaw.criteria[c].status, sumo: sRaw.criteria[c].status, status: sPass && !jPass ? "fail" : "pass" }];
      }));
      const maeOk = atMost(jRaw.value, sRaw.value);
      const ok = maeOk && CRITERIA.every((c) => criteria[c].status === "pass");
      perMetric.VF4 = { junction: jRaw.value, sumo: sRaw.value, mae_ok: maeOk, criteria, status: ok ? "pass" : "fail" };
      if (!ok) failing.push(key);
      continue;
    }
    const j = numberOf(jRaw);
    const s = numberOf(sRaw);
    let ok;
    if (failedWithoutValue(jRaw) && s !== null) ok = false;
    else if (failedWithoutValue(sRaw) && j !== null) ok = true;
    else if (j === null || s === null) { perMetric[key] = { junction: j, sumo: s, status: "not_judged" }; undecided.push(key); continue; }
    else ok = HIGHER_IS_BETTER.has(key) ? atLeast(j, s) : atMost(j, s);
    perMetric[key] = { junction: j, sumo: s, status: ok ? "pass" : "fail" };
    if (!ok) failing.push(key);
  }
  const judgedAny = Object.keys(perMetric).length > 0;
  missing.push(...carried);
  const status = failing.length > 0 ? "fail" : undecided.length > 0 || !judgedAny ? "not_judged" : missing.length > 0 ? "incomplete" : "pass";
  return finish({ value: failing.length, threshold: 0, status, failing, not_judged: undecided, missing, per_metric: perMetric }, options);
}

const idSet = (name, list) => {
  if (!Array.isArray(list)) fail(`bindStations: ${name} must be an array of ids`);
  return new Set(list.map((entry) => (isPlain(entry) ? entry.id : entry)));
};
const BINDING_KEYS = new Set(["vd_id", "gantry_id", "sim_detector_id", "lane_ids"]);

/**
 * R19: the VD / gantry / simulated-detector pairing is an explicit table supplied with the run; there is no distance heuristic. Each
 * entry is { vd_id, gantry_id?, sim_detector_id, lane_ids? }, where lane_ids are map lanes in the order of the field's lanes. An unknown
 * id, a duplicate or an unexpected key (for example a distance) throws.
 */
export function bindStations(bindingTable, { vd, gantries, map }) {
  if (!Array.isArray(bindingTable)) fail("bindStations: the binding table must be an array");
  if (bindingTable.length === 0) fail("bindStations: the binding table needs at least one entry");
  const vdIds = idSet("vd", vd);
  const gantryIds = idSet("gantries", gantries);
  const laneIds = new Set((map?.lanes ?? []).map((lane) => lane.id));
  const seen = { vd_id: new Set(), gantry_id: new Set(), sim_detector_id: new Set() };
  const stations = bindingTable.map((entry, index) => {
    if (!isPlain(entry)) fail(`bindStations: entry ${index} must be an object`);
    for (const key of Object.keys(entry)) if (!BINDING_KEYS.has(key)) fail(`bindStations: entry ${index} has an unexpected key "${key}" (the table is explicit; no ${key} heuristic)`);
    if (typeof entry.vd_id !== "string" || entry.vd_id === "") fail(`bindStations: entry ${index} needs vd_id`);
    if (typeof entry.sim_detector_id !== "string" || entry.sim_detector_id === "") fail(`bindStations: entry ${index} needs sim_detector_id`);
    if (!vdIds.has(entry.vd_id)) fail(`bindStations: unknown VD id ${entry.vd_id}`);
    if (entry.gantry_id !== undefined && !gantryIds.has(entry.gantry_id)) fail(`bindStations: unknown gantry id ${entry.gantry_id}`);
    if (entry.lane_ids !== undefined && (!Array.isArray(entry.lane_ids) || entry.lane_ids.length === 0)) fail(`bindStations: entry ${index} lane_ids must be a non-empty array`);
    for (const lane of entry.lane_ids ?? []) if (!laneIds.has(lane)) fail(`bindStations: unknown map lane ${lane}`);
    for (const key of Object.keys(seen)) {
      if (entry[key] === undefined) continue;
      if (seen[key].has(entry[key])) fail(`bindStations: duplicate ${key} ${entry[key]}`);
      seen[key].add(entry[key]);
    }
    return Object.freeze({ vd_id: entry.vd_id, gantry_id: entry.gantry_id ?? null, sim_detector_id: entry.sim_detector_id, lane_ids: entry.lane_ids ? Object.freeze([...entry.lane_ids]) : null });
  });
  const index = (key) => Object.freeze(Object.assign(Object.create(null), Object.fromEntries(stations.filter((s) => s[key] !== null).map((s) => [s[key], s]))));
  return Object.freeze({ stations: Object.freeze(stations), by_vd: index("vd_id"), by_gantry: index("gantry_id") });
}

/**
 * The simulated VD side: per-minute station series from `createSimVdObserver(...).result()` (sim-vd.mjs, read-only), for each station of
 * a binding. `flow` is the station total and `speed_kph` the flow-weighted mean speed; both are null when a lane's minute is incomplete
 * (missing, not zero) or, for the speed, when nothing passed. `lane_flows` follow the binding's lane_ids (else the observer's lane order).
 */
export function simStationSeries(simResult, binding) {
  const series = new Map();
  for (const station of binding.stations) {
    series.set(station.vd_id, simResult.map((row) => {
      const detector = row.detectors.find((d) => d.id === station.sim_detector_id);
      if (!detector) fail(`simStationSeries: the observer has no detector ${station.sim_detector_id} (minute ${row.minute_index})`);
      const lanes = station.lane_ids
        ? station.lane_ids.map((laneId) => detector.lanes.find((l) => l.lane_id === laneId) ?? fail(`simStationSeries: detector ${station.sim_detector_id} has no lane ${laneId}`))
        : detector.lanes;
      const laneFlows = lanes.map((l) => l.volume);
      const flow = laneFlows.some((v) => v === null) ? null : sum(laneFlows);
      const speedKnown = flow !== null && flow > 0 && lanes.every((l) => l.volume === 0 || l.speed_kph !== null);
      return {
        minute_index: row.minute_index,
        flow,
        speed_kph: speedKnown ? sum(lanes.map((l) => (l.volume === 0 ? 0 : l.speed_kph * l.volume))) / flow : null,
        lane_flows: laneFlows,
        complete: lanes.every((l) => l.complete === true),
      };
    }));
  }
  return series;
}
