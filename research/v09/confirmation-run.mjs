// v0.9 Task 16b: confirmation round 1, the runner. Registered before any run: docs/superpowers/research/2026-12-09-v09-rules-register.md,
// "T16b 登記". The frozen vectors come from research/v09/results/frozen-params-v1.json. The look is ONE-TIME (K-516): a completed run is cached
// on disk and never redone by this program; nothing here changes after a score is seen.
//
//   node research/v09/confirmation-run.mjs amit    --engine junction|sumo --packages DIR --field DIR --runs DIR [--max-seconds S]
//   node research/v09/confirmation-run.mjs ankeng  --engine junction|sumo --out FILE [--max-seconds S]
//   node research/v09/confirmation-run.mjs analyse --packages DIR --field DIR --runs DIR --ankeng FILE --out FILE
// Exit 3 = not finished (resumable). Every heavy call goes under `flock /tmp/junction-heavy.lock` and thermal-run. No data fragment is printed or
// stored in a committed file: the run records live in --runs (untracked scratch), the committed result holds aggregates only.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { junctionCppRun } from "../../parity/amit-run-cpp.mjs";
import { sumoRun } from "../../parity/amit-run.mjs";
import { ankengModel, ankengScenarios, loadAnkengDay, poolWindows, runWindowCpp, scoreWindow } from "../../parity/ankeng-run-cpp.mjs";
import { contrastTable, experimentOutcomes, junctionVariantSpec, loadExperiment, readLockedFieldRun } from "../../parity/experiment.mjs";
import { ROOT } from "../../parity/ledger.mjs";
import { loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { loadLockedProtocol, protocolSha256, requireDelta } from "../../parity/protocol.mjs";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { CONFIRMATION_SEEDS, PRIMARY, clipErrors, fieldCounts, insufficiencyReasons, k520Label, pooledErrors, twoDeltaTrigger } from "./confirmation.mjs";
import { ankengBehaviourSet, ankengObjective } from "./closed-loop-ankeng.mjs";
import { candidateOverride, loadBase } from "./closed-loop-fit.mjs";
import { loadFrozen, FROZEN_PATH } from "./frozen-params.mjs";
import { TERMS, clipScore, mrmin, runTerms } from "./objective.mjs";
import { variantOf } from "./sumo-calibrate.mjs";
import { Interrupted, seriesToBins, sumoWindow, vtypeOverrides } from "./sumo-ankeng.mjs";

export const CONFIRMATION_CLIPS = Object.freeze(["A02-01", "A02-02", "A02-03"]);
export const IN_SAMPLE_CLIPS = Object.freeze(["A03-01", "A03-02", "A03-03"]);
export const ANKENG_CONFIRMATION_DAYS = Object.freeze(["ankeng-2025-04-21", "ankeng-2025-04-28"]);
export const MRMIN_SEEDS = Object.freeze([42, 43, 44]); // K-517
export const ANKENG_SUMO_SEEDS = Object.freeze([42, 43, 44]);
export const ANKENG_JUNCTION_SEED = 42; // T15: the Ankeng scene has no seed-dependent trait
/** T16b-3: the site geometry of A02 is the protocol's E2 S3 site_offset_m.A02 (checked against the locked protocol at run time). */
export const A02_OFFSET = Object.freeze({ car: 0, motorcycle: 0 });
const ALL_CLIPS = [...CONFIRMATION_CLIPS, ...IN_SAMPLE_CLIPS];
const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const writeJson = (path, doc) => writeFileSync(path, `${JSON.stringify(doc, null, 1)}\n`);
const num = v => (Number.isFinite(v) ? v : null);

/** Pure. The R0 closed_loop of the E3 experiment for a clip (copy of closed-loop-fit.mjs r0Of, which is not exported). */
export function r0Of(protocol, clip) {
  const experiment = loadExperiment("E3", { protocol });
  const outcomes = experimentOutcomes(experiment, protocol);
  const r0 = experiment.variants.find(v => v.engine === "junction" && v.name === "R0");
  const inherited = { ...structuredClone(outcomes.junction), ...structuredClone(r0) };
  inherited.closed_loop = { ...outcomes.junction.closed_loop, ...r0.closed_loop };
  const spec = junctionVariantSpec(inherited, { clip, protocol }).closed_loop;
  const { signal_stop_setback_m: _setback, queue_start_response: _start, ...rest } = spec;
  return rest;
}

/** Pure. The closed_loop override of one Junction run: T15's candidate override with the site's own stop-line offset (A02: none). */
export function junctionOverride(base, x, { clip, seed, r0 }) {
  const closedLoop = candidateOverride(base, x, { clip, seed, r0 });
  if (clip.startsWith("A02")) closedLoop.behaviour = { ...closedLoop.behaviour, signal_stop: { ...closedLoop.behaviour.signal_stop, offset_m: { ...A02_OFFSET } } };
  return closedLoop;
}

export function assertA02Geometry(protocol) {
  const s3 = protocol.experiments.E2.groups.find(g => g.engine === "junction" && g.name === "S3");
  const offset = s3?.site_offset_m?.A02;
  if (JSON.stringify(offset) !== JSON.stringify(A02_OFFSET)) throw new Error(`confirmation: protocol E2 S3 site_offset_m.A02 is ${JSON.stringify(offset)}, registered ${JSON.stringify(A02_OFFSET)}`);
}

const recordPath = (runs, engine, clip, seed) => join(runs, `${engine}.${clip}.${seed}.json`);
const readRecord = path => JSON.parse(readFileSync(path, "utf8"));

// ---- AMIT runs -------------------------------------------------------------------------------------------------------------------------------

async function amitCommand(argv) {
  const engine = flag(argv, "--engine");
  const packages = resolve(flag(argv, "--packages"));
  const runs = resolve(flag(argv, "--runs"));
  const maxSeconds = Number(flag(argv, "--max-seconds", Infinity));
  if (!["junction", "sumo"].includes(engine)) throw new Error("--engine must be junction or sumo");
  mkdirSync(runs, { recursive: true });
  const protocol = loadLockedProtocol();
  assertA02Geometry(protocol);
  const frozen = loadFrozen();
  const start = JSON.parse(readFileSync(new URL("./results/direct-start.json", import.meta.url), "utf8"));
  const base = engine === "junction" ? loadBase(start) : null;
  const t0 = performance.now();
  let done = 0;
  for (const clip of ALL_CLIPS) for (const seed of CONFIRMATION_SEEDS) {
    const path = recordPath(runs, engine, clip, seed);
    if (existsSync(path)) continue;
    if ((performance.now() - t0) / 1000 > maxSeconds) { process.stdout.write(`${JSON.stringify({ done: false, engine, written: done })}\n`); return 3; }
    const manifest = join(packages, `${clip}-line12`, "manifest.json");
    let run;
    if (engine === "junction") {
      const closedLoop = junctionOverride(base, frozen.junction.x, { clip, seed, r0: r0Of(protocol, clip) });
      run = await junctionCppRun(manifest, { variant: "R0", seed, closedLoop, behaviourLegacy: "off" });
    } else {
      run = await sumoRun(manifest, { variant: variantOf(frozen.sumo.x, "frozen"), seed });
    }
    writeFileSync(path, JSON.stringify(run));
    done += 1;
  }
  process.stdout.write(`${JSON.stringify({ done: true, engine, written: done })}\n`);
  return 0;
}

// ---- Ankeng runs (report-only) -----------------------------------------------------------------------------------------------------------------

const strip = ({ rows: _rows, ...rest }) => rest;
const pooledSummary = pooled => Object.fromEntries(Object.entries(pooled).map(([id, s]) => [id, strip(s)]));

async function ankengCommand(argv) {
  const engine = flag(argv, "--engine");
  const out = resolve(flag(argv, "--out"));
  const maxSeconds = Number(flag(argv, "--max-seconds", Infinity));
  if (!["junction", "sumo"].includes(engine)) throw new Error("--engine must be junction or sumo");
  const frozen = loadFrozen();
  const doc = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : { schema: "v09-t16b-ankeng-rows-v1", rows: [] };
  const done = new Set(doc.rows.map(r => r.key));
  const seeds = engine === "junction" ? [ANKENG_JUNCTION_SEED] : ANKENG_SUMO_SEEDS;
  const t0 = performance.now();
  const start = JSON.parse(readFileSync(new URL("./results/direct-start.json", import.meta.url), "utf8"));
  const base = engine === "junction" ? loadBase(start) : null;
  const ledger = loadLedgerV2();
  for (const dayId of ANKENG_CONFIRMATION_DAYS) {
    if (seeds.every(seed => done.has(`${engine}-${dayId}-seed-${seed}`)) || done.has(`${engine}-${dayId}-not-scorable`)) continue;
    const day = await loadAnkengDay(dayId, { ledger, root: ROOT, purpose: "develop" }); // the gate: v2 ledger, purpose develop, every file rehashed
    let model;
    let scenarios;
    try {
      model = await ankengModel(day.inventory, { root: ROOT });
      scenarios = ankengScenarios(model, day.field, { behaviourLegacy: null });
    } catch (error) {
      doc.rows.push({ key: `${engine}-${dayId}-not-scorable`, engine, day: dayId, role: day.role, not_scorable: true, error: String(error.message).slice(0, 300) });
      writeJson(out, doc);
      continue;
    }
    let scratch = null;
    let scenes = [];
    let overridesFile = null;
    try {
      if (engine === "sumo") {
        const scratchBase = join(ROOT, ".verification/v09/t16b");
        mkdirSync(scratchBase, { recursive: true });
        scratch = mkdtempSync(join(scratchBase, "ankeng-"));
        for (const [index, scenario] of scenarios.entries()) {
          const dir = join(scratch, `window-${index}`);
          await writeCorridorPackage(scenario, dir);
          scenes.push({ dir, startIndex: scenario.manifest.generation.window.start_minute_index });
        }
        overridesFile = join(scratch, "overrides.json");
        writeFileSync(overridesFile, `${JSON.stringify(vtypeOverrides(frozen.sumo.x, "primary"))}\n`);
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
          doc.rows.push({ key, engine, day: dayId, role: day.role, seed, failed: false, seconds: (performance.now() - w0) / 1000, windows: windows.length, pooled: pooledSummary(pooled),
            objective: ankengObjective(pooled), accounting: windows.map(w => w.accounting), ...(engine === "junction" ? { frames_sha256: windows.map(w => w.frames_sha256) } : {}) });
        } catch (error) {
          if (error instanceof Interrupted) { writeJson(out, doc); throw error; } // interrupted, not failed: nothing recorded, the same command is rerun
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

// ---- analysis ----------------------------------------------------------------------------------------------------------------------------------

const mean = values => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const sd = values => { if (values.length < 2) return null; const m = mean(values); return Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1)); };

/** Per engine and clip set: the objective parts. `runsByClip` maps clip -> seed -> run. */
function objectiveParts(clips, fields, runsByClip) {
  const caches = new Map(clips.map(clip => [clip, new Map()]));
  const perClip = {};
  const scoresBySeed = Object.fromEntries(CONFIRMATION_SEEDS.map(seed => [seed, []]));
  for (const clip of clips) {
    const termsBySeed = {};
    for (const seed of CONFIRMATION_SEEDS) {
      const terms = runTerms(runsByClip.get(clip).get(seed), fields.get(clip), caches.get(clip));
      termsBySeed[seed] = terms;
      scoresBySeed[seed].push(clipScore(terms));
    }
    const termMeans = Object.fromEntries(Object.keys(TERMS).map(name => {
      const values = CONFIRMATION_SEEDS.map(seed => termsBySeed[seed][name]);
      return [name, { mean_over_seeds: values.every(v => v !== null) ? mean(values) : null, null_seeds: values.filter(v => v === null).length }];
    }));
    perClip[clip] = { terms: termMeans, clip_score_by_seed: Object.fromEntries(CONFIRMATION_SEEDS.map(seed => [seed, num(clipScore(termsBySeed[seed]))])),
      collisions_by_seed: Object.fromEntries(CONFIRMATION_SEEDS.map(seed => [seed, runsByClip.get(clip).get(seed).collisions ?? null])) };
  }
  const seedScore = Object.fromEntries(CONFIRMATION_SEEDS.map(seed => [seed, mean(scoresBySeed[seed])]));
  const mr = mrmin(Object.fromEntries(MRMIN_SEEDS.map(seed => [seed, scoresBySeed[seed]])));
  const all = CONFIRMATION_SEEDS.map(seed => seedScore[seed]);
  return { per_clip: perClip, per_seed_j: Object.fromEntries(CONFIRMATION_SEEDS.map(seed => [seed, num(seedScore[seed])])), f: num(mr.objective), f_is_infinite: !Number.isFinite(mr.objective),
    j_mean_10_seeds: Number.isFinite(mean(all)) ? mean(all) : null, j_sd_10_seeds: Number.isFinite(sd(all)) ? sd(all) : null };
}

async function analyseCommand(argv) {
  const packages = resolve(flag(argv, "--packages"));
  const fieldDir = resolve(flag(argv, "--field"));
  const runsDir = resolve(flag(argv, "--runs"));
  const out = resolve(flag(argv, "--out"));
  const ankengPaths = argv.flatMap((a, i) => (a === "--ankeng" ? [argv[i + 1]] : [])).map(p => resolve(p));
  void packages;
  const protocol = loadLockedProtocol();
  const frozen = loadFrozen();
  const experiment = loadExperiment("E3", { protocol });
  const units = protocol.experiments.E3.contrast_resampling.units;
  const fields = new Map(ALL_CLIPS.map(clip => [clip, readLockedFieldRun(join(fieldDir, `${clip}.json`), protocol.inputs.field_runs.find(row => row.clip === clip), clip)]));
  const runs = Object.fromEntries(["junction", "sumo"].map(engine => [engine, new Map(ALL_CLIPS.map(clip => [clip, new Map(CONFIRMATION_SEEDS.map(seed => [seed, readRecord(recordPath(runsDir, engine, clip, seed))]))]))]));
  const deltas = Object.fromEntries(PRIMARY.map(metric => { try { return [metric, requireDelta(protocol, "amit", metric)]; } catch { return [metric, null]; } }));

  const sets = { confirmation: CONFIRMATION_CLIPS, in_sample: IN_SAMPLE_CLIPS };
  const amit = { seeds: CONFIRMATION_SEEDS, mrmin_seeds: MRMIN_SEEDS, deltas, clips: sets };
  const pooledByEngine = { junction: {}, sumo: {} };
  for (const [setName, clips] of Object.entries(sets)) {
    const setFields = clips.map(clip => fields.get(clip));
    const flat = engine => clips.flatMap(clip => [...runs[engine].get(clip).values()]);
    const table = contrastTable({ fieldRuns: setFields, candidate: flat("junction"), reference: flat("sumo"), protocol, experiment });
    const pooled = { junction: pooledErrors(setFields, flat("junction"), units), sumo: pooledErrors(setFields, flat("sumo"), units) };
    pooledByEngine.junction[setName] = pooled.junction;
    pooledByEngine.sumo[setName] = pooled.sumo;
    const rows = table.filter(row => PRIMARY.includes(row.metric)).map(row => {
      const counts = fieldCounts(setFields, row.metric);
      const reasons = insufficiencyReasons(row, counts);
      const own = pooled.junction[row.metric] - pooled.sumo[row.metric];
      return { metric: row.metric, unit: row.unit, theta: row.point, upper: row.interval[1], lower: row.interval[0], delta: row.delta, delta_status: row.delta_status, draws: row.draws, null_draws: row.null_draws,
        blocks_by_clip: row.blocks_by_clip, usable_by_clip: row.usable_by_clip, junction_error: pooled.junction[row.metric], sumo_error: pooled.sumo[row.metric], theta_recomputed_abs_diff: Math.abs(own - row.point),
        counts, ...k520Label({ theta: row.point, upper: row.interval[1], delta: row.delta, reasons }), reasons };
    });
    const objective = Object.fromEntries(["junction", "sumo"].map(engine => [engine, objectiveParts(clips, fields, runs[engine])]));
    const perClipPrimary = Object.fromEntries(clips.map(clip => [clip, Object.fromEntries(["junction", "sumo"].map(engine => [engine, clipErrors(fields.get(clip), [...runs[engine].get(clip).values()], units)]))]));
    const collisions = Object.fromEntries(["junction", "sumo"].map(engine => [engine, clips.reduce((n, clip) => n + [...runs[engine].get(clip).values()].reduce((s, r) => s + (r.collisions ?? 0), 0), 0)]));
    amit[setName] = { contrast: rows, objective, per_clip_primary_errors: perClipPrimary, collisions_all_seeds: collisions };
  }
  // K-516: confirmation against in-sample, per engine
  amit.gaps = Object.fromEntries(["junction", "sumo"].map(engine => [engine, {
    two_delta: twoDeltaTrigger(pooledByEngine[engine].in_sample, pooledByEngine[engine].confirmation, deltas),
    f: { in_sample_recomputed: amit.in_sample.objective[engine].f, in_sample_frozen_record: frozen[engine].amit_f_in_sample, recompute_abs_diff: Math.abs(amit.in_sample.objective[engine].f - frozen[engine].amit_f_in_sample),
      confirmation: amit.confirmation.objective[engine].f, gap: num(amit.confirmation.objective[engine].f - amit.in_sample.objective[engine].f) },
    term_gaps: Object.fromEntries(Object.keys(TERMS).map(name => {
      const m = setName => mean(sets[setName].map(clip => amit[setName].objective[engine].per_clip[clip].terms[name].mean_over_seeds));
      return [name, { in_sample: m("in_sample"), confirmation: m("confirmation"), gap: m("confirmation") - m("in_sample") }];
    })),
  }]));

  const ankeng = { rows: ankengPaths.flatMap(path => JSON.parse(readFileSync(path, "utf8")).rows) };
  const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");
  const combined = paths => createHash("sha256").update(paths.toSorted().map(p => `${p.split("/").at(-1)}:${hash(p)}`).join("\n")).digest("hex");
  const sumoVersion = (() => { try { return execFileSync("sumo", ["--version"], { encoding: "utf8" }).split("\n")[0]; } catch { return null; } })();
  const provenance = { node: process.version, sumo: sumoVersion, junction_core_cli_sha256: process.env.JUNCTION_CORE_CLI ? hash(process.env.JUNCTION_CORE_CLI) : null,
    field_runs_combined_sha256: combined(ALL_CLIPS.map(clip => join(fieldDir, `${clip}.json`))),
    run_records: { count: readdirSync(runsDir).length, combined_sha256: combined(readdirSync(runsDir).map(name => join(runsDir, name))) },
    note: "run records and field runs are untracked scratch (they carry model trajectories and field-derived values); only these hashes are committed" };
  const doc = { schema: "v09-t16b-confirmation-round-1-v1", one_time_look: "K-516: each confirmation evaluation was run once; no setting changed after a score; no revision round",
    frozen: { file: "research/v09/results/frozen-params-v1.json", file_sha256: hash(FROZEN_PATH), junction: { key: frozen.junction.candidate_key, x_sha256: frozen.junction.x_sha256 }, sumo: { key: frozen.sumo.candidate_key, x_sha256: frozen.sumo.x_sha256 } },
    protocol_sha256: protocolSha256(), provenance, amit, ankeng };
  writeJson(out, doc);
  process.stdout.write(`${JSON.stringify({ written: out, labels: Object.fromEntries(amit.confirmation.contrast.map(r => [r.metric, r.label])) })}\n`);
  return 0;
}

export async function main(argv) {
  const [command, ...rest] = argv;
  if (command === "amit") return amitCommand(rest);
  if (command === "ankeng") return ankengCommand(rest);
  if (command === "analyse") return analyseCommand(rest);
  console.error("usage: node research/v09/confirmation-run.mjs amit|ankeng|analyse ... (see the file header)");
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
