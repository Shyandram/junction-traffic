// v0.9 Task 17: the G21 field rerun, the runner. Registered before any run: docs/superpowers/research/2026-12-09-v09-rules-register.md, "T17 登記".
//
//   node research/v09/g21-rerun.mjs run --column baseline|control|frozen --packages DIR --field DIR --out FILE [--max-seconds S]
//   node research/v09/g21-rerun.mjs analyse --rows FILE[,FILE...] --out FILE --runs-out FILE
//
// Columns (T17-2): baseline = the v09 base (R0, behaviour_legacy "off", no behaviour set), one deterministic run per clip;
// control = the same with behaviour_legacy "pre-g27" (not a gate); frozen = the T16b frozen Junction vector, "off", seeds 42-51.
// Each (column, clip, seed) runs once; a finished row is cached in --out and never redone (exit 3 = not finished, resumable).
// The rows hold aggregates only (no trajectories, no field values); the field runs are used only to compute the metric errors.
// Every heavy call goes under `flock /tmp/junction-heavy.lock` and thermal-run.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { METRICS, blocks } from "../../parity/amit-metrics.mjs";
import { junctionCppRun } from "../../parity/amit-run-cpp.mjs";
import { experimentOutcomes, junctionVariantSpec, loadExperiment, readLockedFieldRun } from "../../parity/experiment.mjs";
import { loadLockedProtocol } from "../../parity/protocol.mjs";
import { createEventTally } from "./baseline-field.mjs";
import { loadBase } from "./closed-loop-fit.mjs";
import { assertA02Geometry, junctionOverride, r0Of } from "./confirmation-run.mjs";
import { loadFrozen } from "./frozen-params.mjs";
import { assertNoWeather, capabilityFor, createG21Observer } from "./g21-observer.mjs";

export const CLIPS = Object.freeze(["A02-01", "A02-02", "A02-03", "A03-01", "A03-02", "A03-03"]);
export const SEEDS = Object.freeze([42, 43, 44, 45, 46, 47, 48, 49, 50, 51]); // K-500, K-517 confirmation seeds
export const COLUMNS = Object.freeze({ baseline: { legacy: "off", seeds: [null] }, control: { legacy: "pre-g27", seeds: [null] }, frozen: { legacy: "off", seeds: SEEDS } });
export const METRIC_NAMES = Object.freeze(["stop_distance_w1_m", "green_to_move_w1_s", "lead_mae_s"]); // T17-7
export const WATCHED = Object.freeze({ "A03-02": ["amit:3637:3850"] }); // T17-6
const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const writeJson = (path, doc) => writeFileSync(path, `${JSON.stringify(doc, null, 1)}\n`);

/** The R0 closed_loop exactly as research/v09/baseline-field.mjs builds it (T7), so that the baseline column is the T7 run. */
function r0ClosedLoop(protocol, clip) {
  const experiment = loadExperiment("E3", { protocol });
  const outcomes = experimentOutcomes(experiment, protocol);
  const r0 = experiment.variants.find(v => v.engine === "junction" && v.name === "R0");
  const inherited = { ...structuredClone(outcomes.junction), ...structuredClone(r0) };
  inherited.closed_loop = { ...outcomes.junction.closed_loop, ...r0.closed_loop };
  return junctionVariantSpec(inherited, { clip, protocol }).closed_loop;
}

