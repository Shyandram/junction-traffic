import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { ROOT } from "../core-args.mjs";
import { MAX_METRICS } from "./metrics.mjs";
import { validateResult } from "./result.mjs";
import { ExperimentRunner, dropEchoedParameters, exportJsonMetrics, metricSeries, readRuns, runTarget, summarizeExperiment, toCsv, writeCsv,
  zeroFill } from "./runner.mjs";
import { findTarget } from "./targets.mjs";

const root = ROOT;
const git = async () => ({ commit: "abc1234", dirty: true });
const nativeCore = async () => null;
const sandboxDesign = (extra = {}) => ({ target: { kind: "sandbox", id: "junction" }, durationS: 10, ...extra });
const metricList = (values, source = "stdout-json") =>
  Object.entries(values).map(([name, value]) => ({ name, value, unit: null, source }));
const done = (values = {}, extra = {}) => ({ status: "done", error: null, warnings: [], metrics: metricList(values), outputs: [],
  command: ["node", "stub"], nativeCore: null, ...extra });

async function tempDir(t, prefix = "runner-") {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function runner(dir, options = {}) {
  // env: {} keeps the lab's real defaults (one run at a time, no wrapper) whatever the shell that runs the tests sets.
  return new ExperimentRunner({ root, dir, git, nativeCore, fingerprint: async () => ({ sha256: "s" }), env: {}, ...options });
}

async function waitFor(check, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await delay(5);
  }
}

// --- ExperimentRunner with a stub execute ------------------------------------------------------------------------

test("an experiment that reads as done can be removed at once, before its last file is written", async t => {
  const dir = await tempDir(t), r = runner(dir, { execute: async () => done({ a: 1 }) });
  for (let i = 0; i < 5; i++) {
    const { id } = await r.create(sandboxDesign({ seeds: { list: [1] } }));
    while ((await r.get(id)).experiment.status === "running") await new Promise(setImmediate);
    await r.remove(id);
    assert.equal(existsSync(join(dir, id)), false);
  }
});

test("respects concurrency and records every run", async t => {
  const dir = await tempDir(t);
  let live = 0, peak = 0;
  const execute = async () => { live++; peak = Math.max(peak, live); await delay(20); live--; return done({ a: 1 }); };
  const r = runner(dir, { execute, env: { JUNCTION_LAB_MAX_CONCURRENCY: "2" } });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 6 }, concurrency: 2 }));
  assert.match(id, /^exp-\d{8}-\d{4}-[0-9a-f]{4}$/);
  await r.wait(id);
  assert.equal(peak, 2);
  const { experiment, runs, total } = await r.get(id);
  assert.equal(experiment.status, "done"); assert.equal(runs.length, 6); assert.equal(total, 6);
  assert.equal(experiment.finished, 6); assert.deepEqual(experiment.counts, { done: 6, failed: 0, timeout: 0, cancelled: 0, interrupted: 0 });
  assert.ok(runs.every(x => x.schema === "junction-result-v1" && x.experiment_id === id));
  for (const run of runs) assert.deepEqual(validateResult(run), [], run.run_id);
  assert.deepEqual(runs.map(x => x.run_id), ["r0000", "r0001", "r0002", "r0003", "r0004", "r0005"]);
  assert.deepEqual(runs.map(x => x.seed), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(runs[0].target, { kind: "sandbox", scenario: "junction" });
  assert.equal(runs[0].requested_parameters, null);
  assert.equal(runs[0].parameters.durationS, 10);
  // On disk: experiment.json, one line per run, results.csv.
  const base = join(dir, id);
  const stored = JSON.parse(await readFile(join(base, "experiment.json"), "utf8"));
  assert.equal(stored.status, "done"); assert.equal(stored.total, 6); assert.equal(stored.provenance.source_sha256, "s");
  assert.equal(stored.sourceChanged, false);
  // The run plan is on disk from the start (ruling R15), so a restart can account for runs that never finished.
  assert.equal(stored.plan.length, 6);
  assert.deepEqual(Object.keys(stored.plan[0]).sort(), ["design_point", "parameters", "replicate", "rerun", "run_id", "seed"]);
  assert.deepEqual(stored.plan.map(x => [x.run_id, x.seed]), runs.map(x => [x.run_id, x.seed]));
  assert.deepEqual(stored.plan[0].parameters, runs[0].parameters);
  // It is not sent with every poll.
  assert.equal("plan" in experiment, false);
  assert.equal((await readFile(join(base, "runs.jsonl"), "utf8")).trim().split("\n").length, 6);
  const csv = await readFile(join(base, "results.csv"), "utf8");
  assert.equal(csv.trim().split(/\r?\n/).length, 7);
  assert.ok(!(await readdir(base)).some(name => name.endsWith(".tmp")));
});

test("records provenance from the experiment start and the run", async t => {
  const dir = await tempDir(t);
  const execute = async () => done({ a: 1 }, { command: ["node", "x", "--seed", "1"], replayCommand: ["node", "y"] });
  const r = runner(dir, { execute, fingerprint: async () => ({ sha256: "f" }), nativeCore: async () => "n".repeat(64) });
  const { id } = await r.create(sandboxDesign());
  await r.wait(id);
  const [run] = (await r.get(id)).runs;
  assert.equal(run.provenance.git_commit, "abc1234"); assert.equal(run.provenance.git_dirty, true);
  assert.equal(run.provenance.source_sha256, "f"); assert.equal(run.provenance.native_core_sha256, "n".repeat(64));
  assert.deepEqual(run.provenance.command, ["node", "x", "--seed", "1"]); assert.deepEqual(run.provenance.replay_command, ["node", "y"]);
  assert.equal(run.provenance.node, process.version);
  assert.ok(typeof run.wall_s === "number" && run.wall_s >= 0);
  assert.equal(r.list()[0].avgWallS, run.wall_s);
});

test("cancel keeps finished runs and marks the rest cancelled", async t => {
  const dir = await tempDir(t);
  const execute = async () => { await delay(50); return done({ a: 1 }); };
  const r = runner(dir, { execute });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 5 }, concurrency: 1 }));
  await waitFor(() => r.list()[0].finished >= 1);
  const summary = r.cancel(id);
  assert.equal(summary.id, id);
  await r.wait(id);
  const { experiment, runs } = await r.get(id);
  assert.equal(experiment.status, "cancelled");
  const { counts } = experiment;
  assert.ok(counts.done >= 1 && counts.cancelled >= 1, JSON.stringify(counts));
  assert.equal(counts.done + counts.cancelled + counts.failed + counts.timeout, 5);
  assert.equal(runs.length, 5);
  for (const run of runs) assert.deepEqual(validateResult(run), [], run.run_id);
  // Unstarted records carry no code version, so they do not make the experiment look changed.
  assert.equal((await r.get(id)).summary.sourceChanged, false);
  assert.ok(existsSync(join(dir, id, "results.csv")));
  assert.equal(JSON.parse(await readFile(join(dir, id, "experiment.json"), "utf8")).status, "cancelled");
});

test("cancel aborts the in-flight run through its signal", async t => {
  const dir = await tempDir(t);
  const signals = [];
  const execute = (target, run, { signal }) => new Promise(resolve => {
    signals.push(signal);
    signal.addEventListener("abort", () => resolve({ status: "cancelled", error: null, warnings: [], metrics: [], outputs: [] }));
  });
  const r = runner(dir, { execute, env: { JUNCTION_LAB_MAX_CONCURRENCY: "2" } });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 4 }, concurrency: 2 }));
  await waitFor(() => signals.length === 2);
  r.cancel(id);
  await r.wait(id);
  assert.equal(signals.length, 2);
  assert.notEqual(signals[0], signals[1]);
  const { experiment } = await r.get(id);
  assert.deepEqual(experiment.counts, { done: 0, failed: 0, timeout: 0, cancelled: 4, interrupted: 0 });
});

test("cancel with reason interrupted (shutdown) records in-flight and unstarted runs as interrupted (R15)", async t => {
  const dir = await tempDir(t);
  const signals = [];
  const execute = async (target, run, { signal }) => {
    if (run.run_id === "r0000") return done({ a: 1 });
    signals.push(signal);
    return new Promise(resolve => signal.addEventListener("abort", () => resolve({ status: "cancelled", error: null, warnings: [], metrics: [], outputs: [] })));
  };
  const r = runner(dir, { execute, env: { JUNCTION_LAB_MAX_CONCURRENCY: "2" } });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 5 }, concurrency: 2 }));
  await waitFor(() => signals.length === 2);
  r.cancel(id, { reason: "interrupted" });
  await r.wait(id);
  const { experiment, runs, summary } = await r.get(id);
  assert.equal(experiment.status, "interrupted");
  assert.deepEqual(experiment.counts, { done: 1, failed: 0, timeout: 0, cancelled: 0, interrupted: 4 });
  const { counts } = experiment;
  assert.equal(counts.done + counts.failed + counts.timeout + counts.cancelled + counts.interrupted, experiment.total);
  for (const run of runs) assert.deepEqual(validateResult(run), [], run.run_id);
  assert.equal(summary.points[0].interrupted, 4);
  assert.equal(JSON.parse(await readFile(join(dir, id, "experiment.json"), "utf8")).status, "interrupted");
});

