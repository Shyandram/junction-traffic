import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { findRunPackage, runSignals } from "./place-run.mjs";

test("place run: the package of a replay is found by the run record, and its signal document is read", async t => {
  const runs = await mkdtemp(join(tmpdir(), "junction-place-run-"));
  t.after(() => rm(runs, { recursive: true, force: true }));
  const dir = join(runs, "20261224-000000-job-1-package-site-package");
  await mkdir(dir);
  await writeFile(join(dir, "studio-run.json"), JSON.stringify({ outputs: [{ path: "studio/runs/a.jsonl" }] }));
  await writeFile(join(dir, "manifest.json"), JSON.stringify({ step_ns: 100000000, closed_loop: { signals: "signals.json" } }));
  await writeFile(join(dir, "signals.json"), JSON.stringify({ format: "red-green-cycle-v2",
    groups: [{ signal_group_id: "g", cycle_ticks: 600, green_from_tick: 0, green_until_tick: 200, yellow_ticks: 30, source: "s" }] }));
  assert.equal(await findRunPackage(runs, "a.jsonl"), dir);
  assert.equal(await findRunPackage(runs, "b.jsonl"), null);
  assert.deepEqual(await runSignals(runs, "a.jsonl"), { step_s: 0.1, document: JSON.parse((await import("node:fs")).readFileSync(join(dir, "signals.json"), "utf8")) });
  assert.equal(await runSignals(runs, "b.jsonl"), null);
});
