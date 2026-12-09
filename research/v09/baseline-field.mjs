// v0.9 Task 7: the C++ baseline of every calibration and development clip, and the wall time of one evaluation.
// Reports only (no fitting, no verdict). Two scoring lines, both on the C++ core and both through the ledger-checked loaders:
//   amit     parity/amit-run-cpp.mjs junctionCppRun on the G15 packages of A02-01..03 (development) and A03-01..03 (calibration),
//            E3 setting R0 (parity/experiment.mjs), field runs checked against protocol.inputs.field_runs;
//   ankeng   parity/ankeng-run-cpp.mjs on the calibration day 2025-04-14 and the six development days (assertVerifiedV2, purpose develop).
// Each unit runs `--repeat` times (default 2) and the frame hashes of the passes are compared (determinism). Each pass is run under
// behaviour_legacy "pre-g27" (R20, the G15 scoring setting: no `light` on red_overrun) and under "off" (the core default, where
// red_overrun carries the light). Seed 42 (K-500) is requested for every run; the R0 setting and the Ankeng scenario draw nothing from
// a seed (the AMIT record's seed is null; the Ankeng demand is the field count series), so any seed gives the same bytes.
//
// Usage (repository root, Node 24, JUNCTION_CORE_CLI set):
//   node research/v09/baseline-field.mjs amit   --packages DIR --field DIR --p3 DIR --out FILE [--clips A02-01,...] [--repeat 2]
//   node research/v09/baseline-field.mjs ankeng --out FILE [--root DIR] [--days ankeng-2025-04-14,...] [--repeat 2] [--modes pre-g27,off]
// --p3 is a copy of the archived E3 results (records/ with the 246 SUMO and Junction records, report.json); report.json is hashed
// against the value in docs/car-traffic-parity-results.md (68a1ea38...) before any SUMO value is used.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

import { METRICS, blocks } from "../../parity/amit-metrics.mjs";
import { junctionCppRun } from "../../parity/amit-run-cpp.mjs";
import { experimentOutcomes, junctionVariantSpec, loadExperiment, readLockedFieldRun } from "../../parity/experiment.mjs";
import { ANKENG_STATIONS, ankengModel, ankengScenarios, loadAnkengDay, poolWindows, runWindowCpp, scoreWindow } from "../../parity/ankeng-run-cpp.mjs";
import { loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { ROOT } from "../../parity/ledger.mjs";
import { loadLockedProtocol } from "../../parity/protocol.mjs";

export const SEED = 42; // K-500
export const P3_REPORT_SHA256_PREFIX = "68a1ea38"; // docs/car-traffic-parity-results.md, E3 result
export const AMIT_CLIPS = ["A02-01", "A02-02", "A02-03", "A03-01", "A03-02", "A03-03"];
export const ANKENG_DAYS = ["ankeng-2025-04-14", "ankeng-2025-03-17", "ankeng-2025-03-24", "ankeng-2025-03-31", "ankeng-2025-04-07", "ankeng-2025-04-21", "ankeng-2025-04-28"];
const finite = v => typeof v === "number" && Number.isFinite(v);
const legacyOf = mode => (mode === "off" ? "off" : "pre-g27");

/** Pure. Tally core events: by type, red_overrun by light, overrun events that count as a collision, contact events. */
export function createEventTally() {
  const types = {};
  const redByLight = {};
  let overrunCollisions = 0;
  return {
    add(event) {
      types[event.type] = (types[event.type] ?? 0) + 1;
      if (event.type === "red_overrun") { const light = event.light ?? "none"; redByLight[light] = (redByLight[light] ?? 0) + 1; }
      if (event.counts_as_collision === true && event.type !== "tolerated_touch") overrunCollisions++;
    },
    result() {
      const count = name => types[name] ?? 0;
      const overrun = Object.entries(types).filter(([name]) => name.endsWith("_overrun")).reduce((sum, [, n]) => sum + n, 0);
      return { tolerated_touch: count("tolerated_touch"), queue_overrun: count("queue_overrun"), red_overrun: count("red_overrun"),
        red_overrun_by_light: { ...redByLight }, all_overrun_events: overrun, overrun_counts_as_collision: overrunCollisions,
        contact: count("contact"), safety_brake: count("safety_brake"), event_types: Object.fromEntries(Object.entries(types).sort()) };
    },
  };
}

/** Pure. The sorted median of the finite values, or null. */
export function median(values) {
  const v = values.filter(finite).sort((a, b) => a - b);
  if (!v.length) return null;
  return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
}

const sha256 = path => createHash("sha256").update(readFileSync(path)).digest("hex");

const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };

function r0ClosedLoop(protocol, clip) {
  const experiment = loadExperiment("E3", { protocol });
  const outcomes = experimentOutcomes(experiment, protocol);
  const r0 = experiment.variants.find(v => v.engine === "junction" && v.name === "R0");
  const inherited = { ...structuredClone(outcomes.junction), ...structuredClone(r0) };
  inherited.closed_loop = { ...outcomes.junction.closed_loop, ...r0.closed_loop };
  return junctionVariantSpec(inherited, { clip, protocol }).closed_loop;
}

/** The SUMO `default` setting of the archived E3 records of a clip: per metric the median and range over the 10 seeds. */
function sumoDefault(p3, clip) {
  const names = readdirSync(join(p3, "records")).filter(n => n.startsWith(`${clip}.sumo.default.`));
  const records = names.map(n => JSON.parse(readFileSync(join(p3, "records", n), "utf8")));
  const out = {};
  for (const name of Object.keys(METRICS)) {
    const values = records.map(r => r.metrics.find(m => m.name === name)?.value).filter(finite);
    out[name] = { median: median(values), min: values.length ? Math.min(...values) : null, max: values.length ? Math.max(...values) : null, n: values.length };
  }
  return { seeds: records.map(r => r.seed).sort((a, b) => a - b), wall_s_median: median(records.map(r => r.wall_s)), metrics: out,
    safety_collisions: records.map(r => r.provenance && r.status).every(s => s === "done") ? "all done" : "some not done" };
}

async function amit(argv) {
  const packages = resolve(flag(argv, "--packages"));
  const fieldDir = resolve(flag(argv, "--field"));
  const p3 = resolve(flag(argv, "--p3"));
  const repeat = Number(flag(argv, "--repeat", 2));
  const clips = flag(argv, "--clips", AMIT_CLIPS.join(",")).split(",");
  const modes = flag(argv, "--modes", "pre-g27,off").split(",");
  const reportSha = sha256(join(p3, "report.json"));
  if (!reportSha.startsWith(P3_REPORT_SHA256_PREFIX)) throw new Error(`the archived E3 report.json hashes to ${reportSha}, not ${P3_REPORT_SHA256_PREFIX}...: do not reuse the SUMO results`);
  const protocol = loadLockedProtocol();
  const rows = [];
  for (const clip of clips) {
    const entry = protocol.inputs.field_runs.find(row => row.clip === clip);
    const field = readLockedFieldRun(join(fieldDir, `${clip}.json`), entry, clip);
    const manifest = join(packages, `${clip}-line12`, "manifest.json");
    const closedLoop = r0ClosedLoop(protocol, clip);
    const row = { clip, role: clip.startsWith("A03") ? "calibration" : "development", seed: SEED, setting: closedLoop, modes: {}, sumo_default: sumoDefault(p3, clip) };
    for (const mode of modes) {
      const passes = [];
      for (let pass = 0; pass < repeat; pass++) {
        const tally = createEventTally();
        const t0 = performance.now();
        const run = await junctionCppRun(manifest, { variant: "R0", seed: null, closedLoop, behaviourLegacy: legacyOf(mode), onEvent: event => tally.add(event) });
        const seconds = (performance.now() - t0) / 1000;
        const exits = run.trips.filter(t => t.exit_s !== null).length;
        passes.push({ seconds, frames_sha256: run.frames_sha256, trips: run.trips.length, exits, pending_at_end: run.pending_at_end,
          model_collisions: run.collisions, safety_brakes: run.safety_brakes, events: tally.result(),
          metrics: Object.fromEntries(Object.entries(METRICS).map(([name, metric]) => [name, metric.error([run], field, metric.block ? blocks(field, metric.block) : [])])) });
      }
      row.modes[mode] = { deterministic: passes.every(p => p.frames_sha256 === passes[0].frames_sha256), passes };
    }
    rows.push(row);
  }
  return { schema: "v09-baseline-field-amit-v1", p3_report_sha256: reportSha, repeat, rows };
}

