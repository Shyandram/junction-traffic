import assert from "node:assert/strict";
import test from "node:test";

import { createFallingObject } from "./falling-object.mjs";

const object = { id: "rock", mass_kg: 320, length_m: 2, width_m: 1.2, height_m: 0.9, yaw_rad: 0,
  position_m: [4, 5, 7], along_speed_mps: 1.5, vertical_speed_mps: 1 };
const flat = { reference_m: [0, 0, 1], azimuth_rad: Math.PI / 2, grade: 0,
  kinetic_friction: 0.5, static_friction: 0.6 };
const close = (actual, expected) => assert(Math.abs(actual - expected) < 1e-9, `${actual} differs from ${expected}`);
const closeVector = (actual, expected) => expected.forEach((value, index) => close(actual[index], value));

test("free fall preserves mechanical energy until exact grade-plane contact", () => {
  const fall = createFallingObject(object, flat);
  const sample = fall.sample(0.5);
  const gravity = 9.81;
  assert.deepEqual([sample.id, sample.kind, sample.physics_state, sample.mass_kg], ["rock", "debris", "moving", 320]);
  closeVector(sample.position_m, [4, 5.75, 6.27375]);
  closeVector(sample.velocity_mps, [0, 1.5, -3.905]);
  const kinetic = velocity => 0.5 * 320 * velocity.reduce((sum, speed) => sum + speed ** 2, 0);
  close(320 * gravity * sample.position_m[2] + kinetic(sample.velocity_mps),
    320 * gravity * 7 + kinetic([0, 1.5, 1]));
  const speed = Math.sqrt(1 + 2 * gravity * 6);
  const time = (1 + speed) / gravity;
  const impact = fall.ground_impact;
  close(impact.time_s, time);
  close(impact.normal_impulse_ns, 320 * speed);
  close(impact.dissipated_energy_j, 0.5 * 320 * speed ** 2);
  closeVector(impact.position_m, [4, 5 + 1.5 * time, 1]);
  closeVector(fall.sample(time).velocity_mps, [0, 1.5, 0]);
  const settled = fall.sample(time + 1);
  assert.equal(settled.physics_state, "settled");
  closeVector(settled.position_m, [4, 5 + 1.5 * time + 1.5 ** 2 / gravity, 1]);
  assert.deepEqual(settled.velocity_mps, [0, 0, 0]);
});

test("graded contact reaches the upright footprint's uphill edge and friction stops downhill motion", () => {
  const grade = 0.25;
  const cos = 1 / Math.hypot(1, grade);
  const sin = grade * cos;
  const fall = createFallingObject({ ...object, position_m: [4, 5, 7], along_speed_mps: 0, vertical_speed_mps: 0 },
    { ...flat, azimuth_rad: 0, grade });
  const fallSpeed = Math.sqrt(2 * 9.81 * (7 - 2.25));
  const impact = fall.ground_impact;
  closeVector(impact.position_m, [5, 5, 2.25]);
  close(impact.time_s, fallSpeed / 9.81);
  close(impact.dissipated_energy_j, 0.5 * 320 * (fallSpeed * cos) ** 2);
  const afterImpact = fall.sample(impact.time_s + 0.15);
  const initialTangent = -fallSpeed * sin;
  const frictionLimitedAcceleration = 9.81 * (0.5 * cos - sin);
  const traveled = initialTangent * 0.15 + 0.5 * frictionLimitedAcceleration * 0.15 ** 2;
  const tangentSpeed = initialTangent + frictionLimitedAcceleration * 0.15;
  closeVector(afterImpact.position_m, [4 + cos * traveled, 5, 2.25 + sin * traveled]);
  closeVector(afterImpact.velocity_mps, [cos * tangentSpeed, 0, sin * tangentSpeed]);
  const beforeEnergy = 320 * (0.5 * initialTangent ** 2 + 9.81 * 2.25);
  const afterEnergy = 320 * (0.5 * tangentSpeed ** 2 + 9.81 * afterImpact.position_m[2]);
  close(beforeEnergy - afterEnergy, 320 * 0.5 * 9.81 * cos * Math.abs(traveled));
  assert.equal(fall.sample(impact.time_s + 2).physics_state, "settled");
});

test("an uphill slide reverses when static friction cannot support the grade", () => {
  const uphill = createFallingObject({ ...object, position_m: [0, 0, 0.5], along_speed_mps: 2, vertical_speed_mps: 1 },
    { ...flat, reference_m: [0, 0, 0], azimuth_rad: 0, grade: 0.5, kinetic_friction: 0.25, static_friction: 0.4 });
  const cos = 1 / Math.hypot(1, 0.5);
  const turnTime = Math.hypot(2, 1) / (9.81 * 0.75 * cos);
  assert.equal(uphill.ground_impact, null);
  assert(uphill.sample(0.2).velocity_mps[0] > 0);
  const downhill = uphill.sample(turnTime + 0.4);
  closeVector(downhill.velocity_mps, [-9.81 * cos ** 2 * 0.25 * 0.4, 0, -9.81 * cos ** 2 * 0.125 * 0.4]);
  assert.equal(downhill.physics_state, "moving");
});

test("invalid clearance, geometry, friction, and sample time are rejected", () => {
  assert.throws(() => createFallingObject({ ...object, position_m: [4, 5, 0.9] }, flat), /surface/);
  assert.throws(() => createFallingObject({ ...object, length_m: 0 }, flat), /object/);
  assert.throws(() => createFallingObject(object, { ...flat, static_friction: 0.4 }), /friction/);
  assert.throws(() => createFallingObject(object, flat).sample(-0.1), /time/);
});
