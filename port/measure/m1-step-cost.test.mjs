import assert from "node:assert/strict";
import test from "node:test";

import { MAX_DISCARDS, checkSpanSource, closedShare, foreignMeasureProcesses, isGuardedCommand, outsideShare, percentiles, phaseOf,
  runRepeats, spanSlice, waitQuietAndExclusive } from "./m1-step-cost.mjs";

// A repeat whose CPU 2 line shows `outside` ms of foreign work over 1000 ms elapsed.
const repeatWith = outside => ({ cpu2: { busy_jiffies: (900 + outside) / 10, own_cpu_ms: 900, elapsed_ms: 1000 } });
const quiet = async () => ({ quiet: true, waitedMs: 0 });

test("percentiles are nearest rank, and spanSlice covers from..to inclusive", () => {
  const samples = Float64Array.from({ length: 100 }, (_, index) => 100 - index); // 100..1
  assert.deepEqual(percentiles(samples), { p50: 50, p95: 95, p99: 99, max: 100, n: 100 });
  assert.deepEqual(percentiles([3, 1, 2]), { p50: 2, p95: 3, p99: 3, max: 3, n: 3 });
  const byTick = Float64Array.from({ length: 10 }, (_, index) => index + 1); // tick t holds t
  assert.deepEqual([...spanSlice(byTick, { from_tick: 3, to_tick: 5 })], [3, 4, 5]);
  assert.throws(() => spanSlice(byTick, { from_tick: 0, to_tick: 5 }), /outside/);
  assert.throws(() => spanSlice(byTick, { from_tick: 3, to_tick: 11 }), /outside/);
});

test("phase labels and the closed share of a span", () => {
  assert.equal(phaseOf(300, 3100), "warm-up");
  assert.equal(phaseOf(6000, 3100), "congested");
  assert.equal(closedShare({ from_tick: 301, to_tick: 1359 }, 3100, 6700), 0);
  // 6001..6699 closed (699 ticks) of 6001..9263 (3263 ticks).
  assert.equal(closedShare({ from_tick: 6001, to_tick: 9263 }, 3100, 6700), 699 / 3263);
});

test("R16: the third discard of one repeat fails the cell as host_busy and charges each discarded run", async () => {
  const charged = [];
  const shares = [0, 0.2, 0.2, 0.2];
  let calls = 0;
  const result = await runRepeats({ repeats: 5, remainingMs: () => 1e9, wait: quiet, charge: row => charged.push(row),
    run: async () => ({ ok: true, run: repeatWith(1000 * shares[calls++]), wallMs: 7 }) });
  assert.equal(result.status, "failed");
  assert.equal(result.error, "host_busy");
  assert.equal(result.runs.length, 1);
  assert.equal(result.discarded.length, MAX_DISCARDS);
  assert.match(result.blocked, /repeat 2: CPU 2 busy outside the run 3 times/);
  assert.equal(charged.filter(row => row.discarded_ms === 7).length, 3);
  assert.equal(calls, 4);
});

test("R16: a discarded repeat is rerun, and below the threshold the repeat is kept", async () => {
  const shares = [0.2, 0.01, 0.049, 0, 0, 0];
  let calls = 0;
  const result = await runRepeats({ repeats: 5, remainingMs: () => 1e9, wait: quiet,
    run: async () => ({ ok: true, run: repeatWith(1000 * shares[calls++]), wallMs: 1 }) });
  assert.equal(result.status, "done");
  assert.equal(result.runs.length, 5);
  assert.equal(result.discarded.length, 1);
  assert.ok(Math.abs(outsideShare(result.runs[1].cpu2) - 0.049) < 1e-12);
});

test("review M1: a spent budget fails the cell as host_busy without waiting or running", async () => {
  let waited = 0, ran = 0;
  const result = await runRepeats({ repeats: 5, remainingMs: () => 0, wait: async () => { waited++; return { quiet: true, waitedMs: 0 }; },
    run: async () => { ran++; return { ok: true, run: repeatWith(0), wallMs: 1 }; } });
  assert.equal(result.status, "failed");
  assert.equal(result.error, "host_busy");
  assert.match(result.blocked, /wait budget is spent/);
  assert.equal(waited, 0);
  assert.equal(ran, 0);
  // A wait that runs out of budget while the host is busy also ends host_busy, after charging the wait.
  const charged = [];
  const busy = await runRepeats({ repeats: 5, remainingMs: () => 1e9, wait: async () => ({ quiet: false, waitedMs: 5 }),
    charge: row => charged.push(row), run: async () => { throw new Error("must not run"); } });
  assert.equal(busy.error, "host_busy");
  assert.deepEqual(charged, [{ repeat: 1, waited_ms: 5, discarded_ms: 0 }]);
});

