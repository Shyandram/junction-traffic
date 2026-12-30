// The paving of a junction is laid by walking each path once, not from its start for every step along it.
import assert from "node:assert/strict";
import test from "node:test";
import { junctionFill } from "./junction-paving.js";
import { poseAlong, polylineLength } from "./geometry.js";

test("a path's points are read a few times each, not once for every step past them", () => {
  let reads = 0;
  const points = Array.from({ length: 60 }, (_, i) => [i, Math.sin(i / 9) * 4, 0]);
  const path = new Proxy(points, { get: (target, key) => { if (/^\d+$/.test(String(key))) reads++; return target[key]; } });
  assert.ok(junctionFill([{ path, width: 4 }]).length > 0);
  assert.ok(reads < 1000, `${reads} points read`);
});

test("the paving covers each strip along its whole middle", () => {
  let seed = 3;
  const next = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let k = 0; k < 30; k++) {
    const strips = Array.from({ length: 4 }, () => {
      let x = next() * 20, y = next() * 20;
      return { path: Array.from({ length: 2 + (next() * 8 | 0) }, (_, i) => [x += i % 3 ? next() * 6 - 3 : 0, y += next() * 5 - 2, 0]), width: 2 + next() * 2 };
    });
    const rects = junctionFill(strips), inside = ([x, y]) => rects.some(([[x0, y0], [x1, y1]]) => x >= x0 - 0.8 && x <= x1 + 0.8 && y >= y0 - 0.8 && y <= y1 + 0.8);
    for (const { path } of strips) for (let i = 1; i < 10; i++) assert.ok(inside(poseAlong(path, polylineLength(path) * i / 10).position));
  }
});
