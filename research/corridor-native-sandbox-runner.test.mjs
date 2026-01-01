// v0.6 T13 Step 5 (decision U2): the experiment runner's sandbox targets go through the C++ core. Needs JUNCTION_CORE_CLI.
// `engine: "js"` stays as the internal path for G29 and tests; the UI and the runner's callers never pass it.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runTarget } from "../studio/lab/runner.mjs";
import { findTarget } from "../studio/lab/targets.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const real = { skip: cli ? false : "JUNCTION_CORE_CLI is not set" };
const run = (seed, parameters = {}) => ({ run_id: `r${seed}`, seed, parameters: { seed, ...parameters } });

async function inTemp(t, body) {
  const workDir = await mkdtemp(join(tmpdir(), "v06-runner-"));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  return body(workDir);
}

test("v06 a sandbox target runs on the C++ core and reports the sandbox's metric names plus the replay's", real, t => inTemp(t, async workDir => {
  const target = findTarget("sandbox", "junction");
  const result = await runTarget(target, run(1, { durationS: 60 }), { workDir });
  assert.equal(result.status, "done", result.error);
  assert.equal(result.engine, "cpp");
  assert.deepEqual(result.command, [result.command[0], "<package>"]);
  const names = new Set(result.metrics.map(metric => metric.name));
  for (const name of ["completed", "meanTravel", "averageSpeed", "events.spawn", "traffic.completed_count", "duration_s"]) assert.ok(names.has(name), name);
  assert.equal(result.metrics.find(metric => metric.name === "duration_s").value, 60);
  assert.equal(result.outputs.filter(output => output.kind === "replay").length, 1);
  assert.deepEqual(result.warnings, []);
}));

test("v06 the same sandbox run twice gives the same replay hash and the crash scene says its script was not run", real, t => inTemp(t, async workDir => {
  const target = findTarget("sandbox", "crash");
  const first = await runTarget(target, run(2, { durationS: 30 }), { workDir });
  const second = await runTarget(target, { ...run(2, { durationS: 30 }), run_id: "again" }, { workDir });
  assert.equal(first.status, "done", first.error);
  assert.equal(first.outputs[0].sha256, second.outputs[0].sha256);
  assert.ok(first.warnings.includes("sandbox-script-not-run:crash"));
}));

test("v06 a missing core fails the sandbox run and never falls back to the JS engine", t => inTemp(t, async workDir => {
  const saved = process.env.JUNCTION_CORE_CLI;
  delete process.env.JUNCTION_CORE_CLI;
  try {
    const result = await runTarget(findTarget("sandbox", "junction"), run(1, { durationS: 10 }), { workDir });
    assert.equal(result.status, "failed");
    assert.match(result.error, /JUNCTION_CORE_CLI/u);
    assert.equal(result.metrics.length, 0);
  } finally {
    if (saved !== undefined) process.env.JUNCTION_CORE_CLI = saved;
  }
}));

test("v06 engine js is the internal path: the frozen JS engine, its own metric names, engine js", t => inTemp(t, async workDir => {
  const result = await runTarget(findTarget("sandbox", "junction"), run(1, { durationS: 10 }), { workDir, engine: "js" });
  assert.equal(result.status, "done", result.error);
  assert.equal(result.engine, "js");
  assert.ok(result.metrics.some(metric => metric.name === "meanTravel") && result.metrics.every(metric => !metric.name.startsWith("traffic.")));
}));
