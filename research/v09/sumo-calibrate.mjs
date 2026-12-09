// v0.9 Task 14: the equal-budget SUMO calibration (group A, Krauss; K-523) on the calibration clips A03-01..03. Registered before any
// run (docs/superpowers/research/2026-12-09-v09-rules-register.md, "T14 registration" section D). SUMO is a black box here: the installed
// 1.28.0 binaries through parity/amit-run.mjs sumoRun (ledger-checked package, locked field runs), parity/amit-metrics.mjs METRICS.
// No data fragment is printed; a record holds parameters and scores only.
//
// Usage (repository root, Node 24):
//   node research/v09/sumo-calibrate.mjs reference --packages DIR --field DIR --out FILE
//   node research/v09/sumo-calibrate.mjs run --restart 1 --budget 1500 --packages DIR --field DIR --dir OUT [--max-seconds 1200]
//   node research/v09/sumo-calibrate.mjs summary --dir OUT
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

import { sumoRun } from "../../parity/amit-run.mjs";
import { experimentOutcomes, jobSpecs, loadExperiment, planRuns, readLockedFieldRun } from "../../parity/experiment.mjs";
import { loadLockedProtocol } from "../../parity/protocol.mjs";
import { initialState, runDe } from "./de-optimizer.mjs";
import { clipScore, mrmin, runTerms } from "./objective.mjs";

export const CLIPS = ["A03-01", "A03-02", "A03-03"];
export const SEEDS = [42, 43, 44]; // K-517 (MRMin common random numbers)
export const RESTART_SEEDS = [1, 2, 3]; // K-500
export const CLASSES = ["car", "motorcycle"];
/**
 * The registered search space per class: SUMO default +-50% (K-517), and two assumed ranges where the default is zero. `speedFactor` is not in it
 * (registered amendment before the first calibration evaluation): the package fixes each class desired speed as vType maxSpeed and the lane limit
 * equals the larger of the two, so a factor >= 1 is capped by maxSpeed (inert) and a factor < 1 makes SUMO abort on the numeric departSpeed.
 */
export const PARAMETERS = [
  { name: "tau", lo: 0.5, hi: 1.5 }, { name: "accel", lo: 1.3, hi: 3.9 }, { name: "decel", lo: 2.25, hi: 6.75 },
  { name: "minGap", lo: 1.25, hi: 3.75 }, { name: "sigma", lo: 0.25, hi: 0.75 },
  { name: "startupDelay", lo: 0, hi: 3 }, { name: "jmStoplineGap", lo: 0, hi: 2 },
];
export const DIMENSIONS = CLASSES.length * PARAMETERS.length;
export const BOUNDS = CLASSES.flatMap(() => PARAMETERS.map(p => [p.lo, p.hi]));
export const COLUMNS = CLASSES.flatMap(type => PARAMETERS.map(p => `${type}.${p.name}`));

const text = value => String(Number(value.toPrecision(12)));

/** Pure. A parameter vector (COLUMNS order) -> the sumoRun variant. */
export function variantOf(x, name = "cal") {
  const vtype = {};
  CLASSES.forEach((type, c) => {
    vtype[type] = Object.fromEntries(PARAMETERS.map((p, j) => [p.name, text(x[c * PARAMETERS.length + j])]));
  });
  return { name, depart_speed: "request", vtype };
}

const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };

/** Loads the locked field runs and the protocol once; returns { score(variant) } where score runs SEEDS x CLIPS and returns the MRMin objective and its parts. */
export function createScorer({ packages, fieldDir }) {
  const protocol = loadLockedProtocol();
  const fields = new Map(CLIPS.map(clip => [clip, readLockedFieldRun(join(fieldDir, `${clip}.json`), protocol.inputs.field_runs.find(row => row.clip === clip), clip)]));
  const caches = new Map(CLIPS.map(clip => [clip, new Map()]));
  return {
    async score(variant) {
      const scores = {};
      const detail = {};
      for (const seed of SEEDS) {
        scores[seed] = [];
        detail[seed] = {};
        for (const clip of CLIPS) {
          const run = await sumoRun(join(packages, `${clip}-line12`, "manifest.json"), { variant, seed });
          const terms = runTerms(run, fields.get(clip), caches.get(clip));
          detail[seed][clip] = { terms, collisions: run.collisions };
          scores[seed].push(clipScore(terms));
        }
      }
      return { ...mrmin(scores), detail };
    },
  };
}

async function reference(argv) {
  if (existsSync(logPath)) {
    // A chunk killed mid-generation leaves evaluation rows past the last checkpoint; they are dropped and re-evaluated (same LCG state, same rows).
    const kept = readFileSync(logPath, "utf8").split("\n").filter(Boolean).filter(line => { const row = JSON.parse(line); return row.failure !== undefined ? true : row.evaluations <= state.evaluations; });
    writeFileSync(logPath, kept.length ? `${kept.join("\n")}\n` : "");
  }
  const scorer = createScorer({ packages: resolve(flag(argv, "--packages")), fieldDir: resolve(flag(argv, "--field")) });
  const protocol = loadLockedProtocol();
  const experiment = loadExperiment("E3", { protocol });
  const outcomes = experimentOutcomes(experiment, protocol);
  const jobs = jobSpecs(planRuns(experiment, protocol, outcomes), experiment, protocol, { outDir: "x", recordsDir: "y", outcomes });
  const variant = jobs.find(job => job.engine === "sumo" && job.variant.name === "default").variant;
  const t0 = performance.now();
  const result = await scorer.score(variant);
  const seconds = (performance.now() - t0) / 1000;
  const out = { schema: "v09-sumo-reference-v1", variant, seconds, ...result };
  writeFileSync(flag(argv, "--out"), `${JSON.stringify(out, null, 1)}\n`);
  console.log(JSON.stringify({ objective: result.objective, seeds: result.seeds, seconds }));
}

