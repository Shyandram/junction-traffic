import assert from "node:assert/strict";
import test from "node:test";

import { compareDetachedWheel } from "./corridor-detached-wheel-demo.mjs";
import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { renderSceneSvg } from "./view-scene.mjs";
import { sceneMessage } from "./world-stream.mjs";

const tire = { id: "loose-wheel", kind: "detached_component", physics_state: "moving", position_m: [14, 3.5, 0],
  velocity_mps: [0, -4, 0], yaw_rad: 0, length_m: 0.7, width_m: 0.25, height_m: 0.7, mass_kg: 18,
  source_agent_id: "damaged", source_component_id: "rear-wheel" };
const parent = { agent_id: "damaged", position_m: [27, 3.5, 0], yaw_rad: 0,
  damage: { disabled: true, components: [{ id: "rear-wheel", kind: "wheel", state: "detached" }] } };

function setup(legacy) {
  const scene = createDisabledVehicleDemoScene();
  if (legacy) scene.manifest.closed_loop.behaviour_legacy = legacy;
  scene.range_sensors.sensors = [
    { id: "road", type: "lidar", position_m: [5, 3.5, 0.35], yaw_rad: 0, period_ticks: 1, range_m: 25, azimuths_rad: [0] },
    { id: "deck", type: "radar", position_m: [5, 3.5, 8.35], yaw_rad: 0, range_m: 25, period_ticks: 1,
      half_fov_rad: 0.1, half_vertical_fov_rad: 0.1 },
  ];
  const world = new CorridorWorld();
  world.reset(scene);
  world.step({ target_tick: 1, arrivals: [demoArrival("damaged", "next", 29.25), demoArrival("follower", "ground"),
    demoArrival("overpass", "deck")] });
  return world;
}

// T2 (G27 1b Task 7C): the wheel settles on the ground lane 4.3 m ahead of the follower (7.2 m/s, 6.5 m needed): a new table 4.3 instance under a car that was already
// driving. pre-g27 teleports the follower to a stop behind it (wait_reason road_object); "off" brakes it at capability, records one exogenous object_overrun (a body: a
// collision, counted once) and has no road-core contact for an injected object (its contact path is the cosim takeover, census table 6), so the follower drives on.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`a detached wheel has its own motion, appears in sensors, and stops road traffic only at its elevation${suffix}`, () => {
  const world = setup(legacy);
  const tick2 = world.step({ target_tick: 2, physics: { disabled: [parent], objects: [tire] } });
  const { physics_objects: objects, agents, range_measurements: sensors } = tick2.observation;
  assert.equal(agents.length, 3);
  assert.equal(objects[0].id, tire.id);
  assert.equal(objects[0].source_agent_id, parent.agent_id);
  assert.equal(objects[0].mass_kg, tire.mass_kg);
  assert.deepEqual(objects[0].blocked_lane_ids, ["next"]);
  assert(Math.abs(sensors[0].points[0].range_m - 8.65) < 1e-8);
  assert.equal(sensors[1].detections.length, 0);
  assert(tick2.events.some(row => row.type === "physics_object_spawned" && row.object_id === tire.id));
  assert.match(renderSceneSvg(sceneMessage(createDisabledVehicleDemoScene()), tick2.observation), /data-physics-object="loose-wheel"/);
  assert.throws(() => world.step({ target_tick: 3 }), /moving.*loose-wheel/i);
  const tick3 = world.step({ target_tick: 3, physics: {
    objects: [{ ...tire, physics_state: "settled", position_m: [11, 0, 0], velocity_mps: [0, 0, 0] }],
  } });
  assert.deepEqual(tick3.observation.physics_objects[0].blocked_lane_ids, ["ground"]);
  assert(tick3.events.some(row => row.type === "physics_object_motion" && row.swept_blocked_lane_ids.includes("ground") &&
    row.swept_blocked_lane_ids.includes("next") && !row.swept_blocked_lane_ids.includes("deck")));
  assert(tick3.applied_actions.follower.speed_mps < tick3.applied_actions.overpass.speed_mps);
  let frame = tick3, waiting = false;
  const overruns = [];
  for (let tick = 4; tick <= 70; tick++) {
    frame = world.step({ target_tick: tick });
    waiting ||= frame.observation.agents.some(actor => actor.id === "follower" && actor.wait_reason === "road_object");
    overruns.push(...frame.events.filter(row => row.type === "object_overrun"));
  }
  if (legacy === "pre-g27") assert(waiting);
  else {
    assert.deepEqual(overruns.map(row => [row.agent_id, row.other_id, row.onset, row.physical, row.counts_as_collision]), [["follower", "loose-wheel", "exogenous", true, true]]);
    assert(!waiting);
  }
  const cleared = world.step({ target_tick: 71, physics: { cleared_objects: [tire.id] } });
  assert.equal(cleared.observation.physics_objects, undefined);
  assert(!cleared.boundary.removed);
  assert(cleared.applied_actions.follower.speed_mps > 0);
  assert(cleared.events.some(row => row.type === "physics_object_cleared" && row.object_id === tire.id));
});

