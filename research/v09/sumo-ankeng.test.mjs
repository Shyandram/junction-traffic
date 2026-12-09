// v0.9 Task 14b: the SUMO Ankeng runner (research/v09/sumo-ankeng.mjs). Synthetic inputs only; the refusal test reads the committed v2
// ledger's ids and roles (never a data file: the loader stub fails the test if it is ever called).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { poolWindows, scoreWindow } from "../../parity/ankeng-run-cpp.mjs";
import { ANKENG_DAY, DAY_PURPOSES, REPLACEMENT_HOLDOUT_DAYS, SEEDS, TOP_K, ankengObjective, jobsFor, loadSumoAnkengDay, readEvaluationLog, selectCandidates, seriesToBins, summariseRows, vtypeOverrides } from "./sumo-ankeng.mjs";

test("v09 sumo-ankeng refuses every contaminated, replacement and alternate day, and every unregistered id, without calling the loader", async () => {
  const ledger = loadLedgerV2();
  let reads = 0;
  const load = async () => { reads++; throw new Error("the loader must not be called"); };
  const contaminated = [...ledger.contaminated.keys()];
  assert.equal(contaminated.length, 3);
  // T23: the three replacement holdout days are the only holdout ids allowed (purpose score_holdout); they are exactly the v2 holdout rows of Ankeng.
  const holdoutRows = ledger.datasets.filter(d => ledger.v2Ids.has(d.id) && /^ankeng-/.test(d.id) && d.role === "holdout").map(d => d.id);
  assert.deepEqual([...holdoutRows].sort(), [...REPLACEMENT_HOLDOUT_DAYS].sort());
  const replacements = ledger.datasets.filter(d => ledger.v2Ids.has(d.id) && /^ankeng-/.test(d.id) && d.id !== ANKENG_DAY && !REPLACEMENT_HOLDOUT_DAYS.includes(d.id)).map(d => d.id);
  // T16b: the two development days of confirmation round 1 are allowed (purpose `develop`); every other id is still refused before the loader.
  const refused = [...contaminated, ...replacements, ...ledger.alternates.map(a => a.id), "ankeng-2025-03-17", "ankeng-2025-03-24", "ankeng-2025-03-31", "ankeng-2025-04-07", "a03-01", "", undefined, 42];
  for (const id of refused) await assert.rejects(loadSumoAnkengDay(id, { ledger, load }), /only ankeng-2025-04-14, ankeng-2025-04-21, ankeng-2025-04-28, ankeng-2025-05-21, ankeng-2025-05-22, ankeng-2025-05-26 may be loaded/, String(id));
  assert.equal(reads, 0);
  // The registered days: the calibration day is a calibration row, the two confirmation days are development rows.
  assert.equal(ledger.datasets.find(d => d.id === ANKENG_DAY).role, "calibration");
  assert.deepEqual(Object.keys(DAY_PURPOSES), [ANKENG_DAY, "ankeng-2025-04-21", "ankeng-2025-04-28", ...REPLACEMENT_HOLDOUT_DAYS]);
  for (const id of REPLACEMENT_HOLDOUT_DAYS) { assert.equal(DAY_PURPOSES[id], "score_holdout"); assert.equal(ledger.datasets.find(d => d.id === id).role, "holdout"); }
  // The unpromoted alternates and the contaminated days are never in the allow-list.
  for (const id of [...contaminated, ...ledger.alternates.map(a => a.id)]) assert.equal(Object.hasOwn(DAY_PURPOSES, id), false, id);
  assert.equal(DAY_PURPOSES[ANKENG_DAY], "fit");
  for (const id of ["ankeng-2025-04-21", "ankeng-2025-04-28"]) {
    assert.equal(DAY_PURPOSES[id], "develop");
    assert.equal(ledger.datasets.find(d => d.id === id).role, "development");
  }
  // The allowed days reach the ledger gate with their own purpose: a ledger without the row fails there, the loader stub is still not called.
  for (const id of Object.keys(DAY_PURPOSES)) {
    const without = { ...ledger, datasets: ledger.datasets.filter(d => d.id !== id) };
    await assert.rejects(loadSumoAnkengDay(id, { ledger: without, load }), x => !/may be loaded/.test(x.message), id);
  }
  assert.equal(reads, 0);
});