test("a user cancel stays cancelled, and an unknown reason is a plain cancel", async t => {
  const dir = await tempDir(t);
  const execute = (target, run, { signal }) => new Promise(resolve =>
    signal.addEventListener("abort", () => resolve({ status: "cancelled", error: null, warnings: [], metrics: [], outputs: [] })));
  const r = runner(dir, { execute });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 3 }, concurrency: 1 }));
  r.cancel(id, { reason: "whatever" });
  await r.wait(id);
  const { experiment } = await r.get(id);
  assert.equal(experiment.status, "cancelled");
  assert.deepEqual(experiment.counts, { done: 0, failed: 0, timeout: 0, cancelled: 3, interrupted: 0 });
});

test("failures and timeouts are recorded, not dropped", async t => {
  const dir = await tempDir(t);
  const execute = async (target, run) => {
    if (run.run_id === "r0001") return { status: "failed", error: "boom" };
    if (run.run_id === "r0002") return { status: "timeout", error: "逾時（600 秒）" };
    if (run.run_id === "r0003") throw new Error("execute threw");
    return done({ a: run.seed });
  };
  const r = runner(dir, { execute });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 5 } }));
  await r.wait(id);
  const { experiment, runs, summary } = await r.get(id);
  assert.deepEqual(experiment.counts, { done: 2, failed: 2, timeout: 1, cancelled: 0, interrupted: 0 });
  assert.equal(runs.find(x => x.run_id === "r0001").error, "boom");
  assert.equal(runs.find(x => x.run_id === "r0003").error, "execute threw");
  for (const run of runs) assert.deepEqual(validateResult(run), [], run.run_id);
  const [point] = summary.points;
  assert.equal(point.n, 2); assert.equal(point.failed, 2); assert.equal(point.timeout, 1);
  assert.equal(point.metrics.a.mean, 3); // seeds 1 and 5
});

test("records empty metrics with a warning", async t => {
  const dir = await tempDir(t);
  const execute = async () => ({ status: "done", metrics: [], warnings: ["no-json-output"] });
  const r = runner(dir, { execute });
  const { id } = await r.create(sandboxDesign());
  await r.wait(id);
  const { runs, experiment } = await r.get(id);
  assert.equal(experiment.status, "done");
  assert.equal(runs[0].status, "done"); assert.deepEqual(runs[0].metrics, []);
  assert.deepEqual(runs[0].warnings, ["no-json-output"]);
});

test("marks the experiment when the source changes mid-run", async t => {
  const dir = await tempDir(t);
  let call = 0;
  const fingerprint = async () => ({ sha256: ++call > 2 ? "s2" : "s1" });
  const r = runner(dir, { execute: async () => done({ a: 1 }), fingerprint });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 4 }, concurrency: 1 }));
  await r.wait(id);
  const { experiment, summary, runs } = await r.get(id);
  assert.equal(experiment.sourceChanged, true);
  assert.equal(r.list()[0].sourceChanged, true);
  assert.equal(JSON.parse(await readFile(join(dir, id, "experiment.json"), "utf8")).sourceChanged, true);
  assert.equal(summary.sourceChanged, true);
  const v = source => ({ source_sha256: source, native_core_sha256: null });
  assert.deepEqual(summary.groups, [v("s1"), v("s2")]);
  assert.deepEqual(runs.map(x => x.provenance.source_sha256), ["s1", "s2", "s2", "s2"]);
  assert.deepEqual(summary.points[0].versions, [v("s1"), v("s2")]);
  assert.equal(summary.points[0].mixedVersions, true);
  assert.equal(summary.points[0].metrics.a.ci95, null);
});

test("a native core change mid-experiment is a code change too (R16)", async t => {
  const dir = await tempDir(t);
  let call = 0;
  // Call 1 is the experiment start, then one call per run: the build is swapped before the second run.
  const nativeCore = async () => (++call > 2 ? "n2" : "n1");
  const values = [1, 2, 4];
  const r = runner(dir, { execute: async (target, run) => done({ a: values[run.replicate] }), nativeCore });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 3 }, concurrency: 1 }));
  await r.wait(id);
  const { experiment, summary, runs } = await r.get(id);
  assert.equal(experiment.provenance.native_core_sha256, "n1");
  assert.equal(experiment.sourceChanged, true);
  assert.equal(JSON.parse(await readFile(join(dir, id, "experiment.json"), "utf8")).sourceChanged, true);
  assert.deepEqual(runs.map(x => x.provenance.native_core_sha256), ["n1", "n2", "n2"]);
  assert.equal(summary.sourceChanged, true);
  assert.deepEqual(summary.groups, [{ source_sha256: "s", native_core_sha256: "n1" }, { source_sha256: "s", native_core_sha256: "n2" }]);
  assert.equal(summary.points[0].mixedVersions, true);
  assert.equal(summary.points[0].metrics.a.ci95, null);
});

test("an unchanged native core, or one whose hash failed, is not a code change", async t => {
  const dir = await tempDir(t);
  let call = 0;
  const nativeCore = async () => {
    if (++call === 3) throw new Error("EACCES");
    return "n1";
  };
  const r = runner(dir, { execute: async () => done({ a: 1 }), nativeCore });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 3 }, concurrency: 1 }));
  await r.wait(id);
  const { experiment, runs } = await r.get(id);
  assert.equal(experiment.sourceChanged, false);
  assert.match(runs[1].warnings.join("|"), /native-core-hash-failed: EACCES/);
});

// --- paired differences against a control point (UI-1 task 4) -------------------------------------------------------

test("an experiment summary carries paired differences against the control the design names, or the one asked for", async t => {
  const dir = await tempDir(t);
  // Point 0 is the control; point 1 adds seed-dependent offsets 2, 3, 1, 4 (hand calculation in stats.test.mjs).
  const base = { 1: 10, 2: 12, 3: 11, 4: 15 }, extra = { 1: 2, 2: 3, 3: 1, 4: 4 };
  const execute = async (target, run) => done({ a: base[run.seed] + (run.design_point === 1 ? extra[run.seed] : 0) });
  const r = runner(dir, { execute });
  const { id } = await r.create(sandboxDesign({ vary: [{ key: "demandScale", values: [0.5, 1] }], seeds: { start: 1, count: 4 }, baseline: 0 }));
  await r.wait(id);
  const { summary } = await r.get(id);
  assert.equal(summary.paired.baseline, 0);
  assert.deepEqual(summary.paired.points.map(p => p.design_point), [1]);
  const a = summary.paired.points[0].metrics.a;
  assert.equal(a.n, 4); assert.equal(a.mean, 2.5);
  assert.ok(Math.abs(a.ci95[0] - (2.5 - 3.182 * Math.sqrt(5 / 3) / 2)) < 1e-9);
  // Another control can be asked for at view time, and the cached summary follows it.
  const flipped = (await r.get(id, { baseline: 1 })).summary.paired;
  assert.equal(flipped.baseline, 1); assert.equal(flipped.points[0].metrics.a.mean, -2.5);
  assert.equal((await r.get(id)).summary.paired.baseline, 0);
  // A design without a control, or a control that is not a point, has none.
  const none = runner(dir, { execute });
  const second = await none.create(sandboxDesign({ vary: [{ key: "demandScale", values: [0.5, 1] }], seeds: { start: 1, count: 2 } }));
  await none.wait(second.id);
  assert.equal((await none.get(second.id)).summary.paired, null);
  assert.equal((await none.get(second.id, { baseline: 9 })).summary.paired, null);
  assert.equal((await none.get(second.id, { baseline: 0 })).summary.paired.points.length, 1);
});

test("metricSeries lists one value per finished run of each point, zero-filled like the summary, reruns left out", () => {
  const experiment = { points: [{ design_point: 0, values: { x: 1 } }, { design_point: 1, values: { x: 2 } }] };
  const mk = (id, point, seed, metrics, extra = {}) => ({ run_id: id, design_point: point, replicate: seed, rerun: 0, seed, status: "done",
    metrics: Object.entries(metrics).map(([name, value]) => ({ name, value, unit: "count", source: "sandbox" })), ...extra });
  const runs = [
    mk("r0000", 0, 1, { "events.contact": 2 }), mk("r0001", 0, 2, { "events.spawn": 1 }), // count metric absent: zero, like the table
    mk("r0002", 1, 1, { "events.contact": 5 }), mk("r0003", 1, 2, { "events.contact": 7 }, { status: "failed" }),
    mk("r0004", 1, 1, { "events.contact": 9 }, { rerun: 1 }),
  ];
  const series = metricSeries(experiment, runs, "events.contact");
  assert.deepEqual(series, [
    { design_point: 0, values: [{ seed: 1, value: 2 }, { seed: 2, value: 0 }] },
    { design_point: 1, values: [{ seed: 1, value: 5 }] }]);
  assert.deepEqual(metricSeries(experiment, runs, "nope").map(p => p.values), [[], []]);
});

test("get serves the series of a metric when asked", async t => {
  const dir = await tempDir(t);
  const r = runner(dir, { execute: async (target, run) => done({ a: run.seed * 10 + run.design_point }) });
  const { id } = await r.create(sandboxDesign({ vary: [{ key: "demandScale", values: [0.5, 1] }], seeds: { start: 1, count: 2 } }));
  await r.wait(id);
  assert.equal((await r.get(id)).series, undefined);
  const { series } = await r.get(id, { metric: "a" });
  assert.deepEqual(series, [{ design_point: 0, values: [{ seed: 1, value: 10 }, { seed: 2, value: 20 }] },
    { design_point: 1, values: [{ seed: 1, value: 11 }, { seed: 2, value: 21 }] }]);
});

