// v0.9 Task 15: closed-loop calibration of the Junction C++ core around parameter set v1 (plan 4.2; K-503, K-517, K-500).
//
// Two-stage objective (controller ruling after T7): the DE objective uses ONLY the AMIT calibration clips A03-01..03 (3 seeds per candidate:
// MRMin over {42, 43, 44}, K-517). The Ankeng calibration day 2025-04-14 is NOT in the loop: the top candidates of each restart are
// re-scored on it afterwards and reported (`ankeng` subcommand).
//
// Data: calibration role only, through the gated loaders (parity/amit-run-cpp.mjs junctionCppRun on the G15 package, the field runs against
// protocol.inputs.field_runs; parity/ankeng-run-cpp.mjs loadAnkengDay with purpose `fit`). No development, holdout or external-check clip is named
// anywhere in this file (research/v09/closed-loop-fit.test.mjs checks that).
//
// Usage (repository root, Node 24, JUNCTION_CORE_CLI set; every heavy call under flock + thermal-run):
//   node research/v09/closed-loop-fit.mjs time    --packages DIR --field DIR --out FILE [--repeat 3]      time one objective evaluation (3 seeds x 3 clips)
//   node research/v09/closed-loop-fit.mjs control --packages DIR --field DIR --out FILE                   neutral control: parameter set v1, uncalibrated
//   node research/v09/closed-loop-fit.mjs run     --packages DIR --field DIR --dir DIR --restart K [--budget N] [--max-seconds S]   DE restart (resumable)
//   node research/v09/closed-loop-fit.mjs profile --packages DIR --field DIR --dir DIR --out FILE        9-point one-dimensional profiles at each restart best
//   node research/v09/closed-loop-fit.mjs seeds   --packages DIR --field DIR --dir DIR --out FILE        the restart bests on seeds 42..51 (K-518 seed noise)
//   node research/v09/closed-loop-ankeng.mjs      --dir DIR --root DIR --out FILE [--max-seconds S]       top-5 re-score on the Ankeng calibration day
//   node research/v09/closed-loop-fit.mjs detail  --packages DIR --field DIR --dir DIR --out FILE       the restart bests with every metric (A03 only)
//   node research/v09/closed-loop-fit.mjs summary --dir DIR --out FILE                                   per-restart best, spread, parameters at bounds
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

import { METRICS, blocks } from "../../parity/amit-metrics.mjs";
import { junctionCppRun } from "../../parity/amit-run-cpp.mjs";
import { loadLockedProtocol } from "../../parity/protocol.mjs";
import { experimentOutcomes, junctionVariantSpec, loadExperiment, readLockedFieldRun } from "../../parity/experiment.mjs";
import { compileV09, exportBehaviourSet, normalCdf, ppnd16 } from "./behaviour-quantities.mjs";
import { loadParamSet, signalStopBlock, startResponseBlock, verifyParamSet } from "./param-set-v1.mjs";

// ---- registered constants (research/v09 rules register, "T15 登記") -------------------------------------------------------------------------

export const CLIPS = Object.freeze(["A03-01", "A03-02", "A03-03"]); // calibration role (K-502 data roles)
export const ANKENG_DAY = "ankeng-2025-04-14"; // the Ankeng calibration day
export const SEEDS = Object.freeze([42, 43, 44]); // K-517 (MRMin, common random numbers)
export const REPORT_SEEDS = Object.freeze([42, 43, 44, 45, 46, 47, 48, 49, 50, 51]); // K-500 (K-518 seed noise)
export const RESTART_SEEDS = Object.freeze([1, 2, 3]); // K-500
export const DE = Object.freeze({ F: 0.5, CR: 0.9, popPerDim: 10, maxEvaluations: 1500, strategy: "rand/1/bin" }); // K-517, K-503
export const TOP_K = 5; // candidates per restart re-scored on the Ankeng day
export const NULL_TERM_PENALTY = 10; // T15-6 [assumption]: a term whose metric is null counts as 10 (a normalised error of 10 times the G4 threshold)

