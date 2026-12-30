import assert from "node:assert/strict";
import test from "node:test";

import { clearTarget } from "./card-place.js";

test("a point a tray covers is moved to the middle of the largest clear part of the view", () => {
  const phone = { left: 0, top: 160, right: 390, bottom: 600 };
  assert.deepEqual(clearTarget([195, 400], phone, { left: 0, top: 320, right: 390, bottom: 600 }), [195, 240]);
  assert.equal(clearTarget([195, 220], phone, { left: 0, top: 320, right: 390, bottom: 600 }), null); // already clear
  const desk = { left: 0, top: 60, right: 1280, bottom: 600 };
  assert.deepEqual(clearTarget([640, 300], desk, { left: 200, top: 120, right: 610, bottom: 590 }), [945, 330]); // at its edge counts
  assert.equal(clearTarget([900, 300], desk, { left: 200, top: 120, right: 610, bottom: 590 }), null);
  assert.equal(clearTarget([640, 300], desk, null), null);
});
