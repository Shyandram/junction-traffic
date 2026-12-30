// v0.7 T3 (V7-01): the two-dimensional pedestrian crowd, closed_loop.pedestrian_crowd = { version: "social-force-v1", ... }.
// Every constant and fixture below carries its register row (docs/superpowers/research/2026-12-10-v07-rules-register.md, K-124..K-136
// and K-194..K-201); none is fitted. Needs JUNCTION_CORE_CLI (skipped without it), the pins also JUNCTION_NATIVE_CORE.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRedPedestrianScenario } from "./corridor-red-pedestrian-demo.mjs";
import { baselinePackages, runBaseline } from "./v07/baseline-packages.mjs";
import { shelved } from "./shelved-pins.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

// K-124 .. K-129 and K-135 (the eight package keys of the register's V7-01 row).
const BLOCK = Object.freeze({ version: "social-force-v1", tau_s: 0.5, ped_a: 25, ped_b: 0.08, wall_a: 10, wall_b: 0.1,
  veh_a: 0.93, veh_b: 1.54, body_radius_m: 0.3 });

// T0 baseline (docs/superpowers/research/2026-12-10-v07-baseline.md section 3): `stream_sha256` with the field absent. Three supplementary
// packages (tolerated-touch coverage) are listed after the twelve.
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

async function scratch(t, prefix = "v07-crowd-") {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Writes a scenario package; `edit(manifest)` may change the manifest (closed_loop block) before the core reads it. */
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

// A child `node --test` must not inherit the parent runner's reporter channel.
const childEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));

const frames = stdout => stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");

test("v07 crowd absent: the 7 and 14 pins, the T0 table and the named xwalk-signalised, xwalk-itinerary, junction-s1..s3 and multilane-heavy30-s2 hashes are unchanged",
  { skip: !cli, timeout: 600_000 }, async t => {
    const root = await scratch(t, "v07-crowd-neutral-");
    const names = Object.keys(BASELINE);
    const entries = await baselinePackages({ root: join(root, "pkgs"), only: names, motoOff: true }); // v10: the T0 table is pre-v10 (junction packages carry motorcycles)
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
    const block = { ...BLOCK };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete block[key];
      else block[key] = value;
    }
    manifest.closed_loop.pedestrian_crowd = block;
  });
  const run = runCore(dir);
  assert.notEqual(run.status, 0, "the core must refuse the package");
  assert.match(run.stderr, pattern);
};

test("v07 a block with an unknown key or a missing parameter is rejected at load with a closed_loop.pedestrian_crowd message", { skip: !cli }, async t => {
  await badBlock(t, { gravity: 9.81 }, /closed_loop\.pedestrian_crowd: unsupported gravity/);
  await badBlock(t, { tau_s: undefined }, /closed_loop\.pedestrian_crowd: missing parameter tau_s/);
  await badBlock(t, { veh_b: undefined }, /closed_loop\.pedestrian_crowd: missing parameter veh_b/);
  await badBlock(t, { ped_a: "25" }, /closed_loop\.pedestrian_crowd: .*ped_a/);
  await badBlock(t, { version: "social-force-v2" }, /closed_loop\.pedestrian_crowd: unsupported version/);
  await badBlock(t, { version: undefined }, /closed_loop\.pedestrian_crowd: missing version/);
  await badBlock(t, { tau_s: 0 }, /closed_loop\.pedestrian_crowd: .*tau_s/);
  await badBlock(t, { body_radius_m: -0.3 }, /closed_loop\.pedestrian_crowd: .*body_radius_m/);
});

