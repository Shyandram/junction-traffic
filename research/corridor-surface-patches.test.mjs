import assert from "node:assert/strict";
import test from "node:test";

import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

const oil = { id: "spill", kind: "oil", min_m: [5, -1, -0.25], max_m: [35, 1, 0.25], grip_scale: 0.25 };
const water = { ...oil, id: "water", kind: "water", grip_scale: 0.1 };

function start({ weather, entrySpeed = 0 } = {}) {
  const world = new CorridorWorld();
  const scenario = createDisabledVehicleDemoScene();
  scenario.weather = weather;
  world.reset(scenario);
  world.step({ target_tick: 1, arrivals: ["ground", "next", "deck"].map(lane => ({
    ...demoArrival(lane, lane, 12.25), desired_mps: 11, entry_speed_mps: entrySpeed,
  })) });
  return world;
}

function accelerations(frame) {
  return ["ground", "next", "deck"].map(id => +frame.applied_actions[id].acceleration_mps2.toFixed(6));
}

test("revises and clears local contamination in the target step without affecting the neighboring lane or deck", () => {
  const world = start({ weather: { ambient: { grip_scale: 0.8 } } });
  const added = world.step({ target_tick: 2, physics: { surface_patches: [oil] } });
  assert.deepEqual(accelerations(added), [0.6, 1.92, 1.92]);
  assert.deepEqual(added.observation.surface_patches, [oil]);
  assert.deepEqual(added.events.filter(row => row.type.startsWith("surface_patch")).map(row => [row.type, row.patch_id, row.tick]),
    [["surface_patch_applied", "spill", 2]]);
  added.observation.surface_patches[0].grip_scale = 1;
  const held = world.step({ target_tick: 3 });
  assert.deepEqual(accelerations(held), [0.6, 1.92, 1.92]);
  const overlap = world.step({ target_tick: 4, physics: { surface_patches: [water] } });
  assert.deepEqual(accelerations(overlap), [0.24, 1.92, 1.92]);
  assert.deepEqual(overlap.observation.weather, added.observation.weather);
  const revised = world.step({ target_tick: 5, physics: {
    surface_patches: [{ ...oil, min_m: [20, -1, -0.25] }], cleared_surface_patches: ["water"],
  } });
  assert.deepEqual(accelerations(revised), [1.92, 1.92, 1.92]);
  const cleaned = world.step({ target_tick: 6, physics: { cleared_surface_patches: ["spill"] } });
  assert.equal(cleaned.observation.surface_patches, undefined);
  assert(cleaned.events.some(row => row.type === "surface_patch_cleared" && row.patch_id === "spill"));
  world.reset(createDisabledVehicleDemoScene());
  assert.equal(world.step({ target_tick: 1 }).observation.surface_patches, undefined);
});

test("brief local contamination that lies between the start and projected end of a step affects a passing vehicle", () => {
  const world = start({ entrySpeed: 8 });
  const frame = world.step({ target_tick: 2, physics: {
    surface_patches: [{ ...oil, min_m: [10.3, -1, -0.25], max_m: [10.4, 1, 0.25] }],
  } });
  assert.deepEqual(accelerations(frame), [0.6, 2.4, 2.4]);
  assert(frame.observation.agents.find(row => row.id === "ground").position_m[0] > 10.4);
  assert.deepEqual(accelerations(world.step({ target_tick: 3 })), [2.4, 2.4, 2.4]);
});

test("an invalid surface update rejects all changes in the boundary command and permits retry", () => {
  const world = start();
  const arrivals = [demoArrival("retry", "next", 40)];
  const disabled = [{ agent_id: "deck", position_m: [10, 0, 8], yaw_rad: 0 }];
  for (const invalid of [
    { surface_patches: [oil, oil] },
    { surface_patches: [{ ...oil, grip_scale: 0 }] },
    { surface_patches: [{ ...oil, max_m: oil.min_m }] },
    { cleared_surface_patches: ["absent"] },
    { surface_patches: [oil], cleared_surface_patches: ["spill"] },
  ]) assert.throws(() => world.step({ target_tick: 2, arrivals, physics: { disabled, ...invalid } }), /surface patch/i);
  const retry = world.step({ target_tick: 2, arrivals, physics: { surface_patches: [oil] } });
  assert.deepEqual(retry.boundary.entered, ["retry"]);
  assert.equal(retry.observation.agents.find(row => row.id === "deck").physics_state, undefined);
  assert.deepEqual(retry.observation.surface_patches, [oil]);
});
