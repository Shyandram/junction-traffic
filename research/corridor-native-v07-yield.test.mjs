// v0.7 T4 (V7-02): driver-pedestrian yield and gap acceptance, closed_loop.pedestrian_yield = { version: "gap-v1", ... }.
// Constants and fixtures carry their register rows (docs/superpowers/research/2026-12-10-v07-rules-register.md: K-144..K-152, K-270..K-285).
// Needs JUNCTION_CORE_CLI (skipped without it), the pins also JUNCTION_NATIVE_CORE. The sweep tests read the recorded sweep file
// (docs/superpowers/research/2026-12-10-v07-g16-yield-sweep.json, K-283) and re-run two of its rows.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRedPedestrianScenario } from "./corridor-red-pedestrian-demo.mjs";
import { baselinePackages, runBaseline } from "./v07/baseline-packages.mjs";
import { CONCLUSIONS } from "./v07/lockup-conclusion.mjs";
import { RECORD_PATH } from "./v07/lockup-report.mjs";
import { LOCKUP_SEEDS, LOCKUP_SETTINGS, positiveControl, runLockup } from "./v07/lockup-scene.mjs";
import { CROWD_BLOCK, YIELD_BLOCK, runMode, yieldPackage } from "./v07/yield-scene.mjs";
import { adaptCoreFrame } from "../studio/js/sources/core-frame-adapter.js";
import { shelved } from "./shelved-pins.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
export const SWEEP_PATH = join(ROOT, "docs", "superpowers", "research", "2026-12-10-v07-g16-yield-sweep.json");
const STEP_S = 0.1;

// T0 baseline (docs/superpowers/research/2026-12-10-v07-baseline.md section 3): `stream_sha256` with every new field absent.
const BASELINE = Object.freeze({
  collision: "966b0a665d46c756bc9659c37c089863db7d2c9f22df4a61b74a937b951f8b3e",
  lanechange: "ac52d85ebb6b30de32346381309c0d5088473f9296f8a4a11fc443bdd4079390",
  signal: "dffba4f11b10675f9694510ab2e0918d8e68296420627aad51f8a69d04a6b32a",
  rail: "77a24a23eae7bd89c4f4fe886c75a0caa13bd498132d735288886f39f5b9182f",
  "crash-ped": "82044f13e812f92871116cc6ba881818b3a187df774eb9c2268d7920b1f988a6",
  "crash-moto": "36ebcd386964046a47d00bb232e554d132b6f2ad2dd64029b3cc4a2519c5ef3e",
  "xwalk-signalised": "2ceb733f6e3ded0f0fc2ce652dd6945de6b33a08ef8348d6631181ae37ed9c33",
  "xwalk-itinerary": "049fe839645df5a92d8f94bcb02c236ae12979fb124fb94b37f7cb7573227c8f",
  "junction-s1": "512f65bedc85a1cda4cb0b05f91027d7fb5a4ca21e9c7b4cc56f87051475bb2c",
  "junction-s2": "baa08a3a409515fc6ff080ba522138ace2135e5028e6f9de2006d6a26b61b909",
  "junction-s3": "c4b87bb5adec16256e20f043181c6cbe0a468233b5297f43201bfd2a322e8795",
  // The two s2 rows: re-taken 2026-12-24, a truck was paired with itself at the origin and wrecked (corridor-native-self-contact.test.mjs).
  "multilane-heavy30-s2": "b6767431ea60b3d3bec14b34fcba388b2370064438e1f8022bfcfd4f1749e665",
  "multilane-heavy30-s1": "e888afc555b1f15e5b4afc069840bd8e0a88352bcfdcc94c1207625debca4e25",
  "multilane-heavy30-s1-bare": "c7a7584719f8ed25fc0ec8add7656d3103cf0f0996617f34aada2982c8f3c86d",
  "multilane-heavy30-s2-bare": "6948930f29b98973450bae50cc245b9fc5725f595651a0887b522c8c73c13980",
});

