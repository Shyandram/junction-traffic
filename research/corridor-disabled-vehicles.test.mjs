import assert from "node:assert/strict";
import test from "node:test";

import { createDisabledVehicleDemoScene as scene, demoArrival as arrival, DEMO_CLEAR_TICK as clearTick,
  DEMO_SETTLED as settled, DEMO_CONTACT as contact } from "./corridor-disabled-vehicle-demo.mjs";
import { CorridorWorld, corridorVehicleProfile } from "./corridor-world.mjs";

test("external sustained contacts retain their interval without becoming impacts", () => {
  const world = new CorridorWorld();
  world.reset(scene());
  world.step({ target_tick: 1, arrivals: [arrival("wreck", "ground", 50)] });
  const sustained = { agent_ids: ["wreck", "wall"], position_m: [50, 0, 0],
    dissipated_energy_j: 12, impulse_magnitude_ns: 19 };
  for (const rows of [[{ ...sustained, dissipated_energy_j: -1 }],
    [{ ...sustained, agent_ids: ["unknown-a", "unknown-b"] }],
    [sustained, { ...sustained, agent_ids: ["wall", "wreck"] }]]) {
    assert.throws(() => world.step({ target_tick: 2, physics: { sustained_contacts: rows } }), /physics|sustained/i);
  }
  const frame = world.step({ target_tick: 2, physics: { contact_time_basis: "target-step", sustained_contacts: [sustained] } });
  assert(!frame.events.some(event => event.type === "contact"));
  const { tick, decision_tick, ...event } = frame.events.find(row => row.type === "contact_sustained");
  assert.deepEqual([tick, decision_tick], [2, 1]);
  assert.deepEqual(event, { ...sustained, type: "contact_sustained", source: "external_physics",
    start_time_ns: 100_000_000, end_time_ns: 200_000_000 });
  const prior = world.step({ target_tick: 3, physics: { sustained_contacts: [sustained] } });
  assert.equal(prior.events.find(row => row.type === "contact_sustained").end_time_ns, 200_000_000);
});

test("a settled external vehicle keeps its ID, blocks adjacent lanes at its elevation, and can be cleared", () => {
  const world = new CorridorWorld();
  world.reset(scene());
  world.step({ target_tick: 1, arrivals: [arrival("wreck", "ground", 50), ...["ground", "next", "deck", "slope"].map(id => arrival(id, id))] });
  for (const physics of [
    { disabled: [settled], cleared: ["unknown"] },
    { disabled: [{ ...settled, position_m: [2.25, 0, 8] }] },
    { disabled: [settled], contacts: [{ ...contact, contact_time_ns: 100_000_001 }] },
  ]) assert.throws(() => world.step({ target_tick: 2, physics }), /physics|overlap|contact|clear/i);
  const stopped = world.step({ target_tick: 2, physics: { disabled: [settled], contacts: [contact] } });
  const actor = stopped.observation.agents.find(row => row.id === "wreck");
  assert.deepEqual(actor.position_m, settled.position_m);
  assert.deepEqual(actor.velocity_mps, [0, 0, 0]);
  assert.deepEqual(actor.damage, settled.damage);
  assert.equal(stopped.applied_actions.wreck, undefined);
  assert.deepEqual(stopped.events.find(row => row.type === "vehicle_disabled").blocked_lane_ids, ["ground", "next"]);
  assert.equal(stopped.events.find(row => row.type === "contact").contact_time_ns, contact.contact_time_ns);
  assert(stopped.observation.range_measurements[0].points.length);
  stopped.events.find(row => row.type === "vehicle_disabled").position_m[0] = 999;
  const waiters = new Set(), done = new Map();
  for (let tick = 3; tick <= 500; tick++) {
    const command = { target_tick: tick, ...(tick === clearTick && { physics: { cleared: ["wreck"] } }) };
    const frame = world.step(command);
    for (const row of frame.observation.agents) if (row.wait_reason === "disabled_vehicle") waiters.add(row.id);
    for (const row of frame.boundary.exited) done.set(row.id, tick);
    if (tick < clearTick) assert.deepEqual(frame.observation.agents.find(row => row.id === "wreck")?.position_m, settled.position_m);
    if (tick === clearTick) {
      assert(frame.events.some(row => row.type === "vehicle_cleared" && row.agent_id === "wreck"));
      assert.deepEqual(frame.boundary.removed, [{ id: "wreck", tick: clearTick, reason: "disabled_vehicle_cleared" }]);
      assert(!frame.observation.agents.some(row => row.id === "wreck"));
    }
  }
  assert.deepEqual([...waiters].sort(), ["ground", "next"]);
  assert(done.get("ground") > clearTick && done.get("next") > clearTick);
  assert(done.get("deck") < clearTick && done.get("slope") < clearTick);
});

