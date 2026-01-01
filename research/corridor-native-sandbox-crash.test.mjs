// v0.6 T5a (register V6-01, K-27, K-28, K-40): vehicle-to-vehicle crashes in the traffic world run on PhysicsWorld when the
// package carries closed_loop.crash_physics = { version: "world-v1", ... }. Absent, every stream is byte-identical to T0.
// Needs JUNCTION_CORE_CLI (the traffic CLI) and JUNCTION_NATIVE_CORE (the .node file, for the standalone PhysicsWorld).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { nativeCore } from "../physics/native-core.js";
import { PhysicsWorld } from "../physics/world.js";
import { packVehicle } from "../physics/native-vehicle.js";
import { canonicalJson } from "../studio/lab/provenance.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";
import { CRASH_DRY_SURFACE, CRASH_SPEC_FIELDS, CRASH_VEHICLE_TYPES, crashPhysicsBlock } from "./crash-physics-specs.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const ready = Boolean(cli && nativeCore);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TOL = 1e-9; // register K-40
const DT = 0.1;
const CAR = { length: 4.63, width: 1.78, height: 1.435, mass: 1275 };

// T0 baseline (docs/superpowers/research/2026-12-09-v06-baseline.md): the collision smoke package stream_sha256.
const COLLISION_STREAM_SHA256 = "966b0a665d46c756bc9659c37c089863db7d2c9f22df4a61b74a937b951f8b3e";

const arrival = (id, lane, front, speed, desired = speed) =>
  ({ id, type: "car", start_lane_id: lane, end_lane_id: lane, entry_front_s_m: front, desired_mps: desired, entry_speed_mps: speed });

// A 15 m/s car (no braking: scripted acceleration 0) runs into a 1 m/s car ahead of it on one lane. A follower arrives later.
function rearEndScene(duration = 400, { chain = false } = {}) {
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  scene.actions = Array.from({ length: duration }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("lead", "main", 120, 1)] }),
    ...(index === 1 && { arrivals: [arrival("rear", "main", 60, 15)] }),
    ...(!chain && index === 79 && { arrivals: [arrival("follower", "main", 30, 10)] }),
    ...(chain && index === 20 && { arrivals: [arrival("third", "main", 20, 12)] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "rear", acceleration_mps2: 0 }, ...(chain && index >= 21 ? [{ agent_id: "third", acceleration_mps2: 0 }] : [])] }),
  }));
  return scene;
}

