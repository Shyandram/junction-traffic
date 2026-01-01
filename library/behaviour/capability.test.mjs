// G27 phase 1b Task 6, U5: capability = catalogue capability x grip, capped at 0.92 * mu * g (S-47, [假設]).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { G } from "../../physics/weather.js";
import { capabilityOf } from "../../research/corridor-capability.mjs";
import { FRICTION_LIMIT_ZETA, FRICTION_LIMIT_ZETA_SOURCE, V0_PARAMETER_SET, brakingCapability, compileParameterSet } from "./index.js";

const TYPES = ["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"];
// a fixed-seed generator for the fixtures below. test fixture, not a model value
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("U5: research capability equals profile.braking * grip with Object.is for every v0 class", () => {
  const compiled = compileParameterSet(V0_PARAMETER_SET);
  // The proof: every corridor v0 capability is at most 4 m/s2, which is below 0.92 * 9.81 = 9.03 m/s2, and the cap scales with the same
  // grip (mu = the dry peak * grip), so for every grip the friction cap is 9.03 * grip > capability * grip and never binds.
  assert.ok(4 < FRICTION_LIMIT_ZETA * G);
  for (const type of TYPES) {
    const braking = compiled.lookup("corridor", "max_decel_mps2", type).median;
    assert.ok(braking > 0 && braking <= 4, `${type} capability ${braking}`);
    for (const grip of [1, 0.9, 0.72, 0.44, 0.3, 0.05]) { // test fixture, not a model value
      const agent = { profile: { braking } };
      assert.ok(Object.is(capabilityOf(agent, grip, false), braking * grip), `${type} grip ${grip}`);
      assert.ok(Object.is(capabilityOf(agent, grip, true), braking * grip), `${type} grip ${grip} (pre-g27)`);
    }
  }
});

test("U5: research capability keeps the legacy product where brakingCapability is out of domain", () => {
  assert.ok(Object.is(capabilityOf({ profile: { braking: 4 } }, 0, false), 0)); // a zero grip is not an error
  assert.ok(Object.is(capabilityOf({ profile: { braking: 0 } }, 0.5, false), 0));
});

test("U5: sandbox capability is bit-identical to legacy where mu.peak is 1", () => {
  const next = mulberry32(27);
  for (let i = 0; i < 200; i++) {
    const bMax = next() * 8 + 1e-3; // test fixture, not a model value (bMax <= 8)
    assert.ok(Object.is(brakingCapability(bMax, 1, 1, G, FRICTION_LIMIT_ZETA), Math.min(bMax, 1 * G * 0.92)), `bMax ${bMax}`);
  }
});

test("U5: wet sandbox capability scales with grip", () => {
  const mu = 0.72; // test fixture, not a model value
  assert.ok(Object.is(brakingCapability(8, mu / 1, mu, G, FRICTION_LIMIT_ZETA), 8 * 0.72));
});

test("friction cap binds only above 0.92·mu·g", () => {
  assert.ok(Object.is(brakingCapability(12, 1, 1, G, FRICTION_LIMIT_ZETA), 1 * G * 0.92));
  assert.ok(Object.is(brakingCapability(9, 1, 1, G, FRICTION_LIMIT_ZETA), 9)); // 9 < 9.0252
  assert.ok(Object.is(brakingCapability(9.1, 1, 1, G, FRICTION_LIMIT_ZETA), 1 * G * 0.92)); // 9.1 > 9.0252
});

test("brakingCapability needs five finite positive arguments", () => {
  for (const bad of [0, -1, NaN, Infinity, undefined]) {
    for (let slot = 0; slot < 5; slot++) {
      const args = [8, 1, 1, G, FRICTION_LIMIT_ZETA];
      args[slot] = bad;
      assert.throws(() => brakingCapability(...args), /finite positive/, `slot ${slot} ${bad}`);
    }
  }
});

test("zeta needle matches physics/traffic.js", () => {
  assert.equal(FRICTION_LIMIT_ZETA, 0.92);
  assert.deepEqual(FRICTION_LIMIT_ZETA_SOURCE.inventory, ["S-47"]);
  assert.equal(FRICTION_LIMIT_ZETA_SOURCE.tag, "[假設]");
  const source = readFileSync(new URL(`../../${FRICTION_LIMIT_ZETA_SOURCE.codeRef.file}`, import.meta.url), "utf8");
  assert.equal(source.split(FRICTION_LIMIT_ZETA_SOURCE.codeRef.needle).length - 1, 1);
  assert.equal(Number(FRICTION_LIMIT_ZETA_SOURCE.codeRef.needle.match(/\* ([0-9.]+)$/)[1]), FRICTION_LIMIT_ZETA);
});
