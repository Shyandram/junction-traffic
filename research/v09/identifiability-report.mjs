// v0.9 Task 16a: assembles the identifiability report, the two rankings per engine and the CF3 labels from the run files (T16a register rows
// T16a-2 to T16a-6 and the addendum). Reads result files only: no data, no simulation.
//
//   node research/v09/identifiability-report.mjs plan  --rj FILE --rs FILE --out POINTS_FILE        write the CF3 points (the leaders of the Junction rankings)
//   node research/v09/identifiability-report.mjs build --rj FILE --rs FILE --psumo FILE [--cf3 FILE] --out DIR      write identifiability.json and frozen-candidates-v1.json
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

import { SWAPS, cf3Label, isTestable } from "./cf3.mjs";
import { PARAMS as JPARAMS, REPORT_SEEDS, candidateOverride, loadBase, x0Of } from "./closed-loop-fit.mjs";
import { MATCH_TOL, STATUS, betterPoints, boundFlags, effectiveParameters, eliteCorrelation, mean, rUsInFittedSet, rankings, restartDispersion, sampleSd, verdict } from "./identifiability.mjs";
import { BOUNDS as SBOUNDS, COLUMNS as SCOLUMNS } from "./sumo-calibrate.mjs";
import { readEvaluationLog } from "./sumo-ankeng.mjs";

const here = new URL(".", import.meta.url).pathname;
const read = path => JSON.parse(readFileSync(path, "utf8"));
const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const sha = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const RES = name => join(here, "results", name);

const jBounds = JPARAMS.map(p => [p.lo, p.hi]);
const jNames = JPARAMS.map(p => p.id);

/** Rows of the re-score file with the Ankeng score of each engine joined on (T16a-3). */
export function joinAnkeng(engine, rescore) {
  if (engine === "junction") {
    const ank = read(RES("closed-loop-ankeng.json"));
    return rescore.rows.map(r => {
      const row = ank.rows.find(a => a.key === `${r.key}-seed-42`);
      if (!row) throw new Error(`no Ankeng row for ${r.key}`);
      if (JSON.stringify(row.x) !== JSON.stringify(r.x)) throw new Error(`${r.key}: parameter vector differs from the Ankeng row`);
      return { key: r.key, restart: r.restart, rank: r.rank, amit_f: r.f, amit_f_logged: r.f_logged, ankeng: row.objective, ankeng_note: "T15 re-score, seed 42 (scene has no seed-dependent trait)", x: r.x, per_seed_j: r.per_seed_j };
    });
  }
  const ank = read(RES("sumo-ankeng-rescore.json")).primary;
  return rescore.rows.map(r => {
    const s = ank.summary.find(a => a.job === r.key);
    if (!s) throw new Error(`no SUMO Ankeng summary for ${r.key}`);
    if (Math.abs(s.amit_f - r.f_logged) > MATCH_TOL) throw new Error(`${r.key}: T14b amit_f differs from the logged f`);
    return { key: r.key, restart: r.restart, rank: r.rank, amit_f: r.f, amit_f_logged: r.f_logged, ankeng: s.objective_mean, ankeng_note: "T14b primary setting, mean over seeds 42, 43, 44", x: r.x, per_seed_j: r.per_seed_j };
  });
}

