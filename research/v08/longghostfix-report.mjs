// v0.8 T8 step 6: the table and the K-425 verdict of the comparison arm, from the run records of `longghostfix-run.mjs` (pure; reads files only in the CLI).
//
//   node research/v08/longghostfix-report.mjs <dir>        <dir> holds <name>.json and <name>-repeat.json (the second fresh process of the L3 check)
//
// The verdict rule is rules register K-482 (written before any arm ran): the sample (B-RULE, heavy, 10 km and 100 km, seeds 1 to 3, 6 runs) adopts the arm only when
// valid >= 5 AND valid_strict >= 5 AND L1, L2, L3 and L5 are `pass` in every one of the six runs. L4 is `not_applicable` below 500 km and is not part of the rule.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { evaluateLongGates } from "../v05/longrun-gates.mjs";
import { COUPLING } from "./seed-guard.mjs";
import { validStrictOf } from "./longghostfix-run.mjs";
import { CONFIRM_R2_SEEDS } from "./seed-guard-r2.mjs";

const REQUIRED_PASS = ["L1", "L2", "L3", "L5"];

/** One run of the table: the stored record, its repeat, the gates re-evaluated with the repeat, valid and valid_strict recomputed from the counters. */
export function rowOf(name, record, repeat) {
  const long = record.long;
  const gates = evaluateLongGates({ long, benchmark: { end_reason: record.end_reason } }, repeat ? { repeat: { stream_sha256: repeat.long.stream_sha256 } } : {});
  const validRecomputed = (long.front_congested_ticks ?? 0) < 100 && (long.rear_blocked_ticks ?? 0) < 100 && (long.entry_unsafe_gap?.forced ?? 0) < 1;
  return { name, arm: record.arm, scenario: record.args.scenario, seed: record.args.seed, planner: record.args.planner, demand: record.args.demand, valid: Boolean(long.valid),
    valid_recomputed: validRecomputed, valid_strict: validStrictOf(long), forced: long.entry_unsafe_gap.forced, forced_by_edge: long.forced_by_edge, rear_blocked_ticks: long.rear_blocked_ticks,
    front_congested_ticks: long.front_congested_ticks, end_reason: record.end_reason, realtime_factor: long.realtime_factor,
    gates: Object.fromEntries(Object.entries(gates).map(([id, g]) => [id, g.status])), ghost_fix: long.ghost_fix ?? null, stream_sha256: long.stream_sha256, repeat_equal: repeat ? repeat.long.stream_sha256 === long.stream_sha256 : null };
}

/** The K-425 / K-482 verdict over the sample rows (B-RULE, heavy, seeds 1 to 3, 10 km and 100 km). */
export function verdictOf(rows, { roundsOpen = false } = {}) {
  const sample = rows.filter(r => r.planner === "B-RULE" && r.demand === "heavy" && COUPLING.sample_seeds.includes(r.seed) && ["long-freeway/10km", "long-freeway/100km"].includes(r.scenario));
  const validN = sample.filter(r => r.valid).length, strictN = sample.filter(r => r.valid_strict).length;
  const gatesOk = sample.every(r => REQUIRED_PASS.every(id => r.gates[id] === "pass"));
  const complete = sample.length === COUPLING.samples;
  const adopt = complete && validN >= COUPLING.target_valid && strictN >= COUPLING.target_valid_strict && gatesOk;
  return { rule: "K-425, K-482", sample_runs: sample.length, expected_runs: COUPLING.samples, valid: validN, valid_strict: strictN, gates_ok: gatesOk, complete,
    adopt, rounds_open: roundsOpen, text: `in-sample ${validN}/6 valid, ${strictN}/6 valid_strict${gatesOk ? "" : ", a gate L1, L2, L3 or L5 is not pass"}${complete ? "" : ", the sample is incomplete"}` };
}

/** Rule round 2 (K-492): the confirmation count of one arm over the seeds 101 to 103 (B-RULE, heavy, 10 km and 100 km, 6 runs): valid_strict out of 6, with valid and the L1, L2, L3, L5 gates beside it. Reported, never a rule. */
export function confirmationOf(rows, seeds = CONFIRM_R2_SEEDS) {
  const set = rows.filter(r => r.planner === "B-RULE" && r.demand === "heavy" && seeds.includes(r.seed) && ["long-freeway/10km", "long-freeway/100km"].includes(r.scenario));
  const strictN = set.filter(r => r.valid_strict).length, validN = set.filter(r => r.valid).length;
  const gatesOk = set.every(r => REQUIRED_PASS.every(id => r.gates[id] === "pass"));
  return { rule: "K-492", runs: set.length, expected_runs: 2 * seeds.length, valid: validN, valid_strict: strictN, gates_ok: gatesOk, reached: set.length === 2 * seeds.length && strictN >= COUPLING.target_valid_strict,
    forced: set.reduce((sum, r) => sum + r.forced, 0), min_realtime_factor: set.length ? Math.min(...set.map(r => r.realtime_factor)) : null, text: `confirmation ${strictN}/${2 * seeds.length} valid_strict, ${validN}/${2 * seeds.length} valid` };
}

export function readDir(dir) {
  const names = readdirSync(dir).filter(f => f.endsWith(".json") && !f.endsWith("-repeat.json") && f !== "verdict.json" && f !== "table.json");
  return names.map(file => {
    const name = file.replace(/\.json$/, "");
    const record = JSON.parse(readFileSync(join(dir, file), "utf8"));
    let repeat = null;
    try { repeat = JSON.parse(readFileSync(join(dir, `${name}-repeat.json`), "utf8")); } catch { /* the L3 repeat is missing: L3 stays not_run */ }
    return rowOf(name, record, repeat);
  }).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2];
  const rows = readDir(dir);
  const arms = [...new Set(rows.map(r => r.arm))];
  const confirm = process.argv.includes("--confirm-r2");
  const out = { rows, verdict: Object.fromEntries(arms.map(arm => [arm, (confirm ? confirmationOf : verdictOf)(rows.filter(r => r.arm === arm))])) };
  writeFileSync(join(dir, "table.json"), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out.verdict, null, 1));
}