// --- repro.json and experiment-export.json (UI-1 task 3) ------------------------------------------------------------

test("a finished experiment has repro.json on disk, and the export and the record are served from the same data", async t => {
  const dir = await tempDir(t);
  const execute = async (target, run) => done({ a: run.seed }, { engine: "js", outputs: [{ kind: "replay", path: null, sha256: "9".repeat(64), bytes: 5, part: "junction" }] });
  const r = runner(dir, { execute, env: { JUNCTION_LAB_WRAPPER: "w --" } });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 2 }, baseline: 0 }));
  await r.wait(id);
  const onDisk = JSON.parse(await readFile(join(dir, id, "repro.json"), "utf8"));
  assert.equal(onDisk.schema, "junction-repro-v1");
  assert.deepEqual(onDisk.seeds, [1, 2]);
  assert.equal(onDisk.engine, "js");
  assert.deepEqual(onDisk.lab.wrapper, ["w", "--"]);
  assert.equal(onDisk.environment.node, process.version);
  assert.ok(onDisk.parameters.some(p => p.role === "default"));
  assert.deepEqual(onDisk.runs.map(x => x.replays[0].sha256), ["9".repeat(64), "9".repeat(64)]);
  assert.deepEqual(await r.repro(id), onDisk);
  const file = await r.exportData(id);
  assert.equal(file.schema, "junction-experiment-export-v1");
  assert.deepEqual(file.repro, onDisk);
  assert.equal(file.runs.length, 2);
  assert.equal(file.summary.points[0].n, 2);
  assert.equal("plan" in file.experiment, false);
  assert.ok(!(await readdir(join(dir, id))).some(name => name.endsWith(".tmp")));
});

test("repro and export are served while an experiment is still running", async t => {
  const dir = await tempDir(t);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const r = runner(dir, { execute: async () => { await gate; return done({ a: 1 }); } });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 2 } }));
  const repro = await r.repro(id);
  assert.equal(repro.status, "running");
  assert.deepEqual(repro.runs, []);
  assert.equal((await r.exportData(id)).runs.length, 0);
  release();
  await r.wait(id);
  assert.equal((await r.repro(id)).status, "done");
});

test("the record of an experiment from before repro.json is built from what it has", async t => {
  const dir = await tempDir(t);
  const first = runner(dir, { execute: async () => done({ a: 1 }) });
  const { id } = await first.create(sandboxDesign({ seeds: { start: 1, count: 2 } }));
  await first.wait(id);
  await rm(join(dir, id, "repro.json"));
  const stored = JSON.parse(await readFile(join(dir, id, "experiment.json"), "utf8"));
  delete stored.lab; delete stored.environment;
  await writeFile(join(dir, id, "experiment.json"), JSON.stringify(stored));
  const again = runner(dir);
  await again.loadExisting();
  const repro = await again.repro(id);
  assert.equal(repro.lab, null);
  assert.deepEqual(repro.seeds, [1, 2]);
});

// --- the C++ core CLI in the provenance (UI-1 task 2) -------------------------------------------------------------

test("every run and the experiment record the core CLI hash and path; a swap mid-experiment is a code change", async t => {
  const dir = await tempDir(t);
  let calls = 0;
  // Call 1 is the experiment start, then one call per run: the binary is replaced before the third run.
  const coreCli = async () => ({ path: "/opt/junction_core_cli", sha256: ++calls > 3 ? "c2".repeat(32) : "c1".repeat(32) });
  const r = runner(dir, { execute: async () => done({ a: 1 }), coreCli });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 3 } }));
  await r.wait(id);
  const { experiment, runs, summary } = await r.get(id);
  assert.equal(experiment.provenance.core_cli_sha256, "c1".repeat(32));
  assert.equal(experiment.provenance.core_cli_path, "/opt/junction_core_cli");
  assert.deepEqual(runs.map(x => x.provenance.core_cli_sha256), ["c1".repeat(32), "c1".repeat(32), "c2".repeat(32)]);
  assert.equal(runs[0].provenance.core_cli_path, "/opt/junction_core_cli");
  assert.equal(experiment.sourceChanged, true);
  assert.equal(summary.points[0].mixedVersions, true);
  assert.deepEqual(summary.groups.map(g => g.core_cli_sha256), ["c1".repeat(32), "c2".repeat(32)]);
  const csv = toCsv(experiment, runs).split("\r\n");
  const column = csv[0].split(",").indexOf("core_cli_sha256");
  assert.ok(column > 0);
  assert.deepEqual([1, 2, 3].map(i => csv[i].split(",")[column]), ["c1".repeat(32), "c1".repeat(32), "c2".repeat(32)]);
});

test("without JUNCTION_CORE_CLI the fields are null and nothing looks changed; records written before the field still read", async t => {
  const dir = await tempDir(t);
  const r = runner(dir, { execute: async () => done({ a: 1 }) }); // env {}: no core CLI
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 2 } }));
  await r.wait(id);
  const { experiment, runs, summary } = await r.get(id);
  assert.equal(experiment.provenance.core_cli_sha256, null); assert.equal(experiment.provenance.core_cli_path, null);
  assert.ok(runs.every(x => x.provenance.core_cli_sha256 === null && x.provenance.core_cli_path === null));
  assert.equal(experiment.sourceChanged, false);
  assert.deepEqual(summary.groups, [{ source_sha256: "s", native_core_sha256: null }]);
  // An older record has no such keys at all.
  const legacy = structuredClone(runs);
  for (const run of legacy) { delete run.provenance.core_cli_sha256; delete run.provenance.core_cli_path; }
  const csv = toCsv(experiment, legacy).split("\r\n");
  const column = csv[0].split(",").indexOf("core_cli_sha256");
  assert.equal(csv[1].split(",")[column], "");
  assert.equal(summarizeExperiment(experiment, legacy).points[0].metrics.a.n, 2);
  // And an experiment.json from before the field loads.
  const stored = JSON.parse(await readFile(join(dir, id, "experiment.json"), "utf8"));
  delete stored.provenance.core_cli_sha256; delete stored.provenance.core_cli_path;
  await writeFile(join(dir, id, "experiment.json"), JSON.stringify(stored));
  const again = runner(dir);
  await again.loadExisting();
  assert.equal((await again.get(id)).experiment.status, "done");
});

// Rewrites a finished experiment as one whose server died after its first run: status still running, one record
// in runs.jsonl followed by the torn tail of an unfinished append, no results.csv.
async function crashAfterFirstRun(dir, id, { legacy = false } = {}) {
  const base = join(dir, id);
  const experiment = JSON.parse(await readFile(join(base, "experiment.json"), "utf8"));
  if (legacy) delete experiment.plan; // experiment.json written before the plan was persisted
  await writeFile(join(base, "experiment.json"), JSON.stringify({ ...experiment, status: "running", ended: null }));
  const [line] = (await readFile(join(base, "runs.jsonl"), "utf8")).split("\n");
  await writeFile(join(base, "runs.jsonl"), `${line}\n{"schema":"junction-res`);
  await rm(join(base, "results.csv"));
  return base;
}

test("loadExisting records every planned run without a record as interrupted (R15)", async t => {
  const dir = await tempDir(t);
  const first = runner(dir, { execute: async () => done({ a: 1 }) });
  const { id } = await first.create(sandboxDesign({ seeds: { start: 1, count: 3 } }));
  await first.wait(id);
  const base = await crashAfterFirstRun(dir, id);
  await mkdir(join(dir, "not-an-experiment"));

  const r = runner(dir);
  await r.loadExisting();
  const [summary] = r.list();
  assert.equal(r.list().length, 1);
  assert.equal(summary.status, "interrupted");
  assert.equal(summary.total, 3); assert.equal(summary.finished, 3);
  assert.deepEqual(summary.counts, { done: 1, failed: 0, timeout: 0, cancelled: 0, interrupted: 2 });
  const got = await r.get(id);
  assert.equal(got.runs.length, 3); assert.equal(got.total, 3);
  const added = got.runs.filter(run => run.status === "interrupted");
  assert.deepEqual(added.map(run => [run.run_id, run.seed]), [["r0001", 2], ["r0002", 3]]);
  for (const run of added) {
    assert.deepEqual(validateResult(run), [], run.run_id);
    assert.equal(run.error, "伺服器重新啟動時中斷");
    assert.equal(run.experiment_id, id); assert.equal(run.design_point, 0);
    assert.deepEqual(run.target, { kind: "sandbox", scenario: "junction" });
    assert.equal(run.parameters.seed, run.seed);
  }
  assert.equal(got.summary.points[0].interrupted, 2);
  assert.equal(got.summary.sourceChanged, false);
  // The torn tail was dropped before the append, so every line parses.
  const lines = (await readFile(join(base, "runs.jsonl"), "utf8")).trim().split("\n");
  assert.equal(lines.length, 3);
  for (const line of lines) JSON.parse(line);
  assert.equal(JSON.parse(await readFile(join(base, "experiment.json"), "utf8")).status, "interrupted");
  const csv = await readFile(join(base, "results.csv"), "utf8");
  assert.equal(csv, toCsv(got.experiment, got.runs));
  assert.equal(csv.trim().split(/\r?\n/).length, 4);
  // Loading again adds nothing.
  const again = runner(dir);
  await again.loadExisting();
  assert.equal((await again.get(id)).runs.length, 3);
  assert.equal((await again.get(id)).corruptLines, 0);
  await again.remove(id); // a finished (interrupted) experiment can be removed
  assert.equal(existsSync(base), false);
  assert.deepEqual(again.list(), []);
});