test("debris commands reject ID reuse and validate part provenance atomically", () => {
  const world = setup();
  for (const physics of [
    { objects: [tire] },
    { disabled: [parent], objects: [{ ...tire, id: "follower" }] },
    { disabled: [parent], objects: [tire, { ...tire, id: "copy" }] },
    { disabled: [parent], objects: [{ ...tire, position_m: [2.25, 0, 0] }] },
  ]) assert.throws(() => world.step({ target_tick: 2, physics }), /object|component/i);
  const frame = world.step({ target_tick: 2, physics: { disabled: [parent], objects: [tire], contact_time_basis: "target-step",
    contacts: [{ kind: "object", agent_ids: [tire.id, "ground-fixed"], contact_time_ns: 150_000_000,
      position_m: [14, 3.5, 0], relative_speed_mps: 4 }] } });
  assert(frame.events.some(row => row.type === "contact" && row.agent_ids[0] === tire.id));
  world.step({ target_tick: 3, physics: { cleared_objects: [tire.id] } });
  for (const arrive of [true, false]) assert.throws(() => world.step({ target_tick: 4, ...(arrive ?
    { arrivals: [demoArrival(tire.id, "ground")] } : { physics: { objects: [{ ...tire, id: "copy" }] } }) }), /duplicate|component/i);
  assert.equal(world.step({ target_tick: 4 }).observation.tick, 4);
});

test("a replayed detached wheel delays the ground follower and never changes the elevated trip or vehicle demand", () => {
  const { baseline, detached, clear_tick } = compareDetachedWheel();
  assert(detached.stopped_tick < clear_tick && detached.first_wheel_echo_tick < clear_tick);
  assert(detached.follower_wait_ticks > 0 && detached.exits.following > baseline.exits.following);
  assert.equal(detached.exits.deck, baseline.exits.deck);
  assert.equal(detached.removed, baseline.removed);
  assert.deepEqual(detached.blocked_lanes, ["next", "ground"]);
});

test("a reported object and the affected vehicle can be handed to physics together for a secondary collision", () => {
  const world = setup();
  const initial = world.step({ target_tick: 2, physics: { disabled: [parent], objects: [tire] } });
  const affected = initial.observation.agents.find(row => row.id === "follower");
  const object = { ...tire, physics_state: "settled", position_m: affected.position_m, velocity_mps: [0, 0, 0] };
  const physics = { objects: [object], contact_time_basis: "target-step", contacts: [{
    agent_ids: [tire.id, affected.id], kind: "object", position_m: affected.position_m,
    contact_time_ns: 250_000_000, relative_speed_mps: 5,
  }] };
  assert.throws(() => world.step({ target_tick: 3, physics }), /overlaps active actor follower/i);
  const tagged = world.step({ target_tick: 3, physics: { ...physics, disabled: [{
    agent_id: affected.id, position_m: affected.position_m, yaw_rad: affected.yaw_rad,
  }] } });
  assert(tagged.events.some(row => row.type === "contact" && row.agent_ids.join("/") === "loose-wheel/follower"));
  assert(tagged.events.some(row => row.type === "vehicle_disabled" && row.agent_id === "follower"));
  assert(!tagged.boundary.removed && tagged.observation.physics_objects[0].physics_state === "settled");
});
