import assert from "node:assert/strict";
import test from "node:test";

import { solveImpactImpulse } from "./impact-impulse.mjs";

function car(x, velocity_mps, mass = 1000, inertia = 2000, yaw_rate_rad_s = 0) {
  return { position_m: [x, 0, 2], velocity_mps, yaw_rate_rad_s,
    inverse_mass_kg: 1 / mass, inverse_inertia_kg_m2: 1 / inertia };
}

function impact(first, second, options = {}) {
  return solveImpactImpulse(first, second,
    { normal_xy: [1, 0], position_m: [0, 0, 2], restitution: 0, friction: 0, ...options });
}

function near(actual, expected, tolerance = 1e-8) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `Expected ${expected}, received ${actual}`);
}

function contactVelocity(body, [x, y]) {
  const [vx, vy] = body.velocity_mps;
  const [, centerY] = body.position_m;
  return [vx - (y - centerY) * body.yaw_rate_rad_s, vy + (x - body.position_m[0]) * body.yaw_rate_rad_s];
}

function energy(body) {
  const [x, y] = body.velocity_mps;
  return (x * x + y * y) / (2 * body.inverse_mass_kg) +
    body.yaw_rate_rad_s ** 2 / (2 * body.inverse_inertia_kg_m2);
}

function momentum(body) {
  return body.velocity_mps.slice(0, 2).map(value => value / body.inverse_mass_kg);
}

function angularMomentum(body) {
  const [x, y] = body.position_m;
  const [px, py] = momentum(body);
  return x * py - y * px + body.yaw_rate_rad_s / body.inverse_inertia_kg_m2;
}

test("a centered equal-mass head-on impact preserves momentum and applies restitution", () => {
  const first = { ...car(-1, [10, 0, 3]), tag: "left" };
  const second = car(1, [-6, 0, -1]);
  const result = impact(first, second, { restitution: 0.5 });
  assert.deepEqual(result.first.velocity_mps, [-2, 0, 3]);
  assert.deepEqual(result.second.velocity_mps, [6, 0, -1]);
  assert.equal(result.first.tag, "left");
  near(result.normal_impulse_ns, 12_000);
  near(result.closing_speed_mps, 16);
  near(result.dissipated_energy_j, 48_000);
  assert.equal(result.first.yaw_rate_rad_s, 0);
  assert.equal(result.second.yaw_rate_rad_s, 0);
  assert.deepEqual(first.velocity_mps, [10, 0, 3]);
  assert.deepEqual(result.first.position_m, first.position_m);
});

test("a centered inelastic rear impact gives unequal masses their combined speed", () => {
  const result = impact(car(-1, [20, 0, 0], 1200), car(1, [5, 0, 0], 1800));
  near(result.first.velocity_mps[0], 11);
  near(result.second.velocity_mps[0], 11);
  near(result.normal_impulse_ns, 10_800);
  near(result.dissipated_energy_j, 81_000);
});

test("an immovable body takes no velocity or yaw change", () => {
  const wall = car(1, [0, 0, 0], Infinity, Infinity);
  const result = impact(car(-1, [10, 0, 0]), wall, { restitution: 0.25 });
  near(result.first.velocity_mps[0], -2.5);
  near(result.normal_impulse_ns, 12_500);
  near(result.dissipated_energy_j, 46_875);
  assert.deepEqual(result.second, wall);
});

test("a separating pair has no attractive contact impulse", () => {
  const first = car(-1, [-4, 3, 0]);
  const second = car(1, [7, -2, 0]);
  const result = impact(first, second, { friction: 1, restitution: 1 });
  assert.deepEqual(result.first, first);
  assert.deepEqual(result.second, second);
  assert.notEqual(result.first, first);
  assert.deepEqual([result.closing_speed_mps, result.normal_impulse_ns, result.tangent_impulse_ns,
    result.dissipated_energy_j], [0, 0, 0, 0]);
});

test("off-center normal impulse creates yaw and uses the angular effective mass", () => {
  const point = [0, 1, 2];
  const result = impact(car(-1, [10, 0, 0]), car(1, [0, 0, 0]), { position_m: point });
  near(result.normal_impulse_ns, 10_000 / 3);
  near(result.first.yaw_rate_rad_s, 5 / 3);
  near(result.second.yaw_rate_rad_s, -5 / 3);
  near(contactVelocity(result.first, point)[0], 5);
  near(contactVelocity(result.second, point)[0], 5);
});

test("friction limits sliding to the Coulomb bound and stops slip when the bound permits", () => {
  const first = car(-1, [10, 0, 0]);
  const second = car(1, [0, 8, 0]);
  const sliding = impact(first, second, { friction: 0.2 });
  near(sliding.normal_impulse_ns, 5000);
  near(sliding.tangent_impulse_ns, -1000);
  const point = [0, 0, 2];
  near(contactVelocity(sliding.second, point)[1] - contactVelocity(sliding.first, point)[1], 5);
  const sticking = impact(first, second, { friction: 1 });
  near(sticking.tangent_impulse_ns, -8000 / 3);
  near(contactVelocity(sticking.second, point)[1] - contactVelocity(sticking.first, point)[1], 0);
});

test("coupled restitution avoids the energy gain of a naive sticking impulse", () => {
  const first = { ...car(-1, [10, -7.5, 0], 1, 1), position_m: [-1, -1, 2] };
  const wall = car(0, [0, 0, 0], Infinity, Infinity);
  const result = impact(first, wall, { restitution: 1, friction: 1 });
  near(contactVelocity(result.first, [0, 0, 2])[0], -10);
  assert.ok(energy(result.first) <= energy(first) + 1e-8);
  near(result.dissipated_energy_j, energy(first) - energy(result.first));
});

test("oblique coupled impacts preserve momentum, stay in the friction cone and dissipate energy", () => {
  const first = car(-1.7, [13, -5, 0], 1200, 850, 0.8);
  const second = car(0.9, [-3, 4, 0], 730, 1500, -0.4);
  const point = [0.15, 0.78, 2];
  const normal = [0.8, 0.6];
  const e = 0.37;
  const mu = 0.42;
  const result = impact(first, second, { position_m: point, normal_xy: normal, restitution: e, friction: mu });
  for (const axis of [0, 1]) {
    near(momentum(result.first)[axis] + momentum(result.second)[axis], momentum(first)[axis] + momentum(second)[axis]);
  }
  near(angularMomentum(result.first) + angularMomentum(result.second), angularMomentum(first) + angularMomentum(second));
  const vFirst = contactVelocity(result.first, point), vSecond = contactVelocity(result.second, point);
  near((vSecond[0] - vFirst[0]) * normal[0] + (vSecond[1] - vFirst[1]) * normal[1], e * result.closing_speed_mps);
  assert.ok(Math.abs(result.tangent_impulse_ns) <= mu * result.normal_impulse_ns + 1e-8);
  const loss = energy(first) + energy(second) - energy(result.first) - energy(result.second);
  assert.ok(loss >= 0);
  near(result.dissipated_energy_j, loss);
});

test("invalid impact options fail before applying an impulse", () => {
  const first = car(-1, [10, 0, 0]);
  const second = car(1, [0, 0, 0]);
  assert.throws(() => impact(first, second, { normal_xy: [0, 0] }), /normal/i);
  assert.throws(() => impact(first, second, { restitution: 1.1 }), /restitution/i);
  assert.throws(() => impact(first, second, { friction: -0.1 }), /friction/i);
  assert.throws(() => impact({ ...first, inverse_mass_kg: -1 }, second), /mass/i);
});