test("loadExisting of an older experiment.json without a plan keeps only what finished", async t => {
  const dir = await tempDir(t);
  const first = runner(dir, { execute: async () => done({ a: 1 }) });
  const { id } = await first.create(sandboxDesign({ seeds: { start: 1, count: 3 } }));
  await first.wait(id);
  const base = await crashAfterFirstRun(dir, id, { legacy: true });

  const r = runner(dir);
  await r.loadExisting();
  const [summary] = r.list();
  assert.equal(summary.status, "interrupted");
  assert.equal(summary.total, 3); assert.equal(summary.finished, 1); assert.equal(summary.counts.done, 1);
  const got = await r.get(id);
  assert.equal(got.runs.length, 1); assert.equal(got.total, 1);
  const csv = await readFile(join(base, "results.csv"), "utf8");
  assert.equal(csv, toCsv(got.experiment, got.runs));
  assert.equal(csv.trim().split(/\r?\n/).length, 2);
});

test("remove refuses running experiments", async t => {
  const dir = await tempDir(t);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const r = runner(dir, { execute: async () => { await gate; return done({ a: 1 }); } });
  const { id } = await r.create(sandboxDesign());
  await assert.rejects(r.remove(id), e => e.status === 409);
  release();
  await r.wait(id);
  await r.remove(id);
  assert.equal(existsSync(join(dir, id)), false);
  await assert.rejects(r.get(id), e => e.status === 404);
  assert.throws(() => r.cancel("exp-bad"), e => e.status === 404);
});

test("create rejects bad designs with status 400 and writes nothing", async t => {
  const dir = await tempDir(t);
  const r = runner(dir, { execute: async () => done() });
  await assert.rejects(r.create({ target: { kind: "sandbox", id: "nope" } }), e => e.status === 400);
  await assert.rejects(r.create(sandboxDesign({ vary: [{ key: "nope", values: [1] }] })), e => e.status === 400);
  await assert.rejects(r.create(null), e => e.status === 400);
  assert.deepEqual(r.list(), []);
  assert.deepEqual(existsSync(dir) ? await readdir(dir) : [], []);
});

test("list is newest first and get pages runs but summarises all of them", async t => {
  const dir = await tempDir(t);
  let clock = Date.parse("2026-11-24T09:30:00Z");
  const now = () => new Date(clock);
  const r = runner(dir, { execute: async (target, run) => done({ a: run.seed }), now });
  const a = await r.create(sandboxDesign({ seeds: { start: 1, count: 5 } }));
  clock += 60_000;
  const b = await r.create(sandboxDesign());
  await Promise.all([r.wait(a.id), r.wait(b.id)]);
  assert.match(a.id, /^exp-20261124-0930-[0-9a-f]{4}$/);
  assert.match(b.id, /^exp-20261124-0931-[0-9a-f]{4}$/);
  assert.deepEqual(r.list().map(x => x.id), [b.id, a.id]);
  const page = await r.get(a.id, { offset: 1, limit: 2 });
  assert.deepEqual(page.runs.map(x => x.run_id), ["r0001", "r0002"]);
  assert.equal(page.total, 5);
  assert.equal(page.summary.points[0].n, 5); assert.equal(page.summary.points[0].metrics.a.mean, 3);
  assert.deepEqual(page.summary.metricNames, ["a"]);
});

// --- fix round 1: large files, count integrity, late cancel ------------------------------------------------------

test("readRuns skips a torn tail and counts a corrupt middle line", async t => {
  const dir = await tempDir(t);
  const path = join(dir, "runs.jsonl");
  assert.deepEqual(await readRuns(path), { runs: [], corruptLines: 0 });
  await writeFile(path, '{"run_id":"r0000"}\n\n{"run_id":"r0001"}\n{"run_id":"r00');
  assert.deepEqual(await readRuns(path), { runs: [{ run_id: "r0000" }, { run_id: "r0001" }], corruptLines: 0 });
  await writeFile(path, '{"run_id":"r0000"}\nnot json\n{"run_id":"r0002"}\n');
  assert.deepEqual(await readRuns(path), { runs: [{ run_id: "r0000" }, { run_id: "r0002" }], corruptLines: 1 });
});

test("loadExisting skips a corrupt folder, logs it and still loads the others", async t => {
  const dir = await tempDir(t);
  const first = runner(dir, { execute: async () => done({ a: 1 }) });
  const { id } = await first.create(sandboxDesign({ seeds: { start: 1, count: 2 } }));
  await first.wait(id);
  await mkdir(join(dir, "exp-20260101-0000-dead"));
  await writeFile(join(dir, "exp-20260101-0000-dead", "experiment.json"), "{ not json");
  // A corrupt middle line of a good experiment is reported, not fatal.
  const runsPath = join(dir, id, "runs.jsonl");
  const lines = (await readFile(runsPath, "utf8")).trim().split("\n");
  await writeFile(runsPath, `${lines[0]}\ngarbage\n${lines[1]}\n`);

  const logs = [];
  const r = runner(dir, { log: message => logs.push(message) });
  await r.loadExisting();
  assert.deepEqual(r.list().map(x => [x.id, x.status, x.finished]), [[id, "done", 2]]);
  assert.ok(logs.some(line => line.includes("exp-20260101-0000-dead")), logs.join("\n"));
  const got = await r.get(id);
  assert.equal(got.runs.length, 2); assert.equal(got.corruptLines, 1);
  assert.equal(got.summary.points[0].n, 2);
});

test("get during a run serves the in-memory records, not runs.jsonl", async t => {
  const dir = await tempDir(t);
  const gates = [];
  const execute = (target, run) => new Promise(resolve => gates.push(() => resolve(done({ a: run.seed }))));
  const r = runner(dir, { execute });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 2 }, concurrency: 1 }));
  await waitFor(() => gates.length === 1);
  gates[0]();
  await waitFor(() => r.list()[0].finished === 1 && gates.length === 2);
  const before = await r.get(id);
  // Replace the file with garbage: a get that re-read it would now see a corrupt line and no runs.
  await writeFile(join(dir, id, "runs.jsonl"), "garbage\nmore garbage\n");
  const during = await r.get(id);
  assert.deepEqual(during.runs, before.runs);
  assert.equal(during.runs.length, 1); assert.equal(during.corruptLines, 0);
  assert.equal(during.summary, before.summary); // cached until a run finishes
  gates[1]();
  await r.wait(id);
  const after = await r.get(id);
  assert.equal(after.runs.length, 2); assert.notEqual(after.summary, before.summary);
  assert.equal(after.summary.points[0].metrics.a.mean, 1.5);
});

test("a failed runs.jsonl append keeps the record in memory and sets writeError", async t => {
  const dir = await tempDir(t);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const r = runner(dir, { execute: async () => { await gate; return done({ a: 1 }); }, log: () => {} });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 3 } }));
  await mkdir(join(dir, id, "runs.jsonl")); // appends now fail with EISDIR
  release();
  await r.wait(id);
  const { experiment, runs } = await r.get(id);
  assert.equal(experiment.status, "done");
  assert.equal(runs.length, 3); assert.equal(experiment.counts.done, 3);
  assert.match(experiment.writeError, /runs\.jsonl/);
  assert.match(r.list()[0].writeError, /runs\.jsonl/);
});

test("a results.csv write failure is surfaced on the experiment", async t => {
  const dir = await tempDir(t);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const r = runner(dir, { execute: async () => { await gate; return done({ a: 1 }); }, log: () => {} });
  const { id } = await r.create(sandboxDesign());
  await mkdir(join(dir, id, "results.csv", "occupied"), { recursive: true }); // rename onto it fails
  release();
  await r.wait(id);
  const summary = r.list()[0];
  assert.equal(summary.status, "done");
  assert.ok(summary.csvError, "csvError set");
  assert.equal(JSON.parse(await readFile(join(dir, id, "experiment.json"), "utf8")).csvError, summary.csvError);
  assert.ok(!(await readdir(join(dir, id))).some(name => name.endsWith(".tmp")));
});

test("a record that cannot be built becomes a failed record, so counts still add up", async t => {
  const dir = await tempDir(t);
  const execute = async (target, run) => (run.run_id === "r0001"
    ? { status: "done", metrics: [{ name: "a", value: 1, unit: null, source: "stdout-json", fn: () => {} }] } // not cloneable
    : done({ a: 1 }));
  const r = runner(dir, { execute });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 3 } }));
  await r.wait(id);
  const { experiment, runs } = await r.get(id);
  assert.deepEqual(experiment.counts, { done: 2, failed: 1, timeout: 0, cancelled: 0, interrupted: 0 });
  assert.equal(runs.length, 3);
  const bad = runs.find(x => x.run_id === "r0001");
  assert.equal(bad.status, "failed"); assert.match(bad.error, /^無法建立執行紀錄：/); assert.deepEqual(bad.metrics, []);
  assert.equal(bad.seed, 2); assert.equal(bad.experiment_id, id);
  for (const run of runs) assert.deepEqual(validateResult(run), [], run.run_id);
  // Reloaded from disk, the same three records.
  const reloaded = runner(dir);
  await reloaded.loadExisting();
  assert.equal((await reloaded.get(id)).runs.length, 3);
});

