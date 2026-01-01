import assert from "node:assert/strict";
import test from "node:test";
import * as sampler from "./sampler.js";
import { RESAMPLING, decide, drawLatents, drawValue } from "./sampler.js";
import { buildPurposes } from "./purposes.js";
import { createStream } from "./streams.js";

// test fixtures, not model values: a probit decision quantity with median 2 and sigma 0.5, and seed 11
const fixtureQuantities = [{ engine: "fixture", quantity: "threshold", kind: "decision", family: "probit", unit: "s", boundsField: null, inventory: ["S-00"] }];
const purposes = buildPurposes(fixtureQuantities);
const p = { engine: "fixture", quantity: "threshold", family: "probit", median: 2, sigma: 0.5, loadings: {}, gamma: {}, gammaSigma: {}, delta: {}, bounds: [-Infinity, Infinity] };
const s = createStream({ modelVersion: "fixture", seed: 11, purposes });

test("per-vehicle thresholds take no event key and repeat across events", () => {
  assert.equal(drawValue(s, p, "v-1"), drawValue(s, p, "v-1", { eventKey: [] }));
  assert.equal(drawValue(s, p, "v-1"), drawValue(s, p, "v-1", { resampling: RESAMPLING.PER_VEHICLE }));
  assert.throws(() => drawValue(s, p, "v-1", { eventKey: ["red_wait", "g1", 1] }), /per-vehicle draws take no event key/);
  // one per-vehicle threshold serves every event: deciding at two red waits uses the same drawValue(s, p, "v-1")
  const threshold = drawValue(s, p, "v-1");
  assert.equal(decide(threshold, 5), true);
  assert.equal(decide(threshold, -5), false);
  assert.notEqual(drawValue(s, p, "v-1"), drawValue(s, p, "v-2"));
  assert.deepEqual(Object.values(RESAMPLING), ["per-vehicle", "per-event"]);
  assert.ok(Object.isFrozen(RESAMPLING));
  assert.throws(() => drawValue(s, p, "v-1", { resampling: "per-step" }), /resampling/);
});

test("per-event mode redraws per event key and repeats within one key", () => {
  const k1 = ["red_wait", "g1", 1];
  const k2 = ["red_wait", "g1", 2];
  const a = drawValue(s, p, "v-1", { resampling: "per-event", eventKey: k1 });
  assert.notEqual(a, drawValue(s, p, "v-1", { resampling: "per-event", eventKey: k2 }));
  assert.equal(a, drawValue(s, p, "v-1", { resampling: "per-event", eventKey: k1 }));
  assert.notEqual(a, drawValue(s, p, "v-1")); // a different purpose
  assert.throws(() => drawValue(s, p, "v-1", { resampling: "per-event" }), /eventKey/);
  assert.throws(() => drawValue(s, p, "v-1", { resampling: "per-event", eventKey: [] }), /yellow_onset, red_wait, gap_evaluated/);
  for (const bad of [[5], ["step", 5], ["tick", 0]]) {
    assert.throws(() => drawValue(s, p, "v-1", { resampling: "per-event", eventKey: bad }), /yellow_onset, red_wait, gap_evaluated/);
  }
  for (const kind of ["yellow_onset", "red_wait", "gap_evaluated"]) assert.doesNotThrow(() => drawValue(s, p, "v-1", { resampling: "per-event", eventKey: [kind, "g1", 0] }));
});

test("zero-variance mode gives medians and the deterministic decision", () => {
  const z = createStream({ modelVersion: "fixture", seed: 11, purposes, zeroVariance: true });
  assert.deepEqual(drawLatents(z, "v-1", "motorcycle"), { z1: 0, z2: 0, z3: 0, z4: 0 });
  assert.ok(Object.is(drawValue(z, p, "v-1"), 2));
  assert.ok(Object.is(drawValue(z, p, "v-1", { resampling: "per-event", eventKey: ["red_wait", "g1", 1] }), 2));
  assert.equal(decide(drawValue(z, p, "v-1"), 2), true);
  assert.equal(decide(2, 1.999), false);
  assert.throws(() => decide(2, NaN), /decide/);
  assert.throws(() => decide("2", 3), /decide/);
});

test("latents exist only for the class's dimensions", () => {
  assert.deepEqual(Object.keys(drawLatents(s, "v-1", "car")), ["z1", "z2"]);
  assert.deepEqual(Object.keys(drawLatents(s, "v-1", "bicycle")), ["z1", "z2", "z3", "z4"]);
  assert.throws(() => drawLatents(s, "v-1", "pedestrian"), /pedestrian/);
  assert.ok(Object.isFrozen(drawLatents(s, "v-1", "car")));
  const a = drawLatents(s, "v-1", "motorcycle");
  assert.equal(drawLatents(s, "v-1", "car").z1, a.z1); // the first two dimensions agree across classes for one vehicle
  assert.notEqual(a.z1, a.z2);
});

test("draws are independent of order and of other vehicles", () => {
  const before = [drawValue(s, p, "v-1"), drawLatents(s, "v-1", "car")];
  drawValue(s, p, "v-9");
  drawLatents(s, "v-9", "bicycle");
  assert.equal(drawValue(s, p, "v-1"), before[0]);
  assert.deepEqual(drawLatents(s, "v-1", "car"), before[1]);
});

test("a distribution of per-vehicle thresholds is normal on the link scale", () => {
  // 4000 fixture vehicles: a sanity check, not a calibration
  const n = 4000;
  const values = Array.from({ length: n }, (_, i) => drawValue(s, p, `v-${i}`));
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (n - 1));
  assert.ok(Math.abs(mean - 2) < 0.03, `mean ${mean}`);
  assert.ok(Math.abs(sd - 0.5) < 0.03, `sd ${sd}`);
});

test("no sampler export takes a time step", () => {
  // provenance check only (ruling 9 is enforced by EVENT_KINDS): no exported function's parameters are named dt, step, tick or stepIndex
  const functions = Object.entries(sampler).filter(([, value]) => typeof value === "function");
  assert.deepEqual(functions.map(([name]) => name).sort(), ["decide", "drawLatents", "drawValue"]);
  for (const [name, fn] of functions) {
    const params = /^[^(]*\(([\s\S]*?)\)\s*(?:\{|=>)/.exec(fn.toString())[1];
    assert.doesNotMatch(params, /\b(dt|step|tick|stepIndex)\b/, name);
  }
});