test("review M10 and I3: a syncnoego span source must be a finished L0 or L1proxy record from the same code and cell", () => {
  const source = { status: "done", run_id: "m1/4/L1proxy/js/ego-6000", parameters: { ego_tick: 6000 },
    provenance: { source_sha256: "a".repeat(64) },
    metrics: [{ name: "step_ms_p50", value: 1 }, { name: "step_ms_p95", value: 1.5 }, { name: "step_ms_p99", value: 4 }],
    measurement: { level: "L1proxy", mode: "js", corridors: 4, span: { from_tick: 6001, to_tick: 9184, samples: 3184 } } };
  const want = { corridors: 4, mode: "js", egoTick: 6000, sourceSha256: "a".repeat(64), file: "x.json" };
  assert.deepEqual(checkSpanSource(source, want),
    { level: "L1proxy", span: { from_tick: 6001, to_tick: 9184, samples: 3184 }, run_id: "m1/4/L1proxy/js/ego-6000",
      step_ms: { p50: 1, p95: 1.5, p99: 4 } });
  assert.throws(() => checkSpanSource({ ...source, status: "failed" }, want), /status is failed/);
  assert.throws(() => checkSpanSource(source, { ...want, sourceSha256: "b".repeat(64) }), /other code/);
  assert.throws(() => checkSpanSource(source, { ...want, egoTick: 300 }), /ego tick/);
  assert.throws(() => checkSpanSource({ ...source, measurement: { ...source.measurement, level: "noego" } }, want),
    /not an L0 or L1proxy/);
});