async function runCommand(argv) {
  const column = flag(argv, "--column");
  if (!COLUMNS[column]) throw new Error("--column must be baseline, control or frozen");
  const packages = resolve(flag(argv, "--packages"));
  const fieldDir = resolve(flag(argv, "--field"));
  const out = resolve(flag(argv, "--out"));
  const maxSeconds = Number(flag(argv, "--max-seconds", Infinity));
  const clips = flag(argv, "--clips", CLIPS.join(",")).split(",");
  const protocol = loadLockedProtocol();
  assertA02Geometry(protocol);
  const doc = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : { schema: "v09-t17-g21-rows-v1", column, rows: [] };
  if (doc.column !== column) throw new Error(`${out} holds column ${doc.column}`);
  const done = new Set(doc.rows.map(r => r.key));
  const frozen = column === "frozen" ? loadFrozen() : null;
  const base = column === "frozen" ? loadBase(JSON.parse(readFileSync(new URL("./results/direct-start.json", import.meta.url), "utf8"))) : null;
  const t0 = performance.now();
  for (const clip of clips) {
    if (!CLIPS.includes(clip)) throw new Error(`${clip} is not a T17 clip`);
    const entry = protocol.inputs.field_runs.find(row => row.clip === clip);
    const field = readLockedFieldRun(join(fieldDir, `${clip}.json`), entry, clip);
    const manifestPath = join(packages, `${clip}-line12`, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const monitoring = manifest.closed_loop.study.monitoring;
    for (const seed of COLUMNS[column].seeds) {
      const key = `${column}-${clip}-${seed ?? "none"}`;
      if (done.has(key)) continue;
      if ((performance.now() - t0) / 1000 > maxSeconds) { writeJson(out, doc); process.stdout.write(`${JSON.stringify({ done: false, rows: doc.rows.length })}\n`); return 3; }
      const closedLoop = column === "frozen" ? junctionOverride(base, frozen.junction.x, { clip, seed, r0: r0Of(protocol, clip) }) : r0ClosedLoop(protocol, clip);
      assertNoWeather({ ...manifest.closed_loop, ...closedLoop });
      const observer = createG21Observer({ monitoring, stepNs: manifest.step_ns, capability: capabilityFor(closedLoop.behaviour_set ?? null), watch: WATCHED[clip] ?? [] });
      const tally = createEventTally();
      const w0 = performance.now();
      const run = await junctionCppRun(manifestPath, { variant: "R0", seed, closedLoop, behaviourLegacy: COLUMNS[column].legacy, onEvent: event => tally.add(event), onFrame: (frame, events) => observer.observe(frame, events) });
      const seconds = (performance.now() - w0) / 1000;
      const metrics = Object.fromEntries(METRIC_NAMES.map(name => [name, METRICS[name].error([run], field, METRICS[name].block ? blocks(field, METRICS[name].block) : [])]));
      doc.rows.push({ key, column, clip, role: clip.startsWith("A03") ? "calibration" : "development", seed, behaviour_legacy: COLUMNS[column].legacy, seconds, frames_sha256: run.frames_sha256,
        trips: run.trips.length, exits: run.trips.filter(t => t.exit_s !== null).length, pending_at_end: run.pending_at_end, model_collisions: run.collisions, safety_brakes: run.safety_brakes,
        events: tally.result(), metrics, observer: observer.result() });
      writeJson(out, doc);
    }
  }
  process.stdout.write(`${JSON.stringify({ done: true, rows: doc.rows.length })}\n`);
  return 0;
}


// ---- analysis ----------------------------------------------------------------------------------------------------------------------------------

const median = values => { const v = values.filter(x => Number.isFinite(x)).sort((a, b) => a - b); if (!v.length) return null; return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2; };
const range = values => { const v = values.filter(x => Number.isFinite(x)); return v.length ? { min: Math.min(...v), max: Math.max(...v) } : null; };
const sum = values => values.reduce((a, b) => a + b, 0);
const hashOf = path => createHash("sha256").update(readFileSync(path)).digest("hex");

/** Pure. Per-column gate summary over the rows of that column. */
export function gateSummary(rows) {
  const ratios = rows.map(r => r.observer.gate.max_ratio?.ratio).filter(Number.isFinite);
  const worst = rows.reduce((best, r) => (r.observer.gate.max_ratio && (!best || r.observer.gate.max_ratio.ratio > best.ratio) ? { ...r.observer.gate.max_ratio, key: r.key } : best), null);
  return { runs: rows.length, decel_observations: sum(rows.map(r => r.observer.gate.decel_observations)), max_ratio: ratios.length ? Math.max(...ratios) : null, worst,
    max_decel_mps2: Math.max(...rows.map(r => r.observer.gate.max_decel?.decel_mps2 ?? -Infinity)), violations: sum(rows.map(r => r.observer.gate.violations)),
    runs_with_violation: rows.filter(r => r.observer.gate.violations > 0).length, passes: rows.every(r => r.observer.gate.passes),
    event_capability_checks: sum(rows.map(r => r.observer.capability_event_check.checked)), event_capability_mismatches: sum(rows.map(r => r.observer.capability_event_check.mismatches.length)) };
}

/** Pure. Per (column, clip) yellow and event aggregates. */
export function clipSummary(rows) {
  const o = rows.map(r => r.observer);
  const tallies = rows.map(r => r.events);
  return {
    runs: rows.length,
    yellow_onsets_per_run: median(o.map(x => x.yellow.onsets)),
    yellow_in_window_pairs: sum(o.map(x => x.yellow.in_window)),
    yellow_stationary_pairs: sum(o.map(x => x.yellow.stationary)),
    yellow_stationary_strictly_zero_pairs: sum(o.map(x => x.yellow.strictly_zero)),
    yellow_stationary_on_line_pairs: sum(o.map(x => x.yellow.on_line)),
    yellow_stationary_distinct_vehicles: new Set(o.flatMap(x => x.yellow.stationary_vehicle_ids)).size,
    yellow_stationary_vehicle_ids: [...new Set(o.flatMap(x => x.yellow.stationary_vehicle_ids))].sort(),
    runs_with_a_stationary_vehicle: o.filter(x => x.yellow.stationary > 0).length,
    queue_overrun: sum(tallies.map(t => t.queue_overrun)), red_overrun: sum(tallies.map(t => t.red_overrun)),
    red_overrun_by_light: tallies.reduce((acc, t) => { for (const [k, v] of Object.entries(t.red_overrun_by_light)) acc[k] = (acc[k] ?? 0) + v; return acc; }, {}),
    all_overrun_events: sum(tallies.map(t => t.all_overrun_events)), overrun_counts_as_collision: sum(tallies.map(t => t.overrun_counts_as_collision)),
    tolerated_touch: sum(tallies.map(t => t.tolerated_touch)), contact: sum(tallies.map(t => t.contact)), safety_brake: sum(tallies.map(t => t.safety_brake)),
    model_collisions: sum(rows.map(r => r.model_collisions)), pending_at_end: sum(rows.map(r => r.pending_at_end)),
    metrics: Object.fromEntries(METRIC_NAMES.map(name => { const v = rows.map(r => r.metrics[name]); return [name, { median: median(v), ...range(v), values: rows.length === 1 ? v : undefined }]; })),
  };
}

function analyseCommand(argv) {
  const files = Object.fromEntries(flag(argv, "--rows").split(",").map(path => { const doc = JSON.parse(readFileSync(resolve(path), "utf8")); return [doc.column, { path: resolve(path), rows: doc.rows }]; }));
  for (const column of Object.keys(COLUMNS)) if (!files[column]) throw new Error(`analyse needs the rows of column ${column}`);
  const out = resolve(flag(argv, "--out"));
  const runsOut = resolve(flag(argv, "--runs-out"));
  const t7 = JSON.parse(readFileSync(new URL("./results/baseline-field-amit.json", import.meta.url), "utf8"));
  const t7Mode = { baseline: "off", control: "pre-g27" };
  const hashCheck = [];
  const metricDiffs = [];
  for (const column of ["baseline", "control"]) for (const row of files[column].rows) {
    const cell = t7.rows.find(r => r.clip === row.clip).modes[t7Mode[column]];
    const pass = cell.passes[0];
    hashCheck.push({ column, clip: row.clip, t7_mode: t7Mode[column], frames_sha256_equal: pass.frames_sha256 === row.frames_sha256, t7_deterministic: cell.deterministic });
    for (const name of METRIC_NAMES) metricDiffs.push({ column, clip: row.clip, metric: name, abs_diff: Math.abs((pass.metrics[name] ?? NaN) - (row.metrics[name] ?? NaN)) });
  }
  const summary = {};
  for (const column of Object.keys(COLUMNS)) {
    summary[column] = { gate: gateSummary(files[column].rows), by_clip: Object.fromEntries(CLIPS.map(clip => [clip, clipSummary(files[column].rows.filter(r => r.clip === clip))])) };
    summary[column].yellow_total = { stationary_pairs: sum(Object.values(summary[column].by_clip).map(c => c.yellow_stationary_pairs)),
      strictly_zero_pairs: sum(Object.values(summary[column].by_clip).map(c => c.yellow_stationary_strictly_zero_pairs)),
      on_line_pairs: sum(Object.values(summary[column].by_clip).map(c => c.yellow_stationary_on_line_pairs)) };
  }
  const watched = Object.fromEntries(Object.keys(COLUMNS).map(column => [column, files[column].rows.filter(r => r.clip === "A03-02").map(r => ({ seed: r.seed, ...r.observer.watched[0] }))]));
  const sumoLike = Object.fromEntries(Object.keys(COLUMNS).map(column => [column, files[column].rows.reduce((s, r) => s + r.seconds, 0)]));
  const hashes = Object.fromEntries(Object.entries(files).map(([column, f]) => [column, hashOf(f.path)]));
  const doc = {
    schema: "v09-t17-g21-rerun-v1",
    registered: "docs/superpowers/research/2026-12-09-v09-rules-register.md, T17 登記 (T17-1 to T17-10), committed before any run",
    cpr_cited: { source: "docs/car-traffic-parity-results.md, section P2 (Task 14, E2 S2)", engine: "JS corridor world, before G27 phase 1b, setback sampled (S2), seeds 42-51, A03 only",
      yellow_stationary_before_line: 10, unit: "(vehicle, seed) pairs: one vehicle (amit:3637:3850, A03-02) times 10 seeds", note: "cited, not rerun; not the same population as the T17 counts (first vehicles, E2 S2, JS)" },
    hash_check_vs_t7: hashCheck, metrics_vs_t7_max_abs_diff: Math.max(...metricDiffs.map(d => d.abs_diff)),
    columns: summary, watched_vehicle_a03_02: watched,
    gate_all_registered_runs: { runs: files.baseline.rows.length + files.frozen.rows.length, passes: files.baseline.rows.every(r => r.observer.gate.passes) && files.frozen.rows.every(r => r.observer.gate.passes),
      max_ratio: Math.max(summary.baseline.gate.max_ratio, summary.frozen.gate.max_ratio), tolerance: 1e-9 },
    run_seconds_by_column: sumoLike,
    provenance: { node: process.version, junction_core_cli_sha256: process.env.JUNCTION_CORE_CLI ? hashOf(process.env.JUNCTION_CORE_CLI) : null, frozen_file_sha256: hashOf(new URL("./results/frozen-params-v1.json", import.meta.url).pathname),
      baseline_field_amit_sha256: hashOf(new URL("./results/baseline-field-amit.json", import.meta.url).pathname), rows_files_sha256: hashes,
      note: "rows files are untracked scratch; the per-run aggregates are committed in g21-rerun-runs.json (no trajectories, no field values)" },
  };
  writeJson(out, doc);
  writeJson(runsOut, { schema: "v09-t17-g21-runs-v1", columns: Object.fromEntries(Object.entries(files).map(([column, f]) => [column, f.rows.map(r => ({ ...r, observer: { ...r.observer, yellow: { ...r.observer.yellow, stationary_vehicles: r.observer.yellow.stationary_vehicles } } }))])) });
  process.stdout.write(`${JSON.stringify({ written: [out, runsOut] })}\n`);
  return 0;
}

export async function main(argv) {
  const [command, ...rest] = argv;
  if (command === "run") return runCommand(rest);
  if (command === "analyse") return analyseCommand(rest);
  console.error("usage: node research/v09/g21-rerun.mjs run|analyse ... (see the file header)");
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
