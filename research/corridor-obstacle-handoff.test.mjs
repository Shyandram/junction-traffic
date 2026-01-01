import assert from "node:assert/strict";
import test from "node:test";

import { predictObstacleTakeovers } from "./corridor-obstacle-handoff.mjs";
import { sweptLinearOverlapWindow } from "./impact-contact.mjs";

const vehicle = (id, y = 0) => ({ id, type: "car", valid: true, position_m: [0, y, 0], yaw_rad: 0,
  velocity_mps: [10, 0, 0], length_m: 4, width_m: 2 });
const obstacle = (id, x = 3, y = 0, z = 0) => ({ id, kind: "obstruction", physics_state: "settled", position_m: [x, y, z],
  yaw_rad: 0, length_m: 0.5, width_m: 0.5, height_m: 0.5 });
const step = (observation, physics, controls = {}) => predictObstacleTakeovers({ tick: 44, time_ns: 4_400_000_000, ...observation },
  { target_tick: 45, physics, ...controls }, 100_000_000);

test("finds a positive within-step contact only when full braking still reaches the fixed object", () => {
  const [contact] = step({ agents: [vehicle("car")] }, { objects: [obstacle("fixed")] });
  assert.equal(contact.vehicle.id, "car");
  assert.equal(contact.obstacle.id, "fixed");
  assert(Math.abs(contact.full_braking_contact_s - 0.75 / 9.6) < 1e-10);
  assert.deepEqual(step({ agents: [vehicle("car")] }, { objects: [obstacle("brake-in-time", 3.23)] }), []);
  assert.deepEqual(step({ agents: [vehicle("car")] }, { objects: [obstacle("deck", 3, 0, 6)] }), []);
  assert.deepEqual(step({ agents: [vehicle("car")] }, { objects: [obstacle("initial-overlap", 1)] }), []);
  assert.deepEqual(step({ agents: [vehicle("car")] }, { objects: [{ ...obstacle("rolling"), physics_state: "moving", velocity_mps: [1, 0, 0] }] }), []);
});

test("takes one earliest obstacle per vehicle in deterministic order and defers to external control", () => {
  const observation = { agents: [vehicle("z-car", 4), vehicle("a-car")], physics_objects: [obstacle("old", 3.01)] };
  const physics = { objects: [obstacle("z-obstacle", 3, 4), obstacle("a-obstacle", 3), obstacle("a-tie", 3)] };
  const before = structuredClone({ observation, physics });
  const decisions = step(observation, physics);
  assert.deepEqual(decisions.map(row => [row.vehicle.id, row.obstacle.id]), [["a-car", "a-obstacle"], ["z-car", "z-obstacle"]]);
  assert.deepEqual({ observation, physics }, before);
  assert.deepEqual(step(observation, { ...physics, disabled: [{ agent_id: "z-car" }] },
    { vehicle_failures: [{ agent_id: "a-car" }] }), []);
  assert.deepEqual(step({ agents: [vehicle("car")] }, { objects: [obstacle("fixed")], contacts: [{ agent_ids: ["other", "fixed"] }] }), []);
});

test("an object clearing, relocating, or settling during the step is not a fixed starting obstacle", () => {
  const fixed = obstacle("old");
  const earlier = { ...fixed, position_m: [5, 0, 0] };
  const agents = [vehicle("car")];
  assert.equal(step({ agents, physics_objects: [fixed] }, {})[0].obstacle.id, fixed.id);
  assert.deepEqual(step({ agents, physics_objects: [fixed] }, { cleared_objects: [fixed.id] }), []);
  assert.deepEqual(step({ agents, physics_objects: [earlier] }, { objects: [fixed] }), []);
  assert.deepEqual(step({ agents, physics_objects: [{ ...fixed, physics_state: "moving" }] }, { objects: [fixed] }), []);
  assert.deepEqual(step({ agents: [{ ...agents[0], physics_state: "moving" }] }, { objects: [fixed] }), []);
  assert.throws(() => predictObstacleTakeovers({ tick: 44, agents }, { target_tick: 46 }, 100_000_000), /next synchronous step/i);
});

const movingObject = (position_m, velocity_mps, overrides = {}) => ({ ...obstacle("moving"), physics_state: "moving",
  mass_kg: 80, position_m, velocity_mps, ...overrides });

test("a committed moving object is evaluated from its starting pose and matching planned motion", () => {
  const prior = movingObject([3, -1.5, 0], [0, 10, 0]);
  const next = movingObject([3, -0.5, 0], [0, 10, 0]);
  const observation = { agents: [vehicle("car")], physics_objects: [prior] };
  const [proposal] = step(observation, { objects: [next] });
  assert.deepEqual(proposal.obstacle.position_m, prior.position_m);
  assert.deepEqual(proposal.obstacle.velocity_mps, prior.velocity_mps);
  assert.equal(proposal.obstacle.mass_kg, 80);
  assert.equal(proposal.obstacle.static, false);
  assert(proposal.braking_overlap_window_s[0] > 0 && proposal.braking_overlap_window_s[1] <= 0.1);
  assert.deepEqual(step({ agents: observation.agents }, { objects: [next] }), []);
  assert.deepEqual(step(observation, { objects: [{ ...next, position_m: [3, 0, 0] }] }), []);
  assert.deepEqual(step(observation, { objects: [{ ...next, velocity_mps: [0, 9, 0] }] }), []);
  assert.deepEqual(step(observation, { objects: [{ ...next, yaw_rad: 0.1 }] }), []);
});

test("a moving object hit at only one braking bound does not trigger automatic takeover", () => {
  const actor = { ...vehicle("car"), length_m: 0.6, width_m: 0.4 };
  const prior = movingObject([4.8, -8, 0], [0, 10, 0], { width_m: 0.2, length_m: 0.2 });
  const update = { ...prior, position_m: [4.8, 2, 0] };
  const body = { ...actor, height_m: 1.5 };
  assert(sweptLinearOverlapWindow({ ...body, velocity_mps: [6, 0, 0] }, prior, 1));
  assert.equal(sweptLinearOverlapWindow(body, prior, 1), null);
  const proposals = predictObstacleTakeovers({ tick: 44, agents: [actor], physics_objects: [prior] },
    { target_tick: 45, physics: { objects: [update] } }, 1_000_000_000);
  assert.deepEqual(proposals, []);
});
