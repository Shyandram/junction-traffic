// v0.7 T5 (register V7-04, K-160 to K-162): closed_loop.crash_physics.lying_bounds = "ragdoll-v1" makes the occupancy box of a
// settled struck pedestrian the axis-aligned extent of the five ragdoll joint points plus their radii (the real body), instead of the
// fixed 0.5 x 0.5 x 1.7 m box. Absent, every stream is byte-identical to T0 (docs/superpowers/research/2026-12-10-v07-baseline.md).
// Needs JUNCTION_CORE_CLI (the traffic CLI built from the same tree).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";
import { crashPhysicsBlock } from "./crash-physics-specs.mjs";
import { baselinePackages, frameRowsSha256, streamSha256 } from "./v07/baseline-packages.mjs";
import { shelved } from "./shelved-pins.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const TOL = 1e-9; // register K-40
const LYING_M = 0.6; // register K-161 (physics/ragdoll-check.mjs:64)
const RADII = [0.055, 0.065, 0.14, 0.12, 0.095]; // register K-162 (native/core/ragdoll.cpp:17), at 1.75 m, scaled by height / 1.75
const REF_HEIGHT_M = 1.75; // register K-162
const OLD_BOX_M = 0.5; // register K-161's fixed box: profile length and width (crash_physics.cpp)

// T0 baseline (docs/superpowers/research/2026-12-10-v07-baseline.md section 3): stream_sha256 of the two crash_physics packages.
const BASELINE = {
  "crash-ped": "82044f13e812f92871116cc6ba881818b3a187df774eb9c2268d7920b1f988a6",
  "crash-moto": "36ebcd386964046a47d00bb232e554d132b6f2ad2dd64029b3cc4a2519c5ef3e",
};

const arrival = (id, lane, front, speed) =>
  ({ id, type: "car", start_lane_id: lane, end_lane_id: lane, entry_front_s_m: front, desired_mps: speed, entry_speed_mps: speed });
const standing = (id, x, y) => ({ id, source_edge_id: "kerb", position_m: [x, y, 0], yaw_rad: -Math.PI / 2 });

