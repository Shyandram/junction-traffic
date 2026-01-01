import assert from "node:assert/strict";
import test from "node:test";

import { PhysicsWorld } from "../physics/world.js";
import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { corridorPhysicsWorldFrame } from "./corridor-physics-world-frame.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

test("wheel force and telemetry loss can be opted into a synchronized frame without changing physical ownership", () => {
  const scenario = createDisabledVehicleDemoScene();
  const first = { target_tick: 1, arrivals: [demoArrival("vehicle", "ground", 24)] };
  const world = new CorridorWorld();
  world.reset(scenario);
  const { observation: initial } = world.step(first);
  const [body] = initial.agents;
  const physics = PhysicsWorld.fromImpactScenario({ impact: { bodies: [body] } }, { tyres: true, substep: 0.005 });
  physics.get(body.id).addFault({ kind: "telemetry_loss", component_id: "wheel-front-left", start_s: 0 });
  physics.get(body.id).addFault({ kind: "brake_limited", component_id: "wheel-front-right", capacity: 0.25 });
  physics.setControl(body.id, { brake: 0.4 });
  const result = physics.step(0.1);
  const sample = physics.observation();
  assert(sample[0].wheels.some(row => row.observed === false));
  const external = corridorPhysicsWorldFrame(result, sample, [], initial.time_ns, { wheelTelemetry: true });
  const noTelemetry = corridorPhysicsWorldFrame(result, sample, [], initial.time_ns);
  assert.deepEqual(external.moving[0].wheels, sample[0].wheels);
  assert.equal(noTelemetry.moving[0].wheels, undefined);

  const invalid = structuredClone(external);
  invalid.moving[0].wheels[0].force_body_n = [5, 0];
  assert.throws(() => world.step({ target_tick: 2, physics: invalid }), /wheel telemetry/);
  const second = { target_tick: 2, physics: external };
  const frame = world.step(second);
  const expected = structuredClone(sample[0].wheels);
  assert.deepEqual(frame.observation.agents[0].wheels, expected);
  assert.equal(frame.observation.agents[0].wheel_telemetry_tick, 2);
  assert.equal(frame.observation.agents[0].physics_state, "moving");
  const replay = new CorridorWorld();
  replay.reset(scenario);
  replay.step(first);
  assert.deepEqual(replay.step(JSON.parse(JSON.stringify(second))), frame);

  const next = corridorPhysicsWorldFrame(physics.step(0.1), physics.observation(), [], initial.time_ns);
  const after = world.step({ target_tick: 3, physics: next }).observation.agents[0];
  assert.equal(after.wheels, undefined);
  assert.equal(after.wheel_telemetry_tick, undefined);
});

test("a settled actor retains its last sampled wheel diagnostics and their original step", () => {
  const world = new CorridorWorld();
  world.reset(createDisabledVehicleDemoScene());
  world.step({ target_tick: 1, arrivals: [demoArrival("wreck", "ground", 24)] });
  const wheels = [{ id: "front-left", detached: true }, { id: "front-right", load_n: 2_500, force_body_n: [0, 0] }];
  world.step({ target_tick: 2, physics: { disabled: [{ agent_id: "wreck", position_m: [22, 0, 0], yaw_rad: 0, wheels }] } });
  const next = world.step({ target_tick: 3 }).observation.agents[0];
  assert.equal(next.wheel_telemetry_tick, 2);
  assert.deepEqual(next.wheels, wheels);
});
