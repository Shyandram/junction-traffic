import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { CASES, FREE_BODY, SUBSTEPS_MS, casePass, checkL0Record, measureCell, summarizeM2 } from "./m2-substeps.mjs";
import { checkPythonActions, checkSeed, pythonActionMode, recordActions, runTransport } from "./m3-transport.mjs";

const M2 = new URL("./m2-substeps.mjs", import.meta.url).pathname;
const M3 = new URL("./m3-transport.mjs", import.meta.url).pathname;

test("M2 covers 7 cases × 3 substeps", () => {
  // The dry run times 5 ticks per case in this process: no host wait, no pinning, no record.
  const dry = spawnSync(process.execPath, [M2, "--ticks", "5"], { encoding: "utf8" });
  assert.equal(dry.status, 0, dry.stderr);
  const { rows, free_body: free } = JSON.parse(dry.stdout);
  assert.equal(rows.length, 21);
  assert.deepEqual(CASES, ["rear-end", "offset", "barrier", "overpass", "pileup-2", "pileup-5", "pileup-7"]);
  assert.deepEqual(SUBSTEPS_MS, [10, 5, 2.5]);
  assert.deepEqual(rows.map(row => `${row.case}@${row.substep_ms}`),
    CASES.flatMap(name => SUBSTEPS_MS.map(ms => `${name}@${ms}`)));
  for (const row of rows) {
    assert.equal(row.physics_step_ms.n, 5, `${row.case}@${row.substep_ms}`);
    assert.ok(row.physics_step_ms.p50 > 0 && row.physics_step_ms.p95 >= row.physics_step_ms.p50);
  }
  // The free-driving body is the no-contact reference at each substep, outside the 21 crash rows.
  assert.deepEqual(free.map(row => row.substep_ms), SUBSTEPS_MS);
  assert.ok(free.every(row => row.case === "free-body" && row.physics_step_ms.n === 5));
});

test("M3 stdio and in-process give the same episode hashes", async () => {
  const scenario = { scenarioId: "narrow-road/meeting", seed: 1 };
  const { actions, episode_hashes: reference } = await recordActions(scenario);
  assert.ok(actions.length > 0);
  const options = { ...scenario, actions, episodes: 1, warmup: 0 };
  const inproc = await runTransport("inproc", options);
  const stdio = await runTransport("stdio", options);
  assert.deepEqual(inproc.episode_hashes, [reference]);
  assert.deepEqual(stdio.episode_hashes, inproc.episode_hashes);
  assert.equal(inproc.step_ms.length, actions.length);
  assert.equal(stdio.step_ms.length, actions.length);
  assert.equal(stdio.obs_bytes.length, actions.length);
  assert.ok(stdio.reset_bytes > Math.max(...stdio.obs_bytes), "the reset line carries the map");
});

test("review I1: each M2 sample is one PhysicsWorld.step at the substep asked for, with construction outside the span", async () => {
  const { PhysicsWorld } = await import("../../physics/world.js");
  // A fake clock that only a physics step (1 µs) and a world construction (7 ms) advance: a correct span reads exactly 1 µs.
  let now = 0n;
  const clock = () => now;
  const proto = PhysicsWorld.prototype, step = proto.step, add = proto.add, factory = PhysicsWorld.fromImpactScenario;
  proto.step = function fakeTimedStep(dt) { now += 1_000n; return step.call(this, dt); };
  proto.add = function fakeTimedAdd(...args) { now += 7_000_000n; return add.apply(this, args); };
  PhysicsWorld.fromImpactScenario = function fakeTimedFactory(...args) { now += 7_000_000n; return factory.apply(this, args); };
  try {
    for (const name of [...CASES, FREE_BODY]) {
      for (const ms of SUBSTEPS_MS) {
        const pass = await casePass(name, ms, { limit: 4, clock });
        assert.equal(pass.substep_s, ms / 1000, `${name}@${ms}: the world's substep`);
        assert.deepEqual(pass.samples, [0.001, 0.001, 0.001, 0.001], `${name}@${ms}: one step per sample`);
      }
    }
  } finally {
    Object.assign(proto, { step, add });
    PhysicsWorld.fromImpactScenario = factory;
  }
  // The wrappers are gone after a pile-up pass.
  assert.equal(PhysicsWorld.prototype.step, step);
  assert.equal(PhysicsWorld.fromImpactScenario, factory);
});

