import assert from "node:assert/strict";
import test from "node:test";

import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";

test("physical fault events preserve timing and distinguish unknown telemetry from component failure", () => {
  const world = new CorridorWorld();
  world.reset(createDisabledVehicleDemoScene());
  world.step({ target_tick: 1, arrivals: [demoArrival("ego", "ground", 50)] });
  const part = { id: "brake-front", kind: "brake", state: "unknown", observed: false,
    fault_ids: ["missing-telemetry"], sources: ["observation"] };
  const pose = { agent_id: "ego", position_m: [48, 0, 0], velocity_mps: [2, 0, 0], yaw_rad: 0,
    damage: { disabled: false, components: [part] } };
  const fault = { agent_id: "ego", fault_id: "missing-telemetry", component_id: part.id, kind: "telemetry_loss",
    source: "observation", sources: ["observation"], fault_time_ns: 150_000_000, detected_time_ns: 200_000_000, onset_ns: 0 };
  for (const patch of [
    { vehicle_faults: [{ ...fault, fault_time_ns: 210_000_000 }] },
    { vehicle_faults: [{ ...fault, detected_time_ns: 140_000_000 }] },
    { vehicle_faults: [{ ...fault, sources: ["scenario"] }] },
    { vehicle_faults: [fault, fault] },
    { moving: [{ ...pose, damage: { disabled: false, components: [{ ...part, remaining_function: 0 }] } }] },
  ]) assert.throws(() => world.step({ target_tick: 2,
    physics: { contact_time_basis: "target-step", moving: [pose], vehicle_faults: [fault], ...patch } }), /fault|component/i);
  const frame = world.step({ target_tick: 2, physics: { contact_time_basis: "target-step", moving: [pose], vehicle_faults: [fault] } });
  const actor = frame.observation.agents.find(row => row.id === "ego");
  assert.deepEqual(actor.damage.components, [part]);
  assert.equal(actor.damage.disabled, false);
  assert.deepEqual(frame.events.find(row => row.type === "vehicle_fault"),
    { ...fault, type: "vehicle_fault", decision_tick: 1, tick: 2 });
  const later = world.step({ target_tick: 3, physics: { moving: [pose] } });
  assert(!later.events.some(row => row.type === "vehicle_fault" || row.type === "vehicle_component_state"));
});

test("a fault can gain a second cause under the same record in one physics step", () => {
  const world = new CorridorWorld();
  world.reset(createDisabledVehicleDemoScene());
  world.step({ target_tick: 1, arrivals: [demoArrival("ego", "ground", 50)] });
  const first = { agent_id: "ego", fault_id: "left-tyre", component_id: "wheel-front-left", kind: "tyre_deflation",
    source: "scenario", sources: ["scenario", "collision"], fault_time_ns: 120_000_000, detected_time_ns: 200_000_000, onset_ns: 0 };
  const collision = { ...first, source: "collision", fault_time_ns: 180_000_000 };
  const frame = world.step({ target_tick: 2,
    physics: { contact_time_basis: "target-step", vehicle_faults: [collision, first] } });
  assert.deepEqual(frame.events.filter(row => row.type === "vehicle_fault"),
    [first, collision].map(row => ({ ...row, type: "vehicle_fault", decision_tick: 1, tick: 2 })));
});

test("a crushed asymmetric physical shape changes roadway occupancy and range returns without moving the vehicle reference pose", () => {
  const scene = createDisabledVehicleDemoScene();
  scene.range_sensors.sensors = [
    { id: "fixed", type: "lidar", position_m: [30, 2, 1], yaw_rad: 0, period_ticks: 1, range_m: 40, azimuths_rad: [0] },
    { id: "front", type: "radar", mount: { agent_id: "wreck", component_id: "radar_front", position_m: [2, 0, 0.65] },
      period_ticks: 1, range_m: 30 },
  ];
  const world = new CorridorWorld();
  world.reset(scene);
  world.step({ target_tick: 1, arrivals: [demoArrival("wreck", "next", 50)] });
  const pose = { agent_id: "wreck", position_m: [48, 2, 0], velocity_mps: [0, 0, 0], yaw_rad: 0 };
  const prior = world.step({ target_tick: 2, physics: { moving: [pose] } });
  assert.deepEqual(prior.observation.agents[0].blocked_lane_ids, ["ground", "next"]);
  // The fixed LiDAR at x = 30 sees the wreck's rear face (centre x = 48). The ray intersection and this subtraction round
  // differently when the half length is not a binary fraction, so compare to 1e-9 m.
  assert(Math.abs(prior.observation.range_measurements[0].points[0].range_m - (48 - corridorVehicleFootprint("car").length_m / 2 - 30)) < 1e-9);
  assert(prior.observation.range_measurements[1].pose);

  // Crushed shape of the corridor car: front (+x) and left (+y) faces intact, rear and right crushed in.
  const car = corridorVehicleFootprint("car");
  const body_bounds_m = { min: [-1.1, -0.15, 0], max: [car.length_m / 2, car.width_m / 2, 1.25] };
  const components = [{ id: "radar_front", kind: "sensor", state: "failed", remaining_function: 0 },
    { id: "left_front_tire", kind: "tire", state: "impaired", remaining_function: 0.4 }];
  for (const invalid of [
    { body_bounds_m: { ...body_bounds_m, max: body_bounds_m.min } },
    { damage: { disabled: true, components: [components[0], components[0]] } },
  ]) assert.throws(() => world.step({ target_tick: 3, physics: { moving: [{ ...pose, ...invalid }] } }), /bounds|component/i);

  const after = world.step({ target_tick: 3, physics: { moving: [{ ...pose, body_bounds_m, damage: { disabled: true, components } }] } });
  const actor = after.observation.agents[0];
  assert.deepEqual(actor.position_m, pose.position_m);
  assert.equal(actor.length_m, car.length_m);
  assert.deepEqual(actor.body_bounds_m, body_bounds_m);
  assert.deepEqual(actor.blocked_lane_ids, ["next"]);
  assert.deepEqual(after.events.find(row => row.type === "vehicle_physics_motion").swept_blocked_lane_ids, ["ground", "next"]);
  assert(Math.abs(after.observation.range_measurements[0].points[0].range_m - 16.9) < 1e-8);
  assert.equal(after.observation.range_measurements[1].status, "mount_damaged");
  assert.deepEqual(after.observation.range_measurements[1].detections, []);
  assert.deepEqual(after.events.filter(row => row.type === "vehicle_component_state").map(row => [row.component_id, row.state]),
    [["radar_front", "failed"], ["left_front_tire", "impaired"]]);

  const later = world.step({ target_tick: 4, physics: { moving: [pose] } });
  assert.deepEqual(later.observation.agents[0].damage.components, components);
  assert.deepEqual(later.events.find(row => row.type === "vehicle_physics_motion").swept_blocked_lane_ids, ["next"]);
  assert(!later.events.some(row => row.type === "vehicle_component_state"));
});