test("v09 sumo-ankeng: the registered day goes through the ledger gate (the gate, not the loader stub, decides)", async () => {
  // A ledger whose registered day is unknown makes loadAnkengDay's gate throw before the loader stub is reached.
  const ledger = loadLedgerV2();
  let reads = 0;
  const load = async () => { reads++; throw new Error("the loader must not be called"); };
  const fake = { ...ledger, datasets: ledger.datasets.filter(d => d.id !== ANKENG_DAY) };
  await assert.rejects(loadSumoAnkengDay(ANKENG_DAY, { ledger: fake, load }));
  assert.equal(reads, 0);
});

test("v09 sumo-ankeng objective is the T15 combination: 0.5 x mean over stations of (speed MAE / 5 + flow WAPE / 0.15), null term = 10", () => {
  const pooled = { "merge-section": { speed_mae_kph: 10, flow_wape: 0.3 }, downstream: { speed_mae_kph: 5, flow_wape: 0.15 } };
  // merge: 2 + 2 = 4; downstream: 1 + 1 = 2; mean 3; x 0.5 = 1.5
  assert.ok(Math.abs(ankengObjective(pooled) - 1.5) < 1e-12);
  const withNull = { ...pooled, downstream: { speed_mae_kph: null, flow_wape: 0.15 } }; // downstream: 10 + 1 = 11; mean (4 + 11) / 2; x 0.5 = 3.75
  assert.ok(Math.abs(ankengObjective(withNull) - 3.75) < 1e-12);
  assert.deepEqual(SEEDS, [42, 43, 44]);
  assert.equal(TOP_K, 5);
});

test("v09 sumo-ankeng selects the top five distinct vectors per restart, ties by evaluation order, ignoring failures", () => {
  const x = n => [n, 0];
  const rows = [
    { restart: 1, evaluations: 1, f: 5, x: x(1) }, { restart: 1, evaluations: 2, f: 3, x: x(2) }, { restart: 1, evaluations: 3, f: 3, x: x(3) },
    { restart: 1, evaluations: 4, f: 3, x: x(2) }, // same vector as evaluation 2: not a new candidate
    { restart: 1, evaluations: 5, f: null, x: x(9) }, { restart: 1, evaluations: 6, f: 4, x: x(4) }, { restart: 1, evaluations: 7, f: 6, x: x(5) },
    { restart: 1, evaluations: 8, f: 7, x: x(6) }, { restart: 1, evaluations: 9, f: 1, x: x(7) },
    { restart: 2, evaluations: 1, f: 2, x: x(1) }, { restart: 3, evaluations: 1, f: 9, x: x(1) },
  ];
  const picked = selectCandidates(rows);
  const first = picked.filter(c => c.restart === 1);
  assert.deepEqual(first.map(c => c.evaluations), [9, 2, 3, 6, 1]); // f 1, 3 (eval 2), 3 (eval 3), 4, 5
  assert.deepEqual(first.map(c => c.key), [1, 2, 3, 4, 5].map(n => `restart-1-rank-${n}`));
  assert.equal(picked.length, 5 + 1 + 1);
});

test("v09 sumo-ankeng: the committed evaluation log gives 15 candidates with the T14 restart bests first", () => {
  const log = readEvaluationLog(new URL("./results/sumo-calibration-evaluations.jsonl.gz", import.meta.url).pathname);
  const picked = selectCandidates(log);
  assert.equal(picked.length, 15);
  const calibration = JSON.parse(readFileSync(new URL("./results/sumo-calibration.json", import.meta.url), "utf8"));
  for (const restart of [1, 2, 3]) assert.equal(picked.find(c => c.restart === restart && c.rank === 1).amit_f, calibration.restarts[restart - 1].search_objective);
  const jobs = jobsFor(picked, "primary");
  assert.equal(jobs.length, 16);
  assert.equal(jobs[0].key, "reference");
  assert.equal(jobsFor(picked, "full-vtype").length, 15);
});