/** The objective's terms: AMIT metric, G4 threshold (K-517, K-532), weight 1 (AMIT). */
export const TERMS = Object.freeze([
  { metric: "exit_flow_wape_car", threshold: 0.15 },
  { metric: "exit_flow_wape_motorcycle", threshold: 0.15 },
  { metric: "lead_mae_s", threshold: 0.5 },
  { metric: "headway_median_abs_diff_s", threshold: 0.3 },
  { metric: "headway_w1_s", threshold: 0.3 },
  { metric: "travel_time_mae_s", threshold: 1 },
]);
/** Ankeng terms (weight 0.5 each, K-517): speed MAE over 5 km/h and flow WAPE over 15% per station. */
export const ANKENG_WEIGHT = 0.5;
export const ANKENG_TERMS = Object.freeze([{ key: "speed_mae_kph", threshold: 5 }, { key: "flow_wape", threshold: 0.15 }]);

const finite = v => typeof v === "number" && Number.isFinite(v);

/** Pure. The normalised sum of one clip's metrics: sum of metric / threshold (a null metric counts NULL_TERM_PENALTY). */
export function clipObjective(metrics) {
  let sum = 0;
  const terms = {};
  for (const { metric, threshold } of TERMS) {
    const value = metrics[metric];
    const term = finite(value) ? value / threshold : NULL_TERM_PENALTY;
    terms[metric] = term;
    sum += term;
  }
  return { sum, terms };
}

/** Pure. Seed objective = mean over clips of the clip sums; candidate objective = min over seeds (MRMin, K-517). */
export function candidateObjective(perSeed) {
  const values = perSeed.map(seedRow => seedRow.reduce((s, clip) => s + clip.sum, 0) / seedRow.length);
  return { per_seed: values, f: Math.min(...values), best_seed_index: values.indexOf(Math.min(...values)) };
}

// ---- search space ---------------------------------------------------------------------------------------------------------------------------
// Bounds follow K-517: the library field range intersected with the G7 prior range (library/v2.js priorFor), and where there is no prior the current
// value +/- 50%. Three ranges follow the T13 hand-off (docs/superpowers/research/2026-12-09-v09-direct-estimates.md, 4.3, 4.4, 7): the motorcycle
// leader headway 0.5 to 1.3 s (open-loop sensitivity interval plus the equilibrium headway) and the car s0 up to 3.2 m (the T13 stopped-pair gap,
// 2.3 to 3.2 m, is above the G7 prior range). The truncation bounds of the start tables are the ones T13 measured (largest observed interval bound).

const around = value => [value * 0.5, value * 1.5];
export const PARAMS = Object.freeze([
  { id: "gap_motorcycle_m", unit: "m", lo: 0.264, hi: 0.905, basis: "G7 prior range gap-moto-chennai [0.264, 0.905] (library/v2.js priorFor motorcycle s0)", x0: ps => entryMedian(ps, "gap", "motorcycle") },
  { id: "gap_car_m", unit: "m", lo: 0.703, hi: 3.2, basis: "G7 prior range gap-car-chennai [0.703, 1.944] widened to the T13 stopped-pair interval (2.3-3.2 m, controller brief)", x0: () => 1.7 },
  { id: "headway_motorcycle_s", unit: "s", lo: 0.5, hi: 1.3, basis: "T13 report 4.4: motorcycle headway 0.5-1.3 s (sensitivity interval plus equilibrium); scenario value 1.0 s", x0: () => 1.0 },
  { id: "headway_car_s", unit: "s", lo: 0.5, hi: 1.5, basis: "no source: scenario value 1.0 s +/- 50% (K-517)", x0: () => 1.0 },
  { id: "acceleration_motorcycle_mps2", unit: "m/s2", lo: 1.5, hi: 4.5, basis: "no source: class-table value 3.0 m/s2 +/- 50% (K-517)", x0: () => 3.0 },
  { id: "setback_m", unit: "m", lo: around(1.692)[0], hi: around(1.692)[1], basis: "no source: T13 pooled median residual 1.692 m +/- 50% (K-517)", x0: ps => ps.closed_loop_behaviour.signal_stop.setback_m },
  { id: "start_head_median_s", unit: "s", lo: around(1.8412683918373254)[0], hi: around(1.8412683918373254)[1], basis: "no source: T13 head median 1.841 s +/- 50% (K-517)", x0: ps => ps.diagnostic.head.median },
  { id: "start_car_follower_median_s", unit: "s", lo: around(0.9253178631716041)[0], hi: around(0.9253178631716041)[1], basis: "no source: T13 car follower median 0.925 s +/- 50% (K-517)", x0: ps => ps.diagnostic.car.median },
  { id: "start_motorcycle_follower_median_s", unit: "s", lo: around(0.41502687356044426)[0], hi: around(0.41502687356044426)[1], basis: "no source: T13 motorcycle follower median 0.415 s +/- 50% (K-517)", x0: ps => ps.diagnostic.moto.median },
]);
export const D = PARAMS.length;

