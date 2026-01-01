import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { RIDER_OUTCOMES } from "../sandbox/rider.js";
import { RESULT_SCHEMA } from "./result.mjs";
import { runSandbox, tallyEvents } from "./sandbox-run.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const cli = "studio/lab/sandbox-run.mjs";
const byName = metrics => Object.fromEntries(metrics.map(x => [x.name, x]));

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "sandbox-run-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("same seed gives identical metrics; different seeds differ", { timeout: 120_000 }, () => {
  const a = runSandbox({ scenario: "junction", settings: { seed: 3 }, durationS: 60 });
  const b = runSandbox({ scenario: "junction", settings: { seed: 3 }, durationS: 60 });
  const c = runSandbox({ scenario: "junction", settings: { seed: 4 }, durationS: 60 });
  assert.deepEqual(a.metrics, b.metrics); assert.notDeepEqual(a.metrics, c.metrics);
  const m = byName(a.metrics);
  assert.equal(m.duration_s.value, 60); assert.equal(m.meanTravel.unit, "s"); assert.equal(m.completed.unit, "count");
  assert.equal(m.averageSpeed.unit, "m/s"); assert.equal(m.duration_s.unit, "s"); assert.equal(m["contacts.touch"].unit, "count");
  assert.ok(a.metrics.every(x => x.source === "sandbox" && Number.isFinite(x.value)));
  assert.equal(a.jsonl, undefined);
});

test("tallyEvents counts types and rider outcomes; unknown outcomes land in rider.other", () => {
  const empty = tallyEvents([]);
  assert.deepEqual(empty.events, {});
  assert.deepEqual(Object.keys(empty.rider), [...RIDER_OUTCOMES, "other"]);
  assert.ok(Object.values(empty.rider).every(v => v === 0));

  const tally = tallyEvents([
    { type: "spawn" }, { type: "spawn" }, { type: "near_miss" },
    { type: "rider_outcome", outcome: RIDER_OUTCOMES[0] }, { type: "rider_outcome", outcome: RIDER_OUTCOMES[0] },
    { type: "rider_outcome", outcome: RIDER_OUTCOMES[1] },
    { type: "rider_outcome", outcome: "teleported" }, { type: "rider_outcome" },
    { type: "constructor" },
  ]);
  assert.deepEqual(tally.events, { spawn: 2, near_miss: 1, rider_outcome: 5, constructor: 1 });
  assert.equal(tally.rider[RIDER_OUTCOMES[0]], 2);
  assert.equal(tally.rider[RIDER_OUTCOMES[1]], 1);
  assert.equal(tally.rider.other, 2);
  assert.equal(Object.values(tally.rider).reduce((a, b) => a + b, 0), tally.events.rider_outcome);
  // Other events that merely carry an outcome field are not rider outcomes.
  assert.equal(tallyEvents([{ type: "spawn", outcome: "stayed" }]).rider.stayed, 0);
});

// Returns the total rider outcome count so callers can tell whether the non-zero path was exercised.
function assertRiderInvariants(metrics) {
  const m = byName(metrics);
  const ids = [...RIDER_OUTCOMES, "other"];
  for (const id of ids) {
    assert.ok(Number.isInteger(m[`rider.${id}`]?.value), id);
    assert.equal(m[`rider.${id}`].unit, "count");
  }
  const total = ids.reduce((sum, id) => sum + m[`rider.${id}`].value, 0);
  assert.equal(total, m["events.rider_outcome"]?.value ?? 0);
  const eventRows = metrics.filter(x => x.name.startsWith("events."));
  assert.ok(eventRows.every(x => x.value >= 1 && x.unit === "count"));
  return total;
}

test("rider counts are complete and sum to the rider_outcome events", { timeout: 120_000 }, () => {
  assertRiderInvariants(runSandbox({ scenario: "crash", settings: { seed: 2 }, durationS: 20 }).metrics);
});

