import assert from "node:assert/strict";
import test from "node:test";
import { replaceBuildings } from "../scenery/city-model.js";
import { STRIDE } from "./geometry.js";
import { buildScenery } from "./scenery.js";

// A 10 m cube with a ridged top, 0.1 m to a unit of the cut's degrees.
const unit = 10;
const v = [[0, 0, 0], [100, 0, 0], [100, 100, 0], [0, 100, 0], [0, 0, 1000], [100, 0, 1000], [100, 100, 1000], [0, 100, 1000], [0, 50, 1400], [100, 50, 1400]].flat();
const shape = { o: [0, 0], v, wall: [[0, 1, 5, 4], [1, 2, 6, 9, 5], [2, 3, 7, 6], [3, 0, 4, 8, 7]], roof: [[4, 5, 9, 8], [8, 9, 6, 7]] };
const project = (lat, lon) => [lon * 1e7 / unit, lat * 1e7 / unit];
const scenery = (shapes, height_m = 12) => {
  const made = { origin: { lat: 0, lon: 0 }, attribution: "", buildings: [], areas: [], water: [], railways: [], barriers: [], trees: [], lamps: [], sidewalks: [], crossings: [], roads: [], passages: [], street: { country: "other", things: [] } };
  replaceBuildings(made, { credit: "model", buildings: [{ id: "a", use: "401", height_m, floors: 3, ring: [[0, 0], [1e-5, 0], [1e-5, 1e-5], [0, 1e-5]] }], ...(shapes && { shapes }) }, project);
  return made;
};
function corners(built) {
  const out = [];
  for (let i = 0; i < built.solids.length; i += STRIDE) out.push([...built.solids.subarray(i, i + 6)]);
  return out;
}

test("a building with the model's surfaces is drawn with its ridge and gables, each turned outwards; one without is a block", () => {
  const block = scenery(null), real = scenery({ a: shape });
  assert.equal(block.buildings[0].shape, undefined);
  assert.match(real.city_model.words, /1 棟連屋頂與外牆的形狀也是模型的/);
  const drawn = corners(buildScenery(real)), top = Math.max(...drawn.map(p => p[2]));
  assert.ok(Math.abs(top - 14) < 1e-4, `the ridge, ${top}`);
  assert.ok(Math.abs(Math.max(...corners(buildScenery(block)).map(p => p[2])) - 12) < 0.01);
  const outward = drawn.filter(p => p[2] > 1).filter(([x, y, z, nx, ny, nz]) => (x - 5) * nx + (y - 5) * ny + (z - 5) * nz > 0);
  assert.equal(outward.length, drawn.filter(p => p[2] > 1).length);
  assert.ok(drawn.some(([, y, z, , ny, nz]) => Math.abs(z - 14) < 1e-4 && y > 4 && y < 6 && nz > 0.7 && Math.abs(ny) > 0.3), "sloping");
});

test("a tower on a low block takes its storeys to the top of its walls", () => {
  assert.equal(scenery({ a: shape }).buildings[0].height, 12, "a gable a little over the block does not count");
  assert.equal(scenery({ a: shape }, 8).buildings[0].height, 14);
  assert.equal(scenery(null, 8).buildings[0].height, 8);
});
