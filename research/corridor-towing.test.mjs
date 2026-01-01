import assert from "node:assert/strict";
import test from "node:test";

import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { compareTowing } from "./corridor-towing-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

const damage = { disabled: true, severity: "severe", front: 0.7 };
const wreck = { agent_id: "wreck", position_m: [48, 0, 0], yaw_rad: 0 };
const tow = { agent_id: "tow", position_m: [55, 3.5, 0], yaw_rad: 0, velocity_mps: [0, 0, 0], damage: { disabled: false } };
const motion = { ...wreck, velocity_mps: [0, 0, 0] };

function prepare() {
  const world = new CorridorWorld();
  world.reset(createDisabledVehicleDemoScene());
  world.step({ target_tick: 1, arrivals: [
    demoArrival("wreck", "ground", 50),
    { ...demoArrival("tow", "next", 58), response_role: "tow_truck", response_to: "accident" },
    demoArrival("ordinary", "deck", 57),
  ] });
  world.step({ target_tick: 2, physics: { disabled: [{ ...wreck, damage }] } });
  return world;
}

test("a settled vehicle remains tracked while being towed and only clears after leaving mapped traffic space", () => {
  const world = prepare();
  const attach = { ...motion, tow_vehicle_id: "tow" };
  for (const moving of [[motion, tow], [attach], [{ ...attach, tow_vehicle_id: "wreck" }, tow],
    [{ ...attach, tow_vehicle_id: "ordinary" }, { ...tow, agent_id: "ordinary", position_m: [55, 0, 8] }]]) {
    assert.throws(() => world.step({ target_tick: 3, physics: { moving } }), /tow|settled/i);
  }
  const started = world.step({ target_tick: 3, physics: { moving: [attach, tow] } });
  assert(started.events.some(event => event.type === "vehicle_tow_attached" && event.agent_id === "wreck" && event.tow_vehicle_id === "tow"));
  assert.equal(started.observation.agents.find(actor => actor.id === "tow").response_role, "tow_truck");
  assert.deepEqual(started.observation.agents.find(actor => actor.id === "wreck").damage, damage);
  assert(!started.boundary.removed);
  assert.throws(() => world.step({ target_tick: 4, physics: { moving: [tow], cleared: ["wreck"] } }), /tow/i);
  assert.throws(() => world.step({ target_tick: 4, physics: { moving: [motion], cleared: ["tow"] } }), /tow/i);
  const transfer = world.step({ target_tick: 4, physics: {
    moving: [tow, { ...motion, position_m: [48, 3.5, 0], velocity_mps: [0, 3, 0] }],
  } });
  const frame = transfer.observation.agents.find(actor => actor.id === "wreck");
  assert.equal(frame.tow_vehicle_id, "tow");
  assert.deepEqual(frame.blocked_lane_ids, ["next"]);
  assert.deepEqual(transfer.events.find(event => event.type === "vehicle_physics_motion" && event.agent_id === "wreck").swept_blocked_lane_ids,
    ["ground", "next"]);
  assert(!transfer.events.some(event => event.type === "vehicle_tow_attached"));
  const offRoad = world.step({ target_tick: 5, physics: {
    moving: [{ ...tow, position_m: [55, 10, 0] }, { ...motion, position_m: [48, 10, 0] }],
  } });
  assert.deepEqual(offRoad.observation.agents.find(actor => actor.id === "wreck").blocked_lane_ids, []);
  const cleared = world.step({ target_tick: 6, physics: { cleared: ["tow", "wreck"] } });
  assert.deepEqual(cleared.boundary.removed.map(row => row.id), ["tow", "wreck"]);
  assert(cleared.events.some(event => event.type === "vehicle_tow_released" && event.reason === "cleared"));
});

test("a grounded load can be uncoupled within the road after a recovery failure", () => {
  const world = prepare();
  world.step({ target_tick: 3, physics: { moving: [{ ...motion, tow_vehicle_id: "tow" }, tow] } });
  const halted = world.step({ target_tick: 4, physics: { disabled: [wreck, { agent_id: "tow", position_m: tow.position_m, yaw_rad: 0 }] } });
  assert(halted.events.some(event => event.type === "vehicle_tow_released" && event.reason === "settled"));
  const snapshot = halted.observation.agents.find(actor => actor.id === "wreck");
  assert.equal(snapshot.physics_state, "settled");
  assert.equal(snapshot.tow_vehicle_id, undefined);
  assert.deepEqual(snapshot.blocked_lane_ids, ["ground"]);
  assert.deepEqual(snapshot.damage, damage);
});

test("moving to the shoulder restores mainline travel before the recovery pair leaves the scene", () => {
  const { attach_tick, clear_tick, stationary, towing } = compareTowing();
  assert(towing.main_lane_clear_tick > attach_tick && towing.main_lane_clear_tick < clear_tick);
  assert.equal(stationary.main_lane_clear_tick, clear_tick);
  assert(towing.exits.follower < stationary.exits.follower);
  assert.equal(towing.exits.elevated, stationary.exits.elevated);
  assert.equal(towing.removed, 2);
});