test("a pedestrian waits at a new stationary wreck then continues after clearance", () => {
  const model = scene();
  model.map.crosswalks = [{ id: "walk", path_m: [[48, -4, 0], [48, 6, 0]], conflict_movement_ids: [] }];
  model.pedestrians = [{ id: "ped", crosswalk_id: "walk", tick: 3, speed_mps: 1 }];
  const world = new CorridorWorld();
  world.reset(model);
  world.step({ target_tick: 1, arrivals: [arrival("wreck", "ground", 50)] });
  world.step({ target_tick: 2, physics: { disabled: [settled] } });
  let waited, departed;
  for (let tick = 3; tick <= 200; tick++) {
    const frame = world.step({ target_tick: tick, ...(tick === 80 && { physics: { cleared: ["wreck"] } }) });
    if (frame.observation.agents.find(row => row.id === "ped")?.wait_reason === "roadside_stop") waited = tick;
    if (frame.events.some(row => row.type === "despawn" && row.agent_id === "ped")) departed = tick;
  }
  assert.equal(waited, 79);
  assert(departed > 80);
});

test("a wreck in the far end of a movement leaves an already occupied crossing band usable", () => {
  const model = scene();
  const lane = (id, first, last, successors = []) => ({ id, centerline_m: [[first, 0, 0], [last, 0, 0]],
    width_m: 3.5, successors, allowed_types: ["car"] });
  model.map.lanes.push(lane("in", 0, 25, ["out"]), lane("out", 45, 120));
  model.map.movements = [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: [[25, 0, 0], [45, 0, 0]] }];
  model.map.crosswalks = [{ id: "walk", path_m: [[28, -4, 0], [28, 4, 0]], conflict_movement_ids: ["through"],
    conflict_bands: [{ movement_id: "through", start_s_m: 3, end_s_m: 5 }] }];
  model.pedestrians = [{ id: "ped", crosswalk_id: "walk", tick: 1, speed_mps: 1 }];
  const world = new CorridorWorld();
  world.reset(model);
  world.step({ target_tick: 1, arrivals: [arrival("wreck", "next")] });
  let frame;
  for (let tick = 2; tick <= 90; tick++) {
    frame = world.step({ target_tick: tick, ...(tick === 42 && { physics: { disabled: [{ ...settled, position_m: [42, 0, 0], yaw_rad: 0 }] } }) });
    if (frame.events.some(row => row.type === "despawn" && row.agent_id === "ped")) break;
  }
  assert.equal(frame.observation.tick, 81);
  assert(frame.observation.agents.some(row => row.id === "wreck"));
});

test("the rolled physical body can reach a neighboring lane without moving its reference location", () => {
  for (const [roll_rad, blocked] of [[0, ["next"]], [Math.PI / 2, ["ground", "next"]]]) {
    const world = new CorridorWorld();
    world.reset(scene());
    world.step({ target_tick: 1, arrivals: [arrival("wreck", "next", 50)] });
    const position_m = [48, 2.8, 0];
    const frame = world.step({ target_tick: 2, physics: { disabled: [{ ...settled, position_m, yaw_rad: 0, roll_rad }] } });
    const actor = frame.observation.agents[0];
    assert.deepEqual(actor.position_m, position_m);
    assert.equal(actor.roll_rad, roll_rad);
    assert.deepEqual(actor.blocked_lane_ids, blocked);
  }
});

