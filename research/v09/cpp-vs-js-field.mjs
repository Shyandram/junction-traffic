// v0.9 Task 5: the C++ against JS comparison of the G15 R0 scoring line on the E3 development and calibration clips.
// Descriptive only: it tunes nothing and feeds no verdict. Per clip it runs the same package under
//   js        parity/amit-run.mjs junctionRun (the CorridorWorld),
//   cpp       parity/amit-run-cpp.mjs junctionCppRun (junction_core_cli),
//   js_nc     junctionRun on a derived package whose movements carry allow_concurrent_followers: false (control),
//   cpp_nc    junctionCppRun on the same derived package (control),
// all with the E3 R0 setting (parity/experiment.mjs: E1 I2 + E2 S0 + R0, seed null: R0 has no stochastic trait, so the
// seed of K-500 changes nothing) and behaviour_legacy "pre-g27". The control (key off) was added in T5, when the core ignored
// the movement key allow_concurrent_followers (C-106); T5b ported the rule, so js against cpp is now the main comparison and
// the control stays as the key-off check (js_nc against cpp_nc).
//
// Usage (from the repository root, Node 24, JUNCTION_CORE_CLI set):
//   node research/v09/cpp-vs-js-field.mjs --packages DIR --field DIR --work DIR --out FILE [--clips A02-01,...]
// DIR for packages holds <clip>-line12 folders written by `node parity/cli.mjs package` (the ledger gate); --field holds
// the field runs written by `node parity/cli.mjs field`, checked against protocol.inputs.field_runs by readLockedFieldRun.
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

import { METRICS, blocks } from "../../parity/amit-metrics.mjs";
import { junctionRun } from "../../parity/amit-run.mjs";
import { junctionCppRun } from "../../parity/amit-run-cpp.mjs";
import { experimentOutcomes, junctionVariantSpec, loadExperiment, readLockedFieldRun } from "../../parity/experiment.mjs";
import { loadLockedProtocol } from "../../parity/protocol.mjs";

const flag = (name, fallback) => { const at = process.argv.indexOf(name); return at < 0 ? fallback : process.argv[at + 1]; };
const packages = resolve(flag("--packages"));
const fieldDir = resolve(flag("--field"));
const work = resolve(flag("--work"));
const out = flag("--out");
const clips = flag("--clips", "A02-01,A02-02,A02-03,A03-01,A03-02,A03-03").split(",");
const finite = v => typeof v === "number" && Number.isFinite(v);

const protocol = loadLockedProtocol();
const experiment = loadExperiment("E3", { protocol });
const outcomes = experimentOutcomes(experiment, protocol);
const inherited = { ...structuredClone(outcomes.junction), ...structuredClone(experiment.variants.find(v => v.engine === "junction" && v.name === "R0")) };
inherited.closed_loop = { ...outcomes.junction.closed_loop, ...experiment.variants.find(v => v.engine === "junction" && v.name === "R0").closed_loop };
const closedLoop = junctionVariantSpec(inherited, { clip: clips[0], protocol }).closed_loop;

/** The package with every movement's allow_concurrent_followers set to false (written next to the work folder). */
function withoutConcurrentFollowers(clip) {
  const source = join(packages, `${clip}-line12`);
  const target = join(work, "nc", `${clip}-line12`);
  mkdirSync(target, { recursive: true });
  for (const name of readdirSync(source)) copyFileSync(join(source, name), join(target, name));
  const map = JSON.parse(readFileSync(join(target, "map.json"), "utf8"));
  for (const movement of map.movements) movement.allow_concurrent_followers = false;
  writeFileSync(join(target, "map.json"), JSON.stringify(map));
  return join(target, "manifest.json");
}

const exits = run => run.trips.filter(t => t.exit_s !== null);
const flow = run => ({ trips: run.trips.length, exits: exits(run).length, pending: run.pending_at_end, safety_brakes: run.safety_brakes, collisions: run.collisions });
const metricValues = (run, field) => Object.fromEntries(Object.entries(METRICS).map(([name, metric]) =>
  [name, metric.error([run], field, metric.block ? blocks(field, metric.block) : [])]));

function yellow(manifest) {
  const rows = JSON.parse(readFileSync(join(packages, manifest, "signals.json"), "utf8"));
  const list = Array.isArray(rows) ? rows : rows.intervals ?? [];
  const states = {};
  for (const row of list) states[row.state] = (states[row.state] ?? 0) + 1;
  const y = list.filter(row => row.state === "yellow");
  return { intervals: states, yellow_ticks: [...new Set(y.map(row => row.until_tick - row.tick))] };
}

const rows = [];
for (const clip of clips) {
  const entry = protocol.inputs.field_runs.find(row => row.clip === clip);
  const field = readLockedFieldRun(join(fieldDir, `${clip}.json`), entry, clip);
  const manifest = join(packages, `${clip}-line12`, "manifest.json");
  const control = withoutConcurrentFollowers(clip);
  const timed = async (name, fn) => { const t = performance.now(); const run = await fn(); return [name, run, (performance.now() - t) / 1000]; };
  const results = [
    await timed("js", () => junctionRun(manifest, { variant: "R0", seed: null, closedLoop })),
    await timed("cpp", () => junctionCppRun(manifest, { variant: "R0", seed: null, closedLoop })),
    await timed("js_nc", () => junctionRun(control, { variant: "R0", seed: null, closedLoop })),
    await timed("cpp_nc", () => junctionCppRun(control, { variant: "R0", seed: null, closedLoop })),
  ];
  const row = { clip, signal: yellow(`${clip}-line12`), engines: {} };
  for (const [name, run, seconds] of results) row.engines[name] = { seconds, flow: flow(run), metrics: metricValues(run, field), frames_sha256: run.frames_sha256 };
  const same = (a, b) => ["cycles", "trips", "exit_windows", "partial_window"].every(key => JSON.stringify(a[key]) === JSON.stringify(b[key]));
  const [js, cpp, jsNc, cppNc] = results.map(r => r[1]);
  row.relative_exit_flow_diff = { default: (flow(cpp).exits - flow(js).exits) / flow(js).exits, control: (flow(cppNc).exits - flow(jsNc).exits) / Math.max(1, flow(jsNc).exits) };
  row.control_records_identical = same(jsNc, cppNc);
  row.default_records_identical = same(js, cpp);
  rows.push(row);
}
const document = { schema: "v09-cpp-vs-js-field-v1", setting: closedLoop, rows };
if (out) writeFileSync(out, `${JSON.stringify(document, null, 1)}\n`);
const f = v => (finite(v) ? v.toFixed(4) : "null");
for (const row of rows) {
  console.log(`\n## ${row.clip}  exit-flow relative diff cpp vs js: ${(100 * row.relative_exit_flow_diff.default).toFixed(1)}%  control: ${(100 * row.relative_exit_flow_diff.control).toFixed(1)}%  control records identical: ${row.control_records_identical}  default records identical: ${row.default_records_identical}`);
  console.log(`signal: ${JSON.stringify(row.signal)}`);
  console.log("flow:", Object.entries(row.engines).map(([n, e]) => `${n} ${JSON.stringify(e.flow)}`).join("\n      "));
  console.log("seconds:", Object.entries(row.engines).map(([n, e]) => `${n} ${e.seconds.toFixed(2)}`).join(", "));
  console.log("metric | js | cpp | js_nc | cpp_nc");
  for (const name of Object.keys(METRICS)) console.log([name, ...["js", "cpp", "js_nc", "cpp_nc"].map(e => f(row.engines[e].metrics[name]))].join(" | "));
}
