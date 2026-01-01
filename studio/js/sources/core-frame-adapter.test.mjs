// v0.6 T4: the core frame -> display agent adapter, on frames the real CLI produced (needs JUNCTION_CORE_CLI; otherwise skipped).
// Two runs: the sandbox junction package from the T3 exporter (traffic, signals, waits) and a rear-end crash with
// closed_loop.crash_physics world-v1 (T5a: physics bodies, damage, contact, vehicle_physics_motion).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";

import { writePackage } from "../../builder/compile.mjs";
import { sandboxPackage } from "../../builder/sandbox-package.mjs";
import { writeCorridorPackage } from "../../../research/corridor-package.mjs";
import { crashPhysicsBlock } from "../../../research/crash-physics-specs.mjs";
import { twoLaneScenario } from "../../../research/g32/scripted-actor.mjs";
import { LYING_BOUNDS } from "../../sandbox/rider.js";
import { Camera } from "../render/camera.js";
import { drivingFocus, drivingPath, indexDrivingMap } from "../render/driving-view.js";
import { agentState } from "../render/renderer.js";
import { adaptCoreFrame, decodeCoreDamage } from "./core-frame-adapter.js";

const CLI = process.env.JUNCTION_CORE_CLI;
const real = { skip: CLI ? false : "JUNCTION_CORE_CLI is not set" };
const parent = mkdtempSync(join(tmpdir(), "v06-t4-adapter-"));
after(() => rmSync(parent, { recursive: true, force: true }));

const lines = text => text.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
let junction = null; // { scene, frames }
let crash = null;

before(async () => {
  if (!CLI) return;
  const dir = join(parent, "junction");
  writePackage(dir, sandboxPackage({ scenarioId: "junction", settings: { seed: 1 }, durationS: 60 }).files);
  const run = spawnSync(CLI, [dir], { encoding: "utf8", maxBuffer: 256 << 20 });
  assert.equal(run.status, 0, run.stderr);
  const rows = lines(run.stdout);
  junction = { scene: rows[0], frames: rows.filter(row => row.type === "frame") };

  const arrival = (id, front, speed) => ({ id, type: "car", start_lane_id: "main", end_lane_id: "main", entry_front_s_m: front, desired_mps: speed, entry_speed_mps: speed });
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 120 });
  scene.actions = Array.from({ length: 120 }, (_, index) => ({ target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("lead", 120, 1)] }), ...(index === 1 && { arrivals: [arrival("rear", 60, 15)] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "rear", acceleration_mps2: 0 }] }) }));
  const crashDir = join(parent, "crash");
  const path = await writeCorridorPackage(scene, crashDir);
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  manifest.closed_loop.crash_physics = crashPhysicsBlock();
  writeFileSync(path, JSON.stringify(manifest));
  const crashRun = spawnSync(CLI, [crashDir, "--actions", join(crashDir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 256 << 20 });
  assert.equal(crashRun.status, 0, crashRun.stderr);
  const crashRows = lines(crashRun.stdout);
  crash = { scene: crashRows[0], frames: crashRows.filter(row => row.type === "frame") };
});

const adapt = (frame, scene, extra = {}) => adaptCoreFrame(frame.observation, { scene, events: frame.events, ...extra });
const FINITE = ["yaw_rad", "length_m", "width_m", "speed", "speed_mps", "lateral_offset_m"];

test("v06 an adapted core frame carries every field the driving view reads from a sandbox agent", real, () => {
  const frame = junction.frames.find(item => item.observation.agents.length >= 3 && item.observation.agents.some(agent => agent.wait_reason));
  assert.ok(frame, "the junction run has queued traffic");
  const agents = adapt(frame, junction.scene);
  assert.equal(agents.length, frame.observation.agents.length);
  for (const agent of agents) {
    assert.equal(agent.position_m.length, 3);
    assert.ok(agent.position_m.every(Number.isFinite));
    for (const key of FINITE) assert.ok(Number.isFinite(agent[key]), `${agent.id}.${key}`);
    assert.equal(agent.speed, agent.speed_mps);
    for (const key of ["contact", "waiting", "distracted", "aggressive"]) assert.equal(typeof agent[key], "boolean", key);
    assert.ok("wait_reason" in agent && "maneuver" in agent && "damage" in agent);
    assert.equal(agent.waiting, agent.wait_reason !== null);
  }
  const moving = agents.find(agent => agent.speed > 1);
  assert.ok(moving, "something is moving");
  assert.ok(Math.abs(moving.speed - Math.hypot(...moving.velocity_mps.slice(0, 2))) < 1e-9);
});

