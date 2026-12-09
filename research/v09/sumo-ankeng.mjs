// v0.9 Task 14b: the SUMO side of the Ankeng re-score. The same scoring definition as the Junction re-score of Task 15
// (research/v09/closed-loop-ankeng.mjs on branch v09-t15; the constants below are copied from closed-loop-fit.mjs there), on the
// Ankeng calibration day only. Registered before any run: docs/superpowers/research/2026-12-09-v09-rules-register.md, "T14b 登記".
//
// Data gate: the day is read only through parity/ankeng-run-cpp.mjs loadAnkengDay (v2 ledger merged view, purpose `fit`, every file
// rehashed); an id other than ANKENG_DAY is refused here before the loader is called. No record holds a data fragment: parameters,
// aggregate scores and run accounting only. SUMO is a black box (research/ankeng-sumo.py runs the installed binaries).
//
// Usage (repository root, Node 24, SUMO environment active, under the heavy lock and thermal-run):
//   node research/v09/sumo-ankeng.mjs run --out FILE [--setting primary|full-vtype] [--max-seconds S]   (resumable; exit 3 = not finished)
//   node research/v09/sumo-ankeng.mjs table --in FILE
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

import { ANKENG_STATIONS, ankengModel, ankengScenarios, loadAnkengDay, poolWindows, scoreWindow } from "../../parity/ankeng-run-cpp.mjs";
import { loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { COLUMNS, variantOf } from "./sumo-calibrate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");

// ---- constants copied from the T15 re-score (closed-loop-fit.mjs, v09-t15) ------------------------------------------------------------
export const ANKENG_DAY = "ankeng-2025-04-14"; // the Ankeng calibration day
/** The three replacement holdout days of the v2 ledger (K-514), opened once by T23 under `score_holdout`; the contaminated days and the unpromoted alternates stay refused. */
export const REPLACEMENT_HOLDOUT_DAYS = Object.freeze(["ankeng-2025-05-21", "ankeng-2025-05-22", "ankeng-2025-05-26"]);
/** The only days this runner may load, each with the one purpose it is allowed for (T16b: the two development days of confirmation round 1, purpose `develop`; T23: the replacement holdout days, `score_holdout`). */
export const DAY_PURPOSES = Object.freeze({ [ANKENG_DAY]: "fit", "ankeng-2025-04-21": "develop", "ankeng-2025-04-28": "develop",
  ...Object.fromEntries(REPLACEMENT_HOLDOUT_DAYS.map(id => [id, "score_holdout"])) });
export const SEEDS = Object.freeze([42, 43, 44]);
export const TOP_K = 5;
export const NULL_TERM_PENALTY = 10;
export const ANKENG_WEIGHT = 0.5;
export const ANKENG_TERMS = Object.freeze([{ key: "speed_mae_kph", threshold: 5 }, { key: "flow_wape", threshold: 0.15 }]);
export const RESTARTS = Object.freeze([1, 2, 3]);
export const WARMUP_MINUTES = 4; // ankeng-sumo.py --warmup-minutes default, ANKENG_WARMUP_MINUTES of parity/ankeng-run-cpp.mjs
export const SETTINGS = Object.freeze(["primary", "full-vtype"]);

const finite = v => typeof v === "number" && Number.isFinite(v);

/** Pure. The registered Ankeng combination of a pooled station score (the same formula as T15 ankengObjective). */
export function ankengObjective(pooled) {
  const perStation = ANKENG_STATIONS.map(id => ANKENG_TERMS.reduce((s, { key, threshold }) => s + (finite(pooled[id][key]) ? pooled[id][key] / threshold : NULL_TERM_PENALTY), 0));
  return ANKENG_WEIGHT * perStation.reduce((s, v) => s + v, 0) / perStation.length;
}