test("review I1: M3 refuses held-out and out-of-dev seeds, non-cap actions for Python, and native mode", () => {
  const splits = JSON.parse(readFileSync(new URL("../suite/splits.json", import.meta.url), "utf8"));
  for (const seed of [1, 1000]) assert.doesNotThrow(() => checkSeed(seed, splits));
  for (const [seed, pattern] of [[1000001, /test split/], [1000020, /test split/], [0, /outside the dev split/],
    [1001, /outside the dev split/], [1.5, /integer/], [Number.NaN, /integer/]]) {
    assert.throws(() => checkSeed(seed, splits), pattern, String(seed));
  }
  assert.doesNotThrow(() => checkPythonActions([{ max_speed_mps: 7.2 }, { max_speed_mps: 0 }, { max_speed_mps: 40 }]));
  for (const actions of [[null], [{ max_speed_mps: 7.2, lane_change_zone_id: "z" }], [{ lane_change_zone_id: "z" }],
    [{ max_speed_mps: 41 }], [{ max_speed_mps: -1 }]]) {
    assert.throws(() => checkPythonActions(actions), /speed-cap-only/, JSON.stringify(actions));
  }
  const dir = mkdtempSync(join(tmpdir(), "junction-av-p2-"));
  try {
    const native = spawnSync(process.execPath, [M3, "--scenario", "narrow-road/meeting", "--seed", "1", "--out", join(dir, "x.json"),
      "--ledger", join(dir, "ledger.json")], { encoding: "utf8", env: { ...process.env, JUNCTION_NATIVE_CORE: "/nonexistent" } });
    assert.equal(native.status, 1);
    assert.match(native.stderr, /M3 is measured in JS mode/);
    assert.equal(existsSync(join(dir, "ledger.json")), false, "refused before any wait");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("review I1: M2 takes its ratio only from a finished M1 L0 4-corridor JS record of the named ego tick", () => {
  const record = { status: "done", run_id: "m1/4/L0/js/ego-300", parameters: { ego_tick: 300 },
    provenance: { git_commit: "3a05e43", git_dirty: false, source_sha256: "a".repeat(64) },
    metrics: [{ name: "step_ms_p50", value: 0.5 }], measurement: { level: "L0", corridors: 4, mode: "js", phase: "warm-up" } };
  assert.equal(checkL0Record(record, { egoTick: 300, file: "x" }).step_ms_p50, 0.5);
  const broken = [
    [{ ...record, status: "failed" }, /status is failed/],
    [{ ...record, measurement: { ...record.measurement, level: "L1proxy" } }, /level is L1proxy/],
    [{ ...record, measurement: { ...record.measurement, corridors: 12 } }, /12 corridors/],
    [{ ...record, measurement: { ...record.measurement, mode: "native" } }, /mode is native/],
    [{ ...record, parameters: { ego_tick: 6000 } }, /ego tick is 6000/],
    [{ ...record, metrics: [] }, /no positive step_ms_p50/],
    [{ ...record, metrics: [{ name: "step_ms_p50", value: 0 }] }, /no positive step_ms_p50/],
  ];
  for (const [bad, pattern] of broken) assert.throws(() => checkL0Record(bad, { egoTick: 300, file: "x" }), pattern);
});

// Plan Task 8 Step 4: M3 reruns on long-corridor/10km. The hybrid served no speed cap before Task 9 (which did not rerun M3),
// so the planner there is B-RULE (the empty action every tick); the Python client sends its discrete IDLE ({}), which the
// hybrid takes as no action.
test("M3 on long-corridor/10km: B-RULE through the hybrid episode, stdio equal to in-process", async () => {
  const scenario = { scenarioId: "long-corridor/10km", seed: 1 };
  const reference = await recordActions(scenario);
  assert.equal(reference.planner, "B-RULE");
  assert.equal(reference.end_reason, "goal_reached");
  assert.ok(reference.actions.length > 5000 && reference.actions.every(action => action === null));
  assert.equal(pythonActionMode(reference.actions), "idle");
  assert.equal(pythonActionMode([{ max_speed_mps: 3 }]), "continuous");
  assert.throws(() => pythonActionMode([null, { max_speed_mps: 3 }]), /speed-cap-only/);
  const options = { ...scenario, actions: reference.actions, episodes: 1, warmup: 0 };
  const inproc = await runTransport("inproc", options);
  const stdio = await runTransport("stdio", options);
  assert.deepEqual(inproc.episode_hashes, [reference.episode_hashes]);
  assert.deepEqual(stdio.episode_hashes, inproc.episode_hashes);
  assert.equal(stdio.step_ms.length, reference.actions.length);
});

test("Task 2 carry: the M2 crash window is the sum of a pass's step spans, not their max or mean", async () => {
  const { PhysicsWorld } = await import("../../physics/world.js");
  // Steps cost 1, 2, 3, 4 µs in turn: a pass of 4 ticks sums to 10 µs, its max is 4 µs and its mean 2.5 µs.
  let now = 0n, k = 0;
  const proto = PhysicsWorld.prototype, step = proto.step;
  proto.step = function fakeTimedStep(dt) {
    const result = step.call(this, dt);
    now += BigInt(1_000 * (1 + (k++ % 4)));
    return result;
  };
  try {
    const cell = await measureCell("rear-end", 10, { ticks: 4, clock: () => now });
    assert.equal(cell.passes, 1);
    assert.equal(cell.ticks_per_pass, 4);
    assert.ok(Math.abs(cell.window_ms - 0.010) < 1e-12, `window_ms ${cell.window_ms}`);
    assert.ok(Math.abs(cell.physics_step_ms.max - 0.004) < 1e-12);
  } finally {
    proto.step = step;
  }
});

test("Task 2 carry: summarizeM2 takes each statistic as the median over the repeats and the window ratio per tick", () => {
  const cell = (p50, windowMs) => ({ case: "rear-end", substep_ms: 10, substep_s: 0.01, passes: 2, ticks_per_pass: 20,
    physics_step_ms: { p50, p95: 2 * p50, p99: 3 * p50, max: 4 * p50, n: 40 }, warmup: { p50, p95: p50 },
    window_ms: windowMs, window_ms_max: windowMs + 1, contact_events_per_pass: [1] });
  const free = p50 => ({ ...cell(p50, 1), case: "free-body" });
  const runs = [[0.1, 4], [0.3, 6], [0.2, 100]].map(([p50, w]) => ({ rows: [cell(p50, w)], free_body: [free(p50)],
    timer: "fake" }));
  const l0 = { run_id: "m1/4/L0/js/ego-300", step_ms_p50: 0.5, git_commit: "x" };
  const { rows, metrics } = summarizeM2(runs, { l0, l0Congested: { run_id: "c", step_ms_p50: 2 } });
  const [row] = rows;
  assert.equal(row.physics_step_ms_p50, 0.2);
  assert.equal(row.physics_step_ms_max, 0.8);
  assert.equal(row.window_ms, 6, "median of 4, 6, 100");
  assert.equal(row.window_ms_max, 7);
  assert.equal(row.window_mean_step_ms, 6 / 20);
  assert.equal(row.extra_vs_l0_4corr, 0.2 / 0.5);
  assert.equal(row.extra_vs_l0_4corr_window, (6 / 20) / 0.5);
  assert.equal(row.extra_vs_l0_4corr_window_congested, (6 / 20) / 2);
  const byName = Object.fromEntries(metrics.map(metric => [metric.name, metric.value]));
  assert.equal(byName["window_ms/rear-end/10ms"], 6);
  assert.equal(byName["extra_vs_l0_4corr_window/rear-end/10ms"], 0.6);
  assert.equal(byName["free_body_window_ms/10ms"], 1);
  assert.throws(() => summarizeM2([runs[0], { ...runs[1], rows: [{ ...cell(0.1, 1), substep_ms: 5 }] }],
    { l0, l0Congested: l0 }), /repeat cell order differs/);
});
