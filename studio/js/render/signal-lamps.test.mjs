// The points that keep a lit lamp on screen when it is smaller than a few pixels (signal-lamps.js lampPoints).
import test from "node:test";
import assert from "node:assert/strict";
import { HORIZONTAL_FACE, VERTICAL_FACE, lampPoints } from "./signal-lamps.js";

test("a point for each lit lamp, just in front of its lens, facing the traffic that reads it", () => {
  // Read by traffic heading east: the face looks west.
  const [point, ...rest] = lampPoints({ base: [80, 4, 0], yaw: 0, face: HORIZONTAL_FACE }, ["red"]);
  assert.equal(rest.length, 0);
  assert.deepEqual([point.lamp, point.diameter], ["red", 0.3]);
  assert.ok(Math.abs(point.position[0] - (80 - HORIZONTAL_FACE.depth - 0.05)) < 0.02, "in front of the lens");
  assert.ok(Math.abs(point.position[1] - 4.39) < 1e-9, "the red lamp is the driver's leftmost");
  assert.equal(point.position[2], 5.15);
  assert.deepEqual(point.normal.map(v => Math.round(v) + 0), [-1, 0, 0]);
});

test("two lit lamps give two points, none lit none", () => {
  assert.equal(lampPoints({ base: [0, 0, 1], yaw: Math.PI / 2, face: VERTICAL_FACE }, ["red", "yellow"]).length, 2);
  assert.deepEqual(lampPoints({ base: [0, 0, 1], yaw: 0, face: VERTICAL_FACE }, []), []);
});