async function scratch(t, prefix = "v07-yield-") {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeScene(t, scene, edit) {
  const dir = join(await scratch(t), "scene");
  const path = await writeCorridorPackage(scene, dir);
  const manifest = JSON.parse(await readFile(path, "utf8"));
  edit?.(manifest);
  await writeFile(path, JSON.stringify(manifest));
  return dir;
}

function runCore(dir, extra = []) {
  const run = spawnSync(cli, [dir, ...extra], { encoding: "utf8", maxBuffer: 1 << 28 });
  return { status: run.status, stdout: run.stdout ?? "", stderr: run.stderr ?? "" };
}
const childEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));
const frames = stdout => stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
const afterLine0 = stdout => stdout.slice(stdout.indexOf("\n") + 1);

// --- scenes (K-281, K-282) -----------------------------------------------------------------------------------------------------------------

const phase = (signal_group_id, state, tick, until_tick) => ({ signal_group_id, state, tick, until_tick, source: "synthetic" });
const walker = (id, tick, { speed = 1.35, direction = 1 } = {}) => ({ id, crosswalk_id: "town-crosswalk", tick, speed_mps: speed, direction });
const car = (id, tick, entry_front_s_m, speed) => ({ id, type: "car", tick, start_lane_id: "west", end_lane_id: "east", entry_front_s_m, entry_speed_mps: speed, desired_mps: speed });

/** `walk`: "none" (K-288: the crossing has no signal group, the default for the rule tests), "green" (K-281) or "red" (walkers need red_entry_until_tick). */
function yieldScene({ pedestrians = [], arrivals = [], duration = 600, walk = "none" } = {}) {
  const scene = createRedPedestrianScenario("compliant");
  scene.manifest.duration_ticks = duration;
  scene.arrivals = arrivals;
  scene.pedestrians = pedestrians;
  scene.signalIntervals = [phase("town", "green", 0, duration + 1)];
  if (walk === "none") {
    delete scene.map.crosswalks[0].signal_group_id;
    scene.map.signal_groups = scene.map.signal_groups.filter(group => group.id !== "walk");
  } else {
    scene.signalIntervals.push(phase("walk", walk, 0, duration + 1));
  }
  return scene;
}

/** `yieldOn` writes closed_loop.pedestrian_yield (K-270); `crowd` writes closed_loop.pedestrian_crowd. */
async function simulate(t, scene, { yieldOn = true, crowd = false, actions } = {}) {
  if (actions) scene.actions = actions;
  const dir = await writeScene(t, scene, manifest => {
    if (yieldOn) manifest.closed_loop.pedestrian_yield = { ...YIELD_BLOCK };
    if (crowd) manifest.closed_loop.pedestrian_crowd = { ...CROWD_BLOCK };
  });
  const run = runCore(dir, actions ? ["--actions", join(dir, "actions.jsonl")] : []);
  assert.equal(run.status, 0, run.stderr);
  return { stdout: run.stdout, rows: frames(run.stdout), dir };
}

const eventsOf = (rows, type) => rows.flatMap(row => row.events.map(event => ({ ...event, frame_tick: row.observation.tick }))).filter(event => event.type === type);
const pedestriansOf = row => row.observation.agents.filter(agent => agent.type === "pedestrian");
const vehiclesOf = row => row.observation.agents.filter(agent => agent.type !== "pedestrian");
const speedOf = agent => Math.hypot(...agent.velocity_mps);
const spawnTick = (rows, id) => eventsOf(rows, "spawn").find(event => event.agent_id === id)?.frame_tick;

function boxCorners({ position_m: [x, y], yaw_rad: yaw, length_m: length, width_m: width }) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => [x + (a * length / 2) * c - (b * width / 2) * s, y + (a * length / 2) * s + (b * width / 2) * c]);
}
function overlap(a, b) {
  const [pa, pb] = [boxCorners(a), boxCorners(b)];
  for (const poly of [pa, pb]) {
    for (let i = 0; i < 4; i++) {
      const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % 4];
      const axis = [y1 - y0, x0 - x1];
      const range = corners => corners.map(([x, y]) => x * axis[0] + y * axis[1]);
      const [ra, rb] = [range(pa), range(pb)];
      const len = Math.hypot(...axis);
      if (Math.max(...ra) <= Math.min(...rb) + 1e-6 * len || Math.max(...rb) <= Math.min(...ra) + 1e-6 * len) return false;
    }
  }
  return true;
}
const noBodyOverlap = rows => {
  for (const row of rows) for (const person of pedestriansOf(row)) for (const vehicle of vehiclesOf(row)) {
    assert(!overlap({ ...person, length_m: 0.5, width_m: 0.5 }, vehicle), `tick ${row.observation.tick}: ${person.id} inside ${vehicle.id}`);
  }
};