test("v07 a well-formed block loads, and a null block is the same as an absent one", { skip: !cli }, async t => {
  const plain = runCore(await writeScene(t, createRedPedestrianScenario("compliant")));
  const dir = await writeScene(t, createRedPedestrianScenario("compliant"), manifest => { manifest.closed_loop.pedestrian_crowd = null; });
  const nulled = runCore(dir);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(nulled.status, 0, nulled.stderr);
  const afterScene = stdout => stdout.slice(stdout.indexOf("\n") + 1);
  assert.equal(afterScene(nulled.stdout), afterScene(plain.stdout), "null is absent (line 0 only echoes the manifest key)");
  const loaded = runCore(await writeScene(t, createRedPedestrianScenario("compliant"), manifest => { manifest.closed_loop.pedestrian_crowd = { ...BLOCK }; }));
  assert.equal(loaded.status, 0, loaded.stderr);
});

// --- scenes (K-200, K-201) --------------------------------------------------------------------------------------------------------------

const phase = (signal_group_id, state, tick, until_tick) => ({ signal_group_id, state, tick, until_tick, source: "synthetic" });
const walker = (id, tick, { speed = 1.35, direction = 1 } = {}) => ({ id, crosswalk_id: "town-crosswalk", tick, speed_mps: speed, direction });

/** K-200: the `town-crosswalk` of createCrosswalkWeatherScenario (7 m, +y), both signals green all run, 600 ticks unless stated. */
function crowdScene({ pedestrians = [], arrivals = [], duration = 600 } = {}) {
  const scene = createRedPedestrianScenario("compliant");
  scene.manifest.duration_ticks = duration;
  scene.arrivals = arrivals;
  scene.pedestrians = pedestrians;
  scene.signalIntervals = [phase("walk", "green", 0, duration + 1), phase("town", "green", 0, duration + 1)];
  return scene;
}

const mulberry32 = seed => () => {  // K-201 (b): the speed draws of the opposing streams
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Runs the core on `scene`; `crowd` switches V7-01 on, `phase1b: false` writes behaviour_legacy "pre-g27". */
async function simulate(t, scene, { crowd = true, phase1b = true, actions } = {}) {
  if (actions) scene.actions = actions;
  const dir = await writeScene(t, scene, manifest => {
    if (crowd) manifest.closed_loop.pedestrian_crowd = { ...BLOCK };
    if (!phase1b) manifest.closed_loop.behaviour_legacy = "pre-g27";
  });
  const run = runCore(dir, actions ? ["--actions", join(dir, "actions.jsonl")] : []);
  assert.equal(run.status, 0, run.stderr);
  return { stdout: run.stdout, rows: frames(run.stdout) };
}

const walkersIn = frame => frame.observation.agents.filter(agent => agent.type === "pedestrian" && agent.crosswalk_id);
const eventsOf = (rows, type) => rows.flatMap(row => row.events).filter(event => event.type === type);

function boxCorners({ position_m: [x, y], yaw_rad: yaw, length_m: length, width_m: width }) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => [x + (a * length / 2) * c - (b * width / 2) * s, y + (a * length / 2) * s + (b * width / 2) * c]);
}

/** Separating-axis test of two oriented boxes; touching edges do not count (1e-6 shrink). */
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

const pedestriansOf = row => row.observation.agents.filter(agent => agent.type === "pedestrian");
const vehiclesOf = row => row.observation.agents.filter(agent => agent.type !== "pedestrian");

// --- the crowd -----------------------------------------------------------------------------------------------------------------------------

test("v07 two or more walkers share one crossing at the same time under the crowd", { skip: !cli }, async t => {
  const scene = () => crowdScene({ pedestrians: [walker("p1", 10), walker("p2", 10)] });
  const crowd = await simulate(t, scene());
  const legacy = await simulate(t, scene(), { crowd: false });
  const most = rows => Math.max(...rows.map(row => walkersIn(row).length));
  assert.equal(most(legacy.rows), 1, "control: the legacy path carries one walker at a time");
  assert(most(crowd.rows) >= 2, `the crowd must carry two walkers at once, saw ${most(crowd.rows)}`);
  assert.equal(eventsOf(crowd.rows, "despawn").filter(event => event.agent_type === "pedestrian").length, 2, "both reach the far side");
});