test("review I2: syncnoego needs --span-from, and its headline numbers cover that span only", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const script = new URL("./m1-step-cost.mjs", import.meta.url).pathname;
  const dir = mkdtempSync(join(tmpdir(), "junction-av-p2-"));
  try {
    const refused = spawnSync(process.execPath, [script, "--corridors", "1", "--level", "syncnoego", "--out", join(dir, "x.json"),
      "--ledger", join(dir, "ledger.json")], { encoding: "utf8" });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /syncnoego needs --span-from/);
    // The repeat process itself, untimed here: 1 corridor, span 301..400.
    const child = spawnSync(process.execPath, [script, "--child", "--corridors", "1", "--level", "syncnoego", "--span", "301:400"],
      { encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    const run = JSON.parse(child.stdout);
    assert.deepEqual(run.span, { from_tick: 301, to_tick: 400, samples: 100 });
    assert.equal(run.step_ms.n, 100);
    assert.equal(run.full_run.step_ms.n, 12_000);
    assert.equal(run.full_run.peak_agents, 76);
    assert.ok(run.peak_agents < run.full_run.peak_agents);
    assert.equal(run.full_run.traffic.requested, 224);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P2-T1f: every attempt, a rerun after a discard included, waits afresh and starts at the loads that wait accepted", async () => {
  const shares = [0.2, 0, 0];
  const accepted = [[1, 2, 3], [3, 3.9, 5], [2, 2, 2], [1, 1, 1]];
  let waits = 0, runs = 0;
  const started = [];
  const result = await runRepeats({ repeats: 2, remainingMs: () => 1e9,
    wait: async () => ({ quiet: true, waitedMs: 0, loads: accepted[waits++] }),
    run: async (repeat, loads) => { started.push(loads); return { ok: true, run: repeatWith(1000 * shares[runs++]), wallMs: 1 }; } });
  assert.equal(result.status, "done");
  assert.equal(result.discarded.length, 1);
  assert.equal(waits, 3);
  assert.deepEqual(started, accepted.slice(0, 3));
});

test("review N1: the ego-cost difference uses the --span-from record as checked at start, never a re-read", async () => {
  const { readFileSync } = await import("node:fs");
  const source = { status: "done", run_id: "m1/1/L0/js/ego-300", parameters: { ego_tick: 300 },
    provenance: { source_sha256: "a".repeat(64) },
    metrics: [{ name: "step_ms_p50", value: 0.2 }, { name: "step_ms_p95", value: 0.7 }, { name: "step_ms_p99", value: 3 }],
    measurement: { level: "L0", mode: "js", corridors: 1, span: { from_tick: 301, to_tick: 1359, samples: 1059 } } };
  const want = { corridors: 1, mode: "js", egoTick: 300, sourceSha256: "a".repeat(64), file: "x.json" };
  const checked = checkSpanSource(source, want);
  // A later change to the record (as a file rewritten during the wait would be) does not reach the snapshot.
  source.metrics[0].value = 99;
  source.measurement.span.to_tick = 2000;
  assert.deepEqual(checked.step_ms, { p50: 0.2, p95: 0.7, p99: 3 });
  assert.equal(checked.span.to_tick, 1359);
  // A source without the three quantiles is refused at start, not at record time.
  assert.throws(() => checkSpanSource({ ...source, metrics: source.metrics.slice(0, 2) }, want), /no finite step_ms_p99/);
  // The harness reads --span-from once (at start) and takes the quantiles from that snapshot.
  const text = readFileSync(new URL("./m1-step-cost.mjs", import.meta.url), "utf8");
  assert.equal(text.match(/readFileSync\(values\["span-from"\]/g).length, 1);
  assert.match(text, /const theirs = spanSource\.step_ms\[p\];/);
});

// Ruling P2-T2g: an exclusive guard for timed runs. No other `node --test` or perf process may run for the whole run.
test("P2-T2g: the guard names node --test, perf and other measurement harnesses, and nothing else", () => {
  assert.equal(isGuardedCommand(["/x/.junction-env/node/bin/node", "--test", "--test-reporter=tap", "a.test.mjs"]), true);
  assert.equal(isGuardedCommand(["node", "--test-concurrency=4", "--test", "a.test.mjs"]), true);
  assert.equal(isGuardedCommand(["/usr/bin/perf", "stat", "node", "x.mjs"]), true);
  assert.equal(isGuardedCommand(["node", "/w/port/measure/m1-step-cost.mjs", "--child"]), true);
  assert.equal(isGuardedCommand(["node", "research/corridor-load-benchmark.mjs"]), true);
  assert.equal(isGuardedCommand(["node", "port/bench.mjs", "--planner", "B-RULE"]), true);
  // Long-lived node services and the agents' own CLIs are not measurement processes.
  assert.equal(isGuardedCommand(["/usr/local/bin/claude", "--resume", "x"]), false);
  assert.equal(isGuardedCommand(["node", "app.js"]), false);
  assert.equal(isGuardedCommand(["/usr/bin/python3", "/usr/bin/nvitop"]), false);
  assert.equal(isGuardedCommand(["node", "studio/server.mjs", "--test-data", "x"]), false);
  assert.equal(isGuardedCommand([]), false);
});

test("P2-T2g: the harness's own process tree is never foreign", () => {
  const table = [
    { pid: 10, ppid: 1, argv: ["node", "port/measure/m4-long-run.mjs", "--km", "10"] }, // the harness itself
    { pid: 11, ppid: 10, argv: ["taskset", "-c", "2", "node", "port/measure/m4-long-run.mjs", "--child"] },
    { pid: 12, ppid: 11, argv: ["node", "port/measure/m4-long-run.mjs", "--child"] },
    { pid: 20, ppid: 1, argv: ["node", "--test", "port/a.test.mjs"] },
    { pid: 21, ppid: 20, argv: ["node", "port/a.test.mjs"] },
    { pid: 30, ppid: 1, argv: ["perf", "record"] },
    { pid: 40, ppid: 1, argv: ["node", "app.js"] },
  ];
  assert.deepEqual(foreignMeasureProcesses({ selfPid: 10, list: () => table }).map(row => row.pid), [20, 30]);
});

test("P2-T2g: the exclusive wait holds while a foreign process runs, and a repeat that saw one is discarded and rerun", async () => {
  const seen = [[{ pid: 20, args: "node --test" }], [{ pid: 20, args: "node --test" }], []];
  const slept = [];
  const waited = await waitQuietAndExclusive({ remainingMs: 1e9, waitForQuietHost: async () => true, foreign: () => seen.shift(),
    sleep: async ms => { slept.push(ms); }, retryMs: 60_000, onForeign: () => {} });
  assert.equal(waited.quiet, true);
  assert.deepEqual(slept, [60_000, 60_000]);
  assert.equal(waited.foreignWaitMs, 120_000);
  // The budget runs out while a foreign process stays: not quiet.
  const stuck = await waitQuietAndExclusive({ remainingMs: 100_000, waitForQuietHost: async () => true,
    foreign: () => [{ pid: 20, args: "node --test" }], sleep: async () => {}, retryMs: 60_000, onForeign: () => {} });
  assert.equal(stuck.quiet, false);
  // A foreign process seen during a repeat discards it without counting towards MAX_DISCARDS.
  const foreign = [true, true, true, true, false, false];
  let calls = 0;
  const result = await runRepeats({ repeats: 2, remainingMs: () => 1e9, wait: quiet,
    run: async () => ({ ok: true, run: { ...repeatWith(0), ...(foreign[calls++] && { foreign_processes: [{ pid: 20, args: "node --test" }] }) },
      wallMs: 3 }) });
  assert.equal(result.status, "done");
  assert.equal(result.runs.length, 2);
  assert.equal(result.discarded.length, 4);
  assert.ok(result.discarded.every(row => row.reason === "foreign_process"));
});

test("PIN_CPU defaults to 2 and JUNCTION_PIN_CPU overrides it (CI runners have 2 CPUs); a bad value throws", async () => {
  const { execFileSync } = await import("node:child_process");
  const url = new URL("./m1-step-cost.mjs", import.meta.url).href;
  const read = env => execFileSync(process.execPath, ["--input-type=module", "-e", `const m = await import(${JSON.stringify(url)}); console.log(m.PIN_CPU);`],
    { env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const base = { ...process.env }; delete base.JUNCTION_PIN_CPU;
  assert.equal(execFileSync(process.execPath, ["--input-type=module", "-e", `const m = await import(${JSON.stringify(url)}); console.log(m.PIN_CPU);`],
    { env: base, encoding: "utf8" }).trim(), "2");
  assert.equal(read({ JUNCTION_PIN_CPU: "1" }), "1");
  assert.throws(() => read({ JUNCTION_PIN_CPU: "x" }));
});