// --- neutrality and loading ------------------------------------------------------------------------------------------------------------------

test("v07 yield absent: the 7 and 14 pins, the T0 table and the named xwalk and junction packages are unchanged", { skip: !cli, timeout: 600_000 }, async t => {
  const root = await scratch(t, "v07-yield-neutral-");
  const entries = await baselinePackages({ root: join(root, "pkgs"), only: Object.keys(BASELINE), motoOff: true }); // v10: the T0 table is pre-v10
  const wrong = []; // every pin is compared before anything fails: a test that stops at its first mismatch hid later ones for days
  for (const entry of entries) {
    const row = runBaseline(cli, entry);
    if (row.error !== undefined) wrong.push(`${entry.name}: ${row.error}`);
    else if (row.stream_sha256 !== BASELINE[entry.name] && !await shelved(t, "v07", entry.name, row.stream_sha256, BASELINE[entry.name])) wrong.push(`${entry.name} stream_sha256 ${row.stream_sha256}`);
  }
  for (const pin of ["research/g32/v1-neutrality-pin.mjs", "research/v04/neutrality-pin.mjs"]) {
    const run = spawnSync(process.execPath, [join(ROOT, pin), "--check"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26, env: process.env });
    if (run.status !== 0) wrong.push(`${pin}: ${run.stdout?.slice(-400)} ${run.stderr?.slice(-400)}`);
  }
  if (process.env.JUNCTION_NATIVE_CORE) {
    const run = spawnSync(process.execPath, ["--test", "--test-name-pattern", "v05 NativeEpisode default options give the same frames_sha256",
      join(ROOT, "port/native-backend.test.mjs")], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26, env: childEnv() });
    if (run.status !== 0 || !/pass 1\b/.test(run.stdout) || !/fail 0\b/.test(run.stdout)) wrong.push(`NativeEpisode: ${run.stdout?.slice(-600)}`);
  }
  assert.deepEqual(wrong, []);
});

const badBlock = async (t, patch, pattern) => {
  const dir = await writeScene(t, createRedPedestrianScenario("compliant"), manifest => {
    const block = { ...YIELD_BLOCK };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete block[key];
      else block[key] = value;
    }
    manifest.closed_loop.pedestrian_yield = block;
  });
  const run = runCore(dir);
  assert.notEqual(run.status, 0, "the core must refuse the package");
  assert.match(run.stderr, pattern);
};

test("v07 a yield block with an unknown key or a missing parameter is rejected at load; a null block is an absent one", { skip: !cli }, async t => {
  await badBlock(t, { gravity: 9.81 }, /closed_loop\.pedestrian_yield: unsupported gravity/);
  await badBlock(t, { critical_gap_margin_s: undefined }, /closed_loop\.pedestrian_yield: missing parameter critical_gap_margin_s/);
  await badBlock(t, { step_off_latency_s: undefined }, /closed_loop\.pedestrian_yield: missing parameter step_off_latency_s/);
  await badBlock(t, { yielded_speed_mps: "0.5" }, /closed_loop\.pedestrian_yield: .*yielded_speed_mps/);
  await badBlock(t, { yielded_speed_mps: -1 }, /closed_loop\.pedestrian_yield: .*yielded_speed_mps/);
  await badBlock(t, { version: "gap-v2" }, /closed_loop\.pedestrian_yield: unsupported version/);
  await badBlock(t, { version: undefined }, /closed_loop\.pedestrian_yield: missing version/);
  const plain = runCore(await writeScene(t, createRedPedestrianScenario("compliant")));
  const nulled = runCore(await writeScene(t, createRedPedestrianScenario("compliant"), manifest => { manifest.closed_loop.pedestrian_yield = null; }));
  assert.equal(afterLine0(nulled.stdout), afterLine0(plain.stdout));
});