function entryMedian(ps, quantity, key) {
  const entry = ps.entries.find(e => e.quantity === quantity && e.key === key);
  if (!entry) throw new Error(`param set v1 has no ${quantity}.${key} entry`);
  return entry.median;
}

/** The T13 role-sigma start tables (direct-start.json diagnostic_role_sigma_tables) in the shape the fit needs: median, sigma, truncation bound per role. */
export function startRoles(startResult) {
  const t = startResult.diagnostic_role_sigma_tables;
  const row = r => ({ median: Math.exp(r.mu), mu: r.mu, sigma: r.sigma, bound_s: r.bound_s, quantiles_s: r.quantiles_s });
  return { head: row(t.head), car: row(t["car:follower"]), moto: row(t["motorcycle:follower"]) };
}

/** Pure. The K = 100 truncated, renormalised lognormal quantile table of parity/fit/lognormal_fit.py `truncate`. */
export function startTable(medianS, sigma, boundS, K = 100) {
  const mu = Math.log(medianS);
  const mass = normalCdf((Math.log(boundS) - mu) / sigma);
  return Array.from({ length: K }, (_, i) => Math.exp(mu + sigma * ppnd16((i + 0.5) / K * mass)));
}

/** Parameter set v1 with the T13 role-sigma tables read in (the ruling after T13): what x0 and every candidate start from. */
export function loadBase(startResult) {
  const ps = loadParamSet();
  if (!verifyParamSet(ps)) throw new Error("param-set-v1.json does not match its sha256");
  return { ...ps, diagnostic: startRoles(startResult) };
}

export const x0Of = base => PARAMS.map(p => p.x0(base));

const upsert = (entries, entry) => {
  const at = entries.findIndex(e => e.quantity === entry.quantity && e.key === entry.key);
  if (at < 0) entries.push(entry); else entries[at] = { ...entries[at], ...entry };
};

/**
 * The closed_loop override of one candidate point x for a clip and seed. `useRoleSigma` is the ruling after T13 (role-specific start sigma tables).
 * With `neutral` true the candidate is parameter set v1 exactly as written (no entry for car s0, headways or motorcycle a; the diagnostic role tables).
 */
export function candidateOverride(base, x, { clip, seed, r0, neutral = false, startRule = null }) {
  const entries = structuredClone(base.entries);
  if (!neutral) {
    const tag = "fit:T15-closed-loop";
    upsert(entries, { engine: "corridor", quantity: "gap", level: "class", key: "motorcycle", median: x[0], sigma: entries.find(e => e.quantity === "gap" && e.key === "motorcycle").sigma, inventory: ["C-04", "N-001"], tag });
    upsert(entries, { engine: "corridor", quantity: "gap", level: "class", key: "car", median: x[1], sigma: 0, inventory: ["C-04", "N-001"], tag });
    upsert(entries, { engine: "corridor", quantity: "headway_s", level: "class", key: "motorcycle", median: x[2], sigma: 0, inventory: ["N-002", "N-003"], tag });
    upsert(entries, { engine: "corridor", quantity: "headway_s", level: "class", key: "car", median: x[3], sigma: 0, inventory: ["N-002", "N-003"], tag });
    upsert(entries, { engine: "corridor", quantity: "acceleration", level: "class", key: "motorcycle", median: x[4], sigma: 0, inventory: ["C-05", "N-001"], tag });
  }
  const set = exportBehaviourSet(compileV09({ modelVersion: base.modelVersion, entries }), { seed });
  const stop = signalStopBlock(base);
  const start = startResponseBlock(base, clip, seed, startRule);
  if (!neutral) {
    stop.setback_m = x[5];
    const { head, car, moto } = base.diagnostic;
    const table = (median, role) => ({ quantiles_s: startTable(median, role.sigma, role.bound_s) });
    const headTable = table(x[6], head);
    const carTable = table(x[7], car);
    const motoTable = table(x[8], moto);
    start.cells = { "car:1": headTable, "motorcycle:1": headTable, "car:2-4": carTable, "car:5+": carTable, "motorcycle:2-4": motoTable, "motorcycle:5+": motoTable };
  } else {
    const { head, car, moto } = base.diagnostic;
    start.cells = { "car:1": { quantiles_s: head.quantiles_s }, "motorcycle:1": { quantiles_s: head.quantiles_s }, "car:2-4": { quantiles_s: car.quantiles_s },
      "car:5+": { quantiles_s: car.quantiles_s }, "motorcycle:2-4": { quantiles_s: moto.quantiles_s }, "motorcycle:5+": { quantiles_s: moto.quantiles_s } };
  }
  return { ...r0, behaviour_set: set, behaviour: { signal_stop: stop, start_response: start } };
}

