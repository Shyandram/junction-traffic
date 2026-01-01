// AV port P2 Task 8: the T1–T5 verdicts over synthetic record sets, one per verdict branch (plan Task 8 Step 1).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { M4_EXPERIMENT, T2_EXPERIMENT, T5_SLOPE_MAX_MIB_PER_KM, judge, leastSquaresSlope, t6Proposal } from "./judge.mjs";

// A fixed-seed LCG (Numerical Recipes constants), so the "noise" fixtures are the same on every run.
function lcg(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const base = { c154: true, unload: true, trial_seed: null, entry_tick: null, planner: "B-RULE", seed: 1 };
const m4 = (parameters, measurement, extra = {}) => ({ experiment_id: M4_EXPERIMENT, status: "done", error: null,
  parameters: { ...base, ...parameters }, measurement, ...extra });

const timing = (km, backend, rtfs, extra) => m4({ km, backend, mode: "timing" },
  { repeats: rtfs.map((rtf, index) => ({ repeat: index + 1, rtf })) }, extra);
const hash = (km, backend, frames = "f", actions = "a", m4Fields = {}) => m4({ km, backend, mode: "hash" },
  { m4: { frames_sha256: frames, actions_sha256: actions, scenario_sha256: "s", end_reason: "goal_reached", sim_s: 8333.1,
    conservation_violations: 0, ego_window_overrun: 0, ...m4Fields } });
const replay = (km, backend, frames = "f", actions = "a") => m4({ km, backend, mode: "replay" },
  { m4: { frames_sha256: frames, actions_sha256: actions, scenario_sha256: "s" } });

const BOUNDS_KEYS = ["chunks", "sections", "section_info", "loaded_chunks"];
// One rss sample per whole km, 1..100. `sizes(km)` and `heap(km)` give the values; the bounds are the trial's.
function rssSeries({ sizes, heap }) {
  return Array.from({ length: 100 }, (_, at) => {
    const km = at + 1;
    const by_id_bound = 400;
    return { km, rss_mib: 100, heap_used_mib: heap(km), sizes: sizes(km),
      bounds: { ...Object.fromEntries(BOUNDS_KEYS.map(key => [key, 12])), pending_demand: 24, by_id: by_id_bound } };
  });
}
const rss = (unload, series) => m4({ km: 100, backend: "js", mode: "rss", unload }, { m4: { rss_series: series } });

const flatSizes = () => ({ chunks: 10, sections: 10, section_info: 10, loaded_chunks: 10, pending_demand: 20, by_id: 300 });
const control = rss(false, rssSeries({ sizes: flatSizes, heap: km => 50 + 0.2 * km }));

const t2 = (seed, closure, { ego_error = 0.01, flow_wape = { 5: 0.05, 10: 0.02 }, detector_span_complete = true } = {}) => ({
  experiment_id: T2_EXPERIMENT, status: "done", error: null, parameters: { seed, closure },
  measurement: { t2: { ego_error, flow_wape, all_trip_bias: null, detector_span_complete } } });
const t2Runs = (override = () => ({})) => [1, 2, 3, 4, 5].flatMap(seed => [false, true].map(closure => t2(seed, closure, override(seed, closure))));

// A complete passing record set; each test changes one part of it.
function passing() {
  const steady = km => 50 + (km % 2) * 0.001;
  return [
    timing(10, "js", [700, 710, 705, 702, 708]), timing(100, "js", [600, 610, 605, 602, 608]),
    timing(10, "native", [400, 401, 402, 403, 404]), timing(100, "native", [300, 301, 302, 303, 304]),
    ...[10, 100].flatMap(km => ["js", "native"].flatMap(backend =>
      [hash(km, backend), hash(km, backend), hash(km, backend), replay(km, backend)])),
    rss(true, rssSeries({ sizes: flatSizes, heap: steady })), control,
    ...t2Runs(),
  ];
}
const verdictOf = (verdicts, id) => verdicts.find(row => row.id === id);

test("judge gives one verdict per T1–T5, each with a basis and values", () => {
  const verdicts = judge(passing());
  // AV P2 Task 9: T1 and T3 are judged again for B-CAP; the five B-RULE rows come first and carry no planner field.
  assert.deepEqual(verdicts.map(row => [row.id, row.planner ?? null]),
    [["T1", null], ["T2", null], ["T3", null], ["T4", null], ["T5", null], ["T1", "B-CAP"], ["T3", "B-CAP"]]);
  // Without B-CAP records the B-CAP rows are not judged.
  assert.deepEqual(verdicts.slice(5).map(row => row.verdict), ["not_judged", "not_judged"]);
  verdicts.splice(5);
  for (const row of verdicts) {
    assert.ok(["pass", "fail", "not_judged"].includes(row.verdict), row.id);
    assert.equal(typeof row.basis, "string");
    assert.ok(row.values && typeof row.values === "object");
  }
  assert.deepEqual(verdicts.map(row => row.verdict), ["pass", "pass", "pass", "pass", "pass"]);
});

test("T1 passes on the lower 95% CI of the JS rtf, fails below 50, and reports native beside it", () => {
  const verdict = verdictOf(judge(passing()), "T1");
  assert.equal(verdict.verdict, "pass");
  assert.ok(verdict.values.js["100"].ci95_lower < 610 && verdict.values.js["100"].ci95_lower > 590);
  assert.ok(verdict.values.native["10"].mean > 0, "native is reported");
  // A mean above 50 with a wide interval: the lower bound decides.
  const records = passing().filter(row => !(row.parameters.mode === "timing" && row.parameters.km === 100 && row.parameters.backend === "js"));
  records.push(timing(100, "js", [10, 100, 55, 60, 40]));
  const fail = verdictOf(judge(records), "T1");
  assert.equal(fail.verdict, "fail");
  assert.ok(fail.values.js["100"].mean > 50 && fail.values.js["100"].ci95_lower < 50);
  // Native alone below 50 does not decide T1.
  const slowNative = passing().filter(row => !(row.parameters.mode === "timing" && row.parameters.backend === "native"));
  slowNative.push(timing(10, "native", [1, 1, 1, 1, 2]), timing(100, "native", [1, 1, 1, 1, 2]));
  assert.equal(verdictOf(judge(slowNative), "T1").verdict, "pass");
});

test("T1 is not_judged on host_busy (R16), and on a missing distance", () => {
  const records = passing().filter(row => !(row.parameters.mode === "timing" && row.parameters.km === 10 && row.parameters.backend === "js"));
  const busy = timing(10, "js", [700, 710]);
  Object.assign(busy, { status: "failed", error: "host_busy" });
  const verdict = verdictOf(judge([...records, busy]), "T1");
  assert.equal(verdict.verdict, "not_judged");
  assert.match(verdict.basis, /host_busy/);
  assert.equal(verdictOf(judge(records), "T1").verdict, "not_judged");
  // Fewer than 5 repeats is not a judged cell either.
  assert.equal(verdictOf(judge([...records, timing(10, "js", [700, 710, 705])]), "T1").verdict, "not_judged");
});

test("T2 fails when only its first half (T2a, ego error) fails, and names it", () => {
  const records = passing().filter(row => row.experiment_id !== T2_EXPERIMENT);
  records.push(...t2Runs((seed, closure) => (seed === 3 && closure ? { ego_error: 0.08 } : {})));
  const verdict = verdictOf(judge(records), "T2");
  assert.equal(verdict.verdict, "fail");
  assert.match(verdict.basis, /T2a/);
  assert.doesNotMatch(verdict.basis, /T2b/);
  assert.equal(verdict.values.runs.length, 10);
  assert.equal(verdict.values.runs.filter(run => !run.pass_a).length, 1);
  assert.ok(verdict.values.runs.every(run => run.pass_b));
});

test("T2b: a null WAPE (empty or incomplete span) is judged not-pass, never pass (P2-T6a, P2-T6b)", () => {
  const records = passing().filter(row => row.experiment_id !== T2_EXPERIMENT);
  records.push(...t2Runs((seed, closure) => (seed === 1 && !closure ? { flow_wape: { 5: null, 10: 0.01 } } : {})));
  const verdict = verdictOf(judge(records), "T2");
  assert.equal(verdict.verdict, "fail");
  assert.match(verdict.basis, /T2b/);
  const incomplete = passing().filter(row => row.experiment_id !== T2_EXPERIMENT);
  incomplete.push(...t2Runs((seed, closure) => (seed === 2 && closure ? { detector_span_complete: false } : {})));
  assert.equal(verdictOf(judge(incomplete), "T2").verdict, "fail");
  // A missing run (9 of 10) is not judged.
  const short = passing().filter(row => row.experiment_id !== T2_EXPERIMENT);
  short.push(...t2Runs().slice(1));
  assert.equal(verdictOf(judge(short), "T2").verdict, "not_judged");
});

test("T3 fails when one native rerun differs, and reports JS = native without judging it", () => {
  const records = passing();
  const native = records.filter(row => row.parameters.mode === "hash" && row.parameters.km === 100 && row.parameters.backend === "native");
  native[2].measurement.m4.frames_sha256 = "different";
  const verdict = verdictOf(judge(records), "T3");
  assert.equal(verdict.verdict, "fail");
  assert.match(verdict.basis, /100 km native/);
  assert.equal(verdictOf(judge(passing()), "T3").values.js_equals_native["10"], true);
  // JS != native alone does not fail T3.
  const split = passing();
  for (const row of split) if (row.parameters.backend === "native" && ["hash", "replay"].includes(row.parameters.mode)) {
    row.measurement.m4.frames_sha256 = "native-frames";
  }
  const reported = verdictOf(judge(split), "T3");
  assert.equal(reported.verdict, "pass");
  assert.equal(reported.values.js_equals_native["10"], false);
});

test("T3 fails when the replay differs and is not judged without three reruns", () => {
  const records = passing();
  records.find(row => row.parameters.mode === "replay" && row.parameters.km === 10 && row.parameters.backend === "js")
    .measurement.m4.actions_sha256 = "x";
  assert.equal(verdictOf(judge(records), "T3").verdict, "fail");
  const missing = passing();
  missing.splice(missing.findIndex(row => row.parameters.mode === "hash" && row.parameters.backend === "js"), 1);
  assert.equal(verdictOf(judge(missing), "T3").verdict, "not_judged");
});

test("T4 needs goal_reached, sim_s >= 7200, no conservation violation and no overrun on the 100 km runs", () => {
  for (const change of [{ end_reason: "time_limit" }, { sim_s: 7100 }, { conservation_violations: 1 }, { ego_window_overrun: 1 }]) {
    const records = passing();
    Object.assign(records.find(row => row.parameters.mode === "hash" && row.parameters.km === 100).measurement.m4, change);
    assert.equal(verdictOf(judge(records), "T4").verdict, "fail", JSON.stringify(change));
  }
  assert.equal(verdictOf(judge(passing().filter(row => !(row.parameters.mode === "hash" && row.parameters.km === 100))), "T4").verdict,
    "not_judged");
});

test("T5 stationary noise passes", () => {
  const random = lcg(20261130);
  // Counters drawn inside their bounds; after km 20 they reach values above the km 10–20 maximum, still within the bounds.
  const sizes = km => {
    const top = km <= 20 ? 9 : 12;
    const draw = () => 6 + Math.floor(random() * (top - 5));
    return { chunks: draw(), sections: draw(), section_info: draw(), loaded_chunks: draw(),
      pending_demand: 12 + Math.floor(random() * (km <= 20 ? 6 : 13)), by_id: 150 + Math.floor(random() * (km <= 20 ? 100 : 250)) };
  };
  const series = rssSeries({ sizes, heap: () => 50 + (random() - 0.5) * 0.4 });
  const early = series.filter(row => row.km >= 10 && row.km <= 20);
  const late = series.filter(row => row.km > 20);
  assert.ok(Math.max(...late.map(row => row.sizes.by_id)) > Math.max(...early.map(row => row.sizes.by_id)), "fixture: a late sample above the early maximum");
  const records = passing().filter(row => row.parameters.mode !== "rss" || !row.parameters.unload);
  records.push(rss(true, series));
  const verdict = verdictOf(judge(records), "T5");
  assert.equal(verdict.verdict, "pass", verdict.basis);
  assert.ok(Math.abs(verdict.values.heap_slope_mib_per_km) <= T5_SLOPE_MAX_MIB_PER_KM);
});

test("T5 leaking fixture fails", () => {
  // One counter ramps monotonically past its bound.
  const ramp = km => ({ ...flatSizes(), by_id: 300 + 2 * km });
  const records = passing().filter(row => row.parameters.mode !== "rss" || !row.parameters.unload);
  records.push(rss(true, rssSeries({ sizes: ramp, heap: () => 50 })));
  const counter = verdictOf(judge(records), "T5");
  assert.equal(counter.verdict, "fail");
  assert.match(counter.basis, /by_id/);
  // Separately, a heap slope of 0.05 MiB/km with counters in bounds.
  const leak = passing().filter(row => row.parameters.mode !== "rss" || !row.parameters.unload);
  leak.push(rss(true, rssSeries({ sizes: flatSizes, heap: km => 50 + 0.05 * km })));
  const heap = verdictOf(judge(leak), "T5");
  assert.equal(heap.verdict, "fail");
  assert.ok(Math.abs(heap.values.heap_slope_mib_per_km - 0.05) < 1e-9);
});

test("T5 is not_judged (no power) when the unload-off control's slope is under 10x the threshold", () => {
  const records = passing().filter(row => row.parameters.mode !== "rss" || row.parameters.unload);
  records.push(rss(false, rssSeries({ sizes: flatSizes, heap: km => 50 + 0.05 * km })));
  const verdict = verdictOf(judge(records), "T5");
  assert.equal(verdict.verdict, "not_judged");
  assert.match(verdict.basis, /no power/);
  assert.ok(Math.abs(verdict.values.control_slope_mib_per_km - 0.05) < 1e-9);
  // Without the control at all, not judged either.
  assert.equal(verdictOf(judge(passing().filter(row => row.parameters.mode !== "rss" || row.parameters.unload)), "T5").verdict,
    "not_judged");
});

test("dry-run and contrast records never enter a verdict", () => {
  const records = passing().filter(row => !(row.parameters.mode === "hash" && row.parameters.km === 100));
  // A dry run and the C-154-off contrast look like 100 km hash runs but are excluded.
  records.push(hash(100, "js", "f", "a", {}), hash(100, "js"), hash(100, "js"));
  for (const row of records.slice(-3)) row.measurement.dry_run = true;
  records.push(m4({ km: 10, backend: "js", mode: "hash", c154: false, trial_seed: 47, entry_tick: 800 },
    { m4: { frames_sha256: "c", actions_sha256: "c", end_reason: "engine_error", ego_window_overrun: 1 } }));
  const verdicts = judge(records);
  assert.equal(verdictOf(verdicts, "T4").verdict, "not_judged");
  assert.equal(verdictOf(verdicts, "T3").verdict, "not_judged");
});

// AV P2 Task 9 Step 5: B-CAP timing and hash runs rejudge T1 and T3 for B-CAP; the B-RULE verdicts never read them.
test("T1 and T3 for B-CAP read only B-CAP records, and B-CAP records never enter the B-RULE verdicts", () => {
  const asCap = record => ({ ...record, parameters: { ...record.parameters, planner: "B-CAP" } });
  const capRecords = [
    timing(10, "js", [900, 910, 905, 902, 908]), timing(100, "js", [40, 41, 40, 42, 41]),
    timing(10, "native", [800, 801, 802, 803, 804]), timing(100, "native", [30, 31, 32, 33, 34]),
    ...[10, 100].flatMap(km => ["js", "native"].flatMap(backend =>
      [hash(km, backend, "cf", "ca"), hash(km, backend, "cf", "ca"), hash(km, backend, "cf", "ca"), replay(km, backend, "cf", "ca")])),
  ].map(asCap);
  const ruleVerdicts = judge(passing());
  const verdicts = judge([...passing(), ...capRecords]);
  // The B-RULE rows are unchanged by the B-CAP records.
  assert.deepEqual(verdicts.slice(0, 5), ruleVerdicts.slice(0, 5));
  const [t1, t3] = verdicts.slice(5);
  assert.equal(t1.planner, "B-CAP");
  assert.equal(t1.verdict, "fail", "the 100 km B-CAP JS rtf is below 50");
  assert.match(t1.basis, /below 50 at 100 km/);
  assert.ok(t1.values.js["10"].ci95_lower > 890);
  assert.equal(t3.planner, "B-CAP");
  assert.equal(t3.verdict, "pass");
  assert.equal(t3.values.groups["10/js"].reruns[0].frames, "cf");
  // B-RULE records alone leave the B-CAP rows not judged; one differing B-CAP replay fails B-CAP T3 only.
  const broken = capRecords.map(record => record.parameters.mode === "replay" && record.parameters.km === 10 &&
    record.parameters.backend === "js" ? asCap(replay(10, "js", "other", "ca")) : record);
  const after = judge([...passing(), ...broken]);
  assert.equal(after[6].verdict, "fail");
  assert.match(after[6].basis, /10 km js: replay differs/);
  assert.equal(verdictOf(after, "T3").verdict, "pass");
});

test("leastSquaresSlope and the T6 proposal arithmetic", () => {
  assert.equal(leastSquaresSlope([[0, 1], [1, 3], [2, 5]]), 2);
  assert.equal(leastSquaresSlope([[10, 7], [20, 7], [30, 7]]), 0);
  // ⌊0.5 × median(1000 / p50)⌋: the median of 10 rates is the mean of the 5th and 6th.
  const proposal = t6Proposal([0.1, 0.2, 0.25, 0.5, 1, 1, 2, 2.5, 4, 5]);
  assert.equal(proposal.median_steps_per_s, (1000 + 1000) / 2);
  assert.equal(proposal.steps_per_s, 500);
  assert.equal(t6Proposal([0.112, 0.089, 0.5, 0.5, 0.5, 0.5, 0.05, 0.05, 0.05, 0.05]).steps_per_s,
    Math.floor(0.5 * (1000 / 0.112 + 1000 / 0.089) / 2));
  assert.throws(() => t6Proposal([0.1, 0.2]), /10 v0 templates/);
});

test("the judge CLI reads record files (single records and arrays) and writes the verdicts", () => {
  const dir = mkdtempSync(join(tmpdir(), "junction-av-p2-"));
  try {
    const [first, ...rest] = passing();
    writeFileSync(join(dir, "one.json"), JSON.stringify(first));
    writeFileSync(join(dir, "many.json"), JSON.stringify(rest));
    const out = join(dir, "verdicts.json");
    const run = spawnSync(process.execPath, [new URL("./judge.mjs", import.meta.url).pathname, "--out", out, join(dir, "one.json"),
      join(dir, "many.json")], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^T1 pass: /);
    const written = JSON.parse(readFileSync(out, "utf8"));
    assert.deepEqual(written.verdicts, judge(passing()));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Review m1–m3 (Task 8 fix round 1).
test("a record that differs from the default only in c154: false never enters T3 or T4", () => {
  const records = passing();
  records.push(m4({ km: 100, backend: "js", mode: "hash", c154: false },
    { m4: { frames_sha256: "c", actions_sha256: "c", scenario_sha256: "s", end_reason: "engine_error", sim_s: 500,
      conservation_violations: 0, ego_window_overrun: 1 } }));
  const verdicts = judge(records);
  assert.equal(verdictOf(verdicts, "T3").verdict, "pass");
  assert.equal(verdictOf(verdicts, "T4").verdict, "pass");
});

test("T5 is not_judged when the main rss series stops before km 100 (an engine error ends the run early)", () => {
  const records = passing().filter(row => row.parameters.mode !== "rss" || !row.parameters.unload);
  records.push(rss(true, rssSeries({ sizes: flatSizes, heap: () => 50 }).filter(row => row.km <= 50)));
  const verdict = verdictOf(judge(records), "T5");
  assert.equal(verdict.verdict, "not_judged");
  assert.match(verdict.basis, /covers 41 of km 10–100/);
});

test("T4 passes at exactly sim_s 7200 (the bound is inclusive)", () => {
  const records = passing();
  for (const row of records.filter(row => row.parameters.mode === "hash" && row.parameters.km === 100)) row.measurement.m4.sim_s = 7200;
  assert.equal(verdictOf(judge(records), "T4").verdict, "pass");
});
