import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FAMILIES, fromLink, toLink, truncatedStandardNormal } from "./families.js";
import { TRUNC_INTERVALS, U, doubleOfHex, hexOfDouble } from "./golden-grid.mjs";
import { normalCdf, ppnd16 } from "./normal.js";

const golden = JSON.parse(readFileSync(new URL("./golden-vectors.json", import.meta.url), "utf8"));
const tsn = truncatedStandardNormal;
const ulp = x => 2 ** (Math.floor(Math.log2(Math.abs(x))) - 52);

test("fromLink inverts toLink within 2 ulp and the links match D16a", () => {
  // test fixture, not a model value
  for (const [family, value] of [["lognormal", 1.7], ["logitnormal", 0.4], ["probit", -3.2], ["truncnormal", 0.8]]) {
    assert.ok(Math.abs(fromLink(family, toLink(family, value)) - value) <= 2 * ulp(value), family);
  }
  assert.equal(toLink("lognormal", 1.7), Math.log(1.7));
  assert.equal(toLink("logitnormal", 0.4), Math.log(0.4 / (1 - 0.4)));
  assert.equal(toLink("probit", -3.2), -3.2);
  assert.equal(fromLink("lognormal", 0.5), Math.exp(0.5));
  assert.equal(fromLink("logitnormal", 0), 0.5);
  assert.deepEqual(Object.keys(FAMILIES), ["probit", "lognormal", "logitnormal", "truncnormal"]);
  assert.deepEqual(Object.values(FAMILIES).map(f => f.link), ["identity", "log", "logit", "identity"]);
  assert.deepEqual(FAMILIES.logitnormal.naturalBounds, [0, 1]);
  assert.ok(Object.isFrozen(FAMILIES) && Object.isFrozen(FAMILIES.probit));
  assert.throws(() => toLink("lognormal", 0), /lognormal/);
  assert.throws(() => toLink("logitnormal", 1), /logitnormal/);
  assert.throws(() => toLink("nope", 1), /unknown family/);
});

test("truncated normal stays inside [alpha, beta] and is monotone in u", () => {
  // test fixture, not a model value. Monotonicity is asserted only on these intervals: on far ones such as [6, 7] or [30, 31]
  // ulp-level non-monotonicity (about 1e-15) is expected from cancellation in the mass.
  const sorted = [...U].sort((p, q) => p - q);
  for (const [alpha, beta] of [[-1, 2], [2, 6], [-6, -2], [-0.5, 0.5]]) {
    let previous = -Infinity;
    for (const u of sorted) {
      const x = tsn(alpha, beta, u);
      assert.ok(x >= alpha && x <= beta, `[${alpha}, ${beta}] u=${u}`);
      assert.ok(x >= previous, `[${alpha}, ${beta}] monotone at u=${u}`);
      previous = x;
    }
  }
});

test("truncated normal obeys the reflection identity on far and mixed intervals", () => {
  // Note: on the one-sided intervals the identity holds by construction; only the mixed intervals test anything.
  // test fixture, not a model value
  for (const [a, b] of [[-0.001, 40], [-7, 22], [6, 7], [-7, -6], [30, 31], [-31, -30], [-1, 2], [-0.5, 0.5]]) {
    for (const u of U) assert.ok(Math.abs(tsn(a, b, u) + tsn(-b, -a, 1 - u)) <= 1e-12, `[${a}, ${b}] u=${u}`);
  }
});

test("truncated normal never snaps to the far bound at extreme u", () => {
  // test fixture, not a model value
  const grid = [...U, 2 ** -53, 1 - 2 ** -53].sort((p, q) => p - q);
  let previous = -Infinity;
  for (const u of grid) {
    const x = tsn(-0.001, 40, u);
    assert.ok(x >= previous, `non-decreasing at u=${u}`);
    previous = x;
  }
  assert.ok(tsn(-0.001, 40, 1 - 2 ** -53) < 9);
  for (let i = 0; i < 2000; i++) {
    const alpha = -5 + 5 * (i + 0.5) / 2000;
    assert.ok(tsn(alpha, 40, 1 - 2 ** -53) < 9, `alpha=${alpha}`);
  }
});

test("truncated median beyond 5 sigma uses upper-tail masses", () => {
  // test fixture, not a model value
  for (const [a, b] of [[6, 7], [30, 31]]) {
    const x = tsn(a, b, 0.5);
    const m = (normalCdf(-a) + normalCdf(-b)) / 2;
    assert.ok(Math.abs(normalCdf(-x) - m) / m < 1e-12, `[${a}, ${b}]`);
  }
});

test("truncatedStandardNormal rejects bad arguments", () => {
  for (const args of [[2, 1, 0.5], [NaN, 1, 0.5], [0, NaN, 0.5], [0, 1, 0], [0, 1, 1], [0, 1, NaN]]) {
    assert.throws(() => tsn(...args), /truncatedStandardNormal needs alpha <= beta and 0 < u < 1/, String(args));
  }
});

test("truncated normal handles degenerate and deep-tail intervals", () => {
  assert.equal(tsn(0.3, 0.3, 0.7), 0.3); // test fixture, not a model value
  assert.equal(tsn(40, 41, 0.5), 40); // no representable mass
  assert.equal(tsn(-41, -40, 0.5), -40);
});

test("truncated normal at u = 0.5 is the truncated median", () => {
  // test fixture, not a model value
  const x = tsn(-1, 2, 0.5);
  assert.ok(Math.abs(normalCdf(x) - (normalCdf(-1) + normalCdf(2)) / 2) < 1e-15);
});

test("truncated normal matches the transcription values recorded in the plan", () => {
  // test fixture, not a model value: values quoted from the plan's check in Node 24.22.3
  assert.ok(Math.abs(tsn(-0.001, 40, 1 - 2 ** -53) - 8.2923) < 5e-5);
  assert.ok(Math.abs(tsn(6, 7, 0.5) - 6.11136) < 5e-6);
  assert.ok(Math.abs(tsn(30, 31, 0.5) - 30.0231) < 5e-5);
});

test("family golden vectors reproduce bit-exactly under Node 24", () => {
  assert.equal(process.versions.node.split(".")[0], "24", "golden vectors are pinned under Node 24 (.node-version)");
  // test fixture, not a model value
  U.forEach((u, i) => {
    assert.equal(hexOfDouble(2.0 + 0.5 * ppnd16(u)), golden.probit[i], `probit ${u}`);
    assert.equal(hexOfDouble(fromLink("lognormal", Math.log(1.7) + 0.3 * ppnd16(u))), golden.lognormal[i], `lognormal ${u}`);
    assert.equal(hexOfDouble(fromLink("logitnormal", toLink("logitnormal", 0.4) + 1.1 * ppnd16(u))), golden.logitnormal[i], `logitnormal ${u}`);
  });
  assert.deepEqual(Object.keys(golden.truncnormal).sort(), Object.keys(TRUNC_INTERVALS).sort());
  for (const [name, [alpha, beta]] of Object.entries(TRUNC_INTERVALS)) {
    const entry = golden.truncnormal[name];
    assert.ok(Object.is(doubleOfHex(entry.alpha), alpha) && Object.is(doubleOfHex(entry.beta), beta), name);
    assert.equal(entry.values.length, U.length);
    U.forEach((u, i) => assert.equal(hexOfDouble(tsn(alpha, beta, u)), entry.values[i], `${name} u=${u}`));
  }
});