// --- the rule (K-282) -------------------------------------------------------------------------------------------------------------------------

test("v07 a car whose required deceleration is within min(2.0, braking) slows or stops for an admitted walker on the crossing", { skip: !cli }, async t => {
  const { rows } = await simulate(t, yieldScene({ pedestrians: [walker("w1", 10)], arrivals: [car("c1", 12, 30, 8)] }));
  const yields = eventsOf(rows, "driver_yield_to_pedestrian");
  assert.equal(yields.length, 1, "one yield event for the pair");
  assert.equal(yields[0].agent_id, "c1");
  assert.equal(yields[0].blocker_id, "w1");
  assert(yields[0].required_decel_mps2 <= 2.0, `required ${yields[0].required_decel_mps2}`);
  const slowest = Math.min(...rows.flatMap(vehiclesOf).filter(vehicle => vehicle.id === "c1" && vehicle.position_m[0] < -7).map(speedOf));
  assert(slowest < 6, `the car slowed from 8 m/s for the walker (slowest ${slowest})`);
  assert(!rows.some(row => row.events.some(event => /_overrun$/.test(event.type) || event.type === "contact")), "no overrun, no contact");
  noBodyOverlap(rows);
  assert(spawnTick(rows, "w1") <= 11, "the walker was admitted at once (no car near at its request)");
  assert.equal(eventsOf(rows, "pedestrian_wait_gap").length, 0);
});

test("v07 a car that cannot stop within that limit does not yield and the walker waits at the kerb", { skip: !cli }, async t => {
  const { rows } = await simulate(t, yieldScene({ pedestrians: [walker("w1", 10)], arrivals: [car("c1", 5, 37, 15)] }));
  const waits = eventsOf(rows, "pedestrian_wait_gap");
  assert.equal(waits.length, 1);
  assert.equal(waits[0].agent_id, "w1");
  assert.equal(waits[0].blocker_id, "c1");
  assert(waits[0].gap_s < waits[0].required_gap_s, `gap ${waits[0].gap_s} s is below the critical ${waits[0].required_gap_s} s`);
  assert.equal(eventsOf(rows, "driver_yield_to_pedestrian").length, 0, "no yield was recorded");
  assert(spawnTick(rows, "w1") > waits[0].frame_tick + 5, `the walker waited at the kerb (request 10, wait ${waits[0].frame_tick}, step-off ${spawnTick(rows, "w1")})`);
  assert.equal(eventsOf(rows, "pedestrian_step_off")[0].reason, "gap");
  noBodyOverlap(rows);
  assert(!rows.some(row => row.events.some(event => /_overrun$/.test(event.type) || event.type === "contact")), "no overrun, no contact");
  // control: the legacy path steps off at once and the car has to stop or overrun
  const legacy = await simulate(t, yieldScene({ pedestrians: [walker("w1", 10)], arrivals: [car("c1", 5, 37, 15)] }), { yieldOn: false });
  assert(spawnTick(legacy.rows, "w1") <= 11, "control: without the rule the walker steps off at its request");
});

