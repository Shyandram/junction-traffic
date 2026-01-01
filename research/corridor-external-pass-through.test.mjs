// AV P2 dependency D1 (plan 2026-11-27-av-port-p2, Task 0 / ruling P2-R1): a migrating external-flow corridor, which is
// the hybrid world's inner micro world, accepts speed_caps, lane_change_requests and physics with the synchronous
// boundary's row format and validation; flow checkpoints refuse physical actors (inventory C-150).
import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld, corridorVehicleBraking } from "./corridor-world.mjs";
import { createExplorationTrial } from "./exploration-corridor.mjs";
import { selectWindow, windowScenario } from "./exploration-window.mjs";

const trial = createExplorationTrial();
const window = selectWindow(trial, trial.manifest.generation.micro_indexes[0]);
const dt = trial.manifest.step_ns / 1e9;

function arrival(id, tick, type = "car", desired_mps = 13) {
  return { id, type, tick, start_lane_id: window.route.start, end_lane_id: window.route.end, desired_mps };
}

// Synthetic demand (test fixture, not a model value): one vehicle every 37 ticks, alternating car and motorcycle.
function arrivalsAt(tick) {
  if (tick % 37 !== 1) return [];
  const index = (tick - 1) / 37;
  return [arrival(`v${index}`, tick, index % 2 ? "motorcycle" : "car", 12 + index % 3)];
}

function flowActions(tick) {
  return { arrivals: arrivalsAt(tick), receiving_slots: 1 };
}

function migratingWorld() {
  const world = new CorridorWorld();
  world.reset(windowScenario(trial, window));
  return world;
}

function speedOf(frame, id) {
  return frame.applied_actions[id].speed_mps;
}

test("a migrating external-flow world applies speed_caps like synchronous mode", () => {
  const world = migratingWorld();
  const capTick = 60;
  const cap = 5; // test fixture, not a model value
  const braking = corridorVehicleBraking("car");
  let previous;
  let reached = false;
  let capped = 0;
  for (let tick = 1; tick <= 200; tick++) {
    const actions = flowActions(tick);
    if (tick >= capTick) actions.speed_caps = [{ agent_id: "v0", max_speed_mps: cap }];
    const frame = world.step(actions);
    if (tick === capTick - 1) {
      previous = speedOf(frame, "v0");
      assert.ok(previous > cap + 1, `v0 must be above the cap before it applies (${previous})`);
    }
    if (tick < capTick) continue;
    const applied = frame.applied_actions.v0;
    assert.ok(applied, `v0 is active at tick ${tick}`);
    assert.equal(applied.requested_speed_cap_mps, cap);
    const speed = applied.speed_mps;
    assert.ok(speed <= previous, `speed is non-increasing at tick ${tick}: ${previous} -> ${speed}`);
    assert.ok(previous - speed <= braking * dt + 1e-9, `drop is braking-limited at tick ${tick}: ${previous - speed}`);
    if (reached) assert.ok(speed <= cap + 1e-9, `speed stays at or below the cap at tick ${tick}: ${speed}`);
    if (speed <= cap + 1e-9) reached = true;
    previous = speed;
    capped++;
  }
  assert.ok(reached, "the capped vehicle reaches the cap");
  assert.ok(capped > 0);
});

test("empty pass-through keys leave frames bit-identical", () => {
  const plain = migratingWorld();
  const empty = migratingWorld();
  const physics = migratingWorld();
  let maxAgents = 0;
  for (let tick = 1; tick <= 600; tick++) {
    const expected = plain.step(flowActions(tick));
    assert.deepEqual(empty.step({ ...flowActions(tick), speed_caps: [], lane_change_requests: [] }), expected, `tick ${tick}`);
    assert.deepEqual(physics.step({ ...flowActions(tick), physics: {} }), expected, `physics {} at tick ${tick}`);
    maxAgents = Math.max(maxAgents, expected.observation.agents.length);
  }
  assert.ok(maxAgents >= 3, `the trace is not vacuous (${maxAgents} agents at most)`);
  assert.equal(physics.hasPhysicalActors(), false);
  const exact = plain.checkpointExactFlow();
  const flow = plain.checkpointFlow();
  assert.ok(exact.active.length > 0);
  for (const world of [empty, physics]) {
    assert.deepEqual(world.checkpointExactFlow(), exact);
    assert.deepEqual(world.checkpointFlow(), flow);
  }
});

test("an invalid pass-through row throws and leaves the world unchanged", () => {
  const world = migratingWorld();
  const twin = migratingWorld();
  const start = 80;
  for (let tick = 1; tick < start; tick++) {
    world.step(flowActions(tick));
    twin.step(flowActions(tick));
  }
  const invalid = [
    [[{ agent_id: "ghost", max_speed_mps: 5 }], "Speed cap requires an active traffic vehicle: ghost"],
    [[{ agent_id: "v0", max_speed_mps: 5 }, { agent_id: "v0", max_speed_mps: 6 }], "Invalid or duplicate speed cap"],
    [[{ agent_id: "v0", max_speed_mps: -1 }], "Invalid or duplicate speed cap"],
  ];
  // Every attempt carries a fresh arrival, so a partial commit would show in the reserved IDs or the queue.
  for (const [offset, [rows, message]] of invalid.entries()) {
    const tick = start + offset;
    const actions = { arrivals: [arrival(`late${tick}`, tick)], receiving_slots: 1 };
    assert.throws(() => world.step({ ...actions, speed_caps: rows }), error =>
      /Invalid or duplicate speed cap|requires an active traffic vehicle/.test(error.message) && error.message === message);
    assert.deepEqual(world.step(actions), twin.step(actions), `next valid step after invalid row set ${offset}`);
  }
  assert.deepEqual(world.checkpointExactFlow(), twin.checkpointExactFlow());
});

