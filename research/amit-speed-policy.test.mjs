import assert from "node:assert/strict";
import test from "node:test";

import { createAmitSpeedSampler, fitAmitSpeedPolicy, predictAmitSpeedChange, scoreAmitSpeedPolicy } from "./amit-speed-policy.mjs";

const input = { type: "car", phase: "green", speed_mps: 10, leader_speed_mps: 8, gap_m: 7, stop_distance_m: 15 };

test("fits distinct vehicle models, reports held-out errors on identical coverage, and defers outside support", () => {
  const train = ["car", "motorcycle"].flatMap(type => Array.from({ length: 20 }, (_, i) => {
    const gap_m = 2 + i;
    return { ...input, type, gap_m, delta_mps: (gap_m - 10) * (type === "car" ? 0.3 : 0.1) };
  }));
  const model = fitAmitSpeedPolicy(train);
  const cases = [input, { ...input, type: "motorcycle" }].map(row =>
    ({ ...row, delta_mps: row.type === "car" ? -0.9 : -0.3 }));
  assert(predictAmitSpeedChange(model, cases[0]) < predictAmitSpeedChange(model, cases[1]));
  assert.equal(predictAmitSpeedChange(model, { ...input, gap_m: 90 }), null);
  assert.equal(predictAmitSpeedChange(model, { ...input, phase: "red" }), null);
  const report = scoreAmitSpeedPolicy(model, [...cases, { ...input, gap_m: 90, delta_mps: 2 }]);
  assert.deepEqual(Object.values(report).map(row => [row.samples, row.covered]), [[2, 1], [1, 1]]);
  for (const row of Object.values(report)) assert(row.model_mae_mps < row.persistence_mae_mps);
});

test("learning targets need consecutive observations of the same pair and phase", () => {
  const sampler = createAmitSpeedSampler({
    upstream: { line_m: [[-20, -2, 0], [-20, 2, 0]] },
    stop: { line_m: [[0, -2, 0], [0, 2, 0]], direction_xy: [1, 0] },
  }, 100_000_000);
  const actor = (id, x, speed) => ({ id, valid: true, type: "car", position_m: [x, 0, 0],
    velocity_mps: [speed, 0, 0], yaw_rad: 0, length_m: 4 });
  for (const tick of [0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]) {
    const lead = actor(tick < 8 ? "first" : "replacement", -5, 6);
    sampler.step(tick, [lead, actor("follower", -13, 8 - tick * 0.1)], tick < 11 ? "red" : "green");
  }
  const [sample, ...others] = sampler.result();
  assert.equal(others.length, 0);
  assert.equal(sample.phase, "green");
  assert.equal(sample.gap_m, 4);
  assert(Math.abs(sample.delta_mps + 0.5) < 1e-10);
});
