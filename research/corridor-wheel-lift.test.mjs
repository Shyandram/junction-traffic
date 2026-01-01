import assert from "node:assert/strict";
import test from "node:test";

import { createWheelLift } from "./corridor-wheel-lift.mjs";
import { compareWheelLiftRecovery, createWheelLiftRecoveryReplay } from "./corridor-wheel-lift-recovery-demo.mjs";
import { createTowManeuver } from "./corridor-tow-dynamics.mjs";

const load = { mass_kg: 1000, wheelbase_m: 2.5, center_from_rear_m: 1.25, center_height_m: 0.5 };
const truck = { mass_kg: 3000, wheelbase_m: 4, center_from_rear_m: 2, overhang_m: 2, rear_rating_n: 30000, steering_fraction: 0.25 };
const actuator = { rating_n: 10000, power_w: 1000, speed_mps: 0.3, acceleration_mps2: 0.4, preload_time_s: 0.5, target_height_m: 0.5 };
const close = (actual, expected) => assert(Math.abs(actual - expected) < 1e-8, `${actual} differs from ${expected}`);

test("static transfer conserves weight and moments about both supported rear axles", () => {
  const lift = createWheelLift({ load, truck, actuator });
  assert.equal(lift.blocked_reason, null);
  close(lift.required_force_n, 4905);
  const half = lift.sample(0.25);
  close(half.actuator_force_n, 2452.5);
  close(half.load_front_ground_n, 2452.5);
  close(half.truck_front_n, (29430 * 2 - 2452.5 * 2) / 4);
  close(half.lift_height_m, 0);
  const raised = lift.sample(lift.duration_s);
  const pitch = Math.asin(0.2);
  close(raised.pitch_rad, pitch);
  close(raised.actuator_force_n, 9810 * (1.25 - 0.5 * Math.tan(pitch)) / 2.5);
  close(raised.truck_front_n + raised.truck_rear_n, 29430 + raised.actuator_force_n);
  close(raised.load_rear_n + raised.actuator_force_n, 9810);
  close(raised.load_front_ground_n, 0);
  close(raised.lift_speed_mps, 0);
});

test("the lift remains within rate, acceleration and hydraulic power limits", () => {
  const lift = createWheelLift({ load, truck, actuator });
  for (let time = 0; time <= lift.duration_s; time += 0.01) {
    const state = lift.sample(time);
    assert(state.lift_speed_mps <= 0.3);
    assert(Math.abs(state.lift_acceleration_mps2) <= 0.4);
    assert(state.power_w <= 1000);
    assert(state.truck_rear_n <= 30000);
    assert(state.truck_front_n >= 0.25 * (state.truck_front_n + state.truck_rear_n));
  }
  const maxPowerTime = 0.5 + (lift.duration_s - 0.5) / 2;
  assert(lift.sample(maxPowerTime).power_w > 800);
});

test("insufficient steering, axle or hydraulic capacity blocks lift before unloading the car", () => {
  for (const [constraints, expected] of [
    [{ truck: { ...truck, overhang_m: 6, rear_rating_n: 50000 } }, "steering-load"],
    [{ truck: { ...truck, rear_rating_n: 18500 } }, "rear-axle-load"],
    [{ actuator: { ...actuator, rating_n: 4500 } }, "actuator-load"],
  ]) {
    const lift = createWheelLift({ load, truck, actuator, ...constraints });
    assert.equal(lift.blocked_reason, expected);
    assert.equal(lift.duration_s, null);
    const held = lift.sample(10);
    close(held.actuator_force_n, 0);
    close(held.load_front_ground_n, 4905);
    close(held.lift_height_m, 0);
  }
});

test("ballast delay preserves the pitched load, original IDs, and full-road clearance safeguards", () => {
  const { stable, delayed, ballast_tick } = compareWheelLiftRecovery();
  assert.equal(stable.demand_sha256, delayed.demand_sha256);
  assert.equal(stable.held_ticks, 0);
  assert(delayed.held_ticks > 0);
  assert.equal(delayed.first_unblocked_tick, ballast_tick);
  assert(delayed.unloaded_steering_fraction > 0.2 && delayed.projected_loaded_steering_fraction < 0.2);
  assert(stable.raised_tick < delayed.raised_tick);
  assert(stable.main_clear_tick < delayed.main_clear_tick);
  assert(stable.exits.follower < delayed.exits.follower);
  assert.equal(stable.exits.elevated, delayed.exits.elevated);
  assert.equal(stable.exits.adjacent, delayed.exits.adjacent);
  for (const run of [stable, delayed]) {
    assert.deepEqual(run.removed, ["wreck", "lift-truck"]);
    assert.deepEqual(run.recovery_lanes, ["ground", "recovery-shoulder"]);
    assert(run.raised_tick < run.tow_tick && run.tow_tick < run.main_clear_tick);
    assert(run.main_clear_tick < run.road_clear_tick && run.road_clear_tick < run.clear_tick);
    assert(run.clear_tick > run.stop_tick);
    close(run.peak_height_m, 0.42);
    close(run.peak_pitch_rad, Math.asin(0.42 / 2.7));
    close(run.maximum_joint_error_m, 0);
    assert(run.actual_minimum_steering_fraction >= 0.2);
    assert(run.peak_power_w <= 1800 && run.peak_power_w > 1500);
    assert.equal(run.audit.overlapping_frames, 0);
    assert.equal(run.audit.swept_actors.overlapping_intervals, 0);
    assert.equal(run.audit.swept_actors.inconclusive_intervals, 0);
  }
});

