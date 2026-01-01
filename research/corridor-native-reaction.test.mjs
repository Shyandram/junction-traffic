import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";

const addon = process.env.JUNCTION_NATIVE_CORE;
const reaction = addon && createRequire(import.meta.url)(addon);

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-12, `expected ${expected}, got ${actual}`);
}

function digest(purpose, seed, id) {
  return createHash("sha256").update(`${purpose}:${seed}:${id}`).digest();
}

test("D54 samples one repeatable per-vehicle trait with a purpose-salted SHA-256", { skip: !addon }, () => {
  const seed = -17;
  const id = "car:測試";
  const priors = reaction.sampleReactionTraits(seed, id);
  const unit = bytes => bytes.readUIntBE(0, 6) / 2 ** 48;
  const timing = digest("reaction-time", seed, id);
  const radius = Math.sqrt(-2 * Math.log(1 - unit(timing)));
  const angle = 2 * Math.PI * unit(timing.subarray(6));
  close(priors.reactionTimeS, 0.4 * Math.exp(0.25 * radius * Math.cos(angle)));
  close(priors.brakeJerkMps3, 8 + 2 * (2 * unit(digest("brake-jerk", seed, id)) - 1));
  close(priors.predictionHorizonS, 0.5 + 0.1 * (2 * unit(digest("intrusion-horizon", seed, id)) - 1));
  close(priors.intrusionSpeedThresholdMps, 0.2 + 0.05 * (2 * unit(digest("intrusion-speed", seed, id)) - 1));
  close(priors.sidestepProbability, 0.15 + 0.1 * (2 * unit(digest("sidestep-probability", seed, id)) - 1));
  assert.deepEqual(reaction.sampleReactionTraits(seed, id), priors);
  assert.notEqual(reaction.sampleReactionTraits(seed + 1, id).reactionTimeS, priors.reactionTimeS);
  assert.notEqual(reaction.sampleReactionTraits(seed, "car:other").reactionTimeS, priors.reactionTimeS);
});

test("R3(a) applies the unexpected-event shift only to exogenous events", { skip: !addon }, () => {
  const delay = reaction.adjustReactionDelay;
  close(delay(0.4, false, false, 0.2), 0.4);
  close(delay(0.4, false, true, 0.2), 0.4);
  close(delay(0.4, true, false, 0.2), 0.4);
  close(delay(0.4, true, true, 0.2), 0.6);
  close(delay(0.4, true, true, 0), 0.4);
});

test("perception releases an event at exactly four 100 ms steps", { skip: !addon }, () => {
  const eventAt = 1_100_000_000;
  const step = 100_000_000;
  const dueAt = reaction.perceptionDueNs(eventAt, 0.4);
  assert.equal(dueAt, eventAt + 4 * step);
  const queue = Float64Array.of(dueAt + 1, dueAt, eventAt, dueAt);
  assert.deepEqual([...reaction.duePerceptions(queue, eventAt - 1)], []);
  for (let i = 0; i < 4; ++i) {
    assert.deepEqual([...reaction.duePerceptions(queue, eventAt + i * step)], [2]);
  }
  assert.deepEqual([...reaction.duePerceptions(queue, dueAt - 1)], [2]);
  assert.deepEqual([...reaction.duePerceptions(queue, dueAt)], [2, 1, 3]);
  assert.deepEqual([...reaction.duePerceptions(queue, dueAt + 1)], [2, 1, 3, 0]);
  assert.deepEqual([...queue], [dueAt + 1, dueAt, eventAt, dueAt]);
  assert.equal(reaction.perceptionDueNs(eventAt, 0), eventAt);
});

