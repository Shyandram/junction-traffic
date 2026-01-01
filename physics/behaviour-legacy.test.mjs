import assert from "node:assert/strict";
import test from "node:test";

import { LEGACY_SET, NEW_SET, resolveBehaviourLegacy } from "./behaviour-legacy.js";

const KEY = "JUNCTION_BEHAVIOUR_LEGACY";

// Runs `body` with the switch set to `value` (undefined deletes it) and restores the caller's value, so this file passes both
// in a plain suite run and in the JUNCTION_BEHAVIOUR_LEGACY=pre-g27 run (plan R17).
function withEnv(value, body) {
  const had = Object.hasOwn(process.env, KEY);
  const old = process.env[KEY];
  try {
    if (value === undefined) delete process.env[KEY];
    else process.env[KEY] = value;
    return body();
  } finally {
    if (had) process.env[KEY] = old;
    else delete process.env[KEY];
  }
}

test("an unknown legacy value is rejected naming the valid values", () => {
  assert.equal(LEGACY_SET, "pre-g27");
  assert.equal(NEW_SET, "off");
  withEnv(undefined, () => {
    for (const value of ["g15-v1", true, "pre-G27", null, false, 0, "", "OFF"]) {
      assert.throws(() => resolveBehaviourLegacy(value), /behaviour legacy must be "pre-g27" or "off", got /, String(value));
    }
    assert.throws(() => resolveBehaviourLegacy("g15-v1"), { message: 'behaviour legacy must be "pre-g27" or "off", got "g15-v1"' });
    assert.throws(() => resolveBehaviourLegacy(null), { message: 'behaviour legacy must be "pre-g27" or "off", got null' });
  });
  // A typo in the switch is rejected too, but only when the switch is read.
  for (const value of ["g15-v1", "pre-G27", "off", "1", "true"]) {
    withEnv(value, () => {
      assert.throws(() => resolveBehaviourLegacy(undefined), { message: `behaviour legacy must be "pre-g27" or "off", got ${JSON.stringify(value)}` });
      assert.equal(resolveBehaviourLegacy(undefined, { useEnv: false }), false);
      assert.equal(resolveBehaviourLegacy("pre-g27"), true);
    });
  }
});

test("explicit key beats the env switch; useEnv false ignores it", () => {
  withEnv(undefined, () => {
    assert.equal(resolveBehaviourLegacy("pre-g27"), true);
    assert.equal(resolveBehaviourLegacy("off"), false);
    assert.equal(resolveBehaviourLegacy(undefined), false);
    assert.equal(resolveBehaviourLegacy(undefined, { useEnv: false }), false);
  });
  withEnv("", () => assert.equal(resolveBehaviourLegacy(undefined), false));
  withEnv("pre-g27", () => {
    assert.equal(resolveBehaviourLegacy(undefined), true);
    assert.equal(resolveBehaviourLegacy(undefined, {}), true);
    assert.equal(resolveBehaviourLegacy(undefined, { useEnv: true }), true);
    assert.equal(resolveBehaviourLegacy(undefined, { useEnv: false }), false);
    assert.equal(resolveBehaviourLegacy("off"), false);
    assert.equal(resolveBehaviourLegacy("off", { useEnv: true }), false);
    assert.equal(resolveBehaviourLegacy("pre-g27", { useEnv: false }), true);
  });
});
