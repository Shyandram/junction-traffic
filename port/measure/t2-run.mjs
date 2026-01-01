// AV port P2, Task 8: the T2 runs (plan R15). runEgoComparison (research/exploration-ego-compare.mjs) for dev seeds 1–5 x
// {open, closure} on long-corridor/10km, one junction-result-v1 record per run.
//
//   node port/measure/t2-run.mjs --out <file> [--ledger <file>]
//
// <file> holds a JSON array of the 10 records. Each run's trial is port/suite/long-corridor.mjs's 10 km template at that seed
// (its derived trial seed and ego entry tick) with closure false or true; runEgoComparison fixes unload: false and
// preload: true (R15), so T2 is judged for that configuration only. The runs are not timed; each starts on a quiet host (R16
// as amended by P2-T1f), and the waits are booked in the wait ledger under task-8-m4.
import { mkdirSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

import { DEFAULT_LEDGER, P2_BUDGET_MS, TASK_BUDGET_MS, appendLedger, readLedger, spent } from "./m1-step-cost.mjs";
import { buildLongScenario } from "../suite/long-corridor.mjs";

export const T2_SCENARIO = "long-corridor/10km";
export const T2_SEEDS = Object.freeze([1, 2, 3, 4, 5]);
const TASK = "task-8-m4";

// One run's record fields from runEgoComparison's result (R18: finite metrics only; null bias and WAPE stay in measurement).
export function t2Fields({ seed, closure, trialOptions, result }) {
  const wapes = Object.values(result.t2.flow_wape).filter(Number.isFinite);
  const metrics = [
    { name: "ego_error", value: result.t2.ego_error, unit: null, source: "|hybrid − all-micro| / all-micro ego travel time (R15)" },
    { name: "hybrid_ego_travel_s", value: result.hybrid.ego_travel_s, unit: "s", source: "hybrid arm: goal tick − spawn tick" },
    { name: "full_micro_ego_travel_s", value: result.full_micro.ego_travel_s, unit: "s", source: "all-micro arm: goal tick − spawn tick" },
    ...(wapes.length ? [{ name: "max_flow_wape", value: Math.max(...wapes), unit: null,
      source: "largest finite detector WAPE, Σ|h − m| / Σm over 3000-tick bins (R15)" }] : []),
    ...(Number.isFinite(result.t2.all_trip_bias) ? [{ name: "all_trip_bias", value: result.t2.all_trip_bias, unit: null,
      source: "(hybrid − all-micro) / all-micro mean travel time of trips completed by the all-micro ego's goal" }] : []),
  ].filter(metric => Number.isFinite(metric.value));
  return {
    runId: `t2/10km/seed-${seed}/${closure ? "closure" : "open"}`,
    parameters: { scenario_id: T2_SCENARIO, seed, closure, trial_options: trialOptions, unload: false, preload: true },
    metrics,
    measurement: { t2: result.t2, hybrid: result.hybrid, full_micro: result.full_micro, depends_on: ["C-152", "C-154"],
      scope: "T2 is judged for unload: false, preload: true only (R15); it does not transfer to the unloading configuration" },
  };
}

async function main(values) {
  const { buildMeasureRecord, snapshotProvenance, waitForQuietHost } = await import("./record.mjs");
  const { runEgoComparison } = await import("../../research/exploration-ego-compare.mjs");
  if (!values.out) throw new Error("--out is required");
  const out = resolve(values.out);
  const ledgerPath = resolve(values.ledger ?? DEFAULT_LEDGER);
  const records = [];
  for (const seed of T2_SEEDS) {
    for (const closure of [false, true]) {
      const startedAt = new Date();
      const loadStart = loadavg();
      const ledger = readLedger(ledgerPath);
      const remaining = Math.min(TASK_BUDGET_MS - spent(ledger, TASK), P2_BUDGET_MS - spent(ledger));
      const loadSeries = [];
      let loads = null;
      const waitStart = Date.now();
      const quiet = remaining > 0 && await waitForQuietHost({ maxWaitMs: remaining, onCheck: check => {
        loads = check.loads;
        loadSeries.push({ at: new Date().toISOString(), load: check.load, load5: check.load5 });
      } });
      const waitedMs = Date.now() - waitStart;
      appendLedger(ledgerPath, { task: TASK, cell: `t2/${seed}/${closure ? "closure" : "open"}`, repeat: 1, waited_ms: waitedMs,
        discarded_ms: 0, at: new Date().toISOString() });
      const trialOptions = { ...buildLongScenario(T2_SCENARIO, seed).trialOptions, closure };
      let fields, status = "done", error = null;
      if (!quiet) {
        status = "failed";
        error = "host_busy";
        fields = { runId: `t2/10km/seed-${seed}/${closure ? "closure" : "open"}`, parameters: { scenario_id: T2_SCENARIO, seed, closure,
          trial_options: trialOptions }, metrics: [], measurement: {} };
      } else {
        try {
          fields = t2Fields({ seed, closure, trialOptions, result: runEgoComparison(trialOptions) });
        } catch (thrown) {
          status = "failed";
          error = thrown.message;
          fields = { runId: `t2/10km/seed-${seed}/${closure ? "closure" : "open"}`, parameters: { scenario_id: T2_SCENARIO, seed,
            closure, trial_options: trialOptions }, metrics: [], measurement: {} };
        }
      }
      records.push(buildMeasureRecord({ experimentId: "av-port-p2/t2-run", runId: fields.runId, entry: "port/measure/t2-run.mjs",
        parameters: fields.parameters, seed, status, error, startedAt, endedAt: new Date(), metrics: fields.metrics,
        measurement: { ...fields.measurement, load_series: loadSeries, waited_ms: waitedMs,
          repeats: [{ repeat: 1, loadavg_at_start: loads ?? loadavg() }], loadavg_start: loadStart, loadavg_end: loadavg() },
        provenanceAtRecord: await snapshotProvenance() }));
    }
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(records, null, 2)}\n`);
  return records;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: "string" }, ledger: { type: "string" } } });
  try {
    const records = await main(values);
    process.stdout.write(`${records.map(record => `${record.run_id} ${record.status}`).join("\n")}\n`);
    if (records.some(record => record.status !== "done")) process.exitCode = 2;
  } catch (error) {
    process.stderr.write(`${error.stack ?? error.message}\n`);
    process.exitCode = 1;
  }
}
