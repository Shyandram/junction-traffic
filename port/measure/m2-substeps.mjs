// AV port P2, Task 2, M2: the cost of one 0.1 s traffic step of the physics world in crash and pile-up windows, at the
// substeps of docs/vehicle-deformation-validation.md 「子步比較」 (10, 5 and 2.5 ms; spec §7.4 M2; rulings R16, R18).
//
//   node port/measure/m2-substeps.mjs --out <file> [--repeats 5] [--l0-from <M1 4-corridor L0 JS record>] [--ledger <file>]
//   node port/measure/m2-substeps.mjs --ticks <n>     dry run: <n> timed ticks per case, in this process, JSON rows on stdout
//
// Cases (plan Task 2 interface): the four isolated impact cases of research/impact-cli.mjs (createImpactScenario), the 2-, 5-
// and 7-vehicle pile-ups of research/corridor-pileup-demo.mjs (createPileupReplay), each at the three substeps: 21 rows. One
// free-driving body (no contact) at the same substeps is the reference, reported beside the rows as free_body.
//
// What is timed: PhysicsWorld.step(0.1) only, with process.hrtime.bigint() around the call. Per cell the record keeps p50, p95,
// p99 and max of the step, and the crash-window cost: the summed step times of one pass (review I2).
// - Impact cases: built as research/impact-numerics.mjs `run` builds them (PhysicsWorld.fromImpactScenario with the substep),
//   stepped for the scenario's duration_ticks.
// - Pile-ups: createPileupReplay(vehicles, { substep }) runs unchanged. research/ is not edited (plan file rules), so the
//   harness wraps PhysicsWorld.fromImpactScenario (to catch the world it builds) and PhysicsWorld.prototype.step (to time that
//   world's steps) for the duration of the call: the tyre model, the braking controls and the takeover are the replay's own. The traffic-core steps before the takeover are
//   not timed.
// - Free body: a PhysicsWorld with one car at FREE_BODY_SPEED_MPS and no control, as M1's L1proxy physics component.
//
// The parent is the harness (as m1-step-cost.mjs): it waits for a quiet host before every repeat, runs each repeat in a fresh
// Node process pinned with `taskset -c 2`, discards a repeat when CPU 2 was busy outside it, and writes one
// junction-result-v1 record. One repeat process times every cell. Mode is native when JUNCTION_NATIVE_CORE is set (the physics
// native exports: contact impulse, sweep, contact group, broad phase, wheel forces, body integration), JS otherwise.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { DEFAULT_LEDGER, PIN_CPU, P2_BUDGET_MS, REPEATS, TASK_BUDGET_MS, median, percentiles, runPinnedCell, sampleCpu2 }
  from "./m1-step-cost.mjs";

export const IMPACT_CASES = Object.freeze(["rear-end", "offset", "barrier", "overpass"]);
export const PILEUP_VEHICLES = Object.freeze([2, 5, 7]);
export const CASES = Object.freeze([...IMPACT_CASES, ...PILEUP_VEHICLES.map(vehicles => `pileup-${vehicles}`)]);
// docs/vehicle-deformation-validation.md 「子步比較」: 10, 5 and 2.5 ms, traffic step 0.1 s.
export const SUBSTEPS_MS = Object.freeze([10, 5, 2.5]);
export const FREE_BODY = "free-body";
// Assumed: about 1,000 timed samples per cell, the size of M1's warm-up spans (980-1059 ticks). One case pass gives only its
// own ticks (20 for an impact case, 23-96 for a pile-up), so the cell runs ceil(TARGET_SAMPLES / ticks) timed passes after one
// untimed warm-up pass and pools their samples. The warm-up pass's own statistics are kept as `warmup` (the cold first pass).
export const TARGET_SAMPLES = 1000;
// Assumed: the free body runs 1,000 ticks per pass, at 12 m/s (the M1 ego's desired_mps, port/measure/load-scenario.mjs).
export const FREE_BODY_TICKS = 1000;
export const FREE_BODY_SPEED_MPS = 12;
// The M1 denominator of extra_vs_l0_4corr (plan Task 2 interface): the L0 4-corridor JS record, warm-up set (ego at tick 300,
// the plan's Task 1 interface). The congested record's ratio is kept beside it in measurement.rows.
const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), "../..");
export const DEFAULT_L0_RECORD = join(ROOT, ".verification/av-p2/records/m1/4-L0-js.json");
export const DEFAULT_L0_CONGESTED_RECORD = join(ROOT, ".verification/av-p2/records/m1/4-L0-js-congested.json");
const TASK = "task-2-m2m3";
const DT_S = 0.1;

