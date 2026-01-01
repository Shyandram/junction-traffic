// v0.7 T2: collects the per-run JSON files of `lockup-run.mjs` into the machine-readable record
// `docs/superpowers/research/2026-12-10-v07-lockup-baseline.json` (the file T4's lockup test reads) and prints the tables.
//
//   node research/v07/lockup-report.mjs [--in <dir>] [--out <json>] [--write]
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { decideConclusion } from "./lockup-conclusion.mjs";
import { LOCKUP_SEEDS, LOCKUP_SETTINGS } from "./lockup-scene.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const RECORD_PATH = join(ROOT, "docs", "superpowers", "research", "2026-12-10-v07-lockup-baseline.json");

const read = path => JSON.parse(readFileSync(path, "utf8"));
const sum = (rows, pick) => rows.reduce((total, row) => total + pick(row), 0);
const round = (value, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;

export function summariseRun(run) {
  const m = run.metrics;
  return {
    name: `${run.setting}-s${run.seed}`, setting: run.setting, seed: run.seed, stream_sha256: run.stream_sha256, package_sha256: run.package_sha256,
    vehicles_completed: m.vehicles_completed, longest_no_completion_s: m.longest_no_completion_s,
    max_pending_age_s: m.max_pending_age_s, over_bound_pedestrians: m.over_bound_pedestrians, over_bound_vehicle_limited: m.over_bound_vehicle_limited,
    pedestrians_requested: sum(m.per_crosswalk, row => row.pedestrians_requested), pedestrians_completed: sum(m.per_crosswalk, row => row.completed),
    pedestrians_pending_at_end: sum(m.per_crosswalk, row => row.still_pending_at_end),
    pedestrian_contacts: m.pedestrian_contacts, mutual_wait_pairs: m.mutual_wait_pairs, max_mutual_wait_s: m.max_mutual_wait_s,
    max_stationary_walker_s: m.max_stationary_walker_s, max_vehicle_pedestrian_wait_s: m.max_vehicle_pedestrian_wait_s,
    per_crosswalk: m.per_crosswalk.map(row => ({ id: row.id, longest_no_completion_s: row.longest_no_completion_s, max_pending_age_s: row.max_pending_age_s,
      requested: row.pedestrians_requested, completed: row.completed, over_bound: row.over_bound, vehicle_limited: row.over_bound_vehicle_limited,
      wait_seconds_by_cause: row.wait_seconds_by_cause })),
    per_approach: m.per_approach, stalls: m.stalls, stall_causes: m.stall_causes,
  };
}

export function buildRecord(dir) {
  const runs = [];
  for (const setting of Object.keys(LOCKUP_SETTINGS)) for (const seed of LOCKUP_SEEDS) {
    const path = join(dir, `${setting}-s${seed}.json`);
    runs.push(summariseRun(read(path)));
  }
  const controls = Object.fromEntries(readdirSync(dir).filter(name => /^(pcA|pcB|pcC|age-.*)\.json$/.test(name)).map(name => {
    const run = read(join(dir, name));
    const m = run.metrics;
    return [name.replace(/\.json$/, ""), { stream_sha256: run.stream_sha256, blockers: run.blockers ?? null, vehicles_completed: m.vehicles_completed,
      longest_no_completion_s: m.longest_no_completion_s, max_pending_age_s: m.max_pending_age_s, per_approach: m.per_approach,
      stalls: m.stalls.map(stall => ({ scope: stall.scope, id: stall.id, length_s: stall.length_s, cause: stall.cause, root: stall.root })), stall_causes: m.stall_causes,
      max_stationary_walker_s: m.max_stationary_walker_s, max_vehicle_pedestrian_wait_s: m.max_vehicle_pedestrian_wait_s, mutual_wait_pairs: m.mutual_wait_pairs }];
  }));
  const bySetting = Object.fromEntries(Object.keys(LOCKUP_SETTINGS).map(setting => {
    const rows = runs.filter(row => row.setting === setting);
    return [setting, {
      runs: rows.length, vehicles_completed: sum(rows, row => row.vehicles_completed), longest_no_completion_s: Math.max(...rows.map(row => row.longest_no_completion_s)),
      max_pending_age_s: Math.max(...rows.map(row => row.max_pending_age_s)), over_bound_pedestrians: sum(rows, row => row.over_bound_pedestrians),
      over_bound_vehicle_limited: sum(rows, row => row.over_bound_vehicle_limited), pedestrians_requested: sum(rows, row => row.pedestrians_requested),
      pedestrians_completed: sum(rows, row => row.pedestrians_completed), pedestrians_pending_at_end: sum(rows, row => row.pedestrians_pending_at_end),
      pedestrian_contacts: sum(rows, row => row.pedestrian_contacts), stalls: sum(rows, row => row.stalls.length), mutual_wait_pairs: sum(rows, row => row.mutual_wait_pairs),
      wait_seconds_by_cause: Object.fromEntries(["walker_active", "signal_not_green", "vehicle_blocked"].map(cause =>
        [cause, round(sum(rows, row => sum(row.per_crosswalk, cw => cw.wait_seconds_by_cause[cause])))])),
    }];
  }));
  const first = read(join(dir, `default-s1.json`));
  return {
    schema: "v07-lockup-baseline-1",
    plan_task: "T2",
    rule: "register K-239 with the K-242 supplement; literal K-239 text in conclusion.literal_k203",
    scene: "sandboxPackage junction, Studio defaults (crashPhysics world-v1), 1800 s, seeds 1 to 12, settings default, heavy30, ped2 (K-230)",
    core_cli_sha256: first.cli_sha256,
    conclusion: decideConclusion(runs),
    by_setting: bySetting, controls, runs,
  };
}

async function main(argv) {
  const { values } = parseArgs({ args: argv, options: { in: { type: "string" }, out: { type: "string" }, write: { type: "boolean" } } });
  const record = buildRecord(values.in ?? join(ROOT, ".verification", "v07", "lockup"));
  console.log(JSON.stringify({ by_setting: record.by_setting, conclusion: record.conclusion, controls: record.controls }, null, 1));
  if (values.write) writeFileSync(values.out ?? RECORD_PATH, `${JSON.stringify(record, null, 1)}\n`);
}

export { main };
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) await main(process.argv.slice(2));