test("v09 sumo-ankeng vType overrides: reference writes jmStoplineGap 0 only; primary skips startupDelay and the candidate jmStoplineGap", () => {
  assert.deepEqual(vtypeOverrides(null), { all: { jmStoplineGap: "0" } });
  const x = [1.1, 2.2, 3.3, 1.4, 0.3, 1.5, 1.9, 0.9, 1.9, 4.0, 2.0, 0.6, 2.5, 0.5];
  const primary = vtypeOverrides(x);
  assert.deepEqual(primary.car, { tau: "1.1", accel: "2.2", decel: "3.3", minGap: "1.4", sigma: "0.3" });
  assert.deepEqual(primary.all, { jmStoplineGap: "0" });
  assert.equal(primary.motorcycle, undefined); // Ankeng has no motorcycles
  const full = vtypeOverrides(x, "full-vtype");
  assert.deepEqual(full.car, { tau: "1.1", accel: "2.2", decel: "3.3", minGap: "1.4", sigma: "0.3", startupDelay: "1.5", jmStoplineGap: "1.9" });
  assert.throws(() => vtypeOverrides(x, "other"), /unknown setting/);
  assert.throws(() => vtypeOverrides([1, 2]), /needs 14 values/);
});

test("v09 sumo-ankeng turns a SUMO series into sim-vd bins that scoreWindow pools like the Junction line", () => {
  const lane = (volume, speed_kph) => ({ id: "l", lane_id: "l", volume, speed_kph });
  const field = Array.from({ length: 16 }, (_, i) => ({ label_utc: `m${i}`, detectors: [{ id: "downstream", lanes: [lane(20, 90)] }, { id: "merge-section", lanes: [lane(30, 60)] }] }));
  const series = [4, 5].flatMap(m => [
    { minute_index: 10 + m, label_utc: `m${10 + m}`, detector_id: "merge-section", simulated: { volume: 24 + 9 * (m - 4), speed_kph: m === 4 ? 50 : 63 } },
    { minute_index: 10 + m, label_utc: `m${10 + m}`, detector_id: "downstream", simulated: { volume: m === 4 ? 30 : 0, speed_kph: m === 4 ? 79.2 : null } }]);
  const bins = seriesToBins(series.reverse(), 10);
  assert.deepEqual(bins.map(b => b.minute_index), [4, 5]);
  const score = scoreWindow(bins, field, 10);
  assert.ok(Math.abs(score["merge-section"].flow_wape - 0.15) < 1e-12); // (6 + 3) / 60
  assert.ok(Math.abs(score["merge-section"].speed_mae_kph - 6.5) < 1e-12);
  assert.equal(score.downstream.paired_speed_minutes, 1); // the empty minute has no speed
  assert.ok(Math.abs(score.downstream.flow_wape - 0.75) < 1e-12); // (|30 - 20| + |0 - 20|) / 40
  assert.equal(poolWindows([score, score])["merge-section"].paired_flow_minutes, 4);
});

test("v09 sumo-ankeng summarises per job: mean and min over seeds, a failed seed is +Infinity", () => {
  const row = (key, seed, objective, failed = false) => ({ key: `${key}-seed-${seed}`, seed, restart: 1, rank: 1, amit_f: 8, objective, failed });
  const rows = [row("a", 42, 3), row("a", 43, 1), row("a", 44, 2), row("b", 42, 1), row("b", 43, null, true), row("b", 44, 2)];
  const [a, b] = summariseRows(rows);
  assert.equal(a.objective_mean, 2);
  assert.equal(a.objective_min, 1);
  assert.equal(b.objective_mean, "+Infinity");
  assert.equal(b.objective_min, 1);
  assert.deepEqual(b.objective_per_seed, [1, "+Infinity", 2]);
});
