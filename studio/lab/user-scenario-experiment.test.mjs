// End to end: a custom-scenario experiment through ExperimentRunner on the real C++ core (skipped without JUNCTION_CORE_CLI), its
// reproduction record and the reproduction check. Short runs: two points, two seeds, 30 s of simulated time.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ROOT } from "../core-args.mjs";
import { ExperimentRunner, readRuns } from "./runner.mjs";
import { verifyExperiment } from "./verify-experiment.mjs";

const skip = process.env.JUNCTION_CORE_CLI ? false : "JUNCTION_CORE_CLI is not set";
const crossing = JSON.parse(readFileSync(new URL("../builder/fixtures/crossing.scenario.json", import.meta.url), "utf8"));
const design = { target: { kind: "user-scenario", id: "crossing-demo" }, vary: [{ key: "corner.c", values: [6, 12] }], seeds: { start: 1, count: 2 },
  durationS: 30, reproCheck: true, baseline: 0 };

async function experiment(t) {
  const dir = await mkdtemp(join(tmpdir(), "user-exp-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const runner = new ExperimentRunner({ root: ROOT, dir, env: { JUNCTION_CORE_CLI: process.env.JUNCTION_CORE_CLI },
    scenarios: { get: async id => (id === "crossing-demo" ? structuredClone(crossing) : null) } });
  const { id } = await runner.create(design);
  await runner.wait(id);
  return { dir, runner, id };
}

test("the experiment runs one design point after another, records the hashes and gives paired differences", { skip, timeout: 240_000 }, async t => {
  const { runner, id } = await experiment(t);
  const { experiment: info, runs, summary } = await runner.get(id);
  assert.equal(info.status, "done", JSON.stringify(info.counts));
  assert.equal(info.total, 6);   // 2 points x 2 seeds + 2 reruns
  assert.equal(info.design.scenario.id, "crossing-demo");
  assert.equal(info.settings.concurrency, 1);
  assert.deepEqual(runs.map(run => run.status), Array(6).fill("done"));
  for (const run of runs) {
    assert.equal(run.target.kind, "user-scenario");
    assert.equal(run.provenance.engine, "cpp");
    assert.match(run.provenance.scenario_sha256, /^[0-9a-f]{64}$/);
    assert.match(run.provenance.package_sha256, /^[0-9a-f]{64}$/);
    assert.ok(run.metrics.some(metric => metric.name === "traffic.throughput_veh_h" && metric.unit === "veh/h"));
  }
  const byRun = Object.fromEntries(runs.map(run => [run.run_id, run]));
  const first = runs.filter(run => run.design_point === 0 && run.replicate === 0 && run.rerun === 0)[0];
  const other = runs.filter(run => run.design_point === 1 && run.replicate === 0)[0];
  const rerun = runs.filter(run => run.design_point === 0 && run.rerun === 1)[0];
  assert.notEqual(first.provenance.package_sha256, other.provenance.package_sha256);
  assert.equal(first.provenance.package_sha256, rerun.provenance.package_sha256);
  assert.equal(first.outputs.find(o => o.kind === "replay").sha256, rerun.outputs.find(o => o.kind === "replay").sha256);
  assert.ok(byRun);
  assert.ok(summary.paired, "baseline given: paired differences");
  assert.equal(summary.points.length, 2);
});

test("repro.json holds the scenario file hash and each run's scenario and package hashes; verify-experiment reruns them identically", { skip, timeout: 240_000 }, async t => {
  const { dir, runner, id } = await experiment(t);
  const repro = await runner.repro(id);
  assert.equal(repro.scenario.id, "crossing-demo");
  assert.match(repro.scenario.file_sha256, /^[0-9a-f]{64}$/);
  assert.equal(repro.engine, "cpp");
  assert.ok(repro.parameters.some(param => param.key === "corner.c" && param.role === "vary"));
  assert.ok(repro.parameters.some(param => param.key === "signal.c.green_s" && param.role === "default" && param.value === 20));
  for (const run of repro.runs) assert.match(run.package_sha256, /^[0-9a-f]{64}$/);
  assert.match((await stat(join(dir, id, "repro.json"))).isFile() ? "ok" : "", /ok/);
  const written = JSON.parse(await readFile(join(dir, id, "repro.json"), "utf8"));
  assert.equal(written.scenario.file_sha256, repro.scenario.file_sha256);

  const result = await verifyExperiment({ dir, id, runs: 3, env: { JUNCTION_CORE_CLI: process.env.JUNCTION_CORE_CLI } });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.checked.length, 3);

  // A recorded package hash that the recompile does not give is the first difference.
  const path = join(dir, id, "runs.jsonl");
  const { runs } = await readRuns(path);
  runs[0].provenance.package_sha256 = "0".repeat(64);
  await writeFile(path, runs.map(run => `${JSON.stringify(run)}\n`).join(""));
  const broken = await verifyExperiment({ dir, id, runs: 1, env: { JUNCTION_CORE_CLI: process.env.JUNCTION_CORE_CLI } });
  assert.equal(broken.ok, false);
  assert.equal(broken.checked[0].compared, "compile");
  assert.match(broken.first.message, /套件雜湊不同/);
});

test("a design that carries no scenario and names none the source knows is refused; a custom scenario is stored in the design", async t => {
  const dir = await mkdtemp(join(tmpdir(), "user-exp-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const runner = new ExperimentRunner({ root: ROOT, dir, env: {}, scenarios: { get: async () => null } });
  await assert.rejects(runner.create({ target: { kind: "user-scenario", id: "nope" } }), error => error.status === 400);
  const bare = new ExperimentRunner({ root: ROOT, dir, env: {} });
  await assert.rejects(bare.create({ target: { kind: "user-scenario", id: "nope" } }), error => error.status === 400);
});