test("a cancel after the last run finished leaves the experiment done", async t => {
  const dir = await tempDir(t);
  let r;
  let id;
  const execute = async (target, run) => {
    if (run.run_id === "r0001") r.cancel(id); // the last run: nothing is left to cancel
    return done({ a: 1 });
  };
  r = runner(dir, { execute });
  ({ id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 2 }, concurrency: 1 })));
  await r.wait(id);
  const { experiment } = await r.get(id);
  assert.deepEqual(experiment.counts, { done: 2, failed: 0, timeout: 0, cancelled: 0, interrupted: 0 });
  assert.equal(experiment.status, "done");
});

test("a printed number is dropped as an echoed input only when its name and value match a parameter (R18)", () => {
  const m = (name, value, source = "stdout-json") => ({ name, value, unit: null, source });
  const metrics = [m("seed", 5), m("runs.capacity=1.seed", 5), m("runs[0].seed[2]", 5, "export-json"),
    m("runs.capacity=1.capacity", 1), m("enabled", 1), m("runs.capacity=1.completed", 5),
    // Named like a parameter but a different value: an output (a derived seed, a measured capacity).
    m("derived.seed", 6), m("capacity", 2), m("label", 3),
    // Other sources never echo.
    m("seed", 5, "result-json"), m("events.seed", 5, "replay"), m("seed", 5, "sandbox")];
  const { metrics: kept, dropped } = dropEchoedParameters(metrics, { seed: 5, capacity: 1, enabled: true, label: "x" });
  assert.deepEqual(kept.map(x => [x.name, x.value, x.source]), [
    ["runs.capacity=1.completed", 5, "stdout-json"], ["derived.seed", 6, "stdout-json"], ["capacity", 2, "stdout-json"],
    ["label", 3, "stdout-json"], ["seed", 5, "result-json"], ["events.seed", 5, "replay"], ["seed", 5, "sandbox"]]);
  assert.deepEqual(dropped, ["seed", "capacity", "enabled"]);
  const none = dropEchoedParameters(metrics, {});
  assert.equal(none.metrics, metrics); assert.deepEqual(none.dropped, []);
});

test("runTarget drops a stdout seed echo so replicates can read as seed-insensitive", { timeout: 20_000 }, async t => {
  const workDir = await tempDir(t);
  const code = "console.log(JSON.stringify({ seed: 5, step_ns: 100, runs: [{ capacity: 1, seed: 5, completed: 7 }] }))";
  const result = await runTarget(stubTarget(reportStub(code)), { ...stubRun, seed: 5, parameters: { seed: 5, capacity: 1 } }, { workDir });
  assert.equal(result.status, "done", result.error);
  assert.deepEqual(result.metrics.map(x => x.name), ["step_ns", "runs.capacity=1.completed"]);
  assert.deepEqual(result.warnings, ["echoed-parameter-dropped:seed"]);
});

// --- aggregation -----------------------------------------------------------------------------------------------

const rec = (run_id, metrics, extra = {}) => ({ schema: "junction-result-v1", run_id, design_point: 0, replicate: 0, rerun: 0,
  seed: null, status: "done", parameters: {}, metrics, outputs: [], provenance: { source_sha256: "s" }, ...extra });
const experimentOf = (points = [{ design_point: 0, values: {} }], design = {}) => ({ id: "exp-20261124-0930-abcd", points, design });

test("count metrics a replay or sandbox run lacks are zero at aggregation", () => {
  const runs = [
    rec("r0000", [{ name: "agents.seen", value: 4, unit: "count", source: "replay" }, { name: "events.contact", value: 2, unit: "count", source: "replay" }]),
    rec("r0001", [{ name: "agents.seen", value: 3, unit: "count", source: "replay" }], { replicate: 1 }),
  ];
  const snapshot = structuredClone(runs);
  const { points, metricNames } = summarizeExperiment(experimentOf(), runs);
  assert.equal(points[0].metrics["events.contact"].n, 2);
  assert.equal(points[0].metrics["events.contact"].mean, 1);
  assert.equal(points[0].metrics["events.contact"].unit, "count");
  assert.deepEqual(metricNames, ["agents.seen", "events.contact"]);
  assert.deepEqual(runs, snapshot); // stored records are not rewritten
  const csv = toCsv(experimentOf(), runs).split("\r\n");
  assert.equal(csv[0], "run_id,design_point,replicate,rerun,seed,status,source_sha256,native_core_sha256,core_cli_sha256,error,warnings,agents.seen,events.contact");
  assert.equal(csv[2], "r0001,0,1,0,,done,s,,,,,3,0");
});

test("zero fill needs the same source, a count prefix and a done run", () => {
  const runs = zeroFill([
    rec("r0000", [{ name: "events.contact", value: 2, unit: "count", source: "sandbox" }, { name: "completed", value: 5, unit: "count", source: "sandbox" },
      { name: "x.events.y", value: 1, unit: null, source: "stdout-json" }]),
    rec("r0001", [{ name: "completed", value: 4, unit: "count", source: "sandbox" }]),    // filled
    rec("r0002", [{ name: "other", value: 1, unit: null, source: "stdout-json" }]),        // never read sandbox: not filled
    rec("r0003", [], { status: "failed" }),
  ]);
  assert.deepEqual(runs[1].metrics.map(m => [m.name, m.value]), [["completed", 4], ["events.contact", 0]]);
  assert.deepEqual(runs[2].metrics.map(m => m.name), ["other"]);       // and completed is not a count prefix
  assert.deepEqual(runs[3].metrics, []);
  // Package parts: a part-prefixed count is filled only for runs that have that part.
  const parts = zeroFill([
    rec("r0000", [{ name: "a.agents.seen", value: 1, unit: "count", source: "replay" }, { name: "a.events.contact", value: 1, unit: "count", source: "replay" }]),
    rec("r0001", [{ name: "a.agents.seen", value: 1, unit: "count", source: "replay" }]),
    rec("r0002", [{ name: "b.agents.seen", value: 1, unit: "count", source: "replay" }]),
  ]);
  assert.deepEqual(parts[1].metrics.map(m => [m.name, m.value]), [["a.agents.seen", 1], ["a.events.contact", 0]]);
  assert.deepEqual(parts[2].metrics.map(m => m.name), ["b.agents.seen"]);
});

test("zero fill applies to reruns so reproducibility compares like with like", () => {
  const runs = [
    rec("r0000", [{ name: "agents.seen", value: 3, unit: "count", source: "replay" }]),
    rec("r0001", [{ name: "agents.seen", value: 3, unit: "count", source: "replay" }, { name: "events.x", value: 1, unit: "count", source: "replay" }], { replicate: 1 }),
    rec("r0002", [{ name: "agents.seen", value: 3, unit: "count", source: "replay" }], { rerun: 1 }),
  ];
  assert.equal(summarizeExperiment(experimentOf(), runs).points[0].reproducible, true);
});

test("csv quotes commas and quotes", () => {
  const experiment = experimentOf([{ design_point: 0, values: { label: 'a,"b"' } }], { vary: [{ key: "label", values: ['a,"b"'] }] });
  const runs = [rec("r0000", [{ name: "m", value: 1.5, unit: null, source: "stdout-json" }], { parameters: { label: 'a,"b"', line: "x\ny" } })];
  const [header, row] = toCsv(experiment, runs).split("\r\n");
  assert.equal(header, "run_id,design_point,replicate,rerun,seed,status,source_sha256,native_core_sha256,core_cli_sha256,error,warnings,label,line,m");
  assert.equal(row, 'r0000,0,0,0,,done,s,,,,,"a,""b""","x\ny",1.5');
});

test("csv columns: design order, seed once, metric names after parameters, no duplicate headers", () => {
  const experiment = experimentOf([{ design_point: 0, values: { b: 1 } }], { fixed: { c: 2 }, vary: [{ key: "b", values: [1] }] });
  const runs = [
    rec("r0001", [{ name: "z", value: 1, unit: null, source: "sandbox" }, { name: "a", value: 0, unit: null, source: "sandbox" }],
      { parameters: { a: 9, b: 1, c: 2, seed: 7 }, seed: 7, replicate: 1 }),
    rec("r0000", [{ name: "c", value: 5, unit: null, source: "sandbox" }, { name: "seed", value: 6, unit: null, source: "stdout-json" }],
      { parameters: { a: 9, b: 1, c: 2, seed: 6 }, seed: 6 }),
  ];
  const [header, first, second] = toCsv(experiment, runs).split("\r\n");
  const columns = header.split(",");
  assert.deepEqual(columns, ["run_id", "design_point", "replicate", "rerun", "seed", "status", "source_sha256", "native_core_sha256", "core_cli_sha256",
    "error", "warnings", "b", "c", "a", "metric:a", "metric:c", "metric:seed", "z"]);
  assert.equal(new Set(columns).size, columns.length);
  assert.equal(first, "r0000,0,0,0,6,done,s,,,,,1,2,9,,5,6,");
  assert.equal(second, "r0001,0,1,0,7,done,s,,,,,1,2,9,0,,,1");
});