test("a run that produces rider outcomes keeps the same invariants", { timeout: 300_000 }, () => {
  // Search instead of hard-coding a seed: which seed yields an outcome depends on the shared engine's RNG stream.
  for (let seed = 1; seed <= 20; seed++) {
    const { metrics } = runSandbox({ scenario: "junction", settings: { seed }, durationS: 300 });
    if (assertRiderInvariants(metrics) > 0) return;
  }
  assert.fail("no junction seed in 1..20 produced a rider_outcome event in 300 s; widen the search or the duration");
});

test("recording a replay does not change the metrics", { timeout: 120_000 }, () => {
  const plain = runSandbox({ scenario: "crash", settings: { seed: 2 }, durationS: 20 });
  const replayed = runSandbox({ scenario: "crash", settings: { seed: 2 }, durationS: 20, replay: true });
  assert.deepEqual(replayed.metrics, plain.metrics);
  const lines = replayed.jsonl.trim().split("\n");
  assert.equal(JSON.parse(lines[0]).type, "scene");
  assert.ok(lines.length > 100);
});

test("cli writes result-json and an optional replay", { timeout: 120_000 }, async t => {
  const dir = await tempDir(t);
  const out = join(dir, "result.json");
  const replay = join(dir, "replay.jsonl");
  const run = spawnSync(process.execPath, [cli, "--scenario", "crash", "--settings", "{\"seed\":2}",
    "--duration", "20", "--result-json", out, "--replay", replay], { cwd: root, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "", "the CLI must not print to stdout");
  const record = JSON.parse(await readFile(out, "utf8"));
  assert.equal(record.schema, RESULT_SCHEMA);
  assert.ok(record.metrics.length > 10 && record.metrics.every(x => x.source === "sandbox"));
  assert.ok(!existsSync(`${out}.tmp`));
  assert.equal(JSON.parse((await readFile(replay, "utf8")).split("\n")[0]).type, "scene");
});

test("cli without --replay writes no replay", { timeout: 120_000 }, async t => {
  const dir = await tempDir(t);
  const out = join(dir, "result.json");
  execFileSync(process.execPath, [cli, "--scenario", "narrow", "--settings", "{}", "--duration", "10", "--result-json", out],
    { cwd: root, stdio: "pipe" });
  assert.equal(JSON.parse(await readFile(out, "utf8")).schema, RESULT_SCHEMA);
});

test("unknown scenario exits 2", async t => {
  const out = join(await tempDir(t), "result.json");
  assert.throws(() => execFileSync(process.execPath, [cli, "--scenario", "nope", "--settings", "{}",
    "--duration", "10", "--result-json", out], { cwd: root, stdio: "pipe" }), e => e.status === 2);
  assert.ok(!existsSync(out));
});

test("usage errors exit 2 with a message on stderr", async t => {
  const out = join(await tempDir(t), "result.json");
  const base = ["--scenario", "junction", "--settings", "{}", "--duration", "10", "--result-json", out];
  const swap = (flag, value) => { const args = [...base]; args[args.indexOf(flag) + 1] = value; return args; };
  const cases = {
    "settings not JSON": swap("--settings", "{seed:"),
    "settings an array": swap("--settings", "[1]"),
    "settings null": swap("--settings", "null"),
    "duration too short": swap("--duration", "9"),
    "duration too long": swap("--duration", "3601"),
    "duration not a number": swap("--duration", "abc"),
    "missing result-json": base.slice(0, -2),
    "missing scenario": base.slice(2),
    "unknown flag": [...base, "--bogus", "1"],
  };
  for (const [label, args] of Object.entries(cases)) {
    const run = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
    assert.equal(run.status, 2, `${label}: ${run.stderr}`);
    assert.ok(run.stderr.trim().length > 0, label);
    assert.equal(run.stdout, "", label);
  }
  assert.ok(!existsSync(out));
});

test("runSandbox rejects bad input with a usage error", () => {
  assert.throws(() => runSandbox({ scenario: "nope", settings: {}, durationS: 10 }), e => e.exitCode === 2);
  assert.throws(() => runSandbox({ scenario: "junction", settings: {}, durationS: 5 }), e => e.exitCode === 2);
});
