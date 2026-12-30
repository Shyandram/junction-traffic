import assert from "node:assert/strict";
import test from "node:test";
import { roofOver } from "./roof-shape.js";

const size = points => Math.abs(points.reduce((sum, p, i) => { const q = points[(i + 1) % points.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
const covered = roof => [...roof.planes.map(p => p.points), ...roof.flats].reduce((sum, points) => sum + size(points), 0);
const box = [[0, 0], [12, 0], [12, 8], [0, 8]], every = ring => ring.map(() => true);

test("hips on all sides, or gables on the walls that stay upright", () => {
  assert.equal(roofOver(box, every(box), { pitch: 1 }).rise, 4);
  const gabled = roofOver(box, [true, false, true, false], { pitch: 0.5 });
  assert.equal(gabled.rise, 2);
  assert.deepEqual([...new Set(gabled.planes.map(p => p.edge))].sort(), [0, 2]);
  assert.deepEqual([...new Set(gabled.uprights.map(p => p.edge))].sort(), [1, 3]);
  const ridge = gabled.planes.flatMap(p => p.points).filter(p => p[2] > 1.99);
  assert(ridge.every(p => Math.abs(p[1] - 4) < 1e-6), "the ridge lies half way");
});

test("an L with a wing has a valley, and the pieces cover it exactly once", () => {
  const ring = [[0, 0], [12, 0], [12, 5], [5, 5], [5, 14], [0, 14]], roof = roofOver(ring, every(ring), { pitch: 1 });
  assert(Math.abs(covered(roof) - 105) < 0.01);
  assert(Math.abs(roof.rise - 2.5) < 0.01);
});

test("skewed, notched and stepped outlines are covered too; an upper limit leaves a flat top", () => {
  for (const ring of [[[0, 0], [14, 1], [13, 9], [-1, 7.6]], [[0, 0], [9, 0], [9, 3], [8, 3], [8, 9], [9.4, 9], [9.4, 13], [0, 13]], [[0, 0], [6, 0], [6, -1], [9, -1], [9, 0], [16, 0], [16, 10], [0, 10]]]) {
    const roof = roofOver(ring, every(ring), { pitch: 0.8 });
    assert(roof && Math.abs(covered(roof) - size(ring)) < 0.02 * size(ring));
  }
  const low = roofOver(box, every(box), { pitch: 1, most: 2 });
  assert.equal(low.rise, 2);
  assert(Math.abs(size(low.flats[0]) - 8 * 4) < 1e-6);
});

test("a gabled house whose long walls are not quite parallel keeps its gables", () => {
  const roof = roofOver([[208.2, 142.3], [212.4, 139.6], [220.9, 153.5], [217, 156.2]], [false, true, false, true], { pitch: 1 });
  assert.deepEqual([...new Set(roof.uprights.map(p => p.edge))].sort(), [0, 2]);
});

test("an outline it cannot do gives null, not a broken roof", () => {
  assert.equal(roofOver(box, box.map(() => false), { pitch: 1 }), null);
  assert.equal(roofOver([[0, 0], [1, 0]], [true, true], { pitch: 1 }), null);
});
