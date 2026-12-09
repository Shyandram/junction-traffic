// v0.9 Task 16a: the runs of the identifiability report (calibration data only: AMIT A03-01..03). Registered before any run:
// docs/superpowers/research/2026-12-09-v09-rules-register.md, "T16a 登記". Every heavy call goes under flock + thermal-run (see the task brief).
//
//   node research/v09/identifiability-run.mjs rescore-junction --packages DIR --field DIR --dir DE_DIR --out FILE [--max-seconds S]
//   node research/v09/identifiability-run.mjs rescore-sumo     --packages DIR --field DIR --out FILE [--max-seconds S]
//   node research/v09/identifiability-run.mjs profile-sumo     --packages DIR --field DIR --out FILE [--max-seconds S]
//   node research/v09/identifiability-run.mjs cf3              --packages DIR --field DIR --points FILE --out FILE [--max-seconds S]
// All are resumable (rows keyed). Exit 3 = not finished. No data fragment is printed or stored: parameters and scores only.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

import { METRICS, blocks } from "../../parity/amit-metrics.mjs";
import { junctionCppRun } from "../../parity/amit-run-cpp.mjs";
import { sumoRun } from "../../parity/amit-run.mjs";
import { loadLockedProtocol } from "../../parity/protocol.mjs";
import { readLockedFieldRun } from "../../parity/experiment.mjs";
import { SWAPS, swapOverride } from "./cf3.mjs";
import { CLIPS, REPORT_SEEDS, SEEDS, TOP_K, candidateOverride, createContext, evaluatedPoints } from "./closed-loop-fit.mjs";
import { clipScore, mrmin, runTerms } from "./objective.mjs";
import { BOUNDS as SUMO_BOUNDS, COLUMNS as SUMO_COLUMNS, variantOf } from "./sumo-calibrate.mjs";
import { readEvaluationLog, selectCandidates } from "./sumo-ankeng.mjs";

const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const writeJson = (path, doc) => writeFileSync(path, `${JSON.stringify(doc, null, 1)}\n`);
const loadDoc = (path, schema) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { schema, rows: [] });
const PRIMARY = ["headway_w1_s", "sub_half_second_share", "lead_mae_s", "exit_flow_wape_car", "exit_flow_wape_motorcycle", "travel_time_mae_s"];
const num = v => (Number.isFinite(v) ? v : null);

/** The per-seed table of one candidate: terms per clip, clip scores, per-seed score (clip mean), and the MRMin over SEEDS. `runOne(seed, clip)` -> run. */
async function scoreCandidate(runOne, fields, caches, seeds) {
  const perSeed = {};
  const detail = {};
  const scores = {};
  for (const seed of seeds) {
    detail[seed] = {};
    scores[seed] = [];
    for (const clip of CLIPS) {
      const run = await runOne(seed, clip);
      const terms = runTerms(run, fields.get(clip), caches.get(clip));
      detail[seed][clip] = { terms: Object.fromEntries(Object.entries(terms).map(([k, v]) => [k, num(v)])), collisions: run.collisions ?? null };
      scores[seed].push(clipScore(terms));
    }
    perSeed[seed] = scores[seed].reduce((a, b) => a + b, 0) / scores[seed].length;
  }
  const mr = mrmin(Object.fromEntries(SEEDS.map(s => [s, scores[s]])));
  const nulls = seeds.flatMap(seed => CLIPS.flatMap(clip => Object.entries(detail[seed][clip].terms).filter(([, v]) => v === null).map(([k]) => ({ seed, clip, term: k }))));
  return { f: num(mr.objective), per_seed_j: Object.fromEntries(Object.entries(perSeed).map(([k, v]) => [k, num(v)])), detail, nulls };
}

const fieldsAndCaches = (field, protocol) => {
  const fields = new Map(CLIPS.map(clip => [clip, readLockedFieldRun(join(field, `${clip}.json`), protocol.inputs.field_runs.find(row => row.clip === clip), clip)]));
  return { fields, caches: new Map(CLIPS.map(clip => [clip, new Map()])) };
};

async function rescoreJunction(argv) {
  const packages = resolve(flag(argv, "--packages")), field = resolve(flag(argv, "--field")), dir = resolve(flag(argv, "--dir")), out = resolve(flag(argv, "--out"));
  const maxSeconds = Number(flag(argv, "--max-seconds", Infinity));
  const start = JSON.parse(readFileSync(new URL("./results/direct-start.json", import.meta.url), "utf8"));
  const protocol = loadLockedProtocol();
  const ctx = createContext({ packages, field, startResult: start, protocol });
  const { fields, caches } = fieldsAndCaches(field, protocol);
  const doc = loadDoc(out, "v09-t16a-rescore-junction-v1");
  const done = new Set(doc.rows.map(r => r.key));
  const t0 = performance.now();
  for (const restart of [1, 2, 3]) for (const [rank, point] of evaluatedPoints(dir, restart).slice(0, TOP_K).entries()) {
    const key = `restart-${restart}-rank-${rank + 1}`;
    if (done.has(key)) continue;
    if ((performance.now() - t0) / 1000 > maxSeconds) { writeJson(out, doc); return 3; }
    const clipRows = new Map(ctx.clips.map(c => [c.clip, c]));
    const runOne = (seed, clip) => {
      const row = clipRows.get(clip);
      return junctionCppRun(row.manifest, { variant: "R0", seed: null, closedLoop: candidateOverride(ctx.base, point.x, { clip, seed, r0: row.r0 }), behaviourLegacy: "off" });
    };
    const r = await scoreCandidate(runOne, fields, caches, REPORT_SEEDS);
    doc.rows.push({ key, restart, rank: rank + 1, f_logged: point.f, x: point.x, ...r });
    writeJson(out, doc);
  }
  return 0;
}