// Two slow cars on one lane: the follower creeps into the leader (a tolerated creep_kiss, no crash).
function creepScene() {
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 400 });
  scene.actions = Array.from({ length: 400 }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("lead", "main", 120, 0.5)] }),
    ...(index === 1 && { arrivals: [arrival("rear", "main", 120 - 4.63 - 15, 1.2)] }),
    ...(index >= 2 && { accelerations: [{ agent_id: "rear", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

async function runScene(t, scene, { crash, patch } = {}) {
  const temp = await mkdtemp(join(tmpdir(), "junction-crash-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "scene");
  const path = await writeCorridorPackage(scene, dir);
  const manifest = JSON.parse(await readFile(path, "utf8"));
  if (crash) manifest.closed_loop.crash_physics = crash === true ? crashPhysicsBlock() : crash;
  patch?.(manifest);
  await writeFile(path, JSON.stringify(manifest));
  const run = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 256 << 20 });
  return { run, frames: run.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)), stdout: run.stdout };
}

const frameRows = frames => frames.filter(row => row.type === "frame");
const events = (frames, type) => frameRows(frames).flatMap(frame => frame.events.filter(event => event.type === type));
const agentAt = (frames, tick, id) => frameRows(frames).find(frame => frame.observation.tick === tick)?.observation.agents.find(row => row.id === id);

function streamSha256(stdout) {
  const newline = stdout.indexOf("\n");
  const head = JSON.parse(stdout.slice(0, newline));
  delete head.manifest?.closed_loop?.behaviour_legacy;
  return createHash("sha256").update(canonicalJson(head)).update("\n").update(stdout.slice(newline + 1)).digest("hex");
}

function close(actual, expected, label, tolerance = TOL) {
  assert(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${label}: got ${actual}, expected ${expected}`);
}

// The standalone PhysicsWorld, driven the way the traffic adapter drives it: tyres on, every vehicle a wreck (disabled),
// no deformation, no detaching, no structure; velocities below the legacy rest thresholds are set to zero after each step.
function standalone(initial) {
  const world = new PhysicsWorld({ restitution: 0.2, friction: 0.3, substep: 0.01, tyres: true, damage: true,
    deform: false, detach: false, accounting: true });
  for (const row of initial) {
    const body = world.add(row.id, { type: "car", x: row.x, y: row.y, z: 0, yaw: row.yaw, vx: row.vx, vy: row.vy, r: 0,
      length: CAR.length, width: CAR.width, height: CAR.height, abs: false });
    body.structure = null;
    body.disabled = true;
  }
  return {
    world,
    step() {
      const result = world.step(DT);
      for (const body of world.bodies.values()) {
        if (Math.hypot(body.vx, body.vy) <= 0.05 && Math.abs(body.r) <= 0.02) body.vx = body.vy = body.r = 0;
      }
      return result;
    },
  };
}

function crashTick(frames) {
  const first = events(frames, "contact")[0];
  assert(first, "the scene must produce a contact");
  return first.tick;
}

function initialRows(frames, tick) {
  return ["lead", "rear"].map(id => {
    const row = agentAt(frames, tick - 1, id);
    assert(row, `${id} must be a traffic agent at tick ${tick - 1}`);
    return { id, x: row.position_m[0], y: row.position_m[1], yaw: row.yaw_rad, vx: row.velocity_mps[0], vy: row.velocity_mps[1] };
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The helper that builds the package block (no native code needed).

test("v06 the crash_physics block lists all six corridor vehicle types with the 24 finite spec fields", () => {
  const block = crashPhysicsBlock();
  assert.equal(block.version, "world-v1");
  assert.deepEqual(Object.keys(block.vehicle_specs).sort(), [...CRASH_VEHICLE_TYPES].sort());
  for (const [type, spec] of Object.entries(block.vehicle_specs)) {
    assert.deepEqual(Object.keys(spec), CRASH_SPEC_FIELDS.map(([key]) => key), type);
    for (const [key, value] of Object.entries(spec)) assert(Number.isFinite(value), `${type}.${key}`);
  }
  // The traffic world's own masses (native/core/world/world.cpp physics_mass_for): the rigid body and the tyre model agree.
  const masses = { car: 1275, motorcycle: 230, bicycle: 95, bus: 12700, heavy_vehicle: 9580, articulated_vehicle: 9580 };
  for (const [type, mass] of Object.entries(masses)) assert.equal(block.vehicle_specs[type].mass, mass, type);
  assert.equal(block.vehicle_specs.motorcycle.lean, 1);
  assert.equal(block.vehicle_specs.car.drive_front, 1);
});

test("v06 the dry road of the block equals the default road of the vehicle rows", { skip: !ready }, () => {
  const rows = new Float64Array(64);
  packVehicle(rows, 0, { spec: {}, wheelIds: ["a", "b", "c", "d"], disabled: true }, undefined, false);
  assert.equal(rows[34], CRASH_DRY_SURFACE.mu_peak);
  assert.equal(rows[35], CRASH_DRY_SURFACE.mu_slide);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Neutrality: crash_physics absent.

test("v06 crash_physics absent: the 7 and 14 neutrality pins and the collision smoke stream equal the T0 baseline", { skip: !cli, timeout: 900_000 }, async t => {
  const env = { ...process.env, JUNCTION_CORE_CLI: cli };
  const pin7 = spawnSync("node", ["research/g32/v1-neutrality-pin.mjs", "--check"], { cwd: ROOT, env, encoding: "utf8", maxBuffer: 64 << 20 });
  assert.equal(pin7.status, 0, pin7.stdout + pin7.stderr);
  assert.equal(pin7.stdout.match(/: identical$/gm)?.length, 7, pin7.stdout);
  const pin14 = spawnSync("node", ["research/v04/neutrality-pin.mjs", "--check"], { cwd: ROOT, env, encoding: "utf8", maxBuffer: 64 << 20 });
  assert.equal(pin14.status, 0, pin14.stdout + pin14.stderr);
  assert.equal(pin14.stdout.match(/: identical$/gm)?.length, 14, pin14.stdout);
  const temp = await mkdtemp(join(tmpdir(), "junction-crash-collision-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "collision");
  const exported = spawnSync("node", ["native/core/world/smoke/export-collision-scene.mjs", dir], { cwd: ROOT, encoding: "utf8" });
  assert.equal(exported.status, 0, exported.stderr);
  const run = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 256 << 20 });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(streamSha256(run.stdout), COLLISION_STREAM_SHA256);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// world-v1.

test("v06 a package with an incomplete crash_physics block is rejected with a clear error", { skip: !cli }, async t => {
  const complete = crashPhysicsBlock();
  const cases = [
    ["unknown version", { ...complete, version: "world-v2" }, /crash_physics.*version/],
    ["missing vehicle type", { ...complete, vehicle_specs: { ...complete.vehicle_specs, bus: undefined } }, /crash_physics.*bus/],
    ["missing spec field", { ...complete, vehicle_specs: { ...complete.vehicle_specs, car: { ...complete.vehicle_specs.car, cornering_front: undefined } } }, /crash_physics.*car.*cornering_front/],
    ["missing environment", { ...complete, environment: undefined }, /crash_physics.*environment/],
  ];
  for (const [label, block, message] of cases) {
    const { run } = await runScene(t, rearEndScene(20), { crash: block });
    assert.notEqual(run.status, 0, label);
    assert.match(run.stderr, message, label);
  }
});

test("v06 a rear-end pair under world-v1 settles where the standalone native PhysicsWorld settles for the same initial rows", { skip: !ready }, async t => {
  const { run, frames } = await runScene(t, rearEndScene(), { crash: true });
  assert.equal(run.status, 0, run.stderr);
  const tick = crashTick(frames);
  const reference = standalone(initialRows(frames, tick));
  const rests = new Map();
  for (let at = tick; at <= tick + 120; at++) {
    reference.step();
    for (const [id, body] of reference.world.bodies) {
      const row = agentAt(frames, at, id);
      assert(row, `${id} at tick ${at}`);
      close(row.position_m[0], body.x, `${id} x at ${at}`);
      close(row.position_m[1], body.y, `${id} y at ${at}`);
      close(row.yaw_rad, body.yaw, `${id} yaw at ${at}`);
      close(row.velocity_mps[0], body.vx, `${id} vx at ${at}`);
      close(row.velocity_mps[1], body.vy, `${id} vy at ${at}`);
      if (!rests.has(id) && body.vx === 0 && body.vy === 0 && body.r === 0) rests.set(id, { tick: at, x: body.x, y: body.y, yaw: body.yaw });
    }
    if (rests.size === 2) break;
  }
  assert.equal(rests.size, 2, "both cars must come to rest within 12 s");
  for (const [id, rest] of rests) {
    const last = agentAt(frames, frameRows(frames).at(-1).observation.tick, id);
    close(last.position_m[0], rest.x, `${id} final x`);
    close(last.position_m[1], rest.y, `${id} final y`);
    close(last.yaw_rad, rest.yaw, `${id} final yaw`);
  }
});

test("v06 under world-v1 the contact event carries dissipated_energy_j, tangent_impulse_ns, severity and contact damage in the same fields as the legacy path", { skip: !ready }, async t => {
  const legacy = await runScene(t, rearEndScene());
  const world = await runScene(t, rearEndScene(), { crash: true });
  assert.equal(legacy.run.status, 0, legacy.run.stderr);
  assert.equal(world.run.status, 0, world.run.stderr);
  const [old] = events(legacy.frames, "contact");
  const [event] = events(world.frames, "contact");
  assert(old && event);
  assert.deepEqual(Object.keys(event).sort(), Object.keys(old).sort());
  assert.equal(event.kind, "rear_end");
  assert.deepEqual(new Set(event.agent_ids), new Set(["lead", "rear"]));
  for (const key of ["dissipated_energy_j", "tangent_impulse_ns", "normal_impulse_ns", "closing_speed_mps", "relative_speed_mps"]) {
    assert(Number.isFinite(event[key]), key);
  }
  assert(event.dissipated_energy_j > 0 && event.normal_impulse_ns > 0);
  assert(["minor", "moderate", "severe", "critical"].includes(event.severity));
  assert.equal(event.damage.length, 2);
  for (const damage of event.damage) {
    assert.deepEqual(Object.keys(damage).sort(), Object.keys(old.damage[0]).sort());
    assert(["front", "rear", "left", "right"].includes(damage.zone));
    for (const key of ["crush_m", "energy_j", "delta_v_mps"]) assert(Number.isFinite(damage[key]), key);
  }
  // The same event the standalone world reports for the same initial rows.
  const reference = standalone(initialRows(world.frames, event.tick));
  const [expected] = reference.step().events;
  close(event.dissipated_energy_j, expected.dissipated_energy_j, "dissipated");
  close(event.normal_impulse_ns, expected.normal_impulse_ns, "normal impulse");
  close(event.tangent_impulse_ns, expected.tangent_impulse_ns, "tangent impulse");
  close(event.closing_speed_mps, expected.closing_speed_mps, "closing speed");
  assert.deepEqual(event.agent_ids, expected.agent_ids);
  event.damage.forEach((damage, index) => {
    close(damage.crush_m, expected.damage[index].crush_m, "crush");
    close(damage.energy_j, expected.damage[index].energy_j, "crush energy");
    close(damage.delta_v_mps, expected.damage[index].delta_v_mps, "delta v");
    assert.equal(damage.disabled, expected.damage[index].disabled);
  });
});

test("v06 the summed dissipated_energy_j of a crash equals the PhysicsWorld accounting total", { skip: !ready }, async t => {
  const { run, frames } = await runScene(t, rearEndScene(), { crash: true });
  assert.equal(run.status, 0, run.stderr);
  const reported = events(frames, "contact").reduce((sum, event) => sum + event.dissipated_energy_j, 0);
  const tick = crashTick(frames);
  const reference = standalone(initialRows(frames, tick));
  let accounted = 0;
  for (let at = tick; at <= tick + 120; at++) {
    const { accounting } = reference.step();
    accounted += accounting.impact_loss_j;
  }
  assert(reported > 0);
  close(reported, accounted, "summed impact loss", TOL);
});

test("v06 the dissipated energy never exceeds the pre-impact kinetic energy of the pair", { skip: !ready }, async t => {
  const { run, frames } = await runScene(t, rearEndScene(), { crash: true });
  assert.equal(run.status, 0, run.stderr);
  const tick = crashTick(frames);
  const before = initialRows(frames, tick).reduce((sum, row) => sum + 0.5 * CAR.mass * (row.vx ** 2 + row.vy ** 2), 0);
  const reported = events(frames, "contact").reduce((sum, event) => sum + event.dissipated_energy_j, 0);
  assert(reported > 0);
  assert(reported <= before * (1 + TOL), `dissipated ${reported} J exceeds the pre-impact ${before} J`);
});

test("v06 tolerated_touch events are identical under world-v1 and in the legacy path", { skip: !ready }, async t => {
  const legacy = await runScene(t, creepScene());
  const world = await runScene(t, creepScene(), { crash: true });
  assert.equal(legacy.run.status, 0, legacy.run.stderr);
  assert.equal(world.run.status, 0, world.run.stderr);
  const touches = events(legacy.frames, "tolerated_touch");
  assert(touches.length > 0, "the creep scene must produce a tolerated touch");
  assert.deepEqual(events(world.frames, "tolerated_touch"), touches);
  assert.deepEqual(events(world.frames, "contact"), events(legacy.frames, "contact"));
  // No vehicle crashed, so the whole frame stream is the legacy one (only the scene header carries the new block).
  assert.deepEqual(frameRows(world.frames), frameRows(legacy.frames));
});

test("v06 the collided vehicle is still reported disabled and blocks following traffic as before", { skip: !ready }, async t => {
  const legacy = await runScene(t, rearEndScene());
  const world = await runScene(t, rearEndScene(), { crash: true });
  assert.equal(world.run.status, 0, world.run.stderr);
  const waits = frames => frameRows(frames).filter(frame =>
    frame.observation.agents.some(row => row.id === "follower" && row.wait_reason === "disabled_vehicle")).length;
  assert(waits(legacy.frames) > 0, "the legacy path blocks the follower");
  assert(waits(world.frames) > 0, "world-v1 blocks the follower the same way");
  const disabled = events(world.frames, "vehicle_disabled");
  assert.deepEqual(disabled.map(event => event.agent_id).sort(), ["lead", "rear"]);
  for (const event of disabled) assert(event.blocked_lane_ids.includes("main"));
});

test("v06 vehicle_physics_motion snapshots continue after takeover and end when the vehicles come to rest", { skip: !ready }, async t => {
  const { run, frames } = await runScene(t, rearEndScene(), { crash: true });
  assert.equal(run.status, 0, run.stderr);
  for (const id of ["lead", "rear"]) {
    const motion = frameRows(frames).filter(frame => frame.events.some(e => e.type === "vehicle_physics_motion" && e.agent_id === id));
    const stop = frameRows(frames).find(frame => frame.events.some(e => e.type === "vehicle_disabled" && e.agent_id === id));
    assert(motion.length > 3 && stop, `${id} has motion snapshots and a stop`);
    const ticks = motion.map(frame => frame.observation.tick);
    assert.equal(ticks.at(-1) + 1, stop.observation.tick, `${id} snapshots end the tick before it stops`);
    assert.deepEqual(ticks, Array.from({ length: ticks.length }, (_, index) => ticks[0] + index), `${id} snapshots are consecutive`);
    assert(motion[0].events.find(e => e.type === "vehicle_physics_motion" && e.agent_id === id).takeover);
    const after = frameRows(frames).filter(frame => frame.observation.tick > stop.observation.tick);
    assert(after.every(frame => frame.events.every(e => !(e.type === "vehicle_physics_motion" && e.agent_id === id))));
  }
});

test("v06 a car that drives into the wreck later is taken over by the physics world and the chain comes to rest", { skip: !ready }, async t => {
  const { run, frames } = await runScene(t, rearEndScene(300, { chain: true }), { crash: true });
  assert.equal(run.status, 0, run.stderr);
  const contacts = events(frames, "contact");
  assert(contacts.length >= 2);
  assert.deepEqual(new Set(contacts[0].agent_ids), new Set(["lead", "rear"]));
  const second = contacts.find(event => event.agent_ids.includes("third"));
  assert(second, "the third car must hit the wreck");
  assert(second.tick > contacts[0].tick + 30, "later than the first crash");
  assert(second.dissipated_energy_j > 0 && Number.isFinite(second.tangent_impulse_ns));
  const takeover = frameRows(frames).flatMap(frame => frame.events).find(event => event.type === "vehicle_physics_motion" && event.agent_id === "third");
  assert(takeover?.takeover, "the third car is taken over when it is touched");
  // A wreck that is pushed again moves again and is reported disabled again (the legacy path does the same).
  assert.deepEqual([...new Set(events(frames, "vehicle_disabled").map(event => event.agent_id))].sort(), ["lead", "rear", "third"]);
  // The wreck chain is a rigid-body result: nothing overlaps once everything rests.
  const rest = frameRows(frames).at(-1).observation.agents;
  const ordered = ["third", "rear", "lead"].map(id => rest.find(row => row.id === id).position_m[0]);
  for (let i = 1; i < ordered.length; i++) assert(ordered[i] - ordered[i - 1] >= CAR.length - 0.05, "no overlap at rest");
});

test("v06 world-v1 runs twice give identical frames_sha256", { skip: !ready }, async t => {
  const first = await runScene(t, rearEndScene(150), { crash: true });
  const second = await runScene(t, rearEndScene(150), { crash: true });
  assert.equal(first.run.status, 0, first.run.stderr);
  assert.equal(streamSha256(first.stdout), streamSha256(second.stdout));
  assert.notEqual(streamSha256(first.stdout), streamSha256((await runScene(t, rearEndScene(150))).stdout));
});