async function ankeng(argv) {
  const root = resolve(flag(argv, "--root", ROOT));
  const repeat = Number(flag(argv, "--repeat", 2));
  const days = flag(argv, "--days", ANKENG_DAYS.join(",")).split(",");
  const modes = flag(argv, "--modes", "pre-g27,off").split(",");
  const maxWindows = flag(argv, "--max-windows") ? Number(flag(argv, "--max-windows")) : undefined;
  const ledger = loadLedgerV2();
  const rows = [];
  for (const dayId of days) {
    const t0 = performance.now();
    let day;
    let model;
    const built = {};
    // A day the loaders refuse (ledger gate) aborts the run; a day whose scenario cannot be built is recorded as unscorable and the run goes on.
    day = await loadAnkengDay(dayId, { ledger, root });
    const row = { day: dayId, role: day.role, seed: SEED, modes: {} };
    try {
      model = await ankengModel(day.inventory, { root });
      row.load_s = (performance.now() - t0) / 1000;
      for (const mode of modes) built[mode] = ankengScenarios(model, day.field, { behaviourLegacy: mode === "off" ? null : "pre-g27", ...(maxWindows ? { maxWindows } : {}) });
    } catch (error) {
      row.unscorable = { stage: "scenario", error: error.message, stack_top: String(error.stack).split("\n").slice(1, 3).map(l => l.trim()) };
      rows.push(row);
      continue;
    }
    for (const mode of modes) {
      const scenarios = built[mode];
      const passes = [];
      for (let pass = 0; pass < repeat; pass++) {
        const tally = createEventTally();
        const windows = [];
        for (const scenario of scenarios) {
          const { start_minute_index: start } = scenario.manifest.generation.window;
          const w0 = performance.now();
          const run = await runWindowCpp(scenario, model, { onEvent: event => tally.add(event) });
          const seconds = (performance.now() - w0) / 1000;
          const score = scoreWindow(run.bins, day.field.bins, start);
          windows.push({ window: scenario.manifest.generation.window, seconds, frames_sha256: run.frames_sha256, accounting: run.accounting, score, duration_ticks: scenario.manifest.duration_ticks });
        }
        const pooled = windows.length ? poolWindows(windows.map(w => w.score)) : null;
        const strip = ({ rows: _rows, ...rest }) => rest;
        passes.push({ seconds: windows.reduce((s, w) => s + w.seconds, 0), windows: windows.map(w => ({ ...w, score: Object.fromEntries(Object.entries(w.score).map(([id, s]) => [id, strip(s)])) })),
          pooled: pooled && Object.fromEntries(Object.entries(pooled).map(([id, s]) => [id, strip(s)])), events: tally.result() });
      }
      row.modes[mode] = { windows: scenarios.length, deterministic: passes.every(p => JSON.stringify(p.windows.map(w => w.frames_sha256)) === JSON.stringify(passes[0].windows.map(w => w.frames_sha256))), passes };
    }
    rows.push(row);
  }
  return { schema: "v09-baseline-field-ankeng-v1", stations: ANKENG_STATIONS, repeat, rows };
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const [command, ...argv] = process.argv.slice(2);
  if (command !== "amit" && command !== "ankeng") { console.error("usage: node research/v09/baseline-field.mjs amit|ankeng ... (see the file header)"); process.exit(2); }
  const out = flag(argv, "--out");
  const document = await (command === "amit" ? amit(argv) : ankeng(argv));
  const text = `${JSON.stringify(document, null, 1)}\n`;
  if (out) writeFileSync(out, text); else process.stdout.write(text);
}