// ---- evaluation context ---------------------------------------------------------------------------------------------------------------------

/** The R0 closed_loop of the E3 experiment for a clip (same setting as research/v09/baseline-field.mjs): following, admission, and no setback or start block. */
function r0Of(protocol, clip) {
  const experiment = loadExperiment("E3", { protocol });
  const outcomes = experimentOutcomes(experiment, protocol);
  const r0 = experiment.variants.find(v => v.engine === "junction" && v.name === "R0");
  const inherited = { ...structuredClone(outcomes.junction), ...structuredClone(r0) };
  inherited.closed_loop = { ...outcomes.junction.closed_loop, ...r0.closed_loop };
  const spec = junctionVariantSpec(inherited, { clip, protocol }).closed_loop;
  const { signal_stop_setback_m: _setback, queue_start_response: _start, ...rest } = spec;
  return rest;
}

export function createContext({ packages, field, startResult, protocol = loadLockedProtocol() }) {
  const base = loadBase(startResult);
  const clips = CLIPS.map(clip => {
    const entry = protocol.inputs.field_runs.find(row => row.clip === clip);
    if (!entry) throw new Error(`protocol.inputs.field_runs has no ${clip}`);
    const fieldRun = readLockedFieldRun(join(field, `${clip}.json`), entry, clip);
    return { clip, fieldRun, manifest: join(packages, `${clip}-line12`, "manifest.json"), r0: r0Of(protocol, clip) };
  });
  return { base, clips, x0: x0Of(base) };
}

/** One clip run on the C++ core; returns the metrics named. `names` defaults to the objective terms. */
export async function runClip(ctx, clipRow, x, seed, { neutral = false, names = TERMS.map(t => t.metric) } = {}) {
  const closedLoop = candidateOverride(ctx.base, x, { clip: clipRow.clip, seed, r0: clipRow.r0, neutral });
  const t0 = performance.now();
  const run = await junctionCppRun(clipRow.manifest, { variant: "R0", seed: null, closedLoop, behaviourLegacy: "off" });
  const seconds = (performance.now() - t0) / 1000;
  const metrics = Object.fromEntries(names.map(name => [name, METRICS[name].error([run], clipRow.fieldRun, METRICS[name].block ? blocks(clipRow.fieldRun, METRICS[name].block) : [])]));
  return { metrics, seconds, trips: run.trips.length, exits: run.trips.filter(t => t.exit_s !== null).length, collisions: run.collisions, safety_brakes: run.safety_brakes };
}

/** One candidate: seeds x clips. Returns { f, per_seed, detail } (detail: per seed, per clip, metrics and terms). */
export async function evaluate(ctx, x, { seeds = SEEDS, neutral = false, names } = {}) {
  const perSeed = [];
  const detail = [];
  let seconds = 0;
  for (const seed of seeds) {
    const row = [];
    const rowDetail = [];
    for (const clipRow of ctx.clips) {
      const r = await runClip(ctx, clipRow, x, seed, { neutral, names });
      seconds += r.seconds;
      const objective = clipObjective(r.metrics);
      row.push(objective);
      rowDetail.push({ clip: clipRow.clip, metrics: r.metrics, terms: objective.terms, sum: objective.sum, trips: r.trips, exits: r.exits, collisions: r.collisions, safety_brakes: r.safety_brakes });
    }
    perSeed.push(row);
    detail.push({ seed, clips: rowDetail });
  }
  return { ...candidateObjective(perSeed), seconds, detail };
}