test("csv carries each run's code version, error and warnings (R16)", () => {
  const experiment = experimentOf();
  const runs = [
    rec("r0000", [{ name: "m", value: 1, unit: null, source: "sandbox" }, { name: "warnings", value: 2, unit: null, source: "stdout-json" }],
      { provenance: { source_sha256: "s1", native_core_sha256: "n1", core_cli_sha256: "c1" }, warnings: ["no-json-output", "metrics-duplicate"],
        parameters: { error: 3 } }),
    rec("r0001", [], { status: "failed", error: "boom, again", provenance: { source_sha256: "s2", native_core_sha256: null },
      parameters: { error: 3 } }),
  ];
  const [header, first, second] = toCsv(experiment, runs).split("\r\n");
  const columns = header.split(",");
  assert.deepEqual(columns, ["run_id", "design_point", "replicate", "rerun", "seed", "status", "source_sha256", "native_core_sha256", "core_cli_sha256",
    "error", "warnings", "param:error", "m", "metric:warnings"]);
  assert.equal(first, "r0000,0,0,0,,done,s1,n1,c1,,no-json-output;metrics-duplicate,3,1,2");
  assert.equal(second, 'r0001,0,0,0,,failed,s2,,,"boom, again",,3,,');
});

// --- lab limits: concurrency, wrapper, cooldown (UI-1 task 1) --------------------------------------------------

test("the lab runs one run at a time and refuses a higher concurrency unless the environment allows it", async t => {
  const dir = await tempDir(t);
  let live = 0, peak = 0;
  const execute = async () => { live++; peak = Math.max(peak, live); await delay(10); live--; return done({ a: 1 }); };
  const r = runner(dir, { execute });
  await assert.rejects(r.create(sandboxDesign({ concurrency: 2 })), e => e.status === 400 && /JUNCTION_LAB_MAX_CONCURRENCY/.test(e.message));
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 4 } })); // no concurrency given: the default
  await r.wait(id);
  assert.equal(peak, 1);
  assert.equal((await r.get(id)).experiment.settings.concurrency, 1);
});

test("the wrapper and the abort code reach execute and are recorded on the experiment", async t => {
  const dir = await tempDir(t);
  const seen = [];
  const execute = async (target, run, options) => { seen.push(options); return done({ a: 1 }); };
  const env = { JUNCTION_LAB_WRAPPER: "thermal-run 12 82 out --", JUNCTION_LAB_COOLDOWN_S: "0" };
  const r = runner(dir, { execute, env });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 2 } }));
  await r.wait(id);
  assert.deepEqual(seen.map(o => o.wrapper), [["thermal-run", "12", "82", "out", "--"], ["thermal-run", "12", "82", "out", "--"]]);
  assert.ok(seen.every(o => o.wrapperAbortCode === 4));
  const { experiment } = await r.get(id);
  assert.deepEqual(experiment.lab, { max_concurrency: 1, wrapper: ["thermal-run", "12", "82", "out", "--"], wrapper_abort_code: 4, cooldown_s: 0 });
  // Without a wrapper nothing is passed.
  const plain = runner(dir, { execute });
  const second = await plain.create(sandboxDesign());
  await plain.wait(second.id);
  assert.equal(seen.at(-1).wrapper, null);
  assert.equal((await plain.get(second.id)).experiment.lab.wrapper, null);
});

test("a run the wrapper aborted is recorded as interrupted with the reason, and the rest of the experiment stops", async t => {
  const dir = await tempDir(t);
  const execute = async (target, run) => run.run_id === "r0001"
    ? { status: "interrupted", abortedBy: "wrapper", error: "被包裝指令中止：KILLED at Tctl 83 C" }
    : done({ a: 1 });
  const r = runner(dir, { execute, env: { JUNCTION_LAB_WRAPPER: "thermal-run 12 82 out --" } });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 4 } }));
  await r.wait(id);
  const { experiment, runs } = await r.get(id);
  assert.equal(experiment.status, "interrupted");
  assert.deepEqual(experiment.counts, { done: 1, failed: 0, timeout: 0, cancelled: 0, interrupted: 3 });
  assert.match(runs.find(x => x.run_id === "r0001").error, /KILLED at Tctl 83/);
  // Runs that never started carry the same reason, not the "server restarted" text.
  for (const run of runs.filter(x => x.status === "interrupted")) assert.match(run.error, /KILLED at Tctl 83/, run.run_id);
  assert.match(experiment.stopReason, /KILLED at Tctl 83/);
  for (const run of runs) assert.deepEqual(validateResult(run), [], run.run_id);
  assert.match(JSON.parse(await readFile(join(dir, id, "experiment.json"), "utf8")).stopReason, /KILLED/);
});

test("the cooldown waits between runs, and a cancel ends the wait", async t => {
  const dir = await tempDir(t);
  const starts = [];
  const execute = async () => { starts.push(Date.now()); return done({ a: 1 }); };
  const r = runner(dir, { execute, env: { JUNCTION_LAB_COOLDOWN_S: "0.15" } });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 3 } }));
  await r.wait(id);
  assert.equal(starts.length, 3);
  assert.ok(starts[1] - starts[0] >= 140 && starts[2] - starts[1] >= 140, starts.join(","));
  assert.equal((await r.get(id)).experiment.lab.cooldown_s, 0.15);

  const long = runner(dir, { execute, env: { JUNCTION_LAB_COOLDOWN_S: "60" } });
  const { id: id2 } = await long.create(sandboxDesign({ seeds: { start: 1, count: 3 } }));
  await waitFor(() => long.list().find(x => x.id === id2).finished === 1);
  const began = Date.now();
  long.cancel(id2);
  await long.wait(id2);
  assert.ok(Date.now() - began < 3000);
  assert.equal((await long.get(id2)).experiment.status, "cancelled");
});

// --- runTarget with real child processes ------------------------------------------------------------------------

const stubTarget = (entry, metricSources = ["stdout-json"]) => ({ kind: "core", id: entry.id, entry, metricSources });
const reportStub = (code, extra = {}) => ({ id: "stub", kind: "report", script: null, args: ["-e", code], options: [], ...extra });
const stubRun = { run_id: "r0000", design_point: 0, replicate: 0, rerun: 0, seed: null, parameters: {} };

test("runTarget times out a hung process", { timeout: 20_000 }, async t => {
  const workDir = await tempDir(t);
  const started = Date.now();
  const result = await runTarget(stubTarget(reportStub("setTimeout(() => {}, 60000)")), stubRun, { workDir, timeoutMs: 300 });
  assert.equal(result.status, "timeout");
  assert.equal(result.error, "逾時（0.3 秒）");
  assert.ok(Date.now() - started < 5000);
  assert.deepEqual(result.metrics, []);
  assert.equal(existsSync(join(workDir, "work", "r0000")), false);
});

test("runTarget cancels through the abort signal", { timeout: 20_000 }, async t => {
  const workDir = await tempDir(t);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 200);
  const started = Date.now();
  const result = await runTarget(stubTarget(reportStub("setTimeout(() => {}, 60000)")), stubRun,
    { workDir, timeoutMs: 30_000, signal: controller.signal });
  assert.equal(result.status, "cancelled");
  assert.ok(Date.now() - started < 5000);
  const early = await runTarget(stubTarget(reportStub("process.exit(0)")), stubRun, { workDir, signal: AbortSignal.abort() });
  assert.equal(early.status, "cancelled");
});

// A core that starts a long-lived grandchild (as a wrapper or an exporter might), writes the grandchild's pid and hangs.
const grandchildStub = pidFile => reportStub(`const { spawn } = require("node:child_process");
const g = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"], { stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
setInterval(() => {}, 1e9);`);
const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
};
// Waits for the pid file and makes sure a grandchild that survives the test (the bug) is still killed afterwards.
async function grandchildOf(t, pidFile) {
  let pid = 0;
  t.after(() => { if (pid && alive(pid)) process.kill(pid, "SIGKILL"); });
  await waitFor(async () => {
    pid = Number(await readFile(pidFile, "utf8").catch(() => "")) || 0;
    return pid > 0;
  }, 10_000);
  return pid;
}

test("runTarget's timeout kills the core's grandchildren too", { timeout: 30_000, skip: process.platform === "win32" }, async t => {
  const workDir = await tempDir(t);
  const pidFile = join(workDir, "grandchild.pid");
  const running = runTarget(stubTarget(grandchildStub(pidFile)), stubRun, { workDir, timeoutMs: 3000 });
  const pid = await grandchildOf(t, pidFile);
  assert.ok(alive(pid));
  assert.equal((await running).status, "timeout");
  // A killed process stays a zombie until it is reaped, so poll for it to disappear.
  await waitFor(() => !alive(pid), 5000);
});

test("runTarget's cancel kills the core's grandchildren too", { timeout: 30_000, skip: process.platform === "win32" }, async t => {
  const workDir = await tempDir(t);
  const pidFile = join(workDir, "grandchild.pid");
  const controller = new AbortController();
  const running = runTarget(stubTarget(grandchildStub(pidFile)), stubRun, { workDir, timeoutMs: 30_000, signal: controller.signal });
  const pid = await grandchildOf(t, pidFile);
  controller.abort();
  assert.equal((await running).status, "cancelled");
  await waitFor(() => !alive(pid), 5000);
});

