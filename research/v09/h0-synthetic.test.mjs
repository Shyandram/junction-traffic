import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { analyticLabels, analyticScenarios, build, createNormal, label, measuresOf, normalCdf, simulate } from "./h0-synthetic.mjs";
import { createLcg } from "../../parity/stats.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("v09 h0 label rule follows K-520", () => {
  assert.equal(label(-0.1, 0.5, 1), "pass");
  assert.equal(label(0, 1, 1), "pass", "theta = 0 counts as theta <= 0");
  assert.equal(label(0.1, 0.5, 1), "equivalent-within-δ");
  assert.equal(label(0.1, 1.5, 1), "worse");
  assert.equal(label(-0.1, 1.5, 1), "insufficient_data");
});

test("v09 h0 normal cdf and the standard normal stream", () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(normalCdf(1.96) - 0.9750021) < 1e-6);
  assert.ok(Math.abs(normalCdf(-1.645) - 0.0499848) < 1e-6);
  const normal = createNormal(createLcg(42));
  const xs = Array.from({ length: 20000 }, normal);
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const variance = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length;
  assert.ok(Math.abs(mean) < 0.03 && Math.abs(variance - 1) < 0.05);
  assert.deepEqual(Array.from({ length: 5 }, createNormal(createLcg(42))), Array.from({ length: 5 }, createNormal(createLcg(42))));
});

test("v09 h0 registered form: equivalent is unreachable and pass is 39.8% per measure", () => {
  const [m] = measuresOf({ x: 1 }, ["x"]);
  assert.ok(Math.abs(m.s - Math.SQRT2 / 1.96) < 1e-12);
  const p = analyticLabels(m.s, m.w, m.delta);
  assert.ok(Math.abs(p.pass - 0.3978) < 5e-4);
  assert.equal(p["equivalent-within-δ"], 0);
  assert.ok(Math.abs(p.worse - 0.5) < 1e-6);
  assert.ok(Math.abs(Object.values(p).reduce((a, b) => a + b, 0) - 1) < 1e-9);
});

test("v09 h0 narrow interval gives equivalent a real probability and the analytic sums stay 1", () => {
  const p = analyticLabels(0.2, 0.3, 1);
  assert.ok(p["equivalent-within-δ"] > 0.49 && p.worse < 0.01);
  assert.ok(Math.abs(Object.values(p).reduce((a, b) => a + b, 0) - 1) < 1e-9);
  const q = analyticLabels(0.5, 1.5, 1);
  assert.equal(q["equivalent-within-δ"], 0);
  assert.ok(q.insufficient_data > 0 && Math.abs(Object.values(q).reduce((a, b) => a + b, 0) - 1) < 1e-9);
});

test("v09 h0 draws are deterministic and agree with the analytic scenario probabilities", () => {
  const suites = { a: measuresOf({ m1: 1, m2: 2, m3: 0.5 }, ["m1", "m2", "m3"]), b: measuresOf({ n1: 0.3 }, ["n1"]) };
  const scenarios = { one: ["a"], both: ["a", "b"] };
  const first = simulate({ suites, scenarios });
  assert.deepEqual(simulate({ suites, scenarios }), first);
  const analytic = analyticScenarios({ suites, scenarios });
  for (const name of Object.keys(scenarios)) {
    for (const key of ["all_pass", "no_worse"]) assert.ok(Math.abs(first.scenarios[name][key] - analytic[name][key]) < 0.012, `${name} ${key}`);
  }
  assert.ok(first.scenarios.both.all_pass <= first.scenarios.one.all_pass, "more suites cannot raise the all-pass odds");
});

test("v09 h0 committed result is what the build produces from the locked protocol", async () => {
  const committed = JSON.parse(readFileSync(join(ROOT, "research/v09/results/h0-synthetic.json"), "utf8"));
  const rebuilt = JSON.parse(JSON.stringify(await build()));
  assert.deepEqual(rebuilt, committed);
  assert.equal(committed.draws, 10000);
  assert.equal(committed.seed, 42);
  assert.equal(committed.registered.analytic_scenarios.labelled_A06.no_worse > 0.015, true);
});
