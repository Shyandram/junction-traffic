// v0.6 T5b (register V6-01, K-24, K-92): under closed_loop.crash_physics = world-v1 a car that strikes a pedestrian starts the
// PhysicsWorld ragdoll and a car that strikes a motorcycle starts the rider; the rows reach the stream as observation.ragdolls[]
// and observation.riders[] and the event rider_outcome. Absent, every stream is byte-identical to T0.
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
import { readWorldRagdoll } from "../physics/ragdoll.js";
import { canonicalJson } from "../studio/lab/provenance.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";
import { withMotoOff } from "./v10/moto-off.mjs";
import { CRASH_EFFECT_KINDS, crashPhysicsBlock } from "./crash-physics-specs.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const ready = Boolean(cli && nativeCore);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TOL = 1e-9; // register K-40
const STEP_S = 0.1;
const REST_S = 8; // register K-24 (physics/ragdoll-check.mjs:62)
const LYING_M = 0.6; // register K-24 (physics/ragdoll-check.mjs:64)
const OUTCOMES = ["stayed", "fell_with_bike", "thrown_over", "thrown_aside"]; // native/core/rider.h:8
const CAR = { length: 4.63, width: 1.78, height: 1.435, mass: 1275 };

// T0 baseline (docs/superpowers/research/2026-12-09-v06-baseline.md): the stream_sha256 of the four smoke packages.
const BASELINE = {
  collision: "966b0a665d46c756bc9659c37c089863db7d2c9f22df4a61b74a937b951f8b3e",
  lanechange: "ac52d85ebb6b30de32346381309c0d5088473f9296f8a4a11fc443bdd4079390",
  signal: "dffba4f11b10675f9694510ab2e0918d8e68296420627aad51f8a69d04a6b32a",
  rail: "77a24a23eae7bd89c4f4fe886c75a0caa13bd498132d735288886f39f5b9182f",
};

const arrival = (id, lane, front, speed, desired = speed, type = "car") =>
  ({ id, type, start_lane_id: lane, end_lane_id: lane, entry_front_s_m: front, desired_mps: desired, entry_speed_mps: speed });
const standing = (id, x, y) => ({ id, source_edge_id: "kerb", position_m: [x, y, 0], yaw_rad: -Math.PI / 2 });

