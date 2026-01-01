// AV port P2, Task 8: the T1–T5 verdicts over the measurement records (plan Task 8 interface; spec §7.3), and the T6 proposal
// arithmetic. judge(records) -> [{ id, verdict: "pass" | "fail" | "not_judged", basis, values }], one row per T1..T5, then
// (AV P2 Task 9 Step 5) T1 and T3 again for B-CAP, as rows with planner: "B-CAP".
//
// Only finished, non-dry-run records of the default configuration enter T1, T3 and T4: planner B-RULE (B-CAP for its own
// rows), dev seed 1, unloading on, C-154 on, the template's own trial seed and entry tick. The C-154-off contrast (ruling
// P2-T5c) and the --route-chunks dry runs never decide a verdict. A missing or failed cell (host_busy included, R16) makes its
// verdict not_judged.
//
//   node port/measure/judge.mjs --out <verdicts.json> <record file>...    (a file may hold one record or an array of records)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

import { summarize } from "../../studio/lab/stats.mjs";

export const M4_EXPERIMENT = "av-port-p2/m4-long-run";
export const T2_EXPERIMENT = "av-port-p2/t2-run";
// Spec §7.3 T1: at least 50x real time for a long run, judged on the lower end of the 95% interval of 5 timing repeats.
export const T1_RTF_MIN = 50;
export const T1_REPEATS = 5;
// R15: T2a ego travel time error <= 5%, T2b every detector's flow WAPE <= 10%, on every one of 5 seeds x {open, closure}.
export const T2A_MAX = 0.05;
export const T2B_MAX = 0.10;
export const T2_RUNS = 10;
export const T3_RERUNS = 3;
// T4: the 100 km run lasts at least 2 h of simulated time (spec §7.3).
export const T4_MIN_SIM_S = 7200;
// T5 (ii): the post-GC heap slope over km 10–100 (assumed: 0.01 MiB/km), and the power check on the unload-off control.
export const T5_SLOPE_MAX_MIB_PER_KM = 0.01;
export const T5_POWER_FACTOR = 10;
export const T5_KM_FROM = 10;
export const T5_KM_TO = 100;
// T6 proposal (plan Task 8 Step 5): per-core single-env L0 steps/s >= floor(T6_FACTOR x median over the 10 v0 templates of
// 1000 / JS per-step p50 ms). The factor leaves room for training-profile overhead (assumed).
export const T6_FACTOR = 0.5;
export const T6_TEMPLATES = 10;

const isDone = record => record?.status === "done" && !record.measurement?.dry_run;
// The planner of the Task 8 verdicts, and the one Task 9 rejudges T1 and T3 for.
export const PLANNER = "B-RULE";
export const CAP_PLANNER = "B-CAP";
const isDefault = (record, planner = PLANNER) => {
  const p = record.parameters ?? {};
  return p.planner === planner && p.seed === 1 && p.unload === true && p.c154 === true && p.trial_seed === null &&
    p.entry_tick === null;
};
const m4Records = records => records.filter(record => record?.experiment_id === M4_EXPERIMENT && !record.measurement?.dry_run);
const cellRecords = (records, { mode, km, backend, unload = true, planner = PLANNER }) => m4Records(records).filter(record => {
  const p = record.parameters ?? {};
  return p.mode === mode && p.km === km && p.backend === backend &&
    (unload ? isDefault(record, planner) : p.planner === PLANNER && p.seed === 1 && p.unload === false && p.c154 === true &&
      p.trial_seed === null && p.entry_tick === null);
});
const failedReason = record => `${record.run_id ?? record.parameters?.mode} ${record.status}${record.error ? ` (${record.error})` : ""}`;

// Least-squares slope of y on x over [[x, y], ...].
export function leastSquaresSlope(points) {
  const n = points.length;
  if (n < 2) return null;
  const mx = points.reduce((sum, [x]) => sum + x, 0) / n;
  const my = points.reduce((sum, [, y]) => sum + y, 0) / n;
  let sxy = 0, sxx = 0;
  for (const [x, y] of points) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
  }
  return sxx === 0 ? null : sxy / sxx;
}

function rtfSummary(record) {
  const rtfs = (record.measurement?.repeats ?? []).map(row => row.rtf).filter(Number.isFinite);
  const stats = summarize(rtfs);
  // summarize() gives no interval for identical values; the lower end is then the value itself.
  const lower = stats.ci95 ? stats.ci95[0] : stats.n >= 2 && stats.sd === 0 ? stats.mean : null;
  return { n: stats.n, mean: stats.mean, sd: stats.sd, ci95: stats.ci95, ci95_lower: lower, rtf: rtfs };
}

