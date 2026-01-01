import assert from "node:assert/strict";
import test from "node:test";

import { createEgoBrakingReplay } from "./corridor-ego-braking-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

function run(driverProfiles, weather) {
  const { scenario, actions } = createEgoBrakingReplay("brake");
  if (driverProfiles) scenario.manifest.closed_loop.driver_profiles = driverProfiles;
  if (weather) scenario.weather = weather;
  const world = new CorridorWorld();
  world.reset(scenario);
  return actions.slice(0, 100).map(action => world.step(action));
}

test("the core uses configured driver headway and comfort without replacing the physical braking limit", () => {
  const baseline = run();
  const config = { seed: 12, vehicle_types: { car: { standstill_gap_m: [2.1, 2.1], following_headway_s: [1.9, 1.9],
    comfortable_braking_mps2: [2, 2] } } };
  const configured = run(config);
  assert.deepEqual(configured, run(config));
  const driver = configured[12].observation.agents.find(agent => agent.id === "follower");
  assert.deepEqual(driver.driver_profile, { standstill_gap_m: 2.1, following_headway_s: 1.9, comfortable_braking_mps2: 2 });
  assert.equal(baseline[12].observation.agents.find(agent => agent.id === "follower").driver_profile, undefined);
  assert(configured.some((frame, index) => frame.applied_actions.follower?.speed_mps < baseline[index].applied_actions.follower?.speed_mps));
  assert(configured.some(frame => frame.applied_actions.ego?.acceleration_mps2 < -2.1));
  assert(configured.every(frame => (frame.applied_actions.ego?.acceleration_mps2 ?? 0) >= -4.00000001));
});

test("road film after rain clears lowers realized emergency braking without requiring optical weather", () => {
  const dry = run();
  const wet = run(undefined, { ambient: { condition: "clear", rain_mm_h: 0 }, surface_drying: {
    tick: 30, initial_water_film_mm: 1.8, drainage_time_ticks: 2_400, wet_grip_scale: 0.65,
  } });
  const dryBraking = dry[30].applied_actions.ego.acceleration_mps2;
  const wetBraking = wet[30].applied_actions.ego.acceleration_mps2;
  assert(Math.abs(dryBraking + 4) < 1e-8);
  assert(Math.abs(wetBraking + 2.6) < 1e-8);
  const ambient = wet[30].observation.weather.ambient;
  assert.equal(ambient.rain_mm_h, 0);
  assert(ambient.water_film_mm > 1.79 && ambient.grip_scale < 0.66);
});