class StopTiming extends Error {}

// One pass of a case -> { samples, substep_s, contact_events, settled_tick? }. `limit` caps the timed ticks (dry run).
// `clock` (default process.hrtime.bigint) returns nanoseconds as a BigInt; it is read only immediately around each
// PhysicsWorld.step call (review I1: tests inject a fake clock to check the span). `substep_s` is the world's own substep.
export async function casePass(name, substepMs, { limit = Infinity, clock = () => process.hrtime.bigint() } = {}) {
  const { PhysicsWorld } = await import("../../physics/world.js");
  const samples = [];
  const span = start => Number(clock() - start) / 1e6;
  let contactEvents = 0;
  if (IMPACT_CASES.includes(name)) {
    const { createImpactScenario } = await import("../../research/impact-cli.mjs");
    const scenario = createImpactScenario(name);
    const world = PhysicsWorld.fromImpactScenario(scenario, { substep: substepMs / 1000 });
    const dt = scenario.manifest.step_ns / 1e9;
    const ticks = Math.min(scenario.manifest.duration_ticks, limit);
    for (let tick = 0; tick < ticks; tick++) {
      const start = clock();
      const { events } = world.step(dt);
      samples.push(span(start));
      contactEvents += events.length;
    }
    return { samples, substep_s: world.substep, contact_events: contactEvents };
  }
  if (name === FREE_BODY) {
    const world = new PhysicsWorld({ substep: substepMs / 1000 });
    world.add("ego", { type: "car", x: 0, y: 0, z: 0, yaw: 0, speed: FREE_BODY_SPEED_MPS });
    for (let tick = 0; tick < Math.min(FREE_BODY_TICKS, limit); tick++) {
      const start = clock();
      world.step(DT_S);
      samples.push(span(start));
    }
    return { samples, substep_s: world.substep, contact_events: 0 };
  }
  const vehicles = Number(name.replace(/^pileup-/, ""));
  if (!PILEUP_VEHICLES.includes(vehicles)) throw new Error(`Unknown M2 case ${name}`);
  const { createPileupReplay } = await import("../../research/corridor-pileup-demo.mjs");
  // research/ is not edited (plan file rules): for the duration of the replay, the static factory is wrapped to catch the one
  // physics world it builds, and PhysicsWorld.prototype.step is wrapped to time that world's steps. The prototype is wrapped,
  // not the instance (review minor M1), so the world keeps its shape at the replay's call site.
  const proto = PhysicsWorld.prototype;
  const originalFactory = PhysicsWorld.fromImpactScenario, originalStep = proto.step;
  let world = null, worlds = 0;
  PhysicsWorld.fromImpactScenario = function catchImpactWorld(...args) {
    world = originalFactory.apply(this, args);
    worlds++;
    return world;
  };
  proto.step = function timedStep(dt) {
    if (this !== world) return originalStep.call(this, dt);
    if (samples.length >= limit) throw new StopTiming();
    const start = clock();
    const result = originalStep.call(this, dt);
    samples.push(span(start));
    contactEvents += result.events.length;
    return result;
  };
  try {
    const { settled_tick: settled } = createPileupReplay(vehicles, { substep: substepMs / 1000 });
    if (worlds !== 1) throw new Error(`pileup-${vehicles}: expected one physics world, got ${worlds}`);
    return { samples, substep_s: world.substep, contact_events: contactEvents, settled_tick: settled };
  } catch (error) {
    if (error instanceof StopTiming) {
      return { samples, substep_s: world.substep, contact_events: contactEvents, settled_tick: null, stopped_at_limit: true };
    }
    throw error;
  } finally {
    PhysicsWorld.fromImpactScenario = originalFactory;
    proto.step = originalStep;
  }
}

const sumOf = values => values.reduce((total, value) => total + value, 0);

