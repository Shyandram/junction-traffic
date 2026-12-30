// At a real place the road signs are placed after the first picture, a sign at a time, and stand where they stood.
import assert from "node:assert/strict";
import test from "node:test";
import { Renderer } from "./renderer.js";
import { carriageway, carriagewaySteps } from "./signal-places.js";
import { placeSigns, placeSignsSteps } from "./sign-places.js";
import { drain, Job } from "./deferred.js";

const map = { lanes: [{ id: "a", centerline_m: [[-60, 0, 0], [60, 0, 0]], width_m: 3.5 }, { id: "b", centerline_m: [[0, -60, 0], [0, 60, 0]], width_m: 3.5 }] };
const signs = Array.from({ length: 6 }, (_, i) => ({ code: "speed", value: 30, at: [-40 + i * 12, 0, 0], travel: 0, evidence: "mapped" }));
const input = { signs, map, scenery: null, country: "TW", groundZ: 0 };

test("placing in steps places what placing at once places", () => {
  const steps = placeSignsSteps(input);
  let pauses = 0, step = steps.next();
  while (!step.done) { pauses++; step = steps.next(); }
  assert.ok(pauses >= signs.length, `${pauses} pauses`);
  assert.deepEqual(step.value, placeSigns(input));
  assert.ok(step.value.posts.length > 0);
});

test("the road surfaces filed in steps answer as those filed at once", () => {
  const a = drain(carriagewaySteps(map, () => 3.5)), b = carriageway(map, () => 3.5);
  for (const p of [[0, 0, 0], [20, 3, 0], [20, 9, 0]]) assert.equal(a(p, 1), b(p, 1));
});

test("with a place's surroundings the signs wait for the job that follows the first picture", () => {
  const asked = [];
  const renderer = Object.create(Renderer.prototype);
  Object.assign(renderer, { scenery: {}, sceneSerial: 1, scenerySerial: 1, scene: { map }, built: { groundZ: 0 }, street: { data: null }, assumedLamps: [],
    shopSigns: { setSigns() {} }, detailChunks: [],
    signs: { key: null, clear() { asked.push("clear"); }, setData() { asked.push("at once"); },
      *setDataSteps(key) { asked.push("placing"); yield; asked.push("placed " + key); } },
    shopInput() { asked.push("shops"); return {}; }, *shopSteps() { return {}; }, showShops() { asked.push("shown"); this.sceneryJob = null; } });
  renderer.groundStage = "houses";
  renderer.groundJob = new Job((function* () { asked.push("houses"); })(), () => { renderer.groundJob = null; });
  renderer.updateSigns();
  assert.deepEqual(asked.splice(0), ["clear"]);
  assert.equal(renderer.finishing, true);
  assert.equal(renderer.finishingWhat, "signs");
  renderer.finishScenery();
  // The road signs first: they stand beside the road looked at, the houses still to come are far off.
  assert.deepEqual(asked, ["placing", "placed 1|1", "houses", "shops", "shown"]);
});
