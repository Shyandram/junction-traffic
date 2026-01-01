import assert from "node:assert/strict";
import test from "node:test";
import { realise } from "./compose.js";
import { FAMILIES, fromLink, toLink, truncatedStandardNormal } from "./families.js";
import { ppnd16 } from "./normal.js";
import { PURPOSES } from "./purposes.js";
import { DIMENSIONS, DYNAMIC_FEATURES, QUANTITIES, SITUATIONS, boundsOf, dimensionsOf, quantityOf } from "./quantities.js";

// test fixture, not a model value: a param builder; every number in this file is a fixture
const param = (over = {}) => ({
  engine: "fixture", quantity: "q", family: "lognormal", median: 2, sigma: 0, loadings: {}, gamma: {}, gammaSigma: {}, delta: {},
  bounds: [0, Infinity], ...over,
});

test("a zero shift returns the stored median bit-exactly", () => {
  for (const [family, median] of [["lognormal", 2.4], ["logitnormal", 0.3], ["probit", 1.7], ["truncnormal", 3.1]]) { // test fixtures
    const bounds = family === "logitnormal" ? [0, 1] : family === "truncnormal" ? [0.5, 15] : [-Infinity, Infinity];
    assert.ok(Object.is(realise(param({ family, median, sigma: 0, bounds }), { z: { z1: 3, z2: -2 }, u: 1e-9 }), median), family);
  }
});

test("eta adds base, loadings, epsilon, situation and dynamic terms on the link scale", () => {
  // test fixture: lognormal median 2, sigma 0.5, lambda_z1 0.2, gamma_rain -0.1, delta_waiting 0.01; z1 1.5, u 0.8, rain 1, waiting 10
  const p = param({ sigma: 0.5, loadings: { z1: 0.2 }, gamma: { rain: -0.1 }, delta: { waiting_time_s: 0.01 } });
  const delta = 0.2 * 1.5 + -0.1 * 1 + 0.01 * 10;
  const shift = delta + 0.5 * ppnd16(0.8);
  const got = realise(p, { z: { z1: 1.5 }, u: 0.8, situation: { rain: 1 }, dynamic: { waiting_time_s: 10 } });
  assert.equal(got, Math.exp(Math.log(2) + shift));
  assert.equal(got, fromLink("lognormal", toLink("lognormal", 2) + shift));
});

test("gammaSigma scales sigma by exp of its sum and is identity at zero", () => {
  const base = param({ sigma: 0.5 });
  const scaled = param({ sigma: 0.5, gammaSigma: { rain: 0.4, night: -0.1 } });
  const sigmaEff = 0.5 * Math.exp(0.4 * 1 + -0.1 * 2);
  assert.equal(realise(scaled, { u: 0.8, situation: { rain: 1, night: 2 } }), Math.exp(Math.log(2) + (0 + sigmaEff * ppnd16(0.8))));
  assert.equal(realise(scaled, { u: 0.8, situation: { rain: 0, night: 0 } }), realise(base, { u: 0.8 }));
  assert.throws(() => realise(scaled, { u: 0.8, situation: {} }), /missing situation\.rain/);
});

test("results are clipped to the bounds", () => {
  const p = param({ family: "probit", median: 0.5, sigma: 0, loadings: { z1: 10 }, bounds: [0, 1] });
  assert.equal(realise(p, { z: { z1: 5 } }), 1);
  assert.equal(realise(p, { z: { z1: -5 } }), 0);
});

test("truncnormal uses the truncated inverse CDF, not a clip", () => {
  // test fixture: median 4, sigma 2, bounds [0.5, 15], u 0.5
  const p = param({ family: "truncnormal", median: 4, sigma: 2, bounds: [0.5, 15] });
  assert.equal(realise(p, { u: 0.5 }), 4 + 2 * truncatedStandardNormal((0.5 - 4) / 2, (15 - 4) / 2, 0.5));
  assert.notEqual(realise(p, { u: 0.5 }), 4); // the truncated median is not the location
  const shifted = param({ family: "truncnormal", median: 4, sigma: 2, loadings: { z1: 0.5 }, bounds: [0.5, 15] });
  const m = 4 + 0.5 * 2;
  assert.equal(realise(shifted, { z: { z1: 2 }, u: 0.3 }), m + 2 * truncatedStandardNormal((0.5 - m) / 2, (15 - m) / 2, 0.3));
});

test("dimensionsOf gives z3, z4 to motorcycle and bicycle only", () => {
  assert.deepEqual(DIMENSIONS, ["z1", "z2", "z3", "z4"]);
  for (const c of ["motorcycle", "bicycle"]) assert.deepEqual(dimensionsOf(c), ["z1", "z2", "z3", "z4"]);
  for (const c of ["car", "bus", "heavy_vehicle", "articulated_vehicle"]) assert.deepEqual(dimensionsOf(c), ["z1", "z2"]);
  assert.throws(() => dimensionsOf("pedestrian"), /pedestrian/);
});

