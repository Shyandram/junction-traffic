import assert from "node:assert/strict";
import test from "node:test";

import { MESO_CASE_SCHEMA, validateMesoCase } from "./meso-case.mjs";
import { aggregate, compareRuns, congestionEpisodes, criticalDensity, densitySeries, judgeV1, judgeV1Seeds, judgeV2, travelTimes, v1Verdict } from "./meso-metrics.mjs";

// Synthetic: k_c = 1000 · 0.5 / 10 = 50 veh/km/lane; a 100 m one-lane section holds 10 veh/km per mean vehicle.
const fd = { v_f_mps: 10, w_mps: 5, k_j_veh_per_m_lane: 1 / 7.5, capacity_veh_per_s_lane: 0.5, source: "synthetic test" };
const meso = validateMesoCase({
  schema: MESO_CASE_SCHEMA, id: "one", source: { kind: "synthetic" }, dt_s: 0.01, duration_s: 900, vehicle_length_m: 7.5,
  sections: [{ id: "s", length_m: 100, lanes: 1, external: false, successors: [], fd }],
  routes: [{ id: "r", sections: ["s"] }], signals: [], demand: { kind: "trips", trips: [] }, measurement: { bin_s: 60, aggregate_s: 300 },
});
// 15 one-minute bins = three 300 s bins; `jam` puts 8 mean vehicles (80 veh/km/lane > k_c) in one 300 s bin.
const run = (jam) => ({ bin_s: 60, sections: { s: { mean_vehicles: Array.from({ length: 15 }, (_, k) => (Math.floor(k / 5) === jam ? 8 : 1)), exits: new Array(15).fill(0) } } });

test("aggregate means groups and refuses ragged input", () => {
  assert.deepEqual(aggregate([1, 3, 5, 7], 2), [2, 6]);
  assert.deepEqual(aggregate([4], 1), [4]);
  assert.throws(() => aggregate([1, 2, 3], 2), /aggregate/);
  assert.equal(criticalDensity(fd), 50);
  assert.deepEqual(densitySeries(run(1), meso).s.slice(4, 6), [10, 80]);
  const sumo = { bin_s: 60, sections: { s: { density_veh_per_km_lane: [3, 4], exits: [0, 0] } } };
  assert.deepEqual(densitySeries(sumo, meso), { s: [3, 4] });
});

test("episodes and onset differences", () => {
  assert.deepEqual(congestionEpisodes([0, 60, 70, 0, 55], 50, 300), [{ start_s: 300, end_s: 900 }, { start_s: 1200, end_s: 1500 }]);
  const same = compareRuns(run(1), run(1), meso);
  assert.equal(same.density_mae, 0);
  assert.equal(same.max_onset_diff_s, 0);
  assert.equal(same.max_dissipation_diff_s, 0);
  assert.equal(same.unmatched, 0);
  const shifted = compareRuns(run(1), run(2), meso);
  assert.equal(shifted.max_onset_diff_s, 300);
  assert.equal(shifted.max_dissipation_diff_s, 300);
  assert.equal(shifted.unmatched, 0);
  assert.ok(Math.abs(shifted.density_mae - (70 + 70) / 3) < 1e-9);
  assert.ok(Math.abs(shifted.density_mae_over_kj - shifted.density_mae / (1000 / 7.5)) < 1e-12);
  const oneSided = compareRuns(run(1), run(-1), meso);
  assert.equal(oneSided.unmatched, 1);
  assert.equal(oneSided.sections.s.unmatched, 1);
  assert.equal(oneSided.sections.s.onset_diff_s, null);
});

test("judgeV1 uses the spec V1 thresholds", () => {
  const cmp = { density_mae_over_kj: 0.10, max_onset_diff_s: 300, max_dissipation_diff_s: 300, unmatched: 0 };
  assert.equal(judgeV1(cmp, 300).pass, true);
  assert.equal(judgeV1({ ...cmp, density_mae_over_kj: 0.1001 }, 300).pass, false);
  assert.equal(judgeV1({ ...cmp, max_onset_diff_s: 301 }, 300).pass, false);
  assert.equal(judgeV1({ ...cmp, max_dissipation_diff_s: 301 }, 300).pass, false);
  assert.equal(judgeV1({ ...cmp, unmatched: 1 }, 300).pass, false);
  assert.equal(judgeV2({ ltm: 2, fifo: 3, sumo_meso: 2 }).pass, true);
  assert.equal(judgeV2({ ltm: 2.5, fifo: 3, sumo_meso: 2 }).pass, false);
});