async function run(argv) {
  const restart = Number(flag(argv, "--restart"));
  const budget = Number(flag(argv, "--budget", 1500));
  const dir = resolve(flag(argv, "--dir"));
  const maxSeconds = Number(flag(argv, "--max-seconds", 1200));
  if (!RESTART_SEEDS.includes(restart)) throw new Error(`restart must be one of ${RESTART_SEEDS}`);
  if (budget < 40 * DIMENSIONS && !argv.includes("--smoke")) throw new Error(`budget ${budget} is below the K-503 floor 40 x D = ${40 * DIMENSIONS}`);
  mkdirSync(dir, { recursive: true });
  const statePath = join(dir, `restart-${restart}.state.json`);
  const logPath = join(dir, `restart-${restart}.evaluations.jsonl`);
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : initialState(restart);
  const scorer = createScorer({ packages: resolve(flag(argv, "--packages")), fieldDir: resolve(flag(argv, "--field")) });
  const started = performance.now();
  let failures = 0;
  const evaluate = async x => {
    try {
      return (await scorer.score(variantOf(x))).objective;
    } catch (error) {
      failures += 1; // a failed run is recorded as +Infinity and logged, never replaced by a default
      appendFileSync(logPath, `${JSON.stringify({ failure: String(error.message).slice(0, 300), x })}\n`);
      return Infinity;
    }
  };
  await runDe({ bounds: BOUNDS, budget, state, evaluate,
    onEvaluation: ({ x, f, generation, index, evaluations }) => appendFileSync(logPath, `${JSON.stringify({ restart, evaluations, generation, index, f: Number.isFinite(f) ? f : null, x })}\n`),
    onGeneration: s => writeFileSync(statePath, `${JSON.stringify(s)}\n`),
    shouldPause: () => (performance.now() - started) / 1000 > maxSeconds });
  writeFileSync(statePath, `${JSON.stringify(state)}\n`);
  console.log(JSON.stringify({ restart, generation: state.generation, evaluations: state.evaluations, done: state.done, best: state.best?.f ?? null, failures }));
}

/** Re-scores the best point of each finished restart (in-sample, A03 only) and writes the per-term, per-seed breakdown and the registered summary. */
async function best(argv) {
  const dir = resolve(flag(argv, "--dir"));
  const scorer = createScorer({ packages: resolve(flag(argv, "--packages")), fieldDir: resolve(flag(argv, "--field")) });
  const out = [];
  for (const restart of RESTART_SEEDS) {
    const state = JSON.parse(readFileSync(join(dir, `restart-${restart}.state.json`), "utf8"));
    const result = await scorer.score(variantOf(state.best.x, `best-${restart}`));
    const atBound = COLUMNS.filter((_, i) => Math.min(state.best.x[i] - BOUNDS[i][0], BOUNDS[i][1] - state.best.x[i]) <= 0.01 * (BOUNDS[i][1] - BOUNDS[i][0]));
    const terms = {};
    for (const seed of SEEDS) for (const clip of CLIPS) for (const [name, value] of Object.entries(result.detail[seed][clip].terms)) (terms[name] ??= []).push(value);
    out.push({ restart, evaluations: state.evaluations, search_objective: state.best.f, rescored_objective: result.objective, seeds: result.seeds,
      mean_term_over_seeds_and_clips: Object.fromEntries(Object.entries(terms).map(([k, v]) => [k, v.reduce((a, b) => a + b, 0) / v.length])),
      collisions: SEEDS.flatMap(seed => CLIPS.map(clip => result.detail[seed][clip].collisions)),
      at_bound_within_1_percent: atBound, x: Object.fromEntries(COLUMNS.map((c, i) => [c, state.best.x[i]])) });
  }
  const objectives = out.map(r => r.search_objective);
  const mean = objectives.reduce((a, b) => a + b, 0) / 3;
  const sd = Math.sqrt(objectives.reduce((a, b) => a + (b - mean) ** 2, 0) / 2);
  const report = { schema: "v09-sumo-calibration-v1", dimensions: DIMENSIONS, budget_per_restart: 1500, restarts: out, restart_objective_mean: mean, restart_objective_sd: sd };
  writeFileSync(flag(argv, "--out"), `${JSON.stringify(report, null, 1)}\n`);
  console.log(JSON.stringify({ objectives, rescored: out.map(r => r.rescored_objective), mean, sd }));
}

function summary(argv) {
  const dir = resolve(flag(argv, "--dir"));
  const rows = RESTART_SEEDS.map(restart => {
    const path = join(dir, `restart-${restart}.state.json`);
    if (!existsSync(path)) return { restart, state: "absent" };
    const s = JSON.parse(readFileSync(path, "utf8"));
    return { restart, generation: s.generation, evaluations: s.evaluations, done: s.done, best_objective: s.best?.f ?? null,
      best: s.best ? Object.fromEntries(COLUMNS.map((c, i) => [c, s.best.x[i]])) : null };
  });
  console.log(JSON.stringify(rows, null, 1));
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const [command, ...argv] = process.argv.slice(2);
  if (command === "reference") await reference(argv);
  else if (command === "run") await run(argv);
  else if (command === "summary") summary(argv);
  else if (command === "best") await best(argv);
  else { console.error("usage: node research/v09/sumo-calibrate.mjs reference|run|summary ... (see the file header)"); process.exit(2); }
}