test("wheel-lift towing balances axle moments and uses the supported load in the tire capacity", () => {
  const maneuver = createTowManeuver({ hitch_origin_m: [0, 0, 0], radius_m: 28, turn_rad: 1,
    tow_rear_offset_m: 3, load_hitch_offset_m: Math.sqrt(load.wheelbase_m ** 2 - actuator.target_height_m ** 2),
    tow_mass_kg: truck.mass_kg, load_mass_kg: load.mass_kg, grip: 0.18, max_speed_mps: 2.5,
    tow_rolling_coefficient: 0.012, load_rolling_coefficient: 0.025, max_drive_force_n: 6500, max_brake_force_n: 7000,
    wheel_lift: { load, truck: { ...truck, center_height_m: 1.1 }, actuator } });
  const pulling = maneuver.sample(0.1);
  const braking = maneuver.sample(maneuver.duration_s - 0.1);
  const standing = maneuver.sample(maneuver.duration_s);
  const totalWeight = (truck.mass_kg + load.mass_kg) * 9.81;
  const pitch = Math.asin(actuator.target_height_m / load.wheelbase_m);
  const loadCenterX = load.center_from_rear_m * Math.cos(pitch) - load.center_height_m * Math.sin(pitch);
  const loadCenterZ = load.center_from_rear_m * Math.sin(pitch) + load.center_height_m * Math.cos(pitch);
  for (const phase of [pulling, braking, standing]) {
    const { truck_front_n: front, truck_rear_n: rear, load_rear_n: ground, hitch_vertical_n: lift,
      hitch_longitudinal_n: drawbar, truck_front_longitudinal_n: frontForce, truck_rear_longitudinal_n: rearForce } = phase.axles;
    close(front + rear + ground, totalWeight);
    close(front * truck.wheelbase_m + lift * truck.overhang_m + actuator.target_height_m * drawbar +
      truck.mass_kg * 1.1 * phase.acceleration_mps2, truck.mass_kg * 9.81 * truck.center_from_rear_m);
    close(lift * load.wheelbase_m * Math.cos(pitch) - actuator.target_height_m * drawbar +
      load.mass_kg * loadCenterZ * phase.acceleration_mps2, load.mass_kg * 9.81 * loadCenterX);
    close(frontForce + rearForce - phase.rolling_force_n, (truck.mass_kg + load.mass_kg) * phase.acceleration_mps2);
    assert(front >= truck.steering_fraction * (front + rear) && rear <= truck.rear_rating_n);
    assert(Math.hypot(frontForce, front * phase.speed_mps ** 2 / (9.81 * 28)) <= 0.18 * front + 1e-8);
    assert(Math.hypot(rearForce, rear * phase.speed_mps ** 2 / (9.81 * 28)) <= 0.18 * rear + 1e-8);
  }
  assert(braking.axles.truck_front_n > standing.axles.truck_front_n);
  assert(standing.axles.truck_front_n > pulling.axles.truck_front_n);
  assert.equal(pulling.axles.truck_front_longitudinal_n, 0);
  assert(braking.axles.truck_front_longitudinal_n < 0);
  close(standing.axles.hitch_vertical_n, createWheelLift({ load, truck, actuator }).sample(10).actuator_force_n);
});

test("axle-resolved towing changes clearance under low grip with the same demand and no lost occupancy", t => {
  const reference = createWheelLiftRecoveryReplay("axle-reference").result;
  const resolved = createWheelLiftRecoveryReplay("axle-load").result;
  assert.equal(resolved.demand_sha256, reference.demand_sha256);
  assert.equal(resolved.raised_tick, reference.raised_tick);
  assert.equal(resolved.exits.adjacent, reference.exits.adjacent);
  assert.equal(resolved.exits.elevated, reference.exits.elevated);
  assert(resolved.main_clear_tick < reference.main_clear_tick);
  assert(resolved.exits.follower < reference.exits.follower);
  assert(resolved.tow_minimum_steering_fraction >= 0.2);
  assert.equal(resolved.audit.swept_actors.overlapping_intervals, 0);
  assert.equal(resolved.audit.swept_actors.inconclusive_intervals, 0);
  t.diagnostic(`clear ${reference.main_clear_tick} → ${resolved.main_clear_tick}, follower ${reference.exits.follower} → ${resolved.exits.follower}, ` +
    `min steering ${resolved.tow_minimum_steering_fraction.toFixed(3)}, peak rear ${Math.round(resolved.tow_peak_rear_axle_n)} N`);
});
