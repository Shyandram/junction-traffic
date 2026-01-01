import assert from "node:assert/strict";
import test from "node:test";

import * as corridor from "./corridor-world.mjs";

const CAR = corridor.corridorVehicleSpacing("car");
const CAR_HALF_M = CAR.length_m / 2;

const { CorridorWorld } = corridor;

function scenario() {
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "migration", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 100, closed_loop: { model: "lane-following-v1", external_flow: true },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: [
        { id: "in", centerline_m: [[0, 0, 0], [30, 0, 0]], successors: ["out"], allowed_types: ["car", "motorcycle"] },
        { id: "out", centerline_m: [[30, 0, 0], [30, 40, 0]], successors: [], allowed_types: ["car", "motorcycle"] },
      ],
      movements: [], stop_lines: [], signal_groups: [],
    },
    arrivals: [],
    closures: [{ lane_id: "in", tick: 5, until_tick: 13 }],
  };
}

function arrival(id, tick = 1, type = "car") {
  return { id, type, tick, desired_mps: 7, start_lane_id: "in" };
}

function state() {
  return {
    tick: 12, start_lane_id: "in", end_lane_id: "out",
    active: [
      { id: "follower", type: "car", tick: 2, desired_mps: 7, lane_id: "in", s_m: 12.5, speed_mps: 0, wait_reason: "queue" },
      { id: "leader", type: "motorcycle", tick: 1, desired_mps: 8, lane_id: "out", s_m: 0.9, speed_mps: 2, wait_reason: null },
    ],
    pending: [arrival("queued-car", 7), arrival("queued-bike", 8, "motorcycle")],
  };
}

test("restores physical positions and wait state in active order", () => {
  const world = new CorridorWorld();
  const { start_lane_id, end_lane_id, ...expected } = state();
  const observation = world.restoreFlow(scenario(), { start_lane_id, end_lane_id, ...expected });

  assert.deepEqual(observation.closed_lane_ids, ["in"]);
  assert.deepEqual(observation.agents.map(agent => agent.position_m), [[12.5, 0, 0], [30, 0.9, 0]]);
  assert.deepEqual(observation.agents.map(agent => agent.velocity_mps), [[0, 0, 0], [0, 2, 0]]);
  assert.deepEqual(world.checkpointFlow(), expected);
});

test("continues the entrance FIFO with new arrivals after restoring", () => {
  const world = new CorridorWorld();
  world.restoreFlow(scenario(), state());
  assert.throws(() => world.step({ arrivals: [{ ...arrival("follower", 13), end_lane_id: "out" }] }), /duplicate/i);
  assert.throws(() => world.step({ arrivals: [{ ...arrival("queued-car", 13), end_lane_id: "out" }] }), /duplicate/i);
  const result = world.step({ arrivals: [{ ...arrival("new", 13), end_lane_id: "out" }], receiving_slots: 0 });

  assert.equal(result.observation.tick, 13);
  assert.deepEqual(result.events.filter(event => event.type === "spawn").map(event => event.agent_id), ["queued-car"]);
  assert.deepEqual(world.checkpointFlow().pending, [arrival("queued-bike", 8, "motorcycle"), arrival("new", 13)]);
  assert.deepEqual(result.observation.pending, { car: 1, motorcycle: 1 });
});

test("restores pending vehicle origins independently of the active route start", () => {
  const world = new CorridorWorld();
  const flow = state();
  flow.tick = 10;
  flow.active = [];
  flow.pending[1].start_lane_id = "out";
  world.restoreFlow(scenario(), flow);

  const result = world.step({ receiving_slots: 0 });
  assert.deepEqual(result.observation.agents.map(agent => [agent.id, agent.lane_id, agent.request_tick]), [["queued-bike", "out", 8]]);
  assert.deepEqual(world.checkpointFlow().pending, [arrival("queued-car", 7)]);
});

test("a pending external arrival keeps its boundary position through migration", () => {
  const scene = scenario();
  const world = new CorridorWorld();
  world.reset(scene);
  for (let tick = 1; tick < 5; tick++) world.step();
  const queued = { ...arrival("queued", 5), entry_front_s_m: 9, entry_speed_mps: 2 };
  world.step({ arrivals: [{ ...queued, end_lane_id: "out" }] });
  const checkpoint = world.checkpointFlow();
  assert.deepEqual(checkpoint.pending, [queued]);
  const restored = new CorridorWorld();
  restored.restoreFlow(scene, { ...checkpoint, start_lane_id: "in", end_lane_id: "out" });
  let result;
  for (let tick = 6; tick <= 13; tick++) result = restored.step();
  assert.equal(result.observation.agents[0].s_m, 9 - CAR_HALF_M); // front at its 9 m entry position
  assert.deepEqual(result.observation.agents[0].velocity_mps, [0, 0, 0]);
});

