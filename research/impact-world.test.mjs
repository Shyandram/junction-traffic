import assert from "node:assert/strict";
import test from "node:test";

import { ImpactWorld } from "./impact-world.mjs";
import { createImpactScenario, runImpactScenario } from "./impact-cli.mjs";

function scene({ offset = 0, elevation = 0, stationaryTarget = false } = {}) {
  const body = (id, position_m, velocity_mps) => ({ id, type: "car", position_m, velocity_mps, yaw_rad: 0,
    mass_kg: 1000, length_m: 4, width_m: 2, height_m: 1.5 });
  return { manifest: { schema_version: "0.1", scenario_id: "impact", site_id: "test", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 16 },
  impact: { restitution: 0.2, friction: 0, bodies: [body("first", [0, 0, 0], [10, 0, 0]),
    { ...body("second", [10, offset, elevation], [0, 0, 0]), static: stationaryTarget }] } };
}

function simulate(scenario) {
  const world = new ImpactWorld();
  const initial = world.reset(scenario);
  const steps = [];
  while (!world.done) steps.push(world.step());
  return { initial, steps, events: steps.flatMap(step => step.events), final: steps.at(-1).observation };
}

test("a centered impact matches analytic speed, impulse, time and energy loss without duplicates", () => {
  const result = simulate(scene());
  assert.equal(result.events.length, 1);
  const [contact] = result.events;
  assert.equal(contact.type, "contact");
  assert.deepEqual(contact.agent_ids, ["first", "second"]);
  assert.equal(contact.contact_time_ns, 600_000_000);
  assert(Math.abs(contact.normal_impulse_ns - 6000) < 1e-6);
  assert(Math.abs(contact.dissipated_energy_j - 24000) < 1e-6);
  assert.deepEqual(result.final.agents.map(agent => agent.velocity_mps[0]), [4, 6]);
  assert.deepEqual(result.final.agents.map(agent => agent.yaw_rate_rad_s), [0, 0]);
  assert.deepEqual(simulate(scene()), result);
});

test("off-center contact generates yaw, while coincident plan-view paths at different heights do not touch", () => {
  const oblique = simulate(scene({ offset: 0.8 }));
  assert(oblique.events.length >= 1);
  assert(oblique.final.agents.some(actor => Math.abs(actor.yaw_rate_rad_s) > 0.1));
  assert.equal(simulate(scene({ elevation: 6 })).events.length, 0);
});

test("an anchored object stays in place and produces rebound without adding external force to moving actors", () => {
  const result = simulate(scene({ stationaryTarget: true }));
  assert.equal(result.events.length, 1);
  assert.equal(result.final.agents[1].position_m[0], 10);
  assert(Math.abs(result.final.agents[0].velocity_mps[0] + 2) < 1e-8);
});

test("a chain resolves two impacts in time order inside one simulation tick", () => {
  const model = scene();
  model.impact.restitution = 1;
  const second = model.impact.bodies[1];
  second.position_m[0] = 4.3;
  model.impact.bodies.push({ ...second, id: "third", position_m: [8.6, 0, 0] });
  const world = new ImpactWorld();
  world.reset(model);
  const { observation, events } = world.step();
  assert.deepEqual(events.map(event => [event.agent_ids, event.contact_time_ns]), [
    [["first", "second"], 30_000_000], [["second", "third"], 60_000_000],
  ]);
  assert.deepEqual(observation.agents.map(agent => agent.velocity_mps[0]), [0, 0, 10]);
});

test("offset impacts preserve total linear and angular momentum and account for kinetic energy loss", () => {
  const { initial, final, contacts } = runImpactScenario(createImpactScenario("offset"));
  assert(contacts.length > 0);
  assert(Math.abs(initial.momentum_kg_mps[0] - final.momentum_kg_mps[0]) < 1e-7);
  assert(Math.abs(initial.momentum_kg_mps[1] - final.momentum_kg_mps[1]) < 1e-7);
  assert(Math.abs(initial.angular_momentum_kg_m2_s - final.angular_momentum_kg_m2_s) < 1e-7);
  const summedLoss = contacts.reduce((sum, event) => sum + event.dissipated_energy_j, 0);
  assert(Math.abs(initial.kinetic_energy_j - final.kinetic_energy_j - summedLoss) < 1e-7);
});

test("range sensors observe the same moving bodies that participate in impacts", () => {
  const model = scene();
  model.range_sensors = { sensors: [{ id: "range", type: "lidar", position_m: [-5, 0, 1], yaw_rad: 0,
    azimuths_rad: [0], period_ticks: 1, range_m: 30 }] };
  const result = simulate(model);
  assert.equal(result.initial.range_measurements[0].points[0].range_m, 3);
  assert.equal(result.steps[0].observation.range_measurements[0].points[0].range_m, 4);
});