async function rescoreSumo(argv) {
  const packages = resolve(flag(argv, "--packages")), field = resolve(flag(argv, "--field")), out = resolve(flag(argv, "--out"));
  const maxSeconds = Number(flag(argv, "--max-seconds", Infinity));
  const protocol = loadLockedProtocol();
  const { fields, caches } = fieldsAndCaches(field, protocol);
  const candidates = selectCandidates(readEvaluationLog(new URL("./results/sumo-calibration-evaluations.jsonl.gz", import.meta.url).pathname));
  const doc = loadDoc(out, "v09-t16a-rescore-sumo-v1");
  const done = new Set(doc.rows.map(r => r.key));
  const t0 = performance.now();
  for (const c of candidates) {
    if (done.has(c.key)) continue;
    if ((performance.now() - t0) / 1000 > maxSeconds) { writeJson(out, doc); return 3; }
    const variant = variantOf(c.x, c.key);
    const runOne = (seed, clip) => sumoRun(join(packages, `${clip}-line12`, "manifest.json"), { variant, seed });
    const r = await scoreCandidate(runOne, fields, caches, REPORT_SEEDS);
    doc.rows.push({ key: c.key, restart: c.restart, rank: c.rank, f_logged: c.amit_f, x: c.x, ...r });
    writeJson(out, doc);
  }
  return 0;
}

/** SUMO one-dimensional profiles (T16a-4c): 3 restart bests x 14 parameters x 9 equally spaced points; objective as in the search (seeds 42-44, MRMin). */
async function profileSumo(argv) {
  const packages = resolve(flag(argv, "--packages")), field = resolve(flag(argv, "--field")), out = resolve(flag(argv, "--out"));
  const maxSeconds = Number(flag(argv, "--max-seconds", Infinity));
  const protocol = loadLockedProtocol();
  const { fields, caches } = fieldsAndCaches(field, protocol);
  const bests = selectCandidates(readEvaluationLog(new URL("./results/sumo-calibration-evaluations.jsonl.gz", import.meta.url).pathname)).filter(c => c.rank === 1);
  const doc = loadDoc(out, "v09-t16a-profile-sumo-v1");
  const done = new Set(doc.rows.map(r => r.key));
  const t0 = performance.now();
  for (const best of bests) for (let j = 0; j < SUMO_COLUMNS.length; j++) for (let g = 0; g < 9; g++) {
    const key = `restart-${best.restart}-p${j}-g${g}`;
    if (done.has(key)) continue;
    if ((performance.now() - t0) / 1000 > maxSeconds) { writeJson(out, doc); return 3; }
    const x = best.x.slice();
    x[j] = SUMO_BOUNDS[j][0] + (g / 8) * (SUMO_BOUNDS[j][1] - SUMO_BOUNDS[j][0]);
    const variant = variantOf(x, key);
    const r = await scoreCandidate((seed, clip) => sumoRun(join(packages, `${clip}-line12`, "manifest.json"), { variant, seed }), fields, caches, SEEDS);
    doc.rows.push({ key, restart: best.restart, param: SUMO_COLUMNS[j], grid_index: g, value: x[j], f: r.f, per_seed_j: r.per_seed_j, nulls: r.nulls.length });
    writeJson(out, doc);
  }
  return 0;
}

/** CF3 (T16a-5): per point, the fit and each class-label swap on seeds 42..51 x A03 clips; every primary measure in its own unit, per clip. */
async function cf3(argv) {
  const packages = resolve(flag(argv, "--packages")), field = resolve(flag(argv, "--field")), out = resolve(flag(argv, "--out"));
  const points = JSON.parse(readFileSync(resolve(flag(argv, "--points")), "utf8")); // [{ label, x }]
  const maxSeconds = Number(flag(argv, "--max-seconds", Infinity));
  const start = JSON.parse(readFileSync(new URL("./results/direct-start.json", import.meta.url), "utf8"));
  const protocol = loadLockedProtocol();
  const ctx = createContext({ packages, field, startResult: start, protocol });
  const doc = loadDoc(out, "v09-t16a-cf3-v1");
  const done = new Set(doc.rows.map(r => r.key));
  const t0 = performance.now();
  for (const point of points) for (const swap of [null, ...SWAPS.map(s => s.id)]) for (const seed of REPORT_SEEDS) {
    const key = `${point.label}|${swap ?? "fit"}|${seed}`;
    if (done.has(key)) continue;
    if ((performance.now() - t0) / 1000 > maxSeconds) { writeJson(out, doc); return 3; }
    const perClip = {};
    for (const row of ctx.clips) {
      const closedLoop = swapOverride(ctx.base, point.x, { clip: row.clip, seed, r0: row.r0, swap });
      const run = await junctionCppRun(row.manifest, { variant: "R0", seed: null, closedLoop, behaviourLegacy: "off" });
      perClip[row.clip] = Object.fromEntries(PRIMARY.map(name => [name, num(METRICS[name].error([run], row.fieldRun, METRICS[name].block ? blocks(row.fieldRun, METRICS[name].block) : []))]));
    }
    doc.rows.push({ key, point: point.label, swap: swap ?? "fit", seed, per_clip: perClip });
    writeJson(out, doc);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const [command, ...argv] = process.argv.slice(2);
  const table = { "rescore-junction": rescoreJunction, "rescore-sumo": rescoreSumo, "profile-sumo": profileSumo, cf3 };
  if (!table[command]) { console.error("usage: node research/v09/identifiability-run.mjs rescore-junction|rescore-sumo|profile-sumo|cf3 ... (see the file header)"); process.exitCode = 2; }
  else process.exitCode = await table[command](argv);
}
