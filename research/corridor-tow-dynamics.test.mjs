import assert from "node:assert/strict";
import test from "node:test";

import { compareTowDynamics } from "./corridor-tow-dynamics-demo.mjs";
import { createTowManeuver } from "./corridor-tow-dynamics.mjs";

const setup = {
  hitch_origin_m: [10, 3, 0], radius_m: 20, turn_rad: -0.5, tow_rear_offset_m: 3, load_hitch_offset_m: 4,
  tow_mass_kg: 6000, load_mass_kg: 1500, grip: 1, braked_mass_fraction: 1,
  tow_rolling_coefficient: 0, load_rolling_coefficient: 0, max_speed_mps: 2, max_drive_force_n: 7500, max_brake_force_n: 15000,
};
const close = (actual, expected, tolerance = 1e-9) =>
  assert(Math.abs(actual - expected) < tolerance, `${actual} differs from ${expected}`);

test("tractive and braking forces give an exact finite arc schedule and terminal stop", () => {
  const motion = createTowManeuver(setup);
  const early = motion.sample(1);
  close(early.speed_mps, 1);
  close(early.distance_m, 0.5);
  close(early.drive_force_n, 7500);
  close(motion.sample(3).distance_m, 4);
  const braking = motion.sample(6);
  close(braking.brake_force_n, 15000);
  close(braking.speed_mps, 1);
  close(braking.distance_m, 9.75);
  close(motion.duration_s, 6.5);
  const final = motion.sample(20);
  close(final.distance_m, 10);
  assert.equal(final.speed_mps, 0);
  assert.deepEqual(final.tow.velocity_mps, [0, 0, 0]);
  assert.deepEqual(final.load.velocity_mps, [0, 0, 0]);
  close(final.tow.yaw_rad, -0.5);
});

test("a constant drawbar and no-slip load geometry hold through a curved path", () => {
  const motion = createTowManeuver(setup);
  for (const time of [0.1, 1, 2.2, 3, 5, 6.4]) {
    const state = motion.sample(time);
    const before = motion.sample(time - 1e-5);
    const after = motion.sample(time + 1e-5);
    const [tx, ty] = state.tow.position_m, [lx, ly] = state.load.position_m;
    const [towYaw, loadYaw] = [state.tow.yaw_rad, state.load.yaw_rad];
    const hitch = [tx - 3 * Math.cos(towYaw), ty - 3 * Math.sin(towYaw)];
    const [dx, dy] = [hitch[0] - lx, hitch[1] - ly];
    close(Math.hypot(dx, dy), 4);
    close(Math.atan2(dy, dx), loadYaw);
    const [vx, vy] = after.load.position_m.map((value, axis) => (value - before.load.position_m[axis]) / 2e-5);
    close(-Math.sin(loadYaw) * vx + Math.cos(loadYaw) * vy, 0, 2e-8);
    close(vx, state.load.velocity_mps[0], 2e-8);
    close(vy, state.load.velocity_mps[1], 2e-8);
    assert(loadYaw > towYaw);
  }
});

test("the low-grip combination conserves longitudinal forces within the traction circle", () => {
  const motion = createTowManeuver({ ...setup, grip: 0.12, braked_mass_fraction: 0.65,
    tow_rolling_coefficient: 0.01, load_rolling_coefficient: 0.03 });
  assert(motion.duration_s > createTowManeuver(setup).duration_s);
  for (let time = 0.1; time < motion.duration_s; time += 0.1) {
    const state = motion.sample(time);
    const force = state.drive_force_n - state.brake_force_n;
    close(force - state.rolling_force_n, 7500 * state.acceleration_mps2, 1e-8);
    assert(Math.hypot(force, 7500 * state.speed_mps ** 2 / 20) < 6000 * 0.65 * 0.12 * 9.81 + 1e-8);
  }
  assert.throws(() => createTowManeuver({ ...setup, tow_rolling_coefficient: 0.1, grip: 0.01 }), /traction/i);
});

test("a short maneuver brakes without a cruise interval and can mirror its turn", () => {
  const right = createTowManeuver({ ...setup, turn_rad: -0.02 });
  const left = createTowManeuver({ ...setup, turn_rad: 0.02 });
  const peak = Math.sqrt(0.8 / 1.5);
  close(right.duration_s, 1.5 * peak);
  close(right.sample(peak).distance_m, 0.4 * 2 / 3);
  for (const actor of ["tow", "load"]) {
    const first = right.sample(right.duration_s)[actor];
    const second = left.sample(left.duration_s)[actor];
    close(first.position_m[0], second.position_m[0]);
    close(first.position_m[1] + second.position_m[1], 6);
    close(first.yaw_rad, -second.yaw_rad);
  }
});

for (const vehicles of [2, 5, 7]) {
  test(`${vehicles} original wrecks leave by coupled tow only after the roads clear`, () => {
    const { dry, low_grip: wet } = compareTowDynamics(vehicles);
    assert.equal(dry.demand_sha256, wet.demand_sha256);
    assert.deepEqual(dry.contacts, wet.contacts);
    assert.equal(dry.exits.next, wet.exits.next);
    assert.equal(dry.exits.deck, wet.exits.deck);
    assert(wet.exits.follower > dry.exits.follower);
    assert(wet.main_clear_tick > dry.main_clear_tick);
    for (const run of [dry, wet]) {
      const removedIds = Array.from({ length: vehicles }, (_, index) => [`car-${index}`, `tow-${index}`]).flat();
      assert.deepEqual(run.removed, removedIds);
      assert.equal(run.requested, run.removed.length + Object.keys(run.exits).length);
      assert.equal(run.tows.length, vehicles);
      assert.equal(run.sweep.overlapping_intervals, 0);
      assert.equal(run.sweep.inconclusive_intervals, 0);
      if (vehicles > 2) assert(run.tows.some(tow => tow.inherited_envelope_contact_intervals > 0));
      for (const [index, tow] of run.tows.entries()) {
        assert.equal(tow.load_id, `car-${index}`);
        assert.equal(tow.tow_id, `tow-${index}`);
        assert(tow.main_clear_tick > tow.attach_tick);
        assert(tow.road_clear_tick > tow.main_clear_tick);
        assert(tow.clear_tick > tow.stop_tick && tow.clear_tick > tow.road_clear_tick);
        assert(tow.road_clear_tick > tow.last_road_sweep_tick);
        assert.deepEqual(tow.blocked_lanes, ["ground", "recovery-shoulder"]);
        close(tow.max_hitch_error_m, 0);
      }
    }
    for (const [index, tow] of dry.tows.entries()) assert(wet.tows[index].stop_tick > tow.stop_tick);
  });
}
