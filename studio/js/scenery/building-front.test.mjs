import assert from "node:assert/strict";
import test from "node:test";

import { ARCADE, groundPlan, streetFinder, taiwanHeight } from "./building-front.js";
import { wallRuns } from "../render/wall-looks.js";

// A 12 x 14 m building north of an east-west road; its south face is 8 m from the centre line.
const ring = [[0, 0], [12, 0], [12, 14], [0, 14]];
const road = (highway, y = -8) => ({ line: [[-60, y], [60, y]], tags: { highway } });
const plan = (highway, facts = {}, { streets = [road(highway)], footprints = [], shape = ring, ...options } = {}) => groundPlan(shape, wallRuns(shape),
  { kind: "yes", variation: 0.4, ...facts }, { storeys: 4, floorH: 3.25, street: streetFinder(streets, [shape, ...footprints]), ...options });

test("a face looks on to a street only when the street runs along it with nothing in between", () => {
  const finder = streetFinder([road("primary")], [ring]);
  assert.equal(finder([0, 0], [12, 0], ring).kind, "primary");
  assert.equal(finder([12, 14], [0, 14], ring), null, "the back");
  assert.equal(finder([12, 0], [12, 14], ring), null, "the side");
  const between = [[-2, -5], [14, -5], [14, -2], [-2, -2]];
  assert.equal(streetFinder([road("primary")], [ring, between])([0, 0], [12, 0], ring), null);
  assert.equal(streetFinder([road("footway")], [ring])([0, 0], [12, 0], ring), null);
});

test("a shop street gets an arcade inside the footprint, by the sizes of the building code", () => {
  const { arcade, edges } = plan("primary");
  assert.deepEqual(edges, ["shops", null, null, null]);
  assert.deepEqual(arcade.edges, [true, false, false, false]);
  // The ground floor's front is set back 3.5 m; nothing moves outward.
  assert.deepEqual(arcade.inner.map(p => p.map(v => +v.toFixed(3))), [[0, 3.5], [12, 3.5], [12, 14], [0, 14]]);
  assert(arcade.clear >= 3 && arcade.clear < 3.25);
  assert(arcade.columns.length >= 3, "one at each end and between the plots");
  for (const { x, y } of arcade.columns) {
    assert(y - ARCADE.column / 2 >= 0.15 - 1e-9, "set back from the street line");
    assert(ARCADE.depth - (y + ARCADE.column / 2) >= 2.5, "clear width of the walk");
    assert(x - ARCADE.column / 2 >= -1e-9 && x + ARCADE.column / 2 <= 12 + 1e-9);
  }
});

test("a side street, a low ground floor, a shallow plot and a school get no arcade", () => {
  const homes = plan("residential");
  assert.equal(homes.arcade, null);
  assert.deepEqual(homes.edges, ["homes", null, null, null]);
  assert(plan("residential", { shop: true }).arcade, "a mapped shop has one on any street");
  assert.equal(plan("primary", {}, { floorH: 2.7 }).arcade, null, "no 3 m of clear height");
  assert.equal(plan("primary", {}, { shape: [[0, 0], [12, 0], [12, 4], [0, 4]] }).arcade, null);
  assert.deepEqual(plan("primary", { kind: "school" }).edges, [null, null, null, null]);
  assert.equal(plan("primary", {}, { storeys: 1 }).arcade, null);
  assert.equal(plan("primary", {}, { storeys: 20 }).arcade, null);
});

test("a corner building's arcade turns the corner and columns keep off what is in the way", () => {
  const corner = plan("primary", {}, { streets: [road("primary"), { line: [[-8, -60], [-8, 60]], tags: { highway: "secondary" } }] });
  assert.deepEqual(corner.arcade.edges, [true, false, false, true]);
  assert.deepEqual(corner.arcade.inner[0].map(v => +v.toFixed(3)), [3.5, 3.5]);
  const blocked = plan("primary", {}, { blocked: x => x < 3 });
  assert(blocked.arcade.columns.every(c => c.x >= 3));
});

test("an untagged Taiwanese height gives a 4 m ground floor's worth of room: 4 m plus 3 m a storey", () => {
  assert.equal(taiwanHeight(3), 4 + 2 * 3 + 0.9);
  assert((taiwanHeight(5) - 0.9) / 5 >= 3.05);
});
