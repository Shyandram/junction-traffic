import assert from "node:assert/strict";
import test from "node:test";

import { SensorCamera, sensorSpec } from "./sensor-camera.js";
import { project } from "./sensor-geometry.mjs";

const spec = sensorSpec({ name: "a", width: 960, height: 640, fx: 900, fy: 820, cx: 431.5, cy: 350.25, forward_m: 1.1, left_m: -0.7, up_m: 1.6, yaw_rad: 0.2, pitch_rad: -0.15, roll_rad: 0.1 });
const body = { position_m: [120, -80, 12], yaw_rad: 2.4, pitch_rad: 0.08, roll_rad: -0.05 };

test("the drawing matrix is the pinhole of the definition", () => {
  const camera = new SensorCamera(spec, body), m = camera.update();
  for (const point of [[110, -70, 12], [90, -50, 15], [100, -75, 11]]) {
    const [x, y, , w] = [0, 1, 2, 3].map(row => m[row] * point[0] + m[4 + row] * point[1] + m[8 + row] * point[2] + m[12 + row]);
    const [u, v] = project(point, body, spec);
    assert.ok(Math.abs((x / w + 1) / 2 * spec.width - u) < 0.01 && Math.abs((1 - y / w) / 2 * spec.height - v) < 0.01, `${point}`);
  }
});

test("what a camera leaves out is filled in, and what cannot be drawn is refused", () => {
  const plain = sensorSpec({ name: "road", width: 1928, height: 1208, fx: 2648, up_m: 1.2 });
  assert.deepEqual([plain.cx, plain.cy, plain.fy, plain.yaw_rad], [964, 604, 2648, 0]);
  assert.throws(() => sensorSpec({ name: "road", width: 1928, height: 1208, up_m: 1.2 }), /f[xy] must be a number/);
  assert.throws(() => sensorSpec({ ...plain, width: 0 }), /width/);
  assert.throws(() => sensorSpec({ ...plain, hfov: 1 }), /unknown field hfov/);
  assert.throws(() => sensorSpec({ ...plain, name: "" }), /name/);
});
