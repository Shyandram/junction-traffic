// Regression: heavy traffic used to lock the single-lane junction for good (vehicles stopped on the exit
// crosswalk, pedestrians walked around them into the box beside a truck, and each waited for the other).
// The junction must keep completing trips: no 180 s stretch without a completed trip.
//
// Cases: the two named in the brief (user settings seed 7, heavyShare 0.15 seed 3, 1200 s) completed on the branch
// start (longest gaps 28.2 s and 74.2 s), so they only guard against regressions; the two that locked there are
// user settings seed 5 (lock from 1112 s, so 1500 s) and heavyShare 0.15 seed 2 (lock from 434 s).
import assert from "node:assert/strict";
import test from "node:test";
import { SandboxWorld } from "./engine.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

const junction = SCENARIOS.find(scene => scene.id === "junction");
const USER = { pedestrianScale: 3, motorcycleShare: 0.15, heavyShare: 0.04 };

function longestStretch(seed, settings, durationS) {
  const world = new SandboxWorld(junction, settingsFor(junction, { seed, maxFrames: 0, ...settings }));
  const marks = [0];
  let done = 0;
  while (world.time < durationS) {
    world.step({ observe: false });
    if (world.stats.completed !== done) { done = world.stats.completed; marks.push(world.time); }
  }
  marks.push(durationS);
  let longest = 0, from = 0;
  for (let i = 1; i < marks.length; i++) if (marks[i] - marks[i - 1] > longest) { longest = marks[i] - marks[i - 1]; from = marks[i - 1]; }
  return { longest, from, done };
}

for (const [name, seed, settings, duration] of [
  ["user settings", 5, USER, 1500],
  ["heavyShare 0.15", 2, { heavyShare: 0.15 }, 1200],
  ["user settings", 7, USER, 1200],
  ["heavyShare 0.15", 3, { heavyShare: 0.15 }, 1200],
]) {
  test(`${name}, seed ${seed}, ${duration} s: the junction keeps completing trips`, () => {
    const { longest, from, done } = longestStretch(seed, settings, duration);
    assert(longest < 180, `${longest.toFixed(1)} s without a completed trip from ${from.toFixed(1)} s (${done} completed)`);
  });
}
