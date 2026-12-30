import assert from "node:assert/strict";
import test from "node:test";

import { createCampbellContact, createCompliantContact } from "../physics/compliant-contact.js";
import { nativeCore } from "../physics/native-core.js";
import { campbellParametersAtResidual, campbellPulseBounds } from "./engine-field-nhtsa-rear.mjs";

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);
const body = (x, vx) => ({ x, y: 0, vx, vy: 0, r: 0, yaw: 0, invMass: 1 / 1000, invInertia: 1 / 800 });

test("finite contact only pushes and conserves momentum while deforming and rebounding", () => {
  const a = body(0, 10), b = body(4, 0);
  const model = createCompliantContact(a, b, [2, 0], [1, 0], { stiffness: 125_000, restitution: 0.2 });
  const loadEnd = model.duration_s / 1.2;
  const peak = model.at(loadEnd);
  close(peak.first.vx, 5);
  close(peak.second.vx, 5);
  close(peak.force_n, 125_000 * peak.compression_m);
  for (let i = 0; i <= 30; i++) {
    const state = model.at(model.duration_s * i / 25);
    assert(state.force_n >= 0);
    close(state.first.vx + state.second.vx, 10);
    close(4 - (state.second.x - state.first.x), state.compression_m);
  }
  const release = model.at(model.duration_s);
  close(release.force_n, 0);
  close(release.second.vx - release.first.vx, 2);
  close(release.compression_m, peak.compression_m * (1 - 0.2 ** 2));
  close(model.at(model.duration_s + 0.05).force_n, 0);
});

test("the fixed contact moment transfers equal and opposite generalized impulse", () => {
  const result = createCompliantContact(body(0, 10), body(4, 0), [2, 0.5], [1, 0],
    { stiffness: 100_000, restitution: 0 }).at(1);
  close(result.first.r, -result.second.r);
  close(result.first.r, 0.5 * result.impulse_ns / 800);
  close(result.force_n, 0);
  assert(result.first.vx > 5);
});

const campbell = { yield_force_n: 18_000, crush_stiffness_n_per_m: 120_000, unloading_stiffness_n_per_m: 360_000 };
const needsNative = { skip: !nativeCore?.sampleCampbellContact };
const campbellPair = (speed, parameters = campbell) => createCampbellContact(body(0, speed), body(4, 0), [2, 0], [1, 0], parameters);

test("G8 Campbell contact follows elastic and crush slopes, then unloads to a residual depth", needsNative, () => {
  const model = campbellPair(10);
  const mass = model.effective_mass_kg;
  const { yield_force_n: yieldForce, crush_stiffness_n_per_m: crush, unloading_stiffness_n_per_m: elastic } = campbell;
  const yieldCompression = yieldForce / elastic;
  const yieldTime = Math.asin(yieldForce / (10 * Math.sqrt(mass * elastic))) / Math.sqrt(elastic / mass);
  const early = model.at(yieldTime / 2);
  close(early.force_n, elastic * early.compression_m);
  close(model.at(yieldTime).force_n, yieldForce);
  const loading = model.at((yieldTime + model.loading_duration_s) / 2);
  close(loading.force_n, yieldForce + crush * (loading.compression_m - yieldCompression));
  const unload = model.at((model.loading_duration_s + model.duration_s) / 2);
  close(unload.force_n, elastic * (unload.compression_m - model.released_compression_m));

  const peak = model.at(model.loading_duration_s), release = model.at(model.duration_s);
  const crushStroke = peak.compression_m - yieldCompression;
  const energy = 0.5 * mass * 10 ** 2;
  close(0.5 * yieldForce * yieldCompression + yieldForce * crushStroke + 0.5 * crush * crushStroke ** 2, energy);
  close(peak.compression_m, model.peak_compression_m);
  close(peak.first.vx, peak.second.vx);
  close(release.compression_m, model.released_compression_m);
  assert.ok(release.compression_m > 0);
  const reboundEnergy = 0.5 * mass * (release.second.vx - release.first.vx) ** 2;
  close(reboundEnergy, peak.force_n ** 2 / (2 * elastic));
  assert.ok(reboundEnergy > 0 && reboundEnergy < energy);
  for (let i = 0; i <= 30; i++) {
    const state = model.at(model.duration_s * i / 25);
    assert.ok(state.force_n >= 0);
    close(state.first.vx + state.second.vx, 10);
    close(4 - (state.second.x - state.first.x), state.compression_m);
  }
  close(release.force_n, 0);
  close(model.at(model.duration_s + 0.1).impulse_ns, release.impulse_ns);
  for (const boundary of [yieldTime, model.loading_duration_s, model.duration_s]) {
    const before = model.at(boundary - 1e-10), after = model.at(boundary + 1e-10);
    assert.ok(Math.abs(before.force_n - after.force_n) < 0.001, "force stays continuous at a phase change");
  }
});

test("G8 below yield the contact releases all its spring energy and retains zero crush", needsNative, () => {
  const model = campbellPair(1);
  const release = model.at(model.duration_s);
  close(model.released_compression_m, 0);
  close(release.first.vx, 0);
  close(release.second.vx, 1);
});