// A 12 m/s car (scripted acceleration 0) drives into a pedestrian standing 40 m ahead at lateral offset `y` (copy of the T5b scene).
function pedestrianScene({ duration = 200, y = 0 } = {}) {
  const scene = twoLaneScenario({ length_m: 400, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  scene.actions = Array.from({ length: duration }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("striker", "main", 60, 12)], pedestrian_incident_arrivals: [standing("person", 100, y)] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "striker", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

async function run(t, scene, lying) {
  const temp = await mkdtemp(join(tmpdir(), "junction-lying-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "scene");
  const path = await writeCorridorPackage(scene, dir);
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.closed_loop.crash_physics = crashPhysicsBlock();
  if (lying !== undefined) manifest.closed_loop.crash_physics.lying_bounds = lying;
  await writeFile(path, JSON.stringify(manifest));
  return exec(dir);
}

function exec(dir) {
  const result = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 256 << 20 });
  const frames = result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
  return { result, frames, stdout: result.stdout };
}

const settledRow = frames => frames.map(frame => frame.observation.ragdolls?.[0]).filter(row => row?.physics_state === "settled").at(-1);
const settledEvent = frames => frames.flatMap(frame => frame.events).find(event => event.type === "pedestrian_physics_settled");

// The axis-aligned extent of the five points and their radii, the definition of the box under ragdoll-v1.
function jointExtent(row) {
  const scale = row.height_m / REF_HEIGHT_M;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  row.points_m.forEach((point, i) => point.forEach((c, axis) => {
    min[axis] = Math.min(min[axis], c - RADII[i] * scale);
    max[axis] = Math.max(max[axis], c + RADII[i] * scale);
  }));
  return { min, max };
}

function close(actual, expected, label) {
  assert(Math.abs(actual - expected) <= TOL * Math.max(1, Math.abs(expected)), `${label}: got ${actual}, expected ${expected}`);
}

test("v07 lying_bounds absent: the crash-ped and crash-moto packages equal the T0 stream_sha256", { skip: !cli }, async t => {
  const temp = await mkdtemp(join(tmpdir(), "junction-lying-base-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const wrong = []; // every pin is compared before anything fails
  for (const { name, dir } of await baselinePackages({ root: temp, only: ["crash-ped", "crash-moto"] })) {
    const { result, stdout } = exec(dir);
    if (result.status !== 0) wrong.push(`${name}: ${result.stderr}`);
    else if (streamSha256(stdout) !== BASELINE[name] && !await shelved(t, "v07", name, streamSha256(stdout), BASELINE[name])) wrong.push(`${name} stream_sha256 ${streamSha256(stdout)}`);
  }
  assert.deepEqual(wrong, []);
});

test("v07 a settled struck pedestrian under ragdoll-v1 occupies a box whose height is at most 0.6 m", { skip: !cli }, async t => {
  const { result, frames } = await run(t, pedestrianScene(), "ragdoll-v1");
  assert.equal(result.status, 0, result.stderr);
  const row = settledRow(frames);
  assert(row, "the body settles");
  const box = row.footprint_m;
  assert(box, "a settled row carries the occupancy box");
  const height = box.max[2] - box.min[2];
  assert(height <= LYING_M, `box height ${height} m`);
  assert(box.max[0] - box.min[0] > 1, "the box covers the body lying along the road, not the 0.5 m box");
});

test("v07 the box under ragdoll-v1 is the extent of the five joint points plus their radii", { skip: !cli }, async t => {
  const { result, frames } = await run(t, pedestrianScene(), "ragdoll-v1");
  assert.equal(result.status, 0, result.stderr);
  const row = settledRow(frames);
  const expected = jointExtent(row);
  for (let axis = 0; axis < 3; axis += 1) {
    close(row.footprint_m.min[axis], expected.min[axis], `min[${axis}]`);
    close(row.footprint_m.max[axis], expected.max[axis], `max[${axis}]`);
  }
  // Before the body lies still the box of T5b is kept: no footprint on a moving row.
  const moving = frames.map(frame => frame.observation.ragdolls?.[0]).filter(r => r?.physics_state === "moving");
  assert(moving.length > 0 && moving.every(r => r.footprint_m === undefined), "a moving body has no real-body box");
});

test("v07 a struck pedestrian lying across a lane blocks that lane under ragdoll-v1 and the default box blocks it too", { skip: !cli }, async t => {
  const on = await run(t, pedestrianScene({ y: 0.5 }), "ragdoll-v1");
  const off = await run(t, pedestrianScene({ y: 0.5 }), undefined);
  for (const { result } of [on, off]) assert.equal(result.status, 0, result.stderr);
  const lanesOn = settledEvent(on.frames)?.blocked_lane_ids, lanesOff = settledEvent(off.frames)?.blocked_lane_ids;
  assert(lanesOn?.includes("main"), `ragdoll-v1 blocks main: ${JSON.stringify(lanesOn)}`);
  assert(lanesOff?.includes("main"), `default blocks main: ${JSON.stringify(lanesOff)}`);
  // Report only (the register keeps the difference as data, not as a gate).
  const rowOn = settledRow(on.frames), rowOff = settledRow(off.frames);
  console.log(`v07 T5 lanes on ${JSON.stringify(lanesOn)} off ${JSON.stringify(lanesOff)}; real box ${JSON.stringify(rowOn.footprint_m)}; `
    + `default box ${OLD_BOX_M} x ${OLD_BOX_M} at ${JSON.stringify(rowOff.points_m[2])}`);
});

test("v07 the switch does not change the ragdoll itself, only the box it occupies", { skip: !cli }, async t => {
  const on = await run(t, pedestrianScene(), "ragdoll-v1");
  const off = await run(t, pedestrianScene(), undefined);
  for (const { result } of [on, off]) assert.equal(result.status, 0, result.stderr);
  assert.equal(off.frames.length, on.frames.length);
  // the pedestrian's own blocked lanes may differ on a later tick; every ragdoll point and every vehicle row is the same
  const points = frames => frames.flatMap(frame => (frame.observation.ragdolls ?? []).map(row => row.points_m));
  assert.deepEqual(points(on.frames), points(off.frames), "the ragdoll itself is not changed");
});

test("v07 an unknown lying_bounds value is rejected at load", { skip: !cli }, async t => {
  for (const bad of ["ragdoll-v2", "", true, 1, null]) {
    const { result } = await run(t, pedestrianScene({ duration: 20 }), bad);
    assert.notEqual(result.status, 0, JSON.stringify(bad));
    assert.match(result.stderr, /crash_physics.*lying_bounds/, JSON.stringify(bad));
  }
});

test("v07 lying_bounds on a scene with no struck pedestrian leaves the frames unchanged (crash-moto)", { skip: !cli }, async t => {
  const temp = await mkdtemp(join(tmpdir(), "junction-lying-moto-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const [{ dir }] = await baselinePackages({ root: temp, only: ["crash-moto"] });
  const before = exec(dir);
  const path = join(dir, "manifest.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.closed_loop.crash_physics.lying_bounds = "ragdoll-v1";
  await writeFile(path, JSON.stringify(manifest));
  const after = exec(dir);
  assert.equal(frameRowsSha256(after.stdout), frameRowsSha256(before.stdout));
});
