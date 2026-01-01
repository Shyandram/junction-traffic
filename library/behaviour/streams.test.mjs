import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { hexOfDouble } from "./golden-grid.mjs";
import { PURPOSES, buildPurposeRegistry } from "./purposes.js";
import { EVENT_KINDS, createStream, hashInputText, streamUniform, uniformFromDigest } from "./streams.js";

const digestOf = text => createHash("sha256").update(String(text)).digest(); // test fixture, not a model value
const fixture = buildPurposeRegistry([...PURPOSES.entries, { purpose: "event.fixture.threshold", use: "test fixture", decision: "D10b" }]);
const stream = createStream({ modelVersion: "g27-behaviour-v0", seed: 7, purposes: fixture }); // test fixture, not a model value
const oracle = (modelVersion, seed, purpose, vehicleId, eventKey) =>
  uniformFromDigest(createHash("sha256").update(JSON.stringify([modelVersion, seed, purpose, vehicleId, eventKey])).digest());

test("hash input text is canonical JSON of the five fields", () => {
  assert.equal(hashInputText("g27-behaviour-v0", 7, "latent.z1", "car-1", []), '["g27-behaviour-v0",7,"latent.z1","car-1",[]]');
  // hashInputText checks types only; the purpose and event-kind rules are applied by streamUniform
  assert.equal(hashInputText("v", 0, "latent.z2", "m-3", ["red", "g1", 4]), '["v",0,"latent.z2","m-3",["red","g1",4]]');
});

test("near-colliding inputs are distinct or rejected", () => {
  const u = (purpose, vehicleId, eventKey) => streamUniform(stream, purpose, vehicleId, eventKey);
  assert.throws(() => u("latent.z1", 1, []), /vehicleId/);
  assert.throws(() => hashInputText("v", 0, "latent.z1", 1, []), /vehicleId/); // vehicle 1 is never confused with vehicle "1"
  assert.notEqual(hashInputText("v", 0, "latent.z1", "1", []), hashInputText("v", 0, "latent.z1", "2", []));
  assert.notEqual(hashInputText("v", 0, "p", "car-1", ["a,b"]), hashInputText("v", 0, "p", "car-1", ["a", "b"]));
  assert.notEqual(hashInputText("v", 0, "p", "car-1", ["1"]), hashInputText("v", 0, "p", "car-1", [1]));
  const E = "event.fixture.threshold";
  assert.notEqual(u(E, "car-1", ["red_wait", "a,b"]), u(E, "car-1", ["red_wait", "a", "b"]));
  assert.notEqual(u(E, "car-1", ["red_wait", 0]), u(E, "car-1", ["red_wait", "0"]));
  assert.notEqual(u("latent.z1", "car-1", []), u("latent.z2", "car-1", []));
  for (const seed of [-0, NaN, 1.5, -1, 2 ** 53]) assert.throws(() => hashInputText("v", seed, "latent.z1", "car-1", []), /seed/, String(seed));
  for (const vehicleId of ["", 7]) assert.throws(() => u("latent.z1", vehicleId, []), /vehicleId/);
  assert.throws(() => u("nope", "car-1", []), /unregistered purpose "nope"/);
  assert.throws(() => u("latent.z1", "car-1", "x"), /eventKey/);
  for (const bad of [["red_wait", [1]], ["red_wait", -0], ["red_wait", 1.5], ["red_wait", ""], ["red_wait", null]]) {
    assert.throws(() => u(E, "car-1", bad), /eventKey/, JSON.stringify(bad));
  }
  assert.doesNotThrow(() => u(E, "car-1", ["red_wait", "g1", 0]));
  assert.throws(() => createStream({ modelVersion: "", seed: 0 }), /modelVersion/);
  assert.throws(() => createStream({ modelVersion: "v", seed: -0 }), /seed/);
});

test("uniformFromDigest extremes stay strictly inside (0, 1)", () => {
  assert.equal(uniformFromDigest(new Uint8Array(32)), 2 ** -53);
  assert.equal(uniformFromDigest(new Uint8Array(32).fill(255)), 1 - 2 ** -53);
  assert.throws(() => uniformFromDigest(new Uint8Array(31)), /32-byte/);
});

test("uniformFromDigest is antisymmetric under bit complement", () => {
  for (const seed of [0, 1, 2, 3, 4, 5, 6, 7]) { // test fixture digests: createHash of String(seed)
    const d = digestOf(seed);
    const c = d.map(b => 255 - b);
    assert.equal(uniformFromDigest(d) + uniformFromDigest(c), 1);
  }
});

test("stream draws equal node:crypto over the same canonical text", () => {
  let count = 0;
  for (const purpose of ["latent.z1", "latent.z2", "latent.z3", "latent.z4"]) {
    for (let v = 0; v < 25; v++) {
      assert.equal(streamUniform(stream, purpose, `v-${v}`, []), oracle("g27-behaviour-v0", 7, purpose, `v-${v}`, []));
      count++;
    }
  }
  for (let k = 0; k < 400; k++) {
    assert.equal(streamUniform(stream, "event.fixture.threshold", "v-3", ["red_wait", "g1", k]),
      oracle("g27-behaviour-v0", 7, "event.fixture.threshold", "v-3", ["red_wait", "g1", k]));
    count++;
  }
  assert.equal(count, 500);
});

