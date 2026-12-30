import assert from "node:assert/strict";
import test from "node:test";
import { ringTest } from "./ring-test.js";

const every = ([x, y], ring) => ring.reduce((hit, [ax, ay], i) => {
  const [bx, by] = ring.at(i - 1);
  return (ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax ? !hit : hit;
}, false);

test("the slab test answers as the plain loop does, at every point, corners and level edges included", () => {
  const star = Array.from({ length: 301 }, (_, i) => [(10 + 7 * (i % 3)) * Math.cos(i / 301 * 2 * Math.PI), (10 + 7 * (i % 5)) * Math.sin(i / 301 * 2 * Math.PI)]);
  for (const ring of [star, [[0, 0], [4, 0], [4, 4], [0, 4]], [[1, 2], [3, 2], [5, 2]]]) {
    const has = ringTest(ring);
    for (let x = -30; x <= 30; x += 0.5) for (let y = -30; y <= 30; y += 0.5) assert.equal(has([x, y]), every([x, y], ring), `${x},${y}`);
    for (const corner of ring) assert.equal(has(corner), every(corner, ring), `corner ${corner}`);
  }
});