test("v07 a walker does not step off while a car is inside the critical gap, and steps off within step_off_latency_s once the car has yielded", { skip: !cli }, async t => {
  // K-282 (4): w1 meets a car that is stopped by a speed cap; w2 requests at tick 100, when the car has been at rest in front of the line for a while.
  const duration = 400;
  const actions = Array.from({ length: duration }, (_, index) => ({ target_tick: index + 1, ...(index + 1 >= 12 && { speed_caps: [{ agent_id: "c1", max_speed_mps: 0 }] }) }));
  const { rows } = await simulate(t, yieldScene({ duration, pedestrians: [walker("w1", 10), walker("w2", 100)], arrivals: [car("c1", 5, 37, 8)] }), { actions });
  const wait = eventsOf(rows, "pedestrian_wait_gap")[0];
  assert(wait && wait.agent_id === "w1" && wait.blocker_id === "c1", "w1 waited for c1's gap");
  assert(spawnTick(rows, "w1") > wait.frame_tick, "no step-off at the request: the gap was too short");
  const atRest = rows.find(row => row.observation.tick > wait.frame_tick &&
    vehiclesOf(row).some(vehicle => vehicle.id === "c1" && speedOf(vehicle) <= YIELD_BLOCK.yielded_speed_mps && vehicle.position_m[0] < -7));
  assert(atRest, "the car came to rest before the stop line");
  const first = eventsOf(rows, "pedestrian_step_off").find(event => event.agent_id === "w1");
  console.log(`v07 yield w1: wait at ${wait.frame_tick}, car at rest from ${atRest.observation.tick}, step-off ${first.frame_tick} (${first.reason})`);
  assert(first.frame_tick <= atRest.observation.tick + Math.round(YIELD_BLOCK.step_off_latency_s / STEP_S) + 2, "w1 stepped off within the latency of the car yielding");
  // w2: the car is already at rest in front of the line: the only reason to wait is the fixed reaction time.
  assert.equal(eventsOf(rows, "pedestrian_wait_gap").filter(event => event.agent_id === "w2").length, 0, "no gap wait: the car is at rest");
  const second = eventsOf(rows, "pedestrian_step_off").find(event => event.agent_id === "w2");
  assert(second && second.reason === "yielded" && second.blocker_id === "c1", `w2 step-off ${JSON.stringify(second)}`);
  const delay = (second.frame_tick - 100) * STEP_S;
  console.log(`v07 yield w2: request 100, step-off ${second.frame_tick}, ${delay.toFixed(1)} s`);
  assert(delay >= YIELD_BLOCK.step_off_latency_s - 2 * STEP_S && delay <= YIELD_BLOCK.step_off_latency_s + 2 * STEP_S, `reaction time ${delay} s`);
  assert(spawnTick(rows, "w2") <= second.frame_tick + 1);
  noBodyOverlap(rows);
});

test("v07 with a walk signal green the walker steps off at once whatever the traffic; entering against the signal it waits for the gap", { skip: !cli }, async t => {
  // K-287, K-288 (6) and (7)
  const green = await simulate(t, yieldScene({ walk: "green", pedestrians: [walker("w1", 10)], arrivals: [car("c1", 5, 37, 15)] }));
  assert.equal(eventsOf(green.rows, "pedestrian_wait_gap").length, 0, "no gap wait on the walk phase");
  assert(spawnTick(green.rows, "w1") <= 11, "stepped off at its request");
  const against = { ...walker("w1", 10), red_entry_until_tick: 200 };
  const red = await simulate(t, yieldScene({ walk: "red", pedestrians: [against], arrivals: [car("c1", 5, 37, 15)] }));
  assert.equal(eventsOf(red.rows, "pedestrian_wait_gap").length, 1, "entering against the signal it waits for the gap");
  assert(spawnTick(red.rows, "w1") > 15);
  const redLegacy = await simulate(t, yieldScene({ walk: "red", pedestrians: [against], arrivals: [car("c1", 5, 37, 15)] }), { yieldOn: false });
  assert(spawnTick(redLegacy.rows, "w1") <= 11, "control: without the rule it steps off at its request");
});

test("v07 a car already past the stop line does not wait for a walker waiting behind its body (constructed: the cycle is not reachable in the legacy path)", { skip: !cli }, async t => {
  // K-282 (5). The legacy reservation gate keeps the walker at the kerb while the car holds the movement; the car's gate only sees admitted walkers.
  for (const on of [true, false]) {
    const { rows } = await simulate(t, yieldScene({ pedestrians: [walker("w1", 30)], arrivals: [car("c1", 1, 50, 5)] }), { yieldOn: on });
    const waited = rows.filter(row => vehiclesOf(row).some(vehicle => vehicle.id === "c1" && vehicle.wait_reason === "pedestrian_crossing"));
    assert.equal(waited.length, 0, `yield ${on}: the car never waited for the walker`);
    noBodyOverlap(rows);
    const speeds = rows.flatMap(vehiclesOf).filter(vehicle => vehicle.id === "c1").map(speedOf);
    assert(Math.min(...speeds) > 4.9, `yield ${on}: the car never slowed for the walker (slowest ${Math.min(...speeds)})`);
    assert(!rows.some(row => row.events.some(event => /_overrun$/.test(event.type) || event.type === "contact")), "no overrun, no contact");
    assert.equal(eventsOf(rows, "driver_yield_to_pedestrian").length, 0);
  }
});