/**
 * The data gate: only the registered calibration day (purpose `fit`) and the two development days of confirmation round 1 (purpose `develop`),
 * and only through loadAnkengDay (which refuses contaminated, replacement and alternate days again, with the v2 ledger and every file rehashed).
 */
export async function loadSumoAnkengDay(id, { ledger = loadLedgerV2(), root = ROOT, load } = {}) {
  if (typeof id !== "string" || !Object.hasOwn(DAY_PURPOSES, id)) throw new Error(`T14b SUMO Ankeng: only ${Object.keys(DAY_PURPOSES).join(", ")} may be loaded, got ${id}`);
  return loadAnkengDay(id, { ledger, root, purpose: DAY_PURPOSES[id], ...(load ? { load } : {}) });
}

/**
 * Pure. The re-scored candidates from the calibration evaluation log: per restart, rows with a finite objective and a distinct parameter
 * vector (the first evaluation of a vector counts), sorted by objective ascending, ties by evaluation order, first `topK`.
 */
export function selectCandidates(rows, { topK = TOP_K, restarts = RESTARTS } = {}) {
  return restarts.flatMap(restart => {
    const seen = new Set();
    return rows.filter(r => r.restart === restart && finite(r.f)).filter(r => { const key = JSON.stringify(r.x); if (seen.has(key)) return false; seen.add(key); return true; })
      .map((r, order) => ({ r, order })).sort((a, b) => a.r.f - b.r.f || a.order - b.order).slice(0, topK)
      .map(({ r }, rank) => ({ key: `restart-${restart}-rank-${rank + 1}`, restart, rank: rank + 1, amit_f: r.f, evaluations: r.evaluations, x: r.x }));
  });
}

export function readEvaluationLog(path) {
  return gunzipSync(readFileSync(path)).toString("utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
}

/**
 * Pure. The vType overrides written on the Ankeng scene for a candidate (null `x` = the SUMO default reference).
 * `primary`: the car class gets tau, accel, decel, minGap, sigma; startupDelay and jmStoplineGap (the signal-block analogues, inert in the
 * Junction re-score) are not applied; every class keeps jmStoplineGap 0 like the reference. `full-vtype`: the car class gets all seven.
 */
export function vtypeOverrides(x, setting = "primary") {
  if (!SETTINGS.includes(setting)) throw new Error(`unknown setting ${setting}`);
  const overrides = { all: { jmStoplineGap: "0" } };
  if (x === null) return overrides;
  if (!Array.isArray(x) || x.length !== COLUMNS.length) throw new Error(`candidate needs ${COLUMNS.length} values`);
  const car = variantOf(x).vtype.car;
  const keep = setting === "primary" ? ["tau", "accel", "decel", "minGap", "sigma"] : Object.keys(car);
  overrides.car = Object.fromEntries(keep.map(name => [name, car[name]]));
  return overrides;
}

/** Pure. SUMO report series rows -> bins in the sim-vd shape that scoreWindow reads (minute_index relative to the window). */
export function seriesToBins(series, startMinuteIndex) {
  const byMinute = new Map();
  for (const row of series) {
    const minute = row.minute_index - startMinuteIndex;
    if (!byMinute.has(minute)) byMinute.set(minute, { minute_index: minute, detectors: [] });
    byMinute.get(minute).detectors.push({ id: row.detector_id, lanes: [{ id: row.detector_id, lane_id: row.detector_id, volume: row.simulated.volume, speed_kph: row.simulated.speed_kph }] });
  }
  return [...byMinute.values()].sort((a, b) => a.minute_index - b.minute_index);
}

export class Interrupted extends Error {}

function runPython(args, cwd) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn("python", args, { cwd, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.on("error", rejectRun);
    child.on("close", (code, signal) => {
      if (signal) rejectRun(new Interrupted(`ankeng-sumo.py ended by signal ${signal}`));
      else if (code !== 0) rejectRun(new Error(`ankeng-sumo.py exited ${code}: ${stderr.trim().split("\n").slice(-3).join(" | ")}`));
      else resolveRun();
    });
  });
}