function judgeT1(records, planner = PLANNER) {
  const values = { js: {}, native: {} };
  const missing = [];
  for (const backend of ["js", "native"]) {
    for (const km of [10, 100]) {
      const cell = cellRecords(records, { mode: "timing", km, backend, planner });
      const done = cell.filter(isDone);
      if (done.length === 1) values[backend][km] = rtfSummary(done[0]);
      else if (backend === "js") {
        missing.push(cell.length ? `${km} km JS: ${cell.map(failedReason).join(", ")}` : `${km} km JS: no timing record`);
      }
      if (backend === "native" && done.length !== 1) values.native[km] = null;
    }
  }
  if (missing.length) return { id: "T1", verdict: "not_judged", basis: `missing or failed timing cells: ${missing.join("; ")}`, values };
  const short = [10, 100].filter(km => values.js[km].n < T1_REPEATS || values.js[km].ci95_lower === null);
  if (short.length) {
    return { id: "T1", verdict: "not_judged", basis: `fewer than ${T1_REPEATS} kept repeats at ${short.join(", ")} km (JS)`, values };
  }
  const below = [10, 100].filter(km => values.js[km].ci95_lower < T1_RTF_MIN);
  const describe = km => `${km} km ${values.js[km].ci95_lower.toFixed(1)}`;
  return { id: "T1", verdict: below.length ? "fail" : "pass",
    basis: `lower 95% CI of JS rtf over ${T1_REPEATS} repeats: ${[10, 100].map(describe).join(", ")} ` +
      `(${below.length ? `below ${T1_RTF_MIN} at ${below.join(", ")} km` : `both >= ${T1_RTF_MIN}`}); native reported, not judged`,
    values };
}

function judgeT2(records) {
  const rows = records.filter(record => record?.experiment_id === T2_EXPERIMENT && !record.measurement?.dry_run);
  const done = rows.filter(isDone);
  const key = record => `${record.parameters.seed}/${record.parameters.closure ? "closure" : "open"}`;
  const keys = new Set(done.map(key));
  const want = [1, 2, 3, 4, 5].flatMap(seed => [`${seed}/open`, `${seed}/closure`]);
  const runs = done.map(record => {
    const t2 = record.measurement.t2;
    const wapes = Object.values(t2.flow_wape ?? {});
    // P2-T6a / P2-T6b: a null or missing WAPE (empty sample, incomplete span) is not-pass, never pass.
    const passB = t2.detector_span_complete === true && wapes.length > 0 &&
      wapes.every(value => typeof value === "number" && Number.isFinite(value) && value <= T2B_MAX);
    const passA = typeof t2.ego_error === "number" && Number.isFinite(t2.ego_error) && t2.ego_error <= T2A_MAX;
    const finite = wapes.filter(Number.isFinite);
    return { seed: record.parameters.seed, closure: record.parameters.closure, ego_error: t2.ego_error ?? null,
      flow_wape: t2.flow_wape ?? null, max_wape: finite.length ? Math.max(...finite) : null,
      null_wapes: wapes.length - finite.length, detector_span_complete: t2.detector_span_complete ?? null,
      all_trip_bias: t2.all_trip_bias ?? null, pass_a: passA, pass_b: passB };
  });
  const values = { runs, scope: "unload: false, preload: true (R15); does not transfer to the unloading configuration" };
  const absent = want.filter(name => !keys.has(name));
  if (absent.length || done.length !== T2_RUNS) {
    return { id: "T2", verdict: "not_judged", basis: `T2 needs ${T2_RUNS} finished runs (seeds 1–5 x open, closure); missing ` +
      `${absent.join(", ") || "none"}${rows.length > done.length ? `; failed: ${rows.filter(row => !isDone(row)).map(failedReason).join(", ")}` : ""}`,
    values };
  }
  const name = run => `seed ${run.seed} ${run.closure ? "closure" : "open"}`;
  const failA = runs.filter(run => !run.pass_a), failB = runs.filter(run => !run.pass_b);
  const parts = [];
  if (failA.length) parts.push(`T2a (ego error <= ${T2A_MAX}) failed on ${failA.map(name).join(", ")}`);
  if (failB.length) parts.push(`T2b (every detector WAPE <= ${T2B_MAX}, null = not-pass) failed on ${failB.map(name).join(", ")}`);
  return { id: "T2", verdict: parts.length ? "fail" : "pass",
    basis: parts.length ? parts.join("; ") : `T2a and T2b hold on all ${T2_RUNS} runs`, values };
}