test("G8 a post-yield force drop preserves displacement, momentum and work across the switch", needsNative, () => {
  const drop = { compression_m: 0.20, retained_force_fraction: 0.24 };
  const original = campbellPair(10);
  const model = campbellPair(10, { ...campbell, load_drop: drop });
  const mass = model.effective_mass_kg;
  const { yield_force_n: yieldForce, crush_stiffness_n_per_m: crush, unloading_stiffness_n_per_m: elastic } = campbell;
  const yieldDepth = yieldForce / elastic;
  const beforeForce = yieldForce + crush * (drop.compression_m - yieldDepth);
  const afterForce = beforeForce * drop.retained_force_fraction;
  const earlyWork = 0.5 * yieldForce * yieldDepth + 0.5 * (yieldForce + beforeForce) * (drop.compression_m - yieldDepth);
  const speedAtDrop = Math.sqrt(10 ** 2 - 2 * earlyWork / mass);
  let lo = 0, hi = original.loading_duration_s;
  for (let i = 0; i < 52; i++) {
    const middle = (lo + hi) / 2;
    if (original.at(middle).compression_m < drop.compression_m) lo = middle;
    else hi = middle;
  }
  const before = model.at(hi - 1e-10), after = model.at(hi + 1e-10);
  assert.ok(Math.abs(before.force_n - beforeForce) < 0.001);
  assert.ok(Math.abs(after.force_n - afterForce) < 0.001);
  close(before.compression_m, drop.compression_m);
  close(after.compression_m, drop.compression_m);
  close(before.first.vx - before.second.vx, speedAtDrop);
  close(after.first.vx - after.second.vx, speedAtDrop);

  const peak = model.at(model.loading_duration_s);
  const release = model.at(model.duration_s);
  close(earlyWork + 0.5 * (afterForce + peak.force_n) * (peak.compression_m - drop.compression_m), 0.5 * mass * 10 ** 2);
  close(release.compression_m, peak.compression_m - peak.force_n / elastic);
  close(0.5 * mass * (release.second.vx - release.first.vx) ** 2, 0.5 * peak.force_n ** 2 / elastic);
  assert.ok(model.duration_s > original.duration_s && release.impulse_ns < original.at(original.duration_s).impulse_ns);
  const late = campbellPair(10, { ...campbell, load_drop: { ...drop, compression_m: 1 } });
  assert.deepEqual(late.at(late.duration_s / 2), original.at(original.duration_s / 2));
  for (const bad of [{ ...drop, retained_force_fraction: 1 }, { ...drop, compression_m: yieldDepth }]) {
    assert.throws(() => campbellPair(10, { ...campbell, load_drop: bad }), /Load drop must follow yield/);
  }
});

test("G8 zero yield force reproduces the equivalent linear pulse, including an eccentric strike", needsNative, () => {
  const a = body(0, 10), b = body(4, 0), point = [2, 0.5], normal = [1, 0];
  const model = createCampbellContact(a, b, point, normal, { ...campbell, yield_force_n: 0 });
  const reference = createCompliantContact(a, b, point, normal, { stiffness: campbell.crush_stiffness_n_per_m,
    restitution: Math.sqrt(campbell.crush_stiffness_n_per_m / campbell.unloading_stiffness_n_per_m) });
  close(model.duration_s, reference.duration_s);
  close(model.released_compression_m, reference.released_compression_m);
  for (const fraction of [0, 0.2, 0.55, 0.83, 1, 2]) {
    const state = model.at(model.duration_s * fraction), expected = reference.at(model.duration_s * fraction);
    close(state.force_n, expected.force_n);
    close(state.impulse_ns, expected.impulse_ns);
    close(state.first.r, expected.first.r);
    close(state.second.r, expected.second.r);
  }
});

test("G8 rejects a loading law that would create energy during rebound", needsNative, () => {
  assert.throws(() => campbellPair(10, { ...campbell, unloading_stiffness_n_per_m: 90_000 }), /unloading stiffness/);
  assert.throws(() => campbellPair(10, { ...campbell, yield_force_n: NaN }), /yield force/);
  assert.throws(() => campbellPair(10).at(-1), /time/);
});

test("G8 timing bounds separate complete pulses from contacts still active at the end of the window", needsNative, () => {
  const mass = 900, speed = 16, residual = 0.5, window = 0.2, observedReboundLimit = 0.2;
  const bounds = campbellPulseBounds(speed, residual, window, observedReboundLimit);
  const candidates = [
    { rebound: 0.13, yieldFraction: 0.05, phase: "complete" },
    { rebound: 0.90, yieldFraction: 0.01, phase: "loading" },
    { rebound: 0.74, yieldFraction: 0.733, phase: "unloading" },
  ];
  for (const { rebound, yieldFraction, phase } of candidates) {
    const { yield_force_n, crush_stiffness_n_per_m, unloading_stiffness_n_per_m } =
      campbellParametersAtResidual(mass, speed, residual, rebound, yieldFraction);
    const sample = time => nativeCore.sampleCampbellContact(mass, speed, yield_force_n, crush_stiffness_n_per_m, unloading_stiffness_n_per_m, time);
    const observed = sample(window);
    close(observed.residualCompression, residual);
    close(-sample(observed.duration).closing / speed, rebound);
    assert.ok(-observed.closing / speed <= observedReboundLimit);
    if (phase === "complete") {
      assert.ok(observed.duration < window);
      assert.ok(observed.duration * 1000 <= bounds.complete_contact_central_90_upper_ms);
      continue;
    }
    assert.ok(observed.duration > window);
    assert.equal(observed.peakTime > window ? "loading" : "unloading", phase);
    const crossing = fraction => {
      const target = speed - fraction * (speed - observed.closing);
      let lo = 0, hi = window;
      for (let i = 0; i < 40; i++) {
        const midpoint = (lo + hi) / 2;
        if (sample(midpoint).closing > target) lo = midpoint;
        else hi = midpoint;
      }
      return (lo + hi) / 2;
    };
    const centralMs = 1000 * (crossing(0.95) - crossing(0.05));
    assert.ok(centralMs >= bounds[`truncated_contact_ends_in_${phase}_lower_ms`]);
    assert.ok(centralMs >= bounds.truncated_contact_central_90_lower_ms);
  }
});