/** One window on SUMO: returns { bins, accounting, seconds }. `sceneDir` holds the exported package, `work` is a fresh scratch directory. */
export async function sumoWindow(sceneDir, work, overridesFile, seed) {
  const out = join(work, "sumo");
  await runPython([join(ROOT, "research/ankeng-sumo.py"), sceneDir, out, "--seed", String(seed), "--warmup-minutes", String(WARMUP_MINUTES), "--vtype-overrides", overridesFile], ROOT);
  const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
  const { accounting } = report;
  return { series: report.series, window: report.window, accounting: { requests: accounting.requests, inserted: accounting.inserted, completed: accounting.completed, queued_at_end: accounting.queued_at_end,
    on_road_at_end: accounting.on_road_at_end, teleports: accounting.teleports, collisions: accounting.collisions, emergency_stops: accounting.emergency_stops, emergency_braking: accounting.emergency_braking } };
}

const strip = ({ rows: _rows, ...rest }) => rest;
const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const writeJson = (path, doc) => writeFileSync(path, `${JSON.stringify(doc, null, 1)}\n`);

/** The ordered job list of a setting: the SUMO default reference (primary only; identical in full-vtype) and the 15 candidates. */
export function jobsFor(candidates, setting) {
  return [...(setting === "primary" ? [{ key: "reference", restart: null, rank: null, amit_f: null, evaluations: null, x: null }] : []), ...candidates];
}

