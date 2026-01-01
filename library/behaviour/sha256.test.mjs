import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { sha256, utf8Bytes } from "./sha256.js";

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

test("matches node:crypto for every length 0..300", () => {
  for (let n = 0; n <= 300; n++) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 255); // test fixture, not a model value
    assert.equal(hex(sha256(bytes)), createHash("sha256").update(bytes).digest("hex"), `length ${n}`);
  }
});

test("matches node:crypto on UTF-8 text and a 1 MiB message", () => {
  const texts = ["", "abc", "臺北市 🚦 \u0000", JSON.stringify(["g27-behaviour-v0", 7, "latent.z1", "car-1", []])];
  for (const text of texts) assert.equal(hex(sha256(utf8Bytes(text))), createHash("sha256").update(text, "utf8").digest("hex"), text);
  const big = Uint8Array.from({ length: 1048576 }, (_, i) => i & 255);
  assert.equal(hex(sha256(big)), createHash("sha256").update(big).digest("hex"));
});

test("rejects input that is not a Uint8Array", () => {
  assert.throws(() => sha256("abc"), /Uint8Array/);
  assert.throws(() => sha256([1, 2, 3]), /Uint8Array/);
});

test("returns a fresh 32-byte Uint8Array and leaves the input unchanged", () => {
  const input = Uint8Array.from({ length: 70 }, (_, i) => i);
  const copy = Uint8Array.from(input);
  const first = sha256(input);
  assert.ok(first instanceof Uint8Array);
  assert.equal(first.length, 32);
  assert.deepEqual(input, copy);
  const second = sha256(input);
  assert.notEqual(first, second);
  assert.deepEqual(first, second);
});
