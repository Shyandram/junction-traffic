// v0.9 Task 15, stage two: the top candidates of each DE restart re-scored on the Ankeng calibration day 2025-04-14 (not in the DE loop).
// The day is read only through parity/ankeng-run-cpp.mjs loadAnkengDay (v2 ledger merged view, purpose `fit`, every file rehashed).
// Only behaviour_set entries apply on the Ankeng scenario (it has no signal: the setback and start-response blocks have nothing to act on).
// The score is reported, never fed back into the search: per station flow WAPE and speed MAE, and the registered combination
// 0.5 x mean over the two stations of (speed MAE / 5 km/h + flow WAPE / 15%) (K-517 weight 0.5; thresholds of K-532).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";

import { ANKENG_STATIONS, ankengModel, ankengScenarios, loadAnkengDay, poolWindows, runWindowCpp, scoreWindow } from "../../parity/ankeng-run-cpp.mjs";
import { loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { compileV09, exportBehaviourSet } from "./behaviour-quantities.mjs";
import { ANKENG_DAY, ANKENG_TERMS, ANKENG_WEIGHT, NULL_TERM_PENALTY, SEEDS, TOP_K, evaluatedPoints, loadBase, PARAMS } from "./closed-loop-fit.mjs";

const finite = v => typeof v === "number" && Number.isFinite(v);

/** Pure. The registered Ankeng combination of a pooled station score. */
export function ankengObjective(pooled) {
  const perStation = ANKENG_STATIONS.map(id => ANKENG_TERMS.reduce((s, { key, threshold }) => s + (finite(pooled[id][key]) ? pooled[id][key] / threshold : NULL_TERM_PENALTY), 0));
  return ANKENG_WEIGHT * perStation.reduce((s, v) => s + v, 0) / perStation.length;
}

/** The behaviour_set of a candidate x for the Ankeng scenario (no signal blocks). `x` null = parameter set v1 as written. */
export function ankengBehaviourSet(base, x, seed) {
  const entries = structuredClone(base.entries);
  const upsert = entry => {
    const at = entries.findIndex(e => e.quantity === entry.quantity && e.key === entry.key);
    if (at < 0) entries.push(entry); else entries[at] = { ...entries[at], ...entry };
  };
  if (x) {
    const tag = "fit:T15-closed-loop";
    upsert({ engine: "corridor", quantity: "gap", level: "class", key: "motorcycle", median: x[0], sigma: entries.find(e => e.quantity === "gap" && e.key === "motorcycle").sigma, inventory: ["C-04", "N-001"], tag });
    upsert({ engine: "corridor", quantity: "gap", level: "class", key: "car", median: x[1], sigma: 0, inventory: ["C-04", "N-001"], tag });
    upsert({ engine: "corridor", quantity: "headway_s", level: "class", key: "motorcycle", median: x[2], sigma: 0, inventory: ["N-002", "N-003"], tag });
    upsert({ engine: "corridor", quantity: "headway_s", level: "class", key: "car", median: x[3], sigma: 0, inventory: ["N-002", "N-003"], tag });
    upsert({ engine: "corridor", quantity: "acceleration", level: "class", key: "motorcycle", median: x[4], sigma: 0, inventory: ["C-05", "N-001"], tag });
  }
  return exportBehaviourSet(compileV09({ modelVersion: base.modelVersion, entries }), { seed });
}

const strip = ({ rows: _rows, ...rest }) => rest;

export async function ankengCommand(argv) {
  const flag = (name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
  const dir = resolve(flag("--dir"));
  const out = resolve(flag("--out"));
  const root = resolve(flag("--root"));
  const maxSeconds = Number(flag("--max-seconds", Infinity));
  const start = JSON.parse(readFileSync(new URL("./results/direct-start.json", import.meta.url), "utf8"));
  const base = loadBase(start);
  const doc = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : { schema: "v09-t15-ankeng-rescore-v1", day: ANKENG_DAY, seeds: SEEDS, top_k: TOP_K, rows: [] };
  const done = new Set(doc.rows.map(r => r.key));
  const jobs = [{ key: "control", restart: null, rank: null, x: null }];
  for (const restart of [1, 2, 3]) evaluatedPoints(dir, restart).slice(0, TOP_K).forEach((p, rank) => jobs.push({ key: `restart-${restart}-rank-${rank + 1}`, restart, rank: rank + 1, x: p.x, amit_f: p.f }));
  const t0 = performance.now();
  const day = await loadAnkengDay(ANKENG_DAY, { ledger: loadLedgerV2(), root, purpose: "fit" });
  const model = await ankengModel(day.inventory, { root });
  const scenarios = ankengScenarios(model, day.field, { behaviourLegacy: null });
  // The Ankeng scenario has no sampled trait that varies with the seed (no motorcycle): the control gave identical scores for seeds 42, 43, 44
  // (T15 report), so a candidate runs once (seed 42); the control keeps all three as the evidence.
  for (const job of jobs) for (const seed of job.key === "control" ? SEEDS : [SEEDS[0]]) {
    const key = `${job.key}-seed-${seed}`;
    if (done.has(key)) continue;
    if ((performance.now() - t0) / 1000 > maxSeconds) { writeFileSync(out, `${JSON.stringify(doc, null, 1)}\n`); process.stdout.write(`${JSON.stringify({ done: false, rows: doc.rows.length, of: 3 + (jobs.length - 1) })}\n`); return 3; }
    const set = ankengBehaviourSet(base, job.x, seed);
    const windows = [];
    const w0 = performance.now();
    for (const scenario of scenarios) {
      const withSet = { ...scenario, manifest: { ...scenario.manifest, closed_loop: { ...scenario.manifest.closed_loop, behaviour_set: set } } };
      const { start_minute_index: startIndex } = scenario.manifest.generation.window;
      const run = await runWindowCpp(withSet, model);
      windows.push({ score: scoreWindow(run.bins, day.field.bins, startIndex), accounting: run.accounting });
    }
    const pooled = poolWindows(windows.map(w => w.score));
    doc.rows.push({ key, restart: job.restart, rank: job.rank, seed, amit_f: job.amit_f ?? null, x: job.x, seconds: (performance.now() - w0) / 1000,
      pooled: Object.fromEntries(Object.entries(pooled).map(([id, s]) => [id, strip(s)])), objective: ankengObjective(pooled), accounting: windows.map(w => w.accounting) });
    writeFileSync(out, `${JSON.stringify(doc, null, 1)}\n`);
  }
  process.stdout.write(`${JSON.stringify({ done: true, rows: doc.rows.length })}\n`);
  return 0;
}

export { PARAMS };

// node research/v09/closed-loop-ankeng.mjs --dir DE_DIR --root REPO_ROOT --out FILE [--max-seconds S]   (resumable; exit 3 = not finished)
if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) process.exitCode = await ankengCommand(process.argv.slice(2));