// T2 (G27 1b Task 7C, ruling 1b-Y and brief resolution 3): in "off" a restored overlap is not a validation error. The restore publishes it as one exogenous contact
// (source "restore", the footprint overlap the checkpoint already contains) on the next step; a duplicate id and an invalid footprint still throw. The pre-g27 original is kept.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`rejects overlapping and invalid state atomically${suffix}`, () => {
  const pinned = () => {
    const scene = scenario();
    scene.manifest.closed_loop.behaviour_legacy = legacy;
    return scene;
  };
  const world = new CorridorWorld();
  const overlap = state();
  overlap.active[0].s_m = 29;
  if (legacy === "pre-g27") assert.throws(() => world.restoreFlow(pinned(), overlap), /overlap/i);
  else {
    assert.equal(world.restoreFlow(pinned(), overlap).tick, 12);
    const contacts = world.step({ arrivals: [] }).events.filter(event => event.type === "vehicle_contact");
    assert.equal(contacts.length, 1);
    const round = value => Number(value.toFixed(9)); // the contact geometry is a sum of metres: compare to 1e-9 m
    const { contact_point_m, lane_ranges, ...identity } = contacts[0];
    assert.deepEqual(contact_point_m.map(round), [30, 1.315, 0]);
    assert.deepEqual(lane_ranges.map(range => ({ ...range, from_s_m: round(range.from_s_m), to_s_m: round(range.to_s_m) })),
      [{ lane_id: "in", from_s_m: 26.685, to_s_m: 30 }, { lane_id: "out", from_s_m: 0, to_s_m: 1.8 }]);
    assert.deepEqual(identity, {
      type: "vehicle_contact", incident_id: "contact:migration:follower|leader@12", vehicle_ids: ["follower", "leader"], follower_id: "follower", leader_id: "leader",
      onset: "exogenous", source: "restore", decision_tick: 12, tick: 13 });
  }

  const duplicate = state();
  duplicate.pending[1].id = duplicate.active[0].id;
  assert.throws(() => world.restoreFlow(pinned(), duplicate), /duplicate/i);

  const invalid = state();
  invalid.active[0].s_m = 0;
  assert.throws(() => world.restoreFlow(pinned(), invalid), /position|footprint/i);

  assert.equal(world.restoreFlow(pinned(), state()).tick, 12);
});

test("checkpoints state from a running external corridor", () => {
  const world = new CorridorWorld();
  world.reset(scenario());
  world.step({ arrivals: ["first", "second", "third"].map(id => ({ ...arrival(id), end_lane_id: "out" })), receiving_slots: 0 });
  const checkpoint = world.checkpointFlow();
  assert.deepEqual(checkpoint, {
    tick: 1,
    active: [{ id: "first", type: "car", tick: 1, desired_mps: 7, lane_id: "in", s_m: CAR_HALF_M, speed_mps: 0, wait_reason: null }],
    pending: [arrival("second"), arrival("third")],
  });
  const restored = new CorridorWorld();
  restored.restoreFlow(scenario(), { start_lane_id: "in", end_lane_id: "out", ...checkpoint });
  assert.deepEqual(restored.step({ receiving_slots: 0 }), world.step({ receiving_slots: 0 }));
});

test("retains network request times while admission uses the local tick", () => {
  const world = new CorridorWorld();
  world.reset(scenario());
  world.step();
  world.step();
  const first = { ...arrival("leader", 3), original_request_tick: 1, end_lane_id: "out", entry_speed_mps: 1.5 };
  const queued = { ...arrival("queued", 3), original_request_tick: 2, end_lane_id: "out" };
  for (const invalid of [0, 4, 1.5, null]) {
    assert.throws(() => world.step({ arrivals: [{ ...first, original_request_tick: invalid }] }), /original.*tick/i);
  }
  const result = world.step({ arrivals: [first, queued], receiving_slots: 0 });
  assert.equal(result.observation.agents[0].velocity_mps[0], 1.5);
  assert.equal(result.observation.agents[0].request_tick, 1);
  assert.equal(result.events.find(event => event.type === "spawn").request_tick, 1);

  const checkpoint = world.checkpointFlow();
  assert.deepEqual(checkpoint, {
    tick: 3,
    active: [{ id: "leader", type: "car", tick: 3, desired_mps: 7, original_request_tick: 1,
      lane_id: "in", s_m: CAR_HALF_M, speed_mps: 1.5, wait_reason: null }],
    pending: [{ ...arrival("queued", 3), original_request_tick: 2 }],
  });
  const restored = new CorridorWorld();
  const observation = restored.restoreFlow(scenario(), { start_lane_id: "in", end_lane_id: "out", ...checkpoint });
  assert.equal(observation.agents[0].request_tick, 1);
  assert.deepEqual(restored.checkpointFlow(), checkpoint);

  for (let tick = 4; tick <= 100; tick++) {
    const next = restored.step({ receiving_slots: 0 });
    const spawn = next.events.find(event => event.type === "spawn" && event.agent_id === "queued");
    if (!spawn) continue;
    assert.equal(spawn.request_tick, 2);
    assert.equal(next.observation.agents.find(agent => agent.id === "queued").request_tick, 2);
    return;
  }
  assert.fail("The restored queued request never entered");
});

test("limits migration to external-flow corridors with empty static demand", () => {
  const scene = scenario();
  scene.arrivals.push({ ...arrival("static"), end_lane_id: "out" });
  const world = new CorridorWorld();
  world.reset(scene);
  assert.throws(() => world.checkpointFlow(), /migration/i);
  assert.throws(() => new CorridorWorld().restoreFlow(scene, state()), /migration/i);
  scene.arrivals = [];
  scene.manifest.closed_loop.external_flow = false;
  assert.throws(() => new CorridorWorld().restoreFlow(scene, state()), /migration/i);
});

test("uses the physical vehicle dimensions and gap for corridor spacing", () => {
  // Length is the body (corridorVehicleFootprint, from the library variant); the gap is the calibrated legacy value.
  for (const [type, gap_m] of [["car", 1.7], ["motorcycle", 0.7]]) {
    assert.deepEqual(corridor.corridorVehicleSpacing(type), { length_m: corridor.corridorVehicleFootprint(type).length_m, gap_m });
  }
});
