import assert from "node:assert/strict";
import test from "node:test";

import { createCompliantContact } from "../physics/compliant-contact.js";

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);
const body = (x, vx) => ({ x, y: 0, vx, vy: 0, r: 0, yaw: 0, invMass: 1 / 1000, invInertia: 1 / 800 });

test("finite contact only pushes and conserves momentum while deforming and rebounding", () => {
  const a = body(0, 10), b = body(4, 0);
  const model = createCompliantContact(a, b, [2, 0], [1, 0], { stiffness: 125_000, restitution: 0.2 });
  const loadEnd = model.duration_s / 1.2;
  const peak = model.at(loadEnd);
  close(peak.first.vx, 5);
  close(peak.second.vx, 5);
  close(peak.force_n, 125_000 * peak.compression_m);
  for (let i = 0; i <= 30; i++) {
    const state = model.at(model.duration_s * i / 25);
    assert(state.force_n >= 0);
    close(state.first.vx + state.second.vx, 10);
    close(4 - (state.second.x - state.first.x), state.compression_m);
  }
  const release = model.at(model.duration_s);
  close(release.force_n, 0);
  close(release.second.vx - release.first.vx, 2);
  close(release.compression_m, peak.compression_m * (1 - 0.2 ** 2));
  close(model.at(model.duration_s + 0.05).force_n, 0);
});

test("the fixed contact moment transfers equal and opposite generalized impulse", () => {
  const result = createCompliantContact(body(0, 10), body(4, 0), [2, 0.5], [1, 0],
    { stiffness: 100_000, restitution: 0 }).at(1);
  close(result.first.r, -result.second.r);
  close(result.first.r, 0.5 * result.impulse_ns / 800);
  close(result.force_n, 0);
  assert(result.first.vx > 5);
});
