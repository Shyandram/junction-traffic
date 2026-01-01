import assert from "node:assert/strict";
import test from "node:test";

import { distance2, fillet, minRadius, polylineDistance, withLinearZ } from "./geometry.mjs";

test("a right-angle fillet is tangent to both lines and ends on them exactly", () => {
  // incoming east along y=0 from x=-20, outgoing south along x=5 starting at y=-10 (right turn)
  const a = [-20, 0], ha = [1, 0], b = [5, -10], hb = [0, -1];
  const result = fillet(a, ha, b, hb, 8);
  assert.ok(result.ok);
  assert.deepEqual(result.path[0], a);
  assert.deepEqual(result.path.at(-1), b);
  assert.ok(Math.abs(result.tangent - 8) < 1e-12);
  assert.deepEqual(result.start.map(v => Math.round(v * 1e9) / 1e9), [-3, 0]);
  assert.deepEqual(result.end.map(v => Math.round(v * 1e9) / 1e9), [5, -8]);
  // every sampled arc point is exactly `radius` from the centre, so the arc is a true circle
  for (const point of result.path.filter(p => p[0] > -3 && p[1] > -8 && p !== a)) {
    assert.ok(Math.abs(distance2(point, result.centre) - 8) < 1e-9);
  }
  // first and last segments lie along the two lane lines (tangency to < 1 mm)
  assert.ok(Math.abs(result.path[1][1] - 0) < 1e-3 && Math.abs(result.path.at(-2)[0] - 5) < 1e-3);
  // arc sampled at most 1 m apart
  for (let i = 1; i < result.path.length; i++) assert.ok(distance2(result.path[i - 1], result.path[i]) <= 1.0001 || i === 1 || i === result.path.length - 1);
});

test("a left turn bends the other way and the arc is tangent at the start", () => {
  const result = fillet([-20, 0], [1, 0], [5, 10], [0, 1], 8);
  assert.ok(result.ok);
  assert.ok(result.theta > 0);
  const [first, second] = [result.path[0], result.path[1]];
  assert.ok(Math.abs(second[1] - first[1]) < 1e-3, "leaves along the incoming line");
  assert.ok(result.path.every(point => point[1] >= -1e-9));
});

test("an arc that cannot fit is refused rather than distorted", () => {
  const result = fillet([-1, 0], [1, 0], [5, -10], [0, -1], 8);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "does_not_fit");
  assert.equal(fillet([0, 0], [1, 0], [10, 0], [1, 0], 5).reason, "parallel");
});

test("polyline helpers", () => {
  assert.equal(polylineDistance([[0, 0], [10, 0]], [[5, -3], [5, 3]]), 0);
  assert.ok(Math.abs(polylineDistance([[0, 0], [10, 0]], [[0, 4], [10, 4]]) - 4) < 1e-12);
  assert.ok(Math.abs(minRadius(fillet([-20, 0], [1, 0], [5, -10], [0, -1], 8).path) - 8) < 0.05);
  assert.deepEqual(withLinearZ([[0, 0], [10, 0], [20, 0]], 0, 4).map(p => p[2]), [0, 2, 4]);
});