test("draws do not depend on call order or on other draws", () => {
  const inputs = [];
  for (let v = 0; v < 20; v++) inputs.push(["latent.z1", `v-${v}`, []], ["event.fixture.threshold", `v-${v}`, ["gap_evaluated", "m1", v]]);
  const forward = inputs.map(args => streamUniform(stream, ...args));
  const backward = inputs.map((args, i) => [i, args]).reverse().map(([i, args]) => [i, streamUniform(stream, ...args)]);
  for (const [i, value] of backward) assert.equal(value, forward[i]);
  const other = createStream({ modelVersion: "g27-behaviour-v0", seed: 8, purposes: fixture });
  assert.notEqual(streamUniform(other, "latent.z1", "v-0", []), forward[0]);
  assert.equal(streamUniform(stream, "latent.z1", "v-0", []), forward[0]);
});

test("event purposes require a registered event kind", () => {
  const E = "event.fixture.threshold";
  for (const bad of [["step", 5], [5], [], ["red_wait_x", 1]]) assert.throws(() => streamUniform(stream, E, "car-1", bad), /event key must start with one of yellow_onset, red_wait, gap_evaluated/, JSON.stringify(bad));
  for (const good of [["red_wait", "g1", 3], ["yellow_onset", "g2", 0], ["gap_evaluated", "m1", 7]]) assert.doesNotThrow(() => streamUniform(stream, E, "car-1", good));
  assert.throws(() => streamUniform(stream, "latent.z1", "car-1", ["red_wait"]), /eventKey must be \[\]/);
  const traits = createStream({ modelVersion: "v", seed: 0, purposes: buildPurposeRegistry([{ purpose: "trait.sandbox.bMax", use: "x", decision: "D10a" }]) });
  assert.throws(() => streamUniform(traits, "trait.sandbox.bMax", "car-1", ["red_wait"]), /eventKey must be \[\]/);
  assert.doesNotThrow(() => streamUniform(traits, "trait.sandbox.bMax", "car-1", []));
  assert.deepEqual(EVENT_KINDS, ["yellow_onset", "red_wait", "gap_evaluated"]);
  assert.ok(Object.isFrozen(EVENT_KINDS));
});

test("zero-variance stream returns exactly 0.5 and still validates", () => {
  const zero = createStream({ modelVersion: "v", seed: 0, purposes: fixture, zeroVariance: true });
  assert.equal(streamUniform(zero, "latent.z1", "car-1", []), 0.5);
  assert.equal(streamUniform(zero, "event.fixture.threshold", "car-1", ["red_wait", "g1", 0]), 0.5);
  assert.throws(() => streamUniform(zero, "nope", "car-1", []), /unregistered purpose/);
  assert.throws(() => streamUniform(zero, "latent.z1", 1, []), /vehicleId/);
  assert.throws(() => streamUniform(zero, "event.fixture.threshold", "car-1", ["step"]), /event key/);
});

test("createStream rejects a non-boolean zeroVariance and a forged purpose registry", () => {
  assert.throws(() => createStream({ modelVersion: "v", seed: 0, zeroVariance: "yes" }), /zeroVariance/);
  assert.throws(() => createStream({ modelVersion: "v", seed: 0, purposes: { has: () => true } }), /purpose registry/);
});

test("a purpose without a latent, trait or event prefix cannot be drawn", () => {
  const odd = createStream({ modelVersion: "v", seed: 0, purposes: buildPurposeRegistry([{ purpose: "misc.x", use: "x", decision: "D11" }]) });
  assert.throws(() => streamUniform(odd, "misc.x", "car-1", []), /latent\., trait\. or event\./);
});

test("a stream is frozen and exposes no draw method", () => {
  assert.ok(Object.isFrozen(stream));
  assert.deepEqual(Object.getOwnPropertyNames(stream), []);
  assert.throws(() => streamUniform({}, "latent.z1", "car-1", []), /createStream/);
});

test("purpose registry rejects a duplicate and PURPOSES has none", () => {
  assert.throws(() => buildPurposeRegistry([{ purpose: "a.b", use: "x", decision: "D11" }, { purpose: "a.b", use: "y", decision: "D11" }]), /duplicate purpose "a.b"/);
  assert.throws(() => buildPurposeRegistry([{ purpose: "A.b", use: "x", decision: "D11" }]), /purpose must match/);
  assert.equal(new Set(PURPOSES.list).size, PURPOSES.list.length);
  assert.deepEqual(PURPOSES.list.slice(0, 4), ["latent.z1", "latent.z2", "latent.z3", "latent.z4"]);
  assert.ok(Object.isFrozen(PURPOSES) && Object.isFrozen(PURPOSES.list));
});

test("uniformFromDigest pins the bytes used and the byte order against an independent BigInt computation", () => {
  const d = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 255); // test fixture, not a model value
  let word = 0n; // bytes 0..7, big-endian
  for (let i = 0; i < 8; i++) word = (word << 8n) | BigInt(d[i]);
  const n = word >> 12n; // the top 52 bits
  assert.equal(uniformFromDigest(d), (Number(n) + 0.5) / 2 ** 52);
  assert.equal(hexOfDouble(uniformFromDigest(d)), "3fa660aaf53f89d0"); // computed outside this library in Python: (int.from_bytes(d[:8], "big") >> 12) + 0.5, divided by 2^52
});

test("one stream draw is pinned as a hex literal computed outside this library", () => {
  // test fixture, not a model value. Digest 595f7fa5...e77c14ad = SHA-256 of the text below, computed with Python hashlib; u = (top 52 bits + 0.5) / 2^52.
  assert.equal(hashInputText("g27-behaviour-v0", 7, "latent.z1", "car-1", []), '["g27-behaviour-v0",7,"latent.z1","car-1",[]]');
  assert.equal(hexOfDouble(streamUniform(stream, "latent.z1", "car-1", [])), "3fd657dfe963cef6");
});
