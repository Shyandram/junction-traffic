import assert from "node:assert/strict";
import test from "node:test";
import { STRIDE } from "./geometry.js";
import { buildScenery } from "./scenery.js";
import { underpass } from "./underpass.js";

// Over the open ramp of an underpass there is no ground, and so no water on it either (underpass.js).
test("water is cut at a trench, a mapped area of it and a mapped stream", () => {
  const trench = [[5, -10], [15, -10], [15, 30], [5, 30]];
  const water = (scenery, trenches) => {
    const flat = buildScenery(scenery, { trenches }).flat;
    let area = 0;
    for (let i = 0; i < flat.length; i += 3 * STRIDE) {
      const [a, b, c] = [0, 1, 2].map(k => flat.subarray(i + k * STRIDE, i + k * STRIDE + 2));
      area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    }
    return +area.toFixed(1);
  };
  const pond = { water: [{ polygon: [[0, 0], [20, 0], [20, 20], [0, 20]] }] }, stream = { water: [{ line: [[0, 0], [20, 0]], width: 4 }] };
  assert.equal(water(pond, []), 400);
  assert.equal(water(pond, [trench]), 200);
  assert.equal(water(stream, [trench]), 40);
});

// Where the ramp's road is under the ground the ground is open, from the first centimetres: else what lies on the ground (a
// river) runs across the foot of the ramp.
test("no ground or water lies over any part of a ramp's road that is below the ground", () => {
  const groundZ = -0.02, path = [[0, 0, 0.1], [20, 0, -0.35], [60, 0, -6]];
  const { holes } = underpass([{ path, width: 6.5 }], groundZ);
  const held = x => holes.some(hole => {
    const sides = hole.map((a, i) => { const b = hole[(i + 1) % hole.length]; return (b[0] - a[0]) * (0 - a[1]) - (b[1] - a[1]) * (x - a[0]); });
    return sides.every(v => v >= -1e-9) || sides.every(v => v <= 1e-9);
  });
  const z = x => x < 20 ? 0.1 - 0.45 * x / 20 : -0.35;
  for (let x = 0.05; x < 20; x += 0.1) if (z(x) < groundZ - 0.006) assert.ok(held(x), `ground over the road at ${x.toFixed(2)} m, ${z(x).toFixed(3)}`);
});

// A junction's paths dip a few centimetres towards a tunnel while other traffic runs level over the same ground: the ground
// there is not cut, and no parapet stands across the road.
test("the ground is not opened, and no wall stands, where a road runs level over the ramp", () => {
  const groundZ = -0.02, ramp = { path: [[0, 0, 0], [8, 0, -0.2], [30, 0, -0.2]], width: 3.5, joint: true };
  const over = { path: [[12, -20, 0], [12, 20, 0]], width: 7 };
  const near = (p, x) => Math.abs(p[0] - x) < 3.5 && Math.abs(p[1]) < 3;
  const bare = underpass([ramp], groundZ), cut = underpass([ramp], groundZ, [], [over]);
  assert.ok(bare.holes.some(hole => hole.some(p => near(p, 12))), "without the road it is open there");
  const centre = hole => [hole.reduce((t, p) => t + p[0], 0) / 4, hole.reduce((t, p) => t + p[1], 0) / 4];
  assert.deepEqual(cut.holes.map(centre).filter(([x]) => Math.abs(x - 12) < 3.5), []);
  assert.deepEqual(cut.walls.filter(([a, b]) => Math.abs((a[0] + b[0]) / 2 - 12) < 3.5), []);
  assert.ok(cut.holes.length > 0, "the rest of the ramp stays open");
  // The level end of the lane the path leaves is not a road across it.
  const before = { path: [[-30, 0, 0], [0, 0, 0]], width: 3.5 };
  assert.equal(underpass([ramp], groundZ, [], [before]).holes.length, bare.holes.length);
});
