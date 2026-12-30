import assert from "node:assert/strict";
import test from "node:test";
import { Renderer } from "./renderer.js";

// The renderer's resolution chooser fed `count` frames of `ms` each, on a clock of its own.
function run(state, ms, count) {
  const real = performance.now;
  try {
    for (let i = 0; i < count; i++) {
      state.clock += ms;
      performance.now = () => state.clock;
      Renderer.prototype.adapt.call(state, ms);
    }
  } finally { performance.now = real; }
  return state.resolutionScale;
}
const start = () => ({ clock: 0, quality: "auto", frameMs: 0, resolutionScale: 1 });

test("auto quality: a slow spell lowers the resolution and a 60 Hz screen that keeps up gets it back", () => {
  const state = start();
  assert.ok(run(state, 40, 300) <= 0.55, "slow frames lower it");
  assert.ok(run(state, 1000 / 60, 1200) >= 0.99, "frames at the screen's own 60 Hz restore it");
});

test("auto quality: one long stall while a place loads does not count", () => {
  const state = start();
  run(state, 1000 / 60, 60);
  assert.equal(run(state, 2000, 1), 1);
  assert.equal(run(state, 1000 / 60, 120), 1);
});

test("auto quality: a machine that is always very slow still lowers its resolution", () => {
  const state = start();
  assert.ok(run(state, 800, 40) <= 0.55);
});

test("auto quality: when one step up is too much for a 60 Hz screen it does not go up and down for ever", () => {
  const state = start(), seen = [];
  state.resolutionScale = 0.8;
  for (let i = 0; i < 6000; i++) seen.push(run(state, state.resolutionScale > 0.82 ? 1000 / 30 : 1000 / 60, 1));
  const late = seen.slice(3000), changes = late.filter((value, i) => i && value !== late[i - 1]).length;
  assert.ok(changes <= 4, `${changes} changes in the last fifty seconds`);
});
