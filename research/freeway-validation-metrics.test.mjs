// G12 F0 Task 13: VF1-VF10 validation metrics (spec §8.3). Every series here is synthetic and written for its hand computation.
// No field data is read. Every number marked "test fixture" is a fixture, not a model value.
import assert from "node:assert/strict";
import test from "node:test";

import { createSimVdObserver } from "./sim-vd.mjs";
import {
  THRESHOLDS, bindStations, evidenceClass, geh, representativeDay, simStationSeries,
  vf1Flow, vf2Speed, vf3Geh, vf4TravelTime, vf5Bottleneck, vf6LaneShare, vf7Composition, vf8Positions,
  vf9SafetyConservation, vf10AgainstSumo,
} from "./freeway-validation-metrics.mjs";

const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? ""} ${actual} vs ${expected}`);
const DIAGNOSTIC = "in_sample_diagnostic";

test("THRESHOLDS are the spec's fixed constants, deeply frozen, with no extra keys", () => {
  assert.deepEqual(THRESHOLDS, { VF1: 0.15, VF2: 5, VF3: { geh: 5, share: 0.85 }, VF5_minutes: 10, VF6_abs: 0.10, VF7: 0.15, VF9: 0 });
  assert.ok(Object.isFrozen(THRESHOLDS) && Object.isFrozen(THRESHOLDS.VF3));
  assert.throws(() => { "use strict"; THRESHOLDS.VF1 = 1; }, TypeError);
  assert.throws(() => { "use strict"; THRESHOLDS.VF3.geh = 9; }, TypeError);
});

test("VF1 WAPE", () => {
  // test fixture, not a model value: sim [90, 110] against obs [100, 100], (10 + 10) / 200 = 0.10
  const result = vf1Flow({ simulated: [90, 110], observed: [100, 100] });
  near(result.value, 0.10);
  assert.equal(result.threshold, 0.15);
  assert.equal(result.status, "report_only");
  assert.equal(result.exceeds_retired_limit, false);
  assert.equal(result.evidence_class, DIAGNOSTIC);
  // test fixture, not a model value: 0.2 is above 0.15
  const over = vf1Flow({ simulated: [80, 120], observed: [100, 100] });
  assert.deepEqual([over.status, over.exceeds_retired_limit], ["report_only", true]);
  // exactly at the retired limit does not exceed it (<=)
  assert.equal(vf1Flow({ simulated: [85, 115], observed: [100, 100] }).exceeds_retired_limit, false);
  // zero observed total is not_judged, never a pass
  // test fixture, not a model value
  assert.equal(vf1Flow({ simulated: [5, 5], observed: [0, 0] }).status, "not_judged");
  assert.equal(vf1Flow({ simulated: [], observed: [] }).status, "not_judged");
  // a missing (null) observation drops the pair and is counted
  // test fixture, not a model value
  const gap = vf1Flow({ simulated: [90, 110, 7], observed: [100, 100, null] });
  near(gap.value, 0.10);
  assert.equal(gap.n_pairs, 2);
  assert.equal(gap.n_skipped, 1);
  // test fixture, not a model value
  assert.throws(() => vf1Flow({ simulated: [1], observed: [1, 2] }), /length/);
  assert.throws(() => vf1Flow({ simulated: [NaN], observed: [1] }), /finite/);
});

test("VF2 flow-weighted MAE", () => {
  // test fixture, not a model value: flows [100, 300], observed speeds [80, 60], simulated [85, 62] -> (100*5 + 300*2) / 400
  const result = vf2Speed({ observed_flow: [100, 300], observed_speed: [80, 60], simulated_speed: [85, 62] });
  near(result.value, 2.75);
  assert.equal(result.threshold, 5);
  assert.equal(result.status, "report_only");
  assert.equal(result.exceeds_retired_limit, false);
  assert.equal(result.evidence_class, DIAGNOSTIC);
  // exactly 5 km/h does not exceed the retired limit; 5.5 does
  // test fixture, not a model value
  assert.equal(vf2Speed({ observed_flow: [1], observed_speed: [80], simulated_speed: [85] }).exceeds_retired_limit, false);
  assert.equal(vf2Speed({ observed_flow: [1], observed_speed: [80], simulated_speed: [85.5] }).exceeds_retired_limit, true);
  // zero total flow is not_judged
  // test fixture, not a model value
  assert.equal(vf2Speed({ observed_flow: [0], observed_speed: [80], simulated_speed: [85] }).status, "not_judged");
  // a minute with a missing speed on either side leaves out its flow weight
  const gap = vf2Speed({ observed_flow: [100, 300, 50], observed_speed: [80, 60, null], simulated_speed: [85, 62, 30] });
  near(gap.value, 2.75);
  assert.equal(gap.n_skipped, 1);
});

test("VF3 GEH share", () => {
  // test fixture, not a model value: hourly (E, V) = (100, 100), (150, 100), (200, 100)
  near(geh(100, 100), 0);
  near(geh(150, 100), Math.sqrt(20));
  near(geh(200, 100), Math.sqrt(10000 / 150));
  near(geh(0, 0), 0);
  // test fixture, not a model value
  const result = vf3Geh({ simulated: [100, 150, 200], observed: [100, 100, 100] });
  near(result.value, 2 / 3);
  assert.equal(result.threshold, 0.85);
  assert.equal(result.status, "fail");
  // test fixture, not a model value
  assert.deepEqual(result.geh.map((x) => Number(x.toFixed(3))), [0, 4.472, 8.165]);
  assert.equal(result.evidence_class, DIAGNOSTIC);
  // GEH below 5 is strict: a GEH of exactly 5 is not below it.
  // test fixture, not a model value: E = 12.5, V = 0 gives sqrt(156.25 / 6.25) = 5 exactly in floating point
  assert.equal(geh(12.5, 0), 5);
  assert.equal(vf3Geh({ simulated: [12.5], observed: [0] }).value, 0);
  // a share of exactly 0.85 fails (needs > 0.85): 17 of 20 stations below 5
  // test fixture, not a model value
  const share = vf3Geh({ simulated: [...Array(17).fill(100), ...Array(3).fill(300)], observed: Array(20).fill(100) });
  near(share.value, 0.85);
  assert.equal(share.status, "fail");
  // test fixture, not a model value
  const pass = vf3Geh({ simulated: [...Array(18).fill(100), ...Array(2).fill(300)], observed: Array(20).fill(100) });
  near(pass.value, 0.9);
  assert.equal(pass.status, "pass");
  assert.equal(vf3Geh({ simulated: [], observed: [] }).status, "not_judged");
});

// test fixture, not a model value: the four-interval cluster of the brief.
const CLUSTER = { R: [10, 12, 14, 12], B: [11, 13, 15, 13], C: [9, 10, 14, 12] };

test("VF4 on a four-interval cluster", () => {
  const simulated = [10.5, 12.5, 14.5, 12.5]; // test fixture, not a model value
  const result = vf4TravelTime({ days: CLUSTER, representative_day: "R", simulated });
  // BDAE threshold = ((1 + 1 + 1 + 1)/4 + (1 + 2 + 0 + 0)/4)/2 = (1 + 0.75)/2
  near(result.threshold.bdae, 0.875);
  near(result.threshold.systematic, 0.875 / 3);
  // sigma(t), the sample standard deviation across the three days: [1, 1.5275, 0.5774, 0.5774]
  // test fixture, not a model value
  [1, 1.5275, 0.5774, 0.5774].forEach((s, t) => assert.ok(Math.abs(result.sigma[t] - s) < 5e-5, `sigma ${t}`));
  assert.equal(result.criteria.I.status, "pass");
  assert.equal(result.criteria.II.status, "pass");
  // test fixture, not a model value
  assert.deepEqual(result.criteria.II.critical_intervals, [2, 0]);
  assert.equal(result.criteria.III.status, "pass");
  near(result.criteria.III.value, 0.5);
  assert.equal(result.criteria.IV.status, "fail");
  near(result.criteria.IV.value, -0.5);
  assert.equal(result.status, "fail");
  near(result.value, 0.5);
  assert.equal(result.evidence_class, DIAGNOSTIC);
  // without a named representative day, Eqs. 5-7 choose it. The mean day is [10, 11.667, 14.333, 12.333]; R deviates by
  // 0 + 2.86 + 2.33 + 2.70 = 7.9 percent in total, B by 10 + 11.4 + 4.7 + 5.4 and C by 10 + 14.3 + 2.3 + 2.7.
  const chosen = vf4TravelTime({ days: CLUSTER, simulated });
  assert.equal(chosen.representative_day, "R");
  assert.equal(representativeDay(CLUSTER), "R");
});

test("VF4 representative day by Eqs. 5-7", () => {
  // test fixture, not a model value: A = [10, 10], B = [12, 12], C = [11, 11]; the mean day is 11, so C deviates by 0
  assert.equal(representativeDay({ A: [10, 10], B: [12, 12], C: [11, 11] }), "C");
  // the smallest total of percentage deviations decides, not the largest single one
  assert.equal(representativeDay({ A: [10, 10], B: [10, 10], C: [20, 20] }), "A"); // mean 13.33: A and B tie at 25, C is 50; first wins
  // test fixture, not a model value
  // I5: the deviation is a percentage of the mean day (Eqs. 5-7), not absolute. test fixture, not a model value
  // The mean day is [10, 100]; percentage totals A 20 + 0 = 20, B 0 + 10 = 10, C 20 + 10 = 30, so B; absolute totals are A 2, B 10, C 12.
  assert.equal(representativeDay({ A: [12, 100], B: [10, 110], C: [8, 90] }), "B");
  assert.throws(() => representativeDay({ A: [1, 2], B: [1] }), /length/);
  assert.throws(() => representativeDay({}), /day/);
  assert.throws(() => vf4TravelTime({ days: CLUSTER, representative_day: "Z", simulated: [1, 2, 3, 4] }), /representative_day/);
});

test("VF4 with one day is not_judged for III and IV", () => {
  // With one day the sample sigma is undefined too, so I and II are not_judged as well (concern 1 of the report).
  const result = vf4TravelTime({ days: { A: [10, 12, 14] }, simulated: [10, 12, 14] }); // test fixture, not a model value
  assert.equal(result.criteria.III.status, "not_judged");
  assert.equal(result.criteria.IV.status, "not_judged");
  assert.equal(result.criteria.I.status, "not_judged");
  assert.equal(result.criteria.II.status, "not_judged");
  assert.equal(result.status, "not_judged");
  assert.ok(!Number.isNaN(result.criteria.III.value ?? 0));
  assert.equal(result.evidence_class, DIAGNOSTIC);
});

test("VF4 criterion I allows one point outside when N_T < 20, and needs 95% from N_T = 20", () => {
  // test fixture, not a model value: three days with sigma(t) = 1 at every interval (values r, r+1, r-1)
  const r = [10, 12, 14, 12];
  const days = { R: r, B: r.map((x) => x + 1), C: r.map((x) => x - 1) };
  const oneOut = vf4TravelTime({ days, representative_day: "R", simulated: [12.5, 12, 14, 12] }); // 2.5 > 1.96: one outside of four
  assert.equal(oneOut.criteria.I.status, "pass");
  // the same point is a critical interval (t = 0 is the highest non-adjacent one) and is outside +-sigma, so II fails
  // test fixture, not a model value
  assert.deepEqual(oneOut.criteria.II.critical_intervals, [2, 0]);
  assert.equal(oneOut.criteria.II.status, "fail");
  // III: |2.5|/4 = 0.625 <= BDAE = 1; IV: |-0.625| > 1/3
  near(oneOut.threshold.bdae, 1);
  assert.equal(oneOut.criteria.III.status, "pass");
  assert.equal(oneOut.criteria.IV.status, "fail");
  assert.equal(oneOut.status, "fail");
  // two outside of four fails I
  // test fixture, not a model value
  const twoOut = vf4TravelTime({ days, representative_day: "R", simulated: [12.5, 12, 14, 14.5] });
  assert.equal(twoOut.criteria.I.status, "fail");
  // every point within +-sigma, so II passes, critical intervals included
  // test fixture, not a model value
  const inside = vf4TravelTime({ days, representative_day: "R", simulated: [10.5, 12.5, 14.5, 12.5] });
  assert.equal(inside.criteria.II.status, "pass");
  // I5: the overall status includes I and II. On the flat cluster, 13 points at 10, 4 at 11.5 and 3 at 8.5 give I pass (every
  // |d| = 1.5 <= 1.96), II fail (13/20 = 0.65 < 2/3), III pass (0.525 <= 1) and IV pass (|-0.075| <= 1/3), so the status is a fail.
  // test fixture, not a model value
  const flat20 = { R: Array(20).fill(10), B: Array(20).fill(11), C: Array(20).fill(9) };
  const mixed = vf4TravelTime({ days: flat20, representative_day: "R", simulated: [...Array(13).fill(10), ...Array(4).fill(11.5), ...Array(3).fill(8.5)] });
  assert.deepEqual(Object.values(mixed.criteria).map((c) => c.status), ["pass", "fail", "pass", "pass"]);
  assert.equal(mixed.status, "fail");
  // N_T = 20: 19 of 20 inside is 95% and passes; 18 of 20 fails
  // test fixture, not a model value
  const flat = { R: Array(20).fill(10), B: Array(20).fill(11), C: Array(20).fill(9) }; // sigma = 1 everywhere
  const simWith = (k) => [...Array(k).fill(12.5), ...Array(20 - k).fill(10)];
  assert.equal(vf4TravelTime({ days: flat, representative_day: "R", simulated: simWith(1) }).criteria.I.status, "pass");
  assert.equal(vf4TravelTime({ days: flat, representative_day: "R", simulated: simWith(2) }).criteria.I.status, "fail");
  // criterion II needs two thirds inside +-sigma (here sigma = 1): 14 of 20 is 0.7, 13 of 20 is 0.65
  // test fixture, not a model value
  const simInside = (k) => [...Array(k).fill(10), ...Array(20 - k).fill(11.5)];
  assert.equal(vf4TravelTime({ days: flat, representative_day: "R", simulated: simInside(14) }).criteria.II.status, "pass");
  assert.equal(vf4TravelTime({ days: flat, representative_day: "R", simulated: simInside(13) }).criteria.II.status, "fail");
});

test("VF4 rejects ragged, missing or non-finite series, and real multi-day input needs a role confirmation for every day", () => {
  // test fixture, not a model value
  assert.throws(() => vf4TravelTime({ days: CLUSTER, representative_day: "R", simulated: [1, 2, 3] }), /length/);
  assert.throws(() => vf4TravelTime({ days: { ...CLUSTER, X: [1, 2] }, simulated: [1, 2, 3, 4] }), /length/);
  assert.throws(() => vf4TravelTime({ days: { ...CLUSTER, X: [1, NaN, 3, 4] }, simulated: [1, 2, 3, 4] }), /finite/);
  const field = { data_source: "field", role_confirmations: { R: { confirmed_by: "controller" }, B: { confirmed_by: "controller" } } };
  // test fixture, not a model value
  assert.throws(() => vf4TravelTime({ days: CLUSTER, representative_day: "R", simulated: [10, 12, 14, 12] }, field), /role.*C/);
  const confirmed = { data_source: "field", role_confirmations: { R: { confirmed_by: "controller" }, B: { confirmed_by: "controller" }, C: { confirmed_by: "controller" } } };
  assert.equal(vf4TravelTime({ days: CLUSTER, representative_day: "R", simulated: [10, 12, 14, 12] }, confirmed).evidence_class, DIAGNOSTIC);
  // test fixture, not a model value
  assert.throws(() => vf4TravelTime({ days: CLUSTER, representative_day: "R", simulated: [10, 12, 14, 12] }, { data_source: "other" }), /data_source/);
  // I3: only the controller confirms a role, as in evidenceClass
  const anyone = { data_source: "field", role_confirmations: { R: { confirmed_by: "anyone" }, B: { confirmed_by: "me" }, C: { confirmed_by: "controller" } } };
  assert.throws(() => vf4TravelTime({ days: CLUSTER, representative_day: "R", simulated: [10, 12, 14, 12] }, anyone), /controller confirms role/);
  // m2: a missing simulated series is a clear error
  assert.throws(() => vf4TravelTime({ days: CLUSTER, representative_day: "R" }), /simulated/);
});

// A per-minute speed series: 80 km/h except where set. test fixture, not a model value.
const speeds = (n, lows) => Array.from({ length: n }, (_, m) => (lows(m) ? 20 : 80));

test("VF5 bottleneck times", () => {
  // test fixture, not a model value: observed below 40 km/h at minutes 10-19, simulated at 15-31
  const result = vf5Bottleneck({ observed_speed_kph: speeds(40, (m) => m >= 10 && m <= 19), simulated_speed_kph: speeds(40, (m) => m >= 15 && m <= 31) });
  assert.equal(result.activation_diff_min, 5);
  assert.equal(result.dissipation_diff_min, 12);
  assert.equal(result.value, 12);
  assert.equal(result.threshold, 10);
  assert.equal(result.status, "fail");
  assert.equal(result.evidence_class, DIAGNOSTIC);
  // 5 and 10 minutes are both within 10, so the pair passes
  // test fixture, not a model value
  const pass = vf5Bottleneck({ observed_speed_kph: speeds(40, (m) => m >= 10 && m <= 19), simulated_speed_kph: speeds(40, (m) => m >= 15 && m <= 29), observed_subsegment: "S1", simulated_subsegment: "S1" });
  assert.equal(pass.dissipation_diff_min, 10);
  assert.equal(pass.status, "pass");
  assert.deepEqual(pass.missing, []);
  // F0-T13f: spec §8.3 also needs the location in the same sub-segment; without the sub-segments the times alone are "incomplete"
  const incomplete = vf5Bottleneck({ observed_speed_kph: speeds(40, (m) => m >= 10 && m <= 19), simulated_speed_kph: speeds(40, (m) => m >= 15 && m <= 29) });
  assert.equal(incomplete.status, "incomplete");
  assert.deepEqual(incomplete.missing, ["subsegment"]);
  assert.equal(incomplete.dissipation_diff_min, 10);
  // a failed time test is a fail whether or not the sub-segments were given
  assert.equal(result.status, "fail");
});

test("VF5 runs: a single low minute is not a run, 40 km/h is not below 40, and a missing minute cuts a run", () => {
  // test fixture, not a model value
  const low = (set) => Array.from({ length: 40 }, (_, m) => (set.has(m) ? 30 : 80));
  // observed: a one-minute dip at 5, then a run at 10-19; the first run (activation) starts at 10, not 5
  const dip = vf5Bottleneck({ observed_speed_kph: low(new Set([5, 10, 11, 12, 19, 18, 17, 16, 15, 14, 13])), simulated_speed_kph: low(new Set([10, 11])) });
  assert.equal(dip.observed.activation_min, 10);
  assert.equal(dip.observed.dissipation_min, 19);
  // dissipation is the last minute of the LAST run (two runs 10-11 and 20-22)
  // test fixture, not a model value
  const two = vf5Bottleneck({ observed_speed_kph: low(new Set([10, 11, 20, 21, 22])), simulated_speed_kph: low(new Set([10, 11, 20, 21, 22])) });
  assert.equal(two.observed.activation_min, 10);
  assert.equal(two.observed.dissipation_min, 22);
  assert.equal(two.status, "incomplete"); // the times agree; no sub-segments named
  // exactly 40 km/h is not below the threshold
  // test fixture, not a model value
  const at40 = Array.from({ length: 20 }, () => 40);
  const none = vf5Bottleneck({ observed_speed_kph: at40, simulated_speed_kph: at40 });
  assert.equal(none.status, "not_judged");
  // a null minute cuts a run: 10, 11, null, 13 has the run 10-11 only
  // test fixture, not a model value
  const cut = speeds(30, (m) => m >= 10 && m <= 13).map((v, m) => (m === 12 ? null : v));
  const result = vf5Bottleneck({ observed_speed_kph: cut, simulated_speed_kph: speeds(30, (m) => m >= 10 && m <= 11) });
  assert.equal(result.observed.dissipation_min, 11);
  // a bottleneck on one side only fails; neither side is not_judged
  // test fixture, not a model value
  const oneSide = vf5Bottleneck({ observed_speed_kph: speeds(30, (m) => m >= 10 && m <= 19), simulated_speed_kph: speeds(30, () => false) });
  assert.equal(oneSide.status, "fail");
  assert.equal(oneSide.value, null);
  // a run that starts at minute 0 has no observed onset, so activation is not_judged; the dissipation is still judged
  // test fixture, not a model value
  const censored = vf5Bottleneck({ observed_speed_kph: speeds(30, (m) => m <= 9), simulated_speed_kph: speeds(30, (m) => m >= 3 && m <= 9) });
  assert.equal(censored.activation_diff_min, null);
  assert.equal(censored.dissipation_diff_min, 0);
  assert.equal(censored.status, "not_judged");
  // a differing sub-segment fails regardless of times
  // test fixture, not a model value
  const place = vf5Bottleneck({ observed_speed_kph: speeds(30, (m) => m >= 10 && m <= 19), simulated_speed_kph: speeds(30, (m) => m >= 10 && m <= 19), observed_subsegment: "S1", simulated_subsegment: "S2" });
  assert.equal(place.status, "fail");
  assert.equal(place.same_subsegment, false);
});

test("VF6 total variation weighted by observed totals", () => {
  // test fixture, not a model value: totals 100 and 300; simulated shares [0.6, 0.4] and [0.7, 0.3]
  const station = { station_id: "S1", station_lane_rules: [{ rule: "none recorded beyond the markings" }], minutes: [
    { observed: [50, 50], simulated: [60, 40] }, // TV = 0.5 * (0.1 + 0.1) = 0.1
    { observed: [150, 150], simulated: [210, 90] }, // TV = 0.5 * (0.2 + 0.2) = 0.2
  ] };
  const result = vf6LaneShare({ stations: [station] });
  near(result.value, (100 * 0.1 + 300 * 0.2) / 400);
  near(result.value, 0.175);
  assert.equal(result.threshold, 0.10);
  assert.equal(result.status, "fail");
  assert.equal(result.evidence_class, DIAGNOSTIC);
  // the relative part (Junction <= SUMO's equal-budget best group) is separate: it needs the SUMO value and both must hold
  // test fixture, not a model value
  const withSumo = vf6LaneShare({ stations: [{ ...station, minutes: [{ observed: [50, 50], simulated: [52, 48] }] }] }, { sumo_value: 0.05 });
  near(withSumo.value, 0.02);
  assert.equal(withSumo.relative_to_sumo.pass, true);
  assert.equal(withSumo.status, "pass");
  assert.deepEqual(withSumo.missing, []);
  // F0-T13f: below 0.10 but without SUMO's value the spec's relative criterion is not judged, so the result is incomplete, not a pass
  // test fixture, not a model value
  const alone = vf6LaneShare({ stations: [{ ...station, minutes: [{ observed: [50, 50], simulated: [52, 48] }] }] });
  near(alone.value, 0.02);
  assert.equal(alone.status, "incomplete");
  assert.deepEqual(alone.missing, ["sumo_value"]);
  // test fixture, not a model value
  const worse = vf6LaneShare({ stations: [{ ...station, minutes: [{ observed: [50, 50], simulated: [52, 48] }] }] }, { sumo_value: 0.01 });
  assert.equal(worse.relative_to_sumo.pass, false);
  assert.equal(worse.status, "fail");
  // F0-T13e, docs/ankeng-lane-distribution-design.md:56: a minute with a positive observed total and every lane available but no
  // simulated vehicles scores the maximum error 1, weighted by the observed total: (100 * 0.1 + 300 * 0.2 + 20 * 1) / 420 = 90 / 420
  // test fixture, not a model value
  const empty = vf6LaneShare({ stations: [{ ...station, minutes: [...station.minutes, { observed: [10, 10], simulated: [0, 0] }] }] });
  near(empty.value, 90 / 420);
  assert.ok(Math.abs(empty.value - 0.2143) < 5e-5); // the rounded hand value
  assert.equal(empty.sim_zero_minutes, 1);
  assert.equal(empty.skipped_minutes, 0);
  // a minute whose observed total is not positive, or with an unavailable (null) lane, is excluded and counted
  // test fixture, not a model value
  const excluded = vf6LaneShare({ stations: [{ ...station, minutes: [...station.minutes, { observed: [0, 0], simulated: [5, 5] }, { observed: [10, null], simulated: [5, 5] }, { observed: [10, 10], simulated: [null, 0] }] }] });
  near(excluded.value, 0.175);
  assert.equal(excluded.skipped_minutes, 3);
  assert.equal(excluded.sim_zero_minutes, 0);
  // test fixture, not a model value
  assert.throws(() => vf6LaneShare({ stations: [{ ...station, minutes: [{ observed: [1, 2], simulated: [1] }] }] }), /lane/);
});

test("VF6 weights each minute by its observed total, not the simulated total", () => {
  // test fixture, not a model value: observed totals 100, 300 and 100; simulated totals 100, 300 and 200
  const minutes = [
    { observed: [50, 50], simulated: [60, 40] }, // TV 0.1
    { observed: [150, 150], simulated: [210, 90] }, // TV 0.2
    { observed: [50, 50], simulated: [120, 80] }, // TV 0.1 (shares 0.6, 0.4); simulated total 200
  ];
  const result = vf6LaneShare({ stations: [{ station_id: "S1", station_lane_rules: [{ rule: "recorded" }], minutes }] }, { sumo_value: 1 });
  near(result.value, (100 * 0.1 + 300 * 0.2 + 100 * 0.1) / 500); // 0.16; weighting by the simulated totals would give 0.15
});

test("VF6 skips a station with no recorded lane rules", () => {
  // test fixture, not a model value
  const minutes = [{ observed: [50, 50], simulated: [60, 40] }];
  const result = vf6LaneShare({ stations: [
    { station_id: "WITH", station_lane_rules: [{ rule: "recorded" }], minutes },
    // test fixture, not a model value
    { station_id: "NONE", minutes: [{ observed: [100, 0], simulated: [0, 100] }] },
    { station_id: "EMPTY", station_lane_rules: [], minutes: [{ observed: [100, 0], simulated: [0, 100] }] },
    { station_id: "NULL", station_lane_rules: null, minutes: [{ observed: [100, 0], simulated: [0, 100] }] },
  ] });
  near(result.value, 0.1);
  assert.deepEqual(result.skipped_stations, ["NONE", "EMPTY", "NULL"]);
  assert.equal(result.status, "incomplete"); // 0.1 is at the threshold (<= passes); SUMO's value is not given
  assert.equal(vf6LaneShare({ stations: [{ station_id: "WITH", station_lane_rules: [{ rule: "recorded" }], minutes }] }, { sumo_value: 0.2 }).status, "pass");
  const only = vf6LaneShare({ stations: [{ station_id: "NONE", minutes }] });
  assert.equal(only.status, "not_judged");
  assert.equal(only.value, null);
  assert.deepEqual(only.skipped_stations, ["NONE"]);
});

test("VF7 per-class WAPE", () => {
  // test fixture, not a model value: one class with simulated [45, 55] against observed [50, 50]
  const result = vf7Composition({ classes: { car: { simulated: [45, 55], observed: [50, 50] } } });
  near(result.value, 0.10);
  assert.equal(result.threshold, 0.15);
  assert.deepEqual([result.status, result.exceeds_retired_limit], ["report_only", false]);
  near(result.per_class.car.value, 0.10);
  assert.equal(result.evidence_class, DIAGNOSTIC);
  // the value is the worst class
  // test fixture, not a model value
  const two = vf7Composition({ classes: { car: { simulated: [45, 55], observed: [50, 50] }, motorcycle: { simulated: [10, 30], observed: [20, 20] } } });
  near(two.value, 0.5);
  assert.deepEqual([two.status, two.exceeds_retired_limit], ["report_only", true]);
  // a class with no observed vehicles is left out and listed; with no judged class the result is not_judged
  // test fixture, not a model value
  const absent = vf7Composition({ classes: { car: { simulated: [45, 55], observed: [50, 50] }, bus: { simulated: [0, 0], observed: [0, 0] } } });
  assert.deepEqual(absent.not_judged_classes, ["bus"]);
  assert.equal(absent.status, "report_only");
  // test fixture, not a model value
  assert.equal(vf7Composition({ classes: { bus: { simulated: [0], observed: [0] } } }).status, "not_judged");
  // m4: a class with simulated vehicles where none were observed has an undefined WAPE; it is listed and the result cannot pass
  // test fixture, not a model value
  const phantom = vf7Composition({ classes: { car: { simulated: [45, 55], observed: [50, 50] }, bus: { simulated: [1, 1], observed: [0, 0] } } });
  assert.deepEqual(phantom.sim_only_classes, ["bus"]);
  assert.equal(phantom.status, "fail");
  assert.equal(vf7Composition({ classes: { bus: { simulated: [1], observed: [0] } } }).status, "fail");
  // RI2: only kept (observed, simulated) pairs count. A class with no observation at all is not_judged, not sim-only.
  // test fixture, not a model value
  const unobserved = vf7Composition({ classes: { bus: { simulated: [3, 4], observed: [null, null] } } });
  assert.equal(unobserved.status, "not_judged");
  assert.deepEqual(unobserved.not_judged_classes, ["bus"]);
  assert.deepEqual(unobserved.sim_only_classes, []);
  // an unpaired simulated 5 (observed missing) does not make the class sim-only: the one kept pair is (0, 0)
  // test fixture, not a model value
  const partial = vf7Composition({ classes: { bus: { simulated: [0, 5], observed: [0, null] } } });
  assert.equal(partial.status, "not_judged");
  assert.deepEqual(partial.sim_only_classes, []);
  // observed 0 on every pair and simulated 7 over those pairs is sim-only and fails; the result has no value (Rm2)
  // test fixture, not a model value
  const sumOnly = vf7Composition({ classes: { bus: { simulated: [3, 4], observed: [0, 0] } } });
  assert.deepEqual(sumOnly.sim_only_classes, ["bus"]);
  assert.equal(sumOnly.status, "fail");
  assert.equal(sumOnly.value, null);
});

test("VF8 KS against SUMO's", () => {
  // test fixture, not a model value: field [0, 50, 100], Junction [0, 50, 100] (KS 0), SUMO [100, 150, 200] (KS 2/3)
  const result = vf8Positions({ field: [0, 50, 100], junction: [0, 50, 100], sumo: [100, 150, 200] });
  near(result.value, 0);
  near(result.threshold, 2 / 3);
  assert.equal(result.status, "pass");
  assert.equal(result.evidence_class, DIAGNOSTIC);
  // Junction worse than SUMO fails
  // test fixture, not a model value
  assert.equal(vf8Positions({ field: [0, 50, 100], junction: [100, 150, 200], sumo: [0, 50, 100] }).status, "fail");
  // equal distances pass (<=)
  assert.equal(vf8Positions({ field: [0, 50, 100], junction: [0, 50, 100], sumo: [0, 50, 100] }).status, "pass");
  // positions fall into 50 m cells (spec §8.3): 10 and 60 are in cells 0 and 1, as are 40 and 90, so the cells agree.
  // Unbinned, these two samples would have KS 0.5.
  // test fixture, not a model value
  const binned = vf8Positions({ field: [10, 60], junction: [40, 90], sumo: [0, 0] });
  near(binned.value, 0);
  assert.equal(binned.bin_m, 50);
  // test fixture, not a model value
  assert.equal(vf8Positions({ field: [], junction: [1], sumo: [1] }).status, "not_judged");
});

test("VF9 any collision, teleport or vanished vehicle fails", () => {
  const ok = vf9SafetyConservation({ collisions: 0, teleports: 0, vanished: 0 }); // test fixture, not a model value
  assert.equal(ok.status, "pass");
  assert.equal(ok.value, 0);
  assert.equal(ok.threshold, 0);
  assert.equal(ok.evidence_class, DIAGNOSTIC);
  assert.equal(vf9SafetyConservation({ collisions: 0, teleports: 1, vanished: 0 }).status, "fail");
  assert.equal(vf9SafetyConservation({ collisions: 1, teleports: 0, vanished: 0 }).status, "fail");
  assert.equal(vf9SafetyConservation({ collisions: 0, teleports: 0, vanished: 2 }).status, "fail");
  // the vanished count can come from the two ledgers: inserted - exited - still in the network
  assert.equal(vf9SafetyConservation({ collisions: 0, teleports: 0, ledger: { inserted: 10, exited: 7, in_network: 3 } }).status, "pass");
  const lost = vf9SafetyConservation({ collisions: 0, teleports: 0, ledger: { inserted: 10, exited: 7, in_network: 2 } });
  assert.equal(lost.status, "fail");
  assert.equal(lost.vanished, 1);
  assert.throws(() => vf9SafetyConservation({ collisions: 0, teleports: 0 }), /vanished/);
  assert.throws(() => vf9SafetyConservation({ collisions: -1, teleports: 0, vanished: 0 }), /collisions/);
});

// test fixture, not a model value: one cluster, simulated series that pass every criterion
const GOOD_VF4 = vf4TravelTime({ days: CLUSTER, representative_day: "R", simulated: [10.1, 12.1, 14.1, 12.1] });
const full = (overrides = {}) => ({ VF1: 0.1, VF2: 1, VF3: 0.9, VF4: GOOD_VF4, VF5: 2, VF8: 0.1, ...overrides });

test("VF10 needs Junction no worse than SUMO on each metric", () => {
  // test fixture, not a model value: VF1 0.10 against 0.12 passes; VF2 3 against 2 fails
  const result = vf10AgainstSumo({ junction: full({ VF1: 0.10, VF2: 3 }), sumo: full({ VF1: 0.12, VF2: 2 }) });
  assert.equal(result.status, "fail");
  assert.deepEqual(result.failing, ["VF2"]);
  assert.equal(result.per_metric.VF1.status, "pass");
  assert.equal(result.per_metric.VF2.status, "fail");
  assert.deepEqual(result.missing, []);
  assert.equal(result.evidence_class, DIAGNOSTIC);
  // all pass, equal is no worse
  assert.equal(vf10AgainstSumo({ junction: full(), sumo: full() }).status, "pass");
  // VF3 is a share where higher is better; a lower share fails
  const share = vf10AgainstSumo({ junction: full({ VF3: 0.80 }), sumo: full({ VF3: 0.90 }) });
  assert.deepEqual(share.failing, ["VF3"]);
  assert.equal(vf10AgainstSumo({ junction: full({ VF3: 0.95 }), sumo: full({ VF3: 0.90 }) }).status, "pass");
  // metric results may be passed whole
  // test fixture, not a model value
  const whole = vf10AgainstSumo({ junction: full({ VF1: vf1Flow({ simulated: [90, 110], observed: [100, 100] }) }), sumo: full({ VF1: vf1Flow({ simulated: [80, 120], observed: [100, 100] }) }) });
  assert.equal(whole.status, "pass");
  // a metric supplied on one side only, or not judged, is not a pass; any fail still fails
  assert.equal(vf10AgainstSumo({ junction: full(), sumo: full({ VF2: undefined }) }).status, "not_judged");
  assert.deepEqual(vf10AgainstSumo({ junction: full(), sumo: full({ VF2: undefined }) }).not_judged, ["VF2"]);
  assert.equal(vf10AgainstSumo({ junction: full({ VF1: 0.5 }), sumo: full({ VF1: 0.2, VF2: undefined }) }).status, "fail");
  // a Junction result that itself failed with no value (VF5: a bottleneck on one side only) fails against a SUMO number
  // test fixture, not a model value
  const noBottleneck = vf5Bottleneck({ observed_speed_kph: speeds(30, (m) => m >= 10 && m <= 19), simulated_speed_kph: speeds(30, () => false) });
  assert.deepEqual(vf10AgainstSumo({ junction: full({ VF5: noBottleneck }), sumo: full({ VF5: 3 }) }).failing, ["VF5"]);
  // m5: the mirror case is symmetric: SUMO failed without a value, so Junction's number is no worse
  assert.equal(vf10AgainstSumo({ junction: full({ VF5: 3 }), sumo: full({ VF5: noBottleneck }) }).status, "pass");
  // only VF1-VF5 and VF8 are compared
  assert.throws(() => vf10AgainstSumo({ junction: { VF6: 0.1 }, sumo: { VF6: 0.1 } }), /VF6/);
  assert.equal(vf10AgainstSumo({ junction: {}, sumo: {} }).status, "not_judged");
});

test("VF10 reports incomplete when only some of VF1-VF5 and VF8 are supplied", () => {
  // F0-T13f: spec §8.3 lists VF1-VF5 and VF8; judging two of them is not a pass. test fixture, not a model value
  const partial = vf10AgainstSumo({ junction: { VF1: 0.1, VF2: 1 }, sumo: { VF1: 0.2, VF2: 2 } });
  assert.equal(partial.status, "incomplete");
  assert.deepEqual(partial.missing, ["VF3", "VF4", "VF5", "VF8"]);
  assert.equal(partial.per_metric.VF1.status, "pass");
  // a fail among the supplied ones is still a fail
  assert.equal(vf10AgainstSumo({ junction: { VF1: 0.3 }, sumo: { VF1: 0.2 } }).status, "fail");
});

test("VF10 carries an incomplete input through to its own status", () => {
  // RI1 (F0-T13f). test fixture, not a model value: both sides' VF5 times agree but no sub-segments were named
  const inc = () => vf5Bottleneck({ observed_speed_kph: speeds(40, (m) => m >= 10 && m <= 19), simulated_speed_kph: speeds(40, (m) => m >= 10 && m <= 19) });
  assert.equal(inc().status, "incomplete");
  const both = vf10AgainstSumo({ junction: full({ VF5: inc() }), sumo: full({ VF5: inc() }) });
  assert.equal(both.status, "incomplete");
  assert.deepEqual(both.missing, ["VF5:subsegment"]);
  assert.deepEqual(both.failing, []);
  // either side alone is enough
  // (the plain side carries VF5 0, the incomplete result's value, so the numbers themselves agree)
  assert.equal(vf10AgainstSumo({ junction: full({ VF5: inc() }), sumo: full({ VF5: 0 }) }).status, "incomplete");
  assert.equal(vf10AgainstSumo({ junction: full({ VF5: 0 }), sumo: full({ VF5: inc() }) }).status, "incomplete");
  // a fail anywhere still wins
  assert.equal(vf10AgainstSumo({ junction: full({ VF5: inc(), VF1: 0.5 }), sumo: full({ VF5: inc(), VF1: 0.1 }) }).status, "fail");
});

test("VF10 compares VF4 by every criterion SUMO passes and by MAE", () => {
  // I1 (F0-T13c). test fixture, not a model value: ten days, the representative day r = 10 at every interval and nine days at 11,
  // so sigma = sqrt(0.1) = 0.3162 and the BDAE threshold is 1. Band I is +-1.96 sigma = +-0.6198, band II is +-0.3162.
  const days = { R: [10, 10, 10, 10], ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`D${i}`, [11, 11, 11, 11]])) };
  // Junction deviations [+0.7, -0.7, 0, 0]: two points outside band I, so I fails; MAE = 1.4 / 4 = 0.35
  const junction = vf4TravelTime({ days, representative_day: "R", simulated: [10.7, 9.3, 10, 10] });
  // SUMO deviations [+0.3, -0.3, +0.3, -0.6]: inside band I, three of four inside band II with both critical intervals (0 and 2) inside;
  // MAE = 1.5 / 4 = 0.375; |mean| = 0.075 <= 1/3. SUMO passes I-IV.
  const sumo = vf4TravelTime({ days, representative_day: "R", simulated: [10.3, 9.7, 10.3, 9.4] });
  assert.equal(junction.criteria.I.status, "fail");
  near(junction.value, 0.35);
  assert.deepEqual(Object.values(sumo.criteria).map((c) => c.status), ["pass", "pass", "pass", "pass"]);
  near(sumo.value, 0.375);
  const result = vf10AgainstSumo({ junction: full({ VF4: junction }), sumo: full({ VF4: sumo }) });
  assert.equal(result.status, "fail"); // the MAE alone (0.35 <= 0.375) would pass
  assert.deepEqual(result.failing, ["VF4"]);
  assert.equal(result.per_metric.VF4.criteria.I.status, "fail");
  assert.equal(result.per_metric.VF4.criteria.III.status, "pass");
  // Junction passing everything SUMO passes with a larger MAE still fails
  const larger = vf4TravelTime({ days, representative_day: "R", simulated: [10.3, 9.7, 10.3, 9.4] });
  assert.equal(vf10AgainstSumo({ junction: full({ VF4: larger }), sumo: full({ VF4: vf4TravelTime({ days, representative_day: "R", simulated: [10.1, 9.9, 10.1, 9.9] }) }) }).status, "fail");
  // the mirror order fails on the MAE alone (0.375 > 0.35)
  assert.equal(vf10AgainstSumo({ junction: full({ VF4: sumo }), sumo: full({ VF4: junction }) }).status, "fail");
  // a criterion SUMO fails does not bind Junction (Rm1). test fixture, not a model value: six intervals, same days as above
  // (sigma 0.3162, band I +-0.6198, band II +-0.3162, BDAE 1). Both sides have two points outside band I (I fails; one is allowed
  // only when N_T < 20 and here two are outside). Junction deviations [.1, -.1, .1, .7, -.7, -.1]: MAE 0.3, four of six inside
  // band II (0.667 >= 2/3), critical intervals 0 and 2 inside, mean 0. SUMO's [.1, -.1, .1, .8, -.8, -.1] differ only at 3 and 4:
  // MAE 0.333, the same I-only failure.
  const days6 = { R: Array(6).fill(10), ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`D${i}`, Array(6).fill(11)])) };
  const j6 = vf4TravelTime({ days: days6, representative_day: "R", simulated: [10.1, 9.9, 10.1, 10.7, 9.3, 9.9] });
  const s6 = vf4TravelTime({ days: days6, representative_day: "R", simulated: [10.1, 9.9, 10.1, 10.8, 9.2, 9.9] });
  assert.deepEqual(Object.values(j6.criteria).map((c) => c.status), ["fail", "pass", "pass", "pass"]);
  assert.deepEqual(Object.values(s6.criteria).map((c) => c.status), ["fail", "pass", "pass", "pass"]);
  near(j6.value, 0.3);
  const both = vf10AgainstSumo({ junction: full({ VF4: j6 }), sumo: full({ VF4: s6 }) });
  assert.equal(both.status, "pass");
  assert.equal(both.per_metric.VF4.criteria.I.status, "pass"); // SUMO fails I, so Junction is not held to it
  // a bare number for VF4 is rejected: the criteria are unknown
  assert.throws(() => vf10AgainstSumo({ junction: full({ VF4: 0.3 }), sumo: full({ VF4: sumo }) }), /VF4/);
  // a one-day VF4 result is not_judged
  const oneDay = vf4TravelTime({ days: { A: [1, 2] }, simulated: [1, 2] });
  assert.equal(vf10AgainstSumo({ junction: full({ VF4: oneDay }), sumo: full({ VF4: sumo }) }).status, "not_judged");
});

test("every result is in_sample_diagnostic without a registration", () => {
  // A non-null registration is a controller decision: evidenceClass throws unless the controller confirmed it.
  assert.equal(evidenceClass({ holdout_registration: null }), DIAGNOSTIC);
  assert.equal(evidenceClass({ holdout_registration: undefined }), DIAGNOSTIC);
  assert.equal(evidenceClass({}), DIAGNOSTIC);
  assert.equal(evidenceClass(), DIAGNOSTIC);
  // F0 never produces a registration: a non-null one that the controller has not confirmed throws
  // test fixture, not a model value
  assert.throws(() => evidenceClass({ holdout_registration: { id: "x" } }), /controller confirms role/);
  assert.throws(() => evidenceClass({ holdout_registration: {} }), /controller confirms role/);
  // final-review m-2: no registered, hashed holdout pool exists yet (G12-D15 (a)), so even a controller-confirmed registration throws.
  assert.throws(() => evidenceClass({ holdout_registration: { id: "x", confirmed_by: "controller" } }), /no holdout registration mechanism exists yet \(G12-D15 \(a\)\)/);
  // every metric function carries the class, and threads the options through
  const all = [
    // test fixture, not a model value
    vf1Flow({ simulated: [1], observed: [1] }), vf2Speed({ observed_flow: [1], observed_speed: [1], simulated_speed: [1] }),
    vf3Geh({ simulated: [1], observed: [1] }), vf4TravelTime({ days: CLUSTER, simulated: [10, 12, 14, 12] }),
    vf5Bottleneck({ observed_speed_kph: [80], simulated_speed_kph: [80] }),
    // test fixture, not a model value
    vf6LaneShare({ stations: [] }), vf7Composition({ classes: {} }), vf8Positions({ field: [1], junction: [1], sumo: [1] }),
    vf9SafetyConservation({ collisions: 0, teleports: 0, vanished: 0 }), vf10AgainstSumo({ junction: {}, sumo: {} }),
  ];
  for (const result of all) assert.equal(result.evidence_class, DIAGNOSTIC);
  // test fixture, not a model value
  assert.throws(() => vf1Flow({ simulated: [1], observed: [1] }, { holdout_registration: { id: "x", confirmed_by: "controller" } }), /G12-D15 \(a\)/);
  assert.throws(() => vf1Flow({ simulated: [1], observed: [1] }, { holdout_registration: { id: "x" } }), /controller confirms role/);
});

test("bindStations validates an explicit table and never pairs by distance (R19)", () => {
  // test fixture, not a model value
  const vd = ["VD1", "VD2"];
  const gantries = ["G1", "G2"];
  const map = { lanes: [{ id: "L1" }, { id: "L2" }] };
  const table = [
    { vd_id: "VD1", gantry_id: "G1", sim_detector_id: "det-1", lane_ids: ["L1", "L2"] },
    { vd_id: "VD2", sim_detector_id: "det-2", lane_ids: ["L2"] },
  ];
  const binding = bindStations(table, { vd, gantries, map });
  assert.equal(binding.stations.length, 2);
  assert.equal(binding.by_vd.VD1.sim_detector_id, "det-1");
  assert.equal(binding.by_gantry.G1.vd_id, "VD1");
  assert.equal("G2" in binding.by_gantry, false);
  // m3: the whole binding is frozen, lookups included
  assert.ok(Object.isFrozen(binding) && Object.isFrozen(binding.by_vd) && Object.isFrozen(binding.by_gantry) && Object.isFrozen(binding.stations));
  assert.throws(() => { "use strict"; binding.by_vd.VDX = {}; }, TypeError);
  assert.throws(() => bindStations([{ ...table[0], lane_ids: "L1" }], { vd, gantries, map }), /lane_ids/);
  // ids may be given as objects with an id
  assert.equal(bindStations(table, { vd: vd.map((id) => ({ id })), gantries: gantries.map((id) => ({ id })), map }).stations.length, 2);
  // unknown ids throw and are named
  // test fixture, not a model value
  assert.throws(() => bindStations([{ ...table[0], vd_id: "VDX" }], { vd, gantries, map }), /VDX/);
  assert.throws(() => bindStations([{ ...table[0], gantry_id: "GX" }], { vd, gantries, map }), /GX/);
  assert.throws(() => bindStations([{ ...table[0], lane_ids: ["L1", "LX"] }], { vd, gantries, map }), /LX/);
  // duplicates, missing fields, a non-array table and a distance heuristic input are rejected
  // test fixture, not a model value
  assert.throws(() => bindStations([table[0], { ...table[1], vd_id: "VD1" }], { vd, gantries, map }), /duplicate.*VD1/);
  assert.throws(() => bindStations([table[0], { ...table[1], gantry_id: "G1" }], { vd, gantries, map }), /duplicate.*G1/);
  assert.throws(() => bindStations([table[0], { ...table[1], sim_detector_id: "det-1" }], { vd, gantries, map }), /duplicate.*det-1/);
  assert.throws(() => bindStations([{ vd_id: "VD1" }], { vd, gantries, map }), /sim_detector_id/);
  assert.throws(() => bindStations({ VD1: "det-1" }, { vd, gantries, map }), /array/);
  // test fixture, not a model value
  assert.throws(() => bindStations([{ ...table[0], distance_m: 12 }], { vd, gantries, map }), /distance_m/);
  assert.throws(() => bindStations([], { vd, gantries, map }), /at least one/);
});

test("simStationSeries reads the simulated VD side from createSimVdObserver output", () => {
  // test fixture, not a model value: the sim-vd.test.mjs one-lane scene, one car passing the line at 10 m/s in minute 0
  const second = 1e9;
  const lane = (id, y, z) => ({ id, successors: [], centerline_m: [[-40, y, z], [40, y, z]] });
  const scene = { manifest: { step_ns: second, duration_ticks: 120 }, map: { lanes: [lane("lower", 0, 0), lane("upper", 0, 6)], movements: [], stop_lines: [], signal_groups: [] } };
  const lines = [
    // test fixture, not a model value
    { id: "1", lane_id: "lower", line_m: [[0, -1, 0], [0, 1, 0]], direction_xy: [1, 0] },
    { id: "2", lane_id: "upper", line_m: [[0, -1, 6], [0, 1, 6]], direction_xy: [1, 0] },
  ];
  // test fixture, not a model value
  const observer = createSimVdObserver(scene, [{ id: "det-1", lanes: lines }]);
  const car = (id, laneId, z, frontX) => ({ id, lane_id: laneId, valid: true, type: "car", position_m: [frontX - 1, 0, z], yaw_rad: 0, length_m: 2, velocity_mps: [10, 0, 0] });
  for (let tick = 0; tick <= 120; tick++) {
    const agents = [];
    if (tick === 10 || tick === 11) agents.push(car("a", "lower", 0, tick === 10 ? -1 : 1));
    if (tick === 20 || tick === 21) agents.push(car("b", "upper", 6, tick === 20 ? -1 : 1));
    if (tick === 25 || tick === 26) agents.push(car("c", "upper", 6, tick === 25 ? -1 : 1));
    observer.step({ tick, time_ns: tick * second, agents });
  }
  const binding = bindStations([{ vd_id: "VD1", sim_detector_id: "det-1", lane_ids: ["lower", "upper"] }], { vd: ["VD1"], gantries: [], map: scene.map });
  const series = simStationSeries(observer.result(), binding);
  const minutes = series.get("VD1");
  assert.equal(minutes.length, 2);
  // test fixture, not a model value
  assert.deepEqual(minutes[0].lane_flows, [1, 2]);
  assert.equal(minutes[0].flow, 3);
  near(minutes[0].speed_kph, 36);
  // test fixture, not a model value
  assert.equal(minutes[0].complete, true);
  assert.equal(minutes[1].flow, 0);
  assert.equal(minutes[1].speed_kph, null);
  // an incomplete minute has no flow: it is missing, not zero
  // test fixture, not a model value
  const incomplete = simStationSeries([{ minute_index: 0, complete: false, detectors: [{ id: "det-1", lanes: [{ id: "1", lane_id: "lower", volume: null, speed_kph: null, complete: false }, { id: "2", lane_id: "upper", volume: 2, speed_kph: 50, complete: true }] }] }], binding);
  assert.equal(incomplete.get("VD1")[0].flow, null);
  assert.equal(incomplete.get("VD1")[0].complete, false);
  // test fixture, not a model value
  assert.deepEqual(incomplete.get("VD1")[0].lane_flows, [null, 2]);
  // lane flows follow the binding's lane order, which is the order of the field lanes
  const reversed = bindStations([{ vd_id: "VD1", sim_detector_id: "det-1", lane_ids: ["upper", "lower"] }], { vd: ["VD1"], gantries: [], map: scene.map });
  // test fixture, not a model value
  assert.deepEqual(simStationSeries(observer.result(), reversed).get("VD1")[0].lane_flows, [2, 1]);
  // a detector the binding does not name is not returned; a bound one the observer does not have throws
  assert.throws(() => simStationSeries([{ minute_index: 0, complete: true, detectors: [] }], binding), /det-1/);
});