function judgeT3(records, planner = PLANNER) {
  const groups = {}, problems = [], missing = [];
  for (const km of [10, 100]) {
    for (const backend of ["js", "native"]) {
      const label = `${km} km ${backend}`;
      const hashes = cellRecords(records, { mode: "hash", km, backend, planner });
      const replays = cellRecords(records, { mode: "replay", km, backend, planner });
      const doneHashes = hashes.filter(isDone), doneReplays = replays.filter(isDone);
      const pairs = doneHashes.map(record => ({ frames: record.measurement.m4.frames_sha256, actions: record.measurement.m4.actions_sha256 }));
      const replayPairs = doneReplays.map(record => ({ frames: record.measurement.m4.frames_sha256, actions: record.measurement.m4.actions_sha256 }));
      groups[`${km}/${backend}`] = { reruns: pairs, replays: replayPairs };
      if (doneHashes.length < T3_RERUNS || doneReplays.length < 1) {
        missing.push(`${label}: ${doneHashes.length} finished reruns, ${doneReplays.length} replays` +
          `${[...hashes, ...replays].some(row => !isDone(row)) ? ` (${[...hashes, ...replays].filter(row => !isDone(row)).map(failedReason).join(", ")})` : ""}`);
        continue;
      }
      const [first] = pairs;
      if (!pairs.every(pair => pair.frames === first.frames && pair.actions === first.actions)) problems.push(`${label}: reruns differ`);
      if (!replayPairs.every(pair => pair.frames === first.frames && pair.actions === first.actions)) problems.push(`${label}: replay differs`);
    }
  }
  const jsEqualsNative = Object.fromEntries([10, 100].map(km => {
    const js = groups[`${km}/js`]?.reruns[0], native = groups[`${km}/native`]?.reruns[0];
    return [km, js && native ? js.frames === native.frames && js.actions === native.actions : null];
  }));
  const values = { groups, js_equals_native: jsEqualsNative, js_equals_native_note: "reported, not judged (§5.8 per backend)" };
  if (missing.length) return { id: "T3", verdict: "not_judged", basis: `missing cells: ${missing.join("; ")}`, values };
  return { id: "T3", verdict: problems.length ? "fail" : "pass",
    basis: problems.length ? problems.join("; ") : `at least ${T3_RERUNS} fresh-process runs and a replay agree per distance and backend`,
    values };
}

function judgeT4(records) {
  const runs = ["js", "native"].flatMap(backend => cellRecords(records, { mode: "hash", km: 100, backend }));
  const done = runs.filter(isDone);
  const values = { runs: done.map(record => {
    const m = record.measurement.m4;
    return { run_id: record.run_id ?? null, backend: record.parameters.backend, end_reason: m.end_reason, sim_s: m.sim_s,
      conservation_violations: m.conservation_violations, ego_window_overrun: m.ego_window_overrun };
  }) };
  if (!done.length) {
    return { id: "T4", verdict: "not_judged", basis: `no finished 100 km hash run${runs.length ? ` (${runs.map(failedReason).join(", ")})` : ""}`,
      values };
  }
  const bad = values.runs.filter(run => !(run.end_reason === "goal_reached" && run.sim_s >= T4_MIN_SIM_S &&
    run.conservation_violations === 0 && run.ego_window_overrun === 0));
  return { id: "T4", verdict: bad.length ? "fail" : "pass",
    basis: bad.length ? `failed on ${bad.map(run => `${run.run_id ?? run.backend}: ${run.end_reason}, sim_s ${run.sim_s}, ` +
      `conservation ${run.conservation_violations}, overrun ${run.ego_window_overrun}`).join("; ")}`
      : `${done.length} 100 km run(s) end goal_reached with sim_s >= ${T4_MIN_SIM_S}, no conservation violation, no overrun`,
    values };
}

const inSpan = row => row.km >= T5_KM_FROM && row.km <= T5_KM_TO;
const heapSlope = series => leastSquaresSlope(series.filter(inSpan).map(row => [row.km, row.heap_used_mib]));

