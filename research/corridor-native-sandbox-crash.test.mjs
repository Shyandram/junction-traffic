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
import { MeshBuilder, STRIDE } from "../studio/js/render/geometry.js";
import { addCurvedGuardrail } from "../studio/js/render/models.js";
import { describeEvent, interpolateObservation } from "../studio/js/sources/common.js";
import { canonicalJson } from "../studio/lab/provenance.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { nhtsa8550WorldScene, nhtsa8550WorldShortening } from "./g8-nhtsa-crush-world.mjs";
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

const CAMPBELL = { yield_force_n: 18_000, crush_stiffness_n_per_m: 30_000, unloading_stiffness_n_per_m: 120_000 };

test("G8 a front wheel can fracture an independently positioned post through the traffic world", { skip: !cli }, async t => {
  const scene = twoLaneScenario({ length_m: 120, lane_width_m: 3.5, step_ns: 10_000_000, duration_ticks: 75 });
  scene.actions = Array.from({ length: 75 }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 ? { arrivals: [arrival("car", "main", 60, 10)] } :
      { accelerations: [{ agent_id: "car", acceleration_mps2: 0 }] }),
    ...(index === 1 && { physics: { objects: [{
      id: "rail", kind: "guardrail", physics_state: "settled", position_m: [64, 4, 0.5],
      yaw_rad: 0, length_m: 2, width_m: 0.24, height_m: 0.28,
    }] } }),
  }));
  const crash = crashPhysicsBlock({ guardrails: { rail: CAMPBELL } });
  crash.guardrail_posts = { rail: {
    stiffness_n_per_m: 50000, failure_force_n: 4000,
    collision_geometry: { length_m: 0.2, width_m: 0.2, height_m: 0.8, base_offset_m: -0.5,
      lateral_offset_m: -4 - crash.vehicle_specs.car.track / 2, stump_height_m: 0 },
  } };
  const baseline = await runScene(t, scene, { crash });
  crash.guardrail_vehicle_geometry = { car: { wheel_diameter_m: 0.6, wheel_width_m: 0.2 } };
  const configured = await runScene(t, scene, { crash });
  for (const result of [baseline, configured]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(events(baseline.frames, "contact").length, 0);
  const initialPost = frameRows(baseline.frames).at(-1).observation.physics_objects[0].guardrail_post;
  assert.deepEqual(initialPost.collision_geometry, {
    base_m: [64, 4 + crash.guardrail_posts.rail.collision_geometry.lateral_offset_m, 0],
    yaw_rad: 0, length_m: 0.2, width_m: 0.2, height_m: 0.8,
  });
  const contacts = events(configured.frames, "contact");
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].source, "guardrail_post");
  assert.deepEqual(contacts[0].contact_parts, ["post", "front_right_wheel"]);
  assert.equal(contacts[0].dissipated_energy_j, 160);
  const failures = events(configured.frames, "guardrail_post_failed");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].post_stored_energy_j, 0);
  const failedPost = frameRows(configured.frames).at(-1).observation.physics_objects[0].guardrail_post;
  assert.equal(failedPost.failed, true);
  assert.deepEqual(failedPost.collision_geometry, { ...initialPost.collision_geometry, height_m: 0 });

  crash.guardrail_posts.rail.connector_failure_force_n = 2000;
  const struckBeforeRelease = await runScene(t, scene, { crash });
  assert.equal(struckBeforeRelease.run.status, 0, struckBeforeRelease.run.stderr);
  assert.equal(events(struckBeforeRelease.frames, "guardrail_post_failed").length, 1);
  assert.equal(events(struckBeforeRelease.frames, "guardrail_post_connector_failed").length, 0);
  assert.equal(events(struckBeforeRelease.frames, "contact")[0].dissipated_energy_j, 160);

  crash.guardrail_posts.rail.connector_failure_force_n = 4000;
  const invalidConnector = await runScene(t, scene, { crash });
  assert.notEqual(invalidConnector.run.status, 0);
  assert.match(invalidConnector.run.stderr, /connector_failure_force_n must be positive and below the post failure force/);
  delete crash.guardrail_posts.rail.connector_failure_force_n;
  crash.guardrail_posts.rail.fractured_stiffness_n_per_m = 20000;
  const missingConnector = await runScene(t, scene, { crash });
  assert.notEqual(missingConnector.run.status, 0);
  assert.match(missingConnector.run.stderr, /fractured_stiffness_n_per_m requires a connector/);
  delete crash.guardrail_posts.rail.fractured_stiffness_n_per_m;

  const geometry = crash.guardrail_vehicle_geometry.car;
  geometry.released_beam_contacts = true;
  const invalidBeam = await runScene(t, scene, { crash });
  assert.notEqual(invalidBeam.run.status, 0);
  assert.match(invalidBeam.run.stderr, /released_beam_contacts: requires sprung chassis, axle suspension and wheel assembly/);
  delete geometry.released_beam_contacts;
  geometry.wheel_assembly = { mass_kg: 24, separation_work_j: 80 };
  geometry.wheel_assembly.unsprung_vertical = true;
  const missingBeamModel = await runScene(t, scene, { crash });
  assert.notEqual(missingBeamModel.run.status, 0);
  assert.match(missingBeamModel.run.stderr, /unsprung_vertical: requires released_beam_contacts/);
  delete geometry.wheel_assembly.unsprung_vertical;
  const released = await runScene(t, scene, { crash });
  assert.equal(released.run.status, 0, released.run.stderr);
  const releases = events(released.frames, "physics_object_spawned").filter(row => row.kind === "detached_component");
  assert.equal(releases.length, 1);
  const [assembly] = releases;
  assert.equal(assembly.source_agent_id, "car");
  assert.equal(assembly.source_component_id, "front_right_wheel");
  assert.equal(assembly.mass_kg, 24);
  const [bearingContact] = events(released.frames, "contact");
  assert.equal(bearingContact.contact_time_ns, assembly.release_time_ns);
  assert.equal(bearingContact.dissipated_energy_j, 80);
  const [looseStrike] = events(released.frames, "contact").filter(row =>
    row.source === "guardrail_post" && row.agent_ids.includes(assembly.object_id));
  assert.ok(looseStrike && looseStrike.contact_time_ns >= assembly.release_time_ns);
  assert.deepEqual(looseStrike.contact_parts, ["post", "loose_wheel"]);
  assert.equal(looseStrike.dissipated_energy_j, 160);

  const afterRelease = frameRows(released.frames).filter(frame => frame.observation.time_ns >= assembly.release_time_ns);
  assert.ok(afterRelease.length >= 3);
  const partAt = frame => frame.observation.physics_objects.find(row => row.id === assembly.object_id);
  assert.ok(afterRelease.every(frame => partAt(frame)?.source_component_id === "front_right_wheel"));
  assert.equal(partAt(afterRelease.at(-1)).mass_kg, 24);
  assert.ok(partAt(afterRelease.at(-1)).position_m[0] > partAt(afterRelease[0]).position_m[0]);
  assert.ok(afterRelease.at(-1).observation.agents.find(row => row.id === "car").failed_components.includes("front_right_wheel"));
  delete geometry.wheel_assembly;
  Object.assign(geometry, {
    chassis_width_m: 1.1, chassis_clearance_m: 0.25,
    chassis_axle_suspension: { front_stiffness_n_per_m: 20000, rear_stiffness_n_per_m: 22000,
      front_damping_ns_per_m: 1500, rear_damping_ns_per_m: 1800 },
  });
  const missingSuspension = await runScene(t, scene, { crash });
  assert.notEqual(missingSuspension.run.status, 0);
  assert.match(missingSuspension.run.stderr, /requires chassis_follow_suspension/);
  geometry.chassis_follow_suspension = true;
  geometry.chassis_axle_suspension.rear_stiffness_n_per_m = 0;
  const invalidAxle = await runScene(t, scene, { crash });
  assert.notEqual(invalidAxle.run.status, 0);
  assert.match(invalidAxle.run.stderr, /expected positive stiffness and nonnegative damping/);
  geometry.chassis_axle_suspension.rear_stiffness_n_per_m = 22000;
  geometry.chassis_axle_suspension.anti_roll_front_share = 0.5;
  const missingAssembly = await runScene(t, scene, { crash });
  assert.notEqual(missingAssembly.run.status, 0);
  assert.match(missingAssembly.run.stderr, /anti_roll_front_share: requires wheel_assembly and a share in/);
  geometry.wheel_assembly = { mass_kg: 24, separation_work_j: 80 };
  const coupled = await runScene(t, scene, { crash });
  assert.equal(coupled.run.status, 0, coupled.run.stderr);
  geometry.chassis_axle_suspension.anti_roll_front_share = 1.01;
  const invalidShare = await runScene(t, scene, { crash });
  assert.notEqual(invalidShare.run.status, 0);
  assert.match(invalidShare.run.stderr, /anti_roll_front_share: requires wheel_assembly and a share in/);
  delete geometry.wheel_assembly;
  delete geometry.chassis_axle_suspension;
  geometry.chassis_rear_clearance_m = 0.40;
  const profile = await runScene(t, scene, { crash });
  assert.equal(profile.run.status, 0, profile.run.stderr);
  geometry.chassis_rear_clearance_m = 3;
  const outsideProfile = await runScene(t, scene, { crash });
  assert.notEqual(outsideProfile.run.status, 0);
  assert.match(outsideProfile.run.stderr, /sloped chassis must fit the vehicle envelope/);
  delete geometry.chassis_follow_suspension;
  const noTilt = await runScene(t, scene, { crash });
  assert.notEqual(noTilt.run.status, 0);
  assert.match(noTilt.run.stderr, /chassis_rear_clearance_m: requires chassis_follow_suspension/);
  delete geometry.chassis_rear_clearance_m;
  geometry.chassis_front_extension_m = 100;
  const invalid = await runScene(t, scene, { crash });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /chassis extensions must fit the vehicle envelope/);
});

test("G8 a longitudinal collision spans traffic ticks before reporting a single completed pulse", { skip: !ready }, async t => {
  const scene = rearEndScene(70);
  const options = { crash: crashPhysicsBlock({ compliantContact: CAMPBELL }) };
  const baseline = await runScene(t, scene, { crash: true });
  const run = await runScene(t, scene, options);
  const repeat = await runScene(t, scene, options);
  for (const result of [baseline, run, repeat]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(run.stdout, repeat.stdout, "active contact is deterministic across traffic steps");

  const rigid = events(baseline.frames, "contact")[0];
  const collisions = events(run.frames, "contact");
  assert.equal(collisions.length, 1, "the overlapping envelopes must not produce a second impact on release");
  const [pulse] = collisions;
  assert.equal(pulse.source, "campbell");
  assert.equal(pulse.contact_pulse.interrupted, false);
  assert.ok(pulse.tick >= rigid.tick + 2, "impact completion must follow the contact onset by multiple traffic ticks");
  const reference = nativeCore.sampleCampbellContact(CAR.mass / 2, pulse.closing_speed_mps, CAMPBELL.yield_force_n,
    CAMPBELL.crush_stiffness_n_per_m, CAMPBELL.unloading_stiffness_n_per_m, 0);
  close(pulse.contact_pulse.duration_s, reference.duration, "duration");
  close(pulse.contact_pulse.peak_compression_m, reference.peakCompression, "peak compression");
  close(pulse.contact_pulse.residual_compression_m, reference.residualCompression, "residual compression");
  const first = agentAt(run.frames, rigid.tick, "rear").velocity_mps[0];
  const next = agentAt(run.frames, rigid.tick + 1, "rear").velocity_mps[0];
  const final = agentAt(run.frames, pulse.tick, "rear").velocity_mps[0];
  assert.ok(first > next && next > final, "the rear vehicle loses speed over successive ticks");
  for (const tick of [rigid.tick + 1, rigid.tick + 2]) {
    const a = agentAt(run.frames, tick, "rear").velocity_mps[0];
    const b = agentAt(run.frames, tick, "lead").velocity_mps[0];
    const nextA = agentAt(run.frames, tick - 1, "rear").velocity_mps[0];
    const nextB = agentAt(run.frames, tick - 1, "lead").velocity_mps[0];
    close(a + b, nextA + nextB, "pair momentum during the pulse");
  }
});

const coupledBlock = (material = CAMPBELL, permanentContactDeformation) =>
  crashPhysicsBlock({ compliantContact: material, compliantContactMode: "coupled", permanentContactDeformation });

test("G8 coupled integration converges to the isolated Campbell pulse for two cars", { skip: !ready }, async t => {
  const scene = rearEndScene(60);
  const isolated = await runScene(t, scene, { crash: crashPhysicsBlock({ compliantContact: CAMPBELL }) });
  const coupled = await runScene(t, scene, { crash: coupledBlock() });
  for (const result of [isolated, coupled]) assert.equal(result.run.status, 0, result.run.stderr);
  const hits = events(coupled.frames, "contact");
  assert.equal(hits.length, 1);
  const [pulse] = hits;
  const [expected] = events(isolated.frames, "contact");
  assert.equal(pulse.source, "campbell_coupled");
  assert.equal(pulse.contact_pulse.interrupted, false);
  for (const key of ["peak_compression_m", "residual_compression_m"]) {
    close(pulse.contact_pulse[key], expected.contact_pulse[key], key, 1e-4);
  }
  close(pulse.contact_pulse.duration_s, expected.contact_pulse.duration_s, "resolved release time against the analytic pulse", 0.00002);
  close(pulse.normal_impulse_ns, expected.normal_impulse_ns, "impulse", 1e-4);
  close(pulse.dissipated_energy_j, expected.dissipated_energy_j, "dissipated energy", 1e-4);
});

test("G8 staged analytic and coupled contact agree on force-drop work and permanent shortening", { skip: !cli }, async t => {
  const scene = rearEndScene(70);
  const baseline = await runScene(t, scene, { crash: crashPhysicsBlock({ compliantContact: CAMPBELL }) });
  assert.equal(baseline.run.status, 0, baseline.run.stderr);
  const [original] = events(baseline.frames, "contact");
  for (const compression_m of [0.35, original.contact_pulse.peak_compression_m * 0.9998, original.contact_pulse.peak_compression_m - 5e-7]) {
    const material = { ...CAMPBELL, load_drop: { compression_m, retained_force_fraction: 0.3 } };
    const runs = [
      await runScene(t, scene, { crash: crashPhysicsBlock({ compliantContact: material, permanentContactDeformation: true }) }),
      await runScene(t, scene, { crash: coupledBlock(material, true) }),
    ];
    const pulses = [];
    for (const [i, result] of runs.entries()) {
      assert.equal(result.run.status, 0, result.run.stderr);
      const hits = events(result.frames, "contact");
      assert.equal(hits.length, 1);
      const [hit] = hits;
      assert.equal(hit.source, i === 0 ? "campbell" : "campbell_coupled");
      assert.equal(hit.contact_pulse.interrupted, false);
      assert.ok(hit.contact_pulse.peak_compression_m > compression_m);
      assert.ok(hit.normal_impulse_ns < original.normal_impulse_ns);
      const shortening = hit.contact_pulse.permanent_shortening_m;
      close(shortening[0] + shortening[1], hit.contact_pulse.residual_compression_m, "both hulls retain the staged residual");
      const rearIndex = hit.agent_ids.indexOf("rear");
      close(agentAt(result.frames, hit.tick, "rear").body_bounds_m.max[0], CAR.length / 2 - shortening[rearIndex], "front envelope after unloading");
      pulses.push(hit);
    }
    const [expected, actual] = pulses;
    for (const key of ["peak_compression_m", "residual_compression_m"]) {
      close(actual.contact_pulse[key], expected.contact_pulse[key], key, 0.001);
    }
    close(actual.contact_pulse.duration_s, expected.contact_pulse.duration_s, "duration after the force drop", 0.001);
    close(actual.normal_impulse_ns, expected.normal_impulse_ns, "staged impulse", 0.001);
    close(actual.dissipated_energy_j, expected.dissipated_energy_j, "work across the load drop", 0.001);
  }
});


function widthScalingFixture(offset) {
  const scene = nhtsa8550WorldScene();
  for (const point of scene.map.lanes[1].centerline_m) point[1] = offset;
  const duration = 160;
  scene.manifest.duration_ticks = duration;
  const lastAction = scene.actions.at(-1);
  while (scene.actions.length < duration) scene.actions.push({ ...lastAction, target_tick: scene.actions.length + 1 });
  return scene;
}

test("G8 coupled friction transfers lateral impulse through an oblique vehicle contact", { skip: !cli }, async t => {
  const run = async (side, friction, coupled = true) => {
    const scene = widthScalingFixture(0);
    for (const point of scene.map.lanes[1].centerline_m) {
      point[1] = side * (0.28 + 0.14 * (point[0] - 60));
    }
    const crash = scene.manifest.closed_loop.crash_physics;
    if (coupled) crash.compliant_contact_mode = "coupled";
    if (friction !== undefined) crash.compliant_contact_friction = friction;
    return runScene(t, scene);
  };
  const original = await run(1);
  const zero = await run(1, 0);
  for (const control of [original, zero]) assert.equal(control.run.status, 0, control.run.stderr);
  assert.deepEqual(frameRows(zero.frames), frameRows(original.frames));
  const [frictionless] = events(original.frames, "contact");
  assert.equal(frictionless.source, "campbell_coupled");
  assert.equal(frictionless.tangent_impulse_ns, 0);
  assert.equal(frictionless.contact_pulse.tangent_friction_work_j, undefined);
  const samples = [];
  const mu = 0.18;
  for (const side of [1, -1]) {
    const result = await run(side, mu);
    assert.equal(result.run.status, 0, result.run.stderr);
    const [hit] = events(result.frames, "contact");
    assert.equal(hit.source, "campbell_coupled");
    assert.ok(hit.contact_pulse.duration_s > 0.05);
    assert.ok(Math.abs(hit.tangent_impulse_ns) > 500 && Math.abs(hit.tangent_impulse_ns) <= mu * hit.normal_impulse_ns + 1e-8,
      `tangent ${hit.tangent_impulse_ns}, normal ${hit.normal_impulse_ns}`);
    assert.ok(hit.contact_pulse.tangent_friction_work_j > 0 && hit.contact_pulse.tangent_friction_work_j <= hit.dissipated_energy_j);
    assert.match(describeEvent(hit).detail, /切向衝量.*滑動耗能/);
    samples.push(hit);
  }
  close(samples[0].tangent_impulse_ns, -samples[1].tangent_impulse_ns, "mirroring reverses tangential load", 1e-7);
  close(samples[0].normal_impulse_ns, samples[1].normal_impulse_ns, "mirroring preserves compressive load", 1e-7);
  close(samples[0].dissipated_energy_j, samples[1].dissipated_energy_j, "mirroring preserves dissipated work", 1e-7);
  t.diagnostic(`oblique finite contact: ${Math.abs(samples[0].tangent_impulse_ns).toFixed(2)} N·s tangent, ${samples[0].normal_impulse_ns.toFixed(2)} N·s normal, ${samples[0].contact_pulse.tangent_friction_work_j.toFixed(2)} J friction work`);
  const invalid = await run(1, mu, false);
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /compliant_contact_friction requires coupled compliant_contact_mode/);
});

test("G8 overlap width scales compliant force and stiffness in both contact modes", { skip: !cli }, async t => {
  const material = { yield_force_n: 72000, crush_stiffness_n_per_m: 120000, unloading_stiffness_n_per_m: 480000,
    load_drop: { compression_m: 0.35, retained_force_fraction: 0.4 } };
  const reference = 1.8;
  for (const [offset, expectedWidth] of [[0, 1.8], [0.381, 1.454], [-0.381, 1.454]]) {
    const factor = expectedWidth / reference;
    const equivalent = { ...material, yield_force_n: material.yield_force_n * factor,
      crush_stiffness_n_per_m: material.crush_stiffness_n_per_m * factor,
      unloading_stiffness_n_per_m: material.unloading_stiffness_n_per_m * factor };
    for (const mode of [undefined, "coupled"]) {
      const options = { compliantContactMode: mode, permanentContactDeformation: true };
      const direct = crashPhysicsBlock({ ...options, compliantContact: equivalent });
      const automatic = crashPhysicsBlock({ ...options, compliantContact: material });
      automatic.compliant_contact_width_scaling = { reference_width_m: reference, minimum_width_m: 0.3 };
      // Use the same masses as the field-derived fixture in both arms of the test.
      const scene = widthScalingFixture(offset);
      for (const config of [direct, automatic]) config.vehicle_mass_kg = scene.manifest.closed_loop.crash_physics.vehicle_mass_kg;
      const observed = [];
      for (const crash of [direct, automatic]) {
        const { run, frames } = await runScene(t, scene, { crash });
        assert.equal(run.status, 0, run.stderr);
        const hits = events(frames, "contact");
        assert.equal(hits.length, 1);
        const [hit] = hits;
        assert.equal(hit.source, mode ? "campbell_coupled" : "campbell");
        assert.equal(hit.contact_pulse.interrupted, false);
        assert.ok(hit.contact_pulse.peak_compression_m > material.load_drop.compression_m);
        const target = agentAt(frames, hit.tick, "target"), striker = agentAt(frames, hit.tick, "striker");
        const right = Math.max(-target.width_m / 2, offset - striker.width_m / 2);
        const left = Math.min(target.width_m / 2, offset + striker.width_m / 2);
        for (const [agent, face, origin] of [[target, "rear", 0], [striker, "front", offset]]) {
          const span = agent.crush_contact_spans_m[face];
          close(span[0], right - origin, "body-local contact interval, right edge");
          close(span[1], left - origin, "body-local contact interval, left edge");
          assert.equal(agentAt(frames, hit.tick - 1, agent.id).crush_contact_spans_m, undefined);
          assert.deepEqual(agentAt(frames, hit.tick + 1, agent.id).crush_contact_spans_m, agent.crush_contact_spans_m);
        }
        observed.push(hit);
      }
      const [expected, actual] = observed;
      close(actual.normal_impulse_ns, expected.normal_impulse_ns, "width-scaled impulse", 1e-7);
      close(actual.dissipated_energy_j, expected.dissipated_energy_j, "width-scaled dissipated energy", 1e-7);
      for (const key of ["duration_s", "peak_compression_m", "residual_compression_m"]) {
        close(actual.contact_pulse[key], expected.contact_pulse[key], "width-scaled " + key, 1e-7);
      }
      close(actual.contact_pulse.permanent_shortening_m.reduce((a, b) => a + b, 0),
        actual.contact_pulse.residual_compression_m, "scaled law determines retained shortening");
    }
  }
});

test("G8 subthreshold overlap stays rigid and invalid width settings are rejected", { skip: !cli }, async t => {
  const scene = widthScalingFixture(0.381);
  const width = { reference_width_m: 1.8, minimum_width_m: 1.6 };
  for (const mode of [undefined, "coupled"]) {
    const crash = crashPhysicsBlock({ compliantContact: CAMPBELL, compliantContactMode: mode });
    crash.compliant_contact_width_scaling = width;
    const { run, frames } = await runScene(t, scene, { crash });
    assert.equal(run.status, 0, run.stderr);
    const [hit] = events(frames, "contact");
    assert.ok(hit?.normal_impulse_ns > 0);
    assert.equal(hit.contact_pulse, undefined);
  }
  for (const [widthScaling, law, message] of [
    [{ ...width, minimum_width_m: 1.9 }, CAMPBELL, /positive minimum width/],
    [width, undefined, /requires compliant_contact/],
  ]) {
    const crash = crashPhysicsBlock({ compliantContact: law });
    crash.compliant_contact_width_scaling = widthScaling;
    const { run } = await runScene(t, scene, { crash });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, message);
  }
});

function threeCarCoupledFixture() {
  const scene = rearEndScene(62);
  scene.actions[3].arrivals = [arrival("third", "main", 39.2, 20)];
  for (const action of scene.actions.slice(4)) action.accelerations.push({ agent_id: "third", acceleration_mps2: 0 });
  const patch = ({ closed_loop }) => {
    closed_loop.diagnostic_only = true;
    closed_loop.admission = "field-replay-oracle-v1";
  };
  return { scene, patch };
}

test("G8 overlapping coupled pulses can use different contact widths", { skip: !cli }, async t => {
  const { scene, patch } = threeCarCoupledFixture();
  scene.map.lanes[1].centerline_m.forEach(point => { point[1] = 0.2; });
  scene.actions[3].arrivals[0] = arrival("third", "adjacent", 39.2, 20);
  const material = { ...CAMPBELL, load_drop: { compression_m: 0.35, retained_force_fraction: 0.4 } };
  const uniform = await runScene(t, scene, { crash: coupledBlock(material), patch });
  const crash = coupledBlock(material);
  crash.compliant_contact_width_scaling = { reference_width_m: CAR.width, minimum_width_m: 0.3 };
  const scaled = await runScene(t, scene, { crash, patch });
  for (const result of [uniform, scaled]) assert.equal(result.run.status, 0, result.run.stderr);
  const pulses = events(scaled.frames, "contact");
  assert.equal(pulses.length, 2);
  assert.ok(pulses.every(hit => hit.source === "campbell_coupled" && !hit.contact_pulse.interrupted));
  const leading = pulses.find(hit => hit.agent_ids.includes("lead"));
  const trailing = pulses.find(hit => hit.agent_ids.includes("third"));
  assert.ok(leading && trailing, "both adjacent pairs have a completed pulse");
  assert.ok(trailing.contact_time_ns - trailing.contact_pulse.duration_s * 1e9 < leading.contact_time_ns,
    "both contacts carry force together");
  const originalTrailing = events(uniform.frames, "contact").find(hit => hit.agent_ids.includes("third"));
  assert.ok(originalTrailing);
  assert.ok(Math.abs(trailing.normal_impulse_ns - originalTrailing.normal_impulse_ns) > 1,
    "reducing only the trailing contact width changes its impulse");
});

test("G8 staged crush remains coupled during a three-car contact chain", { skip: !cli }, async t => {
  const { scene, patch } = threeCarCoupledFixture();
  const material = { ...CAMPBELL, load_drop: { compression_m: 0.35, retained_force_fraction: 0.4 } };
  const { run, frames } = await runScene(t, scene, { crash: coupledBlock(material), patch });
  assert.equal(run.status, 0, run.stderr);
  const rows = events(frames, "contact");
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.source, "campbell_coupled");
    assert.equal(row.contact_pulse.interrupted, false);
    assert.ok(row.contact_pulse.peak_compression_m > material.load_drop.compression_m);
    assert.ok(row.dissipated_energy_j > 0);
  }
  const onset = row => row.contact_time_ns - 1e9 * row.contact_pulse.duration_s;
  const overlap = frameRows(frames).filter(frame => frame.observation.time_ns > Math.max(...rows.map(onset)) &&
    frame.observation.time_ns < Math.min(...rows.map(row => row.contact_time_ns)));
  assert.ok(overlap.length >= 2);
  const momentum = ({ observation }) => observation.agents.reduce((sum, row) => sum + CAR.mass * row.velocity_mps[0], 0);
  for (const frame of overlap.slice(1)) close(momentum(frame), momentum(overlap[0]), "momentum during overlapping staged loading");
});

test("G8 a three-car chain keeps two overlapping compliant contacts", { skip: !cli }, async t => {
  const { scene, patch } = threeCarCoupledFixture();
  const { run, frames, stdout } = await runScene(t, scene, { crash: coupledBlock(), patch });
  const repeat = await runScene(t, scene, { crash: coupledBlock(), patch });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(repeat.run.status, 0, repeat.run.stderr);
  assert.equal(stdout, repeat.stdout);
  const contacts = events(frames, "contact");
  const rearEnd = contacts.find(row => row.agent_ids.includes("lead") && row.agent_ids.includes("rear"));
  const behind = contacts.find(row => row.agent_ids.includes("third") && row.agent_ids.includes("rear"));
  assert.ok(rearEnd && behind, JSON.stringify({
    contacts,
    third: [4, 28, 40, 43, 47, 60].map(tick => {
      const agent = agentAt(frames, tick, "third");
      return [tick, agent?.position_m, agent?.velocity_mps, agent?.wait_reason];
    }),
  }));
  for (const hit of [rearEnd, behind]) {
    assert.equal(hit.source, "campbell_coupled");
    assert.equal(hit.contact_pulse.interrupted, false);
    assert.ok(hit.normal_impulse_ns > 0 && hit.contact_pulse.peak_compression_m > 0);
  }
  const onset = hit => hit.contact_time_ns - 1e9 * hit.contact_pulse.duration_s;
  assert.ok(onset(rearEnd) < onset(behind));
  assert.ok(onset(behind) < rearEnd.contact_time_ns, "both edges carry force before the first pulse releases");
  const overlap = frameRows(frames).filter(frame => frame.observation.time_ns > onset(behind) &&
    frame.observation.time_ns < Math.min(rearEnd.contact_time_ns, behind.contact_time_ns));
  assert.ok(overlap.length >= 2, "measure momentum on two traffic frames while every vehicle is in the coupled component");
  const momentum = ({ observation }) => observation.agents
    .filter(row => ["lead", "rear", "third"].includes(row.id))
    .reduce((total, row) => total + CAR.mass * row.velocity_mps[0], 0);
  for (const frame of overlap.slice(1)) close(momentum(frame), momentum(overlap[0]), "three-car longitudinal momentum");
  assert.ok(!contacts.some(row => row.agent_ids.includes("third") && row.agent_ids.includes("lead")),
    "the middle vehicle cannot pass through either of its neighbors");
  const pair = await runScene(t, rearEndScene(62), { crash: coupledBlock(), patch });
  assert.equal(pair.run.status, 0, pair.run.stderr);
  const isolatedImpulse = events(pair.frames, "contact")[0].normal_impulse_ns;
  assert.ok(rearEnd.normal_impulse_ns > 1.05 * isolatedImpulse,
    `the incoming third car increases the original pair's impulse, got ${rearEnd.normal_impulse_ns} vs ${isolatedImpulse} N s`);

  const beforeBlock = overlap[0].observation.tick;
  const lead = agentAt(frames, beforeBlock, "lead");
  scene.actions[beforeBlock].physics = { objects: [{
    id: "block", kind: "debris", physics_state: "settled", position_m: [lead.position_m[0] + CAR.length / 2 + 0.35, 0, 0],
    yaw_rad: 0, length_m: 0.5, width_m: 0.5, height_m: 0.5,
  }] };
  const blocked = await runScene(t, scene, { crash: coupledBlock(), patch });
  assert.equal(blocked.run.status, 0, blocked.run.stderr);
  const blockedHits = events(blocked.frames, "contact");
  const blockHit = blockedHits.find(row => row.agent_ids.includes("block"));
  assert.ok(blockHit && !blockHit.contact_pulse);
  const interrupted = blockedHits.filter(row => row.contact_time_ns === blockHit.contact_time_ns);
  assert.equal(interrupted.filter(row => row.source === "campbell_coupled" && row.contact_pulse.interrupted).length, 2);
});

test("G8 an elastic coupled contact returns its stored energy without residual compression", { skip: !cli }, async t => {
  const material = { ...CAMPBELL, crush_stiffness_n_per_m: CAMPBELL.unloading_stiffness_n_per_m };
  const { run, frames } = await runScene(t, rearEndScene(60), { crash: coupledBlock(material, true) });
  assert.equal(run.status, 0, run.stderr);
  const hits = events(frames, "contact");
  assert.equal(hits.length, 1);
  const [hit] = hits;
  assert.equal(hit.contact_pulse.interrupted, false);
  assert.equal(hit.contact_pulse.residual_compression_m, 0);
  assert.equal(hit.contact_pulse.permanent_shortening_m, undefined);
  assert.equal(agentAt(frames, hit.tick, "rear").body_bounds_m, undefined);
  close(hit.normal_impulse_ns, CAR.mass * hit.closing_speed_mps, "elastic impulse", 1e-4);
  close(hit.dissipated_energy_j, 0, "elastic impact work", 1e-4);
  const duration = Math.PI * Math.sqrt(CAR.mass / (2 * material.unloading_stiffness_n_per_m));
  close(hit.contact_pulse.duration_s, duration, "zero force within the elastic release substep", 0.000005);
});

test("G8 the coupled mode retains a rigid handoff for a roadside obstruction", { skip: !cli }, async t => {
  const scene = rearEndScene(45);
  scene.actions[42].physics = { objects: [{
    id: "block", kind: "debris", physics_state: "settled", position_m: [125, 0, 0], yaw_rad: 0,
    length_m: 0.5, width_m: 0.5, height_m: 0.5,
  }] };
  const { run, frames } = await runScene(t, scene, { crash: coupledBlock() });
  assert.equal(run.status, 0, run.stderr);
  assertPulseInterruption(frames, "block", "object", "campbell_coupled");
});

test("G8 permanent deformation shortens the native envelope used by the next impact", { skip: !cli }, async t => {
  const probe = async permanent => {
    const scene = rearEndScene(60);
    const options = { crash: coupledBlock(CAMPBELL, permanent) };
    const initial = await runScene(t, scene, options);
    assert.equal(initial.run.status, 0, initial.run.stderr);
    const [pulse] = events(initial.frames, "contact");
    assert.equal(pulse.contact_pulse.interrupted, false);
    const rear = agentAt(initial.frames, pulse.tick, "rear");
    const lead = agentAt(initial.frames, pulse.tick, "lead");
    const onset = pulse.tick * 100_000_000;
    const gap = 0.05;
    const obstacleWidth = 0.1;
    scene.actions[pulse.tick].physics = {
      cleared: ["lead"],
      objects: [{
        id: "block", kind: "debris", physics_state: "settled", yaw_rad: 0,
        position_m: [rear.position_m[0] + CAR.length / 2 + gap + obstacleWidth / 2, 0, 0],
        length_m: obstacleWidth, width_m: 0.5, height_m: 0.4,
      }],
    };
    const repeated = await runScene(t, scene, options);
    assert.equal(repeated.run.status, 0, repeated.run.stderr);
    const hit = events(repeated.frames, "contact").find(row => row.agent_ids.includes("block"));
    assert.ok(hit && hit.agent_ids.includes("rear"));
    const after = agentAt(repeated.frames, hit.tick + 1, "rear");
    const lastTick = hit.tick - 1;
    const beforeHit = agentAt(repeated.frames, lastTick, "rear");
    const duration = (hit.contact_time_ns - lastTick * 100_000_000) / 1e9;
    const travelled = duration * (beforeHit.velocity_mps[0] + hit.closing_speed_mps) / 2;
    const face = beforeHit.body_bounds_m?.max[0] ?? CAR.length / 2;
    const remainingGap = rear.position_m[0] + CAR.length / 2 + gap - beforeHit.position_m[0] - face;
    return { pulse, lead, rear, after, delay: (hit.contact_time_ns - onset) / 1e9, travelled, remainingGap };
  };
  const nominal = await probe(false);
  const deformed = await probe(true);
  const pulse = deformed.pulse;
  close(pulse.normal_impulse_ns, nominal.pulse.normal_impulse_ns, "first impact impulse is unchanged by release geometry");
  close(pulse.contact_pulse.residual_compression_m,
    pulse.contact_pulse.permanent_shortening_m.reduce((a, b) => a + b, 0), "permanent interface travel");
  const front = pulse.contact_pulse.permanent_shortening_m[pulse.agent_ids.indexOf("rear")];
  const rear = pulse.contact_pulse.permanent_shortening_m[pulse.agent_ids.indexOf("lead")];
  assert.ok(front > 0 && rear > 0);
  close(deformed.rear.body_bounds_m.max[0], CAR.length / 2 - front, "front remains shortened");
  close(deformed.lead.body_bounds_m.min[0], -CAR.length / 2 + rear, "rear face retreats");
  assert.deepEqual(deformed.after.body_bounds_m, deformed.rear.body_bounds_m);
  assert.equal(nominal.after.body_bounds_m, undefined);
  assert.ok(deformed.delay > nominal.delay + 0.05, "the second collision starts later with the shortened front");
  close(nominal.travelled, nominal.remainingGap, "distance to the nominal front", 0.002);
  close(deformed.travelled, deformed.remainingGap, "distance to the deformed front", 0.002);
});

test("G8 the permanent outline respects each face's crush limit without truncating the compression measurement", { skip: !cli }, async t => {
  const scene = rearEndScene(60);
  scene.actions[1].arrivals[0] = arrival("rear", "main", 60, 28);
  const { run, frames } = await runScene(t, scene, {
    crash: crashPhysicsBlock({ compliantContact: CAMPBELL, permanentContactDeformation: true }),
    patch: ({ closed_loop }) => {
      closed_loop.diagnostic_only = true;
      closed_loop.admission = "field-replay-oracle-v1";
    },
  });
  assert.equal(run.status, 0, run.stderr);
  const hits = events(frames, "contact");
  assert.equal(hits.length, 1);
  const [hit] = hits;
  assert.equal(hit.source, "campbell");
  const frontDepth = hit.contact_pulse.permanent_shortening_m[hit.agent_ids.indexOf("rear")];
  const rearDepth = hit.contact_pulse.permanent_shortening_m[hit.agent_ids.indexOf("lead")];
  close(frontDepth, 0.9, "front limit");
  close(rearDepth, 0.8, "rear limit");
  assert.ok(hit.contact_pulse.residual_compression_m > frontDepth + rearDepth);
  close(agentAt(frames, hit.tick, "rear").body_bounds_m.max[0], CAR.length / 2 - frontDepth, "capped front");
  close(agentAt(frames, hit.tick, "lead").body_bounds_m.min[0], -CAR.length / 2 + rearDepth, "capped rear");
});

test("G8 moving contact keeps plastic deformation along the loaded part of a sliding face", { skip: !cli }, async t => {
  const scene = widthScalingFixture(0);
  for (const point of scene.map.lanes[1].centerline_m) point[1] = -0.43 + 0.18 * (point[0] - 60);
  const striker = scene.actions[0].arrivals.find(agent => agent.id === "striker");
  striker.entry_speed_mps = striker.desired_mps = 11;
  striker.width_m = 0.48;
  const crash = scene.manifest.closed_loop.crash_physics;
  Object.assign(crash, { compliant_contact_mode: "coupled", localized_contact_deformation: true, compliant_contact: {
    yield_force_n: 20_000, crush_stiffness_n_per_m: 110_000, unloading_stiffness_n_per_m: 480_000,
  } });
  const simulate = async (moving, coupled = true) => {
    const fixture = structuredClone(scene);
    const options = fixture.manifest.closed_loop.crash_physics;
    if (moving !== undefined) options.moving_contact_deformation = moving;
    if (!coupled) delete options.compliant_contact_mode;
    return runScene(t, fixture);
  };
  const control = await simulate(undefined), off = await simulate(false), active = await simulate(true);
  const invalid = await simulate(true, false);
  for (const test of [control, off, active]) assert.equal(test.run.status, 0, test.run.stderr);
  assert.deepEqual(frameRows(control.frames), frameRows(off.frames));
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /moving_contact_deformation requires coupled compliant_contact_mode/);
  const plastic = result => events(result.frames, "contact").find(row => row.contact_pulse?.permanent_shortening_m);
  const [fixed, moving] = [control, active].map(plastic);
  assert.ok(fixed && moving && moving.source === "campbell_coupled");
  assert.equal(moving.contact_time_ns, fixed.contact_time_ns);
  close(moving.normal_impulse_ns, fixed.normal_impulse_ns, "moving damage does not change the first contact impulse");
  close(moving.contact_pulse.residual_compression_m, fixed.contact_pulse.residual_compression_m, "material law remains identical");
  close(moving.contact_pulse.permanent_shortening_m.reduce((a, b) => a + b), moving.contact_pulse.residual_compression_m,
    "the current footprints share the material's total shortening");
  const victim = agentAt(active.frames, moving.tick, "target");
  assert.ok(victim.localized_crush_m?.rear?.profile_m?.length > 4, JSON.stringify(victim.localized_crush_m));
  assert.equal(agentAt(active.frames, moving.tick - 1, "target").localized_crush_m, undefined);
  const old = agentAt(control.frames, fixed.tick, "target");
  assert.notDeepEqual(victim.localized_crush_m.rear, old.localized_crush_m?.rear);
  assert.deepEqual(agentAt(active.frames, moving.tick + 3, "target").localized_crush_m, victim.localized_crush_m);
  const knots = victim.localized_crush_m.rear.profile_m;
  const peak = Math.max(...knots.map(([, depth]) => depth));
  assert.ok(Number.isFinite(peak) && peak > 0);
  t.diagnostic(`Moving imprint uses ${knots.length} stations, peak ${(peak * 1000).toFixed(2)} mm`);
});

test("G8 localized deformation gives the next obstacle different contact geometry across the vehicle face", { skip: !cli }, async t => {
  for (const mode of [undefined, "coupled"]) {
    const scene = widthScalingFixture(0.381);
    const crash = scene.manifest.closed_loop.crash_physics;
    crash.localized_contact_deformation = true;
    if (mode) crash.compliant_contact_mode = mode;
    // Put most of the shortening into the striker to separate the secondary contacts clearly.
    crash.permanent_contact_face_stiffness_n_per_m = { striker: { front: 80_000 }, target: { rear: 800_000 } };
    const initial = await runScene(t, scene);
    assert.equal(initial.run.status, 0, initial.run.stderr);
    const first = events(initial.frames, "contact").find(hit => hit.contact_pulse?.permanent_shortening_m);
    assert.ok(first && !first.contact_pulse.interrupted);
    const car = agentAt(initial.frames, first.tick, "striker");
    assert.equal(agentAt(initial.frames, first.tick - 1, car.id).localized_crush_m, undefined);
    const model = car.localized_crush_m.front;
    close(model.depth_m, first.contact_pulse.permanent_shortening_m[first.agent_ids.indexOf(car.id)], "physical imprint depth");
    close(car.body_bounds_m.max[0], car.length_m / 2, "the unhit edge retains the nominal envelope");
    close(model.lateral_m[0], -car.width_m / 2, "right end of crushed face");
    close(model.lateral_m[2], 0.519, "left end of full-depth crush");
    close(model.lateral_m[3], car.width_m / 2, "ramp reaches the unhit edge");
    const probe = async lateral => {
      const test = structuredClone(scene);
      const [x, y, z] = car.position_m;
      const distance = car.length_m / 2 + 0.08;
      const c = Math.cos(car.yaw_rad), s = Math.sin(car.yaw_rad);
      test.actions[first.tick].physics = { cleared: ["target"], objects: [{
        id: "probe", kind: "debris", physics_state: "settled",
        position_m: [x + c * distance - s * lateral, y + s * distance + c * lateral, z], yaw_rad: car.yaw_rad,
        length_m: 0.04, width_m: 0.04, height_m: 0.35,
      }] };
      const next = await runScene(t, test);
      assert.equal(next.run.status, 0, next.run.stderr);
      const hit = events(next.frames, "contact").find(row => row.agent_ids.includes("probe"));
      assert.ok(hit?.agent_ids.includes(car.id));
      assert.equal(hit.contact_pulse, undefined);
      assert.deepEqual(agentAt(next.frames, hit.tick - 1, car.id).localized_crush_m, car.localized_crush_m);
      return { hit, delay: (hit.contact_time_ns - first.tick * scene.manifest.step_ns) / 1e9 };
    };
    const floor = await probe(0), edge = await probe(0.885);
    close(floor.delay, 0.068895, "secondary contact with the floor of the imprint", 0.00005);
    close(edge.delay, 0.014706, "secondary contact near the lateral edge", 0.00005);
    assert.ok(Math.abs(floor.hit.normal_xy[1]) < 0.12);
    assert.ok(Math.abs(edge.hit.normal_xy[1]) > 0.7);
  }
  const scene = widthScalingFixture(0.381);
  const incomplete = await runScene(t, scene, { patch: ({ closed_loop }) => {
    closed_loop.crash_physics.permanent_contact_deformation = false;
    closed_loop.crash_physics.localized_contact_deformation = true;
  } });
  assert.notEqual(incomplete.run.status, 0);
  assert.match(incomplete.run.stderr, /localized_contact_deformation requires permanent_contact_deformation/);
});

test("G8 successive offset pulses stream two distinct imprints with a flat panel between them", { skip: !cli }, async t => {
  const duration = 130;
  const scene = twoLaneScenario({ length_m: 200, lane_width_m: 3.5, step_ns: 5_000_000, duration_ticks: duration });
  for (const point of scene.map.lanes[1].centerline_m) point[1] = -0.63;
  // Align the second approach with the ballasted target's heading after the first pulse.
  const angle = 0.0006996;
  scene.map.lanes.push({ ...scene.map.lanes[1], id: "right",
    centerline_m: [[0, 0.63 - 60 * angle, 0], [200, 0.63 + 140 * angle, 0]] });
  Object.assign(scene.manifest.closed_loop, { diagnostic_only: true, admission: "field-replay-oracle-v1" });
  const arrival = (id, lane, front, speed, width) => ({ id, type: "car", start_lane_id: lane, end_lane_id: lane,
    entry_front_s_m: front, desired_mps: 11, entry_speed_mps: speed, length_m: 4.63, width_m: width });
  scene.actions = Array.from({ length: duration }, (_, tick) => ({ target_tick: tick + 1,
    ...(tick === 0 ? { arrivals: [arrival("target", "main", 64.66, 0, 1.78), arrival("left", "adjacent", 60, 7, 0.24),
      arrival("right", "right", 56.8, 10, 0.24)] }
      : { accelerations: [{ agent_id: "target", acceleration_mps2: 0 }, { agent_id: "right", acceleration_mps2: 0 }] }),
  }));
  for (const mode of [undefined, "coupled"]) {
    const crash = crashPhysicsBlock({ compliantContactMode: mode, permanentContactDeformation: true,
      compliantContact: { yield_force_n: 18000, crush_stiffness_n_per_m: 30000, unloading_stiffness_n_per_m: 120000 } });
    crash.localized_contact_deformation = true;
    crash.compliant_contact_profiled_faces = true;
    crash.permanent_contact_face_stiffness_n_per_m = { left: { front: 400000 }, right: { front: 400000 }, target: { rear: 100000 } };
    crash.vehicle_specs.car.inertia = 30000;
    crash.vehicle_mass_kg = { target: 65000, left: 180, right: 180 };
    const result = await runScene(t, scene, { crash });
    assert.equal(result.run.status, 0, result.run.stderr);
    const pulses = events(result.frames, "contact").filter(hit => hit.contact_pulse?.permanent_shortening_m);
    assert.equal(pulses.length, 2);
    assert.ok(pulses[0].agent_ids.includes("left") && pulses[1].agent_ids.includes("right"));
    const first = agentAt(result.frames, pulses[0].tick, "target").localized_crush_m.rear;
    const final = agentAt(result.frames, pulses[1].tick, "target").localized_crush_m.rear.profile_m;
    assert.ok(first.depth_m > 0 && first.profile_m === undefined && Array.isArray(final));
    const secondDepth = pulses[1].contact_pulse.permanent_shortening_m[pulses[1].agent_ids.indexOf("target")];
    close(Math.max(...final.filter(([y]) => y < 0).map(([, depth]) => depth)), first.depth_m,
      "the second pulse preserves the previous depth");
    close(Math.max(...final.filter(([y]) => y > 0).map(([, depth]) => depth)), secondDepth, "new depth follows second pulse", 1e-6);
    const left = final.findLast(([y]) => y < 0), right = final.find(([y]) => y > 0);
    assert.equal(left[1], 0);
    assert.equal(right[1], 0);
    assert.deepEqual(agentAt(result.frames, duration, "target").localized_crush_m.rear.profile_m, final);
    t.diagnostic(`Rear imprints at ${(first.depth_m * 1000).toFixed(1)} and ${(secondDepth * 1000).toFixed(1)} mm with ${(right[0] - left[0]).toFixed(3)} m between ramps`);
  }
});

test("G8 spatial localized crush keeps the normal of the surviving upper nose", { skip: !cli }, async t => {
  for (const mode of [undefined, "coupled"]) {
    const scene = widthScalingFixture(0.381);
    const crash = scene.manifest.closed_loop.crash_physics;
    crash.localized_contact_deformation = true;
    if (mode) crash.compliant_contact_mode = mode;
    crash.permanent_contact_face_stiffness_n_per_m = { striker: { front: 80_000 }, target: { rear: 800_000 } };
    const corners = { corner_width_m: 0.2, corner_setback_m: 0.25 };
    crash.front_planform = { striker: { ...corners, spatial_hull: true, height_bands: [
      { ...corners, upper_height_m: 0.6 }, { ...corners, upper_height_m: 1.435, nose_setback_m: 0.5 },
    ] } };
    const initial = await runScene(t, scene);
    assert.equal(initial.run.status, 0, initial.run.stderr);
    const first = events(initial.frames, "contact").find(hit => hit.contact_pulse?.permanent_shortening_m);
    assert.ok(first && !first.contact_pulse.interrupted);
    const car = agentAt(initial.frames, first.tick, "striker");
    assert.ok(car.localized_crush_m.front.depth_m > 0.39);
    const probe = async z => {
      const nextScene = structuredClone(scene);
      const [x, y] = car.position_m;
      const distance = car.length_m / 2 + 0.10;
      const c = Math.cos(car.yaw_rad), s = Math.sin(car.yaw_rad);
      nextScene.actions[first.tick].physics = { cleared: ["target"], objects: [{
        id: "probe", kind: "debris", physics_state: "settled", position_m: [x + c * distance, y + s * distance, z],
        yaw_rad: car.yaw_rad, length_m: 0.04, width_m: 0.04, height_m: 0.02,
      }] };
      const result = await runScene(t, nextScene);
      assert.equal(result.run.status, 0, result.run.stderr);
      const hit = events(result.frames, "contact").find(row => row.agent_ids.includes("probe"));
      assert.ok(hit?.agent_ids.includes(car.id));
      assert.equal(hit.source, "spatial_box");
      assert.ok(hit.normal_impulse_ns > 0);
      close(Math.hypot(...hit.normal_xyz), 1, "unit world contact normal");
      return { hit, delay: (hit.contact_time_ns - first.tick * scene.manifest.step_ns) / 1e9 };
    };
    const lower = await probe(0.3), upper = await probe(1.405);
    close(lower.delay, 0.062818, "lower probe meets the localized face", 0.00001);
    close(upper.delay, 0.074154, "upper probe meets the retained slope", 0.00001);
    close(lower.hit.normal_xyz[2], 0, "new crush cap is vertical");
    const slope = 0.5 / (1.435 - 0.6);
    close(upper.hit.normal_xyz[2], slope / Math.hypot(1, slope), "upper witness retains the authored slope");
    close(upper.hit.position_m[2], 1.405, "upper witness is on the obstacle lower edge", 0.000002);
  }
});

test("G8 measured face stiffness allocates 8550 residual crush without altering the native contact pulse", { skip: !cli }, async t => {
  const generic = await runScene(t, nhtsa8550WorldScene());
  const calibrated = await runScene(t, nhtsa8550WorldScene(true));
  for (const result of [generic, calibrated]) assert.equal(result.run.status, 0, result.run.stderr);
  const baseline = nhtsa8550WorldShortening(generic.frames);
  const measured = nhtsa8550WorldShortening(calibrated.frames);
  assert.equal(measured.contacts, baseline.contacts);
  close(measured.closing_speed_mps, baseline.closing_speed_mps, "unchanged closing speed");
  close(measured.normal_impulse_ns, baseline.normal_impulse_ns, "unchanged contact impulse");
  close(measured.duration_s, baseline.duration_s, "unchanged pulse duration");
  close(measured.residual_compression_m, baseline.residual_compression_m, "unchanged total permanent compression");
  assert.deepEqual(measured.loading, baseline.loading);
  close(measured.loading.incoming_normal_energy_j, measured.loading.loading_work_to_peak_j, "normal energy is loading work");
  assert.ok(measured.loading.incoming_normal_energy_j > measured.loading.work_at_load_drop_j);
  assert.ok(measured.loading.effective_normal_mass_kg > 0);
  const { striker, target } = measured.by_vehicle;
  close(striker.permanent_m + target.permanent_m, measured.residual_compression_m, "allocated compression");
  close(striker.permanent_m / target.permanent_m, striker.measured_m / target.measured_m, "measured split ratio");
  for (const role of ["striker", "target"]) {
    const result = measured.by_vehicle[role];
    close(result.outline_m, result.permanent_m, `deformed ${role} outline`);
    assert.ok(Math.abs(result.permanent_minus_measured_m) < Math.abs(baseline.by_vehicle[role].permanent_minus_measured_m));
  }
  const invalid = await runScene(t, nhtsa8550WorldScene(true), { patch: ({ closed_loop }) => {
    closed_loop.crash_physics.permanent_contact_deformation = false;
  } });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /permanent_contact_face_stiffness_n_per_m requires permanent_contact_deformation/);
});

const FRONT_CORNERS = { corner_width_m: 0.36, corner_setback_m: 0.48 };
const FRONT_HEIGHTS = { ...FRONT_CORNERS, height_bands: [
  { ...FRONT_CORNERS, upper_height_m: 0.60 },
  { corner_width_m: 0.54, corner_setback_m: 0.43, upper_height_m: 1.15, nose_setback_m: 0.25 },
] };
const RECESS = { inner_half_width_m: 0.18, mouth_half_width_m: 0.45, depth_m: 0.22 };
const RECESSED_FRONT = { ...FRONT_CORNERS, height_bands: [
  { ...FRONT_CORNERS, upper_height_m: 0.60, center_recess: RECESS },
] };

test("G8 native front corners delay off-center contacts and turn their normals", { skip: !cli }, async t => {
  const impact = async (y, rounded) => {
    const scene = poleScene({ duration: 18 });
    const target = scene.actions[3].physics.objects[0];
    target.position_m[1] = y;
    target.length_m = target.width_m = 0.04;
    const frontPlanform = rounded ? { striker: FRONT_CORNERS } : undefined;
    const { run, frames } = await runScene(t, scene, { crash: crashPhysicsBlock({ frontPlanform }) });
    assert.equal(run.status, 0, run.stderr);
    const hit = events(frames, "contact").find(row => row.agent_ids.includes(target.id));
    assert.ok(hit && hit.normal_impulse_ns > 0);
    const sign = hit.agent_ids[0] === "striker" ? 1 : -1;
    return { time: hit.contact_time_ns, normal: hit.normal_xy.map(value => value === 0 ? 0 : sign * value), impulse: hit.normal_impulse_ns };
  };
  const rectangular = await impact(0.82, false);
  const left = await impact(0.82, true);
  const right = await impact(-0.82, true);
  const baseline = await impact(0, false);
  const centered = await impact(0, true);
  const delay = (left.time - rectangular.time) / 1e6;
  assert.ok(delay > 8 && delay < 18, `grazing contact should be delayed, observed ${delay} ms`);
  close(rectangular.normal[0], 1, "flat reference normal");
  assert.ok(left.normal[0] > 0.4 && left.normal[1] > 0.4, JSON.stringify(left));
  assert.equal(right.time, left.time);
  close(right.normal[0], left.normal[0], "reflected longitudinal normal");
  close(right.normal[1], -left.normal[1], "reflected lateral normal");
  close(right.impulse, left.impulse, "reflected impulse");
  assert.deepEqual(centered, baseline);

  const scene = poleScene({ duration: 18 });
  const target = scene.actions[3].physics.objects[0];
  target.position_m[1] = 0.82;
  target.length_m = target.width_m = 0.04;
  const stepNs = DT * 1e9;
  const cutoff = Math.ceil((rectangular.time + 5e6) / stepNs);
  target.position_m[0] += (cutoff * stepNs - 5e6 - rectangular.time) / 1e9 * 15;
  scene.actions[cutoff].physics = { cleared_objects: [target.id] };
  const flatCut = await runScene(t, scene, { crash: true });
  const roundedCut = await runScene(t, scene, { crash: crashPhysicsBlock({ frontPlanform: { striker: FRONT_CORNERS } }) });
  for (const result of [flatCut, roundedCut]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.ok(events(flatCut.frames, "contact").find(row => row.agent_ids.includes(target.id)), "the flat corner hits before clearance");
  assert.equal(events(roundedCut.frames, "contact").length, 0);
  const stillGuided = agentAt(roundedCut.frames, cutoff + 2, "striker");
  assert.ok(stillGuided && stillGuided.physics_state === undefined, "a nominal corner overlap must not trigger a physics takeover");
  t.diagnostic(`Rounded corner contact delayed ${delay.toFixed(2)} ms, normal ${left.normal.map(x => x.toFixed(3))}`);
});

test("G8 front height bands select the bumper or recessed fascia at the obstacle elevation", { skip: !cli }, async t => {
  const impact = async (height, sideways = 0, extent = 0.12) => {
    const scene = poleScene({ duration: 18 });
    const target = scene.actions[3].physics.objects[0];
    target.position_m[1] = sideways;
    target.position_m[2] = height;
    target.height_m = extent;
    target.length_m = target.width_m = 0.04;
    const crash = crashPhysicsBlock({ frontPlanform: { striker: FRONT_HEIGHTS } });
    const result = await runScene(t, scene, { crash });
    assert.equal(result.run.status, 0, result.run.stderr);
    const hit = events(result.frames, "contact").find(row => row.agent_ids.includes(target.id));
    assert.ok(hit && hit.normal_impulse_ns > 0);
    const sign = hit.agent_ids[0] === "striker" ? 1 : -1;
    return { time: hit.contact_time_ns, normal: hit.normal_xy.map(value => value === 0 ? 0 : sign * value),
      z: hit.position_m[2], speed: hit.closing_speed_mps };
  };
  const bumper = await impact(0.24);
  const fascia = await impact(0.88);
  const delayed = (fascia.time - bumper.time) / 1e9;
  assert.ok(delayed >= 0.25 / bumper.speed && delayed <= 0.25 / fascia.speed,
    "the 25 cm setback delays contact by the travel time at the measured approach speeds");
  close(fascia.z, 0.94, "fascia witness reaches the high obstacle");
  close(bumper.z, 0.30, "bumper witness reaches the low obstacle");
  assert.deepEqual(bumper.normal, fascia.normal);
  const across = await impact(0.55);
  assert.equal(across.time, bumper.time);
  close(across.z, 0.575, "straddling obstacle first touches the bumper band");
  const left = await impact(0.88, 0.80);
  const right = await impact(0.88, -0.80);
  assert.ok(left.time > fascia.time);
  assert.equal(right.time, left.time);
  close(left.normal[0], right.normal[0], "mirrored fascia longitudinal normal");
  close(left.normal[1], -right.normal[1], "mirrored fascia lateral normal");
  assert.ok(left.normal[1] > 0.4);

  const scene = poleScene({ duration: 18 });
  const target = scene.actions[3].physics.objects[0];
  target.position_m[2] = 0.88;
  target.length_m = target.width_m = 0.04;
  target.height_m = 0.12;
  const stepNs = DT * 1e9;
  const cutoff = Math.ceil((bumper.time + 5e6) / stepNs);
  target.position_m[0] += (cutoff * stepNs - 5e6 - bumper.time) / 1e9 * 15;
  scene.actions[cutoff].physics = { cleared_objects: [target.id] };
  const extruded = await runScene(t, scene, { crash: crashPhysicsBlock({ frontPlanform: { striker: FRONT_CORNERS } }) });
  const profiled = await runScene(t, scene, { crash: crashPhysicsBlock({ frontPlanform: { striker: FRONT_HEIGHTS } }) });
  for (const result of [extruded, profiled]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.ok(events(extruded.frames, "contact").some(row => row.agent_ids.includes(target.id)));
  assert.equal(events(profiled.frames, "contact").length, 0);
  assert.equal(agentAt(profiled.frames, cutoff + 2, "striker").physics_state, undefined,
    "a bumper touching only the nominal projection of the upper obstacle must not take over the traffic vehicle");
  t.diagnostic(`Centered fascia contact delayed ${((fascia.time - bumper.time) / 1e6).toFixed(3)} ms, witness heights ${bumper.z.toFixed(3)} and ${fascia.z.toFixed(3)} m`);
});

test("G8 the recessed bumper preserves clearance and combines its two shoulder contacts", { skip: !cli }, async t => {
  const sceneAt = (y, width) => {
    const scene = poleScene({ duration: 18 });
    const target = scene.actions[3].physics.objects[0];
    Object.assign(target, { kind: "obstacle", position_m: [target.position_m[0], y, 0.24],
      length_m: 0.04, width_m: width, height_m: 0.12 });
    return { scene, target };
  };
  const impact = async (y, width, front) => {
    const { scene, target } = sceneAt(y, width);
    const { run, frames } = await runScene(t, scene, { crash: crashPhysicsBlock({ frontPlanform: { striker: front } }) });
    assert.equal(run.status, 0, run.stderr);
    const hit = events(frames, "contact").find(row => row.agent_ids.includes(target.id));
    assert.ok(hit?.normal_impulse_ns > 0);
    return hit;
  };
  const flat = await impact(0, 0.04, FRONT_CORNERS);
  const center = await impact(0, 0.04, RECESSED_FRONT);
  const delta = (center.contact_time_ns - flat.contact_time_ns) / 1e9;
  assert.ok(delta >= 0.22 / flat.closing_speed_mps - 1e-6 && delta <= 0.22 / center.closing_speed_mps + 1e-6);
  const left = await impact(0.31, 0.04, RECESSED_FRONT);
  const right = await impact(-0.31, 0.04, RECESSED_FRONT);
  assert.equal(left.contact_time_ns, right.contact_time_ns);
  close(left.normal_xy[1], -right.normal_xy[1], "mirrored recess normals");
  const wide = await impact(0, 1, RECESSED_FRONT);
  close(wide.position_m[1], 0, "two shoulder patches have a centered impulse");
  assert.equal(wide.contact_time_ns, flat.contact_time_ns);

  const { scene, target } = sceneAt(0, 0.04);
  const stepNs = DT * 1e9;
  const cutoff = Math.ceil((flat.contact_time_ns + 5e6) / stepNs);
  target.position_m[0] += (cutoff * stepNs - 5e6 - flat.contact_time_ns) / 1e9 * 15;
  scene.actions[cutoff].physics = { cleared_objects: [target.id] };
  const control = await runScene(t, scene, { crash: crashPhysicsBlock({ frontPlanform: { striker: FRONT_CORNERS } }) });
  const recessed = await runScene(t, scene, { crash: crashPhysicsBlock({ frontPlanform: { striker: RECESSED_FRONT } }) });
  for (const result of [control, recessed]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.ok(events(control.frames, "contact").some(row => row.agent_ids.includes(target.id)));
  assert.equal(events(recessed.frames, "contact").length, 0);
  assert.equal(agentAt(recessed.frames, cutoff + 2, "striker").physics_state, undefined);
  t.diagnostic(`Narrow central obstacle travels ${(delta * 1000).toFixed(3)} ms farther in the recess before contact`);
});

test("G8 a recessed front uses rigid contact when a two-car Campbell material is configured", { skip: !cli }, async t => {
  const fullHeight = { ...FRONT_CORNERS, height_bands: [{ ...FRONT_CORNERS, upper_height_m: CAR.height, center_recess: RECESS }] };
  for (const mode of [undefined, "coupled"]) {
    const result = await runScene(t, rearEndScene(60), { crash: crashPhysicsBlock({
      frontPlanform: { rear: fullHeight }, compliantContact: CAMPBELL, compliantContactMode: mode,
    }) });
    assert.equal(result.run.status, 0, result.run.stderr);
    const first = events(result.frames, "contact").find(row => row.agent_ids.includes("rear"));
    assert.ok(first?.normal_impulse_ns > 0);
    assert.equal(first.contact_pulse, undefined);
    close(first.position_m[1], 0, "wide rear-end contact is centered");
  }
});

test("G8 profiled Campbell contact loads a single recess floor and keeps a wide shoulder strike rigid", { skip: !cli }, async t => {
  const face = { ...FRONT_CORNERS, height_bands: [{ ...FRONT_CORNERS, upper_height_m: CAR.height,
    center_recess: { inner_half_width_m: 0.44, mouth_half_width_m: 0.50, depth_m: 0.22 } }] };
  for (const mode of [undefined, "coupled"]) {
    const run = async (width, enabled, recessed) => {
      const scene = widthScalingFixture(0);
      const target = scene.actions[0].arrivals.find(agent => agent.id === "target");
      target.width_m = width;
      const crash = scene.manifest.closed_loop.crash_physics;
      if (mode) crash.compliant_contact_mode = mode;
      if (recessed) crash.front_planform = { striker: face };
      if (enabled !== undefined) crash.compliant_contact_profiled_faces = enabled;
      const { run, frames } = await runScene(t, scene);
      assert.equal(run.status, 0, run.stderr);
      const [hit, ...additional] = events(frames, "contact");
      assert.ok(hit?.normal_impulse_ns > 0);
      assert.equal(additional.length, 0);
      return { hit, frames };
    };
    const flat = await run(0.24, true, false);
    const narrow = await run(0.24, true, true);
    const legacy = await run(0.24, undefined, true);
    const wide = await run(1.8, true, true);
    const wideLegacy = await run(1.8, undefined, true);
    assert.equal(narrow.hit.source, mode ? "campbell_coupled" : "campbell");
    assert.equal(narrow.hit.contact_pulse.interrupted, false);
    close(narrow.hit.contact_pulse.duration_s, 0.18829, "duration on the isolated planar face", 0.00002);
    const onset = hit => hit.contact_time_ns / 1e9 - hit.contact_pulse.duration_s;
    close(onset(narrow.hit) - onset(flat.hit), 0.014057, "recess delays the start of the pulse", 0.00003);
    close(onset(narrow.hit), legacy.hit.contact_time_ns / 1e9, "finite and rigid models use the same first contact", 0.000002);
    assert.equal(legacy.hit.contact_pulse, undefined);
    assert.equal(wide.hit.contact_pulse, undefined);
    assert.deepEqual(wide.hit, wideLegacy.hit);
    const observed = agentAt(narrow.frames, narrow.hit.tick, "striker").crush_contact_spans_m.front;
    close(observed[0], -0.12, "right edge of the supported strip");
    close(observed[1], 0.12, "left edge of the supported strip");
  }
  const scene = widthScalingFixture(0);
  const result = await runScene(t, scene, { patch: ({ closed_loop }) => {
    delete closed_loop.crash_physics.compliant_contact;
    closed_loop.crash_physics.compliant_contact_profiled_faces = true;
  } });
  assert.notEqual(result.run.status, 0);
  assert.match(result.run.stderr, /compliant_contact_profiled_faces requires compliant_contact/);
});

test("G8 a lateral recess offset places the compliant pulse on the authored side", { skip: !cli }, async t => {
  for (const offset of [-0.35, 0.35]) {
    const run = async (laneOffset, enabled) => {
      const scene = widthScalingFixture(laneOffset);
      scene.actions[0].arrivals.find(agent => agent.id === "target").width_m = 0.10;
      const crash = scene.manifest.closed_loop.crash_physics;
      crash.compliant_contact_profiled_faces = enabled;
      crash.front_planform = { striker: { ...FRONT_CORNERS, height_bands: [{
        ...FRONT_CORNERS, upper_height_m: CAR.height,
        center_recess: { inner_half_width_m: 0.10, mouth_half_width_m: 0.16, depth_m: 0.22, lateral_offset_m: offset },
      }] } };
      const result = await runScene(t, scene);
      assert.equal(result.run.status, 0, result.run.stderr);
      const [hit] = events(result.frames, "contact");
      assert.ok(hit?.normal_impulse_ns > 0);
      return { hit, frames: result.frames };
    };
    const aligned = await run(-offset, true);
    const rigid = await run(-offset, false);
    const centerline = await run(0, false);
    assert.equal(aligned.hit.source, "campbell");
    assert.equal(aligned.hit.contact_pulse.interrupted, true);
    assert.ok(aligned.hit.contact_pulse.duration_s > 0.02);
    const [, followUp] = events(aligned.frames, "contact");
    assert.equal(followUp.contact_time_ns, aligned.hit.contact_time_ns);
    assert.equal(followUp.contact_pulse, undefined);
    const onset = aligned.hit.contact_time_ns / 1e9 - aligned.hit.contact_pulse.duration_s;
    close(onset, rigid.hit.contact_time_ns / 1e9, "rigid and finite contact enter the same offset floor", 0.000002);
    close(onset - centerline.hit.contact_time_ns / 1e9, 0.014057, "the offset floor retains its authored depth", 0.00003);
    const span = agentAt(aligned.frames, aligned.hit.tick, "striker").crush_contact_spans_m.front;
    close(span[0], offset - 0.05, "right edge of the offset load");
    close(span[1], offset + 0.05, "left edge of the offset load");
    t.diagnostic(`${offset.toFixed(2)} m: ${((onset - centerline.hit.contact_time_ns / 1e9) * 1000).toFixed(3)} ms later, ${(aligned.hit.contact_pulse.duration_s * 1000).toFixed(3)} ms pulse`);
  }
});

test("G8 the continuous front exposes a sloped surface and spatial impact normal", { skip: !cli }, async t => {
  const front = { ...FRONT_CORNERS, spatial_hull: true, height_bands: [
    { ...FRONT_CORNERS, upper_height_m: 0.60 },
    { ...FRONT_CORNERS, upper_height_m: 1.10, nose_setback_m: 0.25 },
  ] };
  const impact = async (height, spatialHull) => {
    const scene = poleScene({ duration: 18 });
    const target = scene.actions[3].physics.objects[0];
    target.kind = "obstacle";
    target.position_m[2] = height;
    target.height_m = 0.10;
    target.length_m = target.width_m = 0.04;
    const crash = crashPhysicsBlock({ frontPlanform: { striker: { ...front, spatial_hull: spatialHull } } });
    const result = await runScene(t, scene, { crash });
    assert.equal(result.run.status, 0, result.run.stderr);
    const hit = events(result.frames, "contact").find(row => row.agent_ids.includes(target.id));
    assert.ok(hit && hit.normal_impulse_ns > 0);
    const sign = hit.agent_ids[0] === "striker" ? 1 : -1;
    return { hit, normal: hit.normal_xyz?.map(value => sign * value) };
  };
  const low = await impact(0.24, true);
  const high = await impact(0.88, true);
  const higher = await impact(0.99, true);
  const stepped = await impact(0.88, false);
  assert.equal(high.hit.source, "spatial_box");
  assert.ok(high.hit.contact_time_ns > low.hit.contact_time_ns);
  assert.ok(higher.hit.contact_time_ns > high.hit.contact_time_ns);
  assert.ok(high.hit.contact_time_ns < stepped.hit.contact_time_ns);
  const slope = 0.25 / (CAR.height - 0.60);
  const norm = Math.hypot(1, slope);
  close(high.normal[0], 1 / norm, "sloped fascia forward normal", 1e-6);
  close(high.normal[2], slope / norm, "sloped fascia vertical normal", 1e-6);
  close(higher.normal[2], high.normal[2], "two heights share the sloped face");
  close(high.hit.position_m[2], 0.88, "high obstacle first touches at its lower edge", 1e-6);
  close(stepped.hit.position_m[2], 0.93, "the stepped model witnesses the middle of the overlap");
  t.diagnostic(`Sloped front normal z ${high.normal[2].toFixed(4)} at ${high.hit.position_m[2].toFixed(3)} m, first hit ${((stepped.hit.contact_time_ns - high.hit.contact_time_ns) / 1e6).toFixed(3)} ms before the stepped profile`);
});

test("G8 an inclined front streams the full normal of an upright Campbell pulse", { skip: !cli }, async t => {
  const duration = 60;
  const speed = 8, shoulder = 0.6, upperSetback = 0.5, elevation = 0.94;
  const scene = twoLaneScenario({ length_m: 200, lane_width_m: 3.5, step_ns: 5_000_000, duration_ticks: duration });
  Object.assign(scene.manifest.closed_loop, { diagnostic_only: true, admission: "field-replay-oracle-v1" });
  for (const point of scene.map.lanes[1].centerline_m) {
    point[1] = 0;
    point[2] = elevation;
  }
  scene.actions = Array.from({ length: duration }, (_, tick) => ({ target_tick: tick + 1,
    ...(tick === 0 ? { arrivals: [arrival("striker", "main", 60, speed),
      { ...arrival("target", "adjacent", 60 + CAR.length + 0.15, 0, speed), length_m: CAR.length, width_m: 0.26, height_m: 0.18 }] }
      : { accelerations: [{ agent_id: "striker", acceleration_mps2: 0 }, { agent_id: "target", acceleration_mps2: 0 }] }),
  }));
  const corners = { corner_width_m: 0.24, corner_setback_m: 0.30 };
  const front = { ...corners, spatial_hull: true, height_bands: [
    { ...corners, upper_height_m: shoulder }, { ...corners, upper_height_m: CAR.height, nose_setback_m: upperSetback },
  ] };
  const material = { yield_force_n: 30_000, crush_stiffness_n_per_m: 850_000, unloading_stiffness_n_per_m: 950_000 };
  const impact = async (mode, enabled, width = 0.26) => {
    const fixture = structuredClone(scene);
    fixture.actions[0].arrivals[1].width_m = width;
    const crash = crashPhysicsBlock({ frontPlanform: { striker: front }, compliantContact: material, compliantContactMode: mode,
      permanentContactDeformation: true });
    crash.localized_contact_deformation = true;
    if (enabled) crash.compliant_contact_profiled_faces = true;
    const result = await runScene(t, fixture, { crash });
    assert.equal(result.run.status, 0, result.run.stderr);
    const hits = events(result.frames, "contact").filter(hit => hit.agent_ids.includes("target"));
    assert.ok(hits.length, JSON.stringify(frameRows(result.frames).at(-1)?.observation.agents));
    return { hits, frames: result.frames };
  };
  const { hits: [rigid] } = await impact(undefined, false);
  assert.equal(rigid.source, "spatial_box");
  assert.equal(rigid.contact_pulse, undefined);
  const slope = upperSetback / (CAR.height - shoulder);
  const nx = 1 / Math.hypot(1, slope), nz = nx * slope;
  for (const mode of [undefined, "coupled"]) {
    const { hits: [hit, ...additional], frames } = await impact(mode, true);
    assert.equal(additional.length, 0);
    assert.equal(hit.source, mode ? "campbell_coupled" : "campbell");
    assert.equal(hit.contact_pulse.interrupted, false);
    const sign = hit.agent_ids[0] === "striker" ? 1 : -1;
    close(sign * hit.normal_xyz[0], nx, "forward component of the unit normal", 1e-6);
    close(sign * hit.normal_xyz[1], 0, "no sideways component on the centerline", 1e-6);
    close(sign * hit.normal_xyz[2], nz, "vertical component of the unit normal", 1e-6);
    close(hit.contact_time_ns / 1e9 - hit.contact_pulse.duration_s, rigid.contact_time_ns / 1e9, "same first contact", 2e-6);
    close(hit.contact_pulse.duration_s, 0.09703, "pulse duration", 8e-6);
    close(hit.normal_impulse_ns, 11574.97, "projected-mass impulse", 0.12);
    const shortening = hit.contact_pulse.permanent_shortening_m[hit.agent_ids.indexOf("striker")];
    const striker = agentAt(frames, duration, "striker");
    const dent = striker.localized_crush_m.front;
    assert.ok(shortening > 0);
    close(dent.depth_m * nx, shortening, "normal shortening projects onto the longitudinal body axis", 1e-6);
    close(striker.crush_contact_spans_m.front[0], -0.13, "right edge of the spatial witness", 1e-6);
    close(striker.crush_contact_spans_m.front[1], 0.13, "left edge of the spatial witness", 1e-6);
    const { detail } = describeEvent(hit);
    assert.match(detail, /接觸 97\.0 ms/);
    assert.match(detail, /垂向法向衝量 5\.93 kN·s/);
    const { hits: [wide] } = await impact(mode, true, 1.56);
    assert.equal(wide.source, "spatial_box");
    assert.equal(wide.contact_pulse, undefined);
  }
});

test("G8 a coupled spatial pulse moves the suspension while the sloped face is still loading", { skip: !cli }, async t => {
  const duration = 60, step = 5_000_000;
  const corners = { corner_width_m: 0.24, corner_setback_m: 0.30 };
  const material = { yield_force_n: 30_000, crush_stiffness_n_per_m: 850_000, unloading_stiffness_n_per_m: 950_000 };
  const sample = async (lateral, enabled) => {
    const scene = twoLaneScenario({ length_m: 200, lane_width_m: 3.5, step_ns: step, duration_ticks: duration });
    Object.assign(scene.manifest.closed_loop, { diagnostic_only: true, admission: "field-replay-oracle-v1" });
    scene.map.lanes[1].centerline_m = [[0, lateral, 0.94], [200, lateral, 0.94]];
    scene.actions = Array.from({ length: duration }, (_, tick) => ({ target_tick: tick + 1,
      ...(tick === 0 ? { arrivals: [arrival("striker", "main", 60, 8), {
        ...arrival("target", "adjacent", 60 + CAR.length + 0.15, 0, 8), length_m: CAR.length, width_m: 0.18, height_m: 0.18,
      }] } : { accelerations: [{ agent_id: "striker", acceleration_mps2: 0 }, { agent_id: "target", acceleration_mps2: 0 }] }),
    }));
    const crash = crashPhysicsBlock({ frontPlanform: { striker: { ...corners, spatial_hull: true, height_bands: [
      { ...corners, upper_height_m: 0.6 }, { ...corners, upper_height_m: CAR.height, nose_setback_m: 0.5 },
    ] } }, compliantContact: material, compliantContactMode: "coupled" });
    crash.guardrail_vehicle_geometry = { striker: { ...railProbeGeometry(0.225), chassis_front_planform: true } };
    if (enabled) crash.compliant_contact_profiled_faces = true;
    const result = await runScene(t, scene, { crash });
    assert.equal(result.run.status, 0, result.run.stderr);
    const hits = events(result.frames, "contact").filter(hit => hit.agent_ids.includes("target"));
    assert.ok(hits.length, JSON.stringify(frameRows(result.frames).at(-1)?.observation.agents));
    return { hits, frames: result.frames };
  };
  const rigid = await sample(0.16, false);
  assert.equal(rigid.hits[0].source, "spatial_box");
  const loaded = [];
  for (const side of [1, -1]) {
    const { hits, frames } = await sample(0.16 * side, true);
    const [hit] = hits;
    assert.equal(hits.length, 1, JSON.stringify(hits));
    assert.equal(hit.source, "campbell_coupled");
    assert.equal(hit.contact_pulse.interrupted, false, JSON.stringify(hit));
    const onset = hit.contact_time_ns - hit.contact_pulse.duration_s * 1e9;
    close(onset, rigid.hits[0].contact_time_ns, "sprung rigid and coupled models agree on onset", 3_000);
    assert.ok(hit.contact_pulse.duration_s > 0.05);
    const early = agentAt(frames, Math.floor((onset + 30_000_000) / step), "striker");
    assert.ok(early.suspension_heave_m < -0.005 && early.pitch_rad < -0.004 && side * early.roll_rad < -0.002, JSON.stringify(early));
    assert.ok(Math.abs(hit.normal_xyz[2]) > 0.3);
    loaded.push({ hit, early });
  }
  const [left, right] = loaded;
  close(left.hit.contact_pulse.duration_s, right.hit.contact_pulse.duration_s, "mirrored suspension pulse duration", 2e-6);
  close(left.early.pitch_rad, right.early.pitch_rad, "mirrored pitch at the same tick", 1e-7);
  close(left.early.roll_rad, -right.early.roll_rad, "opposite roll at the same tick", 1e-7);
  close(left.early.suspension_heave_m, right.early.suspension_heave_m, "mirrored heave at the same tick", 1e-7);
  t.diagnostic(`Sprung load ${(left.hit.contact_pulse.duration_s * 1000).toFixed(3)} ms; heave while loading ${(left.early.suspension_heave_m * 1000).toFixed(2)} mm`);
});

test("G8 a second compliant pulse can span the spatial seams of a previously crushed vehicle", { skip: !cli }, async t => {
  const duration = 155, step = 5_000_000;
  const scene = twoLaneScenario({ length_m: 200, lane_width_m: 3.5, step_ns: step, duration_ticks: duration });
  Object.assign(scene.manifest.closed_loop, { diagnostic_only: true, admission: "field-replay-oracle-v1" });
  scene.map.lanes[1].centerline_m = [[0, 0, 0], [200, 0, 0]];
  scene.map.lanes.push({ ...scene.map.lanes[1], id: "raised", centerline_m: [[0, 0, 1.02], [200, 0, 1.02]] });
  const target = (id, lane, gap, width, height) => ({ ...arrival(id, lane, 60 + CAR.length + gap, 0, 8),
    length_m: CAR.length, width_m: width, height_m: height });
  scene.actions = Array.from({ length: duration }, (_, tick) => ({ target_tick: tick + 1,
    ...(tick === 0 ? { arrivals: [arrival("striker", "main", 60, 8),
      target("lower", "adjacent", 0.13, 0.6, 0.35), target("upper", "raised", 1.65, 0.72, 0.18)] }
      : { accelerations: [{ agent_id: "striker", acceleration_mps2: 0 }, { agent_id: "lower", acceleration_mps2: 0 },
        { agent_id: "upper", acceleration_mps2: 0 }] }),
  }));
  const corners = { corner_width_m: 0.24, corner_setback_m: 0.30 };
  const front = { ...corners, spatial_hull: true, height_bands: [
    { ...corners, upper_height_m: 0.6 }, { ...corners, upper_height_m: CAR.height, nose_setback_m: 0.5 },
  ] };
  for (const mode of [undefined, "coupled"]) {
    const run = async (enabled, heightLocal = false, moving = false) => {
      const crash = crashPhysicsBlock({ frontPlanform: { striker: front }, compliantContact: CAMPBELL,
        compliantContactMode: mode, permanentContactDeformation: true });
      crash.localized_contact_deformation = true;
      crash.vehicle_mass_kg = { lower: 280 };
      if (enabled) crash.compliant_contact_profiled_faces = true;
      if (heightLocal) crash.height_local_contact_deformation = true;
      if (moving) crash.moving_contact_deformation = true;
      const result = await runScene(t, scene, { crash });
      assert.equal(result.run.status, 0, result.run.stderr);
      const records = events(result.frames, "contact");
      const low = records.find(hit => hit.agent_ids.includes("striker") && hit.agent_ids.includes("lower"));
      const high = records.find(hit => hit.agent_ids.includes("striker") && hit.agent_ids.includes("upper"));
      assert.ok(low?.contact_pulse && high, JSON.stringify(records));
      assert.ok(high.tick > low.tick);
      const striker = agentAt(result.frames, low.tick, "striker");
      const first = heightLocal ? striker.height_localized_crush_m[0].front : striker.localized_crush_m.front;
      if (heightLocal) {
        close(striker.height_localized_crush_m[0].height_m[0], 0, "low dent starts at the contact footprint bottom", 1e-6);
        close(striker.height_localized_crush_m[0].height_m[1], 0.35, "intact body above the low impact", 1e-6);
      }
      assert.ok(first.depth_m > 0.03, JSON.stringify(first));
      close(first.lateral_m[1], -0.3, "right seam of the first imprint", 1e-6);
      close(first.lateral_m[2], 0.3, "left seam of the first imprint", 1e-6);
      return { high, low, first, frames: result.frames };
    };
    const rigid = await run(false);
    const flexible = await run(true);
    const layered = await run(true, true);
    assert.equal(rigid.high.source, "spatial_box");
    assert.equal(rigid.high.contact_pulse, undefined);
    assert.deepEqual(flexible.low, rigid.low);
    assert.equal(flexible.high.source, mode ? "campbell_coupled" : "campbell");
    assert.equal(flexible.high.contact_pulse.interrupted, false, JSON.stringify(flexible.high));
    const rise = 0.5 / (CAR.height - 0.6);
    close(Math.abs(flexible.high.normal_xyz[2]), rise / Math.hypot(1, rise), "second contact stays on the original slope", 1e-6);
    close(flexible.high.contact_time_ns / 1e9 - flexible.high.contact_pulse.duration_s, rigid.high.contact_time_ns / 1e9,
      "compound pulse and rigid control start on the same surface", 2e-6);
    const striker = agentAt(flexible.frames, flexible.high.tick, "striker");
    close(striker.crush_contact_spans_m.front[0], -0.36, "second contact extends across the right seam", 1e-6);
    close(striker.crush_contact_spans_m.front[1], 0.36, "second contact extends across the left seam", 1e-6);
    const depth = Math.max(...striker.localized_crush_m.front.profile_m.map(([, value]) => value));
    close(depth, 0.16928, "both pulses contribute to the retained local depth", 5e-5);
    assert.equal(layered.high.source, flexible.high.source);
    assert.equal(layered.high.contact_pulse.interrupted, false);
    const [bumper, hood] = agentAt(layered.frames, layered.high.tick, "striker").height_localized_crush_m;
    assert.deepEqual(bumper.front, layered.first, "the later high impact leaves the lower dent intact");
    assert.ok(hood?.height_m[0] > 0.8 && hood.front.depth_m > 0.025, JSON.stringify({ bumper, hood }));
    if (mode === "coupled") {
      const tracked = await run(true, true, true);
      const final = agentAt(tracked.frames, tracked.high.tick, "striker").height_localized_crush_m;
      assert.deepEqual(final[0].front, tracked.first, "a tracked high impact preserves prior permanent deformation below it");
      const highPeak = Math.max(...final.filter(layer => layer.height_m[0] > 0.8 && layer.front)
        .map(({ front }) => front.depth_m ?? Math.max(...front.profile_m.map(([, depth]) => depth))));
      assert.ok(highPeak > 0.025, JSON.stringify(final));
      close(tracked.high.normal_impulse_ns, layered.high.normal_impulse_ns, "tracking changes the imprint without changing the inclined pulse");
    }
    t.diagnostic(`Imprint ${(flexible.first.depth_m * 1000).toFixed(2)} to ${(depth * 1000).toFixed(2)} mm; second load ${(flexible.high.contact_pulse.duration_s * 1000).toFixed(3)} ms`);
    t.diagnostic(`Separated bumper and hood dents ${(bumper.front.depth_m * 1000).toFixed(2)} and ${(hood.front.depth_m * 1000).toFixed(2)} mm at ${bumper.height_m.join("–")} and ${hood.height_m.join("–")} m`);
  }
});

test("G8 a rounded front keeps the centered compliant pulse and permanent shortening", { skip: !cli }, async t => {
  for (const mode of [undefined, "coupled"]) {
    const samples = [];
    for (const frontPlanform of [undefined, { rear: FRONT_CORNERS }, { rear: FRONT_HEIGHTS },
      { rear: { ...FRONT_HEIGHTS, spatial_hull: true } }]) {
      const { run, frames } = await runScene(t, rearEndScene(60), { crash: crashPhysicsBlock({
        frontPlanform, compliantContact: CAMPBELL, compliantContactMode: mode, permanentContactDeformation: true,
      }) });
      assert.equal(run.status, 0, run.stderr);
      const hits = events(frames, "contact");
      assert.equal(hits.length, 1);
      const [hit] = hits;
      assert.equal(hit.source, mode ? "campbell_coupled" : "campbell");
      assert.ok(hit.contact_pulse?.permanent_shortening_m, JSON.stringify({ mode, frontPlanform, hit }));
      const shortening = hit.contact_pulse.permanent_shortening_m[hit.agent_ids.indexOf("rear")];
      assert.ok(shortening > 0);
      const after = agentAt(frames, 58, "rear");
      close(after.body_bounds_m.max[0], CAR.length / 2 - shortening, "the centered front stays shortened on a later tick");
      samples.push(hit);
    }
    for (const [index, shaped] of samples.slice(1).entries()) {
      const spatial = index === 2;
      if (spatial) assert.ok(Math.abs(samples[0].contact_time_ns - shaped.contact_time_ns) < 1500);
      else assert.equal(samples[0].contact_time_ns, shaped.contact_time_ns);
      close(samples[0].normal_impulse_ns, shaped.normal_impulse_ns, "rounding preserves the centered normal impulse", spatial ? 1e-6 : TOL);
    }
  }
});

test("G8 the native front planform rejects unsupported and out-of-body corners", { skip: !cli }, async t => {
  for (const [frontPlanform, error] of [
    [{ lead: { ...FRONT_CORNERS, corner_width_m: 0 } }, /front_planform\.lead: corner dimensions/],
    [{ lead: { ...FRONT_CORNERS, corner_setback_m: CAR.length } }, /front_planform\.lead: .*half-length/],
    [{ lead: { ...FRONT_CORNERS, corner_width_m: CAR.width / 2 } }, /front_planform\.lead: .*half-width/],
    [{ lead: { ...FRONT_CORNERS, height_bands: [...FRONT_HEIGHTS.height_bands].reverse() } }, /front_planform\.lead\.height_bands\[1\]: .*increase/],
    [{ lead: { ...FRONT_CORNERS, height_bands: [{ ...FRONT_CORNERS, upper_height_m: CAR.height + 1 }] } }, /front_planform\.lead\.height_bands: .*vehicle dimensions/],
    [{ lead: { ...FRONT_CORNERS, height_bands: [{ ...FRONT_CORNERS, upper_height_m: CAR.height,
      side_inset_m: CAR.width / 2 }] } }, /front_planform\.lead\.height_bands: .*vehicle dimensions/],
    [{ lead: { ...FRONT_CORNERS, height_bands: [{ ...FRONT_CORNERS, upper_height_m: CAR.height,
      rear_setback_m: CAR.length / 2 }] } }, /front_planform\.lead\.height_bands: .*vehicle dimensions/],
    [{ lead: { ...FRONT_CORNERS, spatial_hull: "true" } }, /front_planform\.lead\.spatial_hull: expected a boolean/],
    [{ lead: { ...RECESSED_FRONT, spatial_hull: true } }, /center_recess: a convex spatial_hull cannot retain/],
    [{ lead: { ...FRONT_CORNERS, height_bands: [{ ...RECESSED_FRONT.height_bands[0],
      center_recess: { ...RECESS, mouth_half_width_m: 0.7 } }] } }, /center_recess: depth and widths must fit/],
    [{ lead: { ...FRONT_CORNERS, height_bands: [{ ...RECESSED_FRONT.height_bands[0],
      center_recess: { ...RECESS, lateral_offset_m: -0.15 } }] } }, /center_recess: depth and widths must fit.*lateral_offset_m/],
    [{ lead: { ...FRONT_CORNERS, height_bands: [{ ...RECESSED_FRONT.height_bands[0],
      center_recess: { ...RECESS, lateral_offset_m: "0.2" } }] } }, /center_recess.*lateral_offset_m/],
  ]) {
    const { run } = await runScene(t, rearEndScene(3), { crash: crashPhysicsBlock({ frontPlanform }) });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, error);
  }
  const { run } = await runScene(t, poleScene({ duration: 10 }), {
    crash: crashPhysicsBlock({ frontPlanform: { "test-pole": FRONT_CORNERS } }),
  });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /front_planform\.test-pole: expected a hooded/);
});

test("G8 coupled release preserves independent front and rear shortening on the middle car", { skip: !cli }, async t => {
  const { scene, patch } = threeCarCoupledFixture();
  const { run, frames } = await runScene(t, scene, { crash: coupledBlock(CAMPBELL, true), patch });
  assert.equal(run.status, 0, run.stderr);
  const contacts = events(frames, "contact");
  assert.equal(contacts.length, 2, "shortening a face must not create another collision");
  for (const hit of contacts) {
    assert.equal(hit.source, "campbell_coupled");
    assert.equal(hit.contact_pulse.interrupted, false);
    assert.ok(hit.contact_pulse.permanent_shortening_m.every(value => value > 0));
  }
  const shortening = id => {
    const hit = contacts.find(row => row.agent_ids.includes(id));
    return hit.contact_pulse.permanent_shortening_m[hit.agent_ids.indexOf("rear")];
  };
  const middle = agentAt(frames, 58, "rear").body_bounds_m;
  close(middle.max[0], CAR.length / 2 - shortening("lead"), "front of middle car");
  close(middle.min[0], -CAR.length / 2 + shortening("third"), "rear of middle car");
});

function assertPulseInterruption(frames, thirdBody, thirdContactKind, source = "campbell") {
  const contacts = events(frames, "contact");
  const thirdContact = contacts.find(event => event.kind === thirdContactKind && event.agent_ids.includes(thirdBody));
  assert.ok(thirdContact, `expected a rigid contact with ${thirdBody}`);
  assert.equal(thirdContact.contact_pulse, undefined);
  const pairPulses = contacts.filter(event => event.tick === thirdContact.tick && event.source === source &&
    event.agent_ids.includes("lead") && event.agent_ids.includes("rear"));
  assert.equal(pairPulses.length, 1, "the original pair reports its interrupted pulse only once in this tick");
  const [pulse] = pairPulses;
  assert.equal(pulse.contact_time_ns, thirdContact.contact_time_ns);
  assert.equal(pulse.contact_pulse.interrupted, true);
  assert.equal(pulse.contact_pulse.residual_compression_m, undefined);
  assert.ok(pulse.contact_pulse.duration_s > 0 && pulse.normal_impulse_ns > 0, "the pulse delivered impulse before interruption");
}

test("G8 a road obstruction interrupts a running vehicle contact pulse", { skip: !cli }, async t => {
  const scene = rearEndScene(45);
  // The lead vehicle is already receiving the pulse when this obstacle appears just beyond its nose.
  scene.actions[42].physics = { objects: [{
    id: "block", kind: "debris", physics_state: "settled", position_m: [125, 0, 0], yaw_rad: 0,
    length_m: 0.5, width_m: 0.5, height_m: 0.5,
  }] };
  const { run, frames } = await runScene(t, scene, { crash: crashPhysicsBlock({ compliantContact: CAMPBELL }) });
  assert.equal(run.status, 0, run.stderr);
  assertPulseInterruption(frames, "block", "object");
});

function poleScene({ repeat = false, duration = 65 } = {}) {
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  const pole = {
    id: "test-pole", kind: "pole", physics_state: "settled", mass_kg: 180, position_m: [66.3, 0, 0], yaw_rad: 0,
    length_m: 0.3, width_m: 0.3, height_m: 5,
  };
  scene.actions = Array.from({ length: duration }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("striker", "main", 60, 15)] }),
    ...(index > 0 && { accelerations: [{ agent_id: "striker", acceleration_mps2: 0 }] }),
    ...((index === 3 || (repeat && index === 8)) && { physics: { objects: [pole] } }),
  }));
  return scene;
}

test("G8 an explicitly measured vehicle mass sets the native traffic impact impulse", { skip: !cli }, async t => {
  const scene = poleScene({ duration: 18 });
  scene.actions[3].physics.objects[0].kind = "obstacle";
  for (const mass of [undefined, 2358]) {
    const crash = crashPhysicsBlock();
    if (mass !== undefined) crash.vehicle_mass_kg = { striker: mass };
    const { run, frames } = await runScene(t, scene, { crash });
    assert.equal(run.status, 0, run.stderr);
    const [hit] = events(frames, "contact");
    assert.ok(hit && hit.closing_speed_mps > 0);
    close(hit.normal_impulse_ns / hit.closing_speed_mps, 1.2 * (mass ?? CAR.mass), "centered impulse against a fixed obstacle");
  }
  const invalid = await runScene(t, scene, { crash: { ...crashPhysicsBlock(), vehicle_mass_kg: { striker: 0 } } });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /vehicle_mass_kg\.striker: expected a positive finite mass/);
});

const breakawayBlock = (work, fall) => crashPhysicsBlock({ breakawayPoles: { "test-pole": {
  release_work_j: work, ...(fall === undefined ? {} : { fall }),
} } });
const poleAt = (frames, tick) => frameRows(frames).find(frame => frame.observation.tick === tick)
  ?.observation.physics_objects?.find(row => row.id === "test-pole");

test("G8 the round upright pole avoids a square corner collision during traffic takeover", { skip: !cli }, async t => {
  const scene = poleScene({ duration: 18 });
  const [pole] = scene.actions[3].physics.objects;
  pole.position_m[1] = CAR.width / 2 + 0.18;
  pole.yaw_rad = Math.PI / 4;
  const fixed = await runScene(t, scene, { crash: breakawayBlock(1e9, true) });
  const crash = crashPhysicsBlock({ breakawayPoles: { "test-pole": {
    release_work_j: 1e9, fall: true, tip_diameter_m: 0.15,
  } } });
  const round = await runScene(t, scene, { crash });
  for (const result of [fixed, round]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.ok(events(fixed.frames, "contact").some(row => row.agent_ids.includes("test-pole")));
  assert.equal(events(round.frames, "contact").filter(row => row.agent_ids.includes("test-pole")).length, 0);
  const striker = agentAt(round.frames, 16, "striker");
  assert.ok(striker.position_m[0] > pole.position_m[0]);
  assert.equal(striker.physics_state, undefined, "the traffic car remains under lane guidance after passing the pole");
});

test("G8 a pole releases once, records its fracture work, and continues in the native world", { skip: !cli }, async t => {
  const work = 3200;
  const { run, frames } = await runScene(t, poleScene({ repeat: true }), { crash: breakawayBlock(work) });
  assert.equal(run.status, 0, run.stderr);
  const releases = events(frames, "contact").filter(row => row.source === "breakaway_pole");
  assert.equal(releases.length, 1);
  const [hit] = releases;
  assert.deepEqual(new Set(hit.agent_ids), new Set(["test-pole", "striker"]));
  assert.equal(hit.kind, "object");
  assert.equal(hit.breakaway_work_j, work);
  const tick = Math.ceil(hit.contact_time_ns / 1e8);
  const pole = poleAt(frames, tick);
  assert.equal(pole.physics_state, "moving");
  assert.ok(pole.velocity_mps[0] > 0);
  const ordinaryLoss = hit.damage.find(Boolean).energy_j;
  close(ordinaryLoss + work, hit.dissipated_energy_j, "fracture work is counted once");
  const speed = hit.closing_speed_mps;
  const mass = CAR.mass;
  const poleMass = 180;
  const remainingSpeed = Math.sqrt(speed ** 2 - 2 * work / mass);
  const anchorImpulse = mass * (speed - remainingSpeed);
  const freeImpulse = hit.normal_impulse_ns - anchorImpulse;
  const carAfter = speed - hit.normal_impulse_ns / mass;
  const poleAfter = freeImpulse / poleMass;
  close(poleAfter - carAfter, 0.2 * remainingSpeed, "rebound is computed after fracture");
  close(0.5 * (mass * (speed ** 2 - carAfter ** 2) - poleMass * poleAfter ** 2),
    hit.dissipated_energy_j, "impact energy balance");
  assert.ok(poleAt(frames, 9).position_m[0] > pole.position_m[0], "a stale input does not return the released pole to its base");
  assert.ok(events(frames, "physics_object_motion").some(row => row.object_id === "test-pole" && row.physics_state === "moving"));
  assert.equal(poleAt(frames, 64).physics_state, "settled");
});

test("G8 breakaway compression keeps the pole anchored across traffic ticks before release", { skip: !cli }, async t => {
  const scene = poleScene({ duration: 80 });
  const step = scene.manifest.step_ns = 20_000_000;
  const work = 3200, stiffness = 16000;
  // The unused car-to-car material gives the instantaneous pole control the same 0.5 ms substeps.
  const baseline = await runScene(t, scene, { crash: { ...breakawayBlock(work, true), compliant_contact: CAMPBELL } });
  const crash = breakawayBlock(work, true);
  crash.breakaway_poles["test-pole"].compression_stiffness_n_per_m = stiffness;
  const delayed = await runScene(t, scene, { crash });
  for (const { run } of [baseline, delayed]) assert.equal(run.status, 0, run.stderr);
  const releases = result => events(result.frames, "contact").filter(row => row.source === "breakaway_pole");
  assert.equal(releases(delayed).length, 1);
  const [instant] = releases(baseline), [hit] = releases(delayed);
  assert.ok(instant);
  assert.equal(instant.breakaway_compression_s, undefined);
  close(hit.closing_speed_mps, instant.closing_speed_mps, "both runs start compression at the same normal speed");
  const speed = hit.closing_speed_mps;
  const duration = Math.asin(Math.sqrt(2 * work / (CAR.mass * speed ** 2))) / Math.sqrt(stiffness / CAR.mass);
  close(hit.breakaway_compression_s, duration, "duration of the compression before release", 1e-8);
  close((hit.contact_time_ns - instant.contact_time_ns) / 1e9, duration, "pole release is delayed in the stream", 1e-7);
  assert.equal(hit.breakaway_work_j, work);
  const compressing = frameRows(delayed.frames).filter(({ observation }) => observation.time_ns > instant.contact_time_ns &&
    observation.time_ns < hit.contact_time_ns);
  assert.ok(compressing.length >= 2);
  for (const { observation } of compressing) {
    const pole = poleAt(delayed.frames, observation.tick);
    assert.equal(pole.physics_state, "settled");
    assert.equal(pole.pole_fall, undefined);
  }
  assert.ok(poleAt(delayed.frames, Math.ceil(hit.contact_time_ns / step))?.pole_fall);

  crash.breakaway_poles["test-pole"].compression_stiffness_n_per_m = 0;
  const invalid = await runScene(t, scene, { crash });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /compression_stiffness_n_per_m: expected positive stiffness/);
});

test("G8 a newly released pole can hit an object that was fixed during the initial broad phase", { skip: !cli }, async t => {
  const scene = poleScene();
  scene.actions[3].physics.objects.push({
    id: "stop", kind: "debris", physics_state: "settled", position_m: [66.56, 0, 0], yaw_rad: 0,
    length_m: 0.2, width_m: 0.5, height_m: 0.5,
  });
  const { run, frames } = await runScene(t, scene, { crash: breakawayBlock(3200) });
  assert.equal(run.status, 0, run.stderr);
  const contacts = events(frames, "contact");
  const release = contacts.find(row => row.source === "breakaway_pole");
  const follow = contacts.find(row => row.agent_ids.includes("test-pole") && row.agent_ids.includes("stop"));
  assert.ok(release && follow);
  assert.equal(follow.kind, "object");
  assert.ok(follow.contact_time_ns > release.contact_time_ns && follow.contact_time_ns - release.contact_time_ns < 10_000_000);
  assert.equal(follow.breakaway_work_j, undefined);
});

test("G8 a pole stays anchored when the contact cannot provide its release work", { skip: !cli }, async t => {
  const scene = poleScene();
  const anchored = await runScene(t, scene, { crash: breakawayBlock(1_000_000) });
  const defaultRun = await runScene(t, scene, { crash: true });
  const spatial = await runScene(t, scene, { crash: breakawayBlock(1_000_000, true) });
  assert.equal(anchored.run.status, 0, anchored.run.stderr);
  assert.equal(defaultRun.run.status, 0, defaultRun.run.stderr);
  assert.equal(spatial.run.status, 0, spatial.run.stderr);
  assert.ok(events(anchored.frames, "contact").some(row => row.agent_ids.includes("test-pole")));
  assert.deepEqual(frameRows(anchored.frames), frameRows(defaultRun.frames));
  assert.deepEqual(frameRows(spatial.frames), frameRows(defaultRun.frames));
  assert.deepEqual(poleAt(anchored.frames, 20).position_m, [66.3, 0, 0]);
});

function opposedPoleScene(duration = 65) {
  const scene = poleScene({ duration });
  scene.map.lanes[1].centerline_m = [[138.6, 0, 0], [0, 0, 0]];
  const [striker] = scene.actions[0].arrivals;
  striker.desired_mps = striker.entry_speed_mps = 4;
  striker.entry_front_s_m = 61;
  scene.actions[0].arrivals.push(arrival("opposed", scene.map.lanes[1].id, 61, 4));
  const [pole] = scene.actions[3].physics.objects;
  pole.position_m[0] = 69.3;
  for (const action of scene.actions.slice(1)) action.accelerations.push({ agent_id: "opposed", acceleration_mps2: 0 });
  return scene;
}

test("G8 simultaneous vehicle contacts share one native breakaway budget", { skip: !cli }, async t => {
  const scene = opposedPoleScene();
  const work = 14000;
  const run = group_release => runScene(t, scene, { crash: crashPhysicsBlock({
    breakawayPoles: { "test-pole": { release_work_j: work, fall: true, group_release } },
  }) });
  const fixed = await run(false);
  const released = await run(true);
  for (const result of [fixed, released]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(events(fixed.frames, "contact").filter(row => row.source === "breakaway_pole").length, 0);
  const failures = events(released.frames, "contact").filter(row => row.source === "breakaway_pole");
  assert.equal(failures.length, 2, JSON.stringify(events(released.frames, "contact")));
  assert.equal(failures[0].contact_time_ns, failures[1].contact_time_ns);
  const contributors = failures.map(row => row.agent_ids.find(id => id !== "test-pole")).sort();
  assert.deepEqual(contributors, ["opposed", "striker"]);
  for (const hit of failures) {
    assert.ok(0.5 * CAR.mass * hit.closing_speed_mps ** 2 < work, "one vehicle alone cannot release the pole");
    close(hit.breakaway_work_j, work / 2, "symmetric contribution to the one support budget");
  }
  close(failures.reduce((sum, row) => sum + row.breakaway_work_j, 0), work, "breakaway work charged once");
  const after = poleAt(released.frames, failures[0].tick);
  const anchored = poleAt(fixed.frames, failures[0].tick);
  assert.ok(after?.pole_fall && anchored && !anchored.pole_fall);
  close(after.position_m[0], anchored.position_m[0], "opposed impacts cancel longitudinal pole motion");
});

function repeatPoleImpact(scene) {
  const first = scene.actions[0].arrivals;
  const second = first.map(row => ({ ...row, id: `${row.id}-later` }));
  scene.actions[39] = { target_tick: 40, physics: { cleared: first.map(row => row.id) } };
  for (const action of scene.actions.slice(40)) delete action.accelerations;
  scene.actions[40].physics = scene.actions[3].physics;
  scene.actions[42].arrivals = second;
  for (const action of scene.actions.slice(43)) {
    action.accelerations = second.map(row => ({ agent_id: row.id, acceleration_mps2: 0 }));
  }
}

test("G8 a first hit spends part of a pole's budget and a later hit pays only the balance", { skip: !cli }, async t => {
  const scene = poleScene({ duration: 92 });
  const [striker] = scene.actions[0].arrivals;
  striker.desired_mps = striker.entry_speed_mps = 4;
  striker.entry_front_s_m = 61;
  scene.actions[3].physics.objects[0].position_m[0] = 69.3;
  repeatPoleImpact(scene);
  const capacity = 13000, fraction = 0.6;
  const config = damage_work_fraction => crashPhysicsBlock({ breakawayPoles: { "test-pole": {
    release_work_j: capacity, fall: true, damage_work_fraction,
  } } });
  const control = await runScene(t, scene, { crash: config(0) });
  const damaged = await runScene(t, scene, { crash: config(fraction) });
  for (const result of [control, damaged]) assert.equal(result.run.status, 0, result.run.stderr);
  const original = events(control.frames, "contact").filter(row => row.agent_ids.includes("test-pole"));
  const contacts = events(damaged.frames, "contact").filter(row => row.agent_ids.includes("test-pole"));
  assert.equal(original.length, 2, JSON.stringify(original));
  const first = contacts.find(row => row.agent_ids.includes("striker"));
  const release = contacts.find(row => row.agent_ids.includes("striker-later") && row.source === "breakaway_pole");
  assert.ok(first?.breakaway_support_damage_j > 0 && release, JSON.stringify(contacts));
  assert.equal(first.breakaway_work_j, undefined);
  assert.ok(original.every(row => row.breakaway_work_j === undefined));
  close(first.normal_impulse_ns, original[0].normal_impulse_ns, "same anchored impact");
  close(first.dissipated_energy_j, original[0].dissipated_energy_j, "allocation of an existing loss");
  close(first.breakaway_support_damage_j, fraction * first.dissipated_energy_j, "fraction of centered normal loss");
  close(first.damage.find(Boolean).energy_j + first.breakaway_support_damage_j, first.dissipated_energy_j, "first work ledger");
  assert.equal(poleAt(damaged.frames, first.tick).pole_fall, undefined);
  const remaining = capacity - first.breakaway_support_damage_j;
  for (const tick of [first.tick, 39, 41, 42]) {
    close(poleAt(damaged.frames, tick).pole_support.remaining_work_j, remaining, "repeating the object input preserves support damage");
  }
  assert.equal(poleAt(control.frames, 41).pole_support, undefined);
  close(release.breakaway_work_j, remaining, "only unpaid fracture work is charged at release");
  close(release.damage.find(Boolean).energy_j + release.breakaway_work_j, release.dissipated_energy_j, "release work ledger");
  assert.equal(release.breakaway_support_damage_j, undefined);
  assert.equal(poleAt(damaged.frames, release.tick).pole_support.remaining_work_j, 0);
  t.diagnostic(`First hit accounted for ${(first.breakaway_support_damage_j / 1000).toFixed(3)} kJ; release paid ${(release.breakaway_work_j / 1000).toFixed(3)} kJ`);
});

test("G8 a previously damaged pole can release in a later grouped impact", { skip: !cli }, async t => {
  const scene = opposedPoleScene(92);
  repeatPoleImpact(scene);
  const capacity = 25000, fraction = 0.55;
  const crash = crashPhysicsBlock({ breakawayPoles: { "test-pole": {
    release_work_j: capacity, fall: true, group_release: true, damage_work_fraction: fraction,
  } } });
  const { run, frames } = await runScene(t, scene, { crash });
  assert.equal(run.status, 0, run.stderr);
  const contacts = events(frames, "contact");
  const damage = contacts.filter(row => row.breakaway_support_damage_j !== undefined);
  const release = contacts.filter(row => row.source === "breakaway_pole");
  assert.equal(damage.length, 2, JSON.stringify(contacts));
  assert.equal(release.length, 2, JSON.stringify(contacts));
  assert.equal(damage[0].contact_time_ns, damage[1].contact_time_ns);
  assert.equal(release[0].contact_time_ns, release[1].contact_time_ns);
  assert.ok(damage[0].contact_time_ns < release[0].contact_time_ns);
  assert.equal(poleAt(frames, damage[0].tick).pole_fall, undefined);
  for (const hit of damage) close(hit.breakaway_support_damage_j, fraction * hit.dissipated_energy_j, "shared damage uses each contact's normal work");
  close(damage[0].breakaway_support_damage_j, damage[1].breakaway_support_damage_j, "equal losses yield equal shares");
  const paid = damage.reduce((sum, row) => sum + row.breakaway_support_damage_j, 0);
  close(release.reduce((sum, row) => sum + row.breakaway_work_j, 0), capacity - paid, "later group spends the one remaining budget");
  assert.ok(poleAt(frames, release[0].tick).pole_fall);
});

function mappedPoleScene(duration = 180) {
  const scene = poleScene({ duration });
  scene.manifest.step_ns = 20_000_000;
  scene.actions[17].physics = scene.actions[3].physics;
  delete scene.actions[3].physics;
  scene.actions[17].physics.objects[0].position_m[2] = 0.1016;
  scene.map.lanes[0].centerline_m = [[0, 0, 0], [69.8, 0, 0], [72, 0, 0.7], [76, 0, 0], [900, 0, 0]];
  return scene;
}

test("G8 a released pole compresses and unloads against a mapped road surface", { skip: !cli }, async t => {
  const scene = mappedPoleScene(110);
  const parameters = { release_work_j: 3200, fall: true, ground_z_m: 0, tip_diameter_m: 0.09, fall_lane_road: true };
  const ground = { stiffness_n_per_m: 140_000, damping_ns_per_m: 1_800, compression_limit_m: 0.09 };
  const drive = support => runScene(t, scene, { crash: crashPhysicsBlock({ breakawayPoles: { "test-pole": support } }) });
  const control = await drive(parameters);
  const result = await drive({ ...parameters, fall_ground_compliance: ground });
  const repeated = await drive({ ...parameters, fall_ground_compliance: ground });
  for (const run of [control, result, repeated]) assert.equal(run.run.status, 0, run.run.stderr);
  assert.equal(result.stdout, repeated.stdout);
  const release = frames => events(frames, "contact").find(event => event.source === "breakaway_pole");
  assert.deepEqual(release(control.frames), release(result.frames));
  const states = frames => frameRows(frames).map(frame => frame.observation.physics_objects?.find(row => row.id === "test-pole"))
    .filter(row => row?.pole_fall);
  const old = states(control.frames), soft = states(result.frames);
  assert.ok(old.every(row => row.pole_fall.ground_compression === undefined));
  const stats = soft.map(row => row.pole_fall.ground_compression);
  assert.ok(stats.length > 10 && stats.every(Boolean));
  assert.deepEqual(stats[0], { compression_m: 0, peak_compression_m: 0, damping_work_j: 0 });
  const peak = stats.at(-1);
  assert.ok(peak.peak_compression_m > 0.005 && peak.peak_compression_m <= ground.compression_limit_m);
  assert.ok(stats.some((value, i) => value.compression_m > 0.005 &&
    value.compression_m - (stats[i + 1]?.compression_m ?? value.compression_m) > 0.001));
  assert.ok(peak.damping_work_j > 1 && stats.every((value, i) => i === 0 ||
    (value.damping_work_j >= stats[i - 1].damping_work_j && value.peak_compression_m >= stats[i - 1].peak_compression_m)));
  const tip = soft.find(row => row.pole_fall.tip_ground_contact_s !== undefined).pole_fall.tip_ground_contact_s;
  close(tip, old.find(row => row.pole_fall.tip_ground_contact_s !== undefined).pole_fall.tip_ground_contact_s,
    "the first touchdown shares the rigid geometric witness within the fall integrators' grid error", 8e-6);
  t.diagnostic(`road compliance reaches ${(peak.peak_compression_m * 1000).toFixed(2)} mm and dissipates ${peak.damping_work_j.toFixed(2)} J`);

  const noFall = await drive({ ...parameters, fall: false, ground_z_m: undefined, tip_diameter_m: undefined,
    fall_lane_road: undefined, fall_ground_compliance: ground });
  assert.notEqual(noFall.run.status, 0);
  assert.match(noFall.run.stderr, /fall_ground_compliance: requires fall/);
  const invalid = await drive({ ...parameters, fall_ground_compliance: { ...ground, damping_ns_per_m: -1 } });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /fall_ground_compliance: .*nonnegative damping/);
});

test("G8 a released shaft strikes and retains its native bend across traffic frames", { skip: !cli }, async t => {
  const scene = mappedPoleScene(57);
  const fall_bend = { station_fraction: 0.70, stiffness_nm_per_rad: 60_000, damping_nms_per_rad: 300, yield_moment_nm: 1_200 };
  const support = { release_work_j: 3200, fall: true, ground_z_m: 0, tip_diameter_m: 0.09, fall_lane_road: true,
    anchored_spatial_contacts: true, compression_stiffness_n_per_m: 160_000 };
  const simulate = parameters => runScene(t, scene, { crash: crashPhysicsBlock({ breakawayPoles: { "test-pole": parameters } }) });
  const legacy = await simulate(support);
  const result = await simulate({ ...support, fall_bend });
  const repeat = await simulate({ ...support, fall_bend });
  for (const playback of [legacy, result, repeat]) assert.equal(playback.run.status, 0, playback.run.stderr);
  assert.equal(result.stdout, repeat.stdout);
  const fracture = playback => events(playback.frames, "contact").find(event => event.source === "breakaway_pole");
  assert.equal(fracture(result).contact_time_ns, fracture(legacy).contact_time_ns);
  const sequence = frameRows(result.frames).map(frame => poleAt(result.frames, frame.observation.tick))
    .filter(object => object?.pole_fall?.bend);
  assert.ok(sequence.length > 5 && sequence.some(object => object.pole_fall.bend.angle_rad > 0.01));
  const last = sequence.at(-1).pole_fall.bend;
  assert.ok(last.permanent_angle_rad > 0 && last.plastic_work_j > 0, JSON.stringify(last));
  assert.ok(sequence.some(({ position_m: base, pole_fall: { bend, tip_position_m: tip } }) => {
    const fromChord = bend.position_m.map((value, axis) =>
      value - (base[axis] + (tip[axis] - base[axis]) * bend.station_fraction));
    return Math.hypot(...fromChord) > 0.01;
  }), "native bend moves the shaft away from the straight base-to-tip line");
  const invalid = await simulate({ ...support, fall_bend: { ...fall_bend, station_fraction: 1 } });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /fall_bend: expected internal station/);
  t.diagnostic(`Permanent bend ${(last.permanent_angle_rad * 180 / Math.PI).toFixed(2)}°, plastic work ${last.plastic_work_j.toFixed(2)} J`);
});

test("G8 pole attachments change the mass center and couple the motion around the tapered shaft", { skip: !cli }, async t => {
  const scene = mappedPoleScene(80);
  const attachments = [{ mass_kg: 30, position_m: [0.8, 0.45, 4.9] }, { mass_kg: 10, position_m: [-0.25, 0.15, 3.5] }];
  const shell = { release_work_j: 3200, fall: true, ground_z_m: 0, tip_diameter_m: 0.09, fall_lane_road: true, fall_spatial_contacts: true };
  const drive = options => runScene(t, scene, { crash: crashPhysicsBlock({ breakawayPoles: { "test-pole": options } }) });
  const reference = await drive(shell), actual = await drive({ ...shell, attachments }), repeat = await drive({ ...shell, attachments });
  for (const result of [reference, actual, repeat]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(actual.stdout, repeat.stdout);
  const release = result => events(result.frames, "contact").find(hit => hit.source === "breakaway_pole");
  const hit = release(actual), unloaded = release(reference);
  assert.ok(hit && unloaded);
  assert.equal(hit.contact_time_ns, unloaded.contact_time_ns);
  assert.equal(hit.breakaway_work_j, unloaded.breakaway_work_j);
  assert.ok(Math.abs(hit.normal_impulse_ns - unloaded.normal_impulse_ns) > 25);
  assert.equal(poleAt(reference.frames, hit.tick).pole_fall.center_of_mass_m, undefined);
  assert.equal(poleAt(actual.frames, hit.tick - 1).pole_fall, undefined);
  const lateral = Math.hypot(21.5 / 180, 15 / 180);
  const axial = (140 * 5 * (1 + 2 * 0.3) / (3 * (1 + 0.3)) + 30 * 4.9 + 10 * 3.5) / 180;
  for (const tick of [hit.tick, 34, 60, 80]) {
    const { position_m: base, height_m: height, pole_fall: fall } = poleAt(actual.frames, tick);
    const axis = fall.tip_position_m.map((tip, k) => (tip - base[k]) / height);
    const offset = fall.center_of_mass_m.map((value, k) => value - base[k]);
    const along = offset.reduce((sum, value, k) => sum + value * axis[k], 0);
    close(Math.hypot(...axis), 1, "attachment mass does not resize the shaft", 1e-10);
    close(along, axial, "the measured shaft keeps its original attachment heights", 1e-10);
    close(Math.hypot(...offset.map((value, k) => value - along * axis[k])), lateral, "the eccentric center follows the rotated shaft", 1e-10);
  }
  const [roll, pitch, yaw] = poleAt(actual.frames, hit.tick).pole_fall.angular_velocity_rad_s;
  assert.ok(Math.abs(roll) > 0.01 && Math.abs(pitch) > 1 && Math.abs(yaw) > 0.01);
  const excess = await drive({ ...shell, attachments: [{ mass_kg: 180, position_m: [0, 0, 4.9] }] });
  assert.notEqual(excess.run.status, 0);
  assert.match(excess.run.stderr, /attachments: pole attachments must weigh less than the total pole mass/);
  const malformed = await drive({ ...shell, attachments: [{ mass_kg: 20, position_m: [0, "left", 4.9] }] });
  assert.notEqual(malformed.run.status, 0);
  assert.match(malformed.run.stderr, /attachments\[0\]\.position_m: expected finite coordinates/);
  t.diagnostic(`Center is ${axial.toFixed(4)} m up the shaft and ${lateral.toFixed(4)} m off axis; launch angular rates ${[roll, pitch, yaw].map(value => value.toFixed(3)).join(", ")}`);
});

test("G8 a breakaway pole loads its finite slipbase before separately reaching the road", { skip: !cli }, async t => {
  const scene = mappedPoleScene(70);
  const mounted = scene.actions[17].physics.objects[0];
  const size = [0.4, 0.35];
  const support = { release_work_j: 3200, fall: true, ground_z_m: 0, tip_diameter_m: 0.09 };
  const drive = options => runScene(t, scene, { crash: crashPhysicsBlock({ breakawayPoles: { "test-pole": options } }) });
  const reference = await drive(support), actual = await drive({ ...support, slipbase_size_m: size });
  for (const result of [reference, actual]) assert.equal(result.run.status, 0, result.run.stderr);
  const release = result => events(result.frames, "contact").find(hit => hit.source === "breakaway_pole");
  const hit = release(actual);
  assert.ok(hit);
  assert.deepEqual(hit, release(reference));
  const before = poleAt(actual.frames, hit.tick - 1), later = poleAt(actual.frames, 62);
  assert.deepEqual(before.pole_slipbase, { top_center_m: mounted.position_m, ground_z_m: 0, size_m: size, yaw_rad: 0 });
  assert.deepEqual(later.pole_slipbase, before.pole_slipbase);
  assert.ok(later.position_m[0] - before.position_m[0] > size[0]);
  const fall = later.pole_fall;
  const road = [fall.base_ground_contact_s, fall.tip_ground_contact_s].filter(Number.isFinite);
  assert.ok(fall.first_slipbase_contact_s >= 0 && fall.last_slipbase_contact_s >= fall.first_slipbase_contact_s);
  assert.ok(road.length && Math.min(...road) > fall.last_slipbase_contact_s);
  assert.ok(fall.slipbase_normal_impulse_ns > 0);
  assert.equal(poleAt(reference.frames, 62).pole_slipbase, undefined);
  const invalid = await drive({ ...support, ground_z_m: mounted.position_m[2], slipbase_size_m: size });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /\.slipbase_size_m: expected the pole base above the road/);
});

test("G8 a slotted upper plate stays on its pole as it slides away from the fixed slipbase", { skip: !cli }, async t => {
  const scene = mappedPoleScene(155);
  const support = { release_work_j: 3200, fall: true, ground_z_m: 0, tip_diameter_m: 0.09, slipbase_size_m: [0.4, 0.4] };
  const upper = { size_m: [0.48, 0.48, 0.03], mass_kg: 25, corner_cut_m: 0.045, bolt_slots_m: [0.05, 0.055] };
  const drive = options => runScene(t, scene, { crash: crashPhysicsBlock({ breakawayPoles: { "test-pole": options } }) });
  const bare = await drive(support), shaped = await drive({ ...support, slipbase_upper_plate: upper });
  for (const result of [bare, shaped]) assert.equal(result.run.status, 0, result.run.stderr);
  const release = result => events(result.frames, "contact").find(hit => hit.source === "breakaway_pole");
  const hit = release(shaped);
  assert.ok(hit);
  assert.equal(hit.contact_time_ns, release(bare).contact_time_ns);
  assert.equal(hit.breakaway_work_j, 3200);
  const mounted = poleAt(shaped.frames, hit.tick - 1), fallen = poleAt(shaped.frames, 150);
  assert.deepEqual(fallen.pole_slipbase, mounted.pole_slipbase);
  const { rim_xy_m, ...geometry } = fallen.pole_slipbase_upper_plate;
  assert.deepEqual(geometry, upper);
  assert.deepEqual(fallen.pole_slipbase_upper_plate, mounted.pole_slipbase_upper_plate);
  assert.equal(rim_xy_m.length, 20);
  assert.ok(rim_xy_m.some(([x, y]) => Math.abs(x - 0.185) < 1e-10 && y === 0));
  assert.notDeepEqual(fallen.pole_orientation_wxyz, mounted.pole_orientation_wxyz);
  assert.ok(fallen.pole_fall.slipbase_normal_impulse_ns > 0 &&
    fallen.pole_fall.attachment_ground_contact_s > fallen.pole_fall.last_slipbase_contact_s, JSON.stringify(fallen.pole_fall));
  const invalid = await drive({ ...support, slipbase_upper_plate: { ...upper, bolt_slots_m: [0.5, 0.08] } });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /slipbase_upper_plate: incompatible plate dimensions/);
});

test("G8 captured slipbase bolts transmit load and retain independent timed exits in traffic replay", { skip: !cli }, async t => {
  const scene = mappedPoleScene(72);
  const bolts = [{ position_xy_m: [0.18, 0], preload_n: 9000 }, { position_xy_m: [0, 0.18], preload_n: 14000 },
    { position_xy_m: [-0.18, 0], preload_n: 9000 }, { position_xy_m: [0, -0.18], preload_n: 14000 }];
  const support = { release_work_j: 3200, fall: true, ground_z_m: 0, tip_diameter_m: 0.09, slipbase_size_m: [0.4, 0.4],
    slipbase_upper_plate: { size_m: [0.40, 0.40, 0.03], mass_kg: 26, corner_cut_m: 0.04, bolt_slots_m: [0.04, 0.04] } };
  const spec = { sliding_friction: 0.08, release_travel_m: 0.04, lift_clearance_m: 0.0035, bolts };
  const drive = options => runScene(t, scene, { crash: crashPhysicsBlock({ breakawayPoles: { "test-pole": options } }) });
  const control = await drive(support), active = await drive({ ...support, slipbase_clamps: spec });
  for (const result of [control, active]) assert.equal(result.run.status, 0, result.run.stderr);
  const release = result => events(result.frames, "contact").find(hit => hit.source === "breakaway_pole");
  const hit = release(active);
  assert.ok(hit);
  assert.deepEqual(hit, release(control));
  const before = poleAt(active.frames, hit.tick - 1), after = poleAt(active.frames, 65);
  assert.deepEqual(before.pole_slipbase_clamps.bolts, bolts);
  const loads = after.pole_slipbase_clamps;
  assert.ok(loads.friction_work_j > 0 && loads.hold_down_impulse_ns > 0, JSON.stringify(loads));
  assert.equal(loads.bolts.length, 4);
  for (const bolt of loads.bolts) {
    assert.ok(Number.isFinite(bolt.exit_s), JSON.stringify(loads));
    close((bolt.exit_time_ns - hit.contact_time_ns) / 1e9, bolt.exit_s, "bolt exit uses both clocks", 2e-9);
  }
  assert.ok(Math.max(...loads.bolts.map(bolt => bolt.exit_s)) - Math.min(...loads.bolts.map(bolt => bolt.exit_s)) > 0.0001,
    JSON.stringify(loads));
  assert.notDeepEqual(after.position_m, poleAt(control.frames, 65).position_m);
  const invalid = await drive({ ...support, slipbase_clamps: { ...spec, bolts: [bolts[0], bolts[0]] } });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /slipbase_clamps: .*distinct bolts/);
  // The plate-to-plate support contact can carry its own friction coefficient; unset keeps the earlier ground friction.
  const steel = await drive({ ...support, slipbase_clamps: { ...spec, plate_friction: 0.1 } });
  assert.equal(steel.run.status, 0, steel.run.stderr);
  assert.equal(poleAt(steel.frames, 65).pole_slipbase_clamps.plate_friction, 0.1);
  assert.equal(after.pole_slipbase_clamps.plate_friction, undefined);
  assert.notDeepEqual(poleAt(steel.frames, 65).pole_fall.center_of_mass_m, after.pole_fall.center_of_mass_m);
  const negative = await drive({ ...support, slipbase_clamps: { ...spec, plate_friction: -0.1 } });
  assert.notEqual(negative.run.status, 0);
  assert.match(negative.run.stderr, /slipbase_clamps: .*friction/);
});

test("G8 the braking fraction of a disabled vehicle is selectable and defaults to the existing rule", { skip: !cli }, async t => {
  const scene = mappedPoleScene(120);
  const support = { release_work_j: 3200, fall: true, ground_z_m: 0, tip_diameter_m: 0.09 };
  const drive = async fraction => {
    const crash = crashPhysicsBlock({ breakawayPoles: { "test-pole": support } });
    if (fraction !== undefined) crash.wreck_brake_fraction = fraction;
    return runScene(t, scene, { crash });
  };
  const defaulted = await drive(), explicit = await drive(0.35), rolling = await drive(0);
  for (const result of [defaulted, explicit, rolling]) assert.equal(result.run.status, 0, result.run.stderr);
  const speed = result => result.frames.at(-1).observation.agents.find(agent => Number.isFinite(agent.velocity_mps?.[0])).velocity_mps[0];
  const rows = result => result.frames.filter(row => row.type === "frame");
  assert.ok(rows(defaulted).length > 10);
  assert.equal(rows(explicit).length, rows(defaulted).length);
  assert.ok(rows(explicit).every((row, index) => JSON.stringify(row) === JSON.stringify(rows(defaulted)[index])),
    "the explicit default must match the omitted field bit for bit");
  assert.ok(speed(rolling) > speed(defaulted) + 0.5, `${speed(rolling)} should exceed ${speed(defaulted)} when the wreck rolls freely`);
  for (const bad of [-0.1, 1.5, "0.2"]) {
    const invalid = await drive(bad);
    assert.notEqual(invalid.run.status, 0);
    assert.match(invalid.run.stderr, /wreck_brake_fraction must be a number from 0 to 1/);
  }
});

test("G8 a falling breakaway pole rests on a mapped road crest between its ends", { skip: !cli }, async t => {
  const scene = mappedPoleScene();
  const fixture = (mapped, fall = true) => runScene(t, scene, { crash: crashPhysicsBlock({ breakawayPoles: { "test-pole": {
    release_work_j: 3200, fall, ...(fall && { ground_z_m: 0, tip_diameter_m: 0.09 }), ...(mapped && { fall_lane_road: true }),
  } } }) });
  const flat = await fixture(false);
  const crest = await fixture(true);
  const repeated = await fixture(true);
  for (const result of [flat, crest, repeated]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(repeated.stdout, crest.stdout);
  const release = result => events(result.frames, "contact").find(hit => hit.source === "breakaway_pole");
  assert.ok(release(flat));
  assert.deepEqual(release(crest), release(flat));
  const original = poleAt(flat.frames, 180), supported = poleAt(crest.frames, 180);
  assert.equal(supported.physics_state, "settled");
  assert.equal(supported.pole_fall.base_ground_contact_s, undefined);
  assert.ok(original.pole_fall.base_ground_contact_s > 0 && original.pole_fall.shaft_ground_contact_s === undefined);
  close(supported.pole_fall.tip_ground_contact_s, original.pole_fall.tip_ground_contact_s, "same tip touchdown before reaching the crest");
  close(supported.pole_fall.shaft_ground_contact_s, 0.7644934, "road crest reaches the inside of the shaft", 2e-6);
  const beforeShaft = poleAt(crest.frames, 59), afterShaft = poleAt(crest.frames, 60);
  assert.equal(beforeShaft.pole_fall.shaft_ground_contact_s, undefined);
  assert.equal(afterShaft.pole_fall.shaft_ground_contact_s, supported.pole_fall.shaft_ground_contact_s);
  assert.ok(afterShaft.pole_fall.ground_normal_impulse_ns > beforeShaft.pole_fall.ground_normal_impulse_ns);
  assert.ok(supported.position_m[2] > original.position_m[2] + 0.9);
  const invalid = await fixture(true, false);
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /fall_lane_road: requires fall to be enabled/);
  t.diagnostic(`Shaft touched the mapped crest at ${(1000 * supported.pole_fall.shaft_ground_contact_s).toFixed(3)} ms; settled base at ${supported.position_m[2].toFixed(3)} m`);
});

test("G8 the lamp housing above a falling shaft can hit an elevated fixture on its own", { skip: !cli }, async t => {
  const scene = mappedPoleScene(66);
  scene.actions[26].physics = { objects: [{ id: "bracket", kind: "debris", physics_state: "settled",
    position_m: [66.45, -0.25, 2.15], yaw_rad: 0, length_m: 0.5, width_m: 0.16, height_m: 0.25 }] };
  const position_m = [0.8, 0.45, 4.9], size_m = [0.66, 0.32, 0.24];
  const simulate = shaped => runScene(t, scene, { crash: crashPhysicsBlock({ breakawayPoles: { "test-pole": {
    release_work_j: 3200, fall: true, ground_z_m: 0, tip_diameter_m: 0.09, fall_lane_road: true,
    ...(shaped ? {} : { fall_spatial_contacts: true }),
    attachments: [{ mass_kg: 30, position_m, ...(shaped && { size_m }) }, { mass_kg: 10, position_m: [-0.25, 0.15, 3.5] }],
  } } }) });
  const shaft = await simulate(false), lamp = await simulate(true), repeat = await simulate(true);
  for (const replay of [shaft, lamp, repeat]) assert.equal(replay.run.status, 0, replay.run.stderr);
  assert.equal(lamp.stdout, repeat.stdout);
  const impacts = result => events(result.frames, "contact").filter(event => event.agent_ids.includes("bracket"));
  assert.deepEqual(impacts(shaft), []);
  const [impact] = impacts(lamp);
  assert.ok(impact && impact.source === "fallen_pole" && impact.object_id === "test-pole");
  close(impact.contact_time_ns / 1e9, 0.760038767, "housing meets the bracket inside the observation step", 3e-6);
  close(impact.position_m[2], 2.40, "witness on top of the bracket", 2e-6);
  close(impact.normal_impulse_ns, 869.449, "housing transmits the normal impulse to the assembly", 3e-5);
  const prior = poleAt(lamp.frames, impact.tick - 1);
  assert.ok(Math.max(prior.position_m[2], prior.pole_fall.tip_position_m[2]) + prior.width_m / 2 < impact.position_m[2] - 0.03);
  const fixed = poleAt(lamp.frames, 20), flying = poleAt(lamp.frames, impact.tick);
  assert.deepEqual(fixed.pole_housings, [{ position_m, size_m }]);
  assert.deepEqual(flying.pole_housings, fixed.pole_housings);
  assert.notDeepEqual(flying.pole_orientation_wxyz, fixed.pole_orientation_wxyz);
  close(Math.hypot(...flying.pole_orientation_wxyz), 1, "the housing is replayed in its native shaft orientation", 1e-10);
  t.diagnostic(`Housing hit the ${impact.position_m[2].toFixed(2)} m bracket at ${(impact.contact_time_ns / 1e6).toFixed(3)} ms with ${impact.normal_impulse_ns.toFixed(2)} N s`);
});

function uprightHousingReplay(t, height, support, { compliant = false, sprung = false, frontPlanform, lateral = 0.65 } = {}) {
  const scene = mappedPoleScene(34);
  Object.assign(scene.actions[0].arrivals[0], { length_m: 4.5, width_m: 0.4, height_m: height });
  scene.actions[17].physics.objects[0].position_m = [66.3, lateral, 0];
  const crash = crashPhysicsBlock({ breakawayPoles: { "test-pole": {
    fall: true, ground_z_m: 0, tip_diameter_m: 0.09,
    attachments: [{ mass_kg: 12, position_m: [0.30, -0.65, 1.15], size_m: [0.66, 0.32, 0.24] }],
    ...support,
  } } });
  if (compliant) crash.compliant_contact = CAMPBELL;
  if (frontPlanform) crash.front_planform = { striker: frontPlanform };
  if (sprung) {
    crash.front_planform ??= { striker: { corner_width_m: 0.035, corner_setback_m: 0.03, spatial_hull: true } };
    crash.guardrail_vehicle_geometry = { striker: { ...railProbeGeometry(0.225), chassis_width_m: 0.4,
      chassis_front_extension_m: 0.45, chassis_rear_extension_m: 0.45, chassis_front_planform: true } };
    Object.assign(crash.guardrail_vehicle_geometry.striker.wheel_assembly, { unsprung_vertical: true, record_road_support: true });
  }
  return runScene(t, scene, { crash });
}

test("G8 an upright lamp housing can load its fixed support and release the pole", { skip: !cli }, async t => {
  const simulate = (height, anchored, capacity, groupRelease = false) => uprightHousingReplay(t, height, {
    release_work_j: capacity, ...(anchored && { anchored_spatial_contacts: true }), ...(groupRelease && { group_release: true }),
  });
  const legacy = await simulate(1.4, false, 3200);
  const low = await simulate(0.7, true, 3200);
  const held = await simulate(1.4, true, 1e6);
  const inclined = await simulate(1.09, true, 1e6);
  const released = await simulate(1.4, true, 3200);
  const grouped = await simulate(1.4, true, 3200, true);
  const repeat = await simulate(1.4, true, 3200);
  for (const result of [legacy, low, held, inclined, released, grouped, repeat]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.deepEqual(events(legacy.frames, "contact"), []);
  assert.deepEqual(events(low.frames, "contact"), []);
  assert.equal(released.stdout, repeat.stdout);
  const [fixedHit] = events(held.frames, "contact");
  const [inclinedHit] = events(inclined.frames, "contact");
  const [releaseHit] = events(released.frames, "contact");
  const [groupHit] = events(grouped.frames, "contact");
  assert.equal(fixedHit?.source, "anchored_pole");
  assert.equal(inclinedHit?.source, "anchored_pole");
  assert.equal(releaseHit?.source, "breakaway_pole");
  assert.equal(groupHit?.source, "breakaway_pole");
  assert.equal(releaseHit.contact_time_ns, fixedHit.contact_time_ns);
  assert.equal(groupHit.contact_time_ns, releaseHit.contact_time_ns);
  for (const hit of [fixedHit, releaseHit, groupHit]) {
    assert.equal(hit.object_id, "test-pole");
    assert.ok(hit.position_m[2] > 1.03 && hit.position_m[2] < 1.27);
    close(Math.hypot(...hit.normal_xyz), 1, "unit housing contact normal");
    assert.ok(hit.normal_impulse_ns > 0);
  }
  assert.equal(fixedHit.breakaway_work_j, undefined);
  close(inclinedHit.position_m[2], 1.09, "the roof meets the lower curved shell", 2e-5);
  assert.ok(inclinedHit.contact_time_ns > fixedHit.contact_time_ns && Math.abs(inclinedHit.normal_xyz[2]) > 0.1);
  close(releaseHit.breakaway_work_j, 3200, "individual support work");
  close(groupHit.breakaway_work_j, 3200, "group support work");
  assert.equal(poleAt(held.frames, fixedHit.tick).pole_fall, undefined);
  assert.equal(poleAt(released.frames, releaseHit.tick - 1).pole_fall, undefined);
  assert.ok(poleAt(released.frames, releaseHit.tick).pole_fall);
  t.diagnostic(`Upright contact at ${(releaseHit.contact_time_ns / 1e6).toFixed(3)} ms, z=${releaseHit.position_m[2].toFixed(3)} m, normal impulse ${releaseHit.normal_impulse_ns.toFixed(2)} N s`);
});

test("G8 a capped tubular attachment releases its fixed pole and keeps its native pose in replay", { skip: !cli }, async t => {
  const position_m = [0.30, -0.65, 1.15], axis_m = [0.66, 0, 0], diameter_m = 0.24;
  const mass = { mass_kg: 12, position_m };
  const tube = { axis_m, diameter_m, inner_diameter_m: 0.16 };
  const simulate = attachment => uprightHousingReplay(t, 1.4, {
    release_work_j: 3200, anchored_spatial_contacts: true, attachments: [attachment],
  });
  const point = await simulate(mass), cylinder = await simulate({ ...mass, tube });
  assert.equal(point.run.status, 0, point.run.stderr);
  assert.equal(cylinder.run.status, 0, cylinder.run.stderr);
  assert.deepEqual(events(point.frames, "contact"), []);
  const [hit] = events(cylinder.frames, "contact");
  assert.equal(hit?.source, "breakaway_pole");
  assert.equal(hit.object_id, "test-pole");
  close(hit.position_m[0], 66.27, "the car strikes the first circular cap", 2e-5);
  const fixed = poleAt(cylinder.frames, hit.tick - 1), released = poleAt(cylinder.frames, hit.tick);
  assert.deepEqual(fixed.pole_tubes, [{ position_m, axis_m, diameter_m }]);
  assert.deepEqual(released.pole_tubes, fixed.pole_tubes);
  assert.notDeepEqual(released.pole_orientation_wxyz, fixed.pole_orientation_wxyz);
  close(Math.hypot(...released.pole_orientation_wxyz), 1, "normalized shaft quaternion");
  const invalid = await simulate({ ...mass, tube: { ...tube, axis_m: [0, 0, 0] } });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /\.tube: expected a finite nonzero axis/);
});

test("G8 a finite angled housing pulse crosses traffic ticks before releasing its support", { skip: !cli }, async t => {
  const work = 3200, stiffness = 120_000, fixedStiffness = 1_200_000;
  const support = { release_work_j: work, anchored_spatial_contacts: true };
  const instant = await uprightHousingReplay(t, 1.09, support, { compliant: true });
  const spring = { ...support, compression_stiffness_n_per_m: stiffness };
  const finite = await uprightHousingReplay(t, 1.09, spring);
  const repeat = await uprightHousingReplay(t, 1.09, spring);
  const fixed = await uprightHousingReplay(t, 1.09, { ...support, release_work_j: 1e6, compression_stiffness_n_per_m: fixedStiffness });
  for (const { run } of [instant, finite, repeat, fixed]) assert.equal(run.status, 0, run.stderr);
  assert.equal(finite.stdout, repeat.stdout);
  const release = result => events(result.frames, "contact").filter(event => event.source === "breakaway_pole");
  const [rigid] = release(instant), [hit] = release(finite);
  const [held] = events(fixed.frames, "contact").filter(event => event.source === "anchored_pole");
  assert.ok(rigid && hit && held);
  assert.equal(release(finite).length, 1);
  assert.equal(release(fixed).length, 0);
  assert.equal(hit.object_id, "test-pole");
  assert.equal(held.object_id, "test-pole");
  assert.deepEqual(hit.normal_xyz, rigid.normal_xyz);
  assert.deepEqual(held.normal_xyz, rigid.normal_xyz);
  const [nx, ny, nz] = hit.normal_xyz;
  close(ny, 0, "centered transverse witness");
  assert.ok(Math.abs(nz) > 0.1);
  const effectiveMass = CAR.mass / (nx * nx);
  const speed = hit.closing_speed_mps;
  const duration = Math.asin(Math.sqrt(2 * work / (effectiveMass * speed * speed))) / Math.sqrt(stiffness / effectiveMass);
  close(hit.breakaway_compression_s, duration, "analytic angled release duration", 1e-8);
  close((hit.contact_time_ns - rigid.contact_time_ns) / 1e9, duration, "delayed release timing", 1e-7);
  close(hit.breakaway_work_j, work, "one release work budget");
  const loading = frameRows(finite.frames).filter(({ observation }) => observation.time_ns > rigid.contact_time_ns &&
    observation.time_ns < hit.contact_time_ns);
  assert.ok(loading.length > 0, "the pulse is still loading in at least one traffic frame");
  for (const { observation } of loading) {
    assert.equal(poleAt(finite.frames, observation.tick).pole_fall, undefined);
    assert.equal(agentAt(finite.frames, observation.tick, "striker").physics_state, "moving");
  }
  assert.ok(poleAt(finite.frames, hit.tick).pole_fall);
  assert.equal(poleAt(fixed.frames, held.tick).pole_fall, undefined);
  assert.equal(held.contact_pulse?.interrupted, false);
  assert.ok(held.contact_pulse?.duration_s > 0.04);
  close(held.contact_pulse.peak_compression_m, speed / Math.sqrt(fixedStiffness / effectiveMass), "fixed angled peak compression", 1e-8);
  t.diagnostic(`Inclined normal z=${nz.toFixed(3)}; release after ${(duration * 1000).toFixed(3)} ms; held pulse ${(held.contact_pulse.duration_s * 1000).toFixed(3)} ms`);
});

test("G8 finite housing contact loads a sprung vehicle before the pole releases", { skip: !cli }, async t => {
  const work = 8500;
  const support = { release_work_j: work, anchored_spatial_contacts: true, compression_stiffness_n_per_m: 400_000 };
  const { run, frames } = await uprightHousingReplay(t, 1.09, support, { sprung: true });
  assert.equal(run.status, 0, run.stderr);
  const hits = events(frames, "contact").filter(event => event.source === "breakaway_pole");
  assert.equal(hits.length, 1, JSON.stringify(events(frames, "contact")));
  const [hit] = hits;
  const onset = hit.contact_time_ns - hit.breakaway_compression_s * 1e9;
  assert.ok(hit.breakaway_compression_s > 0.02 && Math.abs(hit.normal_xyz[2]) > 0.3, JSON.stringify(hit));
  const loading = frameRows(frames).filter(({ observation }) => onset < observation.time_ns && observation.time_ns < hit.contact_time_ns);
  assert.ok(loading.length > 0);
  const { tick } = loading.at(-1).observation;
  const vehicle = agentAt(frames, tick, "striker");
  assert.equal(poleAt(frames, tick).pole_fall, undefined);
  assert.ok(Math.abs(vehicle.suspension_heave_m) > 0.001 && Math.abs(vehicle.pitch_rad) > 0.0002, JSON.stringify(vehicle));
  for (const frame of loading) {
    const striker = frame.observation.agents.find(agent => agent.id === "striker");
    assert.ok(striker.suspension_geometry.wheels.every(wheel => Number.isFinite(wheel.road_support.normal_force_n)));
  }
  assert.ok(poleAt(frames, hit.tick).pole_fall);
  close(hit.breakaway_work_j, work, "sprung fracture work");
  t.diagnostic(`Sprung load ${(hit.breakaway_compression_s * 1000).toFixed(3)} ms; heave while loading ${(vehicle.suspension_heave_m * 1000).toFixed(2)} mm`);
});

test("G8 a released pole continues to load the sprung vehicle before separating", { skip: !cli }, async t => {
  const scene = mappedPoleScene(50);
  scene.map.lanes[0].centerline_m = [[0, 0, 0], [900, 0, 0]];
  Object.assign(scene.actions[0].arrivals[0], { length_m: 4.5, width_m: 1.5, height_m: 1.4 });
  const support = { release_work_j: 3200, fall: true, ground_z_m: 0, tip_diameter_m: 0.09,
    anchored_spatial_contacts: true, compression_stiffness_n_per_m: 120_000 };
  const model = { stiffness_n_per_m: 75_000, damping_ns_per_m: 1200, compression_limit_m: 0.18 };
  const simulate = config => {
    const crash = crashPhysicsBlock({ breakawayPoles: { "test-pole": config } });
    crash.front_planform = { striker: { corner_width_m: 0.035, corner_setback_m: 0.03, spatial_hull: true } };
    const geometry = railProbeGeometry(0.225);
    Object.assign(geometry, { chassis_width_m: 1.4, chassis_front_extension_m: 0.45, chassis_rear_extension_m: 0.45,
      chassis_front_planform: true });
    Object.assign(geometry.wheel_assembly, { unsprung_vertical: true, record_road_support: true });
    crash.guardrail_vehicle_geometry = { striker: geometry };
    return runScene(t, scene, { crash });
  };
  const legacy = await simulate(support);
  const result = await simulate({ ...support, released_contact: model });
  const repeat = await simulate({ ...support, released_contact: model });
  for (const replay of [legacy, result, repeat]) assert.equal(replay.run.status, 0, replay.run.stderr);
  assert.equal(result.stdout, repeat.stdout);
  const found = events(result.frames, "contact");
  const [release] = found.filter(event => event.source === "breakaway_pole");
  const oldRelease = events(legacy.frames, "contact").find(event => event.source === "breakaway_pole");
  assert.equal(release.contact_time_ns, oldRelease.contact_time_ns);
  assert.equal(release.breakaway_work_j, oldRelease.breakaway_work_j);
  assert.ok(release.normal_impulse_ns < oldRelease.normal_impulse_ns);
  const [pulse] = found.filter(event => event.source === "fallen_pole" && event.contact_pulse);
  assert.ok(pulse, JSON.stringify(found));
  close(pulse.contact_pulse.duration_s, (pulse.contact_time_ns - release.contact_time_ns) / 1e9, "finite interval after fracture", 2e-9);
  assert.ok(pulse.contact_pulse.duration_s > 0.005 && pulse.normal_impulse_ns > 0);
  assert.ok(pulse.contact_pulse.peak_compression_m > 0 && pulse.contact_pulse.peak_compression_m <= model.compression_limit_m);
  assert.equal(pulse.contact_pulse.interrupted, false);
  assert.ok(pulse.contact_pulse.last_load_time_ns > release.contact_time_ns);
  assert.ok(pulse.contact_pulse.last_load_time_ns <= pulse.contact_time_ns);
  close(Math.hypot(...pulse.normal_xyz), 1, "net three-dimensional normal", 1e-10);
  const loading = poleAt(result.frames, release.tick + 3).pole_released_contact;
  close(loading.start_time_ns, release.contact_time_ns, "ongoing load starts at fracture", 3e-9);
  assert.ok(loading.last_load_time_ns > loading.start_time_ns);
  assert.ok(loading.normal_impulse_on_pole_ns[0] > 0 && loading.compression_m > 0);
  assert.equal(poleAt(result.frames, pulse.tick + 1).pole_released_contact, undefined);
  const plastic = await simulate({ ...support, released_contact: { stiffness_n_per_m: 300_000, damping_ns_per_m: 1200,
    compression_limit_m: 0.45, crush: { yield_force_n: 10_000, loading_stiffness_n_per_m: 40_000 } } });
  assert.equal(plastic.run.status, 0, plastic.run.stderr);
  const crushed = events(plastic.frames, "contact").find(event => event.source === "fallen_pole" && event.contact_pulse);
  assert.ok(crushed, JSON.stringify(events(plastic.frames, "contact")));
  const actorSide = crushed.agent_ids.indexOf("striker");
  assert.ok(crushed.contact_pulse.permanent_shortening_m[actorSide] > 0.03);
  assert.equal(crushed.contact_pulse.permanent_shortening_m[1 - actorSide], 0);
  const state = frameRows(plastic.frames).map(({ observation }) =>
    observation.physics_objects?.find(object => object.id === "test-pole")?.pole_released_contact?.crush);
  assert.ok(state.some(sample => sample?.elastic_compression_m > 0 && sample.plastic_work_j > 0));
  const lastActor = agentAt(plastic.frames, 50, "striker");
  close(lastActor.body_bounds_m.max[0], 2.25 - crushed.contact_pulse.permanent_shortening_m[actorSide],
    "permanent shortening persists after the pole separates", 1e-6);
  const invalid = await simulate({ ...support, anchored_spatial_contacts: false, released_contact: model });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /released_contact: requires anchored spatial compression/);
  const invalidCrush = await simulate({ ...support, released_contact: { ...model, crush: {
    yield_force_n: 5000, loading_stiffness_n_per_m: model.stiffness_n_per_m,
  } } });
  assert.notEqual(invalidCrush.run.status, 0);
  assert.match(invalidCrush.run.stderr, /crush: yield must occur before the compression limit/);
  t.diagnostic(`Released pulse ${(pulse.contact_pulse.duration_s * 1000).toFixed(2)} ms, ${pulse.normal_impulse_ns.toFixed(2)} N s`);
});

test("G8 one vehicle can load two housings on the same fixed pole in traffic replay", { skip: !cli }, async t => {
  const work = 6400, stiffness = 120_000;
  const simulate = (gap, releasedContact) => {
    const size_m = [0.66, 0.32, 0.24];
    return uprightHousingReplay(t, 1.4, {
      release_work_j: work, anchored_spatial_contacts: true, compression_stiffness_n_per_m: stiffness, group_release: true,
      ...(releasedContact ? { released_contact: releasedContact } : {}),
      attachments: [
        { mass_kg: 12, position_m: [0.30, -0.65, 0.435], size_m },
        { mass_kg: 12, position_m: [0.30 + gap, -0.65, 1.15], size_m },
      ],
    });
  };
  for (const gap of [0, 0.08]) {
    const replay = await simulate(gap);
    assert.equal(replay.run.status, 0, replay.run.stderr);
    if (gap) {
      const repeat = await simulate(gap);
      assert.equal(repeat.run.status, 0, repeat.run.stderr);
      assert.equal(repeat.stdout, replay.stdout);
    }
    const contacts = events(replay.frames, "contact");
    const hits = contacts.filter(hit => hit.source === "breakaway_pole").sort((a, b) => a.position_m[2] - b.position_m[2]);
    assert.equal(hits.length, 2, JSON.stringify(contacts));
    const [lower, upper] = hits;
    assert.equal(lower.contact_time_ns, upper.contact_time_ns);
    assert.ok(hits.every(hit => hit.object_id === "test-pole" && hit.agent_ids.includes("striker") && hit.breakaway_compression_s > 0.01));
    close(upper.position_m[2] - lower.position_m[2], 0.715, "both housing contact points are preserved", 2e-5);
    close(lower.breakaway_work_j + upper.breakaway_work_j, work, "one fracture budget for the same vehicle");
    if (gap) {
      assert.ok(lower.breakaway_work_j > upper.breakaway_work_j + 500);
      assert.ok(lower.breakaway_compression_s > upper.breakaway_compression_s + 0.004);
    } else {
      close(lower.breakaway_work_j, work / 2, "simultaneous symmetric loads", 0.2);
      close(lower.breakaway_compression_s, upper.breakaway_compression_s, "simultaneous onsets", 1e-9);
    }
    assert.equal(poleAt(replay.frames, lower.tick - 1).pole_fall, undefined);
    assert.ok(poleAt(replay.frames, lower.tick).pole_fall);
    t.diagnostic(`Same car, two heights: ${(lower.breakaway_compression_s * 1000).toFixed(3)} / ${(upper.breakaway_compression_s * 1000).toFixed(3)} ms, ` +
      `${lower.breakaway_work_j.toFixed(2)} + ${upper.breakaway_work_j.toFixed(2)} J`);
  }
  const replay = await simulate(0, { stiffness_n_per_m: 150_000, damping_ns_per_m: 1500, compression_limit_m: 0.30 });
  assert.equal(replay.run.status, 0, replay.run.stderr);
  const contacts = events(replay.frames, "contact");
  const pulses = contacts.filter(hit => hit.source === "fallen_pole" && hit.contact_pulse).sort((a, b) => a.position_m[2] - b.position_m[2]);
  assert.equal(pulses.length, 2, JSON.stringify(contacts));
  assert.ok(pulses[1].position_m[2] - pulses[0].position_m[2] > 0.60, JSON.stringify(pulses));
  assert.ok(pulses.every(hit => hit.contact_pulse.duration_s > 0.005 && hit.normal_impulse_ns > 0));
  assert.ok(frameRows(replay.frames).some(({ observation }) => observation.physics_objects?.some(object =>
    object.id === "test-pole" && object.pole_released_contact?.active_patches === 2)));
});

test("G8 two pole housings leave separate height-banded plastic impressions", { skip: !cli }, async t => {
  const corner = { corner_width_m: 0.035, corner_setback_m: 0.03 };
  const frontPlanform = { ...corner, spatial_hull: true, height_bands: [0.62, 0.94, 1.4].map(upper_height_m => ({
    ...corner, upper_height_m,
  })) };
  const attachments = [0.435, 1.15].map(z => ({
    mass_kg: 12, position_m: [0.30, -0.65, z], size_m: [0.66, 0.32, 0.24],
  }));
  const simulate = (height_banded, sprung) => uprightHousingReplay(t, 1.4, {
    release_work_j: 6400, anchored_spatial_contacts: true, compression_stiffness_n_per_m: 120_000, group_release: true,
    attachments, released_contact: { stiffness_n_per_m: 240_000, damping_ns_per_m: 800, compression_limit_m: 0.25,
      crush: { yield_force_n: 3500, loading_stiffness_n_per_m: 100_000, height_banded } },
  }, { frontPlanform, sprung });
  const invalid = await simulate("true", false);
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /crush\.height_banded: expected a boolean/);
  for (const sprung of [false, true]) {
    const whole = await simulate(false, sprung), banded = await simulate(true, sprung);
    for (const replay of [whole, banded]) assert.equal(replay.run.status, 0, replay.run.stderr);
    const lastTick = frameRows(banded.frames).at(-1).observation.tick;
    const final = agentAt(banded.frames, lastTick, "striker");
    assert.equal(agentAt(whole.frames, lastTick, "striker").height_localized_crush_m, undefined);
    const impacts = events(banded.frames, "contact").filter(hit => hit.source === "fallen_pole" && hit.contact_pulse);
    assert.ok(impacts.length >= 2, JSON.stringify(impacts));
    const imprints = final.height_localized_crush_m;
    assert.deepEqual(imprints.map(layer => layer.height_m), [[0, 0.62], [0.94, 1.4]], JSON.stringify(imprints));
    for (const layer of imprints) {
      assert.ok(layer.front.profile_m.every(([, depth]) => depth > 0.01), JSON.stringify(layer));
      assert.equal(layer.rear, undefined);
    }
    close(final.body_bounds_m?.max[0] ?? final.length_m / 2, 2.25, "the middle panel retains its full front reach");
    const depths = imprints.map(layer => 1e3 * layer.front.profile_m[0][1]);
    t.diagnostic(`${sprung ? "Sprung" : "Rigid"} front: ${depths.map(depth => depth.toFixed(2)).join(" / ")} mm`);
    // Each band keeps the depth of the contact that struck it, not of the other housing's contact.
    for (const layer of imprints) {
      const struck = impacts.filter(hit => hit.position_m[2] >= layer.height_m[0] && hit.position_m[2] < layer.height_m[1]);
      const own = Math.max(...struck.map(hit => Math.max(...hit.contact_pulse.permanent_shortening_m ?? [0])));
      close(layer.front.profile_m[0][1], own, `band ${layer.height_m} keeps its own contact's depth`, 2e-3);
    }
  }
});

test("G8 a pole across a protruding height band crushes the front once, not once per band", { skip: !cli }, async t => {
  const corner = { corner_width_m: 0.035, corner_setback_m: 0.03 };
  const setback = 0.05;
  // Only the middle band reaches the nose; the bands above and below it sit behind it.
  const frontPlanform = { ...corner, spatial_hull: true, height_bands: [
    { ...corner, upper_height_m: 0.62, nose_setback_m: setback },
    { ...corner, upper_height_m: 0.68 },
    { ...corner, upper_height_m: 1.4, nose_setback_m: setback },
  ] };
  const simulate = height_banded => uprightHousingReplay(t, 1.4, {
    release_work_j: 6400, anchored_spatial_contacts: true, compression_stiffness_n_per_m: 120_000, group_release: true,
    attachments: [], released_contact: { stiffness_n_per_m: 240_000, damping_ns_per_m: 800, compression_limit_m: 0.6,
      crush: { yield_force_n: 3500, loading_stiffness_n_per_m: 100_000, height_banded } },
  }, { frontPlanform, lateral: 0 });
  const whole = await simulate(false), banded = await simulate(true);
  for (const replay of [whole, banded]) assert.equal(replay.run.status, 0, replay.run.stderr);
  const crush = replay => frameRows(replay.frames).map(({ observation }) =>
    observation.physics_objects?.find(object => object.id === "test-pole")?.pole_released_contact?.crush).filter(Boolean).at(-1);
  const reference = crush(whole), result = crush(banded);
  assert.ok(reference?.plastic_work_j > 0 && result?.plastic_work_j > 0, "both replays crush the front");
  // One contact follows one force law, so its plastic work is fixed by the permanent depth it leaves.
  const law = depth => 3500 * depth + 100_000 * depth ** 2 / (2 * (1 - 100_000 / 240_000));
  for (const [name, value] of [["whole", reference], ["banded", result]]) {
    close(value.plastic_work_j / law(value.permanent_shortening_m), 1, `${name}: plastic work matches the depth left`, 0.03);
  }
  const final = agentAt(banded.frames, frameRows(banded.frames).at(-1).observation.tick, "striker");
  const depth = height => final.height_localized_crush_m.find(layer => layer.height_m[0] <= height && height < layer.height_m[1])
    ?.front?.profile_m[0][1] ?? 0;
  const [lower, middle, upper] = [0.3, 0.65, 1.0].map(depth);
  assert.ok(middle > setback, `the pole passes the set-back faces: ${middle}`);
  // The permanent travel is left on the deepest face. The others follow the tilting pole's shape behind it.
  const faces = [lower + setback, middle, upper + setback];
  close(Math.max(...faces), result.permanent_shortening_m, "the deepest face carries the reported shortening", 2e-3);
  assert.ok(Math.max(...faces) - Math.min(...faces) < 0.05, `the faces follow one pole: ${faces}`);
  assert.ok(lower > 0 && upper > 0, "the pole reaches the set-back faces");
  t.diagnostic(`bands ${lower.toFixed(4)} / ${middle.toFixed(4)} / ${upper.toFixed(4)} m, work ${result.plastic_work_j.toFixed(0)} vs ${reference.plastic_work_j.toFixed(0)} J`);
});

test("G8 one vehicle loads two different fixed poles and their bases fracture separately", { skip: !cli }, async t => {
  const lowWork = 3200;
  const simulate = (gap, highWork) => {
    const scene = mappedPoleScene(68);
    scene.manifest.step_ns = 10_000_000;
    Object.assign(scene.actions[0].arrivals[0], { length_m: 4.5, width_m: 0.4, height_m: 1.4 });
    const objects = scene.actions[17].physics.objects;
    objects[0].position_m = [66.3, 1.8, 0.1016];
    const other = "second-pole";
    objects.push({ ...objects[0], id: other, position_m: [66.3 + gap, -1.8, 0.1016] });
    const support = (work, lateral, elevation) => ({
      release_work_j: work, fall: true, anchored_spatial_contacts: true, compression_stiffness_n_per_m: 120_000,
      group_release: true, ground_z_m: 0, tip_diameter_m: 0.09,
      attachments: [{ mass_kg: 12, position_m: [0.30, lateral, elevation], size_m: [0.66, 0.32, 0.24] }],
    });
    const crash = crashPhysicsBlock({ breakawayPoles: { "test-pole": support(lowWork, -1.8, 0.435),
      [other]: support(highWork, 1.8, 1.15) } });
    return runScene(t, scene, { crash });
  };
  for (const [gap, highWork] of [[0, lowWork], [0.08, 9600]]) {
    const replay = await simulate(gap, highWork);
    assert.equal(replay.run.status, 0, replay.run.stderr);
    const contacts = events(replay.frames, "contact");
    const hits = contacts.filter(hit => hit.source === "breakaway_pole");
    assert.equal(hits.length, 2, JSON.stringify(contacts));
    const low = hits.find(hit => hit.object_id === "test-pole"), high = hits.find(hit => hit.object_id === "second-pole");
    assert.ok(low && high && hits.every(hit => hit.agent_ids.includes("striker") && hit.breakaway_compression_s > 0.01));
    close(low.breakaway_work_j, lowWork, "independent lower base budget");
    close(high.breakaway_work_j, highWork, "independent upper base budget");
    close(high.position_m[2] - low.position_m[2], 0.715, "contact locations on the two housings", 2e-5);
    if (!gap) {
      assert.equal(high.contact_time_ns, low.contact_time_ns);
    } else {
      assert.ok(high.contact_time_ns > low.contact_time_ns + 10e6);
      const between = frameRows(replay.frames).filter(({ observation }) =>
        low.contact_time_ns < observation.time_ns && observation.time_ns < high.contact_time_ns);
      assert.ok(between.length > 0);
      for (const { observation } of between) {
        assert.ok(observation.physics_objects.find(object => object.id === "test-pole").pole_fall);
        assert.equal(observation.physics_objects.find(object => object.id === "second-pole").pole_fall, undefined);
      }
      const repeat = await simulate(gap, highWork);
      assert.equal(repeat.run.status, 0, repeat.run.stderr);
      assert.equal(repeat.stdout, replay.stdout);
    }
    assert.ok(frameRows(replay.frames).at(-1).observation.physics_objects.find(object => object.id === "second-pole").pole_fall);
    t.diagnostic(`Separate bases: ${(low.breakaway_compression_s * 1000).toFixed(3)} and ${(high.breakaway_compression_s * 1000).toFixed(3)} ms of compression; ` +
      `${((high.contact_time_ns - low.contact_time_ns) / 1e6).toFixed(3)} ms between releases`);
  }
});

test("G8 overlapping housing pulses charge one support budget across traffic ticks", { skip: !cli }, async t => {
  const work = 14000, stiffness = 200_000, step = 20_000_000, delay = 0.02, speed = 4;
  const run = (staggered, finite, stiffnessValue = stiffness) => {
    const scene = opposedPoleScene(125);
    scene.manifest.step_ns = step;
    for (const row of scene.actions[0].arrivals) Object.assign(row, { width_m: 0.4, height_m: 1.4 });
    if (staggered) scene.actions[0].arrivals[1].entry_front_s_m -= delay * speed;
    scene.actions[3].physics.objects[0].position_m[1] = 1.2;
    const crash = crashPhysicsBlock({ breakawayPoles: { "test-pole": {
      fall: true, group_release: true, anchored_spatial_contacts: true, ground_z_m: 0, tip_diameter_m: 0.09,
      release_work_j: finite ? work : 1e6, attachments: [{ mass_kg: 12, position_m: [0, -1.2, 1.15], size_m: [0.66, 0.32, 0.24] }],
      ...(finite ? { compression_stiffness_n_per_m: stiffnessValue } : {}),
    } } });
    if (!finite) crash.compliant_contact = CAMPBELL;
    return runScene(t, scene, { crash });
  };
  const simultaneous = await run(false, true), staggered = await run(true, true), repeat = await run(true, true);
  const rigid = await run(false, false), rigidStaggered = await run(true, false);
  const interrupted = await run(false, true, 80_000);
  for (const result of [simultaneous, staggered, repeat, rigid, rigidStaggered, interrupted]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(staggered.stdout, repeat.stdout);
  const releases = replay => events(replay.frames, "contact").filter(event => event.source === "breakaway_pole");
  const frequency = Math.sqrt(stiffness / CAR.mass);
  const carId = hit => hit.agent_ids.find(id => id !== "test-pole");
  for (const [replay, control, staged] of [[simultaneous, rigid, false], [staggered, rigidStaggered, true]]) {
    const hits = releases(replay);
    assert.equal(hits.length, 2, JSON.stringify(events(replay.frames, "contact")));
    const controlHits = events(control.frames, "contact").filter(hit => hit.source === "anchored_pole");
    assert.equal(controlHits.length, 2);
    const onset = Math.min(...controlHits.map(hit => hit.contact_time_ns));
    const lag = (Math.max(...controlHits.map(hit => hit.contact_time_ns)) - onset) / 1e9;
    assert.ok(staged ? lag > 0.015 : lag < 1e-8);
    const energies = new Map(hits.map(hit => [carId(hit), 0.5 * CAR.mass * hit.closing_speed_mps ** 2]));
    const starts = new Map(controlHits.map(hit => [carId(hit), (hit.contact_time_ns - onset) / 1e9]));
    const contributed = (id, time) => energies.get(id) * Math.sin(frequency * Math.max(0, time - starts.get(id))) ** 2;
    let lower = lag, upper = Math.PI / (2 * frequency);
    for (let iteration = 0; iteration < 40; iteration++) {
      const middle = (lower + upper) / 2;
      if (hits.reduce((total, hit) => total + contributed(carId(hit), middle), 0) >= work) upper = middle;
      else lower = middle;
    }
    const at = upper;
    close((hits[0].contact_time_ns - onset) / 1e9, at, "analytic shared release delay", 2e-6);
    assert.equal(hits[0].contact_time_ns, hits[1].contact_time_ns);
    close(hits.reduce((sum, hit) => sum + hit.breakaway_work_j, 0), work, "one support budget");
    for (const hit of hits) {
      const age = at - starts.get(carId(hit));
      assert.equal(hit.object_id, "test-pole");
      close(hit.breakaway_compression_s, age, "age of each pulse at the cut", 2e-6);
      close(hit.breakaway_work_j, contributed(carId(hit), at), "work contributed by each spring", 3e-5);
    }
    const loading = frameRows(replay.frames).filter(({ observation }) => observation.time_ns > onset + lag * 1e9 &&
      observation.time_ns < hits[0].contact_time_ns);
    assert.ok(loading.length >= 2 && loading.every(({ observation }) => !poleAt(replay.frames, observation.tick).pole_fall));
    assert.ok(poleAt(replay.frames, hits[0].tick).pole_fall);
    t.diagnostic(`Onset gap ${(lag * 1000).toFixed(0)} ms; shared release after ${(at * 1000).toFixed(3)} ms; work ${hits.map(hit => hit.breakaway_work_j.toFixed(1)).join(" + ")} J`);
  }
  const interruptedHits = events(interrupted.frames, "contact");
  const direct = interruptedHits.find(hit => hit.kind === "head_on");
  assert.ok(direct);
  const cutOff = interruptedHits.filter(hit => hit.source === "anchored_pole");
  assert.equal(cutOff.length, 2);
  assert.ok(cutOff.every(hit => hit.contact_pulse?.interrupted && hit.contact_time_ns === direct.contact_time_ns));
  assert.deepEqual(releases(interrupted), []);
});

test("G8 a released tapered pole hits the moving car roof with a vertical impulse", { skip: !cli }, async t => {
  const scene = mappedPoleScene(80);
  const drive = (spatial, fall = true, frontPlanform) => runScene(t, scene, { crash: crashPhysicsBlock({
    frontPlanform, breakawayPoles: { "test-pole": {
      release_work_j: 3200, fall, ...(fall ? { tip_diameter_m: 0.09, ground_z_m: 0, fall_lane_road: true } : {}),
      ...(spatial && { fall_spatial_contacts: true }),
    },
  } }) });
  const reference = await drive(false), actual = await drive(true), repeat = await drive(true);
  for (const replay of [reference, actual, repeat]) assert.equal(replay.run.status, 0, replay.run.stderr);
  assert.equal(repeat.stdout, actual.stdout);
  const release = result => events(result.frames, "contact").find(hit => hit.source === "breakaway_pole");
  assert.ok(release(reference));
  assert.deepEqual(release(actual), release(reference));
  const roofTouch = hit => hit.object_id === "test-pole" && Math.abs(hit.normal_xyz?.[2]) > 0.999;
  assert.equal(events(reference.frames, "contact").some(roofTouch), false);
  const hit = events(actual.frames, "contact").find(roofTouch);
  assert.ok(hit);
  assert.equal(hit.source, "fallen_pole");
  assert.deepEqual(hit.agent_ids, ["striker", "test-pole"]);
  assert.deepEqual(hit.normal_xyz, [0, 0, 1]);
  const car = agentAt(actual.frames, hit.tick, "striker");
  close(hit.position_m[2], car.position_m[2] + car.height_m, "contact point lies on the roof", 2e-6);
  close(hit.contact_time_ns / 1e9, 0.699848867, "roof impact time", 3e-6);
  close(hit.normal_impulse_ns, 849.224, "roof receives the vertical pole impulse", 3e-5);
  const before = poleAt(actual.frames, hit.tick - 1), after = poleAt(actual.frames, hit.tick);
  assert.equal(after.pole_fall.ground_normal_impulse_ns, 0);
  assert.ok(after.pole_fall.tip_position_m[2] < before.pole_fall.tip_position_m[2]);
  assert.ok(poleAt(actual.frames, hit.tick + 1).pole_fall.tip_position_m[2] > after.pole_fall.tip_position_m[2] + 0.05);
  const invalid = await drive(true, false);
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /fall_spatial_contacts: requires fall to be enabled/);
  t.diagnostic(`Roof at ${hit.position_m[2].toFixed(3)} m struck at ${(hit.contact_time_ns / 1e6).toFixed(3)} ms with ${hit.normal_impulse_ns.toFixed(2)} N s`);

  const corners = { corner_width_m: 0.20, corner_setback_m: 0.17 };
  const loft = { striker: { ...corners, spatial_hull: true, height_bands: [
    { ...corners, upper_height_m: 0.60 },
    { ...corners, upper_height_m: 0.87, nose_setback_m: 0.26, rear_setback_m: 0.23, side_inset_m: 0.04 },
    { ...corners, upper_height_m: CAR.height, nose_setback_m: 1.06, rear_setback_m: 1.55, side_inset_m: 0.23 },
  ] } };
  const loftControl = await drive(false, true, loft), loftImpact = await drive(true, true, loft);
  for (const replay of [loftControl, loftImpact]) assert.equal(replay.run.status, 0, replay.run.stderr);
  assert.deepEqual(release(loftImpact), release(loftControl));
  const tilted = events(loftImpact.frames, "contact").find(event => event.source === "fallen_pole");
  assert.ok(tilted?.normal_xyz[2] > 0.98 && tilted.normal_xyz[0] < -0.15);
  close(tilted.contact_time_ns / 1e9, 0.725812736, "tapered vehicle shell contact time", 3e-6);
  close(tilted.position_m[2], CAR.height, "contact on the rear edge of the narrowed roof", 2e-6);
  t.diagnostic(`Narrower roof struck at ${(tilted.contact_time_ns / 1e6).toFixed(3)} ms with normal ${tilted.normal_xyz.map(x => x.toFixed(3)).join(", ")}`);
});

test("G8 a later vehicle encounters the fallen shaft beyond the original base", { skip: !cli }, async t => {
  const scene = poleScene();
  scene.actions[24] = { target_tick: 25, physics: { cleared: ["striker"] } };
  for (const action of scene.actions.slice(25)) delete action.accelerations;
  scene.actions[31].arrivals = [arrival("later", "main", 50, 10)];
  for (const action of scene.actions.slice(32)) action.accelerations = [{ agent_id: "later", acceleration_mps2: 0 }];
  const { run, frames } = await runScene(t, scene, { crash: breakawayBlock(3200, true) });
  assert.equal(run.status, 0, run.stderr);
  const settled = poleAt(frames, 31);
  assert.equal(settled.physics_state, "settled");
  assert.equal(agentAt(frames, 31, "striker"), undefined);
  const later = events(frames, "contact").find(row => row.agent_ids.includes("later") && row.agent_ids.includes("test-pole"));
  assert.ok(later, JSON.stringify(agentAt(frames, 64, "later")));
  assert.equal(later.kind, "object");
  assert.equal(later.breakaway_work_j, undefined);
  assert.ok(later.position_m[0] > 66.8, JSON.stringify(later));
  assert.ok(Math.abs(later.position_m[0] - settled.pole_fall.tip_position_m[0]) < 0.3);
  assert.equal(poleAt(frames, later.tick).physics_state, "moving");
});

test("G8 a later vehicle loads the fallen shaft with a separate compliant pulse", { skip: !cli }, async t => {
  const scene = poleScene({ duration: 76 });
  scene.actions[6] = { target_tick: 7, physics: { cleared: ["striker"] } };
  for (const action of scene.actions.slice(7)) delete action.accelerations;
  scene.actions[31].arrivals = [arrival("later", "main", 50, 10)];
  for (const action of scene.actions.slice(32)) action.accelerations = [{ agent_id: "later", acceleration_mps2: 0 }];
  const simulate = subsequent_impacts => runScene(t, scene, { crash: crashPhysicsBlock({ breakawayPoles: { "test-pole": {
    release_work_j: 3200, fall: true, ground_z_m: 0, anchored_spatial_contacts: true, compression_stiffness_n_per_m: 120_000,
    released_contact: { stiffness_n_per_m: 200_000, damping_ns_per_m: 600, compression_limit_m: 0.30,
      ...(subsequent_impacts === undefined ? {} : { subsequent_impacts }) },
  } } }) });
  const baseline = await simulate(undefined), actual = await simulate(true), repeat = await simulate(true);
  for (const replay of [baseline, actual, repeat]) assert.equal(replay.run.status, 0, replay.run.stderr);
  assert.equal(actual.stdout, repeat.stdout);
  const contacts = replay => events(replay.frames, "contact");
  const later = replay => contacts(replay).find(row => row.source === "fallen_pole" && row.agent_ids.includes("later"));
  const first = replay => contacts(replay).find(row => row.source === "breakaway_pole");
  assert.deepEqual(first(actual), first(baseline));
  const rigid = later(baseline), compliant = later(actual);
  assert.ok(rigid && compliant, JSON.stringify({ baseline: contacts(baseline), actual: contacts(actual) }));
  assert.equal(rigid.contact_pulse, undefined);
  assert.equal(compliant.breakaway_work_j, undefined);
  assert.ok(compliant.relative_speed_mps + 1e-8 >= compliant.closing_speed_mps);
  const pulse = compliant.contact_pulse;
  assert.ok(pulse?.duration_s > 0.005 && pulse.peak_compression_m > 0 && compliant.normal_impulse_ns > 0);
  assert.equal(pulse.subsequent_pole_impact, true);
  const loading = frameRows(actual.frames).flatMap(({ observation }) => observation.physics_objects ?? [])
    .find(object => object.id === "test-pole" && object.pole_released_contact?.subsequent_impact);
  assert.ok(loading?.pole_released_contact.normal_force_on_pole_n.some(force => force !== 0));
  const onset = compliant.contact_time_ns - pulse.duration_s * 1e9;
  assert.ok(onset > first(actual).contact_time_ns && pulse.last_load_time_ns > onset);
  close(onset, rigid.contact_time_ns, "instantaneous and compliant modes meet the shaft at the same time", 2e-9);
  close(compliant.relative_speed_mps, rigid.relative_speed_mps, "both modes measure initial velocity at the three-dimensional witness", 1e-8);
  assert.equal(poleAt(actual.frames, 31).physics_state, "settled");
  assert.equal(pulse.interrupted, false);
  const invalid = await simulate("true");
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /released_contact\.subsequent_impacts: expected a boolean/);
  t.diagnostic(`Second vehicle contact ${(pulse.duration_s * 1000).toFixed(2)} ms, ${compliant.normal_impulse_ns.toFixed(2)} N s`);
});

test("G8 a configured breakaway pole requires positive fracture work and explicit mass", { skip: !cli }, async t => {
  const work = await runScene(t, poleScene(), { crash: breakawayBlock(0) });
  assert.notEqual(work.run.status, 0);
  assert.match(work.run.stderr, /breakaway_poles.*release_work_j must be positive/);
  const scene = poleScene();
  delete scene.actions[3].physics.objects[0].mass_kg;
  const mass = await runScene(t, scene, { crash: breakawayBlock(3200) });
  assert.notEqual(mass.run.status, 0);
  assert.match(mass.run.stderr, /breakaway_poles.*settled pole with finite positive mass/);
  const boolean = await runScene(t, poleScene(), { crash: breakawayBlock(3200, "true") });
  assert.notEqual(boolean.run.status, 0);
  assert.match(boolean.run.stderr, /breakaway_poles.*optional boolean fall/);
  const group = await runScene(t, poleScene(), { crash: crashPhysicsBlock({
    breakawayPoles: { "test-pole": { release_work_j: 3200, group_release: "true" } },
  }) });
  assert.notEqual(group.run.status, 0);
  assert.match(group.run.stderr, /breakaway_poles.*group_release must be a boolean/);
  const damage = await runScene(t, poleScene(), { crash: crashPhysicsBlock({
    breakawayPoles: { "test-pole": { release_work_j: 3200, damage_work_fraction: 1 } },
  }) });
  assert.notEqual(damage.run.status, 0);
  assert.match(damage.run.stderr, /breakaway_poles.*damage_work_fraction must be in \[0, 1\)/);
  const tilted = poleScene();
  tilted.actions[3].physics.objects[0].pitch_rad = 0.2;
  const upright = await runScene(t, tilted, { crash: breakawayBlock(3200, true) });
  assert.notEqual(upright.run.status, 0);
  assert.match(upright.run.stderr, /breakaway_poles.*expected an upright pole/);
});

test("G8 a pole with spatial fall conserves impact energy and grounds at its rotated extent", { skip: !cli }, async t => {
  const scene = poleScene({ repeat: true, duration: 120 });
  const result = await runScene(t, scene, { crash: breakawayBlock(3200, true) });
  const repeated = await runScene(t, scene, { crash: breakawayBlock(3200, true) });
  for (const replay of [result, repeated]) assert.equal(replay.run.status, 0, replay.run.stderr);
  assert.deepEqual(frameRows(result.frames), frameRows(repeated.frames));
  const { frames } = result;
  const releases = events(frames, "contact").filter(row => row.source === "breakaway_pole");
  assert.equal(releases.length, 1);
  const [hit] = releases;
  const tick = Math.ceil(hit.contact_time_ns / 1e8);
  assert.equal(poleAt(frames, tick - 1).pole_fall, undefined);
  const poleMass = 180, height = 5, depth = 0.3;
  const work = 3200, speed = hit.closing_speed_mps;
  const remainingSpeed = Math.sqrt(speed ** 2 - 2 * work / CAR.mass);
  const inertia = poleMass * (height ** 2 + depth ** 2) / 12;
  const arm = hit.position_m[2] - height / 2;
  const effectiveMass = 1 / (1 / CAR.mass + 1 / poleMass + arm ** 2 / inertia);
  const freeImpulse = 1.2 * remainingSpeed * effectiveMass;
  close(hit.normal_impulse_ns, CAR.mass * (speed - remainingSpeed) + freeImpulse, "normal impulse including the pole's transverse inertia");
  close(hit.dissipated_energy_j, work + 0.5 * effectiveMass * remainingSpeed ** 2 * (1 - 0.2 ** 2), "fracture and restitution energy");
  const fallen = frameRows(frames).map(frame => ({
    tick: frame.observation.tick,
    pole: frame.observation.physics_objects?.find(row => row.id === "test-pole"),
  })).filter(({ pole }) => pole?.pole_fall);
  assert.ok(fallen.length > 5);
  const first = fallen[0].pole;
  assert.ok(first.pole_fall.tip_position_m[0] < first.position_m[0], "the low hit drives the base forward relative to the tip");
  let impulse = 0;
  for (const { pole } of fallen) {
    const axis = pole.pole_fall.tip_position_m.map((value, i) => value - pole.position_m[i]);
    close(Math.hypot(...axis), height, "pole shaft length");
    const crossSectionZ = depth / 2 * Math.abs(Math.sin(pole.pitch_rad));
    assert.ok(Math.min(pole.pole_fall.tip_position_m[2], pole.position_m[2]) >= crossSectionZ - 5e-3);
    assert.ok(pole.pole_fall.ground_normal_impulse_ns >= impulse);
    impulse = pole.pole_fall.ground_normal_impulse_ns;
  }
  const landed = fallen.find(({ pole }) => pole.physics_state === "settled");
  assert.ok(landed, JSON.stringify(fallen.at(-1)));
  assert.ok(Math.abs(landed.pole.pitch_rad + Math.PI / 2) < 0.03);
  assert.ok(landed.pole.pole_fall.ground_normal_impulse_ns > 0);
  assert.ok(landed.pole.blocked_lane_ids.includes("main"));
  assert.deepEqual(fallen.at(-1).pole, landed.pole);
  t.diagnostic(`Pole settled ${(landed.tick / 10 - hit.contact_time_ns / 1e9).toFixed(3)} s after release, at x=${landed.pole.position_m[0].toFixed(3)} m`);
});

function guardrailScene({ yaw = Math.PI / 2, repeat = false, position = [69.4, 0, 0], length = 24, duration = 40, step = 100_000_000 } = {}) {
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: step, duration_ticks: duration });
  const rail = {
    id: "test-rail", kind: "guardrail", physics_state: "settled", position_m: position, yaw_rad: yaw,
    length_m: length, width_m: 0.24, height_m: 0.78,
  };
  scene.actions = Array.from({ length: duration }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("striker", "main", 60, 15)] }),
    ...(index > 0 && { accelerations: [{ agent_id: "striker", acceleration_mps2: 0 }] }),
    ...((index === 3 || (repeat && index === 8)) && { physics: { objects: [rail] } }),
  }));
  return scene;
}

const guardrailBlock = (material = CAMPBELL) => crashPhysicsBlock({ guardrails: { "test-rail": material } });
const railRows = (frames, id = "test-rail") => frameRows(frames).flatMap(frame =>
  (frame.observation.physics_objects ?? []).filter(object => object.id === id));

const runSections = ["left-end", "left-neighbor", "test-rail", "right-neighbor", "right-end"];
const runJoint = 60_000;
function linkedGuardrailScene({ yaw, duration } = {}) {
  const scene = guardrailScene({ yaw, duration });
  const [center] = scene.actions[3].physics.objects;
  const distances = [-24, -16, 0, 16, 24];
  scene.actions[3].physics.objects = runSections.map((id, i) => id === center.id ? center : ({
    ...center, id, length_m: 8,
    position_m: [center.position_m[0] + distances[i] * Math.cos(center.yaw_rad),
      center.position_m[1] + distances[i] * Math.sin(center.yaw_rad), 0],
  }));
  return scene;
}

const linkedGuardrailBlock = (section_ids = runSections, joint_stiffness_n_per_m = runJoint, continuous_profile, joint_failure_force_n) => crashPhysicsBlock({
  guardrails: Object.fromEntries(runSections.map(id => [id, CAMPBELL])),
  guardrailRuns: section_ids ? [{
    section_ids, joint_stiffness_n_per_m,
    ...(continuous_profile === undefined ? {} : { continuous_profile }),
    ...(joint_failure_force_n === undefined ? {} : { joint_failure_force_n }),
  }] : undefined,
});

function dynamicGuardrailScene(duration = 480) {
  const scene = guardrailScene({ length: 8, duration, step: 10_000_000 });
  const [center] = scene.actions[3].physics.objects;
  scene.actions[3].physics.objects = runSections.map((id, i) => ({
    ...center, id, position_m: [center.position_m[0], (i - 2) * center.length_m, 0],
  }));
  return scene;
}

const dynamicGuardrailBlock = (options = {}) => crashPhysicsBlock({
  guardrails: Object.fromEntries(runSections.map(id => [id, { ...CAMPBELL, unloading_stiffness_n_per_m: 80000 }])),
  guardrailRuns: [{ section_ids: runSections, joint_stiffness_n_per_m: runJoint, continuous_profile: true,
    dynamics: { mass_kg_per_m: 85 / 8, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000 }, ...options }],
});

test("G8 a supported W-beam takes up slack and tears at its axial tension limit", { skip: !cli }, async t => {
  const scene = dynamicGuardrailScene(220);
  const law = { stiffness_n_per_m: 4_000_000, slack_m: 0.0015 };
  const simulate = value => {
    const crash = dynamicGuardrailBlock();
    if (value) crash.guardrail_runs[0].dynamics.supported_joint_tension = value;
    return runScene(t, scene, { crash });
  };
  const control = await simulate(), intact = await simulate(law), repeat = await simulate(law);
  for (const result of [control, intact, repeat]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(intact.stdout, repeat.stdout);
  const sections = runSections.map(id => railRows(intact.frames, id));
  const recorded = sections.slice(0, -1).flatMap(rows => rows.map(row => row.guardrail_next_joint_tension));
  assert.ok(recorded.every(Boolean));
  assert.ok(sections.at(-1).every(row => row.guardrail_next_joint_tension === undefined));
  assert.ok(control.frames.every(frame => frame.observation?.physics_objects?.every(row => row.guardrail_next_joint_tension === undefined) ?? true));
  const peak = Math.max(...recorded.map(row => row.tension_n));
  assert.ok(peak > 4_800, `expected a loaded axial link, got ${peak}`);
  assert.ok(recorded.some(row => row.extension_m > 0 && row.extension_m < law.slack_m && row.tension_n === 0));
  for (const row of recorded) {
    const loaded = Math.max(0, row.extension_m - law.slack_m);
    close(row.tension_n, law.stiffness_n_per_m * loaded, "axial force uses only the extension beyond slack");
    close(row.stored_energy_j, row.tension_n * loaded / 2, "reported spring energy");
  }
  for (let i = 0; i + 1 < sections.length; ++i) {
    const thisSide = sections[i].at(-1), nextSide = sections[i + 1].at(-1);
    assert.deepEqual(thisSide.guardrail_profile.stations_m.at(-1), nextSide.guardrail_profile.stations_m[0]);
    assert.equal(thisSide.guardrail_next_joint_tension.tension_n, 0);
  }
  const torn = await simulate({ ...law, failure_tension_n: 4000 });
  assert.equal(torn.run.status, 0, torn.run.stderr);
  const failures = events(torn.frames, "guardrail_joint_failed");
  assert.ok(failures.length > 0);
  for (const failure of failures) {
    assert.equal(failure.source, "supported_joint_tension");
    close(failure.joint_force_n, 4000, "axial fracture resolves within the integration step", 1e-5);
    const extension = failure.joint_extension_m;
    close(extension, law.slack_m + failure.joint_force_n / law.stiffness_n_per_m, "axial fracture extension");
    const transverseSquared = extension * (2 * 8 + extension);
    close(failure.joint_stored_energy_j,
      0.5 * (failure.joint_force_n * (extension - law.slack_m) + runJoint * transverseSquared),
      "fracture removes both the tensile and transverse stored energies", 1e-7);
    assert.equal(railRows(torn.frames, failure.section_ids[0]).at(-1).guardrail_next_joint_tension, undefined);
    assert.equal(describeEvent(failure).label, "護欄接縫拉斷");
  }
  const invalid = await simulate({ ...law, slack_m: -1 });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /supported_joint_tension: .*nonnegative slack/);
  t.diagnostic(`Intact peak ${peak.toFixed(2)} N; first tear at ${(failures[0].failure_time_ns / 1e6).toFixed(3)} ms and ${failures[0].joint_stored_energy_j.toFixed(2)} J stored`);
});

test("G8 a supported guardrail joint yields before unloading and preserves a shared seam", { skip: !cli }, async t => {
  const scene = dynamicGuardrailScene(380);
  const yield_force_n = 4000, post_yield_stiffness_n_per_m = 9000;
  const simulate = (law, fracture) => {
    const crash = dynamicGuardrailBlock();
    const [run] = crash.guardrail_runs;
    if (law) run.dynamics.supported_joint_plasticity = law;
    if (fracture) {
      run.joint_failure_force_n = fracture;
      run.dynamics.event_timed_support_failure = true;
    }
    return runScene(t, scene, { crash });
  };
  const law = { yield_force_n, post_yield_stiffness_n_per_m };
  const baseline = await simulate();
  const actual = await simulate(law), repeat = await simulate(law);
  for (const result of [baseline, actual, repeat]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(actual.stdout, repeat.stdout);
  const elastic = runSections.map(id => railRows(baseline.frames, id).at(-1));
  const plastic = runSections.map(id => railRows(actual.frames, id).at(-1));
  assert.ok(elastic.every(rail => Math.abs(rail.guardrail_deflection_m) < 1e-5 && !rail.guardrail_next_joint_plastic));
  assert.ok(Math.max(...plastic.map(rail => Math.abs(rail.guardrail_deflection_m))) > 0.01);
  assert.equal(plastic.at(-1).guardrail_next_joint_plastic, undefined);
  let work = 0;
  for (let i = 0; i + 1 < plastic.length; i++) {
    const rail = plastic[i], next = plastic[i + 1];
    const states = railRows(actual.frames, rail.id).map(row => row.guardrail_next_joint_plastic);
    const history = states.at(-1);
    assert.ok(states.every((state, j) => j === 0 || state.plastic_work_j >= states[j - 1].plastic_work_j));
    work += history.plastic_work_j;
    assert.deepEqual(rail.guardrail_profile.stations_m.at(-1), next.guardrail_profile.stations_m[0]);
  }
  const pulse = events(actual.frames, "contact").find(event => event.guardrail_deflection?.model === "dynamic");
  assert.ok(pulse?.guardrail_deflection.plastic_work_j > 0 && work > 0);
  assert.ok(pulse.guardrail_deflection.plastic_work_j <= work + 1e-6);
  assert.deepEqual(events(actual.frames, "guardrail_joint_failed"), []);

  const fractured = await simulate(law, 4500);
  assert.equal(fractured.run.status, 0, fractured.run.stderr);
  const [failure] = events(fractured.frames, "guardrail_joint_failed");
  assert.ok(failure?.joint_stored_energy_j > 0 && failure.joint_extension_m > failure.joint_force_n / runJoint);
  assert.ok(failure.joint_force_n >= 4500 && failure.joint_force_n < 4500.05);
  const elasticExtension = failure.joint_force_n / runJoint;
  const offset = failure.joint_extension_m - elasticExtension;
  const hardening = post_yield_stiffness_n_per_m / (1 - post_yield_stiffness_n_per_m / runJoint);
  close(failure.joint_stored_energy_j, (failure.joint_force_n * elasticExtension + hardening * offset ** 2) / 2,
    "joint fracture reports stored energy after plastic work");
  assert.equal(railRows(fractured.frames, failure.section_ids[0]).at(-1).guardrail_next_joint_plastic, undefined);
  const invalid = await simulate({ ...law, post_yield_stiffness_n_per_m: runJoint });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /supported_joint_plasticity: expected positive yield/);
  t.diagnostic(`Left and right supported connections dissipate ${work.toFixed(2)} J before settling`);
});

test("G8 optional guardrail start events timestamp the pulse without changing the contact", { skip: !cli }, async t => {
  const scene = dynamicGuardrailScene(180);
  const control = await runScene(t, scene, { crash: dynamicGuardrailBlock() });
  const diagnostic = dynamicGuardrailBlock();
  diagnostic.guardrail_runs[0].dynamics.record_contact_start = true;
  const recorded = await runScene(t, scene, { crash: diagnostic });
  for (const run of [control, recorded]) assert.equal(run.run.status, 0, run.run.stderr);
  assert.equal(events(control.frames, "guardrail_contact_start").length, 0);
  const starts = events(recorded.frames, "guardrail_contact_start");
  assert.equal(starts.length, 1);
  const [start] = starts;
  const finish = events(recorded.frames, "contact").find(event => event.guardrail_deflection?.model === "dynamic");
  assert.ok(finish && start.contact_time_ns < finish.contact_time_ns);
  assert.ok(Math.abs(start.contact_time_ns - (finish.contact_time_ns - finish.guardrail_deflection.duration_s * 1e9)) < 1);
  assert.equal(start.agent_id, "striker");
  assert.equal(start.object_id, "test-rail");
  assert.equal(start.closing_speed_mps, finish.closing_speed_mps);
  assert.equal(start.normal_impulse_ns, undefined);
  const withoutDiagnostics = frames => frameRows(frames).map(frame => ({ ...frame,
    events: frame.events.filter(event => event.type !== "guardrail_contact_start") }));
  assert.deepEqual(withoutDiagnostics(recorded.frames), withoutDiagnostics(control.frames));
});

test("G8 dynamic guardrail gives each section a delayed response and keeps moving after contact release", { skip: !cli }, async t => {
  const scene = dynamicGuardrailScene();
  const crash = dynamicGuardrailBlock();
  const result = await runScene(t, scene, { crash });
  const repeat = await runScene(t, scene, { crash });
  for (const replay of [result, repeat]) assert.equal(replay.run.status, 0, replay.run.stderr);
  const { frames } = result;
  assert.deepEqual(frameRows(frames), frameRows(repeat.frames));
  const hits = events(frames, "contact").filter(row => row.guardrail_deflection?.model === "dynamic");
  assert.equal(hits.length, 1, JSON.stringify(events(frames, "contact")));
  const [hit] = hits;
  assert.equal(hit.guardrail_deflection.interrupted, false);
  assert.equal(hit.guardrail_deflection.residual_deflection_m, 0);
  assert.equal(hit.guardrail_deflection.adjacent_sections, 4);
  assert.ok(hit.guardrail_deflection.transferred_energy_j >= hit.dissipated_energy_j && hit.dissipated_energy_j > 0);
  assert.ok(hit.normal_impulse_ns > 1000);
  const reach = runSections.map(id => frameRows(frames).find(frame =>
    Math.abs(frame.observation.physics_objects?.find(row => row.id === id)?.guardrail_deflection_m ?? 0) >= 0.01)?.observation.tick);
  assert.ok(reach[2] < reach[3] && reach[3] < reach[4], JSON.stringify(reach));
  assert.equal(reach[0], reach[4]);
  assert.equal(reach[1], reach[3]);
  const observed = frameRows(frames).filter(frame => frame.observation.tick > hit.tick);
  for (const { observation } of observed.slice(0, 10)) {
    const center = observation.physics_objects.find(row => row.id === "test-rail");
    const neighbor = observation.physics_objects.find(row => row.id === "right-neighbor");
    assert.deepEqual(center.guardrail_profile.stations_m.at(-1), neighbor.guardrail_profile.stations_m[0]);
  }
  const endTravel = observed.map(frame => frame.observation.physics_objects.find(row => row.id === "right-end"));
  assert.ok(endTravel.slice(0, 40).some(row => row.physics_state === "moving" && Math.abs(row.velocity_mps[0]) > 0.01));
  assert.equal(endTravel.at(-1).physics_state, "settled");
  assert.equal(endTravel.at(-1).guardrail_deflection_m, 0);

  const cleared = dynamicGuardrailScene();
  cleared.actions[hit.tick] = { target_tick: hit.tick + 1, physics: { cleared: ["striker"] } };
  for (const action of cleared.actions.slice(hit.tick + 1)) delete action.accelerations;
  const free = await runScene(t, cleared, { crash });
  assert.equal(free.run.status, 0, free.run.stderr);
  assert.ok(frameRows(free.frames).filter(frame => frame.observation.tick > hit.tick + 1)
    .every(frame => frame.observation.agents.every(row => row.id !== "striker")));
  const freeEnd = frameRows(free.frames).filter(frame => frame.observation.tick > hit.tick + 1)
    .map(frame => frame.observation.physics_objects.find(row => row.id === "right-end"));
  assert.ok(freeEnd.some(row => row.physics_state === "moving"));
  assert.equal(freeEnd.at(-1).physics_state, "settled");

  const start = hit.contact_time_ns - hit.guardrail_deflection.duration_s * 1e9;
  const response = reach.slice(2).map(tick => (tick * scene.manifest.step_ns - start) / 1e6);
  t.diagnostic(`Time to 1 cm: ${response.map(time => time.toFixed(1)).join(" / ")} ms, duration ${(hit.guardrail_deflection.duration_s * 1000).toFixed(1)} ms`);
});

test("G8 dynamic guardrail fractures from its measured joint or post load and preserves the later topology", { skip: !cli }, async t => {
  const scene = dynamicGuardrailScene();
  const jointCapacity = 15000;
  const postCapacity = 6000, postStiffness = 80000;
  const joint = await runScene(t, scene, { crash: dynamicGuardrailBlock({ joint_failure_force_n: jointCapacity }) });
  const post = await runScene(t, scene, { crash: { ...dynamicGuardrailBlock(), guardrail_posts: {
    "left-neighbor": { stiffness_n_per_m: postStiffness, failure_force_n: postCapacity },
    "right-neighbor": { stiffness_n_per_m: postStiffness, failure_force_n: postCapacity },
  } } });
  for (const result of [joint, post]) assert.equal(result.run.status, 0, result.run.stderr);
  const joints = events(joint.frames, "guardrail_joint_failed");
  assert.deepEqual(joints.map(row => row.section_ids.slice().sort()).sort(),
    [["left-neighbor", "test-rail"], ["right-neighbor", "test-rail"]], JSON.stringify(joints));
  for (const row of joints) {
    assert.ok(row.joint_force_n >= jointCapacity && row.joint_force_n < 1.1 * jointCapacity);
    close(row.joint_force_n, runJoint * row.joint_extension_m, "dynamic joint load from relative displacement");
  }
  assert.equal(railRows(joint.frames).at(-1).guardrail_profile, undefined);
  const posts = events(post.frames, "guardrail_post_failed");
  assert.deepEqual(posts.map(row => row.object_id).sort(), ["left-neighbor", "right-neighbor"]);
  for (const row of posts) {
    assert.ok(row.post_force_n >= postCapacity && row.post_force_n < 1.1 * postCapacity);
    close(row.post_force_n, postStiffness * row.post_deflection_m, "dynamic post load from anchored displacement");
    assert.equal(railRows(post.frames, row.object_id).at(-1).guardrail_post.failed, true);
  }
  assert.ok(events(joint.frames, "contact").some(row => row.guardrail_deflection?.model === "dynamic" && row.guardrail_deflection.interrupted));
  assert.deepEqual(railRows(post.frames).at(-1).guardrail_profile.joined, [true, true]);

  const invalid = await runScene(t, scene, { crash: dynamicGuardrailBlock({ dynamics: {
    mass_kg_per_m: 0, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000,
  } }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /guardrail_runs.*dynamics.*mass and contact stiffness must be positive/);
});

test("G8 a measured wood post keeps carrying load past cracking and can lose its connector on the rising branch", { skip: !cli }, async t => {
  const path = join(ROOT, "research/fixtures/engine-field-validation/mwrsf-sypw-1-post.json");
  const sample = JSON.parse(await readFile(path, "utf8"));
  const curve = sample.force_displacement_in_kip.map(([x, f]) => [x * 0.0254, f * 4448.2216152605]);
  for (const [x, expected] of sample.measured_work_in_kip) {
    const work = curve.reduce((sum, [dx, f], i) => i === 0 || dx > x * 0.0254 ? sum :
      sum + 0.5 * (f + curve[i - 1][1]) * (dx - curve[i - 1][0]), 0);
    close(work, expected * 0.0254 * 4448.2216152605, "digitized Figure 16 loading work", 0.002);
  }
  const scene = dynamicGuardrailScene(225);
  const simulate = (connector, timed = false, curveEndFractures) => {
    const crash = dynamicGuardrailBlock();
    if (timed) crash.guardrail_runs[0].dynamics.event_timed_support_failure = true;
    crash.guardrail_posts = {
      "test-rail": { force_displacement_curve: curve, ...(connector ? { connector_failure_force_n: connector } : {}),
        ...(curveEndFractures === undefined ? {} : { curve_end_fractures: curveEndFractures }) },
    };
    return runScene(t, scene, { crash });
  };
  const result = await simulate();
  assert.equal(result.run.status, 0, result.run.stderr);
  const posts = events(result.frames, "guardrail_post_failed");
  assert.equal(posts.length, 1, JSON.stringify(posts));
  const [failure] = posts;
  const crack = sample.first_fracture_displacement_in * 0.0254;
  const finalDeflection = sample.complete_fracture_displacement_in * 0.0254;
  close(failure.post_deflection_m, finalDeflection, "post releases at the end of the measured loading envelope");
  close(failure.post_force_n, 0, "the wood has lost its load capacity at complete fracture");
  const snapshots = railRows(result.frames).map(object => object.guardrail_post);
  assert.ok(snapshots.some(post => !post.failed && post.peak_deflection_m > crack && post.peak_deflection_m < finalDeflection));
  for (let i = 1; i < snapshots.length; i++) assert.ok(snapshots[i].peak_deflection_m >= snapshots[i - 1].peak_deflection_m);
  assert.ok(snapshots.at(-1).failed);
  close(snapshots.at(-1).peak_deflection_m, finalDeflection, "peak history survives fracture and later replays");

  const rotating = await simulate(undefined, true, false);
  assert.equal(rotating.run.status, 0, rotating.run.stderr);
  assert.deepEqual(events(rotating.frames, "guardrail_post_failed"), []);
  const rotated = railRows(rotating.frames).at(-1).guardrail_post;
  assert.ok(!rotated.failed && !rotated.connector_failed && rotated.peak_deflection_m > finalDeflection,
    "the post's loading history continues after the last measured deflection");

  const capacity = 45000;
  const other = await simulate(capacity);
  assert.equal(other.run.status, 0, other.run.stderr);
  assert.deepEqual(events(other.frames, "guardrail_post_failed"), []);
  const connectors = events(other.frames, "guardrail_post_connector_failed");
  assert.equal(connectors.length, 1, JSON.stringify(connectors));
  const [connector] = connectors;
  const index = curve.findIndex(([, force]) => force >= capacity);
  const [x0, f0] = curve[index - 1], [x1, f1] = curve[index];
  const expected = x0 + (x1 - x0) * (capacity - f0) / (f1 - f0);
  close(connector.post_deflection_m, expected, "first rising crossing of the connector force");
  close(connector.post_force_n, capacity, "connector releases at its configured force");
  const post = railRows(other.frames).at(-1).guardrail_post;
  assert.ok(post.connector_failed && !post.failed);
  close(post.peak_deflection_m, expected, "detached connector stops loading the post");
  for (const [capacity, type, legacy] of [[undefined, "guardrail_post_failed", failure],
    [45000, "guardrail_post_connector_failed", connector]]) {
    const timed = await simulate(capacity, true);
    assert.equal(timed.run.status, 0, timed.run.stderr);
    const failures = events(timed.frames, type);
    assert.equal(failures.length, 1);
    const [crossing] = failures;
    assert.ok(crossing.failure_time_ns < legacy.failure_time_ns);
    assert.ok(crossing.failure_time_ns > legacy.failure_time_ns - 500_000);
    const [center] = scene.actions[3].physics.objects.filter(object => object.id === "test-rail");
    close(Math.abs(crossing.position_m[0] - center.position_m[0]), crossing.post_deflection_m,
      "curve failure is logged at the physical position of the crossing", 1e-8);
    t.diagnostic(`${type} at ${(crossing.failure_time_ns / 1e6).toFixed(6)} ms with the substep cut at the threshold`);
  }
  t.diagnostic(`Full fracture at ${(failure.failure_time_ns / 1e6).toFixed(3)} ms, ${finalDeflection.toFixed(4)} m; ` +
    `connector at ${(connector.failure_time_ns / 1e6).toFixed(3)} ms, ${expected.toFixed(4)} m`);
});

test("G8 timed guardrail failures release an isolated section before the rigid substep ends", { skip: !cli }, async t => {
  const scene = dynamicGuardrailScene(115);
  const crash = dynamicGuardrailBlock({ joint_failure_force_n: 15000 });
  Object.assign(crash.guardrail_runs[0].dynamics, {
    event_timed_support_failure: true, release_isolated_sections: true, plastic_support: true,
    follow_contact: true, follow_vehicle_surface: true, record_contact_start: true,
  });
  crash.guardrail_posts = { "test-rail": { stiffness_n_per_m: 80000, failure_force_n: 16000 } };
  const result = await runScene(t, scene, { crash });
  assert.equal(result.run.status, 0, result.run.stderr);
  const joints = events(result.frames, "guardrail_joint_failed").filter(row => row.section_ids.includes("test-rail"));
  assert.equal(joints.length, 2);
  for (const joint of joints) {
    close(joint.joint_force_n, 15000, "joint breaks at the fitted force", 1e-8);
    close(joint.joint_extension_m, 15000 / runJoint, "joint strain at the first crossing", 1e-8);
  }
  const posts = events(result.frames, "guardrail_post_failed");
  assert.equal(posts.length, 1);
  close(posts[0].post_force_n, 16000, "linear post breaks at the configured force", 1e-8);
  const seamTime = Math.min(...joints.map(row => row.failure_time_ns));
  const contacts = events(result.frames, "contact");
  const pulse = contacts.find(event => event.guardrail_deflection?.end_reason === "support_failure");
  assert.ok(pulse && pulse.guardrail_deflection.spring_energy_dissipated_j > 0);
  assert.equal(pulse.contact_time_ns, seamTime);
  assert.ok(posts[0].failure_time_ns < pulse.contact_time_ns, "the connected surface carries load after the post fractures");
  const [start] = events(result.frames, "guardrail_contact_start");
  close(pulse.guardrail_deflection.duration_s, (seamTime - start.contact_time_ns) / 1e9, "pulse duration ends at the first seam break");
  assert.ok(contacts.some(event => !event.guardrail_deflection && event.contact_time_ns === seamTime &&
    event.agent_ids.includes("test-rail") && event.normal_impulse_ns > 0), "rigid handoff starts during the same substep");
  const releases = events(result.frames, "guardrail_section_released");
  assert.equal(releases.length, 1);
  const [release] = releases;
  assert.equal(release.object_id, "test-rail");
  assert.equal(release.release_time_ns, Math.max(posts[0].failure_time_ns, ...joints.map(row => row.failure_time_ns)));
  assert.notEqual(release.release_time_ns % 500_000, 0);
  const firstFree = railRows(result.frames).find(row => row.guardrail_released);
  assert.ok(firstFree.position_m[0] > release.position_m[0], "the released section advances during the remainder of the frame");
  t.diagnostic(`Post at ${(posts[0].failure_time_ns / 1e6).toFixed(6)} ms, joints at ` +
    `${joints.map(row => (row.failure_time_ns / 1e6).toFixed(6)).join(" and ")} ms`);
});

test("G8 a yielded dynamic guardrail retains its offset across ticks and changes the next native impact", { skip: !cli }, async t => {
  const scene = dynamicGuardrailScene(900);
  const clear = 175, arrivalTick = 620;
  scene.actions[clear - 1] = { target_tick: clear, physics: { cleared: ["striker"] } };
  for (const row of scene.actions.slice(clear, arrivalTick - 1)) delete row.accelerations;
  scene.actions[arrivalTick - 1] = { target_tick: arrivalTick, arrivals: [arrival("probe", "main", 60, 15)] };
  for (const row of scene.actions.slice(arrivalTick)) row.accelerations = [{ agent_id: "probe", acceleration_mps2: 0 }];
  const elastic = await runScene(t, scene, { crash: dynamicGuardrailBlock() });
  const plastic = await runScene(t, scene, { crash: dynamicGuardrailBlock({ dynamics: {
    mass_kg_per_m: 85 / 8, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000, plastic_support: true,
  } }) });
  for (const result of [elastic, plastic]) assert.equal(result.run.status, 0, result.run.stderr);
  const eventFor = (replay, id) => events(replay.frames, "contact").find(event =>
    event.guardrail_deflection?.model === "dynamic" && event.agent_ids.includes(id));
  const first = eventFor(plastic, "striker");
  assert.ok(first?.guardrail_deflection.plastic_work_j > 1000, JSON.stringify(events(plastic.frames, "contact")));
  assert.ok(first.dissipated_energy_j >= first.guardrail_deflection.plastic_work_j);
  assert.equal(first.guardrail_deflection.interrupted, false);
  assert.equal(first.guardrail_deflection.residual_deflection_m, undefined);
  const tail = frameRows(plastic.frames).filter(frame => frame.observation.tick > 575 && frame.observation.tick < arrivalTick);
  const snapshots = tail.map(frame => frame.observation.physics_objects.find(row => row.id === "test-rail"));
  const settled = snapshots[0];
  assert.equal(settled.physics_state, "settled");
  assert.ok(settled.guardrail_deflection_m < -0.1, JSON.stringify(settled));
  assert.ok(settled.guardrail_plastic_offset_m < settled.guardrail_deflection_m);
  assert.ok(snapshots.every(row => row.position_m[0] === settled.position_m[0] && row.physics_state === "settled"));
  const control = frameRows(elastic.frames).find(frame => frame.observation.tick === tail[0].observation.tick);
  assert.equal(control.observation.physics_objects.find(row => row.id === "test-rail").guardrail_deflection_m, 0);
  const later = eventFor(plastic, "probe"), original = eventFor(elastic, "probe");
  assert.ok(later && original);
  const started = event => event.contact_time_ns / 1e9 - event.guardrail_deflection.duration_s;
  const approachTick = Math.floor(started(original) * 1e9 / scene.manifest.step_ns) - 1;
  for (const [replay, hit] of [[elastic, original], [plastic, later]]) {
    const { observation } = frameRows(replay.frames).find(frame => frame.observation.tick === approachTick);
    const car = observation.agents.find(row => row.id === "probe");
    const { stations_m: stations } = observation.physics_objects.find(row => row.id === "test-rail").guardrail_profile;
    const lateral = [car.position_m[1] - car.width_m / 2, car.position_m[1] + car.width_m / 2];
    let face = Infinity;
    for (let i = 1; i < stations.length; i++) {
      for (let side = 0; side < 2; side++) {
        const [x0, y0] = stations[i - 1][side], [x1, y1] = stations[i][side];
        const lo = Math.max(lateral[0], Math.min(y0, y1)), hi = Math.min(lateral[1], Math.max(y0, y1));
        if (lo <= hi) face = Math.min(face, ...[lo, hi].map(y => x0 + (x1 - x0) * (y - y0) / (y1 - y0)));
      }
    }
    const projected = observation.time_ns / 1e9 + (face - car.position_m[0] - car.length_m / 2) / car.velocity_mps[0];
    close(started(hit), projected, "the next contact follows the observed beam and vehicle approach", 0.00002);
  }
  const delay = started(later) - started(original);
  assert.ok(delay > 0.005);
  t.diagnostic(`Settled set ${Math.abs(settled.guardrail_deflection_m).toFixed(3)} m; second contact delayed ${(delay * 1000).toFixed(2)} ms`);
});

test("G8 an isolated rail section can give way and remains a solid obstacle after release", { skip: !cli }, async t => {
  const scene = dynamicGuardrailScene();
  const crash = release => ({ ...dynamicGuardrailBlock({ joint_failure_force_n: 15000, dynamics: {
    mass_kg_per_m: 85 / 8, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000,
    plastic_support: true, release_isolated_sections: release,
  } }), guardrail_posts: { "test-rail": { stiffness_n_per_m: 80000, failure_force_n: 16000 } } });
  const retained = await runScene(t, scene, { crash: crash(false) });
  const breached = await runScene(t, scene, { crash: crash(true) });
  const supported = await runScene(t, scene, { crash: { ...crash(true), guardrail_posts: {
    "test-rail": { stiffness_n_per_m: 80000, failure_force_n: 120000 },
  } } });
  const afterFracture = await runScene(t, scene, { crash: { ...crash(true), guardrail_posts: {
    "test-rail": { stiffness_n_per_m: 80000, failure_force_n: 8000,
      fractured_stiffness_n_per_m: 40000, connector_failure_force_n: 16000 },
  } } });
  for (const replay of [retained, breached, supported, afterFracture]) assert.equal(replay.run.status, 0, replay.run.stderr);
  const [fracture] = events(afterFracture.frames, "guardrail_post_failed");
  const [connector] = events(afterFracture.frames, "guardrail_post_connector_failed");
  const [fracturedRailRelease] = events(afterFracture.frames, "guardrail_section_released");
  assert.ok(fracture && connector && fracturedRailRelease);
  assert.ok(fracture.failure_time_ns < connector.failure_time_ns);
  assert.ok(connector.failure_time_ns <= fracturedRailRelease.release_time_ns);
  const intermediate = railRows(afterFracture.frames).filter(row => row.guardrail_post.retains_support);
  assert.ok(intermediate.length > 1);
  assert.ok(intermediate.every(row => row.guardrail_post.failed && !row.guardrail_post.connector_failed && !row.guardrail_released));
  const finalPost = railRows(afterFracture.frames).at(-1).guardrail_post;
  assert.equal(finalPost.failed, true);
  assert.equal(finalPost.connector_failed, true);
  assert.equal(finalPost.retains_support, undefined);
  assert.equal(events(retained.frames, "guardrail_section_released").length, 0);
  assert.equal(events(supported.frames, "guardrail_section_released").length, 0);
  assert.ok(events(supported.frames, "guardrail_joint_failed").some(event => event.section_ids.includes("test-rail")));
  assert.equal(railRows(supported.frames).at(-1).guardrail_post.failed, false);
  const releases = events(breached.frames, "guardrail_section_released");
  assert.equal(releases.length, 1, JSON.stringify(events(breached.frames, "contact").concat(events(breached.frames, "guardrail_joint_failed"))));
  const [release] = releases;
  assert.equal(release.object_id, "test-rail");
  assert.ok(release.velocity_mps[0] > 1 && release.released_support_energy_j > 0);
  const joints = events(breached.frames, "guardrail_joint_failed").filter(event => event.section_ids.includes("test-rail"));
  assert.equal(joints.length, 2);
  assert.ok(joints.every(event => event.failure_time_ns <= release.release_time_ns));
  const [post] = events(breached.frames, "guardrail_post_failed");
  assert.ok(post.failure_time_ns <= release.release_time_ns);
  const line = 69.4;
  const rearX = car => car.position_m[0] - (Math.abs(Math.cos(car.yaw_rad)) * car.length_m +
    Math.abs(Math.sin(car.yaw_rad)) * car.width_m) / 2;
  assert.ok(frameRows(breached.frames).some(({ observation }) => {
    const striker = observation.agents.find(row => row.id === "striker");
    return striker && observation.tick >= release.tick && rearX(striker) > line + 0.12;
  }), "the entire vehicle clears the original rail line");
  assert.ok(frameRows(retained.frames).every(({ observation }) => {
    const striker = observation.agents.find(row => row.id === "striker");
    return !striker || rearX(striker) <= line + 0.12;
  }), "the retained section contains the same traffic");
  const tail = railRows(breached.frames).at(-1);
  assert.equal(tail.guardrail_released, true);
  assert.equal(tail.guardrail_span_id, undefined);
  const firstReleased = railRows(breached.frames).find(row => row.guardrail_released);
  const inSectionFrame = row => {
    assert.deepEqual(row.guardrail_profile.joined, [false, false]);
    const c = Math.cos(row.yaw_rad), s = Math.sin(row.yaw_rad);
    return row.guardrail_profile.stations_m.flatMap(station => station.flatMap(([x, y]) => {
      const dx = x - row.position_m[0], dy = y - row.position_m[1];
      return [c * dx + s * dy, -s * dx + c * dy];
    }));
  };
  const firstOutline = inSectionFrame(firstReleased);
  const lastOutline = inSectionFrame(tail);
  assert.ok(lastOutline.some((coordinate, i) => i % 2 === 1 && Math.abs(coordinate) > tail.width_m / 2 + 0.02),
    "the released beam retains its bend");
  assert.equal(lastOutline.length, firstOutline.length);
  lastOutline.forEach((coordinate, i) => close(coordinate, firstOutline[i], "the bend moves with the beam", 1e-9));
  assert.deepEqual(tail.velocity_mps, [0, 0, 0]);
  assert.equal(tail.mass_kg, 85);
  assert.ok(tail.position_m[0] > line + 1, JSON.stringify(tail));
  assert.ok(tail.blocked_lane_ids.includes("main"));

  const secondScene = dynamicGuardrailScene(750);
  secondScene.actions[479] = { target_tick: 480, physics: { cleared: ["striker"] } };
  secondScene.actions[480] = { target_tick: 481, arrivals: [arrival("probe", "main", tail.position_m[0] - 5, 10)] };
  for (const action of secondScene.actions.slice(481)) action.accelerations = [{ agent_id: "probe", acceleration_mps2: 0 }];
  const second = await runScene(t, secondScene, { crash: crash(true) });
  assert.equal(second.run.status, 0, second.run.stderr);
  const probe = events(second.frames, "contact").find(event => event.agent_ids.includes("probe") && event.agent_ids.includes("test-rail"));
  assert.ok(probe && !probe.guardrail_deflection && probe.normal_impulse_ns > 0, "the released section still takes a rigid contact");
  assert.equal(events(second.frames, "guardrail_section_released").length, 1);
  assert.ok(railRows(second.frames).at(-1).position_m[0] > tail.position_m[0] + 0.5);
  t.diagnostic(`Rail released at ${release.velocity_mps[0].toFixed(2)} m/s, settled ${(tail.position_m[0] - line).toFixed(2)} m beyond its installation line`);
});

test("G8 released W-beams strike the mapped bank in every spatial release mode", { skip: !cli }, async t => {
  const scene = dynamicGuardrailScene(120);
  const bank = 0.03, level = 0.22;
  scene.map.lanes.push({ ...scene.map.lanes[0], id: "surveyed-bank", width_m: 12,
    centerline_m: [[60, 0, level], [85, 0, level]],
    left_boundary_m: [[60, 6, level + 6 * bank], [85, 6, level + 6 * bank]],
    right_boundary_m: [[60, -6, level - 6 * bank], [85, -6, level - 6 * bank]],
  });

  const simulate = (release, mapped, failure) => {
    const crash = dynamicGuardrailBlock({
      dynamics: {
        mass_kg_per_m: 85 / 8, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000,
        plastic_support: true, ...release, ...(mapped !== undefined && { released_lane_road: mapped }),
      },
      ...(failure > 400 && { joint_failure_force_n: 15000 }),
    });
    crash.guardrail_posts = Object.fromEntries((failure > 400 ? ["test-rail"] : runSections).map(id =>
      [id, { stiffness_n_per_m: 80000, failure_force_n: failure }]));
    return runScene(t, scene, { crash });
  };
  const isolated = { release_isolated_sections: true, isolated_section_roll: true };
  const rigid = { release_connected_spans: true, connected_span_roll: true };
  const flexible = { release_connected_spans: true, released_bending: {
    stiffness_nm_per_rad: 17500, damping_nms_per_rad: 470, spatial: true,
  } };
  const control = await simulate(isolated, undefined, 16000);
  const disabled = await simulate(isolated, false, 16000);
  const invalid = await simulate({ release_isolated_sections: true }, true, 16000);
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /released_lane_road: requires a spatial guardrail release mode/);
  for (const result of [control, disabled]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.deepEqual(frameRows(control.frames), frameRows(disabled.frames), "disabling the option preserves the complete trajectories");
  const firstSupport = frames => frameRows(frames).find(({ observation }) =>
    observation.physics_objects?.some(o => o.id === "test-rail" && o.guardrail_roll?.ground_normal_impulse_ns > 0));
  const before = firstSupport(control.frames);
  assert.ok(before);

  for (const [label, options, force] of [["isolated", isolated, 16000], ["rigid", rigid, 400], ["flexible", flexible, 400]]) {
    const result = await simulate(options, true, force);
    assert.equal(result.run.status, 0, result.run.stderr);
    const hit = firstSupport(result.frames);
    assert.ok(hit, `${label} panel reaches the mapped road`);
    const panel = hit.observation.physics_objects.find(o => o.id === "test-rail");
    const touchdown = panel.guardrail_roll.first_ground_contact_s;
    assert.ok(Number.isFinite(touchdown) && touchdown > 0);
    assert.ok(panel.position_m[2] > 0.06, `${label} lowest steel point is above the old support plane before the first bounce`);

    const rows = railRows(result.frames).filter(row => row.guardrail_roll?.first_ground_contact_s !== undefined);
    assert.ok(rows.every(row => row.guardrail_roll.first_ground_contact_s === touchdown));
    if (label === "isolated") assert.ok(hit.observation.time_ns < before.observation.time_ns - 30e6);
    if (label === "flexible") {
      const gaps = frameRows(result.frames).flatMap(({ observation }) => (observation.physics_objects ?? [])
        .map(row => row.guardrail_profile?.next_joint_spatial?.pin_gap_m).filter(Number.isFinite));
      assert.ok(gaps.length > 0 && Math.max(...gaps) < 1e-7, "mapped ground projection keeps the physical joints closed");
    }
    if (label !== "isolated") {
      const members = runSections.map(id => hit.observation.physics_objects.find(row => row.id === id));
      for (let i = 1; i < members.length; ++i) {
        assert.deepEqual(members[i - 1].guardrail_profile.stations_m.at(-1), members[i].guardrail_profile.stations_m[0]);
      }
    }
    const mesh = new MeshBuilder();
    addCurvedGuardrail(mesh, panel.guardrail_profile, panel.height_m);
    const elevations = mesh.data.filter((_, i) => i % STRIDE === 2);
    // Flexible seams display the mean of the two section attitudes at the shared ring.
    const visibleBottom = Math.min(...elevations);
    close(visibleBottom, panel.position_m[2], "the visible lower edge matches the collision hull at touchdown",
      label === "flexible" ? 1e-3 : 1e-6);
    t.diagnostic(`${label} bank strike: ${(touchdown * 1000).toFixed(3)} ms after release, lowest point ${panel.position_m[2].toFixed(3)} m`);
  }
});

test("G8 an isolated guardrail panel falls, rolls and takes another spatial impact", { skip: !cli }, async t => {
  const scene = dynamicGuardrailScene(800);
  scene.map.lanes.push({ ...scene.map.lanes[0], id: "probe-road", centerline_m: [[0, 0, 0.08], [900, 0, 0.08]] });
  scene.actions[479] = { target_tick: 480, physics: { cleared: ["striker"] } };
  for (const action of scene.actions.slice(480, 650)) delete action.accelerations;
  scene.actions[650] = { target_tick: 651, arrivals: [arrival("probe", "probe-road", 85.12, 10)] };
  for (const action of scene.actions.slice(651)) action.accelerations = [{ agent_id: "probe", acceleration_mps2: 0 }];
  const crash = { ...dynamicGuardrailBlock({ joint_failure_force_n: 15000, dynamics: {
    mass_kg_per_m: 85 / 8, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000,
    plastic_support: true, release_isolated_sections: true, isolated_section_roll: true,
  } }), guardrail_posts: { "test-rail": { stiffness_n_per_m: 80000, failure_force_n: 16000 } } };
  const result = await runScene(t, scene, { crash });
  assert.equal(result.run.status, 0, result.run.stderr);
  const releases = events(result.frames, "guardrail_section_released");
  assert.equal(releases.length, 1);
  assert.equal(releases[0].object_id, "test-rail");
  const rows = frameRows(result.frames).map(({ observation }) => ({
    tick: observation.tick,
    rail: observation.physics_objects?.find(row => row.id === "test-rail"),
  })).filter(({ rail }) => rail?.guardrail_roll);
  const first = rows[0];
  assert.equal(first.tick, releases[0].tick);
  assert.ok(first.rail.position_m[2] > 0.4 && first.rail.velocity_mps[2] < 0);
  assert.equal(first.rail.guardrail_roll.ground_normal_impulse_ns, 0);
  const ground = rows.find(({ rail }) => rail.guardrail_roll.ground_normal_impulse_ns > 0);
  assert.ok(ground.tick > first.tick);
  assert.ok(ground.rail.position_m[2] < 0.005, "the lowest panel point reaches the plane before the first bounce");
  let groundImpulse = 0;
  for (const { rail } of rows) {
    assert.equal(rail.guardrail_released, true);
    assert.equal(rail.guardrail_span_id, undefined);
    assert.deepEqual(rail.guardrail_profile.joined, [false, false]);
    close(Math.hypot(...rail.guardrail_profile.panel_up_xyz), 1, "the rotated profile axis stays normalized");
    assert.ok(rail.position_m[2] >= -1e-7, "the actual panel envelope stays above the road");
    assert.ok(rail.guardrail_roll.ground_normal_impulse_ns >= groundImpulse);
    groundImpulse = rail.guardrail_roll.ground_normal_impulse_ns;
  }
  const { rail: settled } = rows.find(({ tick }) => tick === 650);
  assert.ok(Math.hypot(...settled.velocity_mps) < 0.01, "the panel comes to rest before the probe arrives");
  assert.ok(Math.abs(settled.guardrail_profile.panel_up_xyz[2]) < 0.1, "the panel has rolled onto its side");
  const tilted = rows.find(({ rail }) => {
    const up = rail.guardrail_profile.panel_up_xyz;
    return up[2] > 0.25 && up[2] < 0.75;
  });
  assert.ok(tilted, "the replay samples an intermediary angle");
  for (const rail of [first.rail, ground.rail, tilted.rail, settled]) {
    const mesh = new MeshBuilder();
    addCurvedGuardrail(mesh, rail.guardrail_profile, rail.height_m);
    const elevations = mesh.data.filter((_, i) => i % STRIDE === 2);
    close(Math.min(...elevations), rail.position_m[2], "the W-section mesh reaches the physical lower edge");
  }
  const hits = events(result.frames, "contact").filter(event =>
    event.agent_ids.includes("probe") && event.agent_ids.includes("test-rail"));
  assert.ok(hits.length > 0 && hits[0].tick > 651);
  for (const hit of hits) {
    assert.equal(hit.source, "spatial_box");
    close(Math.hypot(...hit.normal_xyz), 1, "the probe sees a unit three-dimensional normal");
    assert.ok(hit.normal_impulse_ns > 0);
  }
  assert.ok(rows.at(-1).rail.position_m[0] > settled.position_m[0] + 0.1);

  const invalid = structuredClone(crash);
  invalid.guardrail_runs[0].dynamics.release_isolated_sections = false;
  const rejected = await runScene(t, dynamicGuardrailScene(4), { crash: invalid });
  assert.notEqual(rejected.run.status, 0);
  assert.match(rejected.run.stderr, /isolated_section_roll: requires an option that releases unsupported sections/);
  t.diagnostic(`Released at tick ${first.tick}, first ground impulse at ${ground.tick}, probe ${hits[0].normal_impulse_ns.toFixed(2)} N s`);
});

const railProbeGeometry = clearance => ({
  wheel_diameter_m: 0.62, wheel_width_m: 0.205, chassis_width_m: 1.28, chassis_clearance_m: clearance,
  chassis_front_extension_m: 0.6, chassis_rear_extension_m: 0.6, chassis_follow_suspension: true,
  chassis_axle_suspension: { front_stiffness_n_per_m: 68000, rear_stiffness_n_per_m: 65000,
    front_damping_ns_per_m: 3600, rear_damping_ns_per_m: 3500 },
  wheel_assembly: { mass_kg: 30, separation_work_j: 8000 },
  released_beam_contacts: true,
});

function releasedBeamProbeFixture() {
  const scene = dynamicGuardrailScene(805);
  scene.map.lanes.push({ ...scene.map.lanes[0], id: "probe-road", centerline_m: [[0, 0, 0], [900, 0, 0]] });
  scene.actions[479] = { target_tick: 480, physics: { cleared: ["striker"] } };
  for (const action of scene.actions.slice(480, 650)) delete action.accelerations;
  scene.actions[650] = { target_tick: 651, arrivals: [arrival("probe", "probe-road", 85.12, 10)] };
  for (const action of scene.actions.slice(651)) action.accelerations = [{ agent_id: "probe", acceleration_mps2: 0 }];
  const crash = { ...dynamicGuardrailBlock({ joint_failure_force_n: 15000, dynamics: {
    mass_kg_per_m: 85 / 8, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000,
    plastic_support: true, release_isolated_sections: true, isolated_section_roll: true,
  } }), guardrail_posts: { "test-rail": { stiffness_n_per_m: 80000, failure_force_n: 16000 } } };
  crash.guardrail_vehicle_geometry = { probe: railProbeGeometry(0.17) };
  return { scene, crash };
}

test("G8 traffic takes a released beam on the front tyres and replays the sprung response", { skip: !cli }, async t => {
  const { scene, crash } = releasedBeamProbeFixture();
  const result = await runScene(t, scene, { crash });
  assert.equal(result.run.status, 0, result.run.stderr);
  const [release] = events(result.frames, "guardrail_section_released");
  const contacts = events(result.frames, "contact").filter(event => event.agent_ids.includes("probe"));
  assert.ok(contacts.length > 0 && contacts.every(event => event.source === "released_guardrail_beam"));
  for (const part of ["front_left_wheel", "front_right_wheel"]) {
    const hit = contacts.find(event => event.contact_parts[1] === part && event.normal_xyz?.[2] > 0.4);
    assert.ok(hit, `${part} takes an upward beam impulse`);
    assert.deepEqual(hit.agent_ids, ["test-rail", "probe"]);
    assert.equal(hit.contact_parts[0], "beam");
    assert.ok(hit.contact_time_ns > release.release_time_ns && hit.normal_impulse_ns > 0);
    close(Math.hypot(...hit.normal_xyz), 1, "the beam supplies a unit three-dimensional normal");
  }
  const peak = Math.max(...frameRows(result.frames).flatMap(frame => frame.observation.agents)
    .filter(agent => agent.id === "probe").map(agent => agent.suspension_heave_m ?? 0));
  assert.ok(peak > 0.01, "the moving traffic actor records sprung heave");
  const sample = agentAt(result.frames, contacts[0].tick, "probe");
  assert.ok(sample.suspension_geometry, "the contact frame carries the suspension geometry");
  const { body_pivot_m, wheel_diameter_m, wheel_width_m, wheels } = sample.suspension_geometry;
  assert.deepEqual(body_pivot_m, [0, 0, crash.vehicle_specs.car.cg_height]);
  assert.equal(wheel_diameter_m, 0.62);
  assert.equal(wheel_width_m, 0.205);
  for (const [part, wheel] of wheels.entries()) {
    assert.ok(wheel.offset_m.every(Number.isFinite) && wheel.offset_m[2] >= 0);
    assert.equal(Math.sign(wheel.offset_m[0]), part < 2 ? 1 : -1);
    assert.equal(Math.sign(wheel.offset_m[1]), part % 2 ? -1 : 1);
  }
  assert.equal(wheels.length, 4);
  assert.equal(agentAt(result.frames, 651, "probe").suspension_geometry, undefined);
  t.diagnostic(`First wheel contact at ${contacts[0].contact_time_ns / 1e9} s, peak heave ${(peak * 1000).toFixed(2)} mm`);
});

test("G8 traffic persists unsprung tyre lift and landing across frames", { skip: !cli }, async t => {
  const { scene, crash } = releasedBeamProbeFixture();
  const assembly = crash.guardrail_vehicle_geometry.probe.wheel_assembly;
  assembly.unsprung_vertical = true;
  assembly.record_road_support = true;
  const excessive = structuredClone(crash);
  excessive.guardrail_vehicle_geometry.probe.wheel_assembly.mass_kg = 400;
  const invalid = await runScene(t, scene, { crash: excessive });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /mounted wheel mass must be below vehicle mass/);

  const result = await runScene(t, scene, { crash });
  assert.equal(result.run.status, 0, result.run.stderr);
  const contacts = events(result.frames, "contact").filter(event => event.source === "released_guardrail_beam");
  const [first] = contacts;
  assert.deepEqual(first.contact_parts, ["beam", "front_left_wheel"]);
  const atImpact = agentAt(result.frames, first.tick, "probe");
  assert.ok(atImpact.suspension_geometry.wheels[0].vertical_rate_mps > 1);
  assert.equal(atImpact.suspension_geometry.wheels[1].vertical_rate_mps, 0);
  const actors = frameRows(result.frames).map(f => f.observation.agents.find(agent => agent.id === "probe"))
    .filter(agent => agent?.suspension_geometry);
  const left = actors.map(actor => actor.suspension_geometry.wheels[0]);
  const peak = Math.max(...left.map(wheel => wheel.offset_m[2]));
  const heave = Math.max(...actors.map(actor => actor.suspension_heave_m));
  assert.ok(peak > 0.03 && peak - atImpact.suspension_geometry.wheels[0].offset_m[2] > 0.02);
  assert.ok(heave > 0.004 && heave < peak / 2, "springs transfer the wheel impact into a slower chassis response");
  const top = left.findIndex(wheel => wheel.offset_m[2] === peak);
  assert.ok(left.slice(top + 1).some(wheel => wheel.offset_m[2] === 0 && wheel.vertical_rate_mps === 0));
  const flight = left[top].road_support, afterLanding = left.at(-1).road_support;
  assert.ok(flight.airborne && flight.liftoffs >= 1 && flight.first_liftoff_time_ns >= first.contact_time_ns - 2);
  assert.equal(flight.normal_force_n, 0);
  assert.ok(afterLanding.first_touchdown_time_ns > flight.first_liftoff_time_ns);
  assert.equal(afterLanding.first_liftoff_time_ns, flight.first_liftoff_time_ns);
  assert.ok(actors.every(actor => actor.suspension_geometry.wheels.slice(2)
    .every(wheel => wheel.offset_m[2] === 0 && wheel.vertical_rate_mps === 0)));
  t.diagnostic(`Unsprung left-front peak ${(peak * 1000).toFixed(2)} mm, chassis peak ${(heave * 1000).toFixed(2)} mm`);
});

function supportedBeamFixture(duration) {
  const scene = dynamicGuardrailScene(duration);
  for (const rail of scene.actions[3].physics.objects) rail.height_m = 0.18;
  const crash = { ...dynamicGuardrailBlock({ joint_stiffness_n_per_m: 170000, dynamics: {
    mass_kg_per_m: 35, support_damping_ns_per_m: 2300, contact_stiffness_n_per_m: 200000, supported_beam_contacts: true,
  } }), guardrail_posts: Object.fromEntries(runSections.map(id => [id, { stiffness_n_per_m: 780000, failure_force_n: 400000 }])) };
  const geometry = railProbeGeometry(0.225);
  geometry.wheel_assembly.unsprung_vertical = true;
  crash.guardrail_vehicle_geometry = { striker: geometry };
  return { scene, crash };
}

function compliantSupportedBeamFixture(duration) {
  const { scene, crash } = supportedBeamFixture(duration);
  const geometry = crash.guardrail_vehicle_geometry.striker;
  geometry.wheel_assembly.tyre_compliance = { stiffness_n_per_m: 220000, damping_ns_per_m: 1200, max_compression_m: 0.09 };
  geometry.chassis_axle_suspension.travel_limits = {
    front_compression_m: 0.10, front_extension_m: 0.14, rear_compression_m: 0.12, rear_extension_m: 0.15,
  };
  return { scene, crash };
}

function treadBeamFixture(duration, { release = false } = {}) {
  const result = compliantSupportedBeamFixture(duration);
  const { crash } = result;
  const assembly = crash.guardrail_vehicle_geometry.striker.wheel_assembly;
  assembly.beam_tread_compliance = { stiffness_n_per_m: 950000, damping_ns_per_m: 6000, max_compression_m: 0.075 };
  if (release) {
    crash.guardrail_runs[0].joint_failure_force_n = 1200;
    Object.assign(crash.guardrail_runs[0].dynamics, { release_isolated_sections: true, isolated_section_roll: true });
    crash.guardrail_posts["test-rail"].failure_force_n = 9000;
  }
  return { ...result, assembly };
}

test("G8 traffic climbs a low W-beam while its posts and connections stay intact", { skip: !cli }, async t => {
  const { scene, crash } = supportedBeamFixture(160);
  const result = await runScene(t, scene, { crash });
  assert.equal(result.run.status, 0, result.run.stderr);
  const rows = frameRows(result.frames);
  const beam = events(result.frames, "contact");
  assert.ok(beam.length > 0 && beam.every(event => event.source === "supported_guardrail_beam"));
  const first = part => beam.find(event => event.contact_parts[1] === part && event.normal_xyz[2] > 0.2);
  const front = first("front_left_wheel"), rear = first("rear_left_wheel");
  assert.ok(front && rear && front.contact_time_ns < rear.contact_time_ns);
  assert.ok(first("front_right_wheel") && first("rear_right_wheel"));
  assert.deepEqual(front.agent_ids, ["test-rail", "striker"]);
  assert.equal(events(result.frames, "guardrail_post_failed").length, 0);
  assert.equal(events(result.frames, "guardrail_joint_failed").length, 0);
  assert.equal(events(result.frames, "guardrail_section_released").length, 0);
  const peakDeflection = id => Math.max(...railRows(result.frames, id).map(rail => Math.abs(rail.position_m[0] - 69.4)));
  assert.ok(peakDeflection("test-rail") > 0.05 && peakDeflection("right-neighbor") > 0.01);
  const last = rows.at(-1).observation;
  const car = last.agents.find(agent => agent.id === "striker");
  const rail = last.physics_objects.find(object => object.id === "test-rail");
  assert.ok(car.position_m[0] - car.length_m / 2 > rail.position_m[0] + rail.width_m / 2);
  assert.ok(car.suspension_geometry.wheels.every(wheel => wheel.offset_m[2] < 0.001));
  t.diagnostic(`Attached W-beam: front ${(front.contact_time_ns / 1e9).toFixed(4)} s, rear ${(rear.contact_time_ns / 1e9).toFixed(4)} s, deflection ${(peakDeflection("test-rail") * 1000).toFixed(1)} mm`);
});

test("G8 a fixed-depth W-beam can clear or strike the chassis at the same installation height", { skip: !cli }, async t => {
  const fixture = depth => {
    const { scene, crash } = supportedBeamFixture(130);
    crash.guardrail_runs[0].dynamics.panel_depth_m = depth;
    for (const section of scene.actions[3].physics.objects) section.height_m = 1.86;
    return runScene(t, scene, { crash });
  };
  const clear = await fixture(0.31);
  assert.equal(clear.run.status, 0, clear.run.stderr);
  assert.equal(events(clear.frames, "contact").length, 0);
  assert.ok(agentAt(clear.frames, 130, "striker").position_m[0] > 73);
  assert.ok(railRows(clear.frames, "test-rail").some(row => row.guardrail_profile?.panel_depth_m === 0.31));

  const blocked = await fixture(0.56);
  assert.equal(blocked.run.status, 0, blocked.run.stderr);
  const [hit] = events(blocked.frames, "contact").filter(event => event.source === "supported_guardrail_beam");
  assert.ok(hit && hit.position_m[2] >= 1.86 - 0.56 - 1e-4);
  assert.equal(hit.contact_parts[1], "chassis");
  assert.ok(hit.normal_impulse_ns > 100);
  t.diagnostic(`Fixed top 1.86 m: 0.31 m steel clears the car, 0.56 m steel contacts the chassis at z=${hit.position_m[2].toFixed(3)} m`);

  const invalid = await fixture(1.87);
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /panel_depth_m: must fit within the installed section height/);
});

test("G8 the sprung front profile delays high panel contact and keeps the low panel on the tyres", { skip: !cli }, async t => {
  const fixture = (height, profiled, withFront = true, cabin = {}) => {
    const { scene, crash } = supportedBeamFixture(height > 1 ? 85 : 135);
    for (const rail of scene.actions[3].physics.objects) rail.height_m = height;
    if (height > 1) crash.guardrail_runs[0].dynamics.panel_depth_m = 0.56;
    const corners = { corner_width_m: 0.30, corner_setback_m: 0.35 };
    if (withFront) crash.front_planform = { striker: { ...corners, spatial_hull: true, height_bands: [
      { ...corners, upper_height_m: 0.64 }, { ...corners, upper_height_m: CAR.height, nose_setback_m: 1.45, ...cabin },
    ] } };
    if (profiled) crash.guardrail_vehicle_geometry.striker.chassis_front_planform = true;
    return runScene(t, scene, { crash });
  };
  const result = await fixture(1.86, false);
  const profile = await fixture(1.86, true);
  assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(profile.run.status, 0, profile.run.stderr);
  const beams = run => events(run.frames, "contact").filter(event => event.source === "supported_guardrail_beam");
  const [original] = beams(result), [shaped] = beams(profile);
  assert.ok(original && shaped && original.contact_parts[1] === "chassis" && shaped.contact_parts[1] === "chassis",
    JSON.stringify({ original, shaped }));
  const delay = (shaped.contact_time_ns - original.contact_time_ns) / 1e9;
  assert.ok(delay > 0.027 && delay < 0.085);
  assert.ok(shaped.normal_xyz[2] < -0.70 && Math.abs(original.normal_xyz[2]) < 0.15);
  assert.ok(shaped.position_m[2] < original.position_m[2] - 0.08);

  const cabin = { side_inset_m: 0.24, rear_setback_m: 0.60 };
  const tapered = await fixture(1.86, true, true, cabin);
  assert.equal(tapered.run.status, 0, tapered.run.stderr);
  const [taperedHit] = beams(tapered);
  assert.equal(taperedHit?.contact_parts[1], "chassis");
  assert.ok(taperedHit.normal_xyz[2] < -0.70);

  const low = await fixture(0.18, true);
  assert.equal(low.run.status, 0, low.run.stderr);
  const contacts = beams(low);
  const [front] = contacts;
  const rear = contacts.find(event => event.contact_parts[1]?.startsWith("rear_"));
  assert.ok(front && /front_.*_wheel/.test(front.contact_parts[1]) && front.normal_xyz[2] > 0.2);
  assert.ok(rear && front.contact_time_ns < rear.contact_time_ns);
  assert.ok(agentAt(low.frames, 135, "striker").position_m[0] > 72);
  t.diagnostic(`High beam contact delayed ${(1000 * delay).toFixed(2)} ms, z normal ${shaped.normal_xyz[2].toFixed(3)}`);

  const missing = await fixture(1.86, true, false);
  assert.notEqual(missing.run.status, 0);
  assert.match(missing.run.stderr, /chassis_front_planform: requires front_planform/);
});

test("G8 a supported tyre strike transfers to a spatially released W-beam after its posts fail", { skip: !cli }, async t => {
  const { scene, crash } = supportedBeamFixture(145);
  const run = crash.guardrail_runs[0];
  run.joint_failure_force_n = 1200;
  run.dynamics.release_isolated_sections = true;
  run.dynamics.isolated_section_roll = true;
  crash.guardrail_posts["test-rail"].failure_force_n = 9000;
  const result = await runScene(t, scene, { crash });
  assert.equal(result.run.status, 0, result.run.stderr);
  const [release, ...otherReleases] = events(result.frames, "guardrail_section_released");
  assert.ok(release && release.object_id === "test-rail");
  assert.equal(otherReleases.length, 0);
  const hits = events(result.frames, "contact").filter(event => event.agent_ids.includes("test-rail"));
  const attached = hits.filter(hit => hit.source === "supported_guardrail_beam");
  const free = hits.filter(hit => hit.source === "released_guardrail_beam");
  assert.ok(attached.length > 0 && free.length > 0);
  assert.ok(attached.every(hit => hit.contact_time_ns < release.release_time_ns));
  assert.ok(free.every(hit => hit.contact_time_ns >= release.release_time_ns && hit.normal_impulse_ns > 0));
  assert.ok(railRows(result.frames, "test-rail").some(row => row.guardrail_released && row.guardrail_roll?.ground_normal_impulse_ns > 0));
  const [post] = events(result.frames, "guardrail_post_failed");
  assert.ok(post && post.failure_time_ns <= release.release_time_ns);
  t.diagnostic(`Attached impact ${attached[0].contact_time_ns / 1e9} s, separation ${release.release_time_ns / 1e9} s, free impact ${free[0].contact_time_ns / 1e9} s`);
});

test("G8 a released W-beam retains its specified steel depth after support failure", { skip: !cli }, async t => {
  const { scene, crash } = supportedBeamFixture(125);
  const run = crash.guardrail_runs[0];
  run.joint_failure_force_n = 1200;
  Object.assign(run.dynamics, { panel_depth_m: 0.082, release_isolated_sections: true, isolated_section_roll: true });
  crash.guardrail_posts["test-rail"].failure_force_n = 9000;
  const result = await runScene(t, scene, { crash });
  assert.equal(result.run.status, 0, result.run.stderr);
  const rows = railRows(result.frames, "test-rail");
  const attached = rows.find(row => !row.guardrail_released && row.guardrail_profile?.panel_depth_m);
  const released = rows.filter(row => row.guardrail_released && row.guardrail_profile?.panel_up_xyz);
  assert.ok(attached && released.length > 5);
  assert.equal(attached.guardrail_profile.panel_depth_m, 0.082);
  assert.ok(released.every(row => row.guardrail_profile.panel_depth_m === 0.082));
  assert.ok(released.some(row => row.guardrail_roll.ground_normal_impulse_ns > 0));
});

test("G8 compliant tyres and axle travel stops follow the car across a supported W-beam", { skip: !cli }, async t => {
  const { scene, crash } = compliantSupportedBeamFixture(230);
  const geometry = crash.guardrail_vehicle_geometry.striker;
  const tyre = geometry.wheel_assembly.tyre_compliance;
  const travel = geometry.chassis_axle_suspension.travel_limits;
  const result = await runScene(t, scene, { crash });
  assert.equal(result.run.status, 0, result.run.stderr);
  const cars = frameRows(result.frames).flatMap(row => row.observation.agents.filter(a => a.id === "striker" && a.suspension_geometry));
  assert.ok(cars.length > 100);
  assert.ok(cars.every(a => {
    const shape = a.suspension_geometry;
    return Math.abs(shape.wheel_rim_radius_m - (shape.wheel_diameter_m / 2 - tyre.max_compression_m)) < 1e-12;
  }));
  const samples = cars.map(a => a.suspension_geometry.wheels);
  assert.ok(samples[0].every(wheel => wheel.tyre_compression_m > 0.01 && wheel.tyre_compression_m < 0.02));
  assert.ok(samples.some(wheels => wheels[0].offset_m[2] > 0.10 && wheels[0].tyre_compression_m === 0));
  let peakCompression = 0, atCompressionStop = false;
  for (const wheels of samples) {
    for (const [i, wheel] of wheels.entries()) {
      const [bump, droop] = i < 2 ? [travel.front_compression_m, travel.front_extension_m] :
        [travel.rear_compression_m, travel.rear_extension_m];
      assert.ok(wheel.suspension_travel_m >= -bump - 1e-8 && wheel.suspension_travel_m <= droop + 1e-8);
      assert.ok(wheel.tyre_compression_m >= 0 && wheel.tyre_compression_m <= tyre.max_compression_m);
      if (wheel.tyre_compression_m > 0) assert.equal(wheel.offset_m[2], 0);
      atCompressionStop ||= Math.abs(wheel.suspension_travel_m + bump) < 1e-7;
      peakCompression = Math.max(peakCompression, wheel.tyre_compression_m);
    }
  }
  assert.ok(atCompressionStop && peakCompression > 0.025);
  const hits = events(result.frames, "contact").filter(e => e.source === "supported_guardrail_beam" && e.normal_xyz[2] > 0.2);
  const front = hits.find(e => e.contact_parts[1] === "front_left_wheel");
  const rear = hits.find(e => e.contact_parts[1] === "rear_left_wheel");
  assert.ok(front && rear && front.contact_time_ns < rear.contact_time_ns);
  assert.equal(events(result.frames, "guardrail_section_released").length, 0);
  const last = cars.at(-1);
  const end = frameRows(result.frames).at(-1).observation.physics_objects.find(object => object.id === "test-rail");
  assert.ok(last.position_m[0] - last.length_m / 2 > end.position_m[0] + end.width_m / 2);
  t.diagnostic(`Compliant tyres: first front/rear contact ${front.contact_time_ns / 1e9}/${rear.contact_time_ns / 1e9} s, peak compression ${(peakCompression * 1000).toFixed(1)} mm`);
});

test("G8 steel contact loads tyre tread over multiple substeps with and without support", { skip: !cli }, async t => {
  const runTread = async release => {
    const { scene, crash, assembly } = treadBeamFixture(release ? 145 : 165, { release });
    const tread = assembly.beam_tread_compliance;
    const result = await runScene(t, scene, { crash });
    assert.equal(result.run.status, 0, result.run.stderr);
    const samples = [...events(result.frames, "contact"), ...events(result.frames, "guardrail_tread_load")]
      .filter(e => e.tyre_contact).sort((a, b) => a.contact_time_ns - b.contact_time_ns);
    assert.ok(samples.length > 30);
    for (const event of samples) {
      const patch = event.tyre_contact;
      assert.ok(patch.interval_s > 0 && patch.interval_s <= 0.0005 + 1e-12);
      assert.ok(patch.compression_m >= 0 && patch.compression_m <= tread.max_compression_m);
      assert.ok(patch.predicted_compression_m >= 0 && patch.predicted_compression_m <= tread.max_compression_m);
      if (patch.bottoming_work_j > 0) assert.ok(patch.predicted_compression_m >= tread.max_compression_m - 1e-8);
    }
    assert.ok(samples.some(event => event.tyre_contact.elastic_energy_change_j > 2));
    assert.ok(samples.some(event => event.tyre_contact.elastic_energy_change_j < -2));
    const cars = frameRows(result.frames).flatMap(row => row.observation.agents.filter(a => a.id === "striker" && a.suspension_geometry));
    assert.ok(cars.length > 10 && cars.every(car => car.suspension_geometry.wheels.every(w =>
      w?.offset_m.length === 3 && w.offset_m[2] >= 0 && w.offset_m[2] < 1.5)));
    const patches = cars.flatMap(car => car.suspension_geometry.wheels.flatMap(w => w.beam_tread_patch ? [w.beam_tread_patch] : []));
    assert.ok(patches.some(patch => patch.compression_m > 0.02));
    for (const patch of patches) {
      assert.ok(Math.abs(Math.hypot(...patch.normal) - 1) < 1e-9);
      assert.ok(patch.compression_m > 0 && patch.compression_m <= tread.max_compression_m);
      assert.ok(Number.isFinite(patch.plane_m));
    }
    return { result, samples, cars };
  };
  const attached = await runTread(false);
  const front = attached.samples.filter(e => e.contact_parts[1] === "front_left_wheel");
  const rear = attached.samples.find(e => e.contact_parts[1] === "rear_left_wheel");
  assert.ok(front.length > 10 && rear && front[0].contact_time_ns < rear.contact_time_ns);
  assert.ok(front[0].normal_impulse_ns > 0 && front[0].normal_impulse_ns < 150);
  assert.ok(front.some(e => e.tyre_contact.bottoming_work_j > 0));
  assert.ok(front.at(-1).contact_time_ns - front[0].contact_time_ns > 15e6);
  assert.equal(events(attached.result.frames, "guardrail_section_released").length, 0);
  const heave = Math.max(...attached.cars.map(a => a.suspension_heave_m ?? 0));
  assert.ok(heave > 0.1 && heave < 0.75);
  const last = attached.cars.at(-1);
  assert.ok(last.position_m[0] - last.length_m / 2 > 69.6);

  const released = await runTread(true);
  const [separation] = events(released.result.frames, "guardrail_section_released");
  assert.ok(separation);
  assert.ok(released.samples.some(e => e.source === "supported_guardrail_beam" && e.contact_time_ns < separation.release_time_ns));
  assert.ok(released.samples.some(e => e.source === "released_guardrail_beam" && e.contact_time_ns >= separation.release_time_ns));
  t.diagnostic(`First front kick ${front[0].normal_impulse_ns.toFixed(1)} N s, peak heave ${heave.toFixed(3)} m, release at ${separation.release_time_ns / 1e9} s`);
});

test("G8 rotating tyres brake independently in the air and regain road traction on landing", { skip: !cli }, async t => {
  const sceneWithSpin = async (duration, release = false) => {
    const { scene, crash, assembly } = treadBeamFixture(duration, { release });
    assembly.spin_dynamics = { inertia_kg_m2: 1.2, longitudinal_stiffness_n: 65000 };
    const result = await runScene(t, scene, { crash });
    assert.equal(result.run.status, 0, result.run.stderr);
    return result;
  };
  const result = await sceneWithSpin(200);
  const cars = frameRows(result.frames).flatMap(row => row.observation.agents.filter(a => a.id === "striker" && a.suspension_geometry));
  assert.ok(cars.length > 100);
  const wheels = cars.map(a => a.suspension_geometry.wheels);
  assert.ok(wheels.every(f => f.every(w => Number.isFinite(w.spin_angle_rad) && Number.isFinite(w.spin_rate_rad_s))));
  const braked = wheels.findIndex(f => Math.abs(f[0].spin_rate_rad_s) < 0.001 &&
    f[0].offset_m[2] > 0.18 && f[2].offset_m[2] === 0 && f[2].spin_rate_rad_s > 25);
  assert.ok(braked > 0);
  const resume = wheels.slice(braked + 1).findIndex(f => f[0].offset_m[2] === 0 && f[0].spin_rate_rad_s > 20) + braked + 1;
  assert.ok(resume > braked && wheels[resume][0].spin_angle_rad > wheels[braked][0].spin_angle_rad);
  assert.ok(wheels.at(-1)[0].spin_angle_rad > 2 * Math.PI);
  assert.ok(cars.at(-1).position_m[0] - cars.at(-1).length_m / 2 > 69.6);
  assert.equal(events(result.frames, "guardrail_section_released").length, 0);

  const handoff = await sceneWithSpin(125, true);
  const [release] = events(handoff.frames, "guardrail_section_released");
  assert.ok(release && events(handoff.frames, "contact").some(e => e.source === "released_guardrail_beam" &&
    e.tyre_contact && e.contact_time_ns >= release.release_time_ns));
  const releasedCars = frameRows(handoff.frames).flatMap(row =>
    row.observation.agents.filter(a => a.id === "striker" && a.suspension_geometry));
  assert.ok(releasedCars.some(a => a.suspension_geometry.wheels[0].spin_angle_rad > 2 * Math.PI));
  t.diagnostic(`Front wheel initial ${wheels[0][0].spin_rate_rad_s.toFixed(2)} rad/s, airborne ${wheels[braked][0].spin_rate_rad_s.toFixed(2)} rad/s, rolling ${wheels[resume][0].spin_rate_rad_s.toFixed(2)} rad/s`);
});

function detachedWheelFixture(duration) {
  const { scene, crash, assembly } = treadBeamFixture(duration);
  assembly.spin_dynamics = { inertia_kg_m2: 1.2, longitudinal_stiffness_n: 65000 };
  assembly.spatial_release = true;
  assembly.separation_work_j = 80;
  const id = "axle-post-rail";
  crash.guardrail_deflection[id] = CAMPBELL;
  crash.guardrail_posts[id] = { stiffness_n_per_m: 50000, failure_force_n: 4000,
    collision_geometry: { length_m: 0.2, width_m: 0.2, height_m: 1.2, base_offset_m: 0,
      lateral_offset_m: -4 - crash.vehicle_specs.car.track / 2, stump_height_m: 0 } };
  scene.actions[3].physics.objects.push({
    id, kind: "guardrail", physics_state: "settled", position_m: [70.9, 4, 0],
    yaw_rad: 0, length_m: 2, width_m: 0.24, height_m: 0.28,
  });
  return { scene, crash, assembly };
}

test("G8 a detached wheel retains its launch motion and lands after striking a post independently", { skip: !cli }, async t => {
  const { scene, crash } = detachedWheelFixture(175);
  const result = await runScene(t, scene, { crash });
  assert.equal(result.run.status, 0, result.run.stderr);
  const releases = events(result.frames, "physics_object_spawned").filter(e => e.kind === "detached_component");
  assert.equal(releases.length, 1);
  const [release] = releases;
  assert.equal(release.source_component_id, "front_right_wheel");
  assert.equal(release.mass_kg, 30);
  assert.ok(release.wheel_center_m[2] > 0.48 && release.velocity_mps[2] > 1);
  assert.ok(release.wheel_angular_velocity_rad_s[1] > 10);
  const [looseStrike] = events(result.frames, "contact").filter(e =>
    e.source === "guardrail_post" && e.agent_ids.includes(release.object_id));
  assert.ok(looseStrike && looseStrike.contact_time_ns >= release.release_time_ns);
  assert.deepEqual(looseStrike.contact_parts, ["post", "loose_wheel"]);
  assert.ok(Math.abs(looseStrike.normal_xyz[0]) > 0.99);
  assert.equal(looseStrike.dissipated_energy_j, 160);
  const rows = frameRows(result.frames).flatMap(frame => (frame.observation.physics_objects ?? []).filter(o => o.id === release.object_id)
    .map(object => ({ time: frame.observation.time_ns, object })));
  assert.ok(rows.length > 30);
  const falling = rows.find(row => row.time === 1000000000);
  assert.ok(falling && falling.object.velocity_mps[2] < 0);
  const duration = (falling.time - release.release_time_ns) / 1e9;
  assert.ok(Math.abs(falling.object.wheel_motion.center_m[2] -
    (release.wheel_center_m[2] + release.velocity_mps[2] * duration - 0.5 * 9.81 * duration * duration)) < 1e-6);
  assert.equal(falling.object.wheel_motion.ground_normal_impulse_ns, 0);
  const landing = rows.find(row => row.object.wheel_motion.first_ground_contact_s !== undefined);
  assert.ok(landing && landing.object.wheel_motion.first_ground_contact_s > 0.30 &&
    landing.object.wheel_motion.first_ground_contact_s < 0.48);
  assert.ok(landing.object.wheel_motion.ground_normal_impulse_ns > 75);
  for (const { object } of rows) {
    assert.ok(Math.abs(Math.hypot(...object.wheel_motion.orientation_wxyz) - 1) < 1e-9);
    assert.ok(object.position_m[2] >= -0.004);
  }
  t.diagnostic(`Free wheel launch ${release.release_time_ns / 1e9} s, ground contact ${landing.object.wheel_motion.first_ground_contact_s.toFixed(5)} s later`);
});

test("G8 a detached wheel hits a surveyed road step independently", { skip: !cli }, async t => {
  const { scene, crash, assembly } = detachedWheelFixture(150);
  assembly.release_lane_road = true;
  const lane = scene.map.lanes.find(row => row.id === "main");
  lane.centerline_m = [[0, 0, 0], [73, 0, 0], [75.25, 0, -0.045], [75.25, 0, 0.255], [900, 0, 0.255]];
  const result = await runScene(t, scene, { crash });
  assert.equal(result.run.status, 0, result.run.stderr);
  const [release] = events(result.frames, "physics_object_spawned").filter(event => event.kind === "detached_component");
  assert.ok(release);
  const [step] = events(result.frames, "wheel_ground_contact").filter(event => event.object_id === release.object_id);
  assert.ok(step && step.contact_time_ns > release.release_time_ns);
  assert.equal(step.source, "road_step_face");
  assert.equal(step.kind, "wheel_road_step");
  assert.deepEqual(step.contact_parts, [null, "loose_wheel"]);
  close(step.position_m[0], 75.25, "world road step station", 1e-10);
  assert.ok(step.normal_xyz[0] < -0.5 && step.normal_impulse_ns > 50);
  t.diagnostic(`Detached wheel step impact ${step.contact_time_ns / 1e9} s, ${step.normal_impulse_ns.toFixed(2)} N·s`);
});

test("G8 a detached wheel lands on the surveyed side of a bend", { skip: !cli }, async t => {
  const { scene, crash, assembly } = detachedWheelFixture(143);
  assembly.release_lane_road = true;
  const lane = scene.map.lanes.find(row => row.id === "main");
  scene.map.lanes = [lane];
  lane.centerline_m = [[0, 0, 0], [73, 0, 0], [76, 0.60, 0], [79, 1.70, 0], [900, 1.70, 0]];
  lane.left_boundary_m = [[0, 1.75, 0], [73, 1.75, 0], [76, 2.35, -0.025], [79, 3.45, -0.14], [900, 3.45, -0.14]];
  lane.right_boundary_m = [[0, -1.75, 0], [73, -1.75, 0], [76, -1.15, -0.19], [79, -0.05, -0.33], [900, -0.05, -0.33]];
  const result = await runScene(t, scene, { crash });
  assert.equal(result.run.status, 0, result.run.stderr);
  const [release] = events(result.frames, "physics_object_spawned").filter(event => event.kind === "detached_component");
  assert.ok(release);
  const rows = frameRows(result.frames).flatMap(frame => (frame.observation.physics_objects ?? [])
    .filter(object => object.id === release.object_id));
  const landing = rows.find(object => object.wheel_motion?.first_ground_contact_s !== undefined);
  assert.ok(landing, "the free wheel touches the surveyed lower half of the lane");
  const { center_m: [x, , z], first_ground_contact_s: touchdown, ground_normal_impulse_ns: impulse } = landing.wheel_motion;
  assert.ok(x > 75.5 && z < 0.23 && touchdown > 0.40 && impulse > 75, JSON.stringify(landing.wheel_motion));
  t.diagnostic(`Surveyed bend: first tyre support ${touchdown.toFixed(5)} s after launch at hub z=${z.toFixed(3)} m`);
});

test("G8 tyre and travel settings require valid unsprung geometry", { skip: !cli }, async t => {
  const { scene, crash } = supportedBeamFixture(85);
  const geometry = crash.guardrail_vehicle_geometry.striker;
  geometry.wheel_assembly.tyre_compliance = { stiffness_n_per_m: 10000, damping_ns_per_m: 1200, max_compression_m: 0.09 };
  const staticBottom = await runScene(t, scene, { crash });
  assert.notEqual(staticBottom.run.status, 0);
  assert.match(staticBottom.run.stderr, /static compression must be below maximum compression/);
  delete geometry.wheel_assembly.tyre_compliance;
  geometry.wheel_assembly.beam_tread_compliance = {
    stiffness_n_per_m: 950000, damping_ns_per_m: 6000, max_compression_m: geometry.wheel_width_m,
  };
  const outOfTread = await runScene(t, scene, { crash });
  assert.notEqual(outOfTread.run.status, 0);
  assert.match(outOfTread.run.stderr, /beam_tread_compliance: expected finite tyre rates and positive maximum compression within the tyre envelope/);
  delete geometry.wheel_assembly.beam_tread_compliance;
  geometry.wheel_assembly.spin_dynamics = { inertia_kg_m2: 0, longitudinal_stiffness_n: 65000 };
  const invalidSpin = await runScene(t, scene, { crash });
  assert.notEqual(invalidSpin.run.status, 0);
  assert.match(invalidSpin.run.stderr, /spin_dynamics: expected positive, finite spin inertia and longitudinal stiffness/);
  delete geometry.wheel_assembly.spin_dynamics;
  geometry.wheel_assembly.unsprung_vertical = false;
  geometry.wheel_assembly.spatial_release = true;
  const unsupportedRelease = await runScene(t, scene, { crash });
  assert.notEqual(unsupportedRelease.run.status, 0);
  assert.match(unsupportedRelease.run.stderr, /spatial_release: requires unsprung_vertical/);
  delete geometry.wheel_assembly.spatial_release;
  geometry.wheel_assembly.release_lane_road = true;
  const missingSpatial = await runScene(t, scene, { crash });
  assert.notEqual(missingSpatial.run.status, 0);
  assert.match(missingSpatial.run.stderr, /release_lane_road: requires spatial_release/);
  delete geometry.wheel_assembly.release_lane_road;
  geometry.chassis_axle_suspension.travel_limits = {
    front_compression_m: 0.10, front_extension_m: 0.14, rear_compression_m: 0.12, rear_extension_m: 0.15,
  };
  const missingHubs = await runScene(t, scene, { crash });
  assert.notEqual(missingHubs.run.status, 0);
  assert.match(missingHubs.run.stderr, /travel_limits: requires unsprung_vertical/);
});

test("G8 released guardrail panels retain a local W-beam fold in all spatial release modes", { skip: !cli }, async t => {
  const foldSpec = { yield_energy_j: 10, plastic_resistance_n: 600, half_span_m: 0.75, max_depth_m: 0.09 };
  const activePosts = Object.fromEntries(runSections.map(id => [id, { stiffness_n_per_m: 80000, failure_force_n: 400 }]));
  const makeCrash = ({ dynamics: options, isolated = false }) => ({
    ...dynamicGuardrailBlock({
      ...(isolated && { joint_failure_force_n: 15000 }),
      dynamics: { mass_kg_per_m: 85 / 8, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000,
        released_panel_fold: foldSpec, ...options },
    }),
    guardrail_posts: isolated ? { "test-rail": { stiffness_n_per_m: 80000, failure_force_n: 16000 } } : activePosts,
  });
  const modes = [
    { isolated: true, dynamics: { plastic_support: true, release_isolated_sections: true, isolated_section_roll: true } },
    { dynamics: { release_connected_spans: true, connected_span_roll: true } },
    { dynamics: { release_connected_spans: true, released_bending: {
      stiffness_nm_per_rad: 2200, damping_nms_per_rad: 65, spatial: true,
    } } },
  ];
  for (const [i, mode] of modes.entries()) {
    const result = await runScene(t, dynamicGuardrailScene(140), { crash: makeCrash(mode) });
    assert.equal(result.run.status, 0, result.run.stderr);
    const folds = events(result.frames, "guardrail_panel_folded");
    assert.ok(folds.length > 0);
    const frames = frameRows(result.frames);
    const rail = frame => frame.observation.physics_objects.find(row => row.id === "test-rail");
    const first = folds[0];
    assert.equal(first.object_id, "test-rail");
    assert.ok(first.panel_fold_station_m > 2 && first.panel_fold_station_m < 4, "the fold forms at the struck part of the beam");
    close(first.panel_fold_depth_m, foldSpec.max_depth_m, "the first fold reaches the configured depth stop");
    const allHits = events(result.frames, "contact");
    for (const fold of folds) {
      assert.equal(fold.object_id, "test-rail");
      assert.ok(fold.panel_fold_work_j > 0);
      const budget = allHits.filter(hit => hit.source === "spatial_box" && hit.contact_time_ns === fold.contact_time_ns &&
        hit.agent_ids.includes(fold.object_id)).reduce((sum, hit) => sum + hit.dissipated_energy_j, 0);
      assert.ok(budget >= fold.panel_fold_work_j, "fold energy is charged to the dissipated spatial impact work");
    }
    const after = frames.find(frame => frame.observation.tick === first.tick);
    const profile = rail(after).guardrail_profile;
    assert.ok(rail(after).guardrail_released && profile.station_panel_up_xyz.length === profile.stations_m.length);
    const last = frames.at(-1);
    const settled = rail(last).guardrail_profile;
    assert.deepEqual(settled.panel_folds[0], profile.panel_folds[0], "the first crease survives later motion");
    assert.ok(last.observation.physics_objects.filter(row => row.id !== "test-rail").every(row => !row.guardrail_profile?.panel_folds),
      "loading one panel preserves its neighbors' material state");
    close(settled.panel_folds.reduce((sum, fold) => sum + fold.plastic_work_j, 0),
      folds.reduce((sum, event) => sum + event.panel_fold_work_j, 0), "work retained in the observed folds");
    if (!mode.isolated) {
      const left = last.observation.physics_objects.find(row => row.id === "left-neighbor").guardrail_profile;
      const right = last.observation.physics_objects.find(row => row.id === "right-neighbor").guardrail_profile;
      assert.deepEqual(left.stations_m.at(-1), settled.stations_m[0]);
      assert.deepEqual(settled.stations_m.at(-1), right.stations_m[0]);
    }
    if (i === 2) {
      const later = settled.panel_folds[1];
      assert.ok(later && Math.abs(later.lower_offset_m - later.upper_offset_m) > 0.01,
        "an off-height follow-up impact folds the two flange edges by different amounts");
    }
  }
  const rejected = await runScene(t, dynamicGuardrailScene(4), { crash: makeCrash({ dynamics: {} }) });
  assert.notEqual(rejected.run.status, 0);
  assert.match(rejected.run.stderr, /released_panel_fold: requires a spatial guardrail release mode/);
});

test("G8 released guardrail joints bend in space and keep their physical pins and rendered seams closed", { skip: !cli }, async t => {
  const scene = dynamicGuardrailScene(195);
  const crash = { ...dynamicGuardrailBlock({ dynamics: {
    mass_kg_per_m: 85 / 8, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000,
    release_connected_spans: true,
    released_bending: { stiffness_nm_per_rad: 2200, damping_nms_per_rad: 65, spatial: true },
  } }), guardrail_posts: Object.fromEntries(runSections.map(id => [id, { stiffness_n_per_m: 80000, failure_force_n: 400 }])) };
  const result = await runScene(t, scene, { crash });
  assert.equal(result.run.status, 0, result.run.stderr);
  const [release] = events(result.frames, "guardrail_span_released");
  assert.deepEqual(release.section_ids, runSections);
  assert.ok(release.joint_capture_loss_j > 0);
  assert.ok(events(result.frames, "contact").some(event =>
    event.source === "spatial_box" && event.agent_ids.includes("test-rail") && event.normal_impulse_ns > 0));
  const sequence = frameRows(result.frames).filter(frame => frame.observation.tick >= release.tick).map(frame => frame.observation);
  let peakTilt = 0, pinGap = 0, peakFrame = 0;
  const members = observation => runSections.map(id => observation.physics_objects.find(row => row.id === id));
  for (const [i, observation] of sequence.entries()) {
    const rows = members(observation);
    assert.equal(new Set(rows.map(row => JSON.stringify(row.guardrail_roll.center_m))).size, 5);
    for (const [part, row] of rows.entries()) {
      assert.equal(row.mass_kg, 85);
      assert.equal(row.guardrail_span_id, runSections[0]);
      assert.ok(row.position_m[2] >= -1e-7, "individual steel profiles do not sink through the support plane");
      assert.equal(row.guardrail_profile.flexible_span, true);
      if (part + 1 === rows.length) continue;
      const a = row.guardrail_profile, b = rows[part + 1].guardrail_profile;
      assert.deepEqual(a.stations_m.at(-1), b.stations_m[0]);
      assert.deepEqual(a.end_panel_up_xyz[1], b.end_panel_up_xyz[0]);
      const joint = a.next_joint_spatial;
      pinGap = Math.max(pinGap, joint.pin_gap_m);
      const up = a.panel_up_xyz;
      const yaw = joint.rotation_xyz_rad.reduce((sum, value, axis) => sum + value * up[axis], 0);
      const tilt = Math.hypot(...joint.rotation_xyz_rad.map((value, axis) => value - yaw * up[axis]));
      if (tilt > peakTilt) {
        peakTilt = tilt;
        peakFrame = i;
      }
    }
  }
  assert.ok(peakTilt > 0.02, "the joint bends out of the horizontal plane");
  assert.ok(pinGap < 1e-6, "spatial pin anchors remain coincident");
  assert.ok(members(sequence.at(-1)).every(row => row.guardrail_roll.ground_normal_impulse_ns > 0));
  const interpolated = interpolateObservation(sequence[peakFrame - 1], sequence[peakFrame], 0.5);
  const vertices = runSections.map(id => {
    const row = interpolated.objects.find(candidate => candidate.id === id);
    const mesh = new MeshBuilder();
    addCurvedGuardrail(mesh, row.guardrail_profile, row.height_m);
    const points = new Set();
    for (let i = 0; i < mesh.data.length; i += STRIDE) {
      points.add(mesh.data.slice(i, i + 3).map(value => Math.round(value * 1e8)).join(","));
    }
    return points;
  });
  for (const [i, points] of vertices.slice(1).entries()) {
    assert.equal([...points].filter(key => vertices[i].has(key)).length, 46, "interpolation keeps each full W-shaped seam closed");
  }

  const cleared = dynamicGuardrailScene(140);
  cleared.actions[94].physics = { cleared_objects: ["test-rail"] };
  const split = await runScene(t, cleared, { crash });
  assert.equal(split.run.status, 0, split.run.stderr);
  const after = frameRows(split.frames).find(frame => frame.observation.tick === 95).observation.physics_objects;
  assert.equal(after.some(row => row.id === "test-rail"), false);
  const left = after.find(row => row.id === "left-neighbor"), right = after.find(row => row.id === "right-neighbor");
  assert.equal(left.guardrail_span_id, "left-end");
  assert.equal(right.guardrail_span_id, "right-neighbor");
  assert.equal(left.guardrail_profile.joined[1], false);
  assert.equal(right.guardrail_profile.joined[0], false);
  assert.equal(left.guardrail_profile.next_joint_spatial, undefined);
  assert.ok(right.guardrail_profile.next_joint_spatial.pin_gap_m < 1e-6);

  const invalid = structuredClone(crash);
  invalid.guardrail_runs[0].dynamics.released_bending.plasticity = {
    yield_moment_nm: 620, post_yield_stiffness_nm_per_rad: 320, fracture_work_j: -1,
  };
  const rejected = await runScene(t, dynamicGuardrailScene(4), { crash: invalid });
  assert.notEqual(rejected.run.status, 0);
  assert.match(rejected.run.stderr, /fracture_work_j: expected positive fracture work/);
  t.diagnostic(`Relative rotation out of plane reached ${(peakTilt * 180 / Math.PI).toFixed(2)}°, maximum native gap ${pinGap.toExponential(2)} m`);
});

test("G8 spatial guardrail joints yield, unload and fracture at the accumulated plastic-work threshold", { skip: !cli }, async t => {
  const yieldMoment = 320, stiffness = 2200, hardening = 300;
  const block = work => ({ ...dynamicGuardrailBlock({ dynamics: {
    mass_kg_per_m: 85 / 8, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000,
    release_connected_spans: true,
    released_bending: { stiffness_nm_per_rad: stiffness, damping_nms_per_rad: 65, spatial: true,
      plasticity: { yield_moment_nm: yieldMoment, post_yield_stiffness_nm_per_rad: hardening,
        ...(work !== undefined && { fracture_work_j: work }) } },
  } }), guardrail_posts: Object.fromEntries(runSections.map(id => [id, { stiffness_n_per_m: 80000, failure_force_n: 400 }])) });
  const supported = await runScene(t, dynamicGuardrailScene(195), { crash: block() });
  assert.equal(supported.run.status, 0, supported.run.stderr);
  assert.equal(events(supported.frames, "guardrail_joint_failed").length, 0);
  const reference = frameRows(supported.frames);
  const material = hardening / (1 - hardening / stiffness);
  const rail = (f, id) => f.observation.physics_objects?.find(row => row.id === id);
  const joint = (f, id) => rail(f, id)?.guardrail_profile?.next_joint_spatial;
  let outOfPlane = 0;
  let observedUnloading = false;
  for (const id of runSections.slice(0, -1)) {
    let prior;
    for (const frame of reference) {
      const current = joint(frame, id);
      if (!current) continue;
      const permanent = current.material_permanent_rotation_xyz_rad;
      const moment = current.material_moment_xyz_nm;
      const effective = Math.hypot(...moment.map((value, i) => value - material * permanent[i]));
      assert.ok(effective <= yieldMoment + 1e-6, "moment lies on or within the vector yield surface");
      outOfPlane = Math.max(outOfPlane, Math.hypot(permanent[0], permanent[1]));
      assert.ok(current.pin_gap_m < 1e-6);
      if (prior) {
        assert.ok(current.plastic_work_j >= prior.plastic_work_j);
        if (current.plastic_work_j > 1 && current.plastic_work_j === prior.plastic_work_j &&
            Math.hypot(...moment) < Math.hypot(...prior.material_moment_xyz_nm) - 0.1) {
          assert.deepEqual(permanent, prior.material_permanent_rotation_xyz_rad);
          observedUnloading = true;
        }
      }
      prior = current;
    }
  }
  assert.ok(outOfPlane > 0.005 && observedUnloading);

  const limit = 100;
  const fractured = await runScene(t, dynamicGuardrailScene(195), { crash: block(limit) });
  assert.equal(fractured.run.status, 0, fractured.run.stderr);
  const failures = events(fractured.frames, "guardrail_joint_failed").filter(event => event.source === "released_joint_bending");
  assert.equal(failures.length, 2);
  assert.equal(new Set(failures.map(event => event.section_ids.join("/"))).size, failures.length);
  const first = failures[0];
  assert.deepEqual(first.section_ids, ["left-neighbor", "test-rail"]);
  assert.equal(first.joint_fracture_work_j, limit);
  assert.ok(first.joint_plastic_work_j >= limit && first.joint_plastic_work_j < limit + 3);
  assert.ok(first.joint_stored_energy_j > 0 && Math.hypot(...first.joint_material_permanent_rotation_xyz_rad) > 0.2);
  const sequence = frameRows(fractured.frames);
  const frameAt = tick => sequence.find(frame => frame.observation.tick === tick);
  const before = frameAt(first.tick - 1);
  assert.ok(joint(before, "left-neighbor").plastic_work_j < limit, "the previous frame is below the threshold");
  const after = frameAt(first.tick);
  for (const [i, id] of first.section_ids.entries()) {
    const end = 1 - i;
    const member = rail(after, id);
    assert.equal(member.guardrail_profile.joined[end], false);
    assert.ok(member.guardrail_profile.end_panel_up_xyz[end]);
    assert.equal(member.guardrail_span_id, i === 0 ? "left-end" : "test-rail");
    const vertexCount = row => {
      const mesh = new MeshBuilder();
      addCurvedGuardrail(mesh, row.guardrail_profile, row.height_m);
      return mesh.vertexCount;
    };
    assert.equal(vertexCount(member) - vertexCount(rail(before, id)), 132, "fracture closes the formerly open W profile");
  }
  assert.equal(joint(after, "left-neighbor"), undefined);
  assert.ok(joint(after, "test-rail").plastic_work_j >= joint(before, "test-rail").plastic_work_j);
  const later = frameAt(114);
  const tip = (row, side) => {
    const [a, b] = row.guardrail_profile.stations_m.at(side);
    return a.map((value, axis) => (value + b[axis]) / 2);
  };
  const a = tip(rail(later, "left-neighbor"), -1), b = tip(rail(later, "test-rail"), 0);
  assert.ok(Math.hypot(...a.map((value, axis) => value - b[axis])) > 0.1, "the fractured steel fragments move apart");
  assert.deepEqual(runSections.map(id => rail(sequence.at(-1), id).guardrail_span_id),
    ["left-end", "left-end", "test-rail", "right-neighbor", "right-neighbor"]);
  assert.ok(events(fractured.frames, "contact").some(event => event.tick > failures[1].tick &&
    event.source === "spatial_box" && event.agent_ids.includes("test-rail") && event.normal_impulse_ns > 0),
    "the detached central panel still takes a spatial impact");
  t.diagnostic(`First spatial fracture at ${(first.failure_time_ns / 1e6).toFixed(3)} ms, ${first.joint_plastic_work_j.toFixed(3)} J`);
});

test("G8 a connected guardrail rolls as one spatial body and splits cleanly when a section is cleared", { skip: !cli }, async t => {
  const scene = dynamicGuardrailScene(415);
  scene.map.lanes.push({ ...scene.map.lanes[0], id: "probe-road", centerline_m: [[0, 0, 0.22], [900, 0, 0.22]] });
  scene.actions[149] = { target_tick: 150, physics: { cleared: ["striker"] } };
  scene.actions[150] = { target_tick: 151, arrivals: [arrival("probe", "probe-road", 70, 18)] };
  for (const action of scene.actions.slice(151)) action.accelerations = [{ agent_id: "probe", acceleration_mps2: 0 }];
  const crash = { ...dynamicGuardrailBlock({ dynamics: {
    mass_kg_per_m: 85 / 8, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000,
    release_connected_spans: true, connected_span_roll: true,
  } }), guardrail_posts: Object.fromEntries(runSections.map(id => [id, { stiffness_n_per_m: 80000, failure_force_n: 400 }])) };
  const run = await runScene(t, scene, { crash });
  assert.equal(run.run.status, 0, run.run.stderr);
  const releases = events(run.frames, "guardrail_span_released");
  assert.equal(releases.length, 1);
  const [release] = releases;
  assert.deepEqual(release.section_ids, runSections);
  assert.equal(events(run.frames, "guardrail_section_released").length, 0);
  const firstPostLoss = events(run.frames, "guardrail_post_failed");
  assert.equal(firstPostLoss.length, 5);
  assert.equal(release.release_time_ns, Math.max(...firstPostLoss.map(event => event.failure_time_ns)));
  assert.ok(release.rigid_capture_loss_j > 0);
  const hit = events(run.frames, "contact").find(event => event.source === "spatial_box");
  assert.ok(hit);
  assert.deepEqual(hit.agent_ids, ["striker", "test-rail"], "the contact is reported on the struck member");
  assert.ok(hit.normal_impulse_ns > 100);
  close(Math.hypot(...hit.normal_xyz), 1, "unit spatial contact normal");

  const objects = frame => new Map(frame.observation.physics_objects.map(object => [object.id, object]));
  const released = frameRows(run.frames).filter(frame => frame.observation.tick >= release.tick);
  const start = objects(released[0]);
  assert.ok(start.get("test-rail").position_m[2] > 0.4);
  const initial = start.get("test-rail").guardrail_roll;
  assert.equal(initial.ground_normal_impulse_ns, 0);
  let ground;
  let maximumTilt = 0;
  const delta = (a, b) => a.map((value, i) => value - b[i]);
  for (const frame of released) {
    const rows = objects(frame);
    const middle = rows.get("test-rail");
    const shared = middle.guardrail_roll;
    if (!ground && shared.ground_normal_impulse_ns > 0) ground = frame.observation.tick;
    maximumTilt = Math.max(maximumTilt, Math.acos(Math.max(-1, Math.min(1, middle.guardrail_profile.panel_up_xyz[2]))));
    for (const [i, id] of runSections.entries()) {
      const member = rows.get(id);
      assert.equal(member.mass_kg, 85);
      assert.equal(member.guardrail_span_id, runSections[0]);
      assert.deepEqual(member.guardrail_roll, shared);
      assert.ok(member.position_m[2] >= -1e-7);
      if (i === 0) continue;
      const previous = runSections[i - 1];
      const neighbor = rows.get(previous);
      assert.deepEqual(neighbor.guardrail_profile.stations_m.at(-1), member.guardrail_profile.stations_m[0]);
      close(Math.hypot(...delta(middle.guardrail_profile.stations_m[0][0], member.guardrail_profile.stations_m.at(-1)[0])),
        Math.hypot(...delta(start.get("test-rail").guardrail_profile.stations_m[0][0], start.get(id).guardrail_profile.stations_m.at(-1)[0])),
        "relative station spacing under a common three-dimensional rotation", 1e-8);
    }
  }
  assert.ok(ground > release.tick && maximumTilt > 0.1);
  const raisedHit = events(run.frames, "contact").find(event =>
    event.source === "spatial_box" && event.agent_ids.includes("probe") && event.agent_ids.includes("test-rail"));
  assert.ok(raisedHit && raisedHit.tick > ground && raisedHit.normal_impulse_ns > 100);

  const cleared = dynamicGuardrailScene(113);
  const clearTick = release.tick + 25;
  cleared.actions[clearTick - 1].physics = { cleared_objects: ["test-rail"] };
  const split = await runScene(t, cleared, { crash });
  assert.equal(split.run.status, 0, split.run.stderr);
  const splitFrames = frameRows(split.frames);
  const before = objects(splitFrames.find(frame => frame.observation.tick === clearTick - 1));
  const after = objects(splitFrames.find(frame => frame.observation.tick === clearTick));
  assert.equal(after.has("test-rail"), false);
  for (const id of runSections.filter(id => id !== "test-rail")) {
    const member = after.get(id);
    const expected = id.startsWith("left-") ? "left-end" : "right-neighbor";
    assert.equal(member.guardrail_span_id, expected);
    assert.ok(member.guardrail_roll);
    assert.ok(Math.hypot(...delta(before.get(id).velocity_mps, member.velocity_mps)) < 0.2,
      "remaining sections retain their airborne point velocities across the split");
  }
  assert.equal(after.get("left-neighbor").guardrail_profile.joined[1], false);
  assert.equal(after.get("right-neighbor").guardrail_profile.joined[0], false);
  const afterGround = objects(splitFrames.at(-1));
  assert.ok(afterGround.get("left-end").guardrail_roll.ground_normal_impulse_ns > 0);
  assert.ok(afterGround.get("right-neighbor").guardrail_roll.ground_normal_impulse_ns > 0);
  assert.notDeepEqual(afterGround.get("left-end").guardrail_roll.center_m, afterGround.get("right-neighbor").guardrail_roll.center_m);

  const conflicting = structuredClone(crash);
  conflicting.guardrail_runs[0].dynamics.released_bending = { stiffness_nm_per_rad: 18000, damping_nms_per_rad: 1200 };
  const invalid = await runScene(t, dynamicGuardrailScene(4), { crash: conflicting });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /connected_span_roll: requires a rigid release_connected_spans run/);
  t.diagnostic(`Five sections released at ${(release.release_time_ns / 1e9).toFixed(4)} s, touched down at tick ${ground}, tilted up to ${(maximumTilt * 180 / Math.PI).toFixed(2)}°`);
});

test("G8 a connected rail span detaches after its last post fails and keeps its deflected seams", { skip: !cli }, async t => {
  const scene = dynamicGuardrailScene(330);
  const posts = Object.fromEntries(runSections.map(id => [id, { stiffness_n_per_m: 80000, failure_force_n: 400 }]));
  const makeBlock = (release, guardrail_posts = posts, continuous_profile = true) => ({
    ...dynamicGuardrailBlock({ continuous_profile, dynamics: {
      mass_kg_per_m: 85 / 8, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000,
      release_connected_spans: release,
    } }),
    guardrail_posts,
  });
  const crash = makeBlock(true);
  const detached = await runScene(t, scene, { crash });
  const repeat = await runScene(t, scene, { crash });
  const stillSupported = await runScene(t, scene, { crash: makeBlock(true, { ...posts,
    "right-end": { stiffness_n_per_m: 80000, failure_force_n: 120000 },
  }) });
  const disabled = await runScene(t, scene, { crash: makeBlock(false) });
  for (const testRun of [detached, repeat, stillSupported, disabled]) assert.equal(testRun.run.status, 0, testRun.run.stderr);
  assert.equal(detached.stdout, repeat.stdout);
  assert.equal(events(stillSupported.frames, "guardrail_span_released").length, 0);
  assert.equal(events(disabled.frames, "guardrail_span_released").length, 0);
  assert.equal(events(detached.frames, "guardrail_joint_failed").length, 0);
  assert.equal(events(detached.frames, "guardrail_section_released").length, 0);
  const postsLost = events(detached.frames, "guardrail_post_failed");
  const release = events(detached.frames, "guardrail_span_released")[0];
  assert.ok(release, JSON.stringify(postsLost));
  assert.equal(events(detached.frames, "guardrail_span_released").length, 1);
  assert.deepEqual(release.section_ids, runSections);
  assert.equal(postsLost.length, runSections.length);
  assert.equal(release.release_time_ns, Math.max(...postsLost.map(post => post.failure_time_ns)));
  assert.ok(release.velocity_mps[0] > 0 && release.rigid_capture_loss_j > 0 && release.released_support_energy_j > 0);
  const releasedFrames = frameRows(detached.frames).filter(frame => frame.observation.tick >= release.tick);
  const members = frame => new Map(frame.observation.physics_objects.map(row => [row.id, row]));
  const startingRows = members(releasedFrames[0]);
  const distance = (first, second) => Math.hypot(first.position_m[0] - second.position_m[0], first.position_m[1] - second.position_m[1]);
  for (const frame of releasedFrames) {
    const rows = members(frame);
    for (let i = 0; i < runSections.length; i++) {
      const id = runSections[i], current = rows.get(id);
      assert.equal(current.guardrail_released, true);
      assert.equal(current.guardrail_span_id, runSections[0]);
      assert.equal(current.mass_kg, 85);
      if (i === 0) continue;
      const prior = runSections[i - 1], neighbor = rows.get(prior);
      assert.deepEqual(current.guardrail_profile.stations_m[0], neighbor.guardrail_profile.stations_m.at(-1));
      close(distance(current, neighbor), distance(startingRows.get(id), startingRows.get(prior)), "rigid member spacing", 1e-9);
    }
  }
  const removed = dynamicGuardrailScene(330);
  const clearTick = release.tick + 25;
  removed.actions[clearTick - 1].physics = { cleared_objects: ["test-rail"] };
  const split = await runScene(t, removed, { crash });
  assert.equal(split.run.status, 0, split.run.stderr);
  const splitRows = members(frameRows(split.frames).find(frame => frame.observation.tick === clearTick));
  assert.equal(splitRows.has("test-rail"), false);
  assert.equal(splitRows.get("left-neighbor").guardrail_span_id, "left-end");
  assert.equal(splitRows.get("right-end").guardrail_span_id, "right-neighbor");
  assert.equal(splitRows.get("left-neighbor").guardrail_profile.joined[1], false);
  assert.equal(splitRows.get("right-neighbor").guardrail_profile.joined[0], false);
  const invalid = await runScene(t, scene, { crash: makeBlock(true, posts, false) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /release_connected_spans: requires continuous_profile/);
  const end = members(releasedFrames.at(-1)).get("test-rail");
  const probeScene = dynamicGuardrailScene(550);
  probeScene.actions[329] = { target_tick: 330, physics: { cleared: ["striker"] } };
  probeScene.actions[330] = { target_tick: 331, arrivals: [arrival("probe", "main", end.position_m[0] - 5, 10)] };
  for (const action of probeScene.actions.slice(331)) action.accelerations = [{ agent_id: "probe", acceleration_mps2: 0 }];
  const struckAgain = await runScene(t, probeScene, { crash });
  assert.equal(struckAgain.run.status, 0, struckAgain.run.stderr);
  const later = events(struckAgain.frames, "contact").find(event =>
    event.agent_ids.includes("probe") && event.agent_ids.includes("test-rail"));
  assert.ok(later && !later.guardrail_deflection && later.normal_impulse_ns > 0);
  assert.equal(events(struckAgain.frames, "guardrail_span_released").length, 1);
  t.diagnostic(`${release.section_ids.length} sections detached at ${(release.release_time_ns / 1e6).toFixed(2)} ms, ${release.velocity_mps[0].toFixed(3)} m/s and ${release.rigid_capture_loss_j.toFixed(2)} J capture loss`);
});

function releasedGuardrailBendingBlock(plasticity) {
  const posts = Object.fromEntries(runSections.map(id => [id, { stiffness_n_per_m: 80000, failure_force_n: 400 }]));
  return { ...dynamicGuardrailBlock({ dynamics: {
    mass_kg_per_m: 85 / 8, support_damping_ns_per_m: 750, contact_stiffness_n_per_m: 180000,
    release_connected_spans: true, released_bending: { stiffness_nm_per_rad: 18000, damping_nms_per_rad: 1200,
      ...(plasticity && { plasticity }) },
  } }), guardrail_posts: posts };
}

function releasedGuardrailProbeScene([x, y], duration = 520) {
  const scene = dynamicGuardrailScene(duration);
  scene.map.lanes.push({ id: "probe-lane", centerline_m: [[x - 30, y, 0], [x + 60, y, 0]],
    width_m: 3.5, successors: [], allowed_types: ["car"] });
  scene.actions[329] = { target_tick: 330, physics: { cleared: ["striker"] } };
  scene.actions[330] = { target_tick: 331, arrivals: [arrival("probe", "probe-lane", 25, 10)] };
  for (const action of scene.actions.slice(331)) action.accelerations = [{ agent_id: "probe", acceleration_mps2: 0 }];
  return scene;
}

test("G8 a released guardrail bends at connected seams under a secondary impact", { skip: !cli }, async t => {
  const crash = releasedGuardrailBendingBlock();
  const coast = await runScene(t, dynamicGuardrailScene(330), { crash });
  assert.equal(coast.run.status, 0, coast.run.stderr);
  const releases = events(coast.frames, "guardrail_span_released");
  assert.equal(releases.length, 1);
  const release = releases[0];
  assert.deepEqual(release.section_ids, runSections);
  assert.ok(release.joint_capture_loss_j > 0 && release.released_support_energy_j > 0);
  assert.equal(release.rigid_capture_loss_j, undefined);
  const objectsAt = (frames, tick) => new Map(frameRows(frames).find(frame => frame.observation.tick === tick)
    ?.observation.physics_objects.map(row => [row.id, row]));
  const end = objectsAt(coast.frames, 330).get("test-rail");
  const struck = await runScene(t, releasedGuardrailProbeScene(end.position_m), { crash });
  assert.equal(struck.run.status, 0, struck.run.stderr);
  const hit = events(struck.frames, "contact").find(event =>
    event.agent_ids.includes("probe") && event.agent_ids.some(id => runSections.includes(id)));
  assert.ok(hit && hit.normal_impulse_ns > 0);
  assert.equal(events(struck.frames, "guardrail_span_released").length, 1);
  const bendAt = rows => runSections.slice(1).map((id, i) => {
    const a = rows.get(runSections[i]), b = rows.get(id);
    const angle = b.yaw_rad - a.yaw_rad;
    return Math.atan2(Math.sin(angle), Math.cos(angle));
  });
  const before = bendAt(objectsAt(struck.frames, hit.tick - 1));
  let change = 0;
  for (const frame of frameRows(struck.frames).filter(frame => frame.observation.tick >= release.tick)) {
    const rows = new Map(frame.observation.physics_objects.map(row => [row.id, row]));
    for (const [i, id] of runSections.entries()) {
      const row = rows.get(id);
      assert.equal(row.guardrail_span_id, runSections[0]);
      assert.equal(row.guardrail_profile.flexible_span, true);
      close(row.mass_kg, 85, "each flexible member keeps its mass");
      if (i) assert.deepEqual(row.guardrail_profile.stations_m[0], rows.get(runSections[i - 1]).guardrail_profile.stations_m.at(-1));
    }
    if (frame.observation.tick >= hit.tick) {
      change = Math.max(change, ...bendAt(rows).map((angle, i) => Math.abs(angle - before[i])));
    }
  }
  assert.ok(change > 0.05, "a secondary impact must change the angles between sections");
  const splitScene = dynamicGuardrailScene(145);
  const clearTick = release.tick + 25;
  splitScene.actions[clearTick - 1].physics = { cleared_objects: ["test-rail"] };
  const split = await runScene(t, splitScene, { crash });
  assert.equal(split.run.status, 0, split.run.stderr);
  const splitRows = objectsAt(split.frames, clearTick);
  assert.equal(splitRows.has("test-rail"), false);
  assert.equal(splitRows.get("left-neighbor").guardrail_span_id, "left-end");
  assert.equal(splitRows.get("right-end").guardrail_span_id, "right-neighbor");
  assert.equal(splitRows.get("left-neighbor").guardrail_profile.joined[1], false);
  assert.equal(splitRows.get("right-neighbor").guardrail_profile.joined[0], false);
  t.diagnostic(`Secondary contact at ${(hit.contact_time_ns / 1e9).toFixed(4)} s changed a joint angle by ${(change * 180 / Math.PI).toFixed(2)} degrees`);
});

test("G8 a released guardrail retains permanent seam rotation from a secondary impact", { skip: !cli }, async t => {
  const material = { yield_moment_nm: 6200, post_yield_stiffness_nm_per_rad: 3200 };
  const crash = releasedGuardrailBendingBlock(material);
  const coast = await runScene(t, dynamicGuardrailScene(330), { crash });
  assert.equal(coast.run.status, 0, coast.run.stderr);
  const end = railRows(coast.frames).at(-1);
  const struck = await runScene(t, releasedGuardrailProbeScene(end.position_m), { crash });
  assert.equal(struck.run.status, 0, struck.run.stderr);
  const hit = events(struck.frames, "contact").find(event =>
    event.agent_ids.includes("probe") && event.agent_ids.includes("test-rail"));
  assert.ok(hit && hit.normal_impulse_ns > 0);
  const release = events(struck.frames, "guardrail_span_released");
  assert.equal(release.length, 1);
  const hardening = material.post_yield_stiffness_nm_per_rad / (1 - material.post_yield_stiffness_nm_per_rad / 18_000);
  let initial, final;
  const priorWork = new Map();
  for (const frame of frameRows(struck.frames).filter(frame => frame.observation.tick >= release[0].tick)) {
    const rows = new Map(frame.observation.physics_objects.map(row => [row.id, row]));
    for (const [i, id] of runSections.entries()) {
      const row = rows.get(id);
      const profile = row.guardrail_profile;
      assert.equal(profile.flexible_span, true);
      const joint = profile.next_joint;
      if (i + 1 === runSections.length) {
        assert.equal(joint, undefined);
        continue;
      }
      assert.ok(joint);
      const stress = joint.elastic_moment_nm - hardening * joint.permanent_rotation_rad;
      assert.ok(Math.abs(stress) <= material.yield_moment_nm + 1e-7);
      close(joint.elastic_moment_nm, 18_000 * (joint.rotation_rad - joint.permanent_rotation_rad), "rotation recovers elastically about the plastic set");
      assert.ok(joint.plastic_work_j >= (priorWork.get(id) ?? 0));
      priorWork.set(id, joint.plastic_work_j);
      assert.deepEqual(profile.stations_m.at(-1), rows.get(runSections[i + 1]).guardrail_profile.stations_m[0]);
    }
    const seam = rows.get("test-rail").guardrail_profile.next_joint;
    if (frame.observation.tick === hit.tick - 1) initial = seam;
    final = seam;
  }
  const change = final.permanent_rotation_rad - initial.permanent_rotation_rad;
  const work = final.plastic_work_j - initial.plastic_work_j;
  assert.ok(change > 0.025 && work > 150, "the second strike must leave additional permanent rotation and work");
  const invalid = await runScene(t, dynamicGuardrailScene(4), { crash: releasedGuardrailBendingBlock({
    ...material, post_yield_stiffness_nm_per_rad: 18000,
  }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /plasticity: expected a positive yield moment and post-yield stiffness below elastic stiffness/);
  t.diagnostic(`Secondary joint permanent rotation increased by ${(change * 180 / Math.PI).toFixed(3)} degrees, with ${work.toFixed(2)} J additional plastic work`);
});

test("G8 a released guardrail fractures at the plastic-work threshold and both fragments remain collidable", { skip: !cli }, async t => {
  const threshold = 1700;
  const crash = releasedGuardrailBendingBlock({
    yield_moment_nm: 6200, post_yield_stiffness_nm_per_rad: 3200, fracture_work_j: threshold,
  });
  const coast = await runScene(t, dynamicGuardrailScene(330), { crash });
  assert.equal(coast.run.status, 0, coast.run.stderr);
  assert.equal(events(coast.frames, "guardrail_joint_failed").length, 0);
  const central = railRows(coast.frames).at(-1);
  const scene = releasedGuardrailProbeScene(central.position_m, 650);
  const [x, y] = railRows(coast.frames, "right-neighbor").at(-1).position_m;
  scene.map.lanes.push({ id: "fragment-lane", centerline_m: [[x - 30, y, 0], [x + 65, y, 0]],
    width_m: 3.5, successors: [], allowed_types: ["car"] });
  const [centralX, centralY] = central.position_m;
  scene.map.lanes.push({ id: "central-fragment-lane", centerline_m: [[centralX - 30, centralY, 0], [centralX + 65, centralY, 0]],
    width_m: 3.5, successors: [], allowed_types: ["car"] });
  scene.actions[520] = { target_tick: 521, physics: { cleared: ["probe"] } };
  scene.actions[521] = { target_tick: 522, arrivals: [arrival("fragment-probe", "fragment-lane", 25, 8),
    arrival("central-probe", "central-fragment-lane", 26, 10)] };
  for (const action of scene.actions.slice(522)) action.accelerations = [{ agent_id: "fragment-probe", acceleration_mps2: 0 },
    { agent_id: "central-probe", acceleration_mps2: 0 }];
  const run = await runScene(t, scene, { crash });
  assert.equal(run.run.status, 0, run.run.stderr);
  assert.equal(events(run.frames, "guardrail_span_released").length, 1);
  const failures = events(run.frames, "guardrail_joint_failed");
  assert.equal(failures.length, 1);
  const [failure] = failures;
  const contacts = events(run.frames, "contact");
  const hit = contacts.find(row => row.agent_ids.includes("probe") && row.agent_ids.includes("test-rail"));
  assert.ok(hit && failure.failure_time_ns > hit.contact_time_ns);
  assert.equal(failure.source, "released_joint_bending");
  assert.deepEqual(failure.section_ids, ["test-rail", "right-neighbor"]);
  assert.equal(failure.joint_fracture_work_j, threshold);
  assert.ok(failure.joint_plastic_work_j >= threshold && failure.joint_plastic_work_j < threshold + 5);
  assert.ok(failure.joint_stored_energy_j > 0 && failure.joint_rotation_rad > 0 && failure.joint_moment_nm > 0);
  assert.equal(failure.joint_force_n, undefined);
  const previousFrame = frameRows(run.frames).find(frame => frame.observation.tick === failure.tick - 1);
  const before = previousFrame.observation.physics_objects.find(row => row.id === "test-rail");
  assert.equal(before.guardrail_profile.joined[1], true);
  assert.ok(before.guardrail_profile.next_joint.plastic_work_j < threshold);
  const final = new Map(frameRows(run.frames).at(-1).observation.physics_objects.map(row => [row.id, row]));
  const left = final.get("test-rail"), right = final.get("right-neighbor");
  assert.equal(left.guardrail_span_id, "left-end");
  assert.equal(right.guardrail_span_id, "right-neighbor");
  assert.equal(left.guardrail_profile.joined[1], false);
  assert.equal(right.guardrail_profile.joined[0], false);
  assert.equal(left.guardrail_profile.next_joint, undefined);
  assert.ok(right.guardrail_profile.next_joint);
  assert.equal(left.mass_kg + right.mass_kg, 170);
  assert.deepEqual(final.get("left-neighbor").guardrail_profile.stations_m.at(-1), left.guardrail_profile.stations_m[0]);
  assert.deepEqual(right.guardrail_profile.stations_m.at(-1), final.get("right-end").guardrail_profile.stations_m[0]);
  const later = contacts.find(row => row.agent_ids.includes("fragment-probe") && row.agent_ids.includes("right-neighbor"));
  assert.ok(later?.normal_impulse_ns > 0 && later.contact_time_ns > failure.failure_time_ns);
  const centralHit = contacts.find(row => row.agent_ids.includes("central-probe") && row.agent_ids.includes("test-rail"));
  assert.ok(centralHit?.normal_impulse_ns > 0 && centralHit.contact_time_ns > failure.failure_time_ns);
  t.diagnostic(`Released seam opened at ${(failure.failure_time_ns / 1e9).toFixed(4)} s. Later fragment impacts applied ${centralHit.normal_impulse_ns.toFixed(1)} and ${later.normal_impulse_ns.toFixed(1)} N s`);
});

test("G8 guardrail deflects over several ticks, unloads to a permanent offset, and accounts for the rail's energy", { skip: !ready }, async t => {
  const { run, frames } = await runScene(t, guardrailScene({ repeat: true }), { crash: guardrailBlock() });
  assert.equal(run.status, 0, run.stderr);
  const impacts = events(frames, "contact");
  assert.equal(impacts.length, 1);
  const [hit] = impacts;
  assert.equal(hit.source, "guardrail_deflection");
  assert.equal(hit.kind, "object");
  const rail = hit.guardrail_deflection;
  assert.equal(rail.interrupted, false);
  assert.ok(rail.duration_s > 0.2);
  const expected = nativeCore.sampleCampbellContact(CAR.mass, hit.closing_speed_mps, CAMPBELL.yield_force_n,
    CAMPBELL.crush_stiffness_n_per_m, CAMPBELL.unloading_stiffness_n_per_m, rail.duration_s);
  close(rail.peak_deflection_m, expected.peakCompression, "peak rail deflection");
  close(rail.residual_deflection_m, expected.residualCompression, "residual rail deflection");
  close(rail.working_width_m, 0.24 + rail.peak_deflection_m, "measured from the original traffic face to the farthest part");
  close(hit.dissipated_energy_j, 0.5 * CAR.mass * (hit.closing_speed_mps ** 2 - expected.closing ** 2), "rail work");
  assert.equal(hit.damage.find(Boolean).energy_j, 0);
  const rows = railRows(frames);
  const moving = rows.filter(row => row.physics_state === "moving");
  assert.ok(moving.length >= 2);
  assert.ok(Math.max(...moving.map(row => Math.abs(row.guardrail_deflection_m))) > rail.residual_deflection_m);
  assert.equal(rows.at(-1).physics_state, "settled");
  close(rows.at(-1).guardrail_deflection_m, -rail.residual_deflection_m, "observed permanent lateral offset");
  close(rows.at(-1).position_m[0], 69.4 + rail.residual_deflection_m, "deformed collision envelope persists");
});

test("G8 oblique contact redirects the vehicle along the rail and leaves a displaced section", { skip: !cli }, async t => {
  const yaw = -25 * Math.PI / 180;
  const scene = guardrailScene({ yaw });
  const { run, frames } = await runScene(t, scene, { crash: guardrailBlock() });
  assert.equal(run.status, 0, run.stderr);
  const [hit, ...others] = events(frames, "contact");
  assert.equal(hit.source, "guardrail_deflection");
  // A rotating vehicle can return to the rail on a different corner after the first contact ends.
  for (const later of others) {
    const onset = later.contact_time_ns - (later.guardrail_deflection?.duration_s ?? 0) * 1e9;
    assert.ok(onset > hit.contact_time_ns + 1_000_000);
  }
  const velocity = agentAt(frames, hit.tick, "striker").velocity_mps;
  assert.ok(velocity[0] > 0.5 * hit.relative_speed_mps && velocity[1] < 0);
  assert.ok(railRows(frames).at(-1).guardrail_deflection_m > 0);
});

test("G8 a third body interrupts guardrail loading at the current deflection", { skip: !cli }, async t => {
  const scene = guardrailScene();
  scene.actions[7].physics = { objects: [{
    id: "stop", kind: "debris", physics_state: "settled", position_m: [70.0, 0, 0], yaw_rad: 0,
    length_m: 0.3, width_m: 0.5, height_m: 0.5,
  }] };
  const { run, frames } = await runScene(t, scene, { crash: guardrailBlock() });
  assert.equal(run.status, 0, run.stderr);
  const hits = events(frames, "contact");
  const hit = hits.find(row => row.source === "guardrail_deflection");
  assert.ok(hit, JSON.stringify(hits));
  assert.equal(hit.guardrail_deflection.interrupted, true);
  assert.equal(hit.guardrail_deflection.residual_deflection_m, undefined);
  const last = railRows(frames).at(-1);
  assert.equal(last.physics_state, "settled");
  assert.ok(last.guardrail_deflection_m < 0);
  close(Math.abs(last.guardrail_deflection_m), hit.guardrail_deflection.peak_deflection_m, "the loading-stage deflection at interruption");
});

test("G8 elastic continuity transfers guardrail deflection through both sides of a five-section run", { skip: !ready }, async t => {
  const scene = linkedGuardrailScene();
  const linked = await runScene(t, scene, { crash: linkedGuardrailBlock() });
  const isolated = await runScene(t, scene, { crash: linkedGuardrailBlock(null) });
  for (const result of [linked, isolated]) assert.equal(result.run.status, 0, result.run.stderr);
  const impacts = events(linked.frames, "contact");
  assert.equal(impacts.length, 1, "neighbor motion is driven by the connection, without a separate impact");
  const [hit] = impacts;
  assert.equal(hit.source, "guardrail_deflection");
  const rail = hit.guardrail_deflection;
  assert.equal(rail.interrupted, false);
  assert.equal(rail.adjacent_sections, 4);

  const ku = CAMPBELL.unloading_stiffness_n_per_m;
  const kOne = runJoint * ku / (runJoint + ku);
  const kTwo = runJoint * (ku + kOne) / (runJoint + ku + kOne);
  const coupling = 2 * kTwo;
  close(rail.adjacent_stiffness_n_per_m, coupling, "condensed stiffness from both ends");
  const expected = nativeCore.sampleCampbellContact(CAR.mass, hit.closing_speed_mps,
    CAMPBELL.yield_force_n * (1 + coupling / ku), CAMPBELL.crush_stiffness_n_per_m + coupling, ku + coupling, rail.duration_s);
  close(rail.peak_deflection_m, expected.peakCompression, "center deflection with elastic supports");
  close(rail.residual_deflection_m, expected.residualCompression, "center residual with elastic supports");
  assert.ok(rail.peak_deflection_m < events(isolated.frames, "contact")[0].guardrail_deflection.peak_deflection_m);
  const factors = [runJoint / (runJoint + ku + kOne), runJoint / (runJoint + ku)];
  const center = railRows(linked.frames);
  assert.ok(center.filter(row => row.physics_state === "moving").length >= 2);
  for (const [name, factor] of [
    ["left-neighbor", factors[0]], ["right-neighbor", factors[0]],
    ["left-end", factors[0] * factors[1]], ["right-end", factors[0] * factors[1]],
  ]) {
    const follower = railRows(linked.frames, name);
    assert.equal(center.length, follower.length);
    for (let i = 0; i < follower.length; i++) {
      close(follower[i].guardrail_deflection_m, center[i].guardrail_deflection_m * factor, `${name} deflection`);
      close(follower[i].velocity_mps[0], center[i].velocity_mps[0] * factor, `${name} velocity`);
    }
    assert.ok(railRows(isolated.frames, name).every(row => row.guardrail_deflection_m === 0));
  }
});

test("G8 an oblique impact transfers motion along a guardrail and removing a connected section interrupts the pulse", { skip: !cli }, async t => {
  const scene = linkedGuardrailScene({ yaw: -25 * Math.PI / 180 });
  const normal = await runScene(t, scene, { crash: linkedGuardrailBlock() });
  assert.equal(normal.run.status, 0, normal.run.stderr);
  const first = events(normal.frames, "contact")[0];
  assert.equal(first.source, "guardrail_deflection");
  assert.equal(first.guardrail_deflection.adjacent_sections, 4);
  assert.ok(Math.abs(railRows(normal.frames, "left-end").at(-1).guardrail_deflection_m) > 0.01);
  const cutTick = frameRows(normal.frames).find(frame => frame.observation.physics_objects?.some(object =>
    object.id === "left-end" && object.physics_state === "moving")).observation.tick;
  scene.actions[cutTick].physics = { cleared_objects: ["right-end"] };
  const cut = await runScene(t, scene, { crash: linkedGuardrailBlock() });
  assert.equal(cut.run.status, 0, cut.run.stderr);
  const interrupted = events(cut.frames, "contact").find(row => row.source === "guardrail_deflection");
  assert.equal(interrupted.guardrail_deflection.interrupted, true);
  assert.equal(interrupted.contact_time_ns, cutTick * 100_000_000);
  assert.ok(frameRows(cut.frames).at(-1).observation.physics_objects.every(row => row.id !== "right-end"));
});

test("G8 a second impact on a connected neighbor hands the active guardrail run to the rigid solver", { skip: !cli }, async t => {
  const scene = linkedGuardrailScene();
  const baseline = await runScene(t, scene, { crash: linkedGuardrailBlock() });
  assert.equal(baseline.run.status, 0, baseline.run.stderr);
  const firstMotion = frameRows(baseline.frames).find(frame => frame.observation.physics_objects?.some(row =>
    row.id === "right-neighbor" && row.physics_state === "moving"));
  const tick = firstMotion.observation.tick;
  const section = firstMotion.observation.physics_objects.find(row => row.id === "right-neighbor");
  scene.map.lanes.push({
    id: "second-lane", centerline_m: [[0, 16, 0], [900, 16, 0]], width_m: 3.5, successors: [], allowed_types: ["car"],
  });
  scene.actions[tick - 1].arrivals = [arrival("second-car", "second-lane", section.position_m[0] - 3.2, 23)];
  for (const action of scene.actions.slice(tick)) action.accelerations.push({ agent_id: "second-car", acceleration_mps2: 0 });
  const { run, frames } = await runScene(t, scene, {
    crash: linkedGuardrailBlock(),
    patch: ({ closed_loop }) => {
      closed_loop.diagnostic_only = true;
      closed_loop.admission = "field-replay-oracle-v1";
    },
  });
  assert.equal(run.status, 0, run.stderr);
  const eventsAtRail = events(frames, "contact");
  const second = eventsAtRail.find(row => row.agent_ids.includes("second-car"));
  assert.ok(second && second.agent_ids.includes("right-neighbor") && !second.guardrail_deflection,
    JSON.stringify(eventsAtRail));
  const original = eventsAtRail.find(row => row.source === "guardrail_deflection" && row.agent_ids.includes("striker"));
  assert.equal(original.guardrail_deflection.interrupted, true);
  assert.equal(original.contact_time_ns, second.contact_time_ns);
});

test("G8 a guardrail run rejects duplicate sections and a misaligned join", { skip: !cli }, async t => {
  const scene = linkedGuardrailScene();
  const duplicate = await runScene(t, scene, { crash: linkedGuardrailBlock(["left-neighbor", "test-rail", "left-neighbor"]) });
  assert.notEqual(duplicate.run.status, 0);
  assert.match(duplicate.run.stderr, /guardrail_runs.*belong to only one run/);
  const invalidProfile = await runScene(t, scene, { crash: linkedGuardrailBlock(runSections, runJoint, "true") });
  assert.notEqual(invalidProfile.run.status, 0);
  assert.match(invalidProfile.run.stderr, /guardrail_runs.*boolean continuous_profile/);
  const invalidForce = await runScene(t, scene, { crash: linkedGuardrailBlock(runSections, runJoint, true, 0) });
  assert.notEqual(invalidForce.run.status, 0);
  assert.match(invalidForce.run.stderr, /guardrail_runs.*joint_failure_force_n must be positive/);
  scene.actions[3].physics.objects[0].position_m[0] += 0.5;
  const misaligned = await runScene(t, scene, { crash: linkedGuardrailBlock() });
  assert.notEqual(misaligned.run.status, 0);
  assert.match(misaligned.run.stderr, /guardrail_runs.*straight, level run/);
});

test("G8 a continuous guardrail bends across exact shared edges and opens at a removed section", { skip: !cli }, async t => {
  const scene = linkedGuardrailScene();
  scene.actions[19].physics = { cleared_objects: ["right-neighbor"] };
  const { run, frames } = await runScene(t, scene, { crash: linkedGuardrailBlock(runSections, runJoint, true) });
  assert.equal(run.status, 0, run.stderr);
  const primary = events(frames, "contact").find(event => event.source === "guardrail_deflection");
  assert.ok(primary && !primary.guardrail_deflection.interrupted);
  const objects = frame => frame.observation.physics_objects;
  const before = frameRows(frames).filter(frame => frame.observation.tick >= 4 && frame.observation.tick < 20);
  assert.ok(before.length > 5 && before.some(frame => objects(frame).some(object => object.physics_state === "moving")));
  for (const frame of before) {
    const rows = new Map(objects(frame).map(row => [row.id, row]));
    for (let i = 0; i + 1 < runSections.length; i++) {
      const one = rows.get(runSections[i]).guardrail_profile, two = rows.get(runSections[i + 1]).guardrail_profile;
      assert.deepEqual(one.stations_m.at(-1), two.stations_m[0], "the native collision strips share both edges of every joint");
    }
    const center = rows.get("test-rail"), neighbor = rows.get("right-neighbor");
    const points = center.guardrail_profile.stations_m;
    const centerlineX = ([left, right]) => (left[0] + right[0]) / 2;
    close(centerlineX(points[8]), center.position_m[0], "center station follows the structural displacement");
    const fraction = 0.5 * center.length_m / (center.length_m + neighbor.length_m);
    const blend = fraction * fraction * (3 - 2 * fraction);
    close(centerlineX(points[12]), center.position_m[0] + blend * (neighbor.position_m[0] - center.position_m[0]), "cubic interpolation between centers");
  }
  const last = new Map(objects(frameRows(frames).at(-1)).map(row => [row.id, row]));
  assert.equal(last.has("right-neighbor"), false);
  assert.equal(last.get("right-end").guardrail_profile, undefined, "an isolated section has no connection over the gap");
  assert.deepEqual(last.get("test-rail").guardrail_profile.joined, [true, false]);
});

test("G8 the native collision surface follows the bent guardrail before a later impact", { skip: !cli }, async t => {
  const scene = linkedGuardrailScene();
  scene.actions[14] = { target_tick: 15, physics: { cleared: ["striker"] } };
  for (const action of scene.actions.slice(15)) delete action.accelerations;
  scene.map.lanes.push({
    id: "probe-lane", centerline_m: [[0, 9.5, 0], [900, 9.5, 0]], width_m: 3.5, successors: [], allowed_types: ["car"],
  });
  scene.actions[16].arrivals = [arrival("probe", "probe-lane", 53, 15)];
  for (const action of scene.actions.slice(17)) action.accelerations = [{ agent_id: "probe", acceleration_mps2: 0 }];
  const flat = await runScene(t, scene, { crash: linkedGuardrailBlock() });
  const curved = await runScene(t, scene, { crash: linkedGuardrailBlock(runSections, runJoint, true) });
  const primary = result => events(result.frames, "contact").find(row => row.source === "guardrail_deflection");
  close(primary(curved).guardrail_deflection.residual_deflection_m, primary(flat).guardrail_deflection.residual_deflection_m,
    "identical structural displacement for a centered first impact");
  const activation = ({ run, frames }) => {
    assert.equal(run.status, 0, run.stderr);
    const hit = events(frames, "contact").find(row => row.agent_ids.includes("probe"));
    assert.ok(hit?.agent_ids.includes("test-rail"), JSON.stringify(events(frames, "contact")));
    return hit.contact_time_ns - (hit.guardrail_deflection?.duration_s ?? 0) * 1e9;
  };
  const deltaMs = (activation(flat) - activation(curved)) / 1e6;
  assert.ok(deltaMs > 8 && deltaMs < 40, `the curved surface should be encountered sooner, got ${deltaMs.toFixed(3)} ms`);
  t.diagnostic(`The later vehicle met the curved section ${deltaMs.toFixed(2)} ms earlier`);
});

test("G8 guardrail joints fail at the analytic load cutoff and stay disconnected in later native impacts", { skip: !ready }, async t => {
  const scene = linkedGuardrailScene({ duration: 60 });
  scene.actions[13] = { target_tick: 14, physics: { cleared: ["striker"] } };
  for (const action of scene.actions.slice(14)) delete action.accelerations;
  scene.map.lanes.push({
    id: "probe-lane", centerline_m: [[0, 16, 0], [900, 16, 0]], width_m: 3.5, successors: [], allowed_types: ["car"],
  });
  scene.actions[15].arrivals = [arrival("probe", "probe-lane", 62, 3.2)];
  for (const action of scene.actions.slice(16)) action.accelerations = [{ agent_id: "probe", acceleration_mps2: 0 }];
  const capacity = 20000;
  const crash = linkedGuardrailBlock(runSections, runJoint, true, capacity);
  const first = await runScene(t, scene, { crash });
  const repeat = await runScene(t, scene, { crash });
  for (const result of [first, repeat]) assert.equal(result.run.status, 0, result.run.stderr);
  const { frames } = first;
  assert.deepEqual(frameRows(frames), frameRows(repeat.frames));
  const failures = events(frames, "guardrail_joint_failed");
  assert.deepEqual(failures.map(row => row.section_ids.slice().sort()).sort(),
    [["left-neighbor", "test-rail"], ["right-neighbor", "test-rail"]], JSON.stringify(failures));
  const pulses = events(frames, "contact").filter(row => row.source === "guardrail_deflection");
  const initial = pulses.find(row => row.agent_ids.includes("striker"));
  const later = pulses.find(row => row.agent_ids.includes("probe"));
  assert.ok(initial?.guardrail_deflection.interrupted, JSON.stringify(pulses));
  assert.equal(initial.guardrail_deflection.residual_deflection_m, undefined);
  for (const joint of failures) {
    assert.equal(joint.failure_time_ns, initial.contact_time_ns);
    close(joint.joint_force_n, capacity, "joint force");
    close(joint.joint_extension_m, capacity / runJoint, "joint extension");
    close(joint.joint_stored_energy_j, capacity ** 2 / (2 * runJoint), "stored work at rupture");
  }
  const ku = CAMPBELL.unloading_stiffness_n_per_m;
  const endSupport = runJoint * ku / (runJoint + ku);
  const secondSupport = runJoint * (ku + endSupport) / (runJoint + ku + endSupport);
  const cutoff = capacity / secondSupport;
  close(initial.guardrail_deflection.peak_deflection_m, cutoff, "cutoff displacement independent of the traffic step");
  const totalSupport = secondSupport * 2;
  const sample = nativeCore.sampleCampbellContact(CAR.mass, initial.closing_speed_mps, CAMPBELL.yield_force_n * (1 + totalSupport / ku),
    CAMPBELL.crush_stiffness_n_per_m + totalSupport, ku + totalSupport, initial.guardrail_deflection.duration_s);
  close(initial.normal_impulse_ns, CAR.mass * (initial.closing_speed_mps - sample.closing), "impulse up to the fracture");
  close(initial.dissipated_energy_j, 0.5 * CAR.mass * (initial.closing_speed_mps ** 2 - sample.closing ** 2),
    "joint stored work is not added again to the contact ledger");
  const handoff = events(frames, "contact").find(row => row.agent_ids.includes("striker") && !row.guardrail_deflection);
  assert.ok(handoff && Math.abs(handoff.contact_time_ns - initial.contact_time_ns) < 10, JSON.stringify(events(frames, "contact")));
  assert.ok(later?.agent_ids.includes("right-neighbor"), JSON.stringify(pulses));
  assert.equal(later.guardrail_deflection.adjacent_sections, 1);
  assert.equal(later.guardrail_deflection.interrupted, false);
  const byId = new Map(frameRows(frames).at(-1).observation.physics_objects.map(row => [row.id, row]));
  assert.equal(byId.get("test-rail").guardrail_profile, undefined);
  assert.deepEqual(byId.get("right-neighbor").guardrail_profile.joined, [false, true]);
  close(Math.abs(byId.get("test-rail").guardrail_deflection_m), cutoff, "the detached segment does not follow the later impact");
  t.diagnostic(`Both links failed at ${(initial.guardrail_deflection.duration_s * 1000).toFixed(2)} ms; center offset ${cutoff.toFixed(3)} m`);
});

test("G8 a guardrail joint above the pulse's entire load history leaves the replay unchanged", { skip: !cli }, async t => {
  const scene = linkedGuardrailScene();
  const active = await runScene(t, scene, { crash: linkedGuardrailBlock(runSections, runJoint, true, 1000000) });
  const baseline = await runScene(t, scene, { crash: linkedGuardrailBlock(runSections, runJoint, true) });
  for (const result of [active, baseline]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.deepEqual(frameRows(active.frames), frameRows(baseline.frames));
});

test("G8 an asymmetric guardrail load opens only the joint that reaches its limit", { skip: !cli }, async t => {
  const crash = linkedGuardrailBlock(runSections, runJoint, true, 20000);
  crash.guardrail_deflection["right-neighbor"] = { ...CAMPBELL, unloading_stiffness_n_per_m: 360000 };
  const { run, frames } = await runScene(t, linkedGuardrailScene(), { crash });
  assert.equal(run.status, 0, run.stderr);
  const failed = events(frames, "guardrail_joint_failed");
  assert.deepEqual(failed.map(row => row.section_ids), [["test-rail", "right-neighbor"]]);
  const objects = new Map(frameRows(frames).at(-1).observation.physics_objects.map(row => [row.id, row]));
  const center = objects.get("test-rail").guardrail_profile;
  assert.deepEqual(center.joined, [true, false]);
  assert.deepEqual(objects.get("right-neighbor").guardrail_profile.joined, [false, true]);
  assert.deepEqual(objects.get("left-neighbor").guardrail_profile.stations_m.at(-1), center.stations_m[0]);
});

test("G8 transferred guardrail loads break posts at their anchored displacement and leave the beam connected", { skip: !ready }, async t => {
  const scene = linkedGuardrailScene({ duration: 55 });
  scene.actions[13] = { target_tick: 14, physics: { cleared: ["striker"] } };
  scene.actions[15].arrivals = [arrival("probe", "main", 62, 9)];
  for (const action of scene.actions.slice(14)) delete action.accelerations;
  for (const action of scene.actions.slice(16)) action.accelerations = [{ agent_id: "probe", acceleration_mps2: 0 }];
  const stiffness = 80000, capacity = 6000;
  const post = { stiffness_n_per_m: stiffness, failure_force_n: capacity };
  const posts = { "left-neighbor": post, "right-neighbor": post };
  const crash = { ...linkedGuardrailBlock(runSections, runJoint, true), guardrail_posts: posts };
  const baseline = await runScene(t, scene, { crash });
  const replay = await runScene(t, scene, { crash });
  for (const result of [baseline, replay]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.deepEqual(frameRows(replay.frames), frameRows(baseline.frames));
  const { frames } = baseline;
  const failures = events(frames, "guardrail_post_failed");
  assert.deepEqual(failures.map(row => row.object_id), ["left-neighbor", "right-neighbor"]);
  assert.equal(events(frames, "guardrail_joint_failed").length, 0);
  const pulses = events(frames, "contact").filter(row => row.source === "guardrail_deflection");
  const initial = pulses.find(row => row.agent_ids.includes("striker"));
  const later = pulses.find(row => row.agent_ids.includes("probe"));
  assert.ok(initial?.guardrail_deflection.interrupted, JSON.stringify(pulses));
  assert.ok(later && !later.guardrail_deflection.interrupted, JSON.stringify(pulses));

  const ku = CAMPBELL.unloading_stiffness_n_per_m;
  const end = runJoint * ku / (runJoint + ku);
  const branch = added => runJoint * (ku + end + added) / (runJoint + ku + end + added);
  const ratio = runJoint / (runJoint + ku + end + stiffness);
  const postDeflection = capacity / stiffness;
  close(initial.guardrail_deflection.peak_deflection_m, postDeflection / ratio, "cutoff at the neighboring posts");
  close(initial.guardrail_deflection.adjacent_stiffness_n_per_m, 2 * branch(stiffness), "intact post stiffness reaches the striker");
  close(later.guardrail_deflection.adjacent_stiffness_n_per_m, 2 * branch(0), "failed posts contribute no stiffness to the later hit");
  assert.equal(later.guardrail_deflection.adjacent_sections, 4);
  const extra = 2 * branch(stiffness);
  const sample = nativeCore.sampleCampbellContact(CAR.mass, initial.closing_speed_mps, CAMPBELL.yield_force_n * (1 + extra / ku),
    CAMPBELL.crush_stiffness_n_per_m + extra, ku + extra, initial.guardrail_deflection.duration_s);
  close(initial.normal_impulse_ns, CAR.mass * (initial.closing_speed_mps - sample.closing), "impulse at exact failure time");
  close(initial.dissipated_energy_j, 0.5 * CAR.mass * (initial.closing_speed_mps ** 2 - sample.closing ** 2), "stored work is already accounted for");
  for (const row of failures) {
    assert.equal(row.failure_time_ns, initial.contact_time_ns);
    close(row.post_force_n, capacity, "post failure force");
    close(row.post_deflection_m, postDeflection, "post deflection from its ground anchor");
    close(row.post_stored_energy_j, 0.5 * capacity * postDeflection, "post stored work before failure");
    const snapshots = railRows(frames, row.object_id);
    assert.equal(snapshots[0].guardrail_post.failed, false);
    assert.equal(snapshots.at(-1).guardrail_post.failed, true);
    assert.deepEqual(snapshots[0].guardrail_post.anchor_m, snapshots.at(-1).guardrail_post.anchor_m);
    close(row.position_m[0] - snapshots[0].guardrail_post.anchor_m[0], postDeflection, "event follows the deflecting post head");
    assert.deepEqual(snapshots.at(-1).guardrail_profile.joined, [true, true]);
  }
  t.diagnostic(`Two posts failed ${(initial.guardrail_deflection.duration_s * 1000).toFixed(2)} ms after loading began`);
});

test("G8 a struck guardrail post and adjoining joints may fail at the same native instant", { skip: !cli }, async t => {
  const scene = linkedGuardrailScene();
  const cutoff = 0.35, stiffness = 70000;
  const ku = CAMPBELL.unloading_stiffness_n_per_m;
  const end = runJoint * ku / (runJoint + ku);
  const adjacent = runJoint * (ku + end) / (runJoint + ku + end);
  const crash = linkedGuardrailBlock(runSections, runJoint, true, cutoff * adjacent);
  crash.guardrail_posts = { "test-rail": { stiffness_n_per_m: stiffness, failure_force_n: cutoff * stiffness } };
  const { run, frames } = await runScene(t, scene, { crash });
  assert.equal(run.status, 0, run.stderr);
  const post = events(frames, "guardrail_post_failed");
  const joints = events(frames, "guardrail_joint_failed");
  assert.equal(post.length, 1);
  assert.equal(post[0].object_id, "test-rail");
  assert.equal(joints.length, 2);
  assert.ok(joints.every(row => row.failure_time_ns === post[0].failure_time_ns));
  const center = railRows(frames).at(-1);
  close(Math.abs(center.guardrail_deflection_m), cutoff, "struck section's cutoff");
  assert.equal(center.guardrail_post.failed, true);
  assert.equal(center.guardrail_profile, undefined);
});

test("G8 post failure uses its installation anchor over successive loads", { skip: !cli }, async t => {
  const scene = guardrailScene({ duration: 75 });
  scene.actions[0].arrivals[0] = arrival("striker", "main", 60, 3.5);
  scene.actions[39] = { target_tick: 40, physics: { cleared: ["striker"] } };
  for (const action of scene.actions.slice(40)) delete action.accelerations;
  scene.actions[41].arrivals = [arrival("probe", "main", 62, 3.5)];
  for (const action of scene.actions.slice(42)) action.accelerations = [{ agent_id: "probe", acceleration_mps2: 0 }];
  const cutoff = 0.38, stiffness = 50000;
  const crash = crashPhysicsBlock({ guardrails: { "test-rail": CAMPBELL }, guardrailPosts: {
    "test-rail": { stiffness_n_per_m: stiffness, failure_force_n: cutoff * stiffness },
  } });
  const { run, frames } = await runScene(t, scene, { crash });
  assert.equal(run.status, 0, run.stderr);
  const contacts = events(frames, "contact");
  const first = contacts.find(row => row.source === "guardrail_deflection" && row.agent_ids.includes("striker"));
  const second = contacts.find(row => row.source === "guardrail_deflection" && row.agent_ids.includes("probe"));
  assert.ok(first?.agent_ids.includes("striker") && !first.guardrail_deflection.interrupted);
  assert.ok(second?.guardrail_deflection.interrupted, JSON.stringify(contacts));
  const firstResidual = first.guardrail_deflection.residual_deflection_m;
  assert.ok(firstResidual > 0);
  assert.ok(first.guardrail_deflection.peak_deflection_m < cutoff);
  close(firstResidual + second.guardrail_deflection.peak_deflection_m, cutoff, "prior offset contributes to the anchor displacement");
  const failures = events(frames, "guardrail_post_failed");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].failure_time_ns, second.contact_time_ns);
  close(Math.abs(railRows(frames).at(-1).guardrail_deflection_m), cutoff, "cutoff on the second load");
});

test("G8 guardrail posts require a configured section and finite positive mechanics", { skip: !cli }, async t => {
  const valid = { stiffness_n_per_m: 50000, failure_force_n: 12000 };
  for (const [id, spec, error] of [
    ["unknown", valid, /expected a guardrail_deflection material/],
    ["test-rail", { ...valid, failure_force_n: 0 }, /stiffness and force must be positive/],
    ["test-rail", { ...valid, stiffness_n_per_m: 1e-300, failure_force_n: 1e300 }, /finite post deflection and energy/],
    ["test-rail", { ...valid, curve_end_fractures: false }, /curve_end_fractures.*expected a boolean with force_displacement_curve/],
    ["test-rail", { force_displacement_curve: [[0, 0], [0.1, 4000]], curve_end_fractures: "false" }, /curve_end_fractures.*expected a boolean/],
    ["test-rail", { force_displacement_curve: [[0, 0], [0.1, 4000], [0.07, 900]] }, /force_displacement_curve.*increasing deflection/],
    ["test-rail", { force_displacement_curve: [[0, 0], [0.1, 4000], [0.15, 0]] }, /force_displacement_curve.*requires a dynamic guardrail run/],
    ["test-rail", { ...valid, force_displacement_curve: [[0, 0], [0.1, 4000]] }, /stiffness and failure force or a force_displacement_curve/],
  ]) {
    const crash = crashPhysicsBlock({ guardrails: { "test-rail": CAMPBELL }, guardrailPosts: { [id]: spec } });
    const { run } = await runScene(t, guardrailScene(), { crash });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, error);
  }
});

test("G8 guardrail end hits retain rigid contact and unconfigured rails never move", { skip: !cli }, async t => {
  const defaultRun = await runScene(t, guardrailScene(), { crash: true });
  const end = await runScene(t, guardrailScene({ yaw: 0, position: [69.4, 0, 0], length: 2 }), { crash: guardrailBlock() });
  for (const { run, frames } of [defaultRun, end]) {
    assert.equal(run.status, 0, run.stderr);
    const hit = events(frames, "contact")[0];
    assert.equal(hit.kind, "object");
    assert.equal(hit.guardrail_deflection, undefined);
    assert.deepEqual(railRows(frames).at(-1).position_m, [69.4, 0, 0]);
  }
});

const ARTICULATION = {
  tractor_length_m: 6, tractor_mass_kg: 8000, tractor_yaw_inertia_kg_m2: 28_000, tractor_hitch_offset_m: -2,
  trailer_length_m: 13, trailer_mass_kg: 14_000, trailer_yaw_inertia_kg_m2: 150_000,
  trailer_hitch_offset_m: 5, trailer_axle_offset_m: -3.5, trailer_cornering_stiffness_n_per_rad: 400_000,
};
const TRAILER_ROLL = {
  track_m: 1.90, roll_axis_height_m: 1.45, roll_inertia_kg_m2: 18_000,
  roll_stiffness_nm_per_rad: 310_000, roll_damping_nms_per_rad: 29_000,
  maximum_roll_rad: 0.44, tyre_load_sensitivity: 0.25,
};
const TRAILER_AXLE_LOAD_N = ARTICULATION.trailer_mass_kg * 9.81 * ARTICULATION.trailer_hitch_offset_m /
  (ARTICULATION.trailer_hitch_offset_m - ARTICULATION.trailer_axle_offset_m);
const articulatedBlock = (spec = ARTICULATION) => crashPhysicsBlock({ articulatedVehicles: { truck: spec } });
const truckArrival = (front, speed) => ({ ...arrival("truck", "main", front, speed), type: "articulated_vehicle" });

function assertHitch(coordinates) {
  const kinematics = (body, offset) => {
    const x = offset * Math.cos(body.yaw_rad);
    const y = offset * Math.sin(body.yaw_rad);
    return [body.position_m[0] + x, body.position_m[1] + y,
      body.velocity_mps[0] - y * body.yaw_rate_rad_s, body.velocity_mps[1] + x * body.yaw_rate_rad_s];
  };
  const front = kinematics(coordinates.tractor, ARTICULATION.tractor_hitch_offset_m);
  const back = kinematics(coordinates.trailer, ARTICULATION.trailer_hitch_offset_m);
  for (const [axis, end] of front.entries()) assert.ok(Math.abs(end - back[axis]) < 1e-6, `hitch coordinate ${axis}`);
}

function curvedTruckScene({ direction = 1, speed = 8, radius = 26 } = {}) {
  const scene = twoLaneScenario({ length_m: 300, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 90 });
  const curve = Array.from({ length: 31 }, (_, index) => {
    const theta = index * Math.PI / 60;
    return [100 + radius * Math.sin(theta), direction * radius * (1 - Math.cos(theta)), 0];
  });
  scene.map.lanes[0].centerline_m = [[0, 0, 0], ...curve, [100 + radius, direction * 140, 0]];
  scene.map.lanes[0].allowed_types.push("articulated_vehicle");
  scene.actions = Array.from({ length: 90 }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 ? { arrivals: [truckArrival(90, speed)] } : { accelerations: [{ agent_id: "truck", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

test("G8 the articulated trailer follows inside a guided curve with coincident hitch positions and velocities", { skip: !cli }, async t => {
  const radius = 26;
  const scene = curvedTruckScene({ radius });
  const native = await runScene(t, scene, { crash: articulatedBlock() });
  const legacy = await runScene(t, scene, { crash: true });
  for (const result of [native, legacy]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(events(native.frames, "contact").length, 0, "the two connected bodies must not collide with each other");
  const frames = frameRows(native.frames);
  for (const { observation } of frames) {
    const row = observation.agents.find(agent => agent.id === "truck");
    if (!row) continue;
    assert.deepEqual(row.position_m, agentAt(legacy.frames, observation.tick, "truck").position_m);
    assertHitch(row.articulation);
  }
  const { tractor, trailer } = agentAt(native.frames, 58, "truck").articulation;
  assert.ok(tractor.yaw_rad > trailer.yaw_rad + 0.1, "trailer yaw lags in the left turn");
  const axleRadius = ({ position_m: [x, y], yaw_rad: yaw }, offset) =>
    Math.hypot(x + offset * Math.cos(yaw) - 100, y + offset * Math.sin(yaw) - radius);
  const tractorRearAxle = -crashPhysicsBlock().vehicle_specs.articulated_vehicle.b;
  assert.ok(axleRadius(trailer, ARTICULATION.trailer_axle_offset_m) < axleRadius(tractor, tractorRearAxle) - 0.3,
    "trailer axle cuts inside the tractor rear axle path");
});

function trailerImpactScene({ impactStation = 92, strikerSpeed = 13, duration = 32, step = 100_000_000 } = {}) {
  const scene = twoLaneScenario({ length_m: 300, lane_width_m: 3.5, step_ns: step, duration_ticks: duration });
  scene.map.lanes[0].allowed_types.push("articulated_vehicle");
  scene.map.lanes.push({
    id: "cross", centerline_m: [[impactStation, -60, 0], [impactStation, 130, 0]], width_m: 4, successors: [], allowed_types: ["car"],
  });
  scene.actions = Array.from({ length: duration }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 ? { arrivals: [truckArrival(104, 0.1), arrival("striker", "cross", 52, strikerSpeed)] }
      : { accelerations: [{ agent_id: "truck", acceleration_mps2: 0 }, { agent_id: "striker", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

test("G8 a lateral hit on the trailer transfers motion through the hitch to the tractor", { skip: !cli }, async t => {
  const scene = trailerImpactScene();
  const native = await runScene(t, scene, { crash: articulatedBlock() });
  const repeat = await runScene(t, scene, { crash: articulatedBlock() });
  assert.equal(native.run.status, 0, native.run.stderr);
  assert.equal(repeat.run.status, 0, repeat.run.stderr);
  assert.equal(native.stdout, repeat.stdout);
  const impact = events(native.frames, "contact").find(row => row.contact_parts?.includes("trailer"));
  assert.ok(impact && impact.normal_impulse_ns > 0);
  assert.equal(impact.agent_ids[impact.contact_parts.indexOf("trailer")], "truck");
  const row = agentAt(native.frames, impact.tick, "truck");
  assert.equal(row.physics_state, "moving");
  assert.ok(row.blocked_lane_ids.includes("cross"), "the hit trailer contributes to the vehicle's blocked lanes");
  assert.ok(Math.abs(row.articulation.tractor.velocity_mps[1]) > 0.05, "the tractor responds even though it was not struck");
  assert.notEqual(row.articulation.tractor.yaw_rate_rad_s, row.articulation.trailer.yaw_rate_rad_s);
  for (const frame of frameRows(native.frames).filter(row => row.observation.tick >= impact.tick)) {
    const truck = frame.observation.agents.find(agent => agent.id === "truck");
    assertHitch(truck.articulation);
  }
});

test("G8 a finite trailer pulse takes over the whole articulated vehicle before unloading", { skip: !cli }, async t => {
  const step = 5_000_000;
  const scene = trailerImpactScene({ impactStation: 94.5, duration: 220, step });
  const impact = async enabled => {
    const crash = articulatedBlock();
    crash.compliant_contact = { yield_force_n: 30_000, crush_stiffness_n_per_m: 850_000, unloading_stiffness_n_per_m: 950_000 };
    crash.compliant_contact_mode = "coupled";
    if (enabled) crash.compliant_contact_profiled_faces = true;
    const result = await runScene(t, scene, { crash });
    assert.equal(result.run.status, 0, result.run.stderr);
    const first = events(result.frames, "contact").find(row => row.contact_parts?.includes("trailer"));
    assert.ok(first?.normal_impulse_ns > 0);
    return { first, frames: result.frames };
  };
  const rigid = await impact(false);
  assert.equal(rigid.first.contact_pulse, undefined);
  const { first, frames } = await impact(true);
  assert.equal(first.source, "campbell_coupled");
  assert.equal(first.contact_pulse.interrupted, false, JSON.stringify(first));
  const age = first.contact_pulse.duration_s;
  assert.ok(age > 0.06);
  const onset = first.contact_time_ns - age * 1e9;
  close(onset, rigid.first.contact_time_ns, "rigid and compliant trailer impact share the same onset", 3_000);
  const beforeRelease = frameRows(frames).filter(frame => frame.observation.tick < first.tick)
    .map(frame => frame.observation.agents.find(agent => agent.id === "truck"))
    .filter(agent => agent?.physics_state === "moving");
  assert.ok(beforeRelease.length > 3, "the truck should enter moving physics during the pulse");
  const loaded = beforeRelease.at(-1);
  assert.ok(Math.abs(loaded.articulation.tractor.velocity_mps[1]) > 0.1, JSON.stringify(loaded.articulation));
  assert.ok(Math.abs(loaded.articulation.trailer.velocity_mps[1]) > 0.1);
  for (const agent of beforeRelease) assertHitch(agent.articulation);
  t.diagnostic(`Trailer side pulse ${(age * 1000).toFixed(3)} ms; tractor lateral speed before unloading ${loaded.articulation.tractor.velocity_mps[1].toFixed(3)} m/s`);
});

test("G8 a spatial trailer pulse updates the rolling shell and fifth-wheel limit in traffic replay", { skip: !cli }, async t => {
  const step = 5_000_000;
  const scene = trailerImpactScene({ impactStation: 94.5, strikerSpeed: 10, duration: 245, step });
  const lane = scene.map.lanes.find(lane => lane.id === "cross");
  for (const point of lane.centerline_m) point[2] = 0.88;
  const car = scene.actions[0].arrivals.find(row => row.id === "striker");
  car.height_m = 0.68;
  const { vertical_hitch, trailer_roll } = foldingCabConfig();
  const limit = 0.012;
  const crash = articulatedBlock({ ...ARTICULATION, spatial_external_contacts: true, hitch_angle_limit_rad: limit, vertical_hitch, trailer_roll });
  crash.compliant_contact = { yield_force_n: 30_000, crush_stiffness_n_per_m: 850_000, unloading_stiffness_n_per_m: 950_000 };
  crash.compliant_contact_mode = "coupled";
  crash.compliant_contact_profiled_faces = true;
  const result = await runScene(t, scene, { crash });
  assert.equal(result.run.status, 0, result.run.stderr);
  const hits = events(result.frames, "contact").filter(row => row.contact_parts?.includes("trailer"));
  const [hit] = hits;
  assert.equal(hit?.source, "campbell_coupled", JSON.stringify(hits));
  assert.equal(hit.contact_pulse.interrupted, false, JSON.stringify(hit));
  assert.ok(Math.abs(hit.normal_xyz[2]) > 0.001);
  const onset = hit.contact_time_ns - hit.contact_pulse.duration_s * 1e9;
  const samples = frameRows(result.frames).filter(frame => frame.observation.tick * step > onset && frame.observation.tick <= hit.tick)
    .map(frame => frame.observation.agents.find(row => row.id === "truck").articulation);
  assert.ok(samples.some(art => Math.abs(art.trailer.roll_rad) > 0.002));
  assert.ok(samples.some(art => art.hitch_stop.engaged), "the yaw limit engages during the finite load");
  for (const { hitch, hitch_stop } of samples) {
    assert.ok(Math.abs(hitch_stop.angle_rad) < limit + 1e-8);
    for (const i of [0, 1]) {
      close(hitch.trailer_point_m[i], hitch.tractor_point_m[i], "horizontal pin stays closed at sampled positions", 1e-8);
      close(hitch.trailer_velocity_mps[i], hitch.tractor_velocity_mps[i], "horizontal pin stays closed at sampled velocities", 1e-8);
    }
  }
  t.diagnostic(`Spatial trailer pulse ${(hit.contact_pulse.duration_s * 1000).toFixed(3)} ms; yaw limit ${(limit * 180 / Math.PI).toFixed(2)}°`);
});

function trailerHousingReplay(t, { finite, shared = false, paired = false, gap = 0, splitSupports = false, releasedContact }) {
  const step = 5_000_000, duration = 360, work = 6400;
  const scene = twoLaneScenario({ length_m: 300, lane_width_m: 3.5, step_ns: step, duration_ticks: duration });
  scene.map.lanes[0].allowed_types.push("articulated_vehicle");
  scene.actions = Array.from({ length: duration }, (_, index) => ({ target_tick: index + 1,
    ...(index === 0 ? { arrivals: [truckArrival(60, 8)] } : { accelerations: [{ agent_id: "truck", acceleration_mps2: 0 }] }),
  }));
  scene.actions[3].physics = { objects: [{ id: "test-pole", kind: "pole", physics_state: "settled", mass_kg: 180,
    position_m: [66.3, 2.5, 0], yaw_rad: 0, length_m: 0.3, width_m: 0.3, height_m: 5 }] };
  const { trailer_roll, vertical_hitch } = foldingCabConfig();
  const attachments = paired ? [
    { mass_kg: 12, position_m: [0, -2.5, 0.82], size_m: [0.66, 0.34, 0.12] },
    { mass_kg: 12, position_m: [3.5 + gap, -2.5, 1.30], size_m: [0.66, 0.34, 0.12] },
  ] : [{ mass_kg: 12, position_m: [0.05, -1.85, 0.66], size_m: [0.66, 0.34, 0.28] }];
  const breakawayPoles = { "test-pole": { release_work_j: work, fall: true, tip_diameter_m: 0.09, anchored_spatial_contacts: true,
    ...(finite ? { compression_stiffness_n_per_m: 250_000 } : {}), ...(shared ? { group_release: true } : {}),
    ...(releasedContact ? { released_contact: releasedContact } : {}), attachments } };
  if (splitSupports) {
    const objects = scene.actions[3].physics.objects;
    objects.push({ ...objects[0], id: "second-pole", position_m: [66.3, -2.5, 0] });
    const [trailer, tractor] = attachments;
    const [x, y, z] = tractor.position_m;
    breakawayPoles["test-pole"].attachments = [trailer];
    breakawayPoles["second-pole"] = { ...breakawayPoles["test-pole"], release_work_j: 9800,
      attachments: [{ ...tractor, position_m: [x, -y, z] }] };
  }
  const crash = crashPhysicsBlock({
    articulatedVehicles: { truck: { ...ARTICULATION, spatial_external_contacts: true, trailer_roll,
      vertical_hitch: { ...vertical_hitch, tractor_collision_floor_m: 0.98 } } },
    breakawayPoles,
  });
  if (!finite) crash.compliant_contact = CAMPBELL;
  return runScene(t, scene, { crash });
}

test("G8 a finite trailer strike on a lamp housing loads the tractor before releasing the pole", { skip: !cli }, async t => {
  const work = 6400;
  const rigid = await trailerHousingReplay(t, { finite: false });
  const finite = await trailerHousingReplay(t, { finite: true });
  const shared = await trailerHousingReplay(t, { finite: true, shared: true });
  for (const result of [rigid, finite, shared]) assert.equal(result.run.status, 0, result.run.stderr);
  const releases = result => events(result.frames, "contact").filter(hit => hit.source === "breakaway_pole");
  const [instant] = releases(rigid), [hit] = releases(finite), [joint] = releases(shared);
  for (const event of [instant, hit, joint]) {
    assert.ok(event?.contact_parts?.includes("trailer"), JSON.stringify(event ?? events(finite.frames, "contact")));
    assert.equal(event.object_id, "test-pole");
    close(event.breakaway_work_j, work, "one support fracture budget");
  }
  for (const result of [finite, shared]) assert.equal(releases(result).length, 1);
  assert.ok(hit.breakaway_compression_s > 0.02 && Math.abs(hit.normal_xyz[2]) > 0.01, JSON.stringify(hit));
  close(hit.contact_time_ns - joint.contact_time_ns, 0, "one linked contact releases at the same time with a shared budget", 2);
  const onset = hit.contact_time_ns - hit.breakaway_compression_s * 1e9;
  close(onset - instant.contact_time_ns, 0, "the two modes share their spatial onset", 3000);
  const loading = frameRows(finite.frames).filter(({ observation }) => onset < observation.time_ns && observation.time_ns < hit.contact_time_ns);
  assert.ok(loading.length >= 3);
  const last = agentAt(finite.frames, loading.at(-1).observation.tick, "truck");
  const initial = agentAt(finite.frames, loading[0].observation.tick - 1, "truck");
  assert.ok(initial.articulation.tractor.velocity_mps[0] - last.articulation.tractor.velocity_mps[0] > 0.02, JSON.stringify(last.articulation));
  for (const { observation } of loading) {
    assert.equal(poleAt(finite.frames, observation.tick).pole_fall, undefined);
    const truck = agentAt(finite.frames, observation.tick, "truck");
    assert.equal(truck.physics_state, "moving");
    const { hitch } = truck.articulation;
    for (let axis = 0; axis < 2; axis++) {
      close(hitch.trailer_point_m[axis] - hitch.tractor_point_m[axis], 0, "the loaded fifth wheel stays closed", 1e-7);
      close(hitch.trailer_velocity_mps[axis] - hitch.tractor_velocity_mps[axis], 0, "the loaded fifth wheel shares velocity", 1e-7);
    }
  }
  t.diagnostic(`Linked load ${(hit.breakaway_compression_s * 1000).toFixed(3)} ms; tractor speed change ${(last.articulation.tractor.velocity_mps[0] - initial.articulation.tractor.velocity_mps[0]).toFixed(4)} m/s while anchored`);
});

test("G8 an articulated strike keeps a finite pole load after the anchor releases", { skip: !cli }, async t => {
  const model = { stiffness_n_per_m: 150_000, damping_ns_per_m: 1500, compression_limit_m: 0.30 };
  for (const shared of [false, true]) {
    const options = { finite: true, shared, paired: shared };
    const rigid = await trailerHousingReplay(t, options);
    const replay = await trailerHousingReplay(t, { ...options, releasedContact: model });
    const repeat = await trailerHousingReplay(t, { ...options, releasedContact: model });
    for (const result of [rigid, replay, repeat]) assert.equal(result.run.status, 0, result.run.stderr);
    assert.equal(replay.stdout, repeat.stdout);
    const impacts = events(replay.frames, "contact");
    const releases = impacts.filter(hit => hit.source === "breakaway_pole");
    const instant = events(rigid.frames, "contact").filter(hit => hit.source === "breakaway_pole");
    assert.equal(releases.length, shared ? 2 : 1);
    close(releases.reduce((sum, hit) => sum + hit.breakaway_work_j, 0), 6400, "one base work budget");
    for (const release of releases) {
      const before = instant.find(hit => hit.contact_parts.some(part => part && release.contact_parts.includes(part)));
      assert.equal(release.contact_time_ns, before.contact_time_ns);
      assert.equal(release.dissipated_energy_j, release.breakaway_work_j);
      assert.equal(release.tangent_impulse_ns, 0);
    }
    assert.ok(releases.reduce((sum, hit) => sum + hit.normal_impulse_ns, 0) < instant.reduce((sum, hit) => sum + hit.normal_impulse_ns, 0));
    const after = impacts.filter(hit => hit.source === "fallen_pole" && hit.contact_pulse);
    assert.equal(after.length, releases.length, JSON.stringify(impacts));
    for (const hit of after) {
      assert.ok(hit.contact_pulse.duration_s > 0.005 && hit.contact_pulse.peak_compression_m > 0);
      assert.ok(hit.normal_impulse_ns > 0 && hit.contact_pulse.interrupted === false);
      close(hit.contact_pulse.duration_s, (hit.contact_time_ns - releases[0].contact_time_ns) / 1e9,
        "free pulse begins at fracture", 2e-9);
    }
    const loadState = observation => observation.physics_objects?.find(object => object.id === "test-pole")?.pole_released_contact;
    const loading = frameRows(replay.frames).filter(({ observation }) => loadState(observation)?.last_load_time_ns);
    assert.ok(loading.length >= 2);
    if (shared) assert.ok(loading.some(({ observation }) => loadState(observation).active_patches === 2));
    const { tick } = releases[0], firstLoaded = loading[0].observation.tick, lastLoaded = loading.at(-1).observation.tick;
    const tractor = at => agentAt(replay.frames, at, "truck").articulation.tractor;
    assert.ok(Math.abs(tractor(lastLoaded).velocity_mps[0] - tractor(firstLoaded).velocity_mps[0]) > 0.01);
    for (const { observation } of loading) assertHitch(agentAt(replay.frames, observation.tick, "truck").articulation);
    assert.ok(lastLoaded > tick);
    t.diagnostic(after.map(hit => `${hit.contact_parts.join("/")}: ${(hit.contact_pulse.duration_s * 1e3).toFixed(2)} ms`).join(", "));
  }
});

test("G8 housing contacts on both articulated units release one pole in traffic replay", { skip: !cli }, async t => {
  for (const gap of [0, 0.04]) {
    const options = { finite: true, shared: true, paired: true, gap };
    const actual = await trailerHousingReplay(t, options), repeated = await trailerHousingReplay(t, options);
    for (const result of [actual, repeated]) assert.equal(result.run.status, 0, result.run.stderr);
    assert.equal(actual.stdout, repeated.stdout);
    const hits = events(actual.frames, "contact").filter(hit => hit.source === "breakaway_pole");
    assert.equal(hits.length, 2, JSON.stringify(events(actual.frames, "contact")));
    const tractor = hits.find(hit => hit.contact_parts.includes("tractor")), trailer = hits.find(hit => hit.contact_parts.includes("trailer"));
    assert.ok(tractor && trailer);
    assert.equal(tractor.contact_time_ns, trailer.contact_time_ns);
    assert.ok(hits.every(hit => hit.object_id === "test-pole" && hit.breakaway_compression_s > 0.015 && hit.breakaway_work_j > 1000));
    close(hits.reduce((sum, hit) => sum + hit.breakaway_work_j, 0), 6400, "two finite contacts charge one support budget");
    if (gap) {
      assert.ok(trailer.breakaway_compression_s - tractor.breakaway_compression_s > 0.004);
      assert.ok(trailer.breakaway_work_j - tractor.breakaway_work_j > 1000);
    } else close(tractor.breakaway_compression_s - trailer.breakaway_compression_s, 0, "simultaneous contact age", 1e-9);
    const loadedAt = Math.min(...hits.map(hit => hit.contact_time_ns - hit.breakaway_compression_s * 1e9));
    const loading = frameRows(actual.frames).filter(({ observation }) => loadedAt < observation.time_ns && observation.time_ns < hits[0].contact_time_ns);
    assert.ok(loading.length >= 2);
    for (const { observation } of loading) {
      const { hitch } = agentAt(actual.frames, observation.tick, "truck").articulation;
      assert.equal(poleAt(actual.frames, observation.tick).pole_fall, undefined);
      for (let axis = 0; axis < 2; axis++) {
        close(hitch.trailer_point_m[axis] - hitch.tractor_point_m[axis], 0, "two loads preserve fifth-wheel position", 1e-7);
        close(hitch.trailer_velocity_mps[axis] - hitch.tractor_velocity_mps[axis], 0, "two loads preserve fifth-wheel velocity", 1e-7);
      }
    }
    assert.ok(poleAt(actual.frames, hits[0].tick).pole_fall);
    t.diagnostic(`Two linked loads ${(tractor.breakaway_compression_s * 1000).toFixed(3)} and ${(trailer.breakaway_compression_s * 1000).toFixed(3)} ms; `
      + `work ${tractor.breakaway_work_j.toFixed(2)} + ${trailer.breakaway_work_j.toFixed(2)} J`);
  }
});

test("G8 two distinct fixed poles remain coupled through the fifth wheel until their separate releases", { skip: !cli }, async t => {
  const { run, frames } = await trailerHousingReplay(t, { finite: true, shared: true, paired: true, splitSupports: true, gap: 0.04 });
  assert.equal(run.status, 0, run.stderr);
  const hits = events(frames, "contact").filter(hit => hit.source === "breakaway_pole");
  assert.equal(hits.length, 2, JSON.stringify(events(frames, "contact")));
  const trailer = hits.find(hit => hit.object_id === "test-pole"), tractor = hits.find(hit => hit.object_id === "second-pole");
  assert.ok(trailer?.contact_parts?.includes("trailer") && tractor?.contact_parts?.includes("tractor"));
  close(trailer.breakaway_work_j, 6400, "trailer pole fracture work");
  close(tractor.breakaway_work_j, 9800, "tractor pole fracture work");
  const tractorOnset = tractor.contact_time_ns - 1e9 * tractor.breakaway_compression_s;
  assert.ok(tractorOnset < trailer.contact_time_ns && trailer.contact_time_ns < tractor.contact_time_ns);
  const loaded = frameRows(frames).filter(({ observation }) => tractorOnset < observation.time_ns && observation.time_ns < tractor.contact_time_ns);
  assert.ok(loaded.some(({ observation }) => observation.time_ns < trailer.contact_time_ns));
  assert.ok(loaded.some(({ observation }) => observation.time_ns > trailer.contact_time_ns));
  for (const { observation } of loaded) {
    const { hitch } = agentAt(frames, observation.tick, "truck").articulation;
    assert.equal(Boolean(poleAt(frames, observation.tick).pole_fall), observation.time_ns > trailer.contact_time_ns);
    assert.equal(observation.physics_objects.find(object => object.id === "second-pole").pole_fall, undefined);
    for (let axis = 0; axis < 2; axis++) {
      close(hitch.trailer_point_m[axis] - hitch.tractor_point_m[axis], 0, "separate loads preserve fifth-wheel position", 1e-7);
      close(hitch.trailer_velocity_mps[axis] - hitch.tractor_velocity_mps[axis], 0, "separate loads preserve fifth-wheel velocity", 1e-7);
    }
  }
  t.diagnostic(`Linked bodies on separate poles: ${(trailer.breakaway_compression_s * 1000).toFixed(3)} and ` +
    `${(tractor.breakaway_compression_s * 1000).toFixed(3)} ms of compression; ${(1e-6 * (tractor.contact_time_ns - trailer.contact_time_ns)).toFixed(3)} ms between releases`);
});

test("G8 invalid articulated axle geometry is rejected", { skip: !cli }, async t => {
  const result = await runScene(t, rearEndScene(5), { crash: articulatedBlock({ ...ARTICULATION, trailer_axle_offset_m: 2 }) });
  assert.notEqual(result.run.status, 0);
  assert.match(result.run.stderr, /articulated_vehicles.*trailer axle/);
  const sensitivity = await runScene(t, curvedTruckScene(), {
    crash: articulatedBlock({ ...ARTICULATION, trailer_roll: { ...TRAILER_ROLL, tyre_load_sensitivity: 1 } }),
  });
  assert.notEqual(sensitivity.run.status, 0);
  assert.match(sensitivity.run.stderr, /articulated_vehicles.*trailer_roll.*sensitivity/);
  const track = await runScene(t, curvedTruckScene(), {
    crash: articulatedBlock({ ...ARTICULATION, trailer_roll: { ...TRAILER_ROLL, track_m: 4 } }),
  });
  assert.notEqual(track.run.status, 0);
  assert.match(track.run.stderr, /articulated_vehicles.*trailer_roll.*within the trailer dimensions/);
  const invalidLimit = await runScene(t, curvedTruckScene(), {
    crash: articulatedBlock({ ...ARTICULATION, hitch_angle_limit_rad: Math.PI }),
  });
  assert.notEqual(invalidLimit.run.status, 0);
  assert.match(invalidLimit.run.stderr, /articulated_vehicles.*hitch_angle_limit_rad.*between 0 and pi/);
});

test("G8 measured tractor axle loads survive guided driving and physics take-over", { skip: !cli }, async t => {
  const front = 35_000;
  const rear = (ARTICULATION.tractor_mass_kg + ARTICULATION.trailer_mass_kg) * 9.81 - TRAILER_AXLE_LOAD_N - front;
  const spec = { ...ARTICULATION, tractor_static_axle_loads_n: { front, rear } };
  const scene = trailerImpactScene();
  const { run, frames } = await runScene(t, scene, { crash: articulatedBlock(spec) });
  assert.equal(run.status, 0, run.stderr);
  const impact = events(frames, "contact").find(row => row.contact_parts?.includes("trailer"));
  assert.ok(impact);
  assert.deepEqual(agentAt(frames, impact.tick - 1, "truck").articulation.tractor.axle_loads_n, [front, rear]);
  const truck = agentAt(frames, impact.tick + 1, "truck");
  assert.equal(truck.physics_state, "moving");
  const [frontAfter, rearAfter] = truck.articulation.tractor.axle_loads_n;
  assert.ok(frontAfter >= 0 && rearAfter >= 0);
  close(frontAfter + rearAfter, front + rear, "tractor supported load");

  const invalid = await runScene(t, scene, {
    crash: articulatedBlock({ ...spec, tractor_static_axle_loads_n: { front, rear: 0 } }),
  });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /tractor_static_axle_loads_n.*positive and finite/);
});

test("G8 a moving fifth wheel transfers relative roll to the tractor through a spring and damper", { skip: !cli }, async t => {
  const roll_hitch = { stiffness_nm_per_rad: 200_000, damping_nms_per_rad: 10_000, tractor_roll_axis_height_m: 0.78 };
  const spec = { ...ARTICULATION, trailer_roll: TRAILER_ROLL, roll_hitch };
  const scene = trailerImpactScene({ step: 20_000_000, duration: 165 });
  const { run, frames } = await runScene(t, scene, { crash: articulatedBlock(spec) });
  assert.equal(run.status, 0, run.stderr);
  const hit = events(frames, "contact").find(row => row.contact_parts?.includes("trailer"));
  assert.ok(hit);
  const before = agentAt(frames, hit.tick - 1, "truck").articulation;
  close(before.hitch.roll_moment_nm, 0, "a straight upright rig has no torsional preload");
  const history = [];
  for (let tick = hit.tick; tick < hit.tick + 20; tick++) {
    const a = agentAt(frames, tick, "truck").articulation;
    const { tractor, trailer, hitch } = a;
    const moment = roll_hitch.stiffness_nm_per_rad * (trailer.roll_rad - tractor.roll_rad) +
      roll_hitch.damping_nms_per_rad * (trailer.roll_rate_rad_s - tractor.roll_rate_rad_s);
    close(hitch.roll_moment_nm, moment, "roll moment on the tractor", 1e-6);
    close(tractor.roll_axis_height_m, roll_hitch.tractor_roll_axis_height_m, "tractor axis height");
    assertHitch(a);
    history.push(a);
  }
  assert.ok(history.some(a => Math.abs(a.hitch.roll_moment_nm) > 100));
  assert.ok(history.some(a => Math.abs(a.tractor.roll_rad) > 0.001));
  const invalid = await runScene(t, scene, { crash: articulatedBlock({ ...spec, trailer_roll: undefined }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /roll_hitch.*require trailer_roll/);
});

test("G8 a fifth wheel transmits body roll only after taking up its free travel", { skip: !cli }, async t => {
  const gap = 0.020, stiffness = 200_000, damping = 10_000;
  const config = { ...ARTICULATION, trailer_roll: TRAILER_ROLL, roll_hitch: {
    stiffness_nm_per_rad: stiffness, damping_nms_per_rad: damping, tractor_roll_axis_height_m: 0.78,
  } };
  const scene = trailerImpactScene({ step: 10_000_000, duration: 300 });
  const simulate = (freeAngle = undefined) => runScene(t, scene, {
    crash: articulatedBlock({ ...config, roll_hitch: { ...config.roll_hitch, free_roll_angle_rad: freeAngle } }),
  });
  const enabled = await simulate(gap);
  const baseline = await simulate();
  const explicitZero = await simulate(0);
  for (const outcome of [enabled, baseline, explicitZero]) assert.equal(outcome.run.status, 0, outcome.run.stderr);
  assert.deepEqual(frameRows(explicitZero.frames), frameRows(baseline.frames), "zero free angle preserves the bilateral roll model");
  assert.ok(frameRows(baseline.frames).every(({ observation }) =>
    observation.agents.find(row => row.id === "truck")?.articulation?.hitch?.roll_coupling === undefined));

  const impact = events(enabled.frames, "contact").find(event => event.contact_parts?.includes("trailer"));
  assert.ok(impact);
  const history = frameRows(enabled.frames).map(({ observation }) => ({
    observation,
    articulation: observation.agents.find(agent => agent.id === "truck")?.articulation,
  })).filter(({ articulation }) => articulation?.hitch?.roll_coupling);
  let firstLoaded = -1, unloaded = false, sawClosing = false, sawOpening = false, peak = 0;
  for (const [index, { articulation }] of history.entries()) {
    const { tractor, trailer, hitch } = articulation;
    const twist = trailer.roll_rad - tractor.roll_rad;
    const rate = trailer.roll_rate_rad_s - tractor.roll_rate_rad_s;
    const compression = Math.max(0, Math.abs(twist) - gap);
    const side = Math.sign(twist), loadingRate = side * rate;
    const moment = compression > 0 ? side * (stiffness * compression + damping * Math.max(0, loadingRate)) : 0;
    assert.equal(hitch.roll_coupling.free_angle_rad, gap);
    close(hitch.roll_coupling.compression_rad, compression, "the fifth wheel only compresses beyond the gap");
    close(hitch.roll_moment_nm, moment, "the roll dashpot acts only on closure", 1e-6);
    close(hitch.roll_coupling.stored_energy_j, 0.5 * stiffness * compression ** 2, "stored roll energy");
    assertHitch(articulation);
    peak = Math.max(peak, Math.abs(hitch.roll_moment_nm));
    if (compression > 0) {
      if (firstLoaded === -1) firstLoaded = index;
      sawClosing ||= loadingRate > 0.001;
      sawOpening ||= loadingRate < -0.001;
    } else if (firstLoaded !== -1) unloaded = true;
  }
  assert.ok(firstLoaded > 0 && peak > 100 && sawClosing && sawOpening && unloaded);
  const free = history[firstLoaded - 1], loaded = history[firstLoaded];
  assert.equal(free.articulation.hitch.roll_moment_nm, 0);
  const sample = alpha => interpolateObservation(free.observation, loaded.observation, alpha).agents
    .find(agent => agent.id === "truck").articulation.hitch;
  assert.equal(sample(0.25).roll_moment_nm, 0);
  assert.deepEqual(sample(0.75).roll_coupling, loaded.articulation.hitch.roll_coupling);
  assert.equal(sample(0.75).roll_moment_nm, loaded.articulation.hitch.roll_moment_nm);
  const invalid = await simulate(-0.001);
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /roll_hitch.free_roll_angle_rad: expected an angle/);
  t.diagnostic(`First loaded snapshot ${((loaded.observation.time_ns - impact.contact_time_ns) / 1e6).toFixed(3)} ms after impact, peak ${(peak / 1000).toFixed(3)} kN m`);
});

test("G8 measured tractor drive tandem keeps each axle load and slip through physics take-over", { skip: !cli }, async t => {
  const tandem = { spacing_m: 1.85, front_load_fraction: 0.52 };
  const spec = { ...ARTICULATION, tractor_static_axle_loads_n: { front: 35_000, rear: 100_000 }, tractor_drive_tandem: tandem };
  const crash = articulatedBlock(spec);
  const tractorTyres = crash.vehicle_specs.articulated_vehicle;
  tractorTyres.a = 2;
  tractorTyres.b = 1.5;
  const scene = trailerImpactScene();
  const { run, frames } = await runScene(t, scene, { crash });
  assert.equal(run.status, 0, run.stderr);
  const hit = events(frames, "contact").find(row => row.contact_parts?.includes("trailer"));
  assert.ok(hit);
  for (const tick of [hit.tick - 1, hit.tick + 1]) {
    const { articulation } = agentAt(frames, tick, "truck");
    const { drive_axles: [front, rear], axle_loads_n } = articulation.tractor;
    close(front.offset_m - rear.offset_m, tandem.spacing_m, "separated drive axle stations");
    close(front.offset_m * tandem.front_load_fraction + rear.offset_m * (1 - tandem.front_load_fraction),
      -tractorTyres.b, "drive load centroid");
    close(front.load_n + rear.load_n, axle_loads_n[1], "drive group support");
    close(front.load_n, tandem.front_load_fraction * axle_loads_n[1], "drive load split");
    if (tick < hit.tick) {
      assert.equal(front.slip_rad, 0);
      assert.equal(rear.slip_rad, 0);
    } else assert.ok(Math.abs(front.slip_rad - rear.slip_rad) > 1e-5);
    assertHitch(articulation);
  }
  const invalid = await runScene(t, scene, { crash: articulatedBlock({ ...spec, tractor_static_axle_loads_n: undefined }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /tractor_drive_tandem.*requires? tractor_static_axle_loads_n/);
});

test("G8 fixed trailer tandem reports separate axle stations and measured load proportions on flat roads", { skip: !cli }, async t => {
  const scene = trailerImpactScene();
  const tandem = { spacing_m: 1.37, front_load_fraction: 0.46 };
  const spec = { ...ARTICULATION, trailer_roll: TRAILER_ROLL, trailer_tandem: tandem };
  const { run, frames } = await runScene(t, scene, { crash: articulatedBlock(spec) });
  assert.equal(run.status, 0, run.stderr);
  const hit = events(frames, "contact").find(row => row.contact_parts?.includes("trailer"));
  assert.ok(hit);
  for (const tick of [hit.tick - 1, hit.tick + 1]) {
    const { articulation } = agentAt(frames, tick, "truck");
    assert.equal(articulation.trailer.pitch_rad, undefined);
    const [front, rear] = articulation.trailer.tandem_axles;
    close(front.offset_m - rear.offset_m, tandem.spacing_m, "measured spacing");
    close(front.offset_m * tandem.front_load_fraction + rear.offset_m * (1 - tandem.front_load_fraction),
      spec.trailer_axle_offset_m, "static load centroid");
    for (const side of [0, 1]) {
      const group = articulation.trailer.axle_wheel_loads_n[side];
      close(front.wheel_loads_n[side], group * tandem.front_load_fraction, "front axis support");
      close(front.wheel_loads_n[side] + rear.wheel_loads_n[side], group, "axle pair supports the group load");
    }
    assertHitch(articulation);
  }
  const invalid = await runScene(t, scene, { crash: articulatedBlock({
    ...spec, trailer_tandem: { ...tandem, front_load_fraction: 1 },
  }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /trailer_tandem.*front_load_fraction strictly between zero and one/);
});

function checkTrailerSupport(trailer) {
  const [left, right] = trailer.axle_wheel_loads_n;
  assert.ok(left >= 0 && right >= 0, "wheel loads cannot pull on the road");
  close(left + right, TRAILER_AXLE_LOAD_N, "conserved trailer axle load");
}

test("G8 the trailer transfers wheel load to the outer side of mirrored turns", { skip: !cli }, async t => {
  const crash = articulatedBlock({ ...ARTICULATION, trailer_roll: TRAILER_ROLL });
  const left = await runScene(t, curvedTruckScene(), { crash });
  const right = await runScene(t, curvedTruckScene({ direction: -1 }), { crash });
  const flat = await runScene(t, curvedTruckScene(), { crash: articulatedBlock() });
  for (const result of [left, right, flat]) assert.equal(result.run.status, 0, result.run.stderr);
  for (const result of [left, right]) {
    assert.equal(events(result.frames, "contact").length, 0);
    for (const frame of frameRows(result.frames)) {
      const truck = frame.observation.agents.find(row => row.id === "truck");
      if (!truck) continue;
      assertHitch(truck.articulation);
      checkTrailerSupport(truck.articulation.trailer);
    }
  }
  const l = agentAt(left.frames, 58, "truck"), r = agentAt(right.frames, 58, "truck");
  const a = l.articulation.trailer, b = r.articulation.trailer;
  assert.deepEqual(l.position_m, agentAt(flat.frames, 58, "truck").position_m);
  assert.ok(a.roll_rad > 0.03 && a.roll_rad < TRAILER_ROLL.maximum_roll_rad);
  close(a.roll_rad, -b.roll_rad, "mirror trailer roll");
  close(a.axle_wheel_loads_n[0], b.axle_wheel_loads_n[1], "mirror inner wheel");
  close(a.axle_wheel_loads_n[1], b.axle_wheel_loads_n[0], "mirror outer wheel");
  assert.ok(a.axle_wheel_loads_n[1] > a.axle_wheel_loads_n[0] + 10_000);
  t.diagnostic(`Guided turn: ${(a.roll_rad * 180 / Math.PI).toFixed(2)}° roll, ${a.axle_wheel_loads_n.map(load => (load / 1000).toFixed(2)).join(" / ")} kN axle loads`);
});

test("G8 an unloaded trailer wheel has zero load and load sensitivity changes the native path", { skip: !cli }, async t => {
  const support = { ...TRAILER_ROLL, track_m: 1.35, roll_axis_height_m: 1.8 };
  const scene = curvedTruckScene({ speed: 12 });
  const configured = await runScene(t, scene, { crash: articulatedBlock({ ...ARTICULATION, trailer_roll: support }) });
  const constantGrip = await runScene(t, scene, { crash: articulatedBlock({ ...ARTICULATION, trailer_roll: { ...support, tyre_load_sensitivity: 0 } }) });
  for (const result of [configured, constantGrip]) assert.equal(result.run.status, 0, result.run.stderr);
  const supported = frameRows(configured.frames).filter(row => row.observation.agents.some(agent => agent.id === "truck"));
  let lifted = false, maximum_shift = 0;
  for (const frame of supported) {
    const trailer = frame.observation.agents.find(row => row.id === "truck").articulation.trailer;
    const reference = agentAt(constantGrip.frames, frame.observation.tick, "truck").articulation.trailer;
    checkTrailerSupport(trailer);
    lifted ||= trailer.axle_wheel_loads_n.includes(0);
    assert.ok(Math.abs(trailer.roll_rad) <= support.maximum_roll_rad);
    maximum_shift = Math.max(maximum_shift, Math.hypot(...trailer.position_m.map((value, i) => value - reference.position_m[i])));
  }
  assert.ok(lifted, "the loaded side should reach full axle load under the synthetic turn");
  assert.ok(maximum_shift > 0.03, `the changed tyre law must affect the trailer trajectory, got ${maximum_shift} m`);
  t.diagnostic(`Maximum path difference from load-independent grip: ${maximum_shift.toFixed(3)} m`);
});

test("G8 an off-axis trailer side impact transfers impulse into roll while preserving the planar hitch", { skip: !cli }, async t => {
  const scene = trailerImpactScene();
  const planar = await runScene(t, scene, { crash: articulatedBlock() });
  const result = await runScene(t, scene, { crash: articulatedBlock({ ...ARTICULATION, trailer_roll: TRAILER_ROLL }) });
  for (const replay of [planar, result]) assert.equal(replay.run.status, 0, replay.run.stderr);
  const trailerImpact = replay => events(replay.frames, "contact").find(row => row.contact_parts?.includes("trailer"));
  const hit = trailerImpact(result), reference = trailerImpact(planar);
  assert.ok(hit && reference);
  assert.equal(hit.contact_time_ns, reference.contact_time_ns);
  assert.ok(hit.position_m[2] < TRAILER_ROLL.roll_axis_height_m);
  assert.ok(hit.normal_impulse_ns < reference.normal_impulse_ns);
  const after = agentAt(result.frames, hit.tick, "truck").articulation;
  assertHitch(after);
  checkTrailerSupport(after.trailer);
  assert.ok(after.trailer.roll_rad > 0.005, JSON.stringify(after));
  assert.ok(Math.abs(after.tractor.velocity_mps[1]) > 0.05);
  t.diagnostic(`First impact impulse: planar ${reference.normal_impulse_ns.toFixed(1)} Ns, with roll ${hit.normal_impulse_ns.toFixed(1)} Ns`);
});

test("G8 the optional sprung trailer hull respects underside clearance and emits the contact height", { skip: !cli }, async t => {
  const scene = trailerImpactScene();
  const simulate = floor => runScene(t, scene, {
    crash: articulatedBlock({ ...ARTICULATION, trailer_roll: {
      ...TRAILER_ROLL, ...(floor === undefined ? {} : { collision_floor_m: floor }),
    } }),
  });
  const flat = await simulate();
  const cargo = await simulate(0.65);
  const clear = await simulate(1.6);
  for (const result of [flat, cargo, clear]) assert.equal(result.run.status, 0, result.run.stderr);
  const truckHit = replay => events(replay.frames, "contact").find(row => row.contact_parts?.includes("trailer"));
  const original = truckHit(flat), raised = truckHit(cargo);
  assert.ok(original && raised);
  assert.equal(raised.contact_time_ns, original.contact_time_ns);
  close(raised.position_m[2] - original.position_m[2], 0.65 / 2, "contact height follows the sprung floor");
  assert.equal(truckHit(clear), undefined);
  const trailer = agentAt(cargo.frames, raised.tick, "truck").articulation.trailer;
  close(trailer.collision_floor_m, 0.65, "reported sprung floor");
  assertHitch(agentAt(cargo.frames, raised.tick, "truck").articulation);
  const bad = await simulate(trailer.height_m);
  assert.notEqual(bad.run.status, 0);
  assert.match(bad.run.stderr, /collision_floor_m must be below the trailer roof/);
  t.diagnostic(`Contact height rises from ${original.position_m[2].toFixed(3)} to ${raised.position_m[2].toFixed(3)} m`);
});

test("G8 an opt-in trailer transitions from a lifted wheel to side-ground contact under a strong lateral impact", { skip: !cli }, async t => {
  const scene = speed => trailerImpactScene({ strikerSpeed: speed, duration: 180, step: 50_000_000 });
  const support = { ...TRAILER_ROLL, track_m: 1.2, roll_damping_nms_per_rad: 4000, collision_floor_m: 0.7,
    rollover_center_of_mass_height_m: 2.2 };
  const crash = articulatedBlock({ ...ARTICULATION, trailer_roll: support });
  const stable = await runScene(t, scene(13), { crash });
  const strong = await runScene(t, scene(44), { crash });
  const suspensionOnly = { ...support };
  delete suspensionOnly.rollover_center_of_mass_height_m;
  const reference = await runScene(t, scene(44), { crash: articulatedBlock({ ...ARTICULATION, trailer_roll: suspensionOnly }) });
  for (const result of [stable, strong, reference]) assert.equal(result.run.status, 0, result.run.stderr);
  const trailers = result => frameRows(result.frames).flatMap(frame => {
    const row = frame.observation.agents.find(agent => agent.id === "truck");
    if (!row?.articulation) return [];
    assertHitch(row.articulation);
    return [row.articulation.trailer];
  });
  const stableTrace = trailers(stable);
  assert.ok(stableTrace.some(body => Math.abs(body.roll_rad) > 0.01) && stableTrace.every(body => body.roll_phase !== "grounded"));
  assert.ok(trailers(reference).every(body => Math.abs(body.roll_rad) <= support.maximum_roll_rad + 1e-10));
  const struck = events(strong.frames, "contact").find(row => row.contact_parts?.includes("trailer"));
  assert.ok(struck);
  const trace = trailers(strong);
  const lifted = trace.find(body => body.roll_phase === "rocking");
  const grounded = trace.find(body => body.roll_phase === "grounded");
  assert.ok(lifted && grounded, JSON.stringify(trace.filter((_, index) => index % 8 === 0).map(row => [row.roll_phase, row.roll_rad])));
  close(lifted.axle_wheel_loads_n[0] + lifted.axle_wheel_loads_n[1], TRAILER_AXLE_LOAD_N, "outer tyre supports the axle load");
  assert.ok(lifted.axle_wheel_loads_n.includes(0));
  close(lifted.axle_track_m, support.track_m, "replay retains the track of the outside pivot");
  assert.ok(Math.abs(lifted.axle_roll_rad) > 0 && lifted.axle_roll_offset_m[1] > 0);
  assert.ok(grounded.roll_over_center);
  assert.ok(Math.abs(grounded.roll_rad) > support.maximum_roll_rad);
  assert.deepEqual(grounded.axle_wheel_loads_n, [0, 0]);
  assert.equal(grounded.roll_rate_rad_s, 0);
  const [side, up] = grounded.roll_axis_offset_m;
  const underside = [-grounded.width_m / 2, grounded.width_m / 2].flatMap(y => [support.collision_floor_m, grounded.height_m]
    .map(z => up + support.roll_axis_height_m + y * Math.sin(grounded.roll_rad) +
      (z - support.roll_axis_height_m) * Math.cos(grounded.roll_rad)));
  assert.ok(Number.isFinite(side));
  close(Math.min(...underside), 0, "the side is supported at the road surface", 1e-7);
  t.diagnostic(`Trailer came to rest against the road at ${(Math.abs(grounded.roll_rad) * 180 / Math.PI).toFixed(1)}°`);
});

test("G8 the roll-coupled hitch follows the projected physical pin during and after a side impact", { skip: !cli }, async t => {
  const scene = trailerImpactScene({ strikerSpeed: 44, duration: 150, step: 50_000_000 });
  const support = { ...TRAILER_ROLL, track_m: 1.2, roll_damping_nms_per_rad: 4000, collision_floor_m: 0.7,
    rollover_center_of_mass_height_m: 2.2, roll_coupled_hitch: true };
  const config = { ...ARTICULATION, hitch_angle_limit_rad: 0.72, trailer_roll: support };
  const first = await runScene(t, scene, { crash: articulatedBlock(config) });
  const repeat = await runScene(t, scene, { crash: articulatedBlock(config) });
  for (const result of [first, repeat]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(first.stdout, repeat.stdout);
  const contact = events(first.frames, "contact").find(row => row.contact_parts?.includes("trailer"));
  assert.ok(contact);
  let offset = 0, up = 0, maxError = 0, rocking = false;
  for (const { observation } of frameRows(first.frames)) {
    const articulation = observation.agents.find(agent => agent.id === "truck")?.articulation;
    if (!articulation?.hitch) continue;
    const { trailer, hitch, hitch_stop } = articulation;
    const [lateral, height] = trailer.roll_axis_offset_m;
    const c = Math.cos(trailer.yaw_rad), s = Math.sin(trailer.yaw_rad);
    const nominal = [trailer.position_m[0] + ARTICULATION.trailer_hitch_offset_m * c,
      trailer.position_m[1] + ARTICULATION.trailer_hitch_offset_m * s];
    close(hitch.trailer_point_m[0], nominal[0] - s * lateral, "the hinge follows the lateral displacement of the rolled hull");
    close(hitch.trailer_point_m[1], nominal[1] + c * lateral, "the hinge is attached to the current roll axis");
    close(hitch.trailer_point_m[2] - hitch.tractor_point_m[2], height, "vertical pin excursion is reported");
    offset = Math.max(offset, Math.abs(lateral));
    up = Math.max(up, height);
    maxError = Math.max(maxError, Math.hypot(...nominal.map((value, i) => hitch.tractor_point_m[i] - hitch.trailer_point_m[i])));
    for (let axis = 0; axis < 2; axis++) {
      close(hitch.tractor_velocity_mps[axis], hitch.trailer_velocity_mps[axis], "matching velocities at the moving horizontal pin", 1e-7);
    }
    assert.ok(Math.abs(hitch_stop.angle_rad) <= config.hitch_angle_limit_rad + 1e-7);
    if (trailer.roll_phase === "rocking") rocking = true;
  }
  assert.ok(rocking && offset > 0.1 && up > 0.01, `expected a moving hitch, saw ${offset} m lateral and ${up} m vertical`);
  assert.ok(maxError < 1e-6);
  t.diagnostic(`Rolled pin moved ${offset.toFixed(3)} m laterally and ${up.toFixed(3)} m vertically; horizontal closure error ${maxError.toExponential(1)} m`);
});

test("G8 vertical fifth-wheel load moves the tractor and changes trailer roll", { skip: !cli }, async t => {
  const scene = trailerImpactScene({ strikerSpeed: 44, duration: 150, step: 50_000_000 });
  const support = { ...TRAILER_ROLL, track_m: 1.2, roll_damping_nms_per_rad: 4000, collision_floor_m: 0.7,
    rollover_center_of_mass_height_m: 2.2, roll_coupled_hitch: true };
  const base = { ...ARTICULATION, hitch_angle_limit_rad: 0.72, trailer_roll: support };
  const vertical_hitch = { stiffness_n_per_m: 280_000, damping_ns_per_m: 10_000,
    tractor_heave_stiffness_n_per_m: 420_000, tractor_heave_damping_ns_per_m: 35_000,
    tractor_pitch_stiffness_nm_per_rad: 510_000, tractor_pitch_damping_nms_per_rad: 55_000, tractor_pitch_inertia_kg_m2: 23_500 };
  const crash = articulatedBlock({ ...base, vertical_hitch });
  const result = await runScene(t, scene, { crash });
  const repeated = await runScene(t, scene, { crash });
  const baseline = await runScene(t, scene, { crash: articulatedBlock(base) });
  for (const { run } of [result, repeated, baseline]) assert.equal(run.status, 0, run.stderr);
  assert.equal(result.stdout, repeated.stdout);
  assert.ok(events(result.frames, "contact").some(row => row.contact_parts?.includes("trailer")));
  const peak = { force: 0, heave: 0, pitch: 0, rollDifference: 0, otherError: 0 };
  for (const { observation } of frameRows(result.frames)) {
    const art = observation.agents.find(agent => agent.id === "truck")?.articulation;
    if (!art?.hitch) continue;
    const { tractor, trailer, hitch } = art;
    const reference = agentAt(baseline.frames, observation.tick, "truck").articulation;
    const dz = hitch.trailer_point_m[2] - hitch.tractor_point_m[2];
    const dv = hitch.trailer_velocity_mps[2] - hitch.tractor_velocity_mps[2];
    close(hitch.vertical_force_n, vertical_hitch.stiffness_n_per_m * dz + vertical_hitch.damping_ns_per_m * dv,
      "reported force matches compliant fifth wheel", 1e-6);
    close(hitch.tractor_point_m[2] - tractor.position_m[2] - support.roll_axis_height_m,
      tractor.suspension_heave_m + base.tractor_hitch_offset_m * tractor.pitch_rad, "fifth wheel follows tractor heave and pitch");
    assert.equal(reference.hitch.vertical_force_n, undefined);
    assert.equal(reference.tractor.pitch_rad, undefined);
    peak.force = Math.max(peak.force, Math.abs(hitch.vertical_force_n));
    peak.heave = Math.max(peak.heave, Math.abs(tractor.suspension_heave_m));
    peak.pitch = Math.max(peak.pitch, Math.abs(tractor.pitch_rad));
    peak.rollDifference = Math.max(peak.rollDifference, Math.abs(trailer.roll_rad - reference.trailer.roll_rad));
    peak.otherError = Math.max(peak.otherError, Math.hypot(...hitch.tractor_point_m.slice(0, 2).map((x, i) => x - hitch.trailer_point_m[i])));
  }
  assert.ok(peak.force > 1000 && peak.heave > 0.005 && peak.pitch > 0.005 && peak.rollDifference > 0.01, JSON.stringify(peak));
  assert.ok(peak.otherError < 1e-6, JSON.stringify(peak));
  const unsupported = await runScene(t, scene, { crash: articulatedBlock({ ...base, vertical_hitch,
    trailer_roll: { ...support, roll_coupled_hitch: false } }) });
  assert.notEqual(unsupported.run.status, 0);
  assert.match(unsupported.run.stderr, /vertical_hitch: requires roll_coupled_hitch/);
  t.diagnostic(`Fifth-wheel force ${peak.force.toFixed(0)} N, tractor heave ${peak.heave.toFixed(3)} m, pitch ${peak.pitch.toFixed(3)} rad, roll difference ${peak.rollDifference.toFixed(3)} rad`);
});

test("G8 tractor suspension reactions change the measured axle loads and tire response after takeover", { skip: !cli }, async t => {
  const scene = trailerImpactScene({ strikerSpeed: 44, duration: 105, step: 50_000_000 });
  const front = 35_000;
  const rear = (ARTICULATION.tractor_mass_kg + ARTICULATION.trailer_mass_kg) * 9.81 - TRAILER_AXLE_LOAD_N - front;
  const vertical = { stiffness_n_per_m: 280_000, damping_ns_per_m: 10_000,
    tractor_heave_stiffness_n_per_m: 420_000, tractor_heave_damping_ns_per_m: 35_000,
    tractor_pitch_stiffness_nm_per_rad: 510_000, tractor_pitch_damping_nms_per_rad: 55_000, tractor_pitch_inertia_kg_m2: 23_500 };
  const base = { ...ARTICULATION, hitch_angle_limit_rad: 0.72, tractor_static_axle_loads_n: { front, rear },
    trailer_roll: { ...TRAILER_ROLL, track_m: 1.2, roll_damping_nms_per_rad: 4000, collision_floor_m: 0.7,
      rollover_center_of_mass_height_m: 2.2, roll_coupled_hitch: true } };
  const replay = (flag, spec = base) => {
    const crash = articulatedBlock({
      ...spec, vertical_hitch: { ...vertical, ...(flag !== undefined && { tractor_suspension_axle_loads: flag }) },
    });
    crash.environment = { ...crash.environment, mu_peak: 0.15, mu_slide: 0.12 };
    return runScene(t, scene, { crash });
  };
  const baseline = await replay(undefined);
  const disabled = await replay(false);
  const enabled = await replay(true);
  for (const result of [baseline, disabled, enabled]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.deepEqual(frameRows(disabled.frames), frameRows(baseline.frames));
  const impact = events(enabled.frames, "contact").find(row => row.contact_parts?.includes("trailer"));
  assert.ok(impact);
  assert.deepEqual(agentAt(enabled.frames, impact.tick - 1, "truck").articulation.tractor.axle_loads_n, [front, rear]);
  let peak = 0, peakSpeedDifference = 0, closure = 0;
  let loadMinimum = Infinity, loadMaximum = -Infinity;
  for (const { observation } of frameRows(enabled.frames)) {
    if (observation.tick <= impact.tick) continue;
    const { tractor, hitch } = agentAt(enabled.frames, observation.tick, "truck").articulation;
    const reference = agentAt(baseline.frames, observation.tick, "truck").articulation.tractor;
    const [steerLoad, driveLoad] = tractor.axle_loads_n;
    assert.ok(steerLoad >= 0 && driveLoad >= 0);
    close(reference.axle_loads_n[0] + reference.axle_loads_n[1], front + rear, "uncoupled supported load", 1e-8);
    const total = steerLoad + driveLoad;
    loadMinimum = Math.min(loadMinimum, total);
    loadMaximum = Math.max(loadMaximum, total);
    peak = Math.max(peak, Math.abs(total - (front + rear)));
    peakSpeedDifference = Math.max(peakSpeedDifference,
      Math.hypot(...tractor.velocity_mps.slice(0, 2).map((speed, axis) => speed - reference.velocity_mps[axis])));
    closure = Math.max(closure, Math.hypot(...hitch.tractor_point_m.slice(0, 2).map((x, axis) => x - hitch.trailer_point_m[axis])));
  }
  assert.ok(peak > 1000 && peakSpeedDifference > 0.01 && closure < 1e-6,
    JSON.stringify({ peak, peakSpeedDifference, closure }));
  const missing = await replay(true, { ...base, tractor_static_axle_loads_n: undefined });
  assert.notEqual(missing.run.status, 0);
  assert.match(missing.run.stderr, /tractor_suspension_axle_loads: requires measured tractor_static_axle_loads_n/);
  const malformed = await replay("true");
  assert.notEqual(malformed.run.status, 0);
  assert.match(malformed.run.stderr, /tractor_suspension_axle_loads: expected a boolean/);
  t.diagnostic(`Suspension axle total ${(loadMinimum / 1000).toFixed(2)}–${(loadMaximum / 1000).toFixed(2)} kN; peak tractor velocity change ${peakSpeedDifference.toFixed(3)} m/s; hitch closure ${closure.toExponential(2)} m`);
});

test("G8 the pitched tractor hull and physical fifth wheel share a pose in the traffic world", { skip: !cli }, async t => {
  const scene = trailerImpactScene({ strikerSpeed: 44, duration: 150, step: 50_000_000 });
  const support = { ...TRAILER_ROLL, track_m: 1.2, roll_damping_nms_per_rad: 4000, collision_floor_m: 0.7,
    rollover_center_of_mass_height_m: 2.2, roll_coupled_hitch: true };
  const floor = 0.58;
  const vertical_hitch = { stiffness_n_per_m: 280_000, damping_ns_per_m: 10_000,
    tractor_heave_stiffness_n_per_m: 420_000, tractor_heave_damping_ns_per_m: 35_000,
    tractor_pitch_stiffness_nm_per_rad: 510_000, tractor_pitch_damping_nms_per_rad: 55_000,
    tractor_pitch_inertia_kg_m2: 23_500, tractor_collision_floor_m: floor };
  const config = { ...ARTICULATION, hitch_angle_limit_rad: 0.72, trailer_roll: support, vertical_hitch };
  const result = await runScene(t, scene, { crash: articulatedBlock(config) });
  const repeat = await runScene(t, scene, { crash: articulatedBlock(config) });
  assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(repeat.run.status, 0, repeat.run.stderr);
  assert.equal(result.stdout, repeat.stdout);
  assert.ok(events(result.frames, "contact").some(row => row.contact_parts?.includes("trailer")));
  let maxShortening = 0;
  for (const { observation } of frameRows(result.frames)) {
    const art = observation.agents.find(agent => agent.id === "truck")?.articulation;
    if (!art?.hitch) continue;
    const { tractor, hitch } = art;
    const arm = config.tractor_hitch_offset_m;
    const offset = arm * Math.cos(tractor.pitch_rad);
    const lift = arm * Math.sin(tractor.pitch_rad);
    assert.equal(tractor.collision_floor_m, floor);
    close(hitch.tractor_point_m[0], tractor.position_m[0] + offset * Math.cos(tractor.yaw_rad), "pitched pin X");
    close(hitch.tractor_point_m[1], tractor.position_m[1] + offset * Math.sin(tractor.yaw_rad), "pitched pin Y");
    close(hitch.tractor_point_m[2], tractor.position_m[2] + support.roll_axis_height_m + tractor.suspension_heave_m + lift, "pitched pin Z");
    close(hitch.tractor_velocity_mps[2], tractor.suspension_heave_rate_mps + offset * tractor.pitch_rate_rad_s,
      "vertical pin velocity includes the instantaneous pitch lever", 1e-8);
    for (let axis = 0; axis < 2; axis++) {
      close(hitch.tractor_point_m[axis] - hitch.trailer_point_m[axis], 0, "pitch-aware horizontal position closure", 1e-7);
      close(hitch.tractor_velocity_mps[axis], hitch.trailer_velocity_mps[axis], "pitch-aware horizontal velocity closure", 1e-7);
    }
    maxShortening = Math.max(maxShortening, Math.abs(arm - offset));
  }
  assert.ok(maxShortening > 0.0003, `expected visible pitch at the physical pin, shortening only ${maxShortening} m`);
  for (const [floor, error] of [[-0.02, /tractor_collision_floor_m must be nonnegative/], [10, /tractor_collision_floor_m must be below the tractor roof/]]) {
    const rejected = await runScene(t, scene, { crash: articulatedBlock({ ...config, vertical_hitch: { ...vertical_hitch, tractor_collision_floor_m: floor } }) });
    assert.notEqual(rejected.run.status, 0);
    assert.match(rejected.run.stderr, error);
  }
  t.diagnostic(`Tractor fifth-wheel arm contracted ${(1000 * maxShortening).toFixed(2)} mm at peak pitch`);
});

function foldingCabConfig() {
  const trailer_roll = { ...TRAILER_ROLL, track_m: 1.2, roll_damping_nms_per_rad: 4000, collision_floor_m: 0.7,
    rollover_center_of_mass_height_m: 2.2, roll_coupled_hitch: true };
  const vertical_hitch = { stiffness_n_per_m: 280_000, damping_ns_per_m: 10_000,
    tractor_heave_stiffness_n_per_m: 420_000, tractor_heave_damping_ns_per_m: 35_000,
    tractor_pitch_stiffness_nm_per_rad: 510_000, tractor_pitch_damping_nms_per_rad: 55_000,
    tractor_pitch_inertia_kg_m2: 23_500, tractor_collision_floor_m: 0.58 };
  return { ...ARTICULATION, hitch_angle_limit_rad: 1.2, trailer_roll, vertical_hitch,
    self_contact: { cab_rear_offset_m: -0.24, cab_width_m: 2.25 } };
}

const foldingCabScene = () => trailerImpactScene({ impactStation: 89, strikerSpeed: 44, duration: 125, step: 50_000_000 });

test("G8 a folding trailer contacts the cab while the fifth wheel remains pinned", { skip: !cli }, async t => {
  const config = foldingCabConfig();
  const { self_contact, vertical_hitch } = config;
  const scene = foldingCabScene();
  const native = await runScene(t, scene, { crash: articulatedBlock(config) });
  const repeated = await runScene(t, scene, { crash: articulatedBlock(config) });
  const reference = await runScene(t, scene, { crash: articulatedBlock({ ...config, self_contact: undefined }) });
  const turn = await runScene(t, curvedTruckScene({ radius: 60, speed: 7 }), { crash: articulatedBlock(config) });
  for (const { run } of [native, repeated, reference, turn]) assert.equal(run.status, 0, run.stderr);
  assert.equal(native.stdout, repeated.stdout);
  assert.equal(events(turn.frames, "articulation_self_contact").length, 0, "ordinary turns retain cab clearance");
  assert.equal(events(reference.frames, "articulation_self_contact").length, 0);
  const otherHits = events(native.frames, "contact");
  const outside = otherHits.find(event => event.contact_parts?.includes("trailer"));
  const [inside] = events(native.frames, "articulation_self_contact");
  assert.ok(inside && outside && inside.contact_time_ns >= outside.contact_time_ns);
  assert.equal(inside.agent_id, "truck");
  assert.equal(inside.agent_ids, undefined);
  assert.deepEqual(inside.contact_parts, ["tractor", "trailer"]);
  assert.ok(inside.normal_impulse_ns > 100 && inside.closing_speed_mps > 0 && inside.dissipated_energy_j > 0);
  assert.ok(otherHits.every(event => event.agent_ids[0] !== event.agent_ids[1]));
  const traceTick = inside.tick + 15;
  const restrained = Math.abs(hitchAngle(agentAt(native.frames, traceTick, "truck").articulation));
  const unchecked = Math.abs(hitchAngle(agentAt(reference.frames, traceTick, "truck").articulation));
  assert.ok(unchecked - restrained > 0.15, "cab contact must limit further folding in the same side impact");
  let maxError = 0;
  let velocityError = 0;
  for (const { observation } of frameRows(native.frames)) {
    const hitch = observation.agents.find(agent => agent.id === "truck")?.articulation?.hitch;
    if (!hitch) continue;
    for (let axis = 0; axis < 2; axis++) {
      maxError = Math.max(maxError, Math.abs(hitch.tractor_point_m[axis] - hitch.trailer_point_m[axis]));
      velocityError = Math.max(velocityError, Math.abs(hitch.tractor_velocity_mps[axis] - hitch.trailer_velocity_mps[axis]));
    }
  }
  assert.ok(maxError < 1e-6 && velocityError < 1e-6);
  for (const [patch, reason] of [
    [{ self_contact: { ...self_contact, cab_rear_offset_m: -1.8 } }, /cab back must be ahead/],
    [{ self_contact: { ...self_contact, cab_width_m: 8 } }, /cab_width_m must fit within/],
    [{ vertical_hitch: { ...vertical_hitch, tractor_collision_floor_m: undefined } }, /requires vertical_hitch.tractor_collision_floor_m/],
  ]) {
    const invalid = await runScene(t, scene, { crash: articulatedBlock({ ...config, ...patch }) });
    assert.notEqual(invalid.run.status, 0);
    assert.match(invalid.run.stderr, reason);
  }
  t.diagnostic(`Cab impact ${((inside.contact_time_ns - outside.contact_time_ns) / 1e6).toFixed(2)} ms after the striker, ${inside.normal_impulse_ns.toFixed(0)} N s, pin closure ${maxError.toExponential(1)} m`);
});

test("G8 optional spatial cab contact reports a tilted normal and changes suspension motion", { skip: !cli }, async t => {
  const base = foldingCabConfig();
  const config = { ...base, self_contact: { ...base.self_contact, spatial_normal: true } };
  const scene = foldingCabScene();
  const spatial = await runScene(t, scene, { crash: articulatedBlock(config) });
  const repeat = await runScene(t, scene, { crash: articulatedBlock(config) });
  const horizontal = await runScene(t, scene, { crash: articulatedBlock(base) });
  for (const { run } of [spatial, repeat, horizontal]) assert.equal(run.status, 0, run.stderr);
  assert.equal(spatial.stdout, repeat.stdout);
  const contacts = events(spatial.frames, "articulation_self_contact");
  assert.ok(contacts.length > 0 && events(horizontal.frames, "articulation_self_contact").length > 0);
  assert.ok(events(horizontal.frames, "articulation_self_contact").every(event => event.normal_xyz === undefined));
  let peakVerticalImpulse = 0;
  for (const event of contacts) {
    close(Math.hypot(...event.normal_xyz), 1, "unit three-dimensional contact normal");
    peakVerticalImpulse = Math.max(peakVerticalImpulse, Math.abs(event.normal_xyz[2] * event.normal_impulse_ns));
  }
  let heaveDifference = 0;
  let gap = 0;
  for (const { observation } of frameRows(spatial.frames)) {
    const art = observation.agents.find(agent => agent.id === "truck")?.articulation;
    if (!art?.hitch) continue;
    const other = agentAt(horizontal.frames, observation.tick, "truck").articulation;
    heaveDifference = Math.max(heaveDifference, Math.abs(art.tractor.suspension_heave_m - other.tractor.suspension_heave_m));
    for (let i = 0; i < 2; ++i) gap = Math.max(gap, Math.abs(art.hitch.tractor_point_m[i] - art.hitch.trailer_point_m[i]));
  }
  assert.ok(peakVerticalImpulse > 10 && heaveDifference > 0.0001 && gap < 1e-6,
    `vertical impulse ${peakVerticalImpulse} N s, heave difference ${heaveDifference} m, pin gap ${gap} m`);
  const invalid = await runScene(t, scene, { crash: articulatedBlock({ ...base, self_contact: { ...base.self_contact, spatial_normal: 1 } }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /boolean spatial_normal/);
  t.diagnostic(`Peak cab vertical impulse ${peakVerticalImpulse.toFixed(1)} N s, heave difference ${(heaveDifference * 1000).toFixed(1)} mm, pin closure ${gap.toExponential(1)} m`);
});

test("G8 the optional external box mode reports three-dimensional articulated contact", { skip: !cli }, async t => {
  const base = foldingCabConfig();
  const config = { ...base, self_contact: undefined, spatial_external_contacts: true };
  const scene = twoLaneScenario({ length_m: 300, lane_width_m: 3.5, step_ns: 50_000_000, duration_ticks: 65 });
  scene.map.lanes[0].allowed_types.push("articulated_vehicle");
  const block = { id: "block", kind: "debris", physics_state: "settled", position_m: [57, 0, 2], yaw_rad: 0.23,
    length_m: 0.6, width_m: 2.7, height_m: 0.45 };
  scene.actions = Array.from({ length: 65 }, (_, index) => ({ target_tick: index + 1,
    ...(index === 0 ? { arrivals: [truckArrival(50, 8)] } : { accelerations: [{ agent_id: "truck", acceleration_mps2: 0 }] }),
    ...(index === 2 && { physics: { objects: [block] } }) }));
  const spatial = await runScene(t, scene, { crash: articulatedBlock(config) });
  const repeat = await runScene(t, scene, { crash: articulatedBlock(config) });
  const horizontal = await runScene(t, scene, { crash: articulatedBlock({ ...config, spatial_external_contacts: false }) });
  for (const { run } of [spatial, repeat, horizontal]) assert.equal(run.status, 0, run.stderr);
  assert.equal(spatial.stdout, repeat.stdout);
  const aroundBlock = result => events(result.frames, "contact").find(event => event.agent_ids.includes("block"));
  const impact = aroundBlock(spatial);
  assert.ok(impact?.source === "spatial_box" && impact.contact_parts.includes("tractor"));
  assert.ok(impact.normal_impulse_ns > 100 && impact.dissipated_energy_j > 0);
  assert.ok(impact.damage.some(side => side?.crush_m > 0), "horizontal contact work still reaches the existing crush model");
  close(Math.hypot(...impact.normal_xyz), 1, "unit obstacle contact normal");
  assert.ok(impact.position_m[2] >= block.position_m[2] && impact.position_m[2] <= block.position_m[2] + block.height_m);
  assert.ok(aroundBlock(horizontal) && aroundBlock(horizontal).normal_xyz === undefined);
  const truck = agentAt(spatial.frames, impact.tick, "truck");
  for (let axis = 0; axis < 2; axis++) {
    close(truck.articulation.hitch.tractor_point_m[axis], truck.articulation.hitch.trailer_point_m[axis], "external hit retains fifth-wheel position", 1e-8);
  }
  scene.actions[2].physics.objects = [{ ...block, kind: "pole" }];
  const excluded = await runScene(t, scene, { crash: articulatedBlock(config) });
  assert.equal(excluded.run.status, 0, excluded.run.stderr);
  assert.ok(aroundBlock(excluded) && aroundBlock(excluded).normal_xyz === undefined, "pole contacts retain their existing model");
  const invalid = await runScene(t, scene, { crash: articulatedBlock({ ...config, vertical_hitch: undefined }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /spatial_external_contacts: requires vertical_hitch.tractor_collision_floor_m/);
  t.diagnostic(`External box impact ${(impact.contact_time_ns / 1e6).toFixed(2)} ms, ${impact.normal_impulse_ns.toFixed(0)} N s, contact height ${impact.position_m[2].toFixed(3)} m`);
});

test("G8 a rolling trailer transfers load and friction to a local road plane", { skip: !cli }, async t => {
  const config = { ...foldingCabConfig(), self_contact: undefined, hitch_angle_limit_rad: 0.72, spatial_road_contacts: true };
  const scene = trailerImpactScene({ strikerSpeed: 44, duration: 150, step: 50_000_000 });
  const run = spec => runScene(t, scene, { crash: articulatedBlock(spec) });
  const [supported, repeat, legacy] = await Promise.all([run(config), run(config), run({ ...config, spatial_road_contacts: false })]);
  for (const result of [supported, repeat, legacy]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(supported.stdout, repeat.stdout);
  const impacts = events(supported.frames, "articulation_ground_contact");
  const contact = impacts.find(event => event.contact_parts?.[1] === "trailer");
  assert.ok(contact, "the strong side impact must carry the trailer edge into the road");
  assert.equal(contact.agent_id, "truck");
  assert.equal(contact.source, "road_support");
  assert.deepEqual(contact.normal_xyz, [0, 0, 1]);
  assert.ok(contact.closing_speed_mps > 0 && contact.normal_impulse_ns > 100 && contact.dissipated_energy_j > 0);
  assert.ok(contact.tangent_impulse_ns > 0);
  assert.equal(events(legacy.frames, "articulation_ground_contact").length, 0);
  const trace = frameRows(supported.frames).flatMap(({ observation }) => {
    const rig = observation.agents.find(agent => agent.id === "truck")?.articulation;
    return rig ? [rig] : [];
  });
  const loaded = trace.filter(rig => rig.trailer.road_contact);
  assert.ok(loaded.length > 2, "the road continues to carry load after the initial impact");
  for (const { trailer, hitch } of loaded) {
    assert.ok(trailer.road_contact.normal_impulse_ns > 0);
    assert.ok(Number.isFinite(trailer.road_contact.dissipated_energy_j));
    close(trailer.road_contact.position_m[2], trailer.position_m[2], "local road datum", 1e-7);
    for (let axis = 0; axis < 2; axis++) {
      close(hitch.tractor_point_m[axis], hitch.trailer_point_m[axis], "road support retains fifth-wheel position", 1e-8);
      close(hitch.tractor_velocity_mps[axis], hitch.trailer_velocity_mps[axis], "road support retains fifth-wheel velocity", 1e-7);
    }
  }
  const settled = loaded.at(-1).trailer;
  assert.ok(Math.hypot(...settled.velocity_mps) < 1e-4);
  assert.ok(settled.road_contact.normal_impulse_ns > 100);
  close(settled.road_contact.dissipated_energy_j, 0, "support of the stationary trailer does no work", 1e-5);
  const invalid = await run({ ...config, vertical_hitch: undefined });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /spatial_road_contacts: requires vertical_hitch.tractor_collision_floor_m/);
  t.diagnostic(`Trailer touched the road at ${(contact.contact_time_ns / 1e9).toFixed(4)} s with ${(contact.normal_impulse_ns / 1000).toFixed(3)} kN s upward and ${(contact.tangent_impulse_ns / 1000).toFixed(3)} kN s friction; ${loaded.length} frames carried load`);
});

test("G8 mapped lane grade supplies the road contact plane and excludes an overpass", { skip: !cli }, async t => {
  const grade = 0.08, heightAt = x => 5 + grade * (x - 92);
  const scene = trailerImpactScene({ strikerSpeed: 44, duration: 150, step: 50_000_000 });
  for (const lane of scene.map.lanes) {
    lane.centerline_m = lane.centerline_m.map(([x, y]) => [x, y, heightAt(x)]);
  }
  scene.map.lanes.push({ ...scene.map.lanes[0], id: "overpass", successors: [],
    centerline_m: scene.map.lanes[0].centerline_m.map(([x, y, z]) => [x, y, z + 5]) });
  const spec = { ...foldingCabConfig(), self_contact: undefined, hitch_angle_limit_rad: 0.72, spatial_road_contacts: true, lane_grade_contacts: true };
  const native = await runScene(t, scene, { crash: articulatedBlock(spec) });
  const repeat = await runScene(t, scene, { crash: articulatedBlock(spec) });
  const flat = await runScene(t, scene, { crash: articulatedBlock({ ...spec, lane_grade_contacts: false }) });
  for (const result of [native, repeat, flat]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(native.stdout, repeat.stdout);
  const touchdown = events(native.frames, "articulation_ground_contact").find(event => event.contact_parts[1] === "trailer");
  assert.ok(touchdown, "the collision must bring the trailer into contact with the sloping lane");
  const norm = Math.hypot(grade, 1);
  close(touchdown.normal_xyz[0], -grade / norm, "grade contact normal x");
  close(touchdown.normal_xyz[1], 0, "grade contact normal y");
  close(touchdown.normal_xyz[2], 1 / norm, "grade contact normal z");
  close(touchdown.position_m[2], heightAt(touchdown.position_m[0]), "touchdown is on the lower deck");
  assert.ok(touchdown.normal_impulse_ns > 100 && touchdown.dissipated_energy_j > 0);
  const rig = agentAt(native.frames, touchdown.tick, "truck").articulation;
  close(rig.road_plane.gradient_xy[0], grade, "observed mapped plane");
  close(rig.tractor.position_m[2], heightAt(rig.tractor.position_m[0]), "tractor follows road elevation");
  close(rig.trailer.road_contact.position_m[2], heightAt(rig.trailer.road_contact.position_m[0]), "support lies on the mapped plane");
  for (let axis = 0; axis < 2; axis++) {
    close(rig.hitch.tractor_point_m[axis], rig.hitch.trailer_point_m[axis], "grade keeps the horizontal pin closed", 1e-8);
    close(rig.hitch.tractor_velocity_mps[axis], rig.hitch.trailer_velocity_mps[axis], "grade keeps the pin velocity closed", 1e-7);
  }
  assert.ok(events(flat.frames, "articulation_ground_contact").every(event => event.normal_xyz[2] === 1));
  const invalid = await runScene(t, scene, { crash: articulatedBlock({ ...spec, spatial_road_contacts: false }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /lane_grade_contacts: requires spatial_road_contacts/);
  t.diagnostic(`Grade touchdown at ${(touchdown.contact_time_ns / 1e9).toFixed(4)} s, height ${touchdown.position_m[2].toFixed(3)} m, normal impulse ${(touchdown.normal_impulse_ns / 1000).toFixed(2)} kN s`);
});

test("G8 surveyed lane boundaries supply mirrored crossfall and the banked trailer support", { skip: !cli }, async t => {
  const grade = 0.04, bank = 0.06;
  const heightAt = (x, y, side) => 5 + grade * (x - 92) + side * bank * y;
  const sceneFor = side => {
    const scene = trailerImpactScene({ strikerSpeed: 44, duration: 150, step: 50_000_000 });
    for (const lane of scene.map.lanes) {
      const [a, b] = lane.centerline_m.map(([x, y]) => [x, side * y]);
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const normal = [(a[1] - b[1]) / length, (b[0] - a[0]) / length];
      const point = (fraction, offset) => {
        const x = a[0] + (b[0] - a[0]) * fraction + offset * normal[0];
        const y = a[1] + (b[1] - a[1]) * fraction + offset * normal[1];
        return [x, y, heightAt(x, y, side)];
      };
      lane.left_boundary_m = [0, 0.21, 1].map(t => point(t, 1.6 + 0.18 * t));
      lane.right_boundary_m = [0, 0.63, 0.8, 1].map(t => point(t, -1.9 + 0.23 * t));
      lane.centerline_m = [point(0, 0), point(1, 0)].map(([x, y, z]) => [x, y, z - 0.30]);
    }
    return scene;
  };
  const spec = { ...foldingCabConfig(), self_contact: undefined, hitch_angle_limit_rad: 0.72,
    spatial_road_contacts: true, lane_grade_contacts: true, lane_crossfall_contacts: true };
  const normals = [];
  const touch = [];
  const firstMappedRig = result => frameRows(result.frames).map(({ observation }) =>
    observation.agents.find(row => row.id === "truck")?.articulation).find(rig => rig?.road_plane);
  for (const side of [1, -1]) {
    const result = await runScene(t, sceneFor(side), { crash: articulatedBlock(spec) });
    assert.equal(result.run.status, 0, result.run.stderr);
    const initial = firstMappedRig(result);
    assert.ok(initial);
    assert.equal(initial.road_plane.source, "lane_boundaries");
    close(initial.road_plane.gradient_xy[0], grade, "recovered grade despite different boundary stations");
    close(initial.road_plane.gradient_xy[1], side * bank, "recovered crossfall despite unequal boundary offsets");
    close(initial.trailer.axle_roll_rad, Math.atan(side * bank), "trailer axle matches the signed bank before wheel lift");
    close(initial.tractor.position_m[2], heightAt(...initial.tractor.position_m.slice(0, 2), side), "boundary elevations set ride datum");
    const hit = events(result.frames, "articulation_ground_contact").find(event => event.contact_parts[1] === "trailer");
    assert.ok(hit, "the rolling body reaches the surveyed ribbon");
    close(hit.position_m[2], heightAt(...hit.position_m.slice(0, 2), side), "body contact uses boundary-derived height");
    close(hit.normal_xyz[1], -side * bank / Math.hypot(grade, bank, 1), "normal points away from the surveyed crossfall");
    const rig = agentAt(result.frames, hit.tick, "truck").articulation;
    for (let axis = 0; axis < 2; axis++) {
      close(rig.hitch.tractor_point_m[axis], rig.hitch.trailer_point_m[axis], "bank keeps the horizontal pin closed", 1e-8);
      close(rig.hitch.tractor_velocity_mps[axis], rig.hitch.trailer_velocity_mps[axis], "bank keeps the pin velocity closed", 1e-7);
    }
    assert.ok(rig.trailer.road_contact.normal_impulse_ns > 0);
    assert.ok(rig.trailer.road_bank_rad * side > 0);
    normals.push(hit.normal_xyz);
    touch.push(hit);
  }
  assert.equal(touch[0].contact_time_ns, touch[1].contact_time_ns);
  close(touch[0].position_m[1], -touch[1].position_m[1], "mirrored trailer contact positions", 1e-6);
  close(touch[0].normal_impulse_ns, touch[1].normal_impulse_ns, "mirrored trailer impulses", 1e-6);
  close(normals[0][0], normals[1][0], "mirrored longitudinal normals");
  const reference = await runScene(t, sceneFor(1), { crash: articulatedBlock({ ...spec, lane_crossfall_contacts: false }) });
  assert.equal(reference.run.status, 0, reference.run.stderr);
  assert.equal(firstMappedRig(reference).road_plane.source, undefined);
  const invalid = await runScene(t, sceneFor(1), { crash: articulatedBlock({ ...spec, lane_grade_contacts: false }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /lane_crossfall_contacts: requires lane_grade_contacts/);
  t.diagnostic(`Mirrored bank touchdown at ${(touch[0].contact_time_ns / 1e9).toFixed(4)} s, ${(touch[0].normal_impulse_ns / 1000).toFixed(2)} kN s on each side`);
});

function crestRoadScene() {
  const crest = 100, grade = 0.08, bank = 0.035;
  const heightAt = (x, y) => 7 - grade * Math.abs(x - crest) + bank * y;
  const scene = twoLaneScenario({ length_m: 220, lane_width_m: 3.5, step_ns: 50_000_000, duration_ticks: 140 });
  for (const lane of scene.map.lanes) {
    const y = lane.centerline_m[0][1];
    const edge = side => [0, crest, 220].map(x => [x, y + side, heightAt(x, y + side)]);
    lane.centerline_m = edge(0);
    lane.left_boundary_m = edge(1.6);
    lane.right_boundary_m = edge(-1.9);
  }
  scene.map.lanes[0].allowed_types.push("articulated_vehicle");
  scene.map.lanes.push({ ...scene.map.lanes[0], id: "higher-crest", successors: [],
    centerline_m: scene.map.lanes[0].centerline_m.map(([x, y, z]) => [x, y, z + 5]),
    left_boundary_m: undefined, right_boundary_m: undefined });
  scene.actions = Array.from({ length: 140 }, (_, i) => ({ target_tick: i + 1,
    ...(i === 0 ? { arrivals: [truckArrival(85, 8)] } : { accelerations: [{ agent_id: "truck", acceleration_mps2: 0 }] }),
  }));
  const spec = { ...foldingCabConfig(), self_contact: undefined, spatial_road_contacts: true,
    lane_grade_contacts: true, lane_crossfall_contacts: true, lane_profile_contacts: true };
  return { scene, spec, crest, grade, heightAt };
}

test("G8 a mapped crest supports the tractor and trailer at their own axles", { skip: !cli }, async t => {
  const { scene, spec, crest, heightAt } = crestRoadScene();
  const crash = articulatedBlock(spec);
  const { a: front, b: rear } = crash.vehicle_specs.articulated_vehicle;
  const a = Math.min(front, spec.tractor_length_m / 2), b = Math.min(rear, spec.tractor_length_m / 2);
  const native = await runScene(t, scene, { crash });
  const repeat = await runScene(t, scene, { crash });
  const local = await runScene(t, scene, { crash: articulatedBlock({ ...spec, lane_profile_contacts: false }) });
  for (const result of [native, repeat, local]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(native.stdout, repeat.stdout);
  const rigAt = frame => frame.observation.agents.find(row => row.id === "truck")?.articulation;
  const straddling = frameRows(native.frames).filter(frame => {
    const rig = rigAt(frame);
    if (!rig?.road_plane || rig.trailer.roll_phase !== "suspension") return false;
    const [x] = rig.tractor.position_m;
    return x > crest && x - b < crest;
  });
  assert.ok(straddling.length >= 3);
  const axleAt = ({ position_m: [x, y], yaw_rad }, offset) => [x + offset * Math.cos(yaw_rad), y + offset * Math.sin(yaw_rad)];
  for (const frame of straddling) {
    const { tractor, trailer, road_plane, hitch } = rigAt(frame);
    assert.equal(road_plane.model, "lane_profile");
    assert.equal(road_plane.source, "lane_boundaries");
    close(tractor.position_m[2], (heightAt(...axleAt(tractor, -b)) * a + heightAt(...axleAt(tractor, a)) * b) / (a + b),
      "tractor height interpolates independent axles");
    const axle = axleAt(trailer, spec.trailer_axle_offset_m);
    assert(axle[0] < crest);
    close(trailer.position_m[2], heightAt(...axle), "trailer axle stays on the uphill span");
    assert(trailer.velocity_mps[2] > 0 && trailer.velocity_mps[2] > tractor.velocity_mps[2],
      "rear axle still climbs while the cab reaches the descent");
    for (let axis = 0; axis < 2; axis++) {
      close(hitch.tractor_point_m[axis], hitch.trailer_point_m[axis], "horizontal fifth wheel stays closed", 1e-8);
      close(hitch.tractor_velocity_mps[axis], hitch.trailer_velocity_mps[axis], "fifth-wheel horizontal speed stays closed", 1e-7);
    }
  }
  const sample = straddling.at(-1);
  const comparison = agentAt(local.frames, sample.observation.tick, "truck").articulation;
  assert.equal(comparison.road_plane.model, undefined);
  assert.ok(Math.abs(comparison.trailer.position_m[2] - rigAt(sample).trailer.position_m[2]) > 0.5);
  const invalid = await runScene(t, scene, { crash: articulatedBlock({ ...spec, lane_crossfall_contacts: false, lane_grade_contacts: false }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /lane_profile_contacts: requires lane_grade_contacts/);
  const badAxles = await runScene(t, scene, { crash, patch: manifest => {
    manifest.closed_loop.crash_physics.vehicle_specs.articulated_vehicle.a = 0;
  } });
  assert.notEqual(badAxles.run.status, 0);
  assert.match(badAxles.run.stderr, /lane_profile_contacts requires positive finite axle offsets a and b/);
  t.diagnostic(`At the crest the independent trailer support differs by ${Math.abs(comparison.trailer.position_m[2] - rigAt(sample).trailer.position_m[2]).toFixed(3)} m from the single-plane model`);
});

test("G8 road-guided trailer pitch rotates the pin and hull through a grade break", { skip: !cli }, async t => {
  const { scene, spec, crest, grade, heightAt } = crestRoadScene();
  const crash = articulatedBlock({ ...spec, trailer_road_pitch: true });
  const run = await runScene(t, scene, { crash });
  const repeat = await runScene(t, scene, { crash });
  for (const result of [run, repeat]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(run.stdout, repeat.stdout);
  const rigs = frameRows(run.frames).flatMap(frame => frame.observation.agents
    .filter(agent => agent.id === "truck" && agent.articulation?.trailer?.pitch_pivot_m)
    .map(agent => agent.articulation));
  assert.ok(rigs.length >= 100, "pitch must be carried across the replay, including full uphill and downhill spans");
  const axle = spec.trailer_axle_offset_m, pin = spec.trailer_hitch_offset_m;
  const arm = pin - axle;
  let uphill = 0, downhill = 0, transition = 0, maxError = 0;
  for (const { trailer, hitch } of rigs) {
    assert.equal(trailer.roll_phase, "suspension");
    const [x, y, z] = trailer.position_m;
    const yaw = trailer.yaw_rad, pitch = trailer.pitch_rad;
    const c = Math.cos(yaw), s = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const fore = [c, s], left = [-s, c];
    const station = offset => [x + fore[0] * offset, y + fore[1] * offset];
    const axleHeight = ([sx, sy]) => {
      const half = spec.trailer_roll.track_m / 2;
      return (heightAt(sx + left[0] * half, sy + left[1] * half) + heightAt(sx - left[0] * half, sy - left[1] * half)) / 2;
    };
    const support = station(axle), reference = station(axle + arm * cp);
    close(z, axleHeight(support), "road pitch keeps the axle on its road span");
    close(arm * sp, axleHeight(reference) - axleHeight(support), "the rotated reference chord reaches both sides of the road");
    assert.deepEqual(trailer.pitch_pivot_m, [axle, 0, 0]);
    const [side, height] = trailer.roll_axis_offset_m;
    const lever = trailer.roll_axis_height_m + height;
    const pinX = axle + arm * cp - lever * sp;
    const pinZ = arm * sp + lever * cp;
    close(hitch.trailer_point_m[0], x + pinX * fore[0] + side * left[0], "rotated rear pin x", 1e-8);
    close(hitch.trailer_point_m[1], y + pinX * fore[1] + side * left[1], "rotated rear pin y", 1e-8);
    close(hitch.trailer_point_m[2], z + pinZ, "rotated rear pin elevation", 1e-8);
    for (let axis = 0; axis < 2; axis++) {
      maxError = Math.max(maxError, Math.abs(hitch.tractor_point_m[axis] - hitch.trailer_point_m[axis]));
      close(hitch.tractor_point_m[axis], hitch.trailer_point_m[axis], "pitched fifth wheel stays closed", 1e-8);
      close(hitch.tractor_velocity_mps[axis], hitch.trailer_velocity_mps[axis], "pitched fifth-wheel speed stays closed", 1e-7);
    }
    if (reference[0] < crest) {
      uphill++;
      const slope = grade * c + 0.035 * s;
      close(pitch, Math.atan(slope), "uniform uphill pitch");
      close(trailer.pitch_rate_rad_s, (-grade * s + 0.035 * c) * trailer.yaw_rate_rad_s / (1 + slope * slope),
        "uniform uphill pitch rate follows the change in direction", 1e-7);
    } else if (support[0] > crest) {
      downhill++;
      close(pitch, Math.atan(-grade * c + 0.035 * s), "uniform downhill pitch");
    } else {
      transition++;
      assert(trailer.pitch_rate_rad_s < 0, "the trailer pitches down while the two support references straddle the crest");
      const expectedVz = trailer.velocity_mps[2] + (pinX - axle) * trailer.pitch_rate_rad_s;
      close(hitch.trailer_velocity_mps[2], expectedVz, "pin velocity includes the guided pitch rate", 1e-7);
    }
  }
  assert.ok(Math.min(uphill, downhill, transition) >= 8);
  const invalid = await runScene(t, scene, { crash: articulatedBlock({ ...spec, lane_profile_contacts: false, trailer_road_pitch: true }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /trailer_road_pitch: requires lane_profile_contacts/);
  t.diagnostic(`Trailer pitched through ${transition} crest frames, maximum horizontal pin error ${(maxError * 1e6).toFixed(4)} μm`);
});

test("G8 trailer tandem axles redistribute load and travel across a mapped crest", { skip: !cli }, async t => {
  const { scene, spec, crest, heightAt } = crestRoadScene();
  const tandem = { spacing_m: 1.6, axle_stiffness_n_per_m: 1_200_000 };
  const config = { ...spec, trailer_road_pitch: true, trailer_tandem: tandem };
  const crash = articulatedBlock(config);
  const output = await runScene(t, scene, { crash });
  const repeat = await runScene(t, scene, { crash });
  for (const result of [output, repeat]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.equal(output.stdout, repeat.stdout);
  const axle = spec.trailer_axle_offset_m, pin = spec.trailer_hitch_offset_m;
  const weight = spec.trailer_mass_kg * 9.81 * pin / (pin - axle);
  const frames = frameRows(output.frames).flatMap(frame => frame.observation.agents.flatMap(agent =>
    agent.id === "truck" && agent.articulation?.trailer?.tandem_axles ? [agent.articulation] : []));
  assert.ok(frames.length >= 100);
  let unloaded = 0, balanced = 0;
  for (const { trailer, hitch } of frames) {
    assert.equal(trailer.roll_phase, "suspension");
    const [x, y, z] = trailer.position_m, c = Math.cos(trailer.yaw_rad), s = Math.sin(trailer.yaw_rad);
    const { pitch_rad: pitch, tandem_axles: axles } = trailer;
    const track = spec.trailer_roll.track_m;
    const spots = axles.map((row, i) => {
      const d = row.offset_m - axle, a = axle + d * Math.cos(pitch);
      close(d, (i ? -1 : 1) * tandem.spacing_m / 2, "axle separation is in trailer metres");
      const station = x + c * a, lateral = y + s * a;
      const height = (heightAt(station - track * s / 2, lateral + track * c / 2) +
        heightAt(station + track * s / 2, lateral - track * c / 2)) / 2;
      const nominal = z + d * Math.sin(pitch);
      close(row.road_height_m, height, "road height at each axle independently", 3e-8);
      close(row.suspension_offset_m, Math.max(-weight / (2 * tandem.axle_stiffness_n_per_m), height - nominal),
        "axle extension reaches its free-length limit", 3e-8);
      const load = row.wheel_loads_n.reduce((total, wheel) => total + wheel, 0);
      close(load, Math.max(0, weight / 2 + tandem.axle_stiffness_n_per_m * (height - nominal)), "axle load follows its spring", 1e-7);
      return { station, load };
    });
    close(spots[0].load + spots[1].load, weight, "total trailer axle reaction is conserved", 1e-7);
    for (let side = 0; side < 2; side++) {
      close(axles[0].wheel_loads_n[side] + axles[1].wheel_loads_n[side], trailer.axle_wheel_loads_n[side], "per-side reactions agree");
      close(hitch.tractor_point_m[side], hitch.trailer_point_m[side], "tandem road pitch preserves fifth-wheel closure", 1e-8);
    }
    if (spots[0].station > crest && spots[1].station < crest && spots.some(spot => spot.load === 0)) unloaded++;
    if (spots.every(spot => Math.abs(spot.load - weight / 2) < 1e-6)) balanced++;
  }
  assert.ok(unloaded > 0, "the crest unloads one real axle while the other retains support");
  assert.ok(balanced > 8, "both axles are equally loaded on a uniform grade");
  const invalid = await runScene(t, scene, { crash: articulatedBlock({ ...config, trailer_road_pitch: false }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /trailer_tandem: requires trailer_road_pitch/);
  t.diagnostic(`One tandem axle has zero load for ${unloaded} frames while straddling the crest`);
});

test("G8 sprung tandem heave and pitch survive axle unloading and landing on the mapped crest", { skip: !cli }, async t => {
  const { scene, spec, crest, grade, heightAt } = crestRoadScene();
  const damping = 28_000, stiffness = 1_200_000;
  const tandem = { spacing_m: 1.6, axle_stiffness_n_per_m: stiffness,
    vertical_dynamics: { axle_damping_ns_per_m: damping, pitch_inertia_kg_m2: 155_000 } };
  const config = { ...spec, trailer_road_pitch: true, trailer_tandem: tandem };
  const result = await runScene(t, scene, { crash: articulatedBlock(config) });
  assert.equal(result.run.status, 0, result.run.stderr);
  const repeated = await runScene(t, scene, { crash: articulatedBlock(config) });
  assert.equal(result.stdout, repeated.stdout);
  const guided = await runScene(t, scene, { crash: articulatedBlock({ ...config,
    trailer_tandem: { spacing_m: tandem.spacing_m, axle_stiffness_n_per_m: stiffness } }) });
  assert.equal(guided.run.status, 0, guided.run.stderr);
  const weight = spec.trailer_mass_kg * 9.81 * spec.trailer_hitch_offset_m /
    (spec.trailer_hitch_offset_m - spec.trailer_axle_offset_m);
  let zero = 0, landed = false, peak = 0, maxPitchDeparture = 0;
  for (const frame of frameRows(result.frames)) {
    const rig = frame.observation.agents.find(agent => agent.id === "truck")?.articulation;
    if (typeof rig?.trailer?.tandem_unloaded !== "boolean") continue;
    const { trailer, hitch } = rig;
    assert.equal(trailer.roll_phase, "suspension");
    const [x, y, z] = trailer.position_m, [vx, vy, vz] = trailer.velocity_mps;
    const c = Math.cos(trailer.yaw_rad), s = Math.sin(trailer.yaw_rad), yawRate = trailer.yaw_rate_rad_s;
    const angle = trailer.pitch_rad, rate = trailer.pitch_rate_rad_s;
    const [pivotX, , pivotZ] = trailer.pitch_pivot_m;
    close(pivotX, 0, "independent pitch pivot is at the trailer mass station");
    close(pivotZ, spec.trailer_roll.rollover_center_of_mass_height_m, "independent pitch pivot height");
    const half = spec.trailer_roll.track_m / 2, bank = trailer.road_bank_rad ?? 0;
    const pose = (station, wheel) => {
      const side = wheel * half * Math.cos(bank), ground = wheel * half * Math.sin(bank);
      const along = station * Math.cos(angle) - (ground - pivotZ) * Math.sin(angle);
      const up = pivotZ + station * Math.sin(angle) + (ground - pivotZ) * Math.cos(angle);
      const ax = c * along - s * side, ay = s * along + c * side;
      const roadX = x + ax, roadY = y + ay;
      const extra = -(up - pivotZ) * rate;
      const roadRate = (roadX < crest ? grade : -grade) * (vx - yawRate * ay + c * extra) +
        0.035 * (vy + yawRate * ax + s * extra);
      return [heightAt(roadX, roadY), roadRate - vz - along * rate];
    };
    const reactions = trailer.tandem_axles.map(row => {
      const left = pose(row.offset_m, 1), right = pose(row.offset_m, -1);
      const height = (left[0] + right[0]) / 2;
      const floor = z + pivotZ * (1 - Math.cos(angle)) + row.offset_m * Math.sin(angle);
      const compression = height - floor + weight / (2 * stiffness);
      const expected = compression > 0 ? Math.max(0, compression * stiffness + damping * (left[1] + right[1]) / 2) : 0;
      close(row.road_height_m, height, "independent axle samples the road under its pitched position", 1e-7);
      close(row.suspension_offset_m, Math.max(-weight / (2 * stiffness), height - floor), "wheel extension is capped by droop", 1e-7);
      const actual = row.wheel_loads_n[0] + row.wheel_loads_n[1];
      close(actual, expected, "unilateral spring and damper load uses the actual vertical rates", 1e-4);
      return actual;
    });
    const sum = reactions[0] + reactions[1];
    close(trailer.axle_wheel_loads_n[0] + trailer.axle_wheel_loads_n[1], sum, "wheel groups sum to the measured support", 1e-7);
    assert.equal(trailer.tandem_unloaded, sum === 0);
    close(hitch.tractor_point_m[0], hitch.trailer_point_m[0], "dynamic pitch preserves horizontal pin closure", 1e-8);
    close(hitch.tractor_point_m[1], hitch.trailer_point_m[1], "dynamic pitch preserves lateral pin closure", 1e-8);
    if (sum === 0) {
      zero++;
      assert.ok(vz < -0.3, "unloaded trailer continues to fall across observations");
      assert.ok(rate < -0.03, "unloaded trailer retains independent pitch motion");
    } else if (zero) landed = true;
    peak = Math.max(peak, sum);
    const chord = agentAt(guided.frames, frame.observation.tick, "truck")?.articulation?.trailer?.pitch_rad;
    if (Number.isFinite(chord)) maxPitchDeparture = Math.max(maxPitchDeparture, Math.abs(angle - chord));
  }
  assert.ok(zero >= 2 && landed, "axle unloading persists across traffic frames and ends on landing");
  assert.ok(peak > weight * 1.25 && maxPitchDeparture > 0.03, "the sprung load and pitch depart from the prescribed chord");
  const invalid = await runScene(t, scene, { crash: articulatedBlock({ ...config, trailer_tandem: { ...tandem,
    vertical_dynamics: { ...tandem.vertical_dynamics, pitch_inertia_kg_m2: 0 } } }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /vertical_dynamics.*positive pitch inertia/);
  t.diagnostic(`${zero} frames with both axles unloaded, peak support ${(peak / 1000).toFixed(2)} kN, pitch departed ${(maxPitchDeparture * 180 / Math.PI).toFixed(2)} degrees from mapped chord`);
});

test("G8 independently sprung wheelsets cross a short raised road section and retain their tyre reactions", { skip: !cli }, async t => {
  const { scene, spec } = crestRoadScene();
  const knots = [[0, 0], [99.90, 0], [100, 0.06], [100.58, 0.06], [100.70, 0], [220, 0]];
  const bank = 0.035;
  for (const lane of scene.map.lanes) {
    for (const field of ["centerline_m", "left_boundary_m", "right_boundary_m"]) {
      if (!lane[field]) continue;
      const y = lane[field][0][1];
      lane[field] = knots.map(([x, h]) => [x, y, 7 + bank * y + h + (lane.id === "higher-crest" ? 5 : 0)]);
    }
  }
  const mass = 420, tyreStiffness = 2_400_000, tyreDamping = 7500, springStiffness = 1_200_000, springDamping = 28_000;
  const unsprung_axles = { mass_per_axle_kg: mass, tyre_stiffness_n_per_m: tyreStiffness, tyre_damping_ns_per_m: tyreDamping };
  const vertical_dynamics = { axle_damping_ns_per_m: springDamping, pitch_inertia_kg_m2: 155_000, unsprung_axles };
  const tandem = { spacing_m: 1.6, axle_stiffness_n_per_m: springStiffness, vertical_dynamics };
  const settings = { ...spec, trailer_road_pitch: true, trailer_tandem: tandem };
  const run = await runScene(t, scene, { crash: articulatedBlock(settings) });
  assert.equal(run.run.status, 0, run.run.stderr);
  const weight = spec.trailer_mass_kg * 9.81 * spec.trailer_hitch_offset_m /
    (spec.trailer_hitch_offset_m - spec.trailer_axle_offset_m);
  const springPreload = weight / 2 - mass * 9.81;
  const center = -2 * mass * spec.trailer_axle_offset_m / (spec.trailer_mass_kg - 2 * mass);
  const released = [[], []], peak = [0, 0];
  let checked = 0, distinct = false;
  for (const frame of frameRows(run.frames)) {
    const rig = frame.observation.agents.find(agent => agent.id === "truck")?.articulation;
    const trailer = rig?.trailer;
    if (!trailer?.tandem_axles) continue;
    checked++;
    assert.equal(trailer.roll_phase, "suspension");
    const [x, y, z] = trailer.position_m, [vx, vy, vz] = trailer.velocity_mps;
    const [pivotX, , pivotZ] = trailer.pitch_pivot_m;
    close(pivotX, center, "sprung pitch center preserves the original mass moment");
    const theta = trailer.pitch_rad, omega = trailer.pitch_rate_rad_s, thetaCos = Math.cos(theta), thetaSin = Math.sin(theta);
    const yaw = trailer.yaw_rad, c = Math.cos(yaw), s = Math.sin(yaw), yawRate = trailer.yaw_rate_rad_s;
    const track = spec.trailer_roll.track_m;
    const axleRoll = trailer.axle_roll_rad;
    close(rig.hitch.tractor_point_m[0], rig.hitch.trailer_point_m[0], "independent axles preserve horizontal hitch closure", 1e-8);
    for (const [i, axle] of trailer.tandem_axles.entries()) {
      const d = axle.offset_m - pivotX, arm = d * thetaCos + pivotZ * thetaSin;
      const mountHeight = z + d * thetaSin + pivotZ * (1 - thetaCos);
      const mountRate = vz + arm * omega;
      close(axle.suspension_offset_m, axle.axle_elevation_m - mountHeight, "axle travel follows the wheelset's own elevation", 1e-7);
      close(axle.suspension_force_n, springPreload + springStiffness * axle.suspension_offset_m +
        springDamping * (axle.axle_vertical_speed_mps - mountRate), "chassis reaction comes from axle relative motion", 1e-5);
      for (const [side, sign] of [1, -1].entries()) {
        const lateral = sign * track / 2 * Math.cos(axleRoll), up = sign * track / 2 * Math.sin(axleRoll);
        const along = pivotX + arm - up * thetaSin;
        const wheelX = c * along - s * lateral, wheelY = s * along + c * lateral;
        const px = x + wheelX, py = y + wheelY;
        const end = knots.findIndex(knot => knot[0] > px);
        assert.ok(end > 0);
        const [[xa, za], [xb, zb]] = knots.slice(end - 1, end + 1);
        const slope = (zb - za) / (xb - xa);
        const road = 7 + bank * py + za + slope * (px - xa);
        const patchZ = pivotZ + d * thetaSin + (up - pivotZ) * thetaCos;
        const extra = -(patchZ - pivotZ) * omega;
        const roadRate = slope * (vx - wheelY * yawRate + c * extra) + bank * (vy + wheelX * yawRate + s * extra);
        const tyreCompression = weight / (2 * tyreStiffness) + road - axle.axle_elevation_m - up * thetaCos;
        const force = tyreCompression > 0 ? Math.max(0, (tyreStiffness * tyreCompression +
          tyreDamping * (roadRate - axle.axle_vertical_speed_mps + up * thetaSin * omega)) / 2) : 0;
        close(axle.wheel_loads_n[side], force, "left and right pneumatic tyre reactions use their own ground heights", 1e-5);
        close(axle.tread_offsets_m[side], Math.max(0, tyreCompression) - weight / (2 * tyreStiffness),
          "the actual tread reaches the road only while it is inside the free tyre extension", 1e-8);
        close(trailer.axle_wheel_loads_n[side], trailer.tandem_axles[0].wheel_loads_n[side] + trailer.tandem_axles[1].wheel_loads_n[side],
          "the telemetry and tyre solver totals use the same loads", 1e-7);
      }
      const load = axle.wheel_loads_n[0] + axle.wheel_loads_n[1];
      peak[i] = Math.max(peak[i], load);
      if (!load) {
        const other = trailer.tandem_axles[1 - i];
        released[i].push(frame.observation.tick);
        distinct ||= Math.abs(axle.axle_vertical_speed_mps - other.axle_vertical_speed_mps) > 0.6 &&
          other.wheel_loads_n[0] + other.wheel_loads_n[1] > 5_000;
      }
    }
  }
  assert.ok(checked > 100 && distinct);
  assert.ok(released[0].length && released[1][0] >= released[0][0] + 3, "the rear axle reaches the same feature later");
  assert.ok(peak.every(load => load > weight * 0.7));
  const invalid = await runScene(t, scene, { crash: articulatedBlock({ ...settings, trailer_tandem: { ...tandem,
    vertical_dynamics: { ...vertical_dynamics, unsprung_axles: { ...unsprung_axles, mass_per_axle_kg: 8_000 } } } }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /unsprung_axles.*static axle allowance/);
  t.diagnostic(`Front and rear unload at ticks ${released[0][0]} and ${released[1][0]}, peaks ${peak.map(load => (load / 1000).toFixed(2)).join(" and ")} kN`);
});

function steppedRoadScene(before, after, { mirror = false, roundedTyres = false, entry = 85, speed = 8 } = {}) {
  const { scene, spec } = crestRoadScene();
  for (const lane of scene.map.lanes) {
    for (const field of ["centerline_m", "left_boundary_m", "right_boundary_m"]) {
      if (!lane[field]) continue;
      const y = lane[field][0][1];
      const upper = lane.id === "higher-crest" ? 5 : 0;
      lane[field] = [[0, before], [100, before], [100, after], [220, after]].map(([x, height]) =>
        [mirror ? 220 - x : x, mirror ? -y : y, 7 + 0.035 * y + height + upper]);
    }
  }
  const tandem = { spacing_m: 1.6, axle_stiffness_n_per_m: 1_200_000,
    vertical_dynamics: { axle_damping_ns_per_m: 28_000, pitch_inertia_kg_m2: 155_000,
      unsprung_axles: { mass_per_axle_kg: 420, tyre_stiffness_n_per_m: 2_400_000, tyre_damping_ns_per_m: 7_500,
        ...(roundedTyres ? { tyre_radius_m: 0.47 } : {}) } } };
  scene.actions[0].arrivals[0] = truckArrival(entry, speed);
  return { scene, config: { ...spec, trailer_road_pitch: true, trailer_tandem: tandem, lane_step_contacts: true } };
}

test("G8 an authored vertical road step blocks a chassis from below and lets it leave the upper deck", { skip: !cli }, async t => {
  const run = async (fixture, overrides = {}) => {
    const result = await runScene(t, fixture.scene, { crash: articulatedBlock({ ...fixture.config, ...overrides }) });
    assert.equal(result.run.status, 0, result.run.stderr);
    const frames = frameRows(result.frames);
    const road = events(result.frames, "articulation_ground_contact");
    return { road, frames, walls: road.filter(event => event.kind === "body_road_step"),
      rigs: frames.flatMap(frame => frame.observation.agents.flatMap(agent => agent.articulation ? [agent.articulation] : [])) };
  };
  const rise = steppedRoadScene(0, 0.84), normal = await run(rise), reverse = await run(steppedRoadScene(0, 0.84, { mirror: true }));
  for (const [sign, result] of [[1, normal], [-1, reverse]]) {
    assert.equal(result.walls.length, 1);
    const hit = result.walls[0], station = sign > 0 ? 100 : 120;
    assert.deepEqual(hit.contact_parts, [null, "tractor"]);
    assert.equal(hit.source, "road_step_face");
    close(hit.position_m[0], station, "the witness lies on the authored vertical plane", 1e-6);
    assert.ok(hit.position_m[2] > 7.4 && hit.position_m[2] < 7.84);
    close(hit.normal_xyz[0], -sign, "the step pushes back toward the lower deck");
    close(hit.normal_xyz[2], 0, "the sidewall normal stays horizontal");
    assert.ok(hit.normal_impulse_ns > 120_000);
    assert.ok(sign * (result.rigs.at(-1).tractor.position_m[0] - station) < -1,
      "the linked vehicle does not tunnel onto the higher deck");
    for (const { hitch } of result.rigs) if (hitch) for (const axis of [0, 1]) {
      close(hitch.tractor_point_m[axis], hitch.trailer_point_m[axis], "wall impulse preserves horizontal fifth-wheel closure", 1e-7);
    }
  }
  close(normal.walls[0].normal_impulse_ns, reverse.walls[0].normal_impulse_ns, "mirror preserves normal impulse", 1e-3);
  close(normal.walls[0].position_m[2], reverse.walls[0].position_m[2], "mirror preserves the height of contact", 1e-7);
  const drop = await run(steppedRoadScene(0.84, 0));
  assert.equal(drop.walls.length, 0, "leaving the high deck must not strike its back face");
  assert.ok(drop.rigs.filter(rig => rig.trailer.tandem_unloaded).length >= 2, "the downward edge unloads both axles");
  assert.ok(drop.rigs.at(-1).trailer.position_m[0] > 115);
  const shallow = await run(steppedRoadScene(0, 0.06));
  assert.equal(shallow.walls.length, 0, "a small rise below chassis clearance should not cause a chassis strike");
  assert.ok(shallow.rigs.at(-1).trailer.position_m[0] > 115);
  const off = await run(rise, { lane_step_contacts: false });
  assert.equal(off.walls.length, 0);
  assert.ok(off.rigs.at(-1).tractor.position_m[0] > 115);
  const invalid = await runScene(t, rise.scene, { crash: articulatedBlock({ ...rise.config, trailer_road_pitch: false, trailer_tandem: undefined }) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /lane_step_contacts: requires trailer_road_pitch/);
  t.diagnostic(`sidewall at ${(normal.walls[0].contact_time_ns / 1e9).toFixed(6)} s, ${(normal.walls[0].normal_impulse_ns / 1000).toFixed(2)} kN s`);
});

test("G8 rounded tyres meet the surveyed step lip in both directions", { skip: !cli }, async t => {
  const run = async (direction, roundedTyres) => {
    const { scene, config } = steppedRoadScene(0, 0.12, { mirror: direction < 0, roundedTyres, entry: 97, speed: 3 });
    const result = await runScene(t, scene, { crash: articulatedBlock(config) });
    assert.equal(result.run.status, 0, result.run.stderr);
    assert.ok(events(result.frames, "articulation_ground_contact").every(event => event.kind !== "body_road_step"));
    const stepX = direction > 0 ? 100 : 120;
    const contacts = [];
    for (const { observation } of frameRows(result.frames)) {
      const rig = observation.agents.find(agent => agent.id === "truck")?.articulation;
      if (!rig) continue;
      close(Math.cos(rig.tractor.yaw_rad), direction, "the vertical road segment preserves the guided heading");
      assert.ok(Math.hypot(...rig.trailer.velocity_mps.slice(0, 2)) < 4);
      for (const [index, axle] of (rig.trailer.tandem_axles ?? []).entries()) {
        assert.equal(axle.tyre_loaded_radius_m > 0, roundedTyres, "the rounded mode alone emits the loaded radius");
        for (const [side, contact] of (axle.tyre_edge_contacts ?? []).entries()) {
          if (!contact) continue;
          const [x, y, z] = contact.position_m, [nx, ny, nz] = contact.normal_xyz;
          close(x, stepX, "contact position is on the surveyed lip", 1e-8);
          close(z, 7.12 + 0.035 * direction * y, "contact uses the local lip elevation", 1e-8);
          close(Math.hypot(nx, ny, nz), 1, "radial force uses a unit normal", 1e-8);
          assert.ok(direction * nx < 0 && nz > 0 && contact.normal_force_n > 0);
          assert.ok(axle.wheel_loads_n[side] >= nz * contact.normal_force_n);
          contacts.push({ tick: observation.tick, index, side, x: direction * (x - stepX), y: direction * y, z,
            nx: direction * nx, ny: direction * ny, nz, force: contact.normal_force_n });
        }
      }
    }
    return contacts;
  };
  const forward = await run(1, true);
  const mirrored = await run(-1, true);
  assert.deepEqual(await run(1, false), []);
  const first = [0, 1].map(index => forward.find(row => row.index === index));
  assert.ok(first[0] && first[1] && first[1].tick > first[0].tick);
  assert.equal(forward.length, mirrored.length);
  for (const [index, row] of forward.entries()) {
    for (const field of ["tick", "index", "side", "x", "y", "z", "nx", "ny", "nz", "force"]) {
      close(mirrored[index][field], row[field], `mirrored tyre edge ${field}`, 1e-8);
    }
  }
  t.diagnostic(`Front and rear tyres first meet the lip at ticks ${first[0].tick} and ${first[1].tick}`);
});

test("G8 a side impact on the crest transfers response through the loaded tandem axle and the hitch", { skip: !cli }, async t => {
  const { scene, spec, crest, heightAt } = crestRoadScene();
  const base = { ...spec, trailer_road_pitch: true };
  const tandem = { ...base, trailer_tandem: { spacing_m: 1.6, axle_stiffness_n_per_m: 1_200_000 } };
  const guided = await runScene(t, scene, { crash: articulatedBlock(tandem) });
  assert.equal(guided.run.status, 0, guided.run.stderr);
  const firstLift = frameRows(guided.frames).find(({ observation }) => observation.agents.find(a => a.id === "truck")
    ?.articulation?.trailer?.tandem_axles?.some(row => row.wheel_loads_n.every(load => load === 0)));
  assert.ok(firstLift);
  const station = crest - 0.45;
  scene.map.lanes.push({ id: "cross", centerline_m: [[station, -40, heightAt(station, -40)], [station, 70, heightAt(station, 70)]],
    width_m: 4, successors: [], allowed_types: ["car"] });
  scene.actions[firstLift.observation.tick - 7].arrivals = [arrival("striker", "cross", 36, 10)];
  const simulate = async spec => {
    const result = await runScene(t, scene, { crash: articulatedBlock(spec) });
    assert.equal(result.run.status, 0, result.run.stderr);
    const strike = events(result.frames, "contact").find(hit => hit.agent_ids.includes("striker") && hit.contact_parts?.includes("trailer"));
    assert.ok(strike?.normal_impulse_ns > 0);
    const after = agentAt(result.frames, strike.tick + 7, "truck");
    assert.equal(after.physics_state, "moving");
    for (let i = 0; i < 2; i++) {
      close(after.articulation.hitch.tractor_point_m[i], after.articulation.hitch.trailer_point_m[i], "post-impact hitch stays closed", 1e-8);
    }
    return { strike, trailer: after.articulation.trailer };
  };
  const reference = await simulate(base);
  const after = await simulate(tandem);
  assert.ok(Math.abs(after.strike.contact_time_ns - reference.strike.contact_time_ns) < 25_000);
  assert.ok(after.trailer.tandem_axles[0].wheel_loads_n.every(load => load > 0));
  assert.ok(after.trailer.tandem_axles[1].wheel_loads_n.every(load => load === 0));
  assert.ok(Math.abs(after.trailer.yaw_rad - reference.trailer.yaw_rad) > 0.001,
    "separate tire lever arms must change the post-impact trailer yaw");
  t.diagnostic(`Tandem support changes the trailer heading by ${(Math.abs(after.trailer.yaw_rad - reference.trailer.yaw_rad) * 180 / Math.PI).toFixed(3)}° after the same side strike`);

  const rollConfig = rollInertia => ({ ...tandem, trailer_tandem: { ...tandem.trailer_tandem,
    vertical_dynamics: { axle_damping_ns_per_m: 28_000, pitch_inertia_kg_m2: 155_000,
      unsprung_axles: { mass_per_axle_kg: 420, tyre_stiffness_n_per_m: 2_400_000,
        tyre_damping_ns_per_m: 7_500, roll_inertia_kg_m2: rollInertia } } } });
  const independent = await runScene(t, scene, { crash: articulatedBlock(rollConfig(310)) });
  assert.equal(independent.run.status, 0, independent.run.stderr);
  const strike = events(independent.frames, "contact").find(hit => hit.agent_ids.includes("striker") && hit.contact_parts?.includes("trailer"));
  assert.ok(strike?.normal_impulse_ns > 0);
  let separation = 0, checked = 0;
  for (const { observation } of frameRows(independent.frames)) {
    if (observation.tick < strike.tick) continue;
    const rig = observation.agents.find(agent => agent.id === "truck")?.articulation;
    if (rig?.trailer.roll_phase !== "suspension") continue;
    const [front, rear] = rig.trailer.tandem_axles;
    assert.ok([front.axle_roll_rad, rear.axle_roll_rad, front.axle_roll_rate_rad_s, rear.axle_roll_rate_rad_s].every(Number.isFinite));
    separation = Math.max(separation, Math.abs(front.axle_roll_rad - rear.axle_roll_rad));
    for (const side of [0, 1]) {
      close(front.wheel_loads_n[side] + rear.wheel_loads_n[side], rig.trailer.axle_wheel_loads_n[side], "axle loads sum to the tandem loads");
      close(rig.hitch.tractor_point_m[side], rig.hitch.trailer_point_m[side], "axle roll preserves horizontal hitch closure", 1e-8);
    }
    checked++;
  }
  assert.ok(checked > 10 && separation > 0.004, "the loaded and unloading axles take distinct roll angles");
  const invalid = await runScene(t, scene, { crash: articulatedBlock(rollConfig(0)) });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /roll_inertia_kg_m2: expected positive inertia/);
  t.diagnostic(`Independent axle roll angles differ by up to ${(separation * 180 / Math.PI).toFixed(3)}° after the strike`);
});

function hitchAngle({ tractor, trailer }) {
  const delta = trailer.yaw_rad - tractor.yaw_rad;
  return Math.atan2(Math.sin(delta), Math.cos(delta));
}

function checkHitchStop(articulation, limit) {
  assertHitch(articulation);
  const { hitch_stop: stop, tractor, trailer } = articulation;
  close(stop.limit_rad, limit, "configured hitch limit");
  close(stop.angle_rad, hitchAngle(articulation), "reported angle");
  assert.ok(Math.abs(stop.angle_rad) <= limit + 1e-8, `the hitch exceeded its angle stop: ${stop.angle_rad}`);
  assert.ok(Number.isFinite(stop.angular_impulse_nms) && stop.angular_impulse_nms >= 0);
  if (stop.engaged) {
    const outwardRate = Math.sign(stop.angle_rad) * (trailer.yaw_rate_rad_s - tractor.yaw_rate_rad_s);
    assert.ok(outwardRate <= 1e-7, `the active hitch stop still opens outward at ${outwardRate} rad/s`);
  }
}

test("G8 the native hitch stop prevents extreme guided folding in either direction", { skip: !cli }, async t => {
  const limit = Math.PI / 5;
  const trailer_roll = { ...TRAILER_ROLL, track_m: 1.35, roll_axis_height_m: 1.8 };
  const unconstrained = await runScene(t, curvedTruckScene({ speed: 18 }), { crash: articulatedBlock({ ...ARTICULATION, trailer_roll }) });
  const crash = articulatedBlock({ ...ARTICULATION, trailer_roll, hitch_angle_limit_rad: limit });
  const left = await runScene(t, curvedTruckScene({ speed: 18 }), { crash });
  const right = await runScene(t, curvedTruckScene({ speed: 18, direction: -1 }), { crash });
  const repeated = await runScene(t, curvedTruckScene({ speed: 18 }), { crash });
  for (const result of [unconstrained, left, right, repeated]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.deepEqual(frameRows(left.frames), frameRows(repeated.frames));
  const samples = result => frameRows(result.frames).flatMap(row =>
    row.observation.agents.filter(body => body.id === "truck").map(body => body.articulation));
  const previous = Math.max(...samples(unconstrained).map(body => Math.abs(hitchAngle(body))));
  assert.ok(previous > Math.PI / 2);
  const peaks = [];
  for (const result of [left, right]) {
    const rows = samples(result);
    assert.equal(events(result.frames, "contact").length, 0, "the angular stop is an internal constraint");
    for (const articulation of rows) checkHitchStop(articulation, limit);
    assert.ok(rows.some(row => row.hitch_stop.angular_impulse_nms > 0), "the guided fold loads the stop within a traffic step");
    const mostFolded = rows.reduce((a, b) => Math.abs(hitchAngle(a)) > Math.abs(hitchAngle(b)) ? a : b);
    assert.ok(Math.abs(hitchAngle(mostFolded)) > limit - Math.PI / 1800, "sampled angles approach the configured stop");
    peaks.push(hitchAngle(mostFolded));
  }
  close(peaks[0], -peaks[1], "left and right stops are symmetric");
  t.diagnostic(`Peak guided folding went from ${(previous * 180 / Math.PI).toFixed(2)}° to ${(Math.abs(peaks[0]) * 180 / Math.PI).toFixed(2)}°`);
});

test("G8 a side-struck trailer engages and releases the hitch limit after physical takeover", { skip: !cli }, async t => {
  const limit = 0.045;
  const crash = articulatedBlock({ ...ARTICULATION, trailer_roll: TRAILER_ROLL, hitch_angle_limit_rad: limit });
  const { run, frames } = await runScene(t, trailerImpactScene({ impactStation: 89 }), { crash });
  assert.equal(run.status, 0, run.stderr);
  const first = events(frames, "contact").find(row => row.contact_parts?.includes("trailer"));
  assert.ok(first && first.normal_impulse_ns > 0);
  const samples = frameRows(frames).filter(row => row.observation.tick >= first.tick).map(row =>
    row.observation.agents.find(body => body.id === "truck"));
  assert.equal(samples[0].physics_state, "moving");
  for (const truck of samples) checkHitchStop(truck.articulation, limit);
  const applied = samples.findIndex(truck => truck.articulation.hitch_stop.angular_impulse_nms > 0);
  assert.ok(applied >= 0, "a collision-driven fold must load the stop");
  assert.ok(samples.slice(applied + 1).some(truck => !truck.articulation.hitch_stop.engaged), "the stop allows the hitch to reopen");
});

test("G8 an articulated side impact loads the yaw cushion before the hard angle limit", { skip: !cli }, async t => {
  const limit = 0.045;
  const cushion = { engagement_angle_rad: 0.023, stiffness_nm_per_rad: 36_000_000, damping_nms_per_rad: 700_000 };
  const simulate = (hitch_yaw_cushion, hitch_angle_limit_rad = limit) => runScene(t, trailerImpactScene({ impactStation: 89 }), {
    crash: articulatedBlock({ ...ARTICULATION, trailer_roll: TRAILER_ROLL, hitch_angle_limit_rad,
      ...(hitch_yaw_cushion && { hitch_yaw_cushion }) }),
  });
  const baseline = await simulate(), actual = await simulate(cushion), repeat = await simulate(cushion);
  for (const playback of [baseline, actual, repeat]) assert.equal(playback.run.status, 0, playback.run.stderr);
  assert.equal(actual.stdout, repeat.stdout);
  const first = playback => events(playback.frames, "contact").find(row => row.contact_parts?.includes("trailer"));
  assert.ok(first(actual)?.normal_impulse_ns > 0);
  assert.deepEqual(first(actual), first(baseline));
  const stops = playback => frameRows(playback.frames).map(({ observation }) => observation.agents.find(body => body.id === "truck")?.articulation)
    .filter(Boolean).map(articulation => { checkHitchStop(articulation, limit); return articulation.hitch_stop; });
  const original = stops(baseline), buffered = stops(actual);
  assert.ok(original.some(stop => stop.angular_impulse_nms > 0));
  assert.ok(original.every(stop => !stop.cushion));
  const compression = buffered.findIndex(stop => stop.cushion?.compression_rad > 0 && stop.cushion.angular_impulse_nms > 0);
  assert.ok(compression >= 0, JSON.stringify(buffered));
  assert.ok(buffered.some(stop => stop.cushion?.damping_work_j > 0));
  assert.ok(buffered.slice(compression + 1).some(stop => stop.cushion?.compression_rad === 0));
  const hardImpulse = samples => samples.reduce((sum, stop) => sum + stop.angular_impulse_nms, 0);
  assert.ok(hardImpulse(buffered) < hardImpulse(original));
  const bottomed = await simulate({ ...cushion, stiffness_nm_per_rad: 25_000, damping_nms_per_rad: 0 });
  assert.equal(bottomed.run.status, 0, bottomed.run.stderr);
  const bottomedStops = stops(bottomed);
  assert.ok(bottomedStops.some(stop => stop.cushion?.angular_impulse_nms > 0));
  assert.ok(hardImpulse(bottomedStops) > 0, "a cushion with insufficient resistance still reaches the hard stop");
  const invalid = await simulate({ ...cushion, engagement_angle_rad: limit });
  assert.notEqual(invalid.run.status, 0);
  assert.match(invalid.run.stderr, /hitch_yaw_cushion: expected engagement below the hard limit/);
  t.diagnostic(`Peak cushion compression ${(Math.max(...buffered.map(stop => stop.cushion?.compression_rad ?? 0)) * 180 / Math.PI).toFixed(3)}°; ` +
    `hard-stop impulse ${hardImpulse(original).toFixed(2)} → ${hardImpulse(buffered).toFixed(2)} N m s`);
});

test("G8 a crossing vehicle interrupts the pulse without rearming the original pair in the same tick", { skip: !cli }, async t => {
  const scene = rearEndScene(45);
  scene.map.lanes.push({
    id: "cross", centerline_m: [[123, -20, 0], [123, 200, 0]], width_m: 3.5, successors: [], allowed_types: ["car"],
  });
  scene.actions[40].arrivals = [arrival("third", "cross", 17.5, 8)];
  for (const action of scene.actions.slice(41)) {
    action.accelerations.push({ agent_id: "third", acceleration_mps2: 0 });
  }
  const { run, frames } = await runScene(t, scene, { crash: crashPhysicsBlock({ compliantContact: CAMPBELL }) });
  assert.equal(run.status, 0, run.stderr);
  assertPulseInterruption(frames, "third", "side");
});

test("G8 the native corridor rejects a compliant material that would create rebound energy", { skip: !cli }, async t => {
  const { run } = await runScene(t, rearEndScene(4), {
    crash: crashPhysicsBlock({ compliantContact: { ...CAMPBELL, unloading_stiffness_n_per_m: 10_000 } }),
  });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /crash_physics.*compliant_contact.*unloading stiffness/);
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