test("runTarget reads stdout JSON, hashes stdout and records the command", { timeout: 20_000 }, async t => {
  const workDir = await tempDir(t);
  const code = "console.log('progress'); console.log(JSON.stringify({ runs: [{ capacity: 1, completed: 7 }], ok: true, sha: 'x' }))";
  const result = await runTarget(stubTarget(reportStub(code)), stubRun, { workDir });
  assert.equal(result.status, "done"); assert.equal(result.error, null); assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.metrics, [
    { name: "runs.capacity=1.completed", value: 7, unit: null, source: "stdout-json" },
    { name: "ok", value: 1, unit: null, source: "stdout-json" },
  ]);
  assert.deepEqual(result.command, ["node", "-e", code]);
  assert.equal(result.outputs.length, 1);
  assert.equal(result.outputs[0].kind, "stdout"); assert.equal(result.outputs[0].path, null);
  assert.match(result.outputs[0].sha256, /^[0-9a-f]{64}$/);
});

test("runTarget: exit 0 without JSON is done with a warning; nonzero exit fails with the last stderr line", { timeout: 20_000 }, async t => {
  const workDir = await tempDir(t);
  const quiet = await runTarget(stubTarget(reportStub("console.log('no json here')")), stubRun, { workDir });
  assert.equal(quiet.status, "done"); assert.deepEqual(quiet.metrics, []); assert.deepEqual(quiet.warnings, ["no-json-output"]);
  const failed = await runTarget(stubTarget(reportStub("console.error('first\\nboom\\n'); process.exit(3)")), stubRun, { workDir });
  assert.equal(failed.status, "failed"); assert.equal(failed.error, "boom"); assert.deepEqual(failed.metrics, []);
  const silent = await runTarget(stubTarget(reportStub("process.exit(4)")), stubRun, { workDir });
  assert.equal(silent.error, "程序結束代碼 4");
});

test("runTarget truncates more than MAX_METRICS metrics with a warning", { timeout: 20_000 }, async t => {
  const workDir = await tempDir(t);
  const code = `console.log(JSON.stringify({ v: Array.from({ length: ${MAX_METRICS + 10} }, (_, i) => i) }))`;
  const result = await runTarget(stubTarget(reportStub(code)), stubRun, { workDir });
  assert.equal(result.status, "done");
  assert.equal(result.metrics.length, MAX_METRICS);
  assert.deepEqual(result.warnings, ["metrics-truncated"]);
});

test("runTarget passes --result-json for an entry with resultSchema and prefers that file over scraped output", { timeout: 20_000 }, async t => {
  const workDir = await tempDir(t);
  const scriptDir = await tempDir(t, "runner-stub-");
  const script = join(scriptDir, "stub.mjs");
  await writeFile(script, `import { writeFileSync } from "node:fs";
const path = process.argv[process.argv.indexOf("--result-json") + 1];
writeFileSync(path, JSON.stringify({ schema: "junction-result-v1", metrics: [{ name: "flow", value: 12, unit: "veh/h" }] }));
console.log(JSON.stringify({ flow: 99, extra: 1 }));
`);
  const entry = { id: "stub-result", kind: "report", script, args: [], options: [], resultSchema: "junction-result-v1" };
  const result = await runTarget(stubTarget(entry, ["result-json", "stdout-json"]), { ...stubRun, run_id: "r0007" }, { workDir });
  assert.equal(result.status, "done", result.error);
  assert.deepEqual(result.command, ["node", script, "--result-json", join(workDir, "work", "r0007", "result.json")]);
  // The core's own file replaces the scraped stdout numbers: the colliding "flow" (99) and the unitless "extra" are not read.
  assert.deepEqual(result.metrics, [{ name: "flow", value: 12, unit: "veh/h", source: "result-json" }]);
  assert.deepEqual(result.warnings.filter(w => !w.startsWith("engine-fallback-js")), []); // a set JUNCTION_CORE_CLI may add the fallback note
  // stdout is still hashed as an output.
  assert.deepEqual(result.outputs.map(output => output.kind), ["stdout"]);
  assert.equal(existsSync(join(workDir, "work", "r0007")), false);
});

test("runTarget falls back to scraped output when a resultSchema core writes no file, and fails on a bad file", { timeout: 20_000 }, async t => {
  const workDir = await tempDir(t);
  const scriptDir = await tempDir(t, "runner-stub-");
  const entry = { id: "stub-result", kind: "report", args: [], options: [], resultSchema: "junction-result-v1" };
  // Exit 0 and no file (a core that ignores the flag): the old extraction runs, with a warning.
  const silent = join(scriptDir, "silent.mjs");
  await writeFile(silent, "console.log(JSON.stringify({ flow: 99 }));\n");
  const fallback = await runTarget(stubTarget({ ...entry, script: silent }, ["result-json", "stdout-json"]), stubRun, { workDir });
  assert.equal(fallback.status, "done", fallback.error);
  assert.deepEqual(fallback.metrics, [{ name: "flow", value: 99, unit: null, source: "stdout-json" }]);
  assert.deepEqual(fallback.warnings, ["result-json-missing"]);
  // A file left from an earlier attempt of the same run is removed before the core starts: it is never read as this
  // run's result.
  const stale = join(workDir, "work", "r-stale");
  await mkdir(stale, { recursive: true });
  await writeFile(join(stale, "result.json"), JSON.stringify({ schema: "junction-result-v1",
    metrics: [{ name: "flow", value: 1, unit: "veh/h" }] }));
  const fresh = await runTarget(stubTarget({ ...entry, script: silent }, ["result-json", "stdout-json"]), { ...stubRun, run_id: "r-stale" },
    { workDir });
  assert.deepEqual(fresh.metrics, [{ name: "flow", value: 99, unit: null, source: "stdout-json" }]);
  assert.deepEqual(fresh.warnings, ["result-json-missing"]);
  // A file that claims the schema but holds a bad value fails the run rather than being guessed at.
  const bad = join(scriptDir, "bad.mjs");
  await writeFile(bad, `import { writeFileSync } from "node:fs";
writeFileSync(process.argv[process.argv.indexOf("--result-json") + 1],
  JSON.stringify({ schema: "junction-result-v1", metrics: [{ name: "flow", value: "x" }] }));
console.log(JSON.stringify({ flow: 99 }));
`);
  const failed = await runTarget(stubTarget({ ...entry, script: bad }, ["result-json", "stdout-json"]), stubRun, { workDir });
  assert.equal(failed.status, "failed"); assert.match(failed.error, /不是有限數值/);
});

test("runTarget measures a streamed replay, keeps its hash and deletes it unless asked to keep it", { timeout: 20_000 }, async t => {
  const workDir = await tempDir(t);
  const scriptDir = await tempDir(t, "runner-stub-");
  const script = join(scriptDir, "stream.mjs");
  const frame = (ns, events) => JSON.stringify({ type: "frame", observation: { time_ns: ns, agents: [{ id: 1, type: "car" }] }, events });
  await writeFile(script, `process.stdout.write(${JSON.stringify(`${frame(0, [{ type: "spawn" }])}\n${frame(2e9, [])}\n`)});\n`);
  const target = stubTarget({ id: "stub-stream", kind: "stream", script, args: [], options: [] }, ["replay"]);
  const result = await runTarget(target, stubRun, { workDir });
  assert.equal(result.status, "done", result.error);
  assert.deepEqual(result.command, ["node", script]); assert.equal(result.replayCommand, null);
  assert.deepEqual(result.metrics.map(m => [m.name, m.value, m.source]), [["events.spawn", 1, "replay"], ["agents.seen", 1, "replay"],
    ["agents.seen.car", 1, "replay"], ["agents.final", 1, "replay"], ["duration_s", 2, "replay"]]);
  assert.deepEqual(result.warnings.filter(w => !w.startsWith("engine-fallback-js")), []); // a set JUNCTION_CORE_CLI may add the fallback note
  assert.equal(result.outputs.length, 1);
  const [output] = result.outputs;
  assert.equal(output.kind, "replay"); assert.equal(output.path, null); assert.equal(output.part, "stub-stream");
  assert.match(output.sha256, /^[0-9a-f]{64}$/); assert.ok(output.bytes > 0);
  const replayFile = join(workDir, "replays", "r0000-stub-stream.jsonl");
  assert.equal(existsSync(replayFile), false);

  const kept = await runTarget(target, stubRun, { workDir, keepReplays: true });
  assert.equal(kept.outputs[0].path, replayFile); // outside ROOT, so absolute
  assert.equal(kept.outputs[0].sha256, output.sha256);
  assert.ok(existsSync(replayFile));
  assert.deepEqual(kept.metrics, result.metrics);
});

