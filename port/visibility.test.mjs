// Line of sight from the driven car (port/visibility.mjs): pure geometry, no core needed.
import assert from "node:assert/strict";
import test from "node:test";

import { blocks, markVisibility } from "./visibility.mjs";

const car = (id, x, y, height = 1.5) => ({ id, position_m: [x, y, 0], yaw_rad: 0, length_m: 4, width_m: 2, height_m: height });
const square = (x, y, half) => [[x - half, y - half], [x + half, y - half], [x + half, y + half], [x - half, y + half]];
const see = (agents, buildings = null) => {
  const objects = structuredClone(agents.filter(row => row.id !== "ego"));
  const block = markVisibility({ buildings }, agents[0], agents, objects);
  return { block, by: Object.fromEntries(objects.map(row => [row.id, row.visible ? true : row.hidden_by])) };
};

test("a sight line passes through a prism only between its heights", () => {
  assert.equal(blocks([0, 0, 1.2], [10, 0, 1.2], square(5, 0, 1), 0, 3), true);
  assert.equal(blocks([0, 0, 1.2], [10, 0, 1.2], square(5, 0, 1), 0, 1), false);
  assert.equal(blocks([0, 0, 1.2], [10, 0, 1.2], square(5, 5, 1), 0, 3), false);
});

test("a car behind a tall vehicle is hidden, one behind a low car or beside it is seen", () => {
  const behindTruck = see([car("ego", 0, 0), car("truck", 10, 0, 3.5), car("far", 20, 0)]);
  assert.deepEqual(behindTruck.by, { truck: true, far: "truck" });
  // The eye (1.2 m) looks over nothing: a 1.0 m body hides no roof 1.5 m up.
  assert.equal(see([car("ego", 0, 0), car("low", 10, 0, 1.0), car("far", 20, 0)]).by.far, true);
  assert.equal(see([car("ego", 0, 0), car("truck", 10, 0, 3.5), car("side", 20, 10)]).by.side, true);
});

test("a building hides what is behind it, and the reply says when there is no building data", () => {
  const ring = square(10, 0, 3);
  const scene = [{ ring, low: 0, high: 9, box: [7, -3, 13, 3] }];
  const result = see([car("ego", 0, 0), car("far", 20, 0)], scene);
  assert.deepEqual(result.by, { far: "building" });
  assert.equal(result.block.buildings, 1);
  assert.equal(see([car("ego", 0, 0), car("far", 20, 0)]).block.buildings, "no_data");
});
