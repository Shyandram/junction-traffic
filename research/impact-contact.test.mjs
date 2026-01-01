import assert from "node:assert/strict";
import test from "node:test";

import { sweptImpactContact } from "./impact-contact.mjs";

function body(x, y, options = {}) {
  return { position_m: [x, y, 0], velocity_mps: [0, 0, 0], yaw_rad: 0, length_m: 4, width_m: 2, height_m: 1.6, ...options };
}

function close(actual, expected, tolerance = 1e-7) {
  assert(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
}

test("exact continuous SAT catches a car that would tunnel in a single tick", () => {
  const a = body(-15, 0, { velocity_mps: [400, 0, 0] });
  const b = body(0, 0);
  const impact = sweptImpactContact(a, b, 0.08);
  close(impact.time_s, 11 / 400);
  assert.deepEqual(impact.normal_xy, [1, 0]);
  assert.deepEqual(impact.position_m, [-2, 0, 0.8]);
  const reverse = sweptImpactContact(b, a, 0.08);
  assert.deepEqual(reverse.normal_xy, [-1, 0]);
  assert.deepEqual(reverse.position_m, impact.position_m);
  assert.equal(sweptImpactContact(a, b, 0.02), null);
});

test("side impact locates a contact on the overlapping support span, away from the target center", () => {
  const a = body(1.3, -10, { velocity_mps: [0, 20, 0], yaw_rad: Math.PI / 2 });
  const b = body(0, 0);
  const impact = sweptImpactContact(a, b, 0.6);
  close(impact.time_s, 0.35);
  close(impact.normal_xy[0], 0);
  close(impact.normal_xy[1], 1);
  close(impact.position_m[0], 1.15);
  close(impact.position_m[1], -1);
});

test("non-overlapping elevation and disjoint planar and vertical contact intervals reject a collision", () => {
  const a = body(-8, 0, { velocity_mps: [20, 0, 0] });
  assert.equal(sweptImpactContact(a, body(0, 0, { position_m: [0, 0, 4] }), 1), null);
  assert.equal(sweptImpactContact(a, body(0, 0, { position_m: [0, 0, 1.6] }), 1), null);
  assert.equal(sweptImpactContact(a, body(0, 0, { position_m: [0, 0, 4], velocity_mps: [0, 0, -3] }), 1), null);
  const impact = sweptImpactContact(a, body(0, 0, { position_m: [0, 0, 2], velocity_mps: [0, 0, -2.5] }), 0.3);
  close(impact.time_s, 0.2);
  close(impact.position_m[2], 1.55);
});

test("opening or parallel initial touches do not report an impact, but closing contact and penetration do", () => {
  const b = body(0, 0);
  assert.equal(sweptImpactContact(body(-4, 0, { velocity_mps: [-6, 0, 0] }), b, 1), null);
  assert.equal(sweptImpactContact(body(-4, 0, { velocity_mps: [0, 6, 0] }), b, 1), null);
  assert.equal(sweptImpactContact(body(-4, 0, { velocity_mps: [6, 0, 0] }), b, 1).time_s, 0);
  assert.equal(sweptImpactContact(body(-3.9, 0), b, 1).time_s, 0);
  assert.equal(sweptImpactContact(body(-4, 0, { velocity_mps: [-6, 0, 0], yaw_rate_rad_s: 1 }), b, 0.1), null);
});

test("rotating swept OBB detects an intermediate-only hit and returns an off-center witness", () => {
  const rotating = body(0, 0, { length_m: 6, width_m: 0.3, yaw_rate_rad_s: Math.PI / 2 });
  const post = body(2, 2, { length_m: 0.2, width_m: 0.2 });
  assert.equal(sweptImpactContact({ ...rotating, yaw_rate_rad_s: 0 }, post, 1), null);
  assert.equal(sweptImpactContact({ ...rotating, yaw_rad: Math.PI / 2, yaw_rate_rad_s: 0 }, post, 1), null);
  const impact = sweptImpactContact(rotating, post, 1);
  const firstAxisGap = angle => 1.9 * Math.cos(angle) - 2.1 * Math.sin(angle) - 0.15;
  assert(impact.time_s > 0.4 && impact.time_s < 0.5);
  close(firstAxisGap(impact.time_s * Math.PI / 2), 0, 2e-6);
  close(Math.hypot(...impact.normal_xy), 1);
  close(impact.position_m[0], 2.1, 2e-6);
  close(impact.position_m[1], 1.9, 2e-6);
  assert.equal(sweptImpactContact(rotating, body(2.3, 2.3, { length_m: 0.1, width_m: 0.1 }), 1), null);
});

test("a rotating flush face returns the closing end when the center witness is tangent", () => {
  const a = body(-4, 0, { yaw_rate_rad_s: 1 });
  const b = body(0, 0);
  const hit = sweptImpactContact(a, b, 0.1);
  assert.equal(hit.time_s, 0);
  assert.deepEqual(hit.position_m, [-2, -1, 0.8]);
  const swapped = sweptImpactContact(b, a, 0.1);
  assert.deepEqual(swapped.normal_xy, [-1, 0]);
  assert.deepEqual(swapped.position_m, hit.position_m);
});

test("shallow separating overlap can clear and recontact later in the same rotating sweep", () => {
  const angle = 0.2;
  const a = body(-2 - Math.cos(angle) - Math.sin(angle) + 5e-8, 0,
    { length_m: 2, width_m: 2, yaw_rad: -angle, yaw_rate_rad_s: 1 });
  const b = body(0, 0, { width_m: 5 });
  assert.equal(sweptImpactContact(a, b, 0.3), null);
  const hit = sweptImpactContact(a, b, 0.5);
  close(hit.time_s, 2 * angle, 2e-6);
  assert(hit.position_m[1] < -0.6);
});

test("a rotating corner opens when a co-contacting axis separates despite closing on another axis", () => {
  const a = body(-4, -2, { velocity_mps: [8, -6, 0], yaw_rate_rad_s: 0.1 });
  assert.equal(sweptImpactContact(a, body(0, 0), 0.1), null);
});

test("rejects nonfinite motion and invalid body extents", () => {
  assert.throws(() => sweptImpactContact(body(0, 0), body(0, 0), -0.1), /duration/);
  assert.throws(() => sweptImpactContact(body(0, 0), body(0, 0, { width_m: 0 }), 1), /width_m/);
  assert.throws(() => sweptImpactContact(body(0, 0), body(0, 0, { yaw_rate_rad_s: Infinity }), 1), /yaw_rate/);
});
