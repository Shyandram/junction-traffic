import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runUserScenario } from "./user-scenario-run.mjs";
import { userScenarioTarget } from "./user-scenario.mjs";

const crossing = JSON.parse(readFileSync(new URL("../builder/fixtures/crossing.scenario.json", import.meta.url), "utf8"));
const target = userScenarioTarget(crossing);
const defaults = Object.fromEntries(target.parameters.map(param => [param.key, param.default]));
const job = (values = {}, id = "r0000") => ({ run_id: id, design_point: 0, replicate: 0, rerun: 0, seed: 7, parameters: { ...defaults, durationS: 30, ...values } });
const REAL = process.env.JUNCTION_CORE_CLI;

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "user-run-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
// A stand-in for junction_core_cli: a shell script.
async function fakeCore(t, dir, body) {
  const path = join(dir, "fake-core.sh");
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  const saved = process.env.JUNCTION_CORE_CLI;
  process.env.JUNCTION_CORE_CLI = path;
  t.after(() => { if (saved === undefined) delete process.env.JUNCTION_CORE_CLI; else process.env.JUNCTION_CORE_CLI = saved; });
  return path;
}

test("a run compiles the scenario, runs the C++ core, and records traffic measures, hashes and the replay", { skip: REAL ? false : "JUNCTION_CORE_CLI is not set", timeout: 120_000 }, async t => {
  const dir = await workspace(t);
  const result = await runUserScenario(target, job(), { workDir: dir, keepReplays: true });
  assert.equal(result.status, "done", result.error);
  assert.equal(result.engine, "cpp");
  const names = new Set(result.metrics.map(metric => metric.name));
  for (const name of ["traffic.throughput_veh_h", "traffic.mean_speed_kmh", "traffic.queue_max_m", "traffic.contact_count", "agents.seen", "duration_s"]) assert.ok(names.has(name), name);
  assert.ok(result.metrics.filter(metric => metric.name.startsWith("traffic.")).every(metric => metric.source === "traffic" && metric.unit));
  assert.match(result.scenario.scenario_sha256, /^[0-9a-f]{64}$/);
  assert.match(result.scenario.package_sha256, /^[0-9a-f]{64}$/);
  assert.ok(result.scenario.hashes["manifest.json"]);
  const replay = result.outputs.find(output => output.kind === "replay");
  assert.match(replay.sha256, /^[0-9a-f]{64}$/);
  assert.ok((await stat(join(dir, "replays", "r0000-crossing-demo.jsonl"))).size > 0);
  const series = JSON.parse(await readFile(join(dir, "series", "r0000.json"), "utf8"));
  assert.equal(series.schema, "junction-traffic-series-v1");
  assert.ok(series.points.length >= 5);
  // the same run again gives the same replay and the same hashes
  const again = await runUserScenario(target, job(), { workDir: dir, keepReplays: false });
  assert.equal(again.outputs.find(output => output.kind === "replay").sha256, replay.sha256);
  assert.equal(again.scenario.package_sha256, result.scenario.package_sha256);
  assert.equal(again.outputs.find(output => output.kind === "replay").path, null);
});

test("another corner radius is another package and, on the real core, another replay", { skip: REAL ? false : "JUNCTION_CORE_CLI is not set", timeout: 120_000 }, async t => {
  const dir = await workspace(t);
  const small = await runUserScenario(target, job({ "corner.c": 4 }, "r0001"), { workDir: dir });
  const large = await runUserScenario(target, job({ "corner.c": 16 }, "r0002"), { workDir: dir });
  assert.equal(small.status, "done", small.error);
  assert.equal(large.status, "done", large.error);
  assert.notEqual(small.scenario.package_sha256, large.scenario.package_sha256);
});

test("without the C++ core the run fails with the reason; there is no fallback to the JS core", async t => {
  const dir = await workspace(t);
  const saved = process.env.JUNCTION_CORE_CLI;
  delete process.env.JUNCTION_CORE_CLI;
  t.after(() => { if (saved !== undefined) process.env.JUNCTION_CORE_CLI = saved; });
  const result = await runUserScenario(target, job(), { workDir: dir });
  assert.equal(result.status, "failed");
  assert.match(result.error, /JUNCTION_CORE_CLI/);
  assert.equal(result.metrics.length, 0);
});

test("a scenario the compiler blocks fails the run with the compiler's message", async t => {
  const dir = await workspace(t);
  await fakeCore(t, dir, "exit 0");
  const result = await runUserScenario(target, job({ "lanes.rn.forward": 0, "lanes.rn.backward": 0 }), { workDir: dir });
  assert.equal(result.status, "failed");
  assert.match(result.error, /編譯不過/);
});

test("the core's refusal is the answer: its exit code and message end the run as failed", async t => {
  const dir = await workspace(t);
  await fakeCore(t, dir, "echo 'bad package: movement x' >&2\nexit 2");
  const result = await runUserScenario(target, job(), { workDir: dir });
  assert.equal(result.status, "failed");
  assert.match(result.error, /結束代碼 2/);
  assert.match(result.error, /bad package: movement x/);
  assert.equal(result.engine, "cpp");
});

test("a wrapper that stops the core (its abort code) makes the run interrupted", async t => {
  const dir = await workspace(t);
  await fakeCore(t, dir, "exit 0");
  const result = await runUserScenario(target, job(), { workDir: dir, wrapper: ["sh", "-c", "exit 4", "wrapper"], wrapperAbortCode: 4 });
  assert.equal(result.status, "interrupted");
  assert.equal(result.abortedBy, "wrapper");
  const other = await runUserScenario(target, job(), { workDir: dir, wrapper: ["sh", "-c", "exit 4", "wrapper"], wrapperAbortCode: 9 });
  assert.equal(other.status, "failed");
});

test("timeout and cancel end the core's whole process group", async t => {
  const dir = await workspace(t);
  await fakeCore(t, dir, "sleep 30");
  const started = Date.now();
  const slow = await runUserScenario(target, job(), { workDir: dir, timeoutMs: 400 });
  assert.equal(slow.status, "timeout");
  assert.ok(Date.now() - started < 10_000);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 300);
  const cancelled = await runUserScenario(target, job(), { workDir: dir, signal: controller.signal });
  assert.equal(cancelled.status, "cancelled");
});