test("v07 two opposing streams on a crossing never overlap by more than the registered min_separation_ratio", { skip: !cli }, async t => {
  const draw = mulberry32(1);
  const pedestrians = [];
  for (let i = 0; i < 4; i++) {  // K-138: two streams of four, starts 1.0 s apart, speed 1.1 + 0.5u
    pedestrians.push(walker(`a${i}`, 10 + 10 * i, { speed: 1.1 + 0.5 * draw() }));
    pedestrians.push(walker(`b${i}`, 10 + 10 * i, { speed: 1.1 + 0.5 * draw(), direction: -1 }));
  }
  const { rows } = await simulate(t, crowdScene({ pedestrians }));
  const floor = 0.5 * 2 * BLOCK.body_radius_m;  // K-130: min_separation_ratio x 2 x body_radius_m
  let closest = Infinity;
  for (const row of rows) {
    const list = walkersIn(row);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        closest = Math.min(closest, Math.hypot(list[i].position_m[0] - list[j].position_m[0], list[i].position_m[1] - list[j].position_m[1]));
      }
    }
  }
  assert(closest >= floor, `closest centre distance ${closest} m is below ${floor} m`);
  assert.equal(eventsOf(rows, "despawn").filter(event => event.agent_type === "pedestrian").length, 8, "all eight cross");
});

// K-139: a 15 m/s car, walkers crossing; the stop line governs the car when the crossing is blocked.
for (const phase1b of [true, false]) {
  test(`v07 a walker never enters the bounding box of a stopped or moving vehicle, with phase_1b ${phase1b ? "on" : "off"}`, { skip: !cli }, async t => {
    const car = (id, tick) => ({ id, type: "car", tick, start_lane_id: "west", end_lane_id: "east", entry_front_s_m: 37, entry_speed_mps: 15, desired_mps: 15 });
    const scene = crowdScene({ pedestrians: [walker("w1", 5), walker("w2", 15), walker("w3", 25, { direction: -1 })], arrivals: [car("c1", 5), car("c2", 40)] });
    const { rows } = await simulate(t, scene, { phase1b });
    let walked = 0;
    for (let k = 1; k < rows.length; k++) {
      for (const person of pedestriansOf(rows[k])) {
        walked += 1;
        for (const vehicle of vehiclesOf(rows[k - 1])) {
          assert(!overlap({ ...person, length_m: 0.5, width_m: 0.5 }, vehicle), `tick ${rows[k].observation.tick}: ${person.id} stepped into ${vehicle.id}`);
        }
        for (const vehicle of vehiclesOf(rows[k])) {
          assert(!overlap({ ...person, length_m: 0.5, width_m: 0.5 }, vehicle), `tick ${rows[k].observation.tick}: ${vehicle.id} ran into ${person.id} (the crowd must block the vehicle)`);
        }
      }
    }
    assert(walked > 50, "the walkers were on the crossing");
    assert.equal(eventsOf(rows, "despawn").filter(event => event.agent_type === "pedestrian").length, 3);
    assert(rows.some(row => vehiclesOf(row).some(vehicle => vehicle.wait_reason === "pedestrian_crossing")), "a vehicle waited for the crowd");
  });
}

// A crossing that no movement conflicts with, on lane `east` at x = 20 (the sweep and the detour are then the only things between a walker and a car).
function bareCrossingScene(pedestrians) {
  const scene = crowdScene({ pedestrians });
  scene.map.signal_groups = scene.map.signal_groups.filter(group => group.id !== "walk");
  scene.signalIntervals = scene.signalIntervals.filter(row => row.signal_group_id !== "walk");
  scene.map.crosswalks = [{ id: "town-crosswalk", conflict_movement_ids: [], path_m: [[20, -3.5, 0], [20, 3.5, 0]],
    polygon_m: [[19, -3.5, 0], [21, -3.5, 0], [21, 3.5, 0], [19, 3.5, 0]] }];
  return scene;
}

