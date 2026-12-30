// The realistic view's vehicles and shaders are made while the page is idle, not on the click that opens a real place.
import assert from "node:assert/strict";
import test from "node:test";
import { warmRealLook } from "./warm-look.js";

const stand = () => {
  const asked = [];
  return { asked, renderer: { setTier: tier => asked.push(["tier", tier]), setRealism: on => { asked.push(["realism", on]); return on; } } };
};
const real = { realism: true, tier: "full" };

test("the tier and the shaders are made ready, and the realistic view is switched off again", () => {
  const { asked, renderer } = stand();
  assert.equal(warmRealLook(renderer, { look: real, busy: false }), true);
  assert.deepEqual(asked, [["tier", "full"], ["realism", true], ["realism", false]]);
});

test("nothing is made where a real place opens plain, or once something is open", () => {
  for (const options of [{ look: { realism: false, tier: "low" }, busy: false }, { look: real, busy: true }]) {
    const { asked, renderer } = stand();
    assert.equal(warmRealLook(renderer, options), false);
    assert.deepEqual(asked, []);
  }
});