test("realise rejects bad inputs", () => {
  const p = param({ sigma: 0.5, loadings: { z1: 0.2 }, gamma: { rain: -0.1 }, delta: { rejected_gaps: 0.01 } });
  assert.throws(() => realise(p, { situation: { rain: 1 }, dynamic: { rejected_gaps: 1 } }), /missing z\.z1/);
  assert.throws(() => realise(p, { z: { z1: 1 }, dynamic: { rejected_gaps: 1 } }), /missing situation\.rain/);
  assert.throws(() => realise(p, { z: { z1: 1 }, situation: { rain: 1 } }), /missing dynamic\.rejected_gaps/);
  assert.throws(() => realise(p, { z: { z1: 1 }, situation: { rain: 1, snow: 1 }, dynamic: { rejected_gaps: 1 } }), /unknown situation "snow"/);
  assert.throws(() => realise(p, { z: { z1: 1 }, situation: { rain: 1 }, dynamic: { rejected_gaps: 1, mood: 1 } }), /unknown dynamic feature "mood"/);
  for (const bad of [1.5, -1, NaN]) assert.throws(() => realise(p, { z: { z1: 1 }, situation: { rain: 1 }, dynamic: { rejected_gaps: bad } }), /rejected_gaps/, String(bad));
  assert.throws(() => realise(p, { dynamic: { others_violations: 0.5 } }), /others_violations/);
  for (const bad of [-1, Infinity, NaN]) assert.throws(() => realise(p, { dynamic: { waiting_time_s: bad } }), /waiting_time_s/, String(bad));
  for (const u of [0, 1, NaN, -0.1, 1.1]) assert.throws(() => realise(param(), { u }), /u must be in \(0, 1\)/, String(u));
  assert.doesNotThrow(() => realise(param(), { u: 0.5 })); // a zero coefficient needs no input
  assert.throws(() => realise(param({ loadings: { z9: 0.1 } }), {}), /unknown loading "z9"/);
});

test("the order of the additions in delta is dimensions, situations, dynamic features", () => {
  const p = param({ sigma: 0, loadings: { z1: 0.1, z2: 0.2 }, gamma: { rain: 0.3, night: 0.4 }, delta: { waiting_time_s: 0.5, rejected_gaps: 0.6 } });
  const got = realise(p, { z: { z1: 1, z2: 2 }, situation: { rain: 3, night: 4 }, dynamic: { waiting_time_s: 5, rejected_gaps: 6 } });
  assert.equal(got, Math.exp(Math.log(2) + (0.1 * 1 + 0.2 * 2 + 0.3 * 3 + 0.4 * 4 + 0.5 * 5 + 0.6 * 6)));
  assert.deepEqual(SITUATIONS.slice(0, 4), ["congestion", "rain", "low_visibility", "night"]);
  assert.ok(SITUATIONS.indexOf("rain") < SITUATIONS.indexOf("night"));
});

test("the quantity registry holds exactly the six v0 quantities with the right bounds", () => {
  assert.deepEqual(QUANTITIES.map(q => `${q.engine}.${q.quantity}`), ["corridor.acceleration", "corridor.max_decel_mps2", "corridor.comfort_decel_mps2", "corridor.gap", "sandbox.max_decel_mps2", "sandbox.comfort_decel_mps2"]);
  assert.deepEqual(QUANTITIES.map(q => q.family), ["lognormal", "truncnormal", "lognormal", "lognormal", "truncnormal", "lognormal"]);
  assert.deepEqual(boundsOf(quantityOf("corridor", "max_decel_mps2")), [0.5, 15]);
  assert.deepEqual(boundsOf(quantityOf("corridor", "gap")), [0, Infinity]);
  assert.throws(() => quantityOf("corridor", "nope"), /unknown quantity corridor\.nope/);
  assert.throws(() => boundsOf({ engine: "x", quantity: "y", family: "truncnormal", boundsField: null }), /truncnormal needs a boundsField/);
  assert.ok(Object.isFrozen(QUANTITIES) && QUANTITIES.every(q => Object.isFrozen(q) && Object.isFrozen(q.inventory)));
  assert.equal(DYNAMIC_FEATURES.length, 5);
  assert.deepEqual(Object.keys(FAMILIES), ["probit", "lognormal", "logitnormal", "truncnormal"]);
});

test("PURPOSES covers latent dims and both trait and event purposes per quantity", () => {
  assert.deepEqual(PURPOSES.list.slice(0, 4), ["latent.z1", "latent.z2", "latent.z3", "latent.z4"]);
  assert.ok(PURPOSES.has("trait.corridor.max_decel_mps2") && PURPOSES.has("trait.corridor.comfort_decel_mps2") && PURPOSES.has("event.sandbox.max_decel_mps2"));
  assert.equal(PURPOSES.list.length, 4 + 2 * QUANTITIES.length);
});
