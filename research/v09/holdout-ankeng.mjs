// v0.9 Task 23: the Ankeng replacement holdout days (report-only; no K-520 label, user decision 2026-12-09 and the controller ruling after T22). Registered
// before any holdout row was read ("T23 登記"). The setting is the one of T16b-9 and T14b, byte for byte: scenario `ankengScenarios(model, field, { behaviourLegacy: null })`
// (variant capacity-fixed-14, no tunnel speed cap); Junction frozen = `ankengBehaviourSet(base, x_junction, 42)`, seed 42; SUMO frozen = `vtypeOverrides(x_sumo, "primary")`,
// seeds 42-44; SUMO default = `vtypeOverrides(null)`, seeds 42-44. A day that cannot build a scene is `insufficient_data`; nothing is substituted (K-514).
//
//   node research/v09/holdout-run.mjs ankeng-run --engine junction|sumo|sumo-default --out FILE [--days ID,..] [--max-seconds S] [--dir-layout flat|raw] [--purpose P]
//   node research/v09/holdout-run.mjs ankeng-analyse --in FILE,FILE,.. --out FILE
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

import { ankengModel, ankengScenarios, loadAnkengDay, poolWindows, runWindowCpp, scoreWindow } from "../../parity/ankeng-run-cpp.mjs";
import { loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { ROOT } from "../../parity/ledger.mjs";
import { loadLockedProtocol, requireDelta } from "../../parity/protocol.mjs";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { loadFreewayVdStudy } from "../freeway-vd-input.mjs";
import { ankengBehaviourSet, ankengObjective } from "./closed-loop-ankeng.mjs";
import { loadBase } from "./closed-loop-fit.mjs";
import { loadFrozen } from "./frozen-params.mjs";
import { REPLACEMENT_HOLDOUT_DAYS, Interrupted, loadSumoAnkengDay, seriesToBins, sumoWindow, vtypeOverrides } from "./sumo-ankeng.mjs";

export const ANKENG_ENGINES = Object.freeze(["junction", "sumo", "sumo-default"]);
export const ANKENG_SUMO_SEEDS = Object.freeze([42, 43, 44]); // T16b-9
export const ANKENG_JUNCTION_SEED = 42; // T15: the Ankeng scene has no seed-dependent trait
const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const writeJson = (path, doc) => writeFileSync(path, `${JSON.stringify(doc, null, 1)}\n`);
const strip = ({ rows: _rows, ...rest }) => rest;

/**
 * The loader of a replacement day: the day directory holds study.json and `raw/` (VD_0000.xml.gz is the detector inventory, the VDLive snapshots are
 * gzip XML), unlike the development days (flat, VD.xml). `loadFreewayVdStudy` reads .xml and .xml.gz and skips the inventory path.
 */
export const replacementPaths = dir => ({ inventory: join(dir, "raw", "VD_0000.xml.gz"), snapshots: join(dir, "raw") });
export const replacementLoad = (studyPath, _inventoryPath, dir, load = loadFreewayVdStudy) => load(studyPath, replacementPaths(dir).inventory, replacementPaths(dir).snapshots);

/** Weekday name of a day id (the ids end in YYYY-MM-DD). */
export const weekdayOf = id => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${id.slice(-10)}T00:00:00Z`).getUTCDay()];

export async function ankengRunCommand(argv) {
  const engine = flag(argv, "--engine");
  if (!ANKENG_ENGINES.includes(engine)) throw new Error(`--engine must be one of ${ANKENG_ENGINES}`);
  const out = resolve(flag(argv, "--out"));
  const maxSeconds = Number(flag(argv, "--max-seconds", Infinity));
  const days = (flag(argv, "--days") ?? REPLACEMENT_HOLDOUT_DAYS.join(",")).split(",");
  const load = flag(argv, "--dir-layout", "raw") === "raw" ? replacementLoad : undefined;
  const frozen = loadFrozen();
  const doc = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : { schema: "v09-t23-ankeng-rows-v1", rows: [] };
  const done = new Set(doc.rows.map(r => r.key));
  const seeds = engine === "junction" ? [ANKENG_JUNCTION_SEED] : ANKENG_SUMO_SEEDS;
  const t0 = performance.now();
  const start = JSON.parse(readFileSync(new URL("./results/direct-start.json", import.meta.url), "utf8"));
  const base = engine === "junction" ? loadBase(start) : null;
  const ledger = loadLedgerV2();
  for (const dayId of days) {
    if (seeds.every(seed => done.has(`${engine}-${dayId}-seed-${seed}`)) || done.has(`${engine}-${dayId}-not-scorable`)) continue;
    // The gate: v2 ledger, the day's own purpose from the allow-list (score_holdout), every file rehashed. A refusal throws (gate error, not "not scorable").
    const day = await loadSumoAnkengDay(dayId, { ledger, root: ROOT, ...(load ? { load } : {}) });
    let model;
    let scenarios;
    try {
      model = await ankengModel(day.inventory, { root: ROOT });
      scenarios = ankengScenarios(model, day.field, { behaviourLegacy: null });
      if (!scenarios.length) throw new Error("the model builds no evaluation window for this day");
    } catch (error) {
      doc.rows.push({ key: `${engine}-${dayId}-not-scorable`, engine, day: dayId, role: day.role, not_scorable: true, error: String(error.message).slice(0, 300) });
      writeJson(out, doc);
      continue;
    }
    let scratch = null;
    const scenes = [];
    let overridesFile = null;
    try {
      if (engine !== "junction") {
        const scratchBase = join(ROOT, ".verification/v09/t23");
        mkdirSync(scratchBase, { recursive: true });
        scratch = mkdtempSync(join(scratchBase, "ankeng-"));
        for (const [index, scenario] of scenarios.entries()) {
          const dir = join(scratch, `window-${index}`);
          await writeCorridorPackage(scenario, dir);
          scenes.push({ dir, startIndex: scenario.manifest.generation.window.start_minute_index });
        }
        overridesFile = join(scratch, "overrides.json");
        writeFileSync(overridesFile, `${JSON.stringify(vtypeOverrides(engine === "sumo" ? frozen.sumo.x : null, "primary"))}\n`);
      }
      for (const seed of seeds) {
        const key = `${engine}-${dayId}-seed-${seed}`;
        if (done.has(key)) continue;
        if ((performance.now() - t0) / 1000 > maxSeconds) { writeJson(out, doc); process.stdout.write(`${JSON.stringify({ done: false, rows: doc.rows.length })}\n`); return 3; }
        const w0 = performance.now();
        const windows = [];
        try {
          if (engine === "junction") {
            const set = ankengBehaviourSet(base, frozen.junction.x, seed);
            for (const scenario of scenarios) {
              const withSet = { ...scenario, manifest: { ...scenario.manifest, closed_loop: { ...scenario.manifest.closed_loop, behaviour_set: set } } };
              const { start_minute_index: startIndex } = scenario.manifest.generation.window;
              const run = await runWindowCpp(withSet, model);
              windows.push({ score: scoreWindow(run.bins, day.field.bins, startIndex), accounting: run.accounting, frames_sha256: run.frames_sha256 });
            }
          } else {
            for (const [index, scene] of scenes.entries()) {
              const work = join(scratch, `work-${seed}-${index}`);
              mkdirSync(work);
              try {
                const result = await sumoWindow(scene.dir, work, overridesFile, seed);
                windows.push({ score: scoreWindow(seriesToBins(result.series, scene.startIndex), day.field.bins, scene.startIndex), accounting: result.accounting });
              } finally { rmSync(work, { recursive: true, force: true }); }
            }
          }
          const pooled = poolWindows(windows.map(w => w.score));
          doc.rows.push({ key, engine, day: dayId, role: day.role, seed, failed: false, seconds: (performance.now() - w0) / 1000, windows: windows.length,
            pooled: Object.fromEntries(Object.entries(pooled).map(([id, s]) => [id, strip(s)])), objective: ankengObjective(pooled), accounting: windows.map(w => w.accounting),
            ...(engine === "junction" ? { frames_sha256: windows.map(w => w.frames_sha256) } : {}) });
        } catch (error) {
          if (error instanceof Interrupted) { writeJson(out, doc); throw error; } // interrupted, not failed: the same command is rerun
          doc.rows.push({ key, engine, day: dayId, role: day.role, seed, failed: true, seconds: (performance.now() - w0) / 1000, objective: null, objective_is: "+Infinity", error: String(error.message).slice(0, 300) });
        }
        writeJson(out, doc);
      }
    } finally {
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
  }
  process.stdout.write(`${JSON.stringify({ done: true, rows: doc.rows.length })}\n`);
  return 0;
}

const finite = v => typeof v === "number" && Number.isFinite(v);
const mean = values => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

/** Pure. Per day and engine: per-seed rows, mean/min of the combination and the station scores averaged over the seeds. */
export function summariseDay(rows, engine, day) {
  const mine = rows.filter(r => r.engine === engine && r.day === day);
  if (mine.some(r => r.not_scorable)) return { status: "insufficient_data (not scorable)", error: mine.find(r => r.not_scorable).error };
  const ok = mine.filter(r => !r.failed);
  if (!mine.length) return { status: "not run" };
  const stations = Object.fromEntries(["merge-section", "downstream"].map(id => {
    const avg = key => mean(ok.map(r => r.pooled[id][key]).filter(finite));
    return [id, { flow_wape: avg("flow_wape"), speed_mae_kph: avg("speed_mae_kph"), simulated_to_field_flow: mean(ok.map(r => r.pooled[id].simulated_flow_sum / r.pooled[id].field_flow_sum).filter(finite)),
      paired_flow_minutes: ok[0]?.pooled[id].paired_flow_minutes ?? null, paired_speed_minutes: ok[0]?.pooled[id].paired_speed_minutes ?? null }];
  }));
  return { status: "scored", weekday: weekdayOf(day), seeds: mine.map(r => r.seed), failed_seeds: mine.filter(r => r.failed).map(r => ({ seed: r.seed, error: r.error })),
    objective_per_seed: mine.map(r => (r.failed ? "+Infinity" : r.objective)), objective_mean: ok.length === mine.length ? mean(ok.map(r => r.objective)) : null,
    objective_min: ok.length ? Math.min(...ok.map(r => r.objective)) : null, stations, accounting_first_seed: ok[0]?.accounting ?? null };
}

export function ankengAnalyseCommand(argv) {
  const inputs = flag(argv, "--in").split(",").map(p => resolve(p));
  const out = resolve(flag(argv, "--out"));
  const rows = inputs.flatMap(path => JSON.parse(readFileSync(path, "utf8")).rows);
  const protocol = loadLockedProtocol();
  const deltas = { flow_wape: requireDelta(protocol, "ankeng", "flow_wape"), speed_mae_kph: requireDelta(protocol, "ankeng", "speed_mae_kph") };
  const ids = flag(argv, "--days") ? flag(argv, "--days").split(",") : REPLACEMENT_HOLDOUT_DAYS;
  const days = ids.map((id, index) => ({ id, order: index + 1, weekday: weekdayOf(id) }));
  const result = { schema: "v09-t23-ankeng-holdout-v1", deltas_v1: deltas, labels: "none: Ankeng is report-only (user decision 2026-12-09, controller ruling after T22)",
    days: Object.fromEntries(days.map(({ id, order, weekday }) => {
      const per = Object.fromEntries(ANKENG_ENGINES.map(engine => [engine, summariseDay(rows, engine, id)]));
      const info = {};
      if (per.junction.status === "scored" && per.sumo.status === "scored") {
        info.junction_minus_sumo = Object.fromEntries(["merge-section", "downstream"].map(st => [st, {
          flow_wape: per.junction.stations[st].flow_wape - per.sumo.stations[st].flow_wape, speed_mae_kph: per.junction.stations[st].speed_mae_kph - per.sumo.stations[st].speed_mae_kph }]));
        info.note = "differences of seed-averaged station scores against the v1 delta (information only, no label)";
      }
      return [id, { order, weekday, engines: per, ...info }];
    })) };
  writeJson(out, result);
  process.stdout.write(`${JSON.stringify({ written: out, statuses: Object.fromEntries(Object.entries(result.days).map(([id, d]) => [id, Object.fromEntries(Object.entries(d.engines).map(([e, s]) => [e, s.status]))])) })}\n`);
  return 0;
}