test("v06 the driving view accepts an adapted core frame", real, () => {
  const frame = junction.frames.find(item => item.observation.agents.length >= 3);
  const agents = adapt(frame, junction.scene);
  const index = indexDrivingMap(junction.scene.map);
  const focus = drivingFocus(agents, null, null);
  assert.ok(focus && agents.includes(focus), "the focus is one of the adapted cars");
  assert.doesNotThrow(() => drivingPath(index, focus, frame.observation.closed_lane_ids ?? []));
  const camera = new Camera();
  camera.setMode("assist");
  assert.ok(camera.update(900, 600, focus, 1 / 60).every(Number.isFinite));
});

test("v06 wait_reason strings pass through unchanged and an unknown string is kept", real, () => {
  const seen = new Set();
  for (const frame of junction.frames) for (const agent of adapt(frame, junction.scene)) if (agent.wait_reason) seen.add(agent.wait_reason);
  const raw = new Set(junction.frames.flatMap(frame => frame.observation.agents.map(agent => agent.wait_reason)).filter(Boolean));
  assert.deepEqual([...seen].sort(), [...raw].sort());
  // Core strings the screen's WAITS table (sandbox.js) has no code for stay as they are; this list is documentation, T4 adds no UI for them:
  // vehicle_disabled, crosswalk_entry, refuge_full, road_incident, closure, road_failure, rail_crossing, single_lane_yield.
  const unknown = adaptCoreFrame({ agents: [{ id: "x", type: "car", position_m: [0, 0, 0], wait_reason: "some_future_reason", velocity_mps: [0, 0, 0] }] });
  assert.equal(unknown[0].wait_reason, "some_future_reason");
  assert.equal(unknown[0].waiting, true);
  assert.equal(adaptCoreFrame({ agents: [{ id: "y", type: "car", position_m: [0, 0, 0], wait_reason: null }] })[0].wait_reason, null);
});

test("v06 the damage object decodes to the agent damage shape and a missing damage object does not throw", real, () => {
  const settled = crash.frames.at(-1);
  const agents = adapt(settled, crash.scene);
  const lead = agents.find(agent => agent.id === "lead");
  assert.equal(lead.damage.disabled, true);
  assert.ok(lead.damage.crush_m.rear > 0.1, "the rear of the struck car is crushed");
  assert.equal(lead.damage.rear, lead.damage.crush_m.rear, "zone depths are metres, as sandbox.js decodeDamage gives them");
  assert.ok(lead.damage.ratio.rear > 0 && lead.damage.ratio.rear <= 1);
  assert.equal(lead.damage.severity, "severe");
  assert.equal(decodeCoreDamage(undefined), null);
  assert.equal(decodeCoreDamage(null), null);
  assert.doesNotThrow(() => decodeCoreDamage({ disabled: true }));
  assert.deepEqual(decodeCoreDamage({ disabled: true }), { disabled: true });
  const calm = adapt(junction.frames[5], junction.scene);
  assert.ok(calm.every(agent => agent.damage === null));
});