test("runTarget warns about replay lines it could not parse", { timeout: 20_000 }, async t => {
  const workDir = await tempDir(t);
  const scriptDir = await tempDir(t, "runner-stub-");
  const script = join(scriptDir, "stream.mjs");
  const frame = ns => JSON.stringify({ type: "frame", observation: { time_ns: ns, agents: [{ id: 1, type: "car" }] } });
  await writeFile(script, `process.stdout.write(${JSON.stringify(`${frame(0)}\n{"type":"fra\nnot json\n${frame(1e9)}\n`)});\n`);
  const target = stubTarget({ id: "stub-stream", kind: "stream", script, args: [], options: [] }, ["replay"]);
  const result = await runTarget(target, stubRun, { workDir });
  assert.equal(result.status, "done", result.error);
  assert.deepEqual(result.warnings.filter(w => !w.startsWith("engine-fallback-js")), ["replay-lines-skipped:2"]);
  assert.equal(result.metrics.find(m => m.name === "duration_s").value, 1);
});

test("runTarget (engine js, internal) runs a sandbox scenario: duration on the command line, metrics from its result file", { timeout: 60_000 }, async t => {
  const workDir = await tempDir(t);
  const target = findTarget("sandbox", "junction");
  const { expandDesign } = await import("./targets.mjs");
  const { runs } = await expandDesign({ target: { kind: "sandbox", id: "junction" }, durationS: 10, seeds: { list: [3] } }, target);
  const [run] = runs;
  const result = await runTarget(target, run, { workDir, durationS: 300, engine: "js" });
  assert.equal(result.status, "done", result.error);
  const settings = JSON.parse(result.command[result.command.indexOf("--settings") + 1]);
  assert.equal(settings.seed, 3); assert.equal("durationS" in settings, false);   // ruling R4
  assert.equal(result.command[result.command.indexOf("--duration") + 1], "10");
  assert.ok(!result.command.includes("--replay"));
  assert.ok(result.metrics.length > 5 && result.metrics.every(m => m.source === "sandbox"));
  assert.equal(result.metrics.find(m => m.name === "duration_s").value, 10);
  assert.equal(result.metrics.find(m => m.name === "duration_s").unit, "s");
  assert.deepEqual(result.outputs, []);
  assert.equal(existsSync(join(workDir, "work", run.run_id)), false);

  const kept = await runTarget(target, run, { workDir, keepReplays: true, engine: "js" });
  assert.equal(kept.status, "done", kept.error);
  assert.deepEqual(kept.metrics, result.metrics); // deterministic for one seed
  assert.equal(kept.outputs.length, 1);
  const [replay] = kept.outputs;
  assert.equal(replay.kind, "replay"); assert.match(replay.sha256, /^[0-9a-f]{64}$/); assert.ok(replay.bytes > 0);
  assert.equal(replay.path, join(workDir, "replays", `${run.run_id}-junction.jsonl`)); // outside ROOT: absolute
  assert.ok(existsSync(replay.path));
});

test("exportJsonMetrics flattens export JSON except manifests and their inputs, prefixed by path", async t => {
  const dir = await tempDir(t);
  await mkdir(join(dir, "a"), { recursive: true });
  await writeFile(join(dir, "comparison.json"), JSON.stringify({ runs: [{ capacity: 1, completed: 3 }] }));
  await writeFile(join(dir, "a", "detail.json"), JSON.stringify({ x: 2 }));
  // A manifest's named inputs (geometry, signal plans) are scenario data, not results.
  await writeFile(join(dir, "a", "manifest.json"), JSON.stringify({ y: 1, map: "map.json", nested: { signals: "../signals.json" } }));
  await writeFile(join(dir, "a", "map.json"), JSON.stringify({ lanes: [[0, 1], [2, 3]] }));
  await writeFile(join(dir, "signals.json"), JSON.stringify({ cycle: 90 }));
  await writeFile(join(dir, "studio-run.json"), JSON.stringify({ z: 1 }));
  await writeFile(join(dir, "broken.json"), "{");
  const { metrics, warnings } = await exportJsonMetrics(dir);
  assert.deepEqual(metrics, [
    { name: "a/detail.x", value: 2, unit: null, source: "export-json" },
    { name: "comparison.runs.capacity=1.completed", value: 3, unit: null, source: "export-json" },
  ]);
  assert.deepEqual(warnings, ["metrics-parse-error"]);
});

test("writeCsv waits for drain without piling up error listeners", async t => {
  const dir = await tempDir(t);
  const metrics = Array.from({ length: 20 }, (_, i) => ({ name: `metric.${i}`, value: i + 0.123456789, unit: null, source: "sandbox" }));
  const runs = Array.from({ length: 3000 }, (_, i) => rec(`r${String(i).padStart(4, "0")}`, metrics));
  const warnings = [];
  const onWarning = warning => warnings.push(warning);
  process.on("warning", onWarning);
  t.after(() => process.off("warning", onWarning));
  const path = join(dir, "results.csv");
  await writeCsv(path, experimentOf(), runs);
  await delay(20); // warnings are emitted on a later tick
  assert.deepEqual(warnings.map(w => w.name), []);
  assert.equal(await readFile(path, "utf8"), toCsv(experimentOf(), runs));
});

// --- runTarget with a real wrapper process ------------------------------------------------------------------------

// A wrapper that logs its own argv to `log`, then runs the command after it (like thermal-run does), or exits `abortWith`.
async function wrapperScript(dir, { log, abortWith = null, message = "" }) {
  const path = join(dir, "wrap.mjs");
  await writeFile(path, `import { appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
if (${JSON.stringify(abortWith)} !== null) { process.stderr.write(${JSON.stringify(message)} + "\\n"); process.exit(${JSON.stringify(abortWith)}); }
const args = process.argv.slice(2);
const [cmd, ...rest] = args.slice(args.indexOf("--") + 1);
const child = spawn(cmd, rest, { stdio: "inherit" });
child.on("close", code => process.exit(code ?? 1));
`);
  return path;
}

test("runTarget puts the wrapper in front of the child process", { timeout: 20_000 }, async t => {
  const workDir = await tempDir(t);
  const log = join(workDir, "wrapper.log");
  const script = await wrapperScript(workDir, { log });
  const result = await runTarget(stubTarget(reportStub('console.log(JSON.stringify({ a: 7 }))')), stubRun,
    { workDir, wrapper: [process.execPath, script, "marker", "--"], wrapperAbortCode: 4 });
  assert.equal(result.status, "done", result.error);
  assert.equal(result.metrics.find(m => m.name === "a")?.value, 7);
  const [argv] = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(argv.slice(0, 4), ["marker", "--", process.execPath, "-e"]);
});

test("a child the wrapper aborted (its abort code) is interrupted, with the reason; other exit codes stay failed", { timeout: 20_000 }, async t => {
  const workDir = await tempDir(t);
  const log = join(workDir, "wrapper.log");
  const abort = await wrapperScript(workDir, { log, abortWith: 4, message: "KILLED at Tctl 83 C after 5s" });
  const aborted = await runTarget(stubTarget(reportStub("process.exit(0)")), stubRun,
    { workDir, wrapper: [process.execPath, abort], wrapperAbortCode: 4 });
  assert.equal(aborted.status, "interrupted");
  assert.equal(aborted.abortedBy, "wrapper");
  assert.match(aborted.error, /被包裝指令中止/);
  assert.match(aborted.error, /KILLED at Tctl 83 C/);
  assert.deepEqual(aborted.metrics, []);
  // The same exit code without a wrapper is an ordinary failure.
  const plain = await runTarget(stubTarget(reportStub("process.exit(4)")), stubRun, { workDir });
  assert.equal(plain.status, "failed");
  // A different code from the wrapper is a failure, not an abort.
  const other = await wrapperScript(workDir, { log, abortWith: 1, message: "bad flag" });
  const failed = await runTarget(stubTarget(reportStub("process.exit(0)")), stubRun,
    { workDir, wrapper: [process.execPath, other], wrapperAbortCode: 4 });
  assert.equal(failed.status, "failed");
  assert.equal(failed.abortedBy, undefined);
});

test("a wrapper that cannot start fails the run instead of running the child unwrapped", { timeout: 20_000 }, async t => {
  const workDir = await tempDir(t);
  const result = await runTarget(stubTarget(reportStub('console.log(JSON.stringify({ a: 1 }))')), stubRun,
    { workDir, wrapper: ["/nonexistent/thermal-run-xyz"], wrapperAbortCode: 4 });
  assert.equal(result.status, "failed");
  assert.match(result.error, /ENOENT|nonexistent/);
});

test("a fall back from the C++ core to the JS CLI is written to the run's warnings, never silent", { timeout: 20_000, skip: process.platform === "win32" }, async t => {
  const workDir = await tempDir(t);
  const scriptDir = await tempDir(t, "runner-stub-");
  const script = join(scriptDir, "stream.mjs");
  await writeFile(script, 'process.stdout.write(JSON.stringify({ type: "frame", observation: { time_ns: 0, agents: [] }, events: [] }) + "\\n");\n');
  const saved = process.env.JUNCTION_CORE_CLI;
  process.env.JUNCTION_CORE_CLI = "/bin/false";
  t.after(() => { if (saved === undefined) delete process.env.JUNCTION_CORE_CLI; else process.env.JUNCTION_CORE_CLI = saved; });
  const target = stubTarget({ id: "stream-corridor-manifest", kind: "stream", script, args: [], options: [] }, ["replay"]);
  const result = await runTarget(target, stubRun, { workDir });
  assert.equal(result.status, "done", result.error);
  assert.ok(result.warnings.some(w => /^engine-fallback-js: /.test(w)), result.warnings.join("|"));
});

test("the experiment on disk keeps the country its runs took place in", async t => {
  const dir = await tempDir(t);
  const r = runner(dir, { execute: async () => ({ ...done({ a: 1 }), country: "GB" }) });
  const { id } = await r.create(sandboxDesign({ seeds: { start: 1, count: 2 } }));
  await r.wait(id);
  assert.equal(JSON.parse(await readFile(join(dir, id, "experiment.json"), "utf8")).country, "GB");
});