function engineBlock(engine, rescore, profileRows, evals, bounds, names) {
  const rows = joinAnkeng(engine, rescore);
  const ranking = rankings(rows);
  const mismatches = rows.filter(r => !(Math.abs(r.amit_f - r.amit_f_logged) <= MATCH_TOL)).map(r => ({ key: r.key, rescored: r.amit_f, logged: r.amit_f_logged }));
  const nulls = rescore.rows.filter(r => r.nulls.length).map(r => ({ key: r.key, nulls: r.nulls.length }));
  const bests = rows.filter(r => r.rank === 1).sort((a, b) => a.restart - b.restart);
  const bestRestart = [...bests].sort((a, b) => a.amit_f - b.amit_f)[0];
  const seedJ = row => REPORT_SEEDS.map(s => row.per_seed_j[s]);
  const dispersion = { ...restartDispersion(bests.map(b => b.amit_f), seedJ(bestRestart)), best_restart: bestRestart.restart, restart_best_f: bests.map(b => b.amit_f), seed_noise_by_restart: Object.fromEntries(bests.map(b => [b.restart, sampleSd(seedJ(b))])) };
  const noise = dispersion.seed_noise_by_restart;
  const effective = effectiveParameters(profileRows, names, noise);
  const flagsByRestart = bests.map(b => ({ restart: b.restart, flags: boundFlags(b.x, bounds, names) }));
  const leaders = [...new Set([ranking.leader_amit_only, ranking.leader_combined])];
  const leaderFlags = Object.fromEntries(leaders.map(k => [k, boundFlags(rows.find(r => r.key === k).x, bounds, names)]));
  const correlation = eliteCorrelation(evals, bounds, names);
  const bestF = Object.fromEntries(bests.map(b => [b.restart, b.amit_f]));
  const spread = names.map((id, j) => { const u = bests.map(b => (b.x[j] - bounds[j][0]) / (bounds[j][1] - bounds[j][0])); return { id, restart_values: bests.map(b => b.x[j]), range_of_unit: Math.max(...u) - Math.min(...u) }; });
  const seedNoiseByCandidate = Object.fromEntries(rows.map(r => [r.key, sampleSd(seedJ(r))]));
  return { ranking, f_check: { tolerance: MATCH_TOL, mismatches, candidates: rows.length, null_candidates: nulls },
    dispersion, flags_by_restart: flagsByRestart, leader_flags: leaderFlags, effective, better_points: betterPoints(profileRows, bestF), correlation, spread,
    seed_noise_by_candidate: seedNoiseByCandidate, verdict: verdict({ dispersion, boundFlagsByRestart: flagsByRestart, effective, correlation, names }) };
}

function jointEvals(rows) { return rows.map(r => ({ restart: r.restart, f: r.f, x: r.x })); }

function cf3Block(doc, points) {
  const out = [];
  for (const point of points) {
    const rows = doc.rows.filter(r => r.point === point.label);
    const perSwap = SWAPS.map(swap => {
      const deltas = REPORT_SEEDS.map(seed => {
        const fit = rows.find(r => r.swap === "fit" && r.seed === seed);
        const sw = rows.find(r => r.swap === swap.id && r.seed === seed);
        if (!fit || !sw) throw new Error(`CF3 row missing: ${point.label} ${swap.id} ${seed}`);
        const clipMean = (row, name) => mean(Object.values(row.per_clip).map(c => c[name]));
        return { target: clipMean(sw, swap.target) - clipMean(fit, swap.target), all: Object.fromEntries(Object.keys(fit.per_clip[Object.keys(fit.per_clip)[0]]).map(name => [name, clipMean(sw, name) - clipMean(fit, name)])) };
      });
      const delta = DELTAS[swap.target];
      const label = cf3Label(deltas.map(d => d.target), delta, isTestable(swap));
      const allMeans = Object.fromEntries(Object.keys(deltas[0].all).map(name => [name, mean(deltas.map(d => d.all[name]))]));
      return { swap: swap.id, target: swap.target, cells: swap.cells, ...label, all_primary_mean_delta: allMeans };
    });
    out.push({ point: point.label, swaps: perSwap });
  }
  return out;
}

/** The locked amit deltas (docs/car-traffic-parity-results.md, 場址雜訊 δ); read from the locked protocol at build time. */
let DELTAS = null;
async function loadDeltas() {
  const { loadLockedProtocol } = await import("../../parity/protocol.mjs");
  const t = loadLockedProtocol().deltas.amit;
  DELTAS = Object.fromEntries(["headway_w1_s", "sub_half_second_share", "lead_mae_s", "exit_flow_wape_car", "exit_flow_wape_motorcycle", "travel_time_mae_s"].map(k => [k, t[k].value]));
  return DELTAS;
}