// ---- differential evolution (K-517: pop 10 x D, F = 0.5, CR = 0.9, rand/1/bin) -----------------------------------------------------------------

/** mulberry32 with an exposed state: the DE random stream, seeded with the restart seed (K-500). [assumption: the generator is not specified by K-517] */
export function createRng(state) {
  let a = state >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, state: () => a };
}

export const toUnit = x => x.map((v, j) => (v - PARAMS[j].lo) / (PARAMS[j].hi - PARAMS[j].lo));
export const fromUnit = u => u.map((v, j) => PARAMS[j].lo + v * (PARAMS[j].hi - PARAMS[j].lo));

/** Pure. The trial vectors (unit cube) of one generation from the population: rand/1/bin; a component out of bounds is redrawn uniformly (no clipping bias). */
export function makeTrials(population, rng, { F = DE.F, CR = DE.CR, count = population.length } = {}) {
  const np = population.length;
  const dim = population[0].u.length;
  const trials = [];
  for (let i = 0; i < count; i++) {
    const pick = [];
    while (pick.length < 3) {
      const r = Math.floor(rng.next() * np);
      if (r !== i && !pick.includes(r)) pick.push(r);
    }
    const jrand = Math.floor(rng.next() * dim);
    const u = population[i].u.map((own, j) => {
      if (!(rng.next() < CR || j === jrand)) return own;
      const v = population[pick[0]].u[j] + F * (population[pick[1]].u[j] - population[pick[2]].u[j]);
      return v >= 0 && v <= 1 ? v : rng.next();
    });
    trials.push({ i, u });
  }
  return trials;
}

/** Pure. The initial population of a restart (uniform over the bounds). */
export const initialPopulation = (rng, size, dim = D) => Array.from({ length: size }, (_, i) => ({ i, u: Array.from({ length: dim }, () => rng.next()) }));

const readJsonl = path => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)) : []);

/**
 * Runs (or resumes) restart `restart` in `dir`. Files: restart-K-state.json (generation start state: population and RNG state), restart-K-evals.jsonl
 * (every evaluated point: generation, index, x, f, per-seed values, no frames). The trials of a generation are regenerated from the saved RNG state,
 * and the evaluations already in the log are reused, so an interrupted run continues at the next point. `evaluator(x)` returns { f, per_seed }.
 * Stops (resumable) when `maxSeconds` of wall time passed since the call. Returns { done, evaluations, generation }.
 */
export async function runRestart({ dir, restart, evaluator, budget = DE.maxEvaluations, maxSeconds = Infinity, popSize = DE.popPerDim * D, log = () => {} }) {
  mkdirSync(dir, { recursive: true });
  const statePath = join(dir, `restart-${restart}-state.json`);
  const logPath = join(dir, `restart-${restart}-evals.jsonl`);
  const t0 = performance.now();
  const seed = RESTART_SEEDS[restart - 1];
  if (!Number.isInteger(seed)) throw new Error(`restart must be 1..${RESTART_SEEDS.length}`);
  let state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : null;
  if (!state) {
    const rng = createRng(seed);
    state = { schema: "v09-t15-de-state-v1", restart, rng_seed: seed, pop_size: popSize, budget, generation: 0, rng_state: rng.state(), population: null, evaluations: 0, done: false };
  }
  const nextBatch = () => {
    const rng = createRng(state.rng_state);
    let trials;
    if (state.generation === 0) trials = initialPopulation(rng, state.pop_size);
    else trials = makeTrials(state.population, rng, { count: Math.min(state.pop_size, budget - state.evaluations) });
    return { trials, rngAfter: rng.state() };
  };
  while (!state.done) {
    const { trials, rngAfter } = nextBatch();
    const logged = new Map(readJsonl(logPath).filter(r => r.generation === state.generation).map(r => [r.i, r]));
    const results = [];
    for (const trial of trials) {
      let row = logged.get(trial.i);
      if (!row) {
        if ((performance.now() - t0) / 1000 > maxSeconds) return { done: false, evaluations: state.evaluations + logged.size, generation: state.generation };
        const x = fromUnit(trial.u);
        const r = await evaluator(x);
        row = { restart, generation: state.generation, i: trial.i, x, f: r.f, per_seed: r.per_seed, seconds: r.seconds };
        appendFileSync(logPath, `${JSON.stringify(row)}\n`);
        logged.set(trial.i, row);
        log(row);
      }
      results.push({ trial, row });
    }
    // selection (the whole generation is evaluated)
    if (state.generation === 0) state.population = results.map(({ trial, row }) => ({ i: trial.i, u: trial.u, x: row.x, f: row.f }));
    else {
      state.population = state.population.map(member => {
        const hit = results.find(r => r.trial.i === member.i);
        return hit && hit.row.f <= member.f ? { i: member.i, u: hit.trial.u, x: hit.row.x, f: hit.row.f } : member;
      });
    }
    state.evaluations += results.length;
    state.generation += 1;
    state.rng_state = rngAfter;
    state.done = state.evaluations >= budget;
    writeFileSync(statePath, `${JSON.stringify(state)}\n`);
  }
  return { done: true, evaluations: state.evaluations, generation: state.generation };
}