// A 12 m/s car (scripted acceleration 0: it does not brake) drives into a pedestrian standing in its lane 40 m ahead.
function pedestrianScene({ duration = 200, id = "person", at = [100, 0] } = {}) {
  const scene = twoLaneScenario({ length_m: 400, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  scene.actions = Array.from({ length: duration }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("striker", "main", 60, 12)], pedestrian_incident_arrivals: [standing(id, at[0], at[1])] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "striker", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

// A 15 m/s car runs into the back of a 2 m/s motorcycle ahead of it on the same lane.
// The default id is a scene choice that makes the rider leave the bike, so the row checks below run (the outcome follows the id hash).
function motorcycleScene({ duration = 300, bike = "moto-a" } = {}) {
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  for (const lane of scene.map.lanes) lane.allowed_types = ["car", "motorcycle"];
  scene.actions = Array.from({ length: duration }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival(bike, "main", 120, 2, 2, "motorcycle")] }),
    ...(index === 1 && { arrivals: [arrival("rear", "main", 60, 15)] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "rear", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

// The T5a rear-end pair, with a pedestrian standing 80 m away from the road.
function rearEndWithPedestrian(duration = 400) {
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  scene.actions = Array.from({ length: duration }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("lead", "main", 120, 1)], pedestrian_incident_arrivals: [standing("bystander", 300, -8)] }),
    ...(index === 1 && { arrivals: [arrival("rear", "main", 60, 15)] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "rear", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

async function runScene(t, scene, { crash, patch } = {}) {
  const temp = await mkdtemp(join(tmpdir(), "junction-bodies-"));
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
  delete head.manifest?.closed_loop?.motorcycle_lateral; // v10: "off" is a switch, not a behaviour
  return createHash("sha256").update(canonicalJson(head)).update("\n").update(stdout.slice(newline + 1)).digest("hex");
}

function close(actual, expected, label, tolerance = TOL) {
  assert(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${label}: got ${actual}, expected ${expected}`);
}

// The 37 state values of PhysicsWorld.ragdolls() rebuilt from the stream row (physics/ragdoll.js readState order).
function ragdollPose(row) {
  const state = [row.time_s, row.clock_s, row.start_time_s, +row.miss, +(row.physics_state === "settled"), row.contact_time_s ?? -1,
    row.peak_speed_mps, ...row.points_m.flat(), ...row.previous_points_m.flat()];
  assert.equal(state.length, 37);
  return readWorldRagdoll(Float64Array.from(state), row.height_m, row.mass_kg, row.heading_rad, row.ground_z_m);
}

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
      const result = world.step(STEP_S);
      for (const body of world.bodies.values()) {
        if (Math.hypot(body.vx, body.vy) <= 0.05 && Math.abs(body.r) <= 0.02) body.vx = body.vy = body.r = 0;
      }
      return result;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The package block (no native code needed).

test("v06 the crash_physics block carries the effect kinds of the six traffic types and the pedestrian", () => {
  const block = crashPhysicsBlock();
  assert.deepEqual(block.effect_kinds, { car: 0, motorcycle: 6, bicycle: 7, bus: 4, heavy_vehicle: 3, articulated_vehicle: 3, pedestrian: 5 });
  assert.deepEqual(Object.keys(CRASH_EFFECT_KINDS).sort(), Object.keys(block.effect_kinds).sort());
});

test("v06 a world-v1 block without effect_kinds, or with an invalid kind, is rejected", { skip: !cli }, async t => {
  const complete = crashPhysicsBlock();
  const cases = [
    ["missing effect_kinds", { ...complete, effect_kinds: undefined }, /crash_physics.*effect_kinds/],
    ["missing pedestrian", { ...complete, effect_kinds: { ...complete.effect_kinds, pedestrian: undefined } }, /crash_physics.*effect_kinds.*pedestrian/],
    ["kind out of range", { ...complete, effect_kinds: { ...complete.effect_kinds, car: 9 } }, /crash_physics.*effect_kinds.*car/],
    ["kind not an integer", { ...complete, effect_kinds: { ...complete.effect_kinds, bus: 1.5 } }, /crash_physics.*effect_kinds.*bus/],
  ];
  for (const [label, block, message] of cases) {
    const { run } = await runScene(t, pedestrianScene({ duration: 20 }), { crash: block });
    assert.notEqual(run.status, 0, label);
    assert.match(run.stderr, message, label);
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Pedestrians.

test("v06 a car strikes a pedestrian: ragdolls rows appear, the body rests within 8 s and lies with bounds height at most 0.6 m", { skip: !ready }, async t => {
  const { run, frames } = await runScene(t, pedestrianScene(), { crash: true });
  assert.equal(run.status, 0, run.stderr);
  const contact = events(frames, "contact").find(event => event.agent_ids.includes("person"));
  assert(contact, "the car must hit the pedestrian");
  assert.equal(contact.kind, "pedestrian");
  assert(contact.dissipated_energy_j > 0 && Number.isFinite(contact.tangent_impulse_ns));
  const rows = frameRows(frames).filter(frame => frame.observation.ragdolls?.length);
  assert(rows.length > 5, "ragdolls rows appear after the strike");
  assert(frameRows(frames).filter(frame => frame.observation.tick < contact.tick).every(frame => !frame.observation.ragdolls?.length),
    "no ragdoll before the strike");
  const first = rows[0].observation.ragdolls;
  assert.equal(first.length, 1);
  assert.equal(first[0].id, "person");
  for (const key of ["height_m", "mass_kg", "heading_rad", "ground_z_m", "time_s", "clock_s", "peak_speed_mps"]) assert(Number.isFinite(first[0][key]), key);
  assert.equal(first[0].points_m.length, 5);
  assert.equal(first[0].previous_points_m.length, 5);
  const settled = rows.find(frame => frame.observation.ragdolls[0].physics_state === "settled");
  assert(settled, "the body comes to rest");
  assert(settled.observation.tick - contact.tick <= Math.round(REST_S / STEP_S), `rest ${settled.observation.tick - contact.tick} ticks after the contact`);
  const last = rows.at(-1).observation.ragdolls[0];
  assert.equal(last.physics_state, "settled");
  const pose = ragdollPose(last);
  assert(pose.body_bounds_m.max[2] <= LYING_M, `lying height ${pose.body_bounds_m.max[2]} m`);
  assert(pose.body_bounds_m.max[0] - pose.body_bounds_m.min[0] > 1, "the body lies along the road");
  // The pedestrian's own snapshot follows the body: moving, then settled where the ragdoll lies.
  const person = agentAt(frames, rows.at(-1).observation.tick, "person");
  assert.equal(person.type, "pedestrian");
  assert.equal(person.physics_state, "settled");
  assert(Math.hypot(person.position_m[0] - pose.position_m[0], person.position_m[1] - pose.position_m[1]) < 1e-3);
  assert(events(frames, "pedestrian_physics_motion").some(event => event.agent_id === "person"));
  assert.equal(events(frames, "pedestrian_physics_settled").filter(event => event.agent_id === "person").length, 1);
  // The car is the physics world's vehicle: damage and a wreck, as in T5a.
  assert(agentAt(frames, rows.at(-1).observation.tick, "striker").physics_state);
});

test("v06 a pedestrian ragdoll run twice gives identical frames_sha256", { skip: !ready }, async t => {
  const first = await runScene(t, pedestrianScene({ duration: 120 }), { crash: true });
  const second = await runScene(t, pedestrianScene({ duration: 120 }), { crash: true });
  assert.equal(first.run.status, 0, first.run.stderr);
  assert.equal(streamSha256(first.stdout), streamSha256(second.stdout));
});

const G8_FRONT = { bumper_bottom_m: 0.36, bumper_top_m: 0.68, bonnet_leading_edge_m: 0.99, roof_height_m: 1.60 };
const G8_WINDSCREEN = {
  bonnet_leading_edge_setback_m: 0.12, windscreen_base_height_m: 1.12, windscreen_wad_m: 1.85,
  windscreen_top_setback_m: 1.80, windscreen_top_height_m: 1.55,
};

test("G8 selects a hooded front profile by vehicle id and uses it in native pedestrian contact", { skip: !cli }, async t => {
  const run = frontLandmarks => {
    const scene = pedestrianScene({ duration: 130 });
    scene.manifest.closed_loop.crash_physics = crashPhysicsBlock({ frontLandmarks });
    return runScene(t, scene);
  };
  const baseline = await run();
  const unmatched = await run({ another_car: G8_FRONT });
  const configured = await run({ striker: G8_FRONT });
  const repeat = await run({ striker: G8_FRONT });
  for (const result of [baseline, unmatched, configured, repeat]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.deepEqual(frameRows(unmatched.frames), frameRows(baseline.frames), "an unlisted body uses the built-in profile");
  assert.deepEqual(frameRows(configured.frames), frameRows(repeat.frames), "the supplied profile is deterministic");
  const [hit] = events(baseline.frames, "contact");
  assert.ok(hit?.agent_ids.includes("person"));
  assert.deepEqual(events(configured.frames, "contact")[0], hit, "the initial traffic-world contact still uses its usual envelope");
  const poses = frames => frameRows(frames).flatMap(frame => (frame.observation.ragdolls ?? []).map(row => row.points_m));
  const before = poses(baseline.frames), after = poses(configured.frames);
  assert.ok(before.length > 5 && after.length > 5, "both runs must reach the ragdoll solver");
  assert.ok(after.flat(2).every(Number.isFinite));
  const maxJointShiftM = Math.max(...before.slice(0, after.length).flatMap((points, frame) => points.map((point, joint) =>
    Math.hypot(...point.map((coordinate, axis) => coordinate - after[frame][joint][axis])))));
  assert.ok(maxJointShiftM > 0.001, `changing the nose must move a joint by more than 1 mm (got ${maxJointShiftM} m)`);
  t.diagnostic(`Largest joint displacement between the two synthetic replays: ${maxJointShiftM.toFixed(3)} m`);
});

test("G8 rejects malformed front landmarks before starting a native replay", { skip: !cli }, async t => {
  for (const frontLandmarks of [
    null,
    { striker: { ...G8_FRONT, bumper_bottom_m: G8_FRONT.bumper_top_m } },
    { striker: { ...G8_FRONT, roof_height_m: 4.1 } },
    { striker: { ...G8_FRONT, bumper_top_m: "0.68" } },
    { striker: { ...G8_FRONT, roof_height_m: undefined } },
    { striker: { ...G8_FRONT, longitudinal: { ...G8_WINDSCREEN, windscreen_wad_m: 1.10 } } },
    { striker: { ...G8_FRONT, longitudinal: { ...G8_WINDSCREEN, windscreen_base_height_m: 0.90 } } },
    { striker: { ...G8_FRONT, longitudinal: { ...G8_WINDSCREEN, windscreen_top_setback_m: 0.60 } } },
    { striker: { ...G8_FRONT, longitudinal: { ...G8_WINDSCREEN, windscreen_wad_m: undefined } } },
    { striker: { ...G8_FRONT, longitudinal: null } },
  ]) {
    const result = await runScene(t, pedestrianScene({ duration: 4 }), { crash: crashPhysicsBlock({ frontLandmarks }) });
    assert.notEqual(result.run.status, 0, JSON.stringify(frontLandmarks));
    assert.match(result.run.stderr, /crash_physics.*front_landmarks/);
  }
});

test("G8 rejects a windscreen setback beyond the selected vehicle's length", { skip: !cli }, async t => {
  const longitudinal = { ...G8_WINDSCREEN, windscreen_top_setback_m: 9 };
  const frontLandmarks = { striker: { ...G8_FRONT, longitudinal } };
  const { run } = await runScene(t, pedestrianScene({ duration: 45 }), { crash: crashPhysicsBlock({ frontLandmarks }) });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /front_landmarks.*striker.*shorter than the vehicle length/);
});

test("G8 a longitudinal contour determines whether the head meets the bonnet or windscreen", { skip: !cli }, async t => {
  const run = windscreenBaseSetbackM => {
    const windscreenWadM = G8_FRONT.bumper_top_m
      + Math.hypot(G8_WINDSCREEN.bonnet_leading_edge_setback_m, G8_FRONT.bonnet_leading_edge_m - G8_FRONT.bumper_top_m)
      + Math.hypot(windscreenBaseSetbackM - G8_WINDSCREEN.bonnet_leading_edge_setback_m,
        G8_WINDSCREEN.windscreen_base_height_m - G8_FRONT.bonnet_leading_edge_m);
    const longitudinal = { ...G8_WINDSCREEN, windscreen_wad_m: windscreenWadM };
    const frontLandmarks = { striker: { ...G8_FRONT, longitudinal } };
    return runScene(t, pedestrianScene({ duration: 110 }), { crash: crashPhysicsBlock({ frontLandmarks }) });
  };
  const short = await run(0.47);
  const long = await run(1.36);
  const repeated = await run(0.47);
  for (const result of [short, long, repeated]) assert.equal(result.run.status, 0, result.run.stderr);
  assert.deepEqual(frameRows(short.frames), frameRows(repeated.frames));
  assert.deepEqual(events(short.frames, "contact")[0], events(long.frames, "contact")[0]);
  const contacts = result => frameRows(result.frames).flatMap(row => row.observation.ragdolls ?? []).at(-1).front_contacts;
  const shortContacts = contacts(short), longContacts = contacts(long);
  assert.deepEqual(shortContacts[0], longContacts[0], "both vehicles have the same bumper contact");
  assert.equal(shortContacts[0].surface, "bumper");
  close(shortContacts[0].wrap_m, shortContacts[0].probe_position_m[2], "tape length at the vertical bumper");
  const firstHeadContact = rows => rows.find(row => row.part_index === 4);
  const shortHead = firstHeadContact(shortContacts), longHead = firstHeadContact(longContacts);
  assert.equal(shortHead?.surface, "windscreen");
  assert.equal(longHead?.surface, "bonnet");
  assert.ok(shortHead.time_s < longHead.time_s);
  assert.ok(shortHead.wrap_m > G8_WINDSCREEN.windscreen_base_height_m);
  assert.ok(longContacts.every(row => row.surface !== "windscreen"));
  t.diagnostic(`First head contact: windscreen at ${shortHead.time_s.toFixed(4)} s, long bonnet at ${longHead.time_s.toFixed(4)} s`);
});

test("G8 planar corner contact hands off to the pedestrian's longitudinal bumper profile", { skip: !cli }, async t => {
  const scene = pedestrianScene({ duration: 65, at: [100, 0.90] });
  const frontLandmarks = { striker: { ...G8_FRONT, longitudinal: G8_WINDSCREEN } };
  const flat = await runScene(t, scene, { crash: crashPhysicsBlock({ frontLandmarks }) });
  const curved = await runScene(t, scene, { crash: crashPhysicsBlock({
    frontLandmarks, frontPlanform: { striker: { corner_width_m: 0.44, corner_setback_m: 0.28 } },
  }) });
  for (const replay of [flat, curved]) assert.equal(replay.run.status, 0, replay.run.stderr);
  const event = replay => events(replay.frames, "contact").find(row => row.agent_ids.includes("person"));
  const flatHit = event(flat), curvedHit = event(curved);
  assert.ok(flatHit && curvedHit && curvedHit.contact_time_ns > flatHit.contact_time_ns);
  assert.ok(Math.abs(curvedHit.normal_xy[1]) > 0.1);
  const latest = frameRows(curved.frames).flatMap(row => row.observation.ragdolls ?? []).at(-1);
  assert.equal(latest?.front_contacts?.[0]?.surface, "bumper");
  assert.ok(latest.front_contacts[0].normal_speed_mps > 0);
});

test("v06 a pedestrian the car misses is untouched: no ragdolls rows", { skip: !ready }, async t => {
  const { run, frames } = await runScene(t, pedestrianScene({ duration: 120, at: [100, 6] }), { crash: true });
  assert.equal(run.status, 0, run.stderr);
  assert(frameRows(frames).every(frame => !("ragdolls" in frame.observation) && !("riders" in frame.observation)));
  assert.equal(events(frames, "contact").length, 0);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Motorcycles.

test("v06 a car strikes a motorcycle from behind: exactly one rider_outcome event, outcome in the four-value set, and two runs give identical frames_sha256", { skip: !ready }, async t => {
  const first = await runScene(t, motorcycleScene(), { crash: true });
  const second = await runScene(t, motorcycleScene(), { crash: true });
  assert.equal(first.run.status, 0, first.run.stderr);
  assert.equal(streamSha256(first.stdout), streamSha256(second.stdout));
  const outcomes = events(first.frames, "rider_outcome");
  assert.equal(outcomes.length, 1);
  const [outcome] = outcomes;
  assert(OUTCOMES.includes(outcome.outcome), outcome.outcome);
  assert.equal(outcome.agent_id, "moto-a");
  const contact = events(first.frames, "contact").find(event => event.agent_ids.includes("moto-a"));
  assert(contact && outcome.tick >= contact.tick, "the outcome is decided at the strike");
  const riders = frameRows(first.frames).filter(frame => frame.observation.riders?.length);
  if (outcome.outcome === "stayed") {
    assert.equal(riders.length, 0, "a rider who stays on the bike has no separate row");
  } else {
    assert(riders.length > 0, "a rider who leaves the bike has rows");
    const row = riders[0].observation.riders[0];
    assert.equal(row.id, "moto-a-rider");
    assert.equal(row.source_vehicle_id, "moto-a");
    assert.equal(row.rider_role, "operator");
    assert.equal(row.outcome, outcome.outcome);
    assert(["airborne", "sliding", "rest"].includes(row.phase), row.phase);
    for (const key of ["yaw_rad", "pitch_rad", "roll_rad", "airtime_s"]) assert(Number.isFinite(row[key]), key);
    assert.equal(riders.at(-1).observation.riders[0].phase, "rest");
    assert.equal(riders.at(-1).observation.riders[0].physics_state, "settled");
  }
});

test("v06 the rider outcome follows the vehicle id, not a global draw", { skip: !ready }, async t => {
  const seen = new Map();
  for (const bike of ["moto-a", "moto-b", "moto-c", "moto-d", "moto-e", "moto-f"]) {
    const first = await runScene(t, motorcycleScene({ duration: 160, bike }), { crash: true });
    const again = await runScene(t, motorcycleScene({ duration: 160, bike }), { crash: true });
    assert.equal(first.run.status, 0, first.run.stderr);
    const [outcome, ...rest] = events(first.frames, "rider_outcome");
    assert(outcome && rest.length === 0, `${bike}: exactly one outcome`);
    assert.deepEqual(events(again.frames, "rider_outcome"), [outcome], `${bike}: same outcome on a second run`);
    const rows = frameRows(first.frames).some(frame => frame.observation.riders?.length);
    assert.equal(rows, outcome.outcome !== "stayed", `${bike}: rider rows iff the rider left the bike`);
    seen.set(bike, outcome.outcome);
  }
  assert(seen.size === 6);
  assert(new Set(seen.values()).size >= 2, "the ids do not all draw the same outcome");
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Neutrality and scope.

test("v06 under world-v1 without a pedestrian or motorcycle in the scene no riders or ragdolls rows are written", { skip: !ready }, async t => {
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 400 });
  scene.actions = Array.from({ length: 400 }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("lead", "main", 120, 1)] }),
    ...(index === 1 && { arrivals: [arrival("rear", "main", 60, 15)] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "rear", acceleration_mps2: 0 }] }),
  }));
  const { run, frames } = await runScene(t, scene, { crash: true });
  assert.equal(run.status, 0, run.stderr);
  assert(events(frames, "contact").length > 0, "the cars crash");
  for (const frame of frameRows(frames)) {
    assert(!("riders" in frame.observation) && !("ragdolls" in frame.observation));
    assert(frame.events.every(event => event.type !== "rider_outcome"));
  }
});

test("v06 pedestrian and rider rows are absent when crash_physics is absent, and frames_sha256 equals the T0 baseline", { skip: !cli, timeout: 1_800_000 }, async t => {
  for (const scene of [pedestrianScene({ duration: 120 }), motorcycleScene({ duration: 160 })]) {
    const { run, frames } = await runScene(t, scene);
    assert.equal(run.status, 0, run.stderr);
    for (const frame of frameRows(frames)) {
      assert(!("riders" in frame.observation) && !("ragdolls" in frame.observation));
      assert(frame.events.every(event => event.type !== "rider_outcome"));
    }
  }
  const temp = await mkdtemp(join(tmpdir(), "junction-bodies-smoke-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const exporters = {
    collision: ["native/core/world/smoke/export-collision-scene.mjs"],
    lanechange: ["native/core/world/smoke/export-lanechange-scene.mjs"],
    signal: ["native/core/world/smoke/export-signal-scene.mjs"],
    rail: ["research/corridor-rail-crossing-demo.mjs", "--export"],
  };
  for (const [name, [script, flag]] of Object.entries(exporters)) {
    const dir = join(temp, name);
    const exported = spawnSync("node", [script, ...(flag ? [flag] : []), dir], { cwd: ROOT, encoding: "utf8" });
    assert.equal(exported.status, 0, `${name}: ${exported.stderr}`);
    withMotoOff(dir); // v10: the T0 baseline is pre-v10 (the signal package carries motorcycles)
    const args = name === "collision" ? [dir, "--actions", join(dir, "actions.jsonl")] : [dir];
    const run = spawnSync(cli, args, { encoding: "utf8", maxBuffer: 512 << 20 });
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    assert.equal(streamSha256(run.stdout), BASELINE[name], name);
  }
});

test("v06 the energy ledger test of T5a still passes with a pedestrian in the scene", { skip: !ready }, async t => {
  const { run, frames } = await runScene(t, rearEndWithPedestrian(), { crash: true });
  assert.equal(run.status, 0, run.stderr);
  const contacts = events(frames, "contact");
  assert(contacts.every(event => event.agent_ids.every(id => id !== "bystander")), "nobody touches the bystander");
  const reported = contacts.reduce((sum, event) => sum + event.dissipated_energy_j, 0);
  const tick = contacts[0].tick;
  const initial = ["lead", "rear"].map(id => {
    const row = agentAt(frames, tick - 1, id);
    return { id, x: row.position_m[0], y: row.position_m[1], yaw: row.yaw_rad, vx: row.velocity_mps[0], vy: row.velocity_mps[1] };
  });
  const reference = standalone(initial);
  let accounted = 0;
  for (let at = tick; at <= tick + 120; at++) accounted += reference.step().accounting.impact_loss_j;
  assert(reported > 0);
  close(reported, accounted, "summed impact loss");
  const before = initial.reduce((sum, row) => sum + 0.5 * CAR.mass * (row.vx ** 2 + row.vy ** 2), 0);
  assert(reported <= before * (1 + TOL), `dissipated ${reported} J exceeds the pre-impact ${before} J`);
  // The bystander is neither moved nor given a body model.
  const last = frameRows(frames).at(-1).observation.agents.find(row => row.id === "bystander");
  assert.deepEqual(last.position_m.slice(0, 2), [300, -8]);
  assert(frameRows(frames).every(frame => !frame.observation.ragdolls?.length));
});