async function main(argv) {
  const [command, ...rest] = argv;
  const rj = read(resolve(flag(rest, "--rj")));
  const rs = read(resolve(flag(rest, "--rs")));
  if (command === "plan") {
    const block = rankings(joinAnkeng("junction", rj));
    const keys = [...new Set([block.leader_amit_only, block.leader_combined])];
    const points = keys.map(k => ({ label: k, x: rj.rows.find(r => r.key === k).x }));
    writeFileSync(resolve(flag(rest, "--out")), `${JSON.stringify(points, null, 1)}\n`);
    process.stdout.write(`${JSON.stringify({ leader_amit_only: block.leader_amit_only, leader_combined: block.leader_combined, points: keys })}\n`);
    return 0;
  }
  if (command === "build") {
    await loadDeltas();
    const psumo = read(resolve(flag(rest, "--psumo")));
    const outDir = resolve(flag(rest, "--out"));
    const jProfile = read(RES("closed-loop-profile.json")).rows.map(r => ({ restart: r.restart, param: r.param, value: r.value, f: r.f }));
    const sProfile = psumo.rows.map(r => ({ restart: r.restart, param: r.param, value: r.value, f: r.f }));
    const jEvals = [1, 2, 3].flatMap(k => readFileSync(RES(`closed-loop-restart-${k}-evals.jsonl`), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)));
    const sEvals = readEvaluationLog(RES("sumo-calibration-evaluations.jsonl.gz"));
    const junction = engineBlock("junction", rj, jProfile, jointEvals(jEvals), jBounds, jNames);
    const sumo = engineBlock("sumo", rs, sProfile, jointEvals(sEvals), SBOUNDS, SCOLUMNS);
    // K-521: does the candidate set carry any R_us member? (the fitted ids, and the keys of a real candidate override)
    const base = loadBase(read(RES("direct-start.json")));
    const override = candidateOverride(base, x0Of(base), { clip: "A03-01", seed: 42, r0: {} });
    const rUs = { junction_fitted_ids: jNames, sumo_fitted_ids: SCOLUMNS, matches: rUsInFittedSet([...jNames, ...SCOLUMNS]),
      closed_loop_override_keys: Object.keys(override), behaviour_keys: Object.keys(override.behaviour), has_interaction_block: "interaction" in override || "interaction" in override.behaviour };
    let cf3 = null;
    const cf3Path = flag(rest, "--cf3");
    if (cf3Path) {
      const doc = read(resolve(cf3Path));
      const points = [...new Set(doc.rows.map(r => r.point))].map(label => ({ label }));
      cf3 = cf3Block(doc, points);
    }
    const inputs = Object.fromEntries(["closed-loop-ankeng.json", "closed-loop-profile.json", "sumo-ankeng-rescore.json", "sumo-calibration-evaluations.jsonl.gz", "closed-loop-restart-1-evals.jsonl", "closed-loop-restart-2-evals.jsonl", "closed-loop-restart-3-evals.jsonl"].map(n => [`research/v09/results/${n}`, sha(RES(n))]));
    writeFileSync(join(outDir, "identifiability.json"), `${JSON.stringify({ schema: "v09-t16a-identifiability-v1", seeds: REPORT_SEEDS, junction, sumo, cf3, r_us: rUs, input_sha256: inputs }, null, 1)}\n`);
    const slim = block => ({ leader_amit_only: block.ranking.leader_amit_only, leader_combined: block.ranking.leader_combined, leaders_agree: block.ranking.leaders_agree,
      margin_amit_only: block.ranking.margin_amit_only, margin_combined: block.ranking.margin_combined, spearman_amit_vs_ankeng: block.ranking.spearman_amit_vs_ankeng,
      table: block.ranking.table.map(r => ({ key: r.key, restart: r.restart, rank: r.rank, amit_f: r.amit_f, amit_f_logged: r.amit_f_logged, ankeng: r.ankeng, s_combined: r.s, rank_amit_only: r.rank_amit_only, rank_combined: r.rank_combined, x: r.x })),
      f_check: block.f_check });
    writeFileSync(join(outDir, "frozen-candidates-v1.json"), `${JSON.stringify({ schema: "v09-t16a-frozen-candidates-v1", status: STATUS,
      note: "No single point is frozen. Two rankings per engine: (a) AMIT f only; (b) AMIT f + Ankeng combination (controller ruling after T15, item 3). The Ankeng 2025-04-14 score is suspected to measure scene construction; the scene audit and T15b decide.",
      junction_columns: jNames, sumo_columns: SCOLUMNS, junction: slim(junction), sumo: slim(sumo), input_sha256: inputs }, null, 1)}\n`);
    process.stdout.write(`${JSON.stringify({ written: ["identifiability.json", "frozen-candidates-v1.json"] })}\n`);
    return 0;
  }
  console.error("usage: node research/v09/identifiability-report.mjs plan|build ... (see the file header)");
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) process.exitCode = await main(process.argv.slice(2));