/** The restart's evaluated points sorted by score, distinct parameter vectors only. */
export function evaluatedPoints(dir, restart) {
  const rows = readJsonl(join(dir, `restart-${restart}-evals.jsonl`));
  const seen = new Set();
  return rows.filter(r => { const key = JSON.stringify(r.x); if (seen.has(key)) return false; seen.add(key); return true; }).sort((a, b) => a.f - b.f);
}

/** Pure. Spread and boundary summary of the restart bests: parameters within 1% of the bound width of a bound (K-530), spread of the normalised bests. */
export function summarise(bests) {
  const unit = bests.map(b => toUnit(b.x));
  const spread = PARAMS.map((p, j) => {
    const col = unit.map(u => u[j]);
    const mean = col.reduce((s, v) => s + v, 0) / col.length;
    const sd = Math.sqrt(col.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, col.length - 1));
    return { id: p.id, restart_values: bests.map(b => b.x[j]), sd_of_unit: sd, range_of_unit: Math.max(...col) - Math.min(...col) };
  });
  const atBounds = bests.map((b, k) => PARAMS.flatMap((p, j) => {
    const u = toUnit(b.x)[j];
    return u <= 0.01 ? [{ id: p.id, side: "lower", unit: u }] : u >= 0.99 ? [{ id: p.id, side: "upper", unit: u }] : [];
  }).map(row => ({ restart: k + 1, ...row })));
  const f = bests.map(b => b.f);
  const mean = f.reduce((s, v) => s + v, 0) / f.length;
  const fSd = Math.sqrt(f.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, f.length - 1));
  return { objective_values: f, objective_mean: mean, objective_sd: fSd, spread, at_bounds: atBounds.flat() };
}

// ---- CLI --------------------------------------------------------------------------------------------------------------------------------------

const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const readStart = () => JSON.parse(readFileSync(new URL("./results/direct-start.json", import.meta.url), "utf8"));
const writeJson = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, `${JSON.stringify(value, null, 1)}\n`); };

