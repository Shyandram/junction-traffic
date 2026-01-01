import assert from "node:assert/strict";
import test from "node:test";
import * as api from "./index.js";

const PUBLIC = ["BEHAVIOUR_LIBRARY", "createStream", "PURPOSES", "buildPurposes", "EVENT_KINDS", "ppnd16", "normalCdf", "FAMILIES",
  "QUANTITIES", "DIMENSIONS", "dimensionsOf", "SITUATIONS", "DYNAMIC_FEATURES", "GROUPS", "groupOf", "LEVELS", "compileParameterSet",
  "V0_PARAMETER_SET", "NAMED_CONSTANTS", "constant", "RESAMPLING", "drawLatents", "drawValue", "decide",
  // phase 1b engine streams (plan R3)
  "ENGINE_PURPOSES", "ENGINE_PURPOSE_RECORDS", "ENGINE_STREAM_VERSION", "createEngineStream", "engineUniform", "engineSequence",
  // phase 1b U5 capability (Task 6)
  "FRICTION_LIMIT_ZETA", "FRICTION_LIMIT_ZETA_SOURCE", "brakingCapability"];

test("index exports exactly the public API", async () => {
  assert.deepEqual(Object.keys(await import("./index.js")).sort(), [...PUBLIC].sort());
  assert.equal(PUBLIC.length, 33);
  assert.equal(api.BEHAVIOUR_LIBRARY, "g27-phase1b");
  // the registry of named constants is exported here; engines read the library only through this file (boundary.test.mjs)
  assert.equal(api.NAMED_CONSTANTS.length, 51);
  assert.equal(api.constant("CORRIDOR_WEATHER_REACTION_S").value, 1.2);
});

test("the public API exposes no raw uniform or Bernoulli", () => {
  // exactly one raw uniform is public: engineUniform, for engine.<engine>.* purposes only (plan R3)
  const raw = Object.keys(api).filter(name => /uniform|random|bernoulli|streamUniform|hashUniform/i.test(name));
  assert.deepEqual(raw, ["engineUniform"]);
  const engine = api.createEngineStream({ engine: "corridor", seed: 1 });
  assert.throws(() => api.engineUniform(engine, "trait.corridor.max_decel_mps2", "car-1", []), /purpose/);
  for (const purpose of [...api.PURPOSES.list, "engine.sandbox.route"]) assert.throws(() => api.engineUniform(engine, purpose, "car-1", []), /purpose/, purpose);
  const stream = api.createStream({ modelVersion: "fixture", seed: 1 });
  assert.ok(Object.isFrozen(stream));
  assert.deepEqual(Object.keys(stream).filter(key => typeof stream[key] === "function"), []);
  assert.deepEqual(Object.getOwnPropertyNames(stream), []);
});

test("index loads v0 and compiles it", () => {
  const compiled = api.compileParameterSet(api.V0_PARAMETER_SET);
  assert.equal(compiled.modelVersion, "g27-behaviour-v0");
  assert.equal(compiled.entries.length, 32);
  const stream = api.createStream({ modelVersion: compiled.modelVersion, seed: 3, purposes: compiled.purposes });
  const braking = compiled.lookup("corridor", "max_decel_mps2", "car");
  assert.ok(Object.is(api.drawValue(stream, braking, "car-1"), braking.median)); // a v0 point mass hands back the code value exactly
  assert.deepEqual(Object.keys(api.drawLatents(stream, "car-1", "car")), ["z1", "z2"]);
});