test("physics owns a moving vehicle across contacts, then settles and clears the same ID", () => {
  const world = new CorridorWorld();
  const model = scene();
  // Mounted at the wreck's centre height, so the line of sight is level and the radial speed is the 3 m/s along x
  // (1.5 m is the range sensors' body height when the profile has none).
  const centreHeight = (corridorVehicleProfile("car").height ?? 1.5) / 2;
  model.range_sensors.sensors[0] = { id: "slide-radar", type: "radar",
    position_m: [31, 3.5, centreHeight], yaw_rad: 0, period_ticks: 1, range_m: 30 };
  world.reset(model);
  world.step({ target_tick: 1, arrivals: [arrival("wreck", "ground", 50)] });
  const motion = { agent_id: "wreck", position_m: [49, 3.5, 0], velocity_mps: [3, 1, 0], yaw_rad: 0, damage: settled.damage };
  const frame = world.step({ target_tick: 2, physics: {
    moving: [motion], contact_time_basis: "target-step", contacts: [{ ...contact, contact_time_ns: 140_000_000 }],
  } });
  const actor = frame.observation.agents[0];
  assert.equal(actor.physics_state, "moving");
  assert.deepEqual(actor.position_m, motion.position_m);
  assert.deepEqual(actor.velocity_mps, motion.velocity_mps);
  assert.deepEqual(actor.blocked_lane_ids, ["next"]);
  assert.deepEqual(frame.events.find(row => row.type === "vehicle_physics_motion").swept_blocked_lane_ids, ["ground", "next"]);
  assert.equal(frame.events.find(row => row.type === "contact").contact_time_ns, 140_000_000);
  assert.equal(frame.applied_actions.wreck, undefined);
  assert.equal(frame.observation.range_measurements[0].detections[0].radial_speed_mps, 3);

  const request = arrival("following", "ground");
  assert.throws(() => world.step({ target_tick: 3, arrivals: [request] }), /moving.*wreck/i);
  assert.throws(() => world.step({ target_tick: 3, arrivals: [request], physics: { moving: [motion, motion] } }), /physics/i);
  const updated = world.step({ target_tick: 3, arrivals: [request], physics: {
    moving: [{ ...motion, position_m: [50, 3.5, 0], damage: undefined }],
    contact_time_basis: "target-step", contacts: [{ ...contact, agent_ids: ["wreck", "post"], contact_time_ns: 230_000_000 }],
  } });
  assert.deepEqual(updated.observation.agents.find(row => row.id === "wreck").damage, settled.damage);
  assert.deepEqual(updated.boundary.requested, [{ id: "following", status: "entered" }]);
  assert.equal(updated.events.find(row => row.type === "contact").contact_time_ns, 230_000_000);

  const stopped = world.step({ target_tick: 4, physics: { disabled: [{ agent_id: "wreck", position_m: [51, 3.5, 0], yaw_rad: 0 }] } });
  assert.equal(stopped.observation.agents.find(row => row.id === "wreck").physics_state, "settled");
  assert.deepEqual(stopped.observation.agents.find(row => row.id === "wreck").velocity_mps, [0, 0, 0]);
  const removed = world.step({ target_tick: 5, physics: { cleared: ["wreck"] } });
  assert.deepEqual(removed.boundary.removed, [{ id: "wreck", tick: 5, reason: "disabled_vehicle_cleared" }]);
  assert(!removed.observation.agents.some(row => row.id === "wreck"));
});

test("spatial occupancy includes a swept intermediate lane and excludes the separated deck", () => {
  const world = new CorridorWorld();
  const model = scene();
  model.map.lanes.push({ ...model.map.lanes[0], id: "near", centerline_m: [[0, -3.5, 0], [160, -3.5, 0]] });
  world.reset(model);
  world.step({ target_tick: 1, arrivals: [arrival("wreck", "near", 10), arrival("follower", "ground"), arrival("elevated", "deck")] });
  const frame = world.step({ target_tick: 2, physics: { moving: [
    { agent_id: "wreck", position_m: [7.75, 3.5, 0], velocity_mps: [0, 10, 0], yaw_rad: 0 },
  ] } });
  assert.deepEqual(frame.events.find(row => row.type === "vehicle_physics_motion").swept_blocked_lane_ids, ["ground", "next", "near"]);
  assert(frame.applied_actions.follower.speed_mps < frame.applied_actions.elevated.speed_mps);
  const cleared = world.step({ target_tick: 3, physics: { cleared: ["wreck"] } });
  assert(!cleared.observation.agents.some(row => row.id === "wreck"));
});