function judgeT5(records) {
  const [main] = cellRecords(records, { mode: "rss", km: 100, backend: "js" }).filter(isDone);
  const [control] = cellRecords(records, { mode: "rss", km: 100, backend: "js", unload: false }).filter(isDone);
  const values = { threshold_mib_per_km: T5_SLOPE_MAX_MIB_PER_KM, power_needed_mib_per_km: T5_POWER_FACTOR * T5_SLOPE_MAX_MIB_PER_KM };
  if (!main || !control) {
    return { id: "T5", verdict: "not_judged", basis: `missing ${[!main && "the 100 km rss run", !control && "the unload-off control"]
      .filter(Boolean).join(" and ")}`, values };
  }
  const series = main.measurement.m4.rss_series.filter(inSpan);
  const kms = new Set(series.map(row => row.km));
  const expected = T5_KM_TO - T5_KM_FROM + 1;
  if (kms.size !== expected) {
    return { id: "T5", verdict: "not_judged", basis: `the rss series covers ${kms.size} of km ${T5_KM_FROM}–${T5_KM_TO}`, values };
  }
  // (i) structural bounds, each sample against the bound stored beside it.
  const violations = [];
  for (const row of series) {
    for (const [key, bound] of Object.entries(row.bounds)) {
      if (!(row.sizes[key] <= bound)) violations.push({ km: row.km, key, size: row.sizes[key], bound });
    }
  }
  values.bound_violations = violations.length;
  values.first_violations = violations.slice(0, 10);
  values.max_sizes = Object.fromEntries(Object.keys(series[0].sizes).map(key => [key, Math.max(...series.map(row => row.sizes[key]))]));
  values.heap_slope_mib_per_km = heapSlope(main.measurement.m4.rss_series);
  values.rss_slope_mib_per_km = leastSquaresSlope(series.map(row => [row.km, row.rss_mib]));
  values.control_slope_mib_per_km = heapSlope(control.measurement.m4.rss_series);
  if (violations.length) {
    const keys = [...new Set(violations.map(row => row.key))];
    return { id: "T5", verdict: "fail", basis: `(i) ${violations.length} samples over their bound (${keys.join(", ")}; first at km ` +
      `${violations[0].km}: ${violations[0].key} ${violations[0].size} > ${violations[0].bound})`, values };
  }
  const power = values.control_slope_mib_per_km;
  if (!(power >= T5_POWER_FACTOR * T5_SLOPE_MAX_MIB_PER_KM)) {
    return { id: "T5", verdict: "not_judged", basis: `no power: the unload-off control's heap slope ${power} MiB/km is under ` +
      `${T5_POWER_FACTOR} x ${T5_SLOPE_MAX_MIB_PER_KM}; (i) holds`, values };
  }
  const slope = values.heap_slope_mib_per_km;
  return { id: "T5", verdict: slope <= T5_SLOPE_MAX_MIB_PER_KM ? "pass" : "fail",
    basis: `(i) every km ${T5_KM_FROM}–${T5_KM_TO} sample within its bound; (ii) heap slope ${slope} MiB/km ` +
      `${slope <= T5_SLOPE_MAX_MIB_PER_KM ? "<=" : ">"} ${T5_SLOPE_MAX_MIB_PER_KM}; control ${power} MiB/km`, values };
}

export function judge(records) {
  const list = Array.isArray(records) ? records : [];
  const forCap = row => ({ ...row, planner: CAP_PLANNER });
  return [judgeT1(list), judgeT2(list), judgeT3(list), judgeT4(list), judgeT5(list),
    forCap(judgeT1(list, CAP_PLANNER)), forCap(judgeT3(list, CAP_PLANNER))];
}

// The T6 proposal (plan Task 8 Step 5): p50s are the 10 v0 templates' JS per-step p50 in ms (port/README.md footprint table).
export function t6Proposal(p50s) {
  if (!Array.isArray(p50s) || p50s.length !== T6_TEMPLATES || !p50s.every(value => Number.isFinite(value) && value > 0)) {
    throw new Error(`t6Proposal needs the 10 v0 templates' JS per-step p50 (ms), got ${JSON.stringify(p50s)}`);
  }
  const rates = p50s.map(ms => 1000 / ms).sort((a, b) => a - b);
  const median = (rates[T6_TEMPLATES / 2 - 1] + rates[T6_TEMPLATES / 2]) / 2;
  return { rates_steps_per_s: rates, median_steps_per_s: median, factor: T6_FACTOR, steps_per_s: Math.floor(T6_FACTOR * median) };
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ options: { out: { type: "string" } }, allowPositionals: true });
  try {
    const records = positionals.flatMap(file => [JSON.parse(readFileSync(file, "utf8"))].flat());
    const verdicts = judge(records);
    const text = `${JSON.stringify({ files: positionals, verdicts }, null, 2)}\n`;
    if (values.out) {
      mkdirSync(dirname(resolve(values.out)), { recursive: true });
      writeFileSync(values.out, text);
    }
    process.stdout.write(`${verdicts.map(row => `${row.id}${row.planner ? ` (${row.planner})` : ""} ${row.verdict}: ${row.basis}`).join("\n")}\n`);
  } catch (error) {
    process.stderr.write(`${error.stack ?? error.message}\n`);
    process.exitCode = 1;
  }
}