test("R4 integrates the jerk-limited ramp, capped hold, and stopping distance", { skip: !addon }, () => {
  const advance = reaction.advanceBrakeRamp;
  const quarter = advance(10, 0, 6, 4, 8, 0.25);
  close(quarter.brakeMps2, 2);
  close(quarter.speedMps, 10 - 0.25);
  close(quarter.distanceM, 10 * 0.25 - 8 * 0.25 ** 3 / 6);

  const rampTime = 4 / 8;
  const rampDistance = 10 * rampTime - 8 * rampTime ** 3 / 6;
  const speedAfterRamp = 10 - 8 * rampTime ** 2 / 2;
  const stopped = advance(10, 0, 6, 4, 8, 10);
  close(stopped.brakeMps2, 4);
  close(stopped.speedMps, 0);
  close(stopped.distanceM, rampDistance + speedAfterRamp ** 2 / (2 * 4));

  const lowSpeed = advance(0.25, 0, 4, 4, 8, 8);
  close(lowSpeed.speedMps, 0);
  close(lowSpeed.distanceM, 0.25 * 0.25 - 8 * 0.25 ** 3 / 6);
  close(lowSpeed.brakeMps2, 4);

  const next = advance(quarter.speedMps, quarter.brakeMps2, 6, 4, 8, 9.75);
  close(quarter.distanceM + next.distanceM, stopped.distanceM);
  close(advance(10, 4, 1, 4, 8, 1).brakeMps2, 1);
  close(advance(10, 0, 4, 4, 0, 1).distanceM, 10);
  assert.equal(advance(0.9, 3, 3, 3, 8, 1).speedMps, 0);
});

test("R1 predicts a vehicle corner before crossing and captures an interior turn maximum", { skip: !addon }, () => {
  const predict = reaction.predictIntrudingEdge;
  const angle = Math.PI / 6;
  const edge = -2.4 + 2 * Math.sin(angle) + 0.9 * Math.cos(angle);
  close(predict(-2.4, 4, angle, 0, 2, 0.9, 0), edge);
  close(predict(-2.4, 4, angle, 0, 2, 0.9, 0.5), edge + 1);
  close(predict(-2.4, 4, -angle, 0, 2, 0.9, 0.5), edge);

  // The vehicle turns through a full circle of radius two. Its outer corner
  // gets sqrt((2 + halfWidth)^2 + halfLength^2) above the circle center.
  const sweptEdge = -3 + 2 + Math.hypot(2.9, 2);
  close(predict(-3, 4, 0, 2, 2, 0.9, Math.PI), sweptEdge);
  close(predict(-3, 4, 0, -2, 2, 0.9, Math.PI), sweptEdge - 4);
  close(predict(-3, 4, 0, 1e-12, 2, 0.9, 0.1), -2.1);
});

test("R2 requires predicted crossing and sufficient inward speed after perception noise", { skip: !addon }, () => {
  const edge = reaction.predictIntrudingEdge(-2.4, 4, Math.PI / 6, 0, 2, 0.9, 0.5);
  const detects = reaction.detectsLateralIntrusion;
  assert.equal(detects(edge, 2, 0.2, 0, 0), true);
  assert.equal(detects(0, 2, 0.2, 0, 0), false);
  assert.equal(detects(edge, 0.2, 0.2, 0, 0), false);
  assert.equal(detects(edge, -2, 0.2, 0, 0), false);
  assert.equal(detects(edge, 2, 0.2, -edge, 0), false);
  assert.equal(detects(edge, 0.1, 0.2, 0, 0.15), true);
});

test("R5a chooses a feasible sidestep when braking falls short and the driver is willing", { skip: !addon }, () => {
  // arguments: stopping distance, gap, required shift, available shift, willingness probability, draw, hazard inward speed, inward limit
  const sidestep = (...args) => reaction.chooseInLaneSidestep(...args, 0, 0.2);
  assert.equal(sidestep(12, 10, 0.4, 0.4, 0.2, 0.1), true);
  assert.equal(sidestep(10, 10, 0.4, 0.4, 0.2, 0.1), false);
  assert.equal(sidestep(12, 10, 0.4, 0.39, 0.2, 0.1), false);
  assert.equal(sidestep(12, 10, 0, 0, 1, 0), false);
  assert.equal(sidestep(12, 10, 0.4, 0.4, 0.2, 0.2), false);
});

test("R5a refuses a hazard that is still moving toward the observer's lane centre", { skip: !addon }, () => {
  const choose = reaction.chooseInLaneSidestep;
  assert.equal(choose(12, 10, 0.4, 0.4, 0.2, 0.1, 0, 0.2), true, "holding");
  assert.equal(choose(12, 10, 0.4, 0.4, 0.2, 0.1, -1.5, 0.2), true, "retreating");
  assert.equal(choose(12, 10, 0.4, 0.4, 0.2, 0.1, 0.2, 0.2), true, "at the limit counts as holding");
  assert.equal(choose(12, 10, 0.4, 0.4, 0.2, 0.1, 0.5, 0.2), false, "inward faster than the limit");
  assert.equal(choose(12, 10, 0.4, 0.4, 0.2, 0.1, 1.0, 0.2), false, "a cut-in");
});
