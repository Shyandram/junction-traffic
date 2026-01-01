import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ROOT } from "../core-args.mjs";
import { ExperimentRunner } from "./runner.mjs";
import { firstDifference, verifyExperiment } from "./verify-experiment.mjs";

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "verify-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// A small real experiment: the junction sandbox for 10 s with two seeds, replays kept.
async function smallExperiment(dir, { keepReplays = true } = {}) {
  const runner = new ExperimentRunner({ root: ROOT, dir, env: {} });
  const { id } = await runner.create({ target: { kind: "sandbox", id: "junction" }, durationS: 10, keepReplays, seeds: { start: 1, count: 2 } });
  await runner.wait(id);
  const { experiment } = await runner.get(id);
  assert.equal(experiment.status, "done", JSON.stringify(experiment.counts));
  return id;
}

test("firstDifference points at the byte, the line and the text where two files part", () => {
  const a = Buffer.from('{"t":0}\n{"t":1,"x":5}\n{"t":2}\n');
  const b = Buffer.from('{"t":0}\n{"t":1,"x":7}\n{"t":2}\n');
  assert.deepEqual(firstDifference(a, b), { byte: 19, line: 2, first: '{"t":1,"x":5}', second: '{"t":1,"x":7}' });
  assert.equal(firstDifference(a, Buffer.from(a)), null);
  // A shorter file differs at its end.
  const cut = firstDifference(a, a.subarray(0, 10));
  assert.equal(cut.byte, 10); assert.equal(cut.line, 2);
  assert.equal(firstDifference(Buffer.alloc(0), Buffer.from("x")).byte, 0);
  // A very long line is cut around the difference, so the two excerpts still show it.
  const long = firstDifference(Buffer.from(`${"a".repeat(500)}b${"a".repeat(500)}`), Buffer.from(`${"a".repeat(500)}c${"a".repeat(500)}`));
  assert.ok(long.first.length <= 200 && long.second.length <= 200);
  assert.ok(long.first.includes("ab") && long.second.includes("ac"));
});

test("a small sandbox experiment verifies as identical when rerun", { timeout: 240_000 }, async t => {
  const dir = await tempDir(t);
  const id = await smallExperiment(dir);
  const result = await verifyExperiment({ dir, id, runs: 2 });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.first, null);
  assert.equal(result.checked.length, 2);
  assert.ok(result.checked.every(item => item.status === "same" && item.compared === "replay"));
  // Nothing is left behind: not in the experiment folder, not in the temp directory it used.
  assert.deepEqual((await readdir(join(dir, id))).filter(name => name !== "work").sort(), ["experiment.json", "replays", "repro.json", "results.csv", "runs.jsonl"]);
  assert.equal((await readdir(join(dir, id, "replays"))).length, 2);
});

test("one flipped bit in a kept replay is reported with the run, the byte and the line", { timeout: 240_000 }, async t => {
  const dir = await tempDir(t);
  const id = await smallExperiment(dir);
  const files = (await readdir(join(dir, id, "replays"))).sort();
  const path = join(dir, id, "replays", files[1]); // the second run
  const bytes = await readFile(path);
  const at = Math.floor(bytes.length / 2);
  bytes[at] ^= 0x01;
  await writeFile(path, bytes);
  const result = await verifyExperiment({ dir, id, runs: 2 });
  assert.equal(result.ok, false);
  assert.equal(result.checked[0].status, "same");
  assert.equal(result.checked[1].status, "different");
  assert.equal(result.first.run_id, "r0001");
  assert.equal(result.first.byte, at);
  assert.ok(result.first.line >= 1);
  assert.notEqual(result.first.stored, result.first.rerun);
  assert.match(result.first.message, /r0001/);
  assert.match(result.first.message, new RegExp(`第 ${result.first.line} 行`));
});

test("a changed hash in the record is a difference even when no replay file was kept", { timeout: 240_000 }, async t => {
  const dir = await tempDir(t);
  // Since v0.6 (T13, U2) the sandbox runs on the C++ core, which always publishes a replay: without keepReplays the record holds
  // its hash (path null) and no file, so verification compares hashes only.
  const id = await smallExperiment(dir, { keepReplays: false });
  const lines = (await readFile(join(dir, id, "runs.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.ok(lines.every(record => record.outputs.some(output => output.kind === "replay" && output.path === null && /^[0-9a-f]{64}$/.test(output.sha256))));
  const clean = await verifyExperiment({ dir, id, runs: 1 });
  assert.equal(clean.ok, true, JSON.stringify(clean));
  assert.equal(clean.checked[0].compared, "replay");
  // Change the recorded hash: the rerun no longer matches it, and with no kept file there is no byte to point at.
  const output = lines[0].outputs.find(item => item.kind === "replay");
  output.sha256 = "0".repeat(64);
  await writeFile(join(dir, id, "runs.jsonl"), `${lines.map(record => JSON.stringify(record)).join("\n")}\n`);
  const result = await verifyExperiment({ dir, id, runs: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.first.run_id, "r0000");
  assert.equal(result.first.stored, "0".repeat(64));
  assert.match(result.first.message, /重播雜湊不同/);
});

test("the command line prints the verdict and exits 0 for identical, 1 for different, 2 for a bad call", { timeout: 240_000 }, async t => {
  const dir = await tempDir(t);
  const id = await smallExperiment(dir);
  const run = (...args) => spawnSync(process.execPath, ["studio/lab/verify-experiment.mjs", ...args], { cwd: ROOT, encoding: "utf8", env: { ...process.env, JUNCTION_EXPERIMENTS_DIR: dir } });
  const same = run(id, "--runs", "1");
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stdout, /完全一致/);
  assert.equal(run().status, 2);
  assert.equal(run("exp-20200101-0000-dead").status, 2);
  assert.equal(run(id, "--runs", "0").status, 2);
  const files = (await readdir(join(dir, id, "replays"))).sort();
  const path = join(dir, id, "replays", files[0]);
  const bytes = await readFile(path);
  bytes[bytes.length - 3] ^= 0x01;
  await writeFile(path, bytes);
  const different = run(id, "--runs", "1");
  assert.equal(different.status, 1);
  assert.match(different.stdout, /第一個不同處/);
});
