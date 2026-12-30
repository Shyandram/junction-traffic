import assert from "node:assert/strict";
import test from "node:test";
import { LightMaps, SHADE_ANGLES, SHADE_ROWS, glowGrid, lit, shadeRow, shopSources } from "./lamp-shade.js";

const block = (x0, y0, x1, y1, top) => ({ footprint: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], height: top, min_height: 0 });
const lamp = [0, 0, 6];
const row = buildings => shadeRow(lamp, buildings, 0);

test("a building stops a lamp's light: nothing behind it is lit, what is before it and beside it is", () => {
  const r = row([block(5, -10, 10, 10, 9)]);
  assert.equal(r.length, SHADE_ANGLES * 4);
  assert(lit(r, lamp, [4, 0, 0]), "the street before the wall");
  assert(lit(r, lamp, [5, 0, 3]), "the wall that faces the lamp");
  assert(!lit(r, lamp, [15, 0, 0]), "the street behind the building");
  assert(!lit(r, lamp, [10.1, 0, 2]), "its far wall");
  assert(lit(r, lamp, [-15, 0, 0]));
  assert(lit(r, lamp, [15, 40, 0]));
});

test("light goes over a low wall, and a taller building behind it still stops it", () => {
  const r = row([block(5, -10, 5.3, 10, 2), block(15, -10, 20, 10, 12)]);
  assert(!lit(r, lamp, [6, 0, 0]), "in the low wall's shadow");
  assert(lit(r, lamp, [12, 0, 0]), "past the shadow the lamp is seen over the wall");
  assert(!lit(r, lamp, [24, 0, 0]), "but not through the tall building");
});

test("the building a lamp hangs on does not darken it, and a raised part does not block the ground", () => {
  assert(lit(row([block(-1, -1, 1, 1, 9)]), lamp, [10, 0, 0]));
  assert(lit(row([{ ...block(5, -10, 10, 10, 9), min_height: 4 }]), lamp, [15, 0, 0]));
});

const sign = { kind: "fascia", center: [0, 0.1, 3.3], out: [0, 1], w: 4, h: 1, lit: true, bg: "#f4f2ea" };
test("every shop's lit sign is a light source; an unlit one and a side sign are not", () => {
  const sources = shopSources([sign, { ...sign, lit: false }, { ...sign, kind: "blade" }]);
  assert.equal(sources.length, 1);
  assert.equal(sources[0].width, 4);
});

test("a shop front lights the pavement before it, fading with distance, and nothing through a wall", () => {
  const wall = block(-20, -6, 20, 0, 9), across = block(-20, 3, 20, 4, 9);
  const at = (grid, x, y) => { const i = Math.floor((x - grid.x0) / grid.cell), j = Math.floor((y - grid.y0) / grid.cell);
    return i < 0 || j < 0 || i >= grid.width || j >= grid.height ? 0 : grid.data[(j * grid.width + i) * 4]; };
  const open = glowGrid(shopSources([sign]), [wall]);
  assert(at(open, 0, 1) > 30 && at(open, 0, 1) > at(open, 0, 4) && at(open, 0, 4) > 0);
  assert.equal(at(open, 0, -8), 0, "behind the shop");
  const shut = glowGrid(shopSources([sign]), [wall, across]);
  assert(at(shut, 0, 1) > 30);
  assert.equal(at(shut, 0, 5), 0, "the house across stops it");
  assert.equal(glowGrid([], [wall]), null);
});

test("a wall the lamp grazes is lit evenly, on it and just before it, not in stripes", () => {
  const near = [0, -2, 6], r = shadeRow(near, [block(-30, 0, 30, 5, 9)], 0);
  for (let x = 0; x <= 20; x += 0.25) {
    assert(lit(r, near, [x, 0, 1]), `on the wall at ${x}`);
    assert(lit(r, near, [x, -0.3, 0]), `before the wall at ${x}`);
    assert(!lit(r, near, [x, 7, 0]), `behind the house at ${x}`);
  }
});

test("houses of different heights along a grazed wall leave no dark streak where one meets the next", () => {
  const near = [0, -2, 6], houses = Array.from({ length: 10 }, (_, i) => block(-30 + i * 6, 0, -24 + i * 6, 5, i % 2 ? 12 : 9));
  const r = shadeRow(near, houses, 0);
  for (let x = 0; x <= 15; x += 0.1) for (const z of [0.5, 3, 5.5]) assert(lit(r, near, [x, 0, z], [0, -1, 0]), `on the wall at ${x.toFixed(1)}, ${z}`);
});

test("the lamp rows: none when buildings are hidden, and one frame's rows are never reused within it", () => {
  const calls = [], gl = new Proxy({}, { get: (_, name) => /^[A-Z_0-9]+$/.test(name) ? 0 : (...args) => (calls.push([name, ...args]), {}) });
  const maps = new LightMaps(gl);
  maps.setBuildings([block(5, -10, 10, 10, 9)], 0);
  const lamps = count => Float32Array.from({ length: count * 4 }, (_, i) => i % 4 === 0 ? i : 0);
  const hidden = lamps(2);
  maps.assign(hidden, 2, false);
  assert.deepEqual([hidden[3], hidden[7]], [-1, -1]);
  maps.assign(lamps(SHADE_ROWS - 1), SHADE_ROWS - 1);
  const next = new Float32Array([9000, 0, 6, 0, 0, 0, 6, 0]); // one new lamp, then one seen before
  maps.assign(next, 2);
  assert.notEqual(next[3], next[7]);
});
