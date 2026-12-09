// v0.9 Task 14, first item: why entry_speed_mae_mps is 0.2-0.7 m/s for SUMO and 4-9 m/s for Junction (T7 baseline).
// Diagnostic only (no fitting, no verdict). Reads the calibration clips A03-01..03 through the ledger-checked package loaders
// (parity/amit-run.mjs, parity/amit-run-cpp.mjs); prints aggregates only, never rows of the field data.
//
// The metric (parity/amit-metrics.mjs entrySpeedError) is mean |admitted_mps - field_entry_mps| over admitted requests with a field
// speed. admitted_mps is the speed of the vehicle in its first observation after admission (Junction: the spawn tick's observation;
// SUMO: its first FCD sample). The diagnostic splits it by admission on time (spawn_s equal to request_s) and delayed.
//
// Usage: node research/v09/entry-speed-check.mjs --packages DIR --out FILE [--clips A03-01,A03-02,A03-03]
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { junctionCppRun } from "../../parity/amit-run-cpp.mjs";
import { sumoRun } from "../../parity/amit-run.mjs";
import { experimentOutcomes, jobSpecs, loadExperiment, planRuns } from "../../parity/experiment.mjs";
import { loadLockedProtocol } from "../../parity/protocol.mjs";

const finite = v => typeof v === "number" && Number.isFinite(v);
const mean = values => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const EPS = 1e-9;

/** Pure. Aggregates of one run's admissions (the entry-speed error split by on-time and delayed admission). */
export function entrySpeedBreakdown(admissions) {
  const admitted = admissions.filter(row => finite(row.admitted_mps));
  const scored = admitted.filter(row => finite(row.field_entry_mps));
  const delayed = row => row.spawn_s - row.request_s > EPS;
  const err = rows => mean(rows.map(row => Math.abs(row.admitted_mps - row.field_entry_mps)));
  const part = rows => ({ n: rows.length, mae_mps: err(rows), mean_admitted_mps: mean(rows.map(r => r.admitted_mps)),
    mean_field_entry_mps: mean(rows.map(r => r.field_entry_mps)), mean_requested_mps: mean(rows.map(r => r.requested_mps)),
    share_admitted_at_zero: rows.length ? rows.filter(r => r.admitted_mps < 0.05).length / rows.length : null });
  return { requests: admissions.length, admitted: admitted.length, scored: scored.length,
    delayed_share: scored.length ? scored.filter(delayed).length / scored.length : null,
    mae_mps: err(scored), on_time: part(scored.filter(r => !delayed(r))), delayed: part(scored.filter(delayed)),
    requested_vs_field_mae_mps: mean(scored.filter(r => finite(r.requested_mps)).map(r => Math.abs(r.requested_mps - r.field_entry_mps))) };
}

async function main(argv) {
  const packages = resolve(flag(argv, "--packages"));
  const out = flag(argv, "--out");
  const clips = flag(argv, "--clips", "A03-01,A03-02,A03-03").split(",");
  const protocol = loadLockedProtocol();
  const experiment = loadExperiment("E3", { protocol });
  const outcomes = experimentOutcomes(experiment, protocol);
  // The resolved variant specs exactly as the E3 job planner hands them to the runners.
  const jobs = jobSpecs(planRuns(experiment, protocol, outcomes), experiment, protocol, { outDir: "x", recordsDir: "y", outcomes });
  const specOf = (clip, engine, name) => jobs.find(job => job.clip === clip && job.engine === engine && job.variant.name === name)?.variant;
  const result = { clips: {} };
  for (const clip of clips) {
    const manifest = resolve(packages, `${clip}-line12`, "manifest.json");
    const closedLoop = specOf(clip, "junction", "R0").closed_loop;
    const junction = await junctionCppRun(manifest, { variant: "R0", seed: null, closedLoop, behaviourLegacy: "pre-g27" });
    const sumoSpec = specOf(clip, "sumo", "default");
    const sumo = await sumoRun(manifest, { variant: sumoSpec, seed: 42 });
    result.clips[clip] = { junction: entrySpeedBreakdown(junction.admissions), sumo: entrySpeedBreakdown(sumo.admissions), sumo_variant: sumoSpec };
  }
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result.clips, (k, v) => (typeof v === "number" ? Number(v.toFixed(3)) : v), 1));
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) await main(process.argv.slice(2));
