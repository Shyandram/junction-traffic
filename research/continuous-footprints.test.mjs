import assert from "node:assert/strict";
import test from "node:test";

import * as geometry from "./planar-footprints.mjs";

const pose = (x, y, yaw_rad = 0, z = 0, dimensions = {}) => ({
  position_m: [x, y, z], yaw_rad, length_m: 2, width_m: 1, height_m: 1.5, ...dimensions,
});
const sweep = (from, to = from) => geometry.compilePlanarSweep(from, to);
const compare = (a, b) => geometry.comparePlanarSweeps(a, b);

test("detects translation across a stationary body between separated frames", () => {
  const result = compare(sweep(pose(-4, 0), pose(4, 0)), sweep(pose(0, 0)));
  assert.equal(result.status, "overlap");
  assert.equal(result.fraction, 0.5);
});

test("checks simultaneous three-dimensional overlap instead of overlapping swept unions", () => {
  const a = sweep(pose(-4, 0), pose(4, 0));
  assert.equal(compare(a, sweep(pose(0, 0, 0, 5))).status, "clear");
  assert.equal(compare(a, sweep(pose(0, 0, 0, 7), pose(0, 0, 0, 0))).status, "clear");
  assert.equal(compare(a, sweep(pose(0, 1))).status, "clear");
  assert.equal(compare(a, sweep(pose(0, 0.5, 0, 3), pose(0, 0.5, 0, -3))).status, "overlap");
  assert.equal(compare(a, sweep(pose(0, 0.5, 0, -3), pose(0, 0.5, 0, 3))).status, "overlap");
});

test("interpolates a turning footprint and takes the short arc across the yaw seam", () => {
  const short = { length_m: 0.2, width_m: 0.2 };
  const narrow = { length_m: 4, width_m: 0.4 };
  const turn = sweep(pose(0, 0, 0, 0, narrow), pose(0, 0, Math.PI / 2, 0, narrow));
  assert.equal(compare(turn, sweep(pose(1.2, 1.2, 0, 0, short))).status, "overlap");
  assert.equal(compare(turn, sweep(pose(-1.2, 1.2, 0, 0, short))).status, "clear");
  const seam = sweep(pose(0, 0, Math.PI - 0.1, 0, narrow), pose(0, 0, -Math.PI + 0.1, 0, narrow));
  assert.equal(compare(seam, sweep(pose(0, 1.2, 0, 0, short))).status, "clear");
});