// --- determinism, fork, adapter ----------------------------------------------------------------------------------------------------------------

test("v07 two runs with yield on give identical frames, so do reversed requests of walkers at different ticks, and the crowd path with reversed same-tick requests", { skip: !cli }, async t => {
  const scene = () => yieldScene({ pedestrians: [walker("a", 10), walker("b", 14), walker("c", 20, { direction: -1 })], arrivals: [car("c1", 5, 37, 8), car("c2", 40, 30, 8)] });
  const first = await simulate(t, scene());
  const second = await simulate(t, scene());
  assert.equal(afterLine0(first.stdout), afterLine0(second.stdout));
  const reversed = scene();
  reversed.pedestrians.reverse();
  assert.equal(afterLine0((await simulate(t, reversed)).stdout), afterLine0(first.stdout), "different ticks: array order does not matter");
  assert(eventsOf(first.rows, "pedestrian_wait_gap").length > 0, "the scene exercises the rule");
  const same = [walker("a", 10), walker("b", 10, { direction: -1 }), walker("c", 10)];
  const pose = async list => (await simulate(t, yieldScene({ pedestrians: list, arrivals: [car("c1", 5, 37, 8)] }), { crowd: true })).rows
    .map(row => Object.fromEntries(pedestriansOf(row).map(person => [person.id, [person.position_m, person.velocity_mps]])));
  assert.deepEqual(await pose([...same].reverse()), await pose(same));
});

const forkCheck = cli ? join(dirname(cli), "junction_crowd_fork_check") : undefined;
for (const crowd of [false, true]) {
  test(`v07 fork of a world with yield on${crowd ? " and the crowd on" : ""}, mid-wait, steps to the same poses and events as the original`, { skip: !cli || !existsSync(forkCheck) }, async t => {
    // K-285 (revised, K-288): the unsignalised fixture, c1 inside the gap of w1 at tick 15 (wait at 10, step-off at 21), walkers also at 14 and 20.
    const scene = yieldScene({ pedestrians: [walker("w1", 10), walker("w2", 14), walker("w3", 20, { direction: -1 })], arrivals: [car("c1", 5, 37, 15), car("c2", 40, 30, 8)] });
    const dir = await writeScene(t, scene, manifest => {
      manifest.closed_loop.pedestrian_yield = { ...YIELD_BLOCK };
      if (crowd) manifest.closed_loop.pedestrian_crowd = { ...CROWD_BLOCK };
    });
    const run = spawnSync(forkCheck, [dir, "15"], { encoding: "utf8" });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /^fork equal: \d+ steps after tick 15, \d+ walker rows\b/);
  });
}

test("v07 the frame adapter accepts driver_yield_to_pedestrian, pedestrian_wait_gap and pedestrian_step_off", () => {
  const events = [{ type: "driver_yield_to_pedestrian", agent_id: "c1", blocker_id: "w1" }, { type: "pedestrian_wait_gap", agent_id: "w1", blocker_id: "c1" },
    { type: "pedestrian_step_off", agent_id: "w1", reason: "gap" }];
  const observation = { agents: [{ id: "c1", type: "car", position_m: [0, 0, 0], velocity_mps: [1, 0, 0] }] };
  const adapted = adaptCoreFrame(observation, { events });
  assert.equal(adapted.length, 1);
  assert.equal(adapted[0].id, "c1");
});

// --- the lockup acceptance and the comparisons (K-277, K-279, K-283) -------------------------------------------------------------------------------

const record = () => JSON.parse(readFileSync(RECORD_PATH, "utf8"));
const sweep = () => JSON.parse(readFileSync(SWEEP_PATH, "utf8"));
const rowOf = (data, mode, setting, seed) => data.runs.find(run => run.mode === mode && run.setting === setting && run.seed === seed);
const hasWreck = run => run.stalls.some(stall => stall.root === "wreck_blocked");
const sum = (rows, pick) => rows.reduce((total, row) => total + pick(row), 0);
const per100 = (rows, pick) => (100 * sum(rows, pick)) / Math.max(1, sum(rows, row => row.vehicles_completed));