// K-140 (K-201 f): a 4.5 m car stands across the middle of that crossing; the walker rounds its end.
function parkedCarScene() {
  const scene = bareCrossingScene([walker("w1", 20)]);
  scene.arrivals = [{ id: "parked", type: "car", tick: 1, start_lane_id: "east", end_lane_id: "east", entry_front_s_m: 15.32, entry_speed_mps: 0, desired_mps: 8 }];
  const actions = Array.from({ length: scene.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1, ...(index >= 1 && { accelerations: [{ agent_id: "parked", acceleration_mps2: 0 }] }) }));
  return { scene, actions };
}

// K-139: cars that no permit stops drive through the crossing while walkers cross; the walker still never steps into a body of the step before.
for (const phase1b of [true, false]) {
  test(`v07 a walker never steps into a car that drives through a crossing nothing conflicts with, with phase_1b ${phase1b ? "on" : "off"}`, { skip: !cli }, async t => {
    const car = (id, tick) => ({ id, type: "car", tick, start_lane_id: "east", end_lane_id: "east", entry_front_s_m: 5, entry_speed_mps: 8, desired_mps: 8 });
    const scene = bareCrossingScene([walker("w1", 10), walker("w2", 14), walker("w3", 18, { direction: -1 }), walker("w4", 22)]);
    scene.arrivals = [car("c1", 8), car("c2", 24), car("c3", 40)];
    const { rows } = await simulate(t, scene, { phase1b });
    let held = 0;
    const body = person => ({ ...person, length_m: 0.5, width_m: 0.5 });
    for (let k = 1; k < rows.length; k++) {
      const before = new Map(pedestriansOf(rows[k - 1]).map(person => [person.id, person]));
      for (const person of pedestriansOf(rows[k])) {
        const was = before.get(person.id);
        if (!was) continue;
        if (Math.hypot(person.position_m[0] - was.position_m[0], person.position_m[1] - was.position_m[1]) < 1e-9) held += 1;
        for (const vehicle of vehiclesOf(rows[k - 1])) {
          // A car that no permit stops may drive onto a standing walker (its fault); the walker never walks into a body.
          if (overlap(body(was), vehicle)) continue;
          assert(!overlap(body(person), vehicle), `tick ${rows[k].observation.tick}: ${person.id} stepped into ${vehicle.id}`);
        }
      }
    }
    assert(held > 0, "a car did hold a walker back at least once (the fixture exercises the sweep)");
    assert.equal(eventsOf(rows, "despawn").filter(event => event.agent_type === "pedestrian").length, 4);
  });
}

test("v07 a walker blocked by a stopped car in the crossing goes around its end and still reaches the destination refuge", { skip: !cli }, async t => {
  const { scene, actions } = parkedCarScene();
  const { rows } = await simulate(t, scene, { actions });
  const car = rows.flatMap(vehiclesOf).find(vehicle => vehicle.id === "parked");
  assert(car && Math.abs(car.velocity_mps[0]) < 1e-9, "the car stands");
  let widest = 0;
  for (const row of rows) {
    for (const person of pedestriansOf(row)) {
      widest = Math.max(widest, Math.abs(person.position_m[0] - 20));
      for (const vehicle of vehiclesOf(row)) assert(!overlap({ ...person, length_m: 0.5, width_m: 0.5 }, vehicle), `tick ${row.observation.tick}: walker inside the car`);
    }
  }
  assert(widest > 2.3, `the walker went ${widest} m sideways, the car end is 2.3 m from the centre line`);
  assert.equal(eventsOf(rows, "despawn").filter(event => event.agent_type === "pedestrian").length, 1, "the walker reaches the far side");
});