// One cell: an untimed warm-up pass (its statistics kept as `warmup`), then timed passes pooled. With `ticks` (dry run), one
// timed pass of at most `ticks` ticks. Review I2: the crash-window cost of a pass is the sum of its step times (window_ms,
// median over the timed passes); for the impact cases, per_tick_ms_p50 is the median over passes per tick index (review M3).
export async function measureCell(name, substepMs, { ticks = null, clock } = {}) {
  const options = { limit: ticks ?? Infinity, ...(clock && { clock }) };
  const warm = await casePass(name, substepMs, options);
  const passes = ticks === null ? Math.ceil(TARGET_SAMPLES / warm.samples.length) : 1;
  const samples = [], contacts = [], settled = [], windows = [], byPass = [], substeps = new Set([warm.substep_s]);
  for (let pass = 0; pass < passes; pass++) {
    const run = await casePass(name, substepMs, options);
    samples.push(...run.samples);
    byPass.push(run.samples);
    windows.push(sumOf(run.samples));
    contacts.push(run.contact_events);
    substeps.add(run.substep_s);
    if (run.settled_tick !== undefined) settled.push(run.settled_tick);
  }
  if (substeps.size !== 1) throw new Error(`${name}: the world substep changed between passes`);
  const pick = ({ p50, p95, p99, max, n }) => ({ p50, p95, p99, max, n });
  const perTick = IMPACT_CASES.includes(name) && byPass.every(row => row.length === byPass[0].length) ?
    byPass[0].map((_, index) => median(byPass.map(row => row[index]))) : null;
  return { case: name, substep_ms: substepMs, substep_s: warm.substep_s, passes, ticks_per_pass: warm.samples.length,
    physics_step_ms: pick(percentiles(samples)), warmup: pick(percentiles(warm.samples)),
    window_ms: median(windows), window_ms_max: Math.max(...windows), ...(perTick && { per_tick_ms_p50: perTick }),
    contact_events_per_pass: [...new Set(contacts)], ...(settled.length && { settled_tick: [...new Set(settled)] }) };
}

// All cells, in a fixed order: the 21 crash rows (case-major), then the free body at each substep.
export async function measureAll({ ticks = null, clock } = {}) {
  const rows = [], free = [];
  for (const name of CASES) for (const ms of SUBSTEPS_MS) rows.push(await measureCell(name, ms, { ticks, clock }));
  for (const ms of SUBSTEPS_MS) free.push(await measureCell(FREE_BODY, ms, { ticks, clock }));
  const rigid = await import("../../physics/rigid.js");
  const world = await import("../../physics/world.js");
  return { rows, free_body: free, backends: { contact: rigid.contactBackend, contact_sweep: rigid.contactSweepBackend,
    contact_group: world.contactGroupBackend, broad_phase: world.broadPhaseBackend } };
}

async function childRun() {
  const { out, cpu2, sibling_cpu: sibling } = await sampleCpu2(() => measureAll());
  return { ...out, cpu2, ...(sibling && { sibling_cpu: sibling }), rss_peak_mib: process.resourceUsage().maxRSS / 1024,
    timer: "process.hrtime.bigint() around PhysicsWorld.step(0.1) only" };
}

// The M1 record a ratio is taken against: finished, L0, 4 corridors, JS, the named ego tick.
export function checkL0Record(record, { egoTick, file }) {
  const m = record?.measurement;
  const problems = [];
  if (record?.status !== "done") problems.push(`its status is ${record?.status}`);
  if (m?.level !== "L0") problems.push(`its level is ${m?.level}, not L0`);
  if (m?.corridors !== 4) problems.push(`it has ${m?.corridors} corridors, not 4`);
  if (m?.mode !== "js") problems.push(`its mode is ${m?.mode}, not js`);
  if (record?.parameters?.ego_tick !== egoTick) problems.push(`its ego tick is ${record?.parameters?.ego_tick}, not ${egoTick}`);
  const p50 = record?.metrics?.find?.(metric => metric?.name === "step_ms_p50")?.value;
  if (!(typeof p50 === "number" && Number.isFinite(p50) && p50 > 0)) problems.push("it has no positive step_ms_p50");
  if (problems.length) throw new Error(`${file}: ${problems.join("; ")}`);
  return { file, run_id: record.run_id, step_ms_p50: p50, git_commit: record.provenance.git_commit,
    git_dirty: record.provenance.git_dirty, source_sha256: record.provenance.source_sha256, phase: m.phase };
}