test("external-flow worlds without migration support still reject speed_caps", () => {
  // A scenario-owned arrival disables migration (supportsMigration requires !requests.length).
  const world = new CorridorWorld();
  world.reset({ ...windowScenario(trial, window), arrivals: [arrival("seeded", 1)] });
  assert.throws(() => world.checkpointFlow(), /does not support flow migration/);
  for (const extra of [{ speed_caps: [] }, { speed_caps: [{ agent_id: "seeded", max_speed_mps: 5 }] },
    { lane_change_requests: [] }, { physics: {} }]) {
    assert.throws(() => world.step({ arrivals: [], ...extra }), { message: "Invalid external flow actions" });
  }
});

test("a lane-change request on a migrating world is reported deferred unavailable_zone", () => {
  // Structural: checks the deferred report only. Migrating worlds have no lane-change zones (plan D1a note).
  const world = migratingWorld();
  for (let tick = 1; tick < 30; tick++) world.step(flowActions(tick));
  assert.throws(() => world.step({ ...flowActions(30), lane_change_requests: [{ agent_id: "ghost", zone_id: "zone" }] }),
    /Lane-change request requires an active vehicle/);
  assert.throws(() => world.step({ ...flowActions(30), lane_change_requests: [{ agent_id: "v0", zone_id: "zone" },
    { agent_id: "v0", zone_id: "other" }] }), /Invalid or duplicate lane-change request/);
  const frame = world.step({ ...flowActions(30), lane_change_requests: [{ agent_id: "v0", zone_id: "zone" }] });
  assert.deepEqual(frame.applied_actions.v0.lane_change_request, { zone_id: "zone", status: "deferred", reason: "unavailable_zone" });
});

test("flow checkpoints refuse physical actors", () => {
  const world = migratingWorld();
  const empty = migratingWorld();
  let frame;
  for (let tick = 1; tick < 50; tick++) {
    frame = world.step(flowActions(tick));
    // Ruling T0-R3: physics {} is accepted and trace-identical to an absent key.
    assert.deepEqual(empty.step({ ...flowActions(tick), physics: {} }), frame, `physics {} at tick ${tick}`);
  }
  assert.equal(empty.hasPhysicalActors(), false);
  assert.deepEqual(empty.checkpointExactFlow(), world.checkpointExactFlow());
  assert.equal(world.hasPhysicalActors(), false);
  world.checkpointFlow();
  world.checkpointExactFlow();
  const pose = frame.observation.agents.find(agent => agent.id === "v0");
  assert.ok(pose, "v0 is active before the physics row");
  const settled = world.step({ ...flowActions(50),
    physics: { disabled: [{ agent_id: "v0", position_m: pose.position_m, yaw_rad: pose.yaw_rad }] } });
  assert.equal(settled.observation.agents.find(agent => agent.id === "v0").physics_state, "settled");
  assert.equal(world.hasPhysicalActors(), true);
  assert.throws(() => world.checkpointFlow(), { message: "Corridor flow checkpoint requires no physical actors" });
  assert.throws(() => world.checkpointExactFlow(), { message: "Corridor flow checkpoint requires no physical actors" });
  world.step({ ...flowActions(51), physics: { cleared: ["v0"] } });
  assert.equal(world.hasPhysicalActors(), false);
  assert.ok(world.checkpointFlow().active.length > 0);
  world.checkpointExactFlow();
});

test("external-flow physics accepts only obstacle sub-keys and an invalid physics row leaves the tick unchanged", () => {
  // Ruling T0-R4: disabled, moving, objects, cleared and cleared_objects only; everything else is AV P3 / D2.
  const world = migratingWorld();
  const twin = migratingWorld();
  const start = 60;
  let frame;
  for (let tick = 1; tick < start; tick++) {
    frame = world.step(flowActions(tick));
    twin.step(flowActions(tick));
  }
  const pose = frame.observation.agents.find(agent => agent.id === "v0");
  const rejected = { returned: [], road_incidents: [], cleared_road_incidents: [], surface_patches: [], cleared_surface_patches: [],
    contacts: [], sustained_contacts: [], vehicle_faults: [], contact_time_basis: "prior-step", pedestrians: [],
    cleared_pedestrians: [], returned_pedestrians: [], unknown_key: [] };
  let tick = start;
  for (const [key, value] of Object.entries(rejected)) {
    const actions = { arrivals: [arrival(`late${tick}`, tick)], receiving_slots: 1 };
    assert.throws(() => world.step({ ...actions, physics: { [key]: value } }), /AV P3 \/ D2/, key);
    assert.deepEqual(world.step(actions), twin.step(actions), `next valid step after physics.${key}`);
    tick++;
  }
  // An accepted sub-key with an invalid row is atomic too.
  const actions = { arrivals: [arrival(`late${tick}`, tick)], receiving_slots: 1 };
  assert.throws(() => world.step({ ...actions, physics: { disabled: [{ agent_id: "ghost", position_m: pose.position_m, yaw_rad: 0 }] } }));
  assert.deepEqual(world.step(actions), twin.step(actions), "next valid step after an invalid disabled row");
  assert.equal(world.hasPhysicalActors(), false);
  assert.deepEqual(world.checkpointExactFlow(), twin.checkpointExactFlow());
});