test("v07 zero walkers, one walker and two walkers at the same position give finite poses and the same frames_sha256 on two runs", { skip: !cli }, async t => {
  for (const pedestrians of [[], [walker("p1", 10)], [walker("p1", 10), walker("p2", 10)]]) {
    const first = await simulate(t, crowdScene({ pedestrians }));
    const second = await simulate(t, crowdScene({ pedestrians }));
    const body = stdout => stdout.slice(stdout.indexOf("\n") + 1);  // line 0 echoes the manifest
    assert.equal(body(first.stdout), body(second.stdout), `${pedestrians.length} walkers: the two runs differ`);
    for (const row of first.rows) {
      for (const person of pedestriansOf(row)) assert([...person.position_m, ...person.velocity_mps, person.yaw_rad].every(Number.isFinite), "finite pose");
    }
    assert.equal(eventsOf(first.rows, "despawn").filter(event => event.agent_type === "pedestrian").length, pedestrians.length);
  }
});

test("v07 reversing the arrival order of the pedestrian requests does not change the poses of walkers with the same id", { skip: !cli }, async t => {
  const requests = [walker("a", 10), walker("b", 10, { direction: -1 }), walker("c", 10)];
  const poses = async list => {
    const { rows } = await simulate(t, crowdScene({ pedestrians: list }));
    return rows.map(row => Object.fromEntries(pedestriansOf(row).map(person => [person.id, [person.position_m, person.velocity_mps, person.yaw_rad]])));
  };
  const forward = await poses(requests);
  const reversed = await poses([...requests].reverse());
  assert.deepEqual(reversed, forward);
  assert(forward.some(row => Object.keys(row).length >= 2), "the comparison covers walkers on the crossing together");
});

test("v07 the stage events of a pedestrian under the crowd keep the names and the order of the legacy path", { skip: !cli }, async t => {
  const names = rows => rows.flatMap(row => row.events).filter(event => event.agent_id === "p1")
    .map(event => `${event.type}:${event.crosswalk_id ?? ""}:${event.agent_type}`);
  const scene = () => crowdScene({ pedestrians: [walker("p1", 10)] });
  const legacy = names((await simulate(t, scene(), { crowd: false })).rows);
  const crowd = names((await simulate(t, scene())).rows);
  assert.deepEqual(legacy, ["pedestrian_requested:town-crosswalk:pedestrian", "spawn:town-crosswalk:pedestrian", "despawn:town-crosswalk:pedestrian"]);
  assert.deepEqual(crowd, legacy);
});

// World::fork() is C++ only (the merge look-ahead uses it); the check program forks a world mid-crossing and steps both.
const forkCheck = cli ? join(dirname(cli), "junction_crowd_fork_check") : undefined;
test("v07 fork of a world with the crowd on steps to the same frames_sha256 as the original", { skip: !cli || !existsSync(forkCheck) }, async t => {
  const pedestrians = [walker("a", 10), walker("b", 10, { direction: -1 }), walker("c", 14), walker("d", 20, { direction: -1 })];
  const dir = await writeScene(t, crowdScene({ pedestrians }), manifest => { manifest.closed_loop.pedestrian_crowd = { ...BLOCK }; });
  const run = spawnSync(forkCheck, [dir, "30"], { encoding: "utf8" });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.match(run.stdout, /^fork equal: \d+ steps after tick 30, \d+ walker rows\b/);
  assert(Number(/(\d+) walker rows/.exec(run.stdout)[1]) > 20, "the comparison covered walkers on the crossing");
});

// Two walkers at exactly the same position cannot come out of the CLI (K-196 keeps the entry clear), so the check program builds them
// through the crowd's own admit(): distance 0 must give finite poses, split the pair by the id order (K-198) and not depend on admission order.
test("v07 two walkers admitted at the same position split by the id tie-break with finite poses, in either admission order", { skip: !cli || !existsSync(forkCheck) }, async t => {
  const pedestrians = [walker("a", 10), walker("b", 10)];
  const dir = await writeScene(t, crowdScene({ pedestrians }), manifest => { manifest.closed_loop.pedestrian_crowd = { ...BLOCK }; });
  const run = spawnSync(forkCheck, [dir, "--coincident"], { encoding: "utf8" });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.match(run.stdout, /^coincident ok: separated to [\d.]+ m, lateral order a>b\b/);
});