test("travel times count from the request", () => {
  const times = travelTimes([
    { route_id: "a", request_s: 0, exit_s: 30 }, { route_id: "a", request_s: 10, exit_s: 30 },
    { route_id: "b", travel_s: 50, exit_s: 99 }, { route_id: "b", request_s: 5, exit_s: null },
  ]);
  assert.deepEqual(times, { mean_s: 100 / 3, n: 3, by_route: { a: { mean_s: 25, n: 2 }, b: { mean_s: 50, n: 1 } } });
});

// Plan R16: V1 on E-M2 passes only if every seed passes; the seed mean and 95% CI of MAE/k_j go with it.
test("judgeV1Seeds passes only when every seed passes", () => {
  const cmp = (density_mae_over_kj, max_onset_diff_s = 0) => ({ density_mae: 1, density_mae_over_kj, max_onset_diff_s, max_dissipation_diff_s: 0, unmatched: 0 });
  const passing = judgeV1Seeds({ "ltm-s0": cmp(0.01), "ltm-s1": cmp(0.03) }, 300);
  assert.equal(passing.pass, true);
  assert.equal(passing.seeds, 2);
  assert.deepEqual(Object.keys(passing.per_seed), ["ltm-s0", "ltm-s1"]);
  assert.equal(passing.per_seed["ltm-s1"].density_mae_over_kj, 0.03);
  assert.equal(passing.density_mae_over_kj.n, 2);
  assert.ok(Math.abs(passing.density_mae_over_kj.mean - 0.02) < 1e-12);
  assert.equal(passing.density_mae_over_kj.ci95.length, 2);
  const oneFails = judgeV1Seeds({ "ltm-s0": cmp(0.01), "ltm-s1": cmp(0.01, 301), "ltm-s2": cmp(0.02) }, 300);
  assert.equal(oneFails.pass, false);
  assert.deepEqual(Object.values(oneFails.per_seed).map((v) => v.pass), [true, false, true]);
  assert.throws(() => judgeV1Seeds({}, 300), /at least one seed/);
});

// Fix round 1: V1 fails, never silently narrows, when a requested seed or the single ltm run has no comparison
// (the run failed its conservation check, was absent, or its LIFT pair is missing).
test("V1 fails when a requested seed or the ltm run is missing", () => {
  const cmp = (density_mae_over_kj) => ({ density_mae: 1, density_mae_over_kj, max_onset_diff_s: 0, max_dissipation_diff_s: 0, unmatched: 0 });
  const seeds = ["ltm-s0", "ltm-s1", "ltm-s2"];
  const short = judgeV1Seeds({ "ltm-s0": cmp(0.01), "ltm-s2": cmp(0.01) }, 300, { requested: seeds });
  assert.equal(short.pass, false);
  assert.equal(short.seeds, 2);
  assert.equal(short.requested, 3);
  assert.deepEqual(short.per_seed["ltm-s1"], { pass: false, missing: true });
  assert.deepEqual(Object.keys(short.per_seed), seeds);
  assert.equal(short.density_mae_over_kj.n, 2);
  assert.equal(judgeV1Seeds({ "ltm-s0": cmp(0.01), "ltm-s1": cmp(0.01), "ltm-s2": cmp(0.01) }, 300, { requested: seeds }).pass, true);
  assert.throws(() => judgeV1Seeds({ "ltm-s9": cmp(0.01) }, 300, { requested: seeds }), /not requested/);

  assert.equal(v1Verdict({ seeded: false, requested: [], comparisons: {}, aggregate_s: 300 }), null);
  assert.deepEqual(v1Verdict({ seeded: false, requested: ["ltm"], comparisons: {}, aggregate_s: 300 }),
    { run: "ltm", pass: false, missing: true, reason: "no ltm comparison against lift-lwr (run failed, absent or unpaired)" });
  assert.equal(v1Verdict({ seeded: false, requested: ["ltm"], comparisons: { ltm: cmp(0.01) }, aggregate_s: 300 }).pass, true);
  const seeded = v1Verdict({ seeded: true, requested: seeds, comparisons: { "ltm-s0": cmp(0.01) }, aggregate_s: 300 });
  assert.equal(seeded.pass, false);
  assert.equal(seeded.requested, 3);
  // No seed at all has a comparison: still a fail with every seed marked missing, not null.
  const none = v1Verdict({ seeded: true, requested: seeds, comparisons: {}, aggregate_s: 300 });
  assert.equal(none.pass, false);
  assert.equal(none.seeds, 0);
  assert.equal(none.density_mae_over_kj.n, 0);
});
