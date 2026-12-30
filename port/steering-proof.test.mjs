// The steering-level proof (port/measure/steering-proof.mjs): one car, empty road, through a junction. Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import test from "node:test";

import { bicycleStep, CAR, steeringProof } from "./measure/steering-proof.mjs";

test("the bicycle model turns left for positive steer, at no more than the steering rate", () => {
  let state = { x: 0, y: 0, z: 0, yaw: 0, speed: 5, steer: 0, rate: 0 };
  state = bicycleStep(state, { steer_rad: 1, acceleration_mps2: 0 }, 0.1);
  assert.ok(Math.abs(state.steer - CAR.max_steer_rate_rps * 0.1) < 1e-12);
  assert.ok(state.yaw > 0 && state.y > 0);
  assert.equal(bicycleStep({ ...state, speed: 0.1 }, { steer_rad: 0, acceleration_mps2: -8 }, 0.1).speed, 0);
});

test("the core takes the car over and it drives through the junction by steering", { skip: process.env.JUNCTION_CORE_CLI ? false : "needs JUNCTION_CORE_CLI" }, async () => {
  const result = await steeringProof(process.env.JUNCTION_CORE_CLI);
  assert.equal(result.in_traffic_control, false);
  assert.equal(result.physics_state, "moving");
  assert.ok(result.pose_gap_m < 1e-6, JSON.stringify(result));
  assert.ok(result.junction_joins >= 1 && result.travelled_m > 100, JSON.stringify(result));
  assert.ok(result.worst_offset_m < 1.5, JSON.stringify(result));
  console.log(JSON.stringify(result));
});
