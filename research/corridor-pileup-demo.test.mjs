import assert from "node:assert/strict";
import test from "node:test";
import { VEHICLE_PRESETS } from "../physics/vehicle.js";

import { createPileupReplay, runPileup } from "./corridor-pileup-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

for (const vehicles of [2, 5, 7]) {
  test(`${vehicles}-vehicle rear-end sequence preserves computed contact, damage, position and clearance`, () => {
    const { contacts, sustained_contacts, actors, first_contacts, settled_tick, clear_tick, baseline, crash } = runPileup(vehicles);
    assert.equal(actors.length, vehicles);
    assert(contacts.every(row => row.kind === "rear_end" && row.normal_impulse_ns > 0 && row.damage.length === 2));
    assert(contacts.every((row, index) => index === 0 || row.contact_time_ns >= contacts[index - 1].contact_time_ns));
    assert.deepEqual(first_contacts.map(row => row.agent_ids), Array.from({ length: vehicles - 1 }, (_, index) =>
      [`car-${index}`, `car-${index + 1}`]));
    assert(actors.every(row => row.total_displacement_m > 0 && Math.max(...Object.values(row.damage.crush_m)) > 0));
    assert(actors.every(row => row.damage.disabled === false));
    assert(settled_tick > contacts.at(-1).tick && clear_tick > settled_tick);
    assert.deepEqual(crash.removed, actors.map(row => row.id));
    assert.equal(crash.exits.deck, baseline.exits.deck);
    assert.equal(crash.exits.next, baseline.exits.next);
    assert(crash.exits.follower > baseline.exits.follower);
    assert(sustained_contacts.every(row => row.type === "contact_sustained" &&
      row.end_time_ns - row.start_time_ns === 100_000_000 && row.dissipated_energy_j > 0));
    if (vehicles > 2) assert(sustained_contacts.length > 0);
  });
}

test("the seven-vehicle replay exposes the solver's deformed bounds and component states in the same frame", () => {
  const { scenario, actions, actors, settled_tick } = createPileupReplay(7);
  const world = new CorridorWorld();
  world.reset(scenario);
  const structuralEvents = [];
  let firstChanged, settled;
  for (const input of actions.slice(0, settled_tick)) {
    const { observation, events } = world.step(input);
    structuralEvents.push(...events.filter(event => event.type === "vehicle_component_state"));
    for (const pose of input.physics?.moving ?? input.physics?.disabled ?? []) {
      const measured = observation.agents.find(row => row.id === pose.agent_id);
      assert.deepEqual(measured.body_bounds_m, pose.body_bounds_m);
      assert.deepEqual(measured.position_m, pose.position_m);
      assert.deepEqual(measured.damage.components, pose.damage.components);
      if (pose.body_bounds_m && pose.body_bounds_m.max[0] - pose.body_bounds_m.min[0] < measured.length_m - 0.001) {
        firstChanged ??= observation.tick;
      }
    }
    if (observation.tick === settled_tick) settled = observation.agents;
  }
  assert(firstChanged <= settled_tick);
  assert(structuralEvents.some(event => event.state === "failed" || event.state === "impaired"));
  for (const row of actors) {
    const observed = settled.find(actor => actor.id === row.id);
    assert.equal(observed.physics_state, "settled");
    assert.deepEqual(observed.body_bounds_m, row.body_bounds_m);
    assert.deepEqual(observed.damage.components, row.damage.components);
  }
});

test("the standard pileup can record wheel load and force alongside deformation without changing traffic output", () => {
  const { scenario, actions, settled_tick } = createPileupReplay(2, { wheelTelemetry: true });
  const baseline = createPileupReplay(2);
  const world = new CorridorWorld();
  world.reset(scenario);
  for (const input of actions.slice(0, settled_tick)) {
    const frame = world.step(input);
    for (const pose of input.physics?.moving ?? input.physics?.disabled ?? []) {
      assert.equal(pose.wheels.length, 4);
      assert(pose.wheels.some(wheel => wheel.force_body_n?.length === 2 && wheel.load_n > 0));
      const actor = frame.observation.agents.find(row => row.id === pose.agent_id);
      assert.deepEqual(actor.wheels, pose.wheels);
      assert.equal(actor.wheel_telemetry_tick, input.target_tick);
      const ordinary = baseline.actions[input.target_tick - 1].physics.moving ?? baseline.actions[input.target_tick - 1].physics.disabled;
      const { wheels, ...unchanged } = pose;
      assert.deepEqual(unchanged, ordinary.find(row => row.agent_id === pose.agent_id));
    }
  }
});

test("the side-impact striker brakes after it hits the car instead of coasting on", async () => {
  // Without a driver input the undamaged striker kept its speed, and the scene settled only if the struck car happened
  // to drag it to rest (chassis-geometry luck). It now brakes like the pile-up followers once it has made contact.
  const { createStructuralSideImpactReplay } = await import("./corridor-structural-side-impact.mjs");
  for (const detach of [false, true]) {
    const { actions } = createStructuralSideImpactReplay(detach);
    const dt = 0.1;
    const contactTick = actions.findIndex(row => row.physics?.contacts?.some(contact => contact.agent_ids.includes("striker")));
    const stopTick = actions.findIndex((row, index) => index > contactTick && (row.physics?.disabled ||
      row.physics?.moving?.some(pose => pose.agent_id === "striker" && Math.hypot(...pose.velocity_mps) <= 0.01)));
    assert(contactTick >= 0 && stopTick > contactTick, `detach ${detach}: contact ${contactTick}, stop ${stopTick}`);
    assert((stopTick - contactTick) * dt <= 4, `detach ${detach}: the striker took ${((stopTick - contactTick) * dt).toFixed(1)} s to stop`);
  }
});

test("a physical side impact carries wheel separation and secondary contact through the traffic feed", async () => {
  const { compareStructuralSideImpact } = await import("./corridor-structural-side-impact.mjs");
  const { baseline, detached } = compareStructuralSideImpact();
  assert.equal(baseline.wheel_spawn, null);
  assert.equal(baseline.secondary_contact, null);
  assert(detached.wheel_spawn.tick < detached.secondary_contact.tick);
  assert.equal(detached.wheel_spawn.source_agent_id, "side-car");
  assert.equal(detached.wheel_spawn.source_component_id, "wheel-front-left");
  assert.equal(detached.wheel_spawn.mass_kg, 18);
  assert.equal(detached.wheel_state.tick, detached.wheel_spawn.tick);
  assert.equal(detached.wheel_state.state, "detached");
  assert(detached.tyre_fault.fault_time_ns <= detached.secondary_contact.contact_time_ns);
  assert.deepEqual(new Set(detached.secondary_contact.agent_ids), new Set(["parked", detached.wheel_spawn.object_id]));
  assert(detached.affected_lanes.includes("ground"));
  assert(!detached.affected_lanes.includes("deck"));
  assert.equal(detached.deck_exit_tick, baseline.deck_exit_tick);
  assert.equal(detached.cleared_wheel, detached.wheel_spawn.object_id);
  // The struck car runs on the physics car preset (sourced sedan since sub-project 2); the 18 kg wheel leaves it.
  const before = VEHICLE_PRESETS.car.mass;
  assert.deepEqual(detached.mass_split_kg, { before, remaining: before - 18, wheel: 18 });
});