test("v06 a crashed car is a display body: contact, physics state and the vehicle_physics_motion snapshot reach the agent", real, () => {
  const impact = crash.frames.find(frame => frame.events.some(event => event.type === "contact"));
  const hit = adapt(impact, crash.scene);
  assert.equal(hit.filter(agent => agent.contact).map(agent => agent.id).sort().join(), "lead,rear");
  assert.ok(hit.every(agent => !agent.contact || agent.behavior === "collided"));
  const moving = crash.frames.find(frame => frame.events.some(event => event.type === "vehicle_physics_motion") && frame.observation.tick > impact.observation.tick);
  const bodies = adapt(moving, crash.scene).filter(agent => agent.physics_state === "moving");
  assert.ok(bodies.length >= 1 && bodies.every(agent => agentState(agent) === "physics" || agentState(agent) === "collided"));
  // A row that lacks its pose takes it from the frame's vehicle_physics_motion event.
  const event = moving.events.find(item => item.type === "vehicle_physics_motion");
  const bare = adaptCoreFrame({ agents: [{ id: event.agent_id, type: "car", valid: true }] }, { events: [event] })[0];
  assert.deepEqual(bare.position_m, event.position_m);
  assert.equal(bare.physics_state, "moving");
  assert.ok(Math.abs(bare.speed - Math.hypot(event.velocity_mps[0], event.velocity_mps[1])) < 1e-9);
  assert.equal(agentState(adapt(crash.frames.at(-1), crash.scene)[0]), "collided");
});

test("v06 a rider row is its own pedestrian agent, lying at rest, and flags the motorcycle it left", () => {
  const frame = { agents: [{ id: "bike", type: "motorcycle", position_m: [0, 0, 0] }, { id: "bike2", type: "motorcycle", position_m: [5, 0, 0] }] };
  const rider = { id: "bike-rider", type: "pedestrian", source_vehicle_id: "bike", rider_role: "operator", outcome: "thrown_over",
    phase: "sliding", physics_state: "moving", position_m: [3, 0.5, 0], velocity_mps: [3, 0, 0], yaw_rad: 0, pitch_rad: 0, roll_rad: 0.2, airtime_s: 0.4 };
  const [bike, other, sliding] = adaptCoreFrame(frame, { riders: [rider] });
  assert.equal(bike.rider_separated, true);
  assert.equal(other.rider_separated, undefined);
  assert.equal(sliding.id, "bike-rider");
  assert.equal(sliding.rider_outcome, "thrown_over");
  assert.equal(sliding.source_vehicle_id, "bike");
  assert.equal(sliding.body_bounds_m, undefined);
  assert.equal(sliding.speed, 3);
  const [, , lying] = adaptCoreFrame(frame, { riders: [{ ...rider, phase: "rest", physics_state: "settled", velocity_mps: [0, 0, 0] }] });
  assert.equal(lying.body_bounds_m, LYING_BOUNDS);
  const plain = adaptCoreFrame(frame);
  assert.equal(plain.length, 2);
  assert.ok(plain.every(agent => agent.body_bounds_m === undefined && agent.rider_separated === undefined));
});

test("v06 a ragdoll row rides along on the pedestrian it belongs to", () => {
  const ragdoll = { id: "person", physics_state: "settled", points_m: [[0, 0, 0], [0, 0, 0.5], [0, 0, 0.9], [0, 0, 1.4], [0, 0, 1.6]] };
  const [person, other] = adaptCoreFrame({ agents: [{ id: "person", type: "pedestrian", position_m: [1, 1, 0] }, { id: "car", type: "car", position_m: [0, 0, 0] }] },
    { ragdolls: [ragdoll, { nothing: true }] });
  assert.equal(person.ragdoll, ragdoll);
  assert.equal(other.ragdoll, undefined);
});

test("v06 unknown optional rows, fields and a missing observation do not throw", () => {
  assert.deepEqual(adaptCoreFrame(undefined), []);
  assert.deepEqual(adaptCoreFrame({}), []);
  const [agent] = adaptCoreFrame({ agents: [null, { id: "a", type: "car", position_m: [1, 2, 3], extra_unknown: { deep: 1 } }] },
    { riders: "nonsense", ragdolls: [{ nothing: true }], events: [null, { type: "contact" }, { type: "mystery" }] });
  assert.equal(agent.extra_unknown.deep, 1);
  assert.equal(agent.speed, 0);
});

test("v06 the adapter does not mutate the frame it is given", real, () => {
  const frame = crash.frames.at(-1);
  const before = JSON.stringify(frame);
  adapt(frame, crash.scene);
  assert.equal(JSON.stringify(frame), before);
});
