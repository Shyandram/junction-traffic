import assert from "node:assert/strict";
import test from "node:test";
import { roofPlan } from "./building-roofs.js";

const ring = [[0, 0], [18, 0], [18, 14], [0, 14]];
const facts = { kind: "residential", storeys: 4, seed: 0.37, front: [1, 0] };
const corners = part => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) =>
  [part.x + part.u[0] * s * part.w / 2 - part.u[1] * t * part.d / 2, part.y + part.u[1] * s * part.w / 2 + part.u[0] * t * part.d / 2]);
const inRing = ([x, y], [w, h]) => x > 0.2 && x < w - 0.2 && y > 0.2 && y < h - 0.2;

const inL = ([x, y]) => x > 0 && y > 0 && x < 50 && y < 40 && (x < 12 || y < 12);

test("Taiwanese house roofs stay inside the parapet and are always the same", () => {
  for (let i = 0; i < 20; i++) {
    const parts = roofPlan(ring, { ...facts, seed: i / 20 });
    assert(parts.every(p => corners(p).every(c => inRing(c, [18, 14]))), "nothing overhangs");
    assert.deepEqual(roofPlan(ring, { ...facts, seed: i / 20 }), parts);
  }
});

test("the houses of a row are not stamped alike: some have no tank or two, some no stair house", () => {
  const houses = [];
  for (let i = 0; i < 30; i++) {
    const parts = roofPlan(ring, { ...facts, seed: i / 30 });
    for (let k = 0; k < 4; k++) {
      const own = parts.filter(p => p.x > k * 4.5 && p.x <= (k + 1) * 4.5);
      houses.push({ stair: own.find(p => p.type === "stair"), tanks: own.filter(p => p.type === "tank") });
    }
  }
  const share = f => houses.filter(f).length / houses.length;
  assert(share(h => !h.stair) > 0.05 && share(h => !h.stair) < 0.35);
  assert(share(h => h.tanks.length === 0) > 0.05 && share(h => h.tanks.length === 2) > 0.08);
  const stairs = houses.filter(h => h.stair).map(h => h.stair);
  assert(new Set(stairs.map(p => p.y.toFixed(1))).size > 8, "not all at one depth");
  assert(new Set(stairs.map(p => p.h.toFixed(1))).size > 3);
  const tanks = houses.flatMap(h => h.tanks);
  assert(new Set(tanks.map(p => p.form)).size >= 2 && new Set(tanks.map(p => p.h.toFixed(1))).size > 3);
});

test("a large irregular outline has parts along each of its long sides", () => {
  const corner = [[0, 0], [50, 0], [50, 12], [12, 12], [12, 40], [0, 40]];
  for (let i = 0; i < 10; i++) {
    const parts = roofPlan(corner, { ...facts, seed: i / 10 });
    assert(parts.some(p => p.x > 24), "the arm along the street");
    assert(parts.some(p => p.y > 22), "the other arm");
    assert(parts.every(p => corners(p).every(inL)));
    assert(parts.filter(p => p.type === "stair").length <= 7);
  }
});

test("some houses have a sheet-metal addition; sheds, factories and towers have none of it", () => {
  const sheds = Array.from({ length: 20 }, (_, i) => roofPlan(ring, { ...facts, seed: i / 20 })).flat().filter(p => p.type === "shed");
  assert(sheds.length > 25 && sheds.length < 70);
  for (const kind of ["industrial", "warehouse", "shed", "school", "temple"]) assert.deepEqual(roofPlan(ring, { ...facts, kind }), []);
  assert.deepEqual(roofPlan(ring, { ...facts, storeys: 20 }), []);
  assert.deepEqual(roofPlan(ring, { ...facts, storeys: 1 }), []);
});

test("a narrow house alone under its outline still gets its addition", () => {
  const narrow = [[0, 0], [4, 0], [4, 16], [0, 16]];
  const sheds = Array.from({ length: 40 }, (_, i) => roofPlan(narrow, { ...facts, seed: i / 40 })).flat().filter(p => p.type === "shed");
  assert(sheds.length > 15);
});

test("on a shallow plot an addition takes a whole house's roof", () => {
  const shallow = [[0, 0], [18, 0], [18, 6], [0, 6]];
  const sheds = Array.from({ length: 20 }, (_, i) => roofPlan(shallow, { ...facts, seed: i / 20 })).flat().filter(p => p.type === "shed");
  assert(sheds.length > 15 && sheds.length < 60);
});

test("nothing is put where an odd outline leaves no roof", () => {
  const triangle = [[0, 0], [5, 0], [0, 5]];
  assert(roofPlan(triangle, facts).every(p => corners(p).every(([x, y]) => x > 0 && y > 0 && x + y < 5)));
});
