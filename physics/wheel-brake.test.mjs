import assert from "node:assert/strict";
import { test } from "node:test";
import { VEHICLE_PRESETS } from "./vehicle.js";
import { PhysicsWorld } from "./world.js";

const CAR = VEHICLE_PRESETS.car;

const STEP_S = 0.005;

function brakingWorld(direction, failedSide, { abs = true, brake = 0.4, blind = false, yaw = 0, steer = 0 } = {}) {
  const world = new PhysicsWorld({ substep: STEP_S });
  const car = world.add("ego", { speed: direction * 10, yaw, abs });
  car.setControl({ brake, steer });
  if (failedSide) car.addFault({ kind: "brake_limited", component_id: `wheel-front-${failedSide}`, capacity: 0.25 });
  if (blind) {
    car.addFault({ kind: "telemetry_loss", component_id: "wheel-front-right" });
    car.addFault({ kind: "telemetry_loss", component_id: "brake-rear" });
  }
  const { faults } = world.step(STEP_S);
  const [row] = world.observation();
  return { row, faults, wheels: Object.fromEntries((row.wheels ?? []).map(wheel => [wheel.id, wheel])) };
}

function close(actual, expected, tolerance) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected} ± ${tolerance}, got ${actual}`);
}

test("a wheel brake fault changes reverse braking acceleration and mirrors the yaw with the failed side", () => {
  const healthy = brakingWorld(-1);
  const left = brakingWorld(-1, "left");
  const right = brakingWorld(-1, "right");
  const forward = brakingWorld(1, "right");
  assert.ok(right.row.acceleration_mps2 > 0 && right.row.acceleration_mps2 < healthy.row.acceleration_mps2);
  assert.ok(right.row.yaw_rate_rad_s < -0.002 && left.row.yaw_rate_rad_s > 0.002);
  close(left.row.yaw_rate_rad_s, -right.row.yaw_rate_rad_s, 1e-12);
  close(forward.row.yaw_rate_rad_s, -right.row.yaw_rate_rad_s, 1e-12);
  assert.equal(right.faults.length, 1);
  assert.equal(right.faults[0].component_id, "wheel-front-right");
});

test("wheel observations expose the body-frame contact force used to accelerate and yaw the car", () => {
  // No steering or lateral motion in this first substep. All four forces are below the dry friction peak.
  // Expectations follow from the car preset (sub-project 2 replaced the hand-derived literals 2301.4/575.4/1083, which
  // were the 1500 kg preset's values): pedal force brake·m·g·1.15 split by brakeFront, a quarter on the faulted wheel.
  const { row, wheels } = brakingWorld(-1, "right");
  const pedal = 0.4 * CAR.mass * 9.81 * 1.15;
  const frontWheel = pedal * CAR.brakeFront / 2, rearWheel = pedal * (1 - CAR.brakeFront) / 2;
  for (const [id, expectedFx] of [["front-left", frontWheel], ["front-right", frontWheel * 0.25], ["rear-left", rearWheel], ["rear-right", rearWheel]]) {
    const [fx, fy] = wheels[id].force_body_n;
    close(fx, expectedFx, 0.05);
    assert.ok(fy === 0);
  }
  const totalFx = Object.values(wheels).reduce((sum, wheel) => sum + wheel.force_body_n[0], 0);
  const mass = CAR.mass;
  const resistances = 0.5 * 1.225 * CAR.cda * 10 ** 2 + CAR.rolling * mass * 9.81;
  close(row.acceleration_mps2, (totalFx + resistances) / mass, 0.0002);
  const inertia = mass * (CAR.length ** 2 + CAR.width ** 2) / 12;
  const moment = CAR.track / 2 * (wheels["front-right"].force_body_n[0] - wheels["front-left"].force_body_n[0]);
  close(row.yaw_rate_rad_s, moment / inertia * STEP_S, 1e-7);

  // Heading is rotated in the world, so the front tyre's side force must stay in body axes after steering.
  const turned = brakingWorld(1, "right", { yaw: Math.PI / 2, steer: 0.2 });
  // Steering grows at steerRate for one substep. Lateral force comes from the relaxed slip angle.
  const angle = CAR.steerRate * STEP_S;
  const wheelFx = -frontWheel;
  const wheelFy = (CAR.corneringFront / 2) * angle * (10 * STEP_S / 0.45);
  const [bodyFx, bodyFy] = turned.wheels["front-left"].force_body_n;
  close(bodyFx, wheelFx * Math.cos(angle) - wheelFy * Math.sin(angle), 0.05);
  close(bodyFy, wheelFx * Math.sin(angle) + wheelFy * Math.cos(angle), 0.05);
});

test("reverse braking supports wheel lock without sending the body through neutral into forward motion", () => {
  const noAbs = brakingWorld(-1, "right", { abs: false, brake: 1 });
  const withAbs = brakingWorld(-1, "right", { brake: 1 });
  assert.equal(noAbs.wheels["front-left"].locked, true);
  assert.equal(noAbs.wheels["front-right"].locked, false);
  assert.equal(withAbs.wheels["front-left"].locked, false);

  // One coarse low-speed step makes the unbounded positive braking force cross zero.
  const world = new PhysicsWorld({ substep: 0.1 });
  const car = world.add("ego", { vx: -0.2 });
  car.setControl({ brake: 1 });
  world.step(0.1);
  assert.equal(car.vx, 0);
  world.step(0.1);
  assert.equal(car.vx, 0);
});

test("ABS holds saturated brake force at the friction limit when pedal demand increases", () => {
  const run = (brake, abs, absModel = "regulated") => {
    const world = new PhysicsWorld({ substep: STEP_S, environment: () => ({ mu: { peak: 0.66, slide: 0.528 }, absModel }) });
    world.add("ego", { x: 0, y: 0, speed: 100 / 3.6, abs });
    world.setControl("ego", { brake, steer: 0 });
    world.step(STEP_S);
    const [vehicle] = world.observation({ wheelTelemetry: true });
    return vehicle.wheels.find(wheel => wheel.id === "front-left");
  };
  const moderate = run(0.65, true);
  const full = run(1, true);
  close(full.force_body_n[0], -0.92 * 0.66 * CAR.mass * 9.81 * CAR.front / 2, 0.051);
  assert(full.force_body_n[0] <= moderate.force_body_n[0]);
  assert.equal(full.locked, false);
  assert(run(1, true, "legacy").force_body_n[0] > full.force_body_n[0]);
  assert.equal(run(1, false).locked, true);
});

test("wheel telemetry loss hides forces while brake circuit telemetry loss leaves contact forces visible", () => {
  const { wheels, row } = brakingWorld(-1, "right", { blind: true });
  const observed = brakingWorld(-1, "right");
  assert.equal(row.acceleration_mps2, observed.row.acceleration_mps2);
  assert.equal(row.yaw_rate_rad_s, observed.row.yaw_rate_rad_s);
  assert.deepEqual(wheels["front-right"], { id: "front-right", observed: false });
  assert.equal(wheels["rear-right"].brake_capacity, undefined);
  assert.equal(wheels["rear-right"].brake_observed, false);
  assert.deepEqual(wheels["rear-right"].force_body_n, observed.wheels["rear-right"].force_body_n);
  assert.ok(wheels["rear-right"].force_body_n?.[0] > 0);
});