async function run(argv) {
  const out = resolve(flag(argv, "--out"));
  const setting = flag(argv, "--setting", "primary");
  const maxSeconds = Number(flag(argv, "--max-seconds", Infinity));
  if (!SETTINGS.includes(setting)) throw new Error(`--setting must be one of ${SETTINGS}`);
  const candidates = selectCandidates(readEvaluationLog(join(HERE, "results/sumo-calibration-evaluations.jsonl.gz")));
  const jobs = jobsFor(candidates, setting);
  const doc = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : { schema: "v09-t14b-sumo-ankeng-rescore-v1", day: ANKENG_DAY, setting, seeds: SEEDS, top_k: TOP_K, warmup_minutes: WARMUP_MINUTES, rows: [] };
  if (doc.setting !== setting) throw new Error(`${out} holds setting ${doc.setting}, not ${setting}`);
  const done = new Set(doc.rows.map(r => r.key));
  const pending = jobs.flatMap(job => SEEDS.map(seed => ({ job, seed, key: `${job.key}-seed-${seed}` }))).filter(p => !done.has(p.key));
  if (!pending.length) { process.stdout.write(`${JSON.stringify({ done: true, rows: doc.rows.length })}\n`); return 0; }
  const t0 = performance.now();
  const day = await loadSumoAnkengDay(ANKENG_DAY);
  const model = await ankengModel(day.inventory, { root: ROOT });
  const scenarios = ankengScenarios(model, day.field, { behaviourLegacy: null });
  const scratchBase = join(ROOT, ".verification/v09/t14b");
  mkdirSync(scratchBase, { recursive: true });
  const scratch = mkdtempSync(join(scratchBase, "run-"));
  try {
    const scenes = [];
    for (const [index, scenario] of scenarios.entries()) {
      const dir = join(scratch, `window-${index}`);
      await writeCorridorPackage(scenario, dir);
      scenes.push({ dir, startIndex: scenario.manifest.generation.window.start_minute_index });
    }
    for (const { job, seed, key } of pending) {
      if ((performance.now() - t0) / 1000 > maxSeconds) { writeJson(out, doc); process.stdout.write(`${JSON.stringify({ done: false, rows: doc.rows.length, of: jobs.length * SEEDS.length })}\n`); return 3; }
      const w0 = performance.now();
      const base = { key, setting, restart: job.restart, rank: job.rank, seed, amit_f: job.amit_f, evaluations: job.evaluations, x: job.x };
      const overridesFile = join(scratch, `overrides-${key}.json`);
      writeFileSync(overridesFile, `${JSON.stringify(vtypeOverrides(job.x, setting))}\n`);
      try {
        const windows = [];
        for (const [index, scene] of scenes.entries()) {
          const work = join(scratch, `work-${key}-${index}`);
          mkdirSync(work);
          try {
            const result = await sumoWindow(scene.dir, work, overridesFile, seed);
            windows.push({ score: scoreWindow(seriesToBins(result.series, scene.startIndex), day.field.bins, scene.startIndex), accounting: result.accounting });
          } finally { rmSync(work, { recursive: true, force: true }); }
        }
        const pooled = poolWindows(windows.map(w => w.score));
        doc.rows.push({ ...base, failed: false, seconds: (performance.now() - w0) / 1000, pooled: Object.fromEntries(Object.entries(pooled).map(([id, s]) => [id, strip(s)])),
          objective: ankengObjective(pooled), accounting: windows.map(w => w.accounting) });
      } catch (error) {
        if (error instanceof Interrupted) { writeJson(out, doc); throw error; } // an interrupted run is not a failed run: nothing is recorded, the chunk is rerun
        doc.rows.push({ ...base, failed: true, seconds: (performance.now() - w0) / 1000, objective: null, objective_is: "+Infinity", error: String(error.message).slice(0, 300) });
      }
      writeJson(out, doc);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  process.stdout.write(`${JSON.stringify({ done: true, rows: doc.rows.length })}\n`);
  return 0;
}

/** Pure. Per job: per-seed rows, mean and min of the combination over the seeds (a failed seed is +Infinity). */
export function summariseRows(rows) {
  const byJob = new Map();
  for (const r of rows) { if (!byJob.has(r.key.replace(/-seed-\d+$/, ""))) byJob.set(r.key.replace(/-seed-\d+$/, ""), []); byJob.get(r.key.replace(/-seed-\d+$/, "")).push(r); }
  return [...byJob].map(([job, list]) => {
    const value = r => (r.failed ? Infinity : r.objective);
    const values = list.map(value);
    const mean = values.reduce((s, v) => s + v, 0) / values.length;
    return { job, restart: list[0].restart, rank: list[0].rank, amit_f: list[0].amit_f, seeds: list.map(r => r.seed), objective_per_seed: values.map(v => (Number.isFinite(v) ? v : "+Infinity")),
      objective_mean: Number.isFinite(mean) ? mean : "+Infinity", objective_min: Number.isFinite(Math.min(...values)) ? Math.min(...values) : "+Infinity" };
  });
}

function table(argv) {
  const doc = JSON.parse(readFileSync(resolve(flag(argv, "--in")), "utf8"));
  const f = (v, d = 3) => (typeof v === "number" ? v.toFixed(d) : String(v));
  const lines = ["| job | amit_f | seed | merge speed MAE | merge flow WAPE | downstream speed MAE | downstream flow WAPE | combination |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"];
  for (const r of doc.rows) lines.push(r.failed ? `| ${r.key} | | ${r.seed} | failed | | | | +Infinity |`
    : `| ${r.key.replace(/-seed-\d+$/, "")} | ${f(r.amit_f)} | ${r.seed} | ${f(r.pooled["merge-section"].speed_mae_kph, 2)} | ${f(r.pooled["merge-section"].flow_wape, 4)} | ${f(r.pooled.downstream.speed_mae_kph, 2)} | ${f(r.pooled.downstream.flow_wape, 4)} | ${f(r.objective)} |`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...argv] = process.argv.slice(2);
  if (command === "run") process.exitCode = await run(argv);
  else if (command === "table") table(argv);
  else { console.error("usage: node research/v09/sumo-ankeng.mjs run|table ... (see the file header)"); process.exitCode = 2; }
}