// The repeats -> { metrics, rows (the 21 crash rows), free_body (the 3 reference rows), note }. Every number is the median over
// the repeats of a per-repeat statistic. Review I2: p99, max and the crash-window cost (window_ms: the sum of the step times
// of one pass, median over passes) are stored beside p50 and p95, with window ratios to the M1 step. Review minor M2: the free
// body is a separate block with free_body_* metric names.
export function summarizeM2(runs, { l0, l0Congested }) {
  const metrics = [];
  const agg = "median of the repeats";
  const denominator = `M1 L0 4-corridor JS step_ms_p50 (${l0.run_id}, ${l0.step_ms_p50} ms, commit ${l0.git_commit})`;
  const block = (pick, stepName, prefix, label) => pick(runs[0]).map((row, index) => {
    const cells = runs.map(run => pick(run)[index]);
    if (cells.some(cell => cell.case !== row.case || cell.substep_ms !== row.substep_ms)) throw new Error("repeat cell order differs");
    const at = statistic => median(cells.map(statistic));
    const key = `${label(row)}${row.substep_ms}ms`;
    const stats = { p50: at(cell => cell.physics_step_ms.p50), p95: at(cell => cell.physics_step_ms.p95),
      p99: at(cell => cell.physics_step_ms.p99), max: at(cell => cell.physics_step_ms.max) };
    const windowMs = at(cell => cell.window_ms);
    const windowMean = windowMs / row.ticks_per_pass;
    const what = `${agg}; ${runs[0].timer}; ${row.case}, ${row.substep_ms} ms substep, ${row.physics_step_ms.n} pooled samples ` +
      "per repeat";
    for (const p of ["p50", "p95", "p99", "max"]) {
      metrics.push({ name: `${stepName}${p}/${key}`, value: stats[p], unit: "ms", source: what });
    }
    metrics.push({ name: `${prefix}extra_vs_l0_4corr/${key}`, value: stats.p50 / l0.step_ms_p50, unit: null,
      source: `${stepName}p50/${key} / ${denominator}` });
    const passNote = `${row.ticks_per_pass} ticks (${(row.ticks_per_pass * DT_S).toFixed(1)} s) per pass`;
    metrics.push({ name: `${prefix}window_ms/${key}`, value: windowMs, unit: "ms",
      source: `${agg} of the median over timed passes of the summed PhysicsWorld.step(0.1) times of one pass; ${passNote}` });
    metrics.push({ name: `${prefix}extra_vs_l0_4corr_window/${key}`, value: windowMean / l0.step_ms_p50, unit: null,
      source: `(${prefix}window_ms/${key} / ${row.ticks_per_pass} ticks) / ${denominator}: the mean physics cost per ` +
        "traffic step over the pass, as a multiple of one L0 step" });
    return { case: row.case, substep_ms: row.substep_ms, substep_s: row.substep_s,
      physics_step_ms_p50: stats.p50, physics_step_ms_p95: stats.p95, physics_step_ms_p99: stats.p99,
      physics_step_ms_max: stats.max, extra_vs_l0_4corr: stats.p50 / l0.step_ms_p50,
      extra_vs_l0_4corr_congested: stats.p50 / l0Congested.step_ms_p50, window_ms: windowMs,
      window_ms_max: at(cell => cell.window_ms_max), window_mean_step_ms: windowMean,
      extra_vs_l0_4corr_window: windowMean / l0.step_ms_p50,
      extra_vs_l0_4corr_window_congested: windowMean / l0Congested.step_ms_p50,
      warmup_p50: at(cell => cell.warmup.p50), warmup_p95: at(cell => cell.warmup.p95),
      n: row.physics_step_ms.n, passes: row.passes, ticks_per_pass: row.ticks_per_pass,
      ...(row.per_tick_ms_p50 && { per_tick_ms_p50: row.per_tick_ms_p50.map((_, tick) =>
        median(cells.map(cell => cell.per_tick_ms_p50[tick]))) }),
      contact_events_per_pass: row.contact_events_per_pass, ...(row.settled_tick && { settled_tick: row.settled_tick }) };
  });
  const rows = block(run => run.rows, "physics_step_ms_", "", row => `${row.case}/`);
  const free = block(run => run.free_body, "free_body_step_ms_", "free_body_", () => "");
  const note = "extra_vs_l0_4corr is the p50 physics step as a multiple of one L0 step of the 4-corridor load benchmark " +
    "(warm-up set, JS). extra_vs_l0_4corr_window is the mean physics step over a whole pass (the crash window: 2 s for the " +
    "impact cases, takeover to settling for the pile-ups), which carries the contact ticks that p50 misses. The *_congested " +
    `variants use the congested set's L0 p50 (${l0Congested.run_id}, ${l0Congested.step_ms_p50} ms). M1 and M2 records ` +
    "come from different commits. per_tick_ms_p50 (impact cases) is the median per tick index over passes and repeats.";
  return { metrics, rows, free_body: free, note };
}