test("v07 lockup: the T2 baseline did not reproduce and the report says so; with yield on no mutual wait appears, and the constructed stall is still flagged", { skip: !cli, timeout: 600_000 }, async t => {
  const base = record();
  assert.ok(Object.values(CONCLUSIONS).includes(base.conclusion.label), "T2 conclusion file exists with one of the three labels");
  assert.equal(base.conclusion.id, 1, "controller decision 1: conclusion 1, not reproduced");
  const data = sweep();
  const on = data.runs.filter(run => run.mode === "yield");
  assert.equal(on.length, Object.keys(LOCKUP_SETTINGS).length * LOCKUP_SEEDS.length, "all 36 runs of the sweep definition (K-230)");
  assert.equal(sum(on, run => run.mutual_wait_pairs), 0, "no car-pedestrian mutual wait with yield on (K-279 b)");
  // K-287: every crosswalk of the sandbox junction is signalised and its walkers never enter against the signal, so the gap step has nothing
  // to decide here (wait_gap count 0, printed); what the sweep exercises is the recording of cars that yield to walkers on the walk phase.
  const yields = sum(on, run => run.counts.driver_yield_to_pedestrian);
  console.log(`v07 yield sweep: driver_yield_to_pedestrian ${yields}, pedestrian_wait_gap ${sum(on, run => run.counts.pedestrian_wait_gap)}, step_off ${sum(on, run => run.counts.pedestrian_step_off)}`);
  assert(yields > 0, "cars yielding to walkers were recorded on the signalised junction");
  // The starvation stall of default-s12 (K-242): reported, not a gate.
  const off12 = base.runs.find(run => run.name === "default-s12");
  const on12 = rowOf(data, "yield", "default", 12);
  const starve = run => run.stalls.filter(stall => stall.root === "ped_starvation" || (stall.cause === "pedestrian_band_wait" && stall.root !== "wreck_blocked"));
  console.log(`v07 default-s12 starvation stalls: off ${JSON.stringify(starve(off12).map(s => [s.scope, s.id, s.length_s]))} on ${JSON.stringify(starve(on12).map(s => [s.scope, s.id, s.length_s]))}`);
  // The positive control (K-279 c): with the block on, PC-B is still a stall.
  const control = await positiveControl({ cli, name: "pcB", dir: await scratch(t) });
  const manifestPath = join(control.dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.closed_loop.pedestrian_yield = { ...YIELD_BLOCK };
  await writeFile(manifestPath, JSON.stringify(manifest));
  const { metrics } = await runLockup({ cli, dir: control.dir, actionsPath: control.actionsPath });
  assert.ok(metrics.longest_no_completion_s >= 300, `PC-B with yield on: longest ${metrics.longest_no_completion_s}`);
});

test("v07 on versus off over seeds 1 to 12, 1800 s: completions, max pedestrian pending age and pedestrian contacts (K-277 clean pairs decide, all 36 are reported)", () => {
  const base = record();
  const data = sweep();
  const pairs = [];
  for (const setting of Object.keys(LOCKUP_SETTINGS)) for (const seed of LOCKUP_SEEDS) {
    const off = base.runs.find(run => run.name === `${setting}-s${seed}`);
    const on = rowOf(data, "yield", setting, seed);
    assert.ok(on, `${setting}-s${seed} in the sweep record`);
    const offRow = rowOf(data, "off", setting, seed);
    assert.equal(offRow.stream_sha256, off.stream_sha256, `${setting}-s${seed}: off is bit-identical to the T2 record`);
    pairs.push({ off: offRow, on, wreck: hasWreck(off) || hasWreck(on) });
  }
  const show = (label, set) => {
    const off = set.map(pair => pair.off), on = set.map(pair => pair.on);
    const line = { pairs: set.length, completed: [sum(off, r => r.vehicles_completed), sum(on, r => r.vehicles_completed)],
      max_pending_age_s: [Math.max(...off.map(r => r.max_pending_age_s)), Math.max(...on.map(r => r.max_pending_age_s))],
      pedestrian_contacts_per_100: [per100(off, r => r.pedestrian_contacts), per100(on, r => r.pedestrian_contacts)],
      pedestrians_completed: [sum(off, r => r.pedestrians_completed), sum(on, r => r.pedestrians_completed)],
      pending_at_end: [sum(off, r => r.pedestrians_pending_at_end), sum(on, r => r.pedestrians_pending_at_end)] };
    console.log(`v07 yield on vs off, ${label}: ${JSON.stringify(line)}`);
    return line;
  };
  show("all 36 (reported)", pairs);
  const clean = pairs.filter(pair => !pair.wreck);
  console.log(`v07 wreck runs: off ${base.runs.filter(hasWreck).length}, on ${data.runs.filter(run => run.mode === "yield" && hasWreck(run)).length}; clean pairs ${clean.length}`);
  const line = show("clean pairs (decide)", clean);
  assert(clean.length > 0);
  assert(line.completed[1] >= 0.98 * line.completed[0], `K-151 completions: ${line.completed}`);
  assert(line.max_pending_age_s[1] <= line.max_pending_age_s[0], `K-151 max pending age: ${line.max_pending_age_s}`);
  assert(line.pedestrian_contacts_per_100[1] <= line.pedestrian_contacts_per_100[0], `K-152 pedestrian contacts per 100 completions: ${line.pedestrian_contacts_per_100}`);
});

test("v07 with crowd and yield both on, the lockup package still runs to the end and the on-versus-off comparison is recorded (K-278)", () => {
  const data = sweep();
  const on = data.runs.filter(run => run.mode === "crowd+yield");
  const off = data.runs.filter(run => run.mode === "crowd");
  assert.ok(on.length > 0 && on.length === off.length, "crowd sweep recorded for both sides");
  assert(on.every(run => run.duration_s === 1800), "every run reached the end");
  assert.equal(sum(on, run => run.mutual_wait_pairs), 0);
  const pairs = on.map(run => ({ on: run, off: rowOf(data, "crowd", run.setting, run.seed) }));
  const clean = pairs.filter(pair => !hasWreck(pair.on) && !hasWreck(pair.off));
  const o = clean.map(pair => pair.off), n = clean.map(pair => pair.on);
  const line = { pairs: clean.length, completed: [sum(o, r => r.vehicles_completed), sum(n, r => r.vehicles_completed)],
    max_pending_age_s: [Math.max(...o.map(r => r.max_pending_age_s)), Math.max(...n.map(r => r.max_pending_age_s))],
    pedestrian_contacts_per_100: [per100(o, r => r.pedestrian_contacts), per100(n, r => r.pedestrian_contacts)],
    vehicle_vehicle_contacts: [sum(o, r => r.counts.contact_vehicle_vehicle), sum(n, r => r.counts.contact_vehicle_vehicle)] };
  console.log(`v07 crowd+yield vs crowd, clean pairs: ${JSON.stringify(line)}`);
  assert(line.completed[1] >= 0.98 * line.completed[0], `completions ${line.completed}`);
  assert(line.max_pending_age_s[1] <= line.max_pending_age_s[0], `max pending age ${line.max_pending_age_s}`);
  assert(line.pedestrian_contacts_per_100[1] <= line.pedestrian_contacts_per_100[0], `pedestrian contacts per 100 ${line.pedestrian_contacts_per_100}`);
});

test("v07 the recorded default-s12 rows of the sweep are reproduced by the core (same stream hash)", { skip: !cli, timeout: 300_000 }, async t => {
  const data = sweep();
  for (const mode of ["off", "yield"]) {
    const stored = rowOf(data, mode, "default", 12);
    const { stream_sha256: hash, metrics } = await runMode({ cli, seed: 12, setting: "default", mode, dir: await scratch(t), motoOff: true }); // v10: the recorded rows are pre-v10 runs
    assert.equal(hash, stored.stream_sha256, `${mode}`);
    assert.equal(metrics.vehicles_completed, stored.vehicles_completed);
  }
});