async function context(argv) {
  return createContext({ packages: resolve(flag(argv, "--packages")), field: resolve(flag(argv, "--field")), startResult: readStart() });
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (command === "time" || command === "control") {
    const ctx = await context(rest);
    const out = flag(rest, "--out");
    const repeat = Number(flag(rest, "--repeat", command === "time" ? 3 : 1));
    const passes = [];
    for (let k = 0; k < repeat; k++) {
      const t0 = performance.now();
      const r = await evaluate(ctx, ctx.x0, { neutral: command === "control", names: command === "control" ? Object.keys(METRICS) : undefined });
      passes.push({ wall_s: (performance.now() - t0) / 1000, ...r });
    }
    const doc = { schema: `v09-t15-${command}-v1`, x0: ctx.x0, params: PARAMS.map(p => p.id), seeds: SEEDS, clips: CLIPS, passes };
    if (out) writeJson(out, doc); else process.stdout.write(`${JSON.stringify(doc, null, 1)}\n`);
    return 0;
  }
  if (command === "run") {
    const ctx = await context(rest);
    const restart = Number(flag(rest, "--restart"));
    const result = await runRestart({ dir: resolve(flag(rest, "--dir")), restart, evaluator: x => evaluate(ctx, x), budget: Number(flag(rest, "--budget", DE.maxEvaluations)),
      maxSeconds: Number(flag(rest, "--max-seconds", Infinity)), popSize: flag(rest, "--pop") ? Number(flag(rest, "--pop")) : undefined });
    process.stdout.write(`${JSON.stringify({ restart, ...result })}\n`);
    return result.done ? 0 : 3;
  }
  if (command === "profile" || command === "seeds") {
    const ctx = await context(rest);
    const dir = resolve(flag(rest, "--dir"));
    const out = resolve(flag(rest, "--out"));
    const doc = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : { schema: `v09-t15-${command}-v1`, rows: [] };
    const done = new Set(doc.rows.map(r => r.key));
    for (const restart of [1, 2, 3]) {
      const best = evaluatedPoints(dir, restart)[0];
      if (command === "seeds") {
        const key = `restart-${restart}`;
        if (done.has(key)) continue;
        const r = await evaluate(ctx, best.x, { seeds: REPORT_SEEDS });
        doc.rows.push({ key, restart, x: best.x, f_mrmin_42_44: best.f, per_seed_all: r.per_seed });
        writeJson(out, doc);
      } else {
        for (let j = 0; j < D; j++) for (let g = 0; g < 9; g++) {
          const key = `restart-${restart}-p${j}-g${g}`;
          if (done.has(key)) continue;
          const x = best.x.slice();
          x[j] = PARAMS[j].lo + (g / 8) * (PARAMS[j].hi - PARAMS[j].lo);
          const r = await evaluate(ctx, x);
          doc.rows.push({ key, restart, param: PARAMS[j].id, grid_index: g, value: x[j], f: r.f, per_seed: r.per_seed });
          writeJson(out, doc);
        }
      }
    }
    return 0;
  }
  if (command === "detail") { // the restart bests with the full per-seed, per-clip metrics (all objective terms and the reporting metrics)
    const ctx = await context(rest);
    const dir = resolve(flag(rest, "--dir"));
    const rows = [];
    for (const restart of [1, 2, 3]) {
      const best = evaluatedPoints(dir, restart)[0];
      const r = await evaluate(ctx, best.x, { names: Object.keys(METRICS) });
      rows.push({ restart, x: best.x, f: r.f, per_seed: r.per_seed, detail: r.detail });
    }
    writeJson(resolve(flag(rest, "--out")), { schema: "v09-t15-detail-v1", rows });
    return 0;
  }
  if (command === "nulls") { // controller note: null terms of each restart's top-5 (which includes the best), per seed, clip and term name
    const ctx = await context(rest);
    const dir = resolve(flag(rest, "--dir"));
    const rows = [];
    for (const restart of [1, 2, 3]) for (const [rank, point] of evaluatedPoints(dir, restart).slice(0, TOP_K).entries()) {
      const r = await evaluate(ctx, point.x);
      const counts = Object.fromEntries(TERMS.map(t => [t.metric, 0]));
      const where = [];
      for (const seedRow of r.detail) for (const clip of seedRow.clips) for (const t of TERMS) if (!finite(clip.metrics[t.metric])) { counts[t.metric]++; where.push({ seed: seedRow.seed, clip: clip.clip, term: t.metric }); }
      rows.push({ restart, rank: rank + 1, x: point.x, f_logged: point.f, f_recomputed: r.f, runs: r.detail.length * ctx.clips.length, null_counts: counts, null_where: where });
    }
    writeJson(resolve(flag(rest, "--out")), { schema: "v09-t15-nulls-v1", rows });
    return 0;
  }
  if (command === "summary") {
    const dir = resolve(flag(rest, "--dir"));
    const bests = [1, 2, 3].map(k => ({ restart: k, ...evaluatedPoints(dir, k)[0] }));
    const doc = { schema: "v09-t15-summary-v1", params: PARAMS.map(p => ({ id: p.id, unit: p.unit, lo: p.lo, hi: p.hi, basis: p.basis })), bests, ...summarise(bests) };
    const out = flag(rest, "--out");
    if (out) writeJson(resolve(out), doc); else process.stdout.write(`${JSON.stringify(doc, null, 1)}\n`);
    return 0;
  }
  console.error("usage: node research/v09/closed-loop-fit.mjs time|control|run|profile|seeds|detail|summary ... (see the file header)");
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) process.exitCode = await main(process.argv.slice(2));