async function harness(values) {
  const { buildMeasureRecord, snapshotProvenance, waitForQuietHost } = await import("./record.mjs");
  const out = resolve(values.out);
  const repeats = Number(values.repeats ?? REPEATS);
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new Error("--repeats must be a positive integer");
  const mode = process.env.JUNCTION_NATIVE_CORE ? "native" : "js";
  const ledgerPath = resolve(values.ledger ?? DEFAULT_LEDGER);
  // Both M1 records are read and checked once, at start (review N1's rule).
  const l0File = resolve(values["l0-from"] ?? DEFAULT_L0_RECORD);
  const l0 = checkL0Record(JSON.parse(readFileSync(l0File, "utf8")), { egoTick: 300, file: l0File });
  const congestedFile = resolve(values["l0-congested-from"] ?? DEFAULT_L0_CONGESTED_RECORD);
  const l0Congested = checkL0Record(JSON.parse(readFileSync(congestedFile, "utf8")), { egoTick: 6000, file: congestedFile });
  const startedAt = new Date();
  const loadStart = loadavg();
  const governor = (() => {
    try {
      return readFileSync(`/sys/devices/system/cpu/cpu${PIN_CPU}/cpufreq/scaling_governor`, "utf8").trim();
    } catch {
      return null;
    }
  })();
  const parameters = { mode, cases: [...CASES], substeps_ms: [...SUBSTEPS_MS], free_body: FREE_BODY, repeats, pin_cpu: PIN_CPU,
    target_samples: TARGET_SAMPLES, free_body_ticks: FREE_BODY_TICKS, free_body_speed_mps: FREE_BODY_SPEED_MPS };
  // Waits and discards are booked under the task that runs the harness (--task; Task 8 re-times M2 under ruling P2-T2g).
  const task = values.task ?? TASK;
  const measurement = { mode, governor, budget: { task, task_budget_ms: TASK_BUDGET_MS, p2_budget_ms: P2_BUDGET_MS },
    load_series: [], repeats: [], discarded: [], waited_ms: 0, discarded_ms: 0, l0_reference: l0,
    l0_congested_reference: l0Congested,
    sample_basis: `per cell: one untimed warm-up pass, then ceil(${TARGET_SAMPLES} / ticks per pass) timed passes pooled ` +
      `(assumed; about the size of M1's warm-up spans); warmup holds the cold first pass`,
    case_basis: "impact cases: research/impact-cli.mjs createImpactScenario, built as research/impact-numerics.mjs run; " +
      "pile-ups: research/corridor-pileup-demo.mjs createPileupReplay, its physics world's step timed through a wrapper of " +
      "PhysicsWorld.fromImpactScenario; free body: one car, no control, the no-contact reference",
    substep_basis: "docs/vehicle-deformation-validation.md 子步比較 (10, 5, 2.5 ms; traffic step 0.1 s)" };
  // Ruling P2-T2g: M2 is timed under the exclusive guard (no other node --test or perf process for the whole run).
  const result = await runPinnedCell({ script: SELF, childArgs: [], task, cell: `m2/${mode}`, ledgerPath, repeats,
    measurement, waitForQuietHost, exclusive: true });
  const { status, error, runs } = result;
  measurement.repeats = runs;
  measurement.discarded = result.discarded;
  if (result.blocked) measurement.blocked = result.blocked;
  let metrics = [];
  if (status === "done") {
    const summary = summarizeM2(runs, { l0, l0Congested });
    metrics = summary.metrics;
    Object.assign(measurement, { rows: summary.rows, free_body: summary.free_body, backends: runs[0].backends,
      timer: runs[0].timer, extra_note: summary.note });
  }
  const provenanceAtRecord = await snapshotProvenance();
  const record = buildMeasureRecord({
    experimentId: "av-port-p2/m2-substeps", runId: `m2/${mode}`, entry: "port/measure/m2-substeps.mjs", parameters, seed: null,
    status, error, startedAt, endedAt: new Date(), metrics,
    measurement: { ...measurement, loadavg_start: loadStart, loadavg_end: loadavg() }, provenanceAtRecord,
  });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: "string" }, repeats: { type: "string" }, ledger: { type: "string" },
    "l0-from": { type: "string" }, "l0-congested-from": { type: "string" }, ticks: { type: "string" },
    child: { type: "boolean" }, task: { type: "string" } } });
  try {
    if (values.child) process.stdout.write(`${JSON.stringify(await childRun())}\n`);
    else if (values.ticks !== undefined) {
      const ticks = Number(values.ticks);
      if (!Number.isSafeInteger(ticks) || ticks < 1) throw new Error("--ticks must be a positive integer");
      process.stdout.write(`${JSON.stringify(await measureAll({ ticks }))}\n`);
    } else {
      if (!values.out) throw new Error("--out is required (or --ticks <n> for a dry run)");
      const record = await harness(values);
      process.stdout.write(`${record.status}${record.error ? ` ${record.error}` : ""} ${values.out}\n`);
      if (record.status !== "done") process.exitCode = 2;
    }
  } catch (error) {
    process.stderr.write(`${error.stack ?? error.message}\n`);
    process.exitCode = 1;
  }
}
