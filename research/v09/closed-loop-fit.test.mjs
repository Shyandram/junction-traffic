// v0.9 Task 15: the closed-loop fit machinery on synthetic inputs (no clip, no day): the start tables, the objective, DE and its resume, the data guard.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { D, DE, PARAMS, SEEDS, candidateObjective, clipObjective, createRng, evaluatedPoints, fromUnit, initialPopulation, makeTrials, runRestart, startRoles, startTable, summarise, toUnit } from "./closed-loop-fit.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dirs = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "v09-t15-")); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test("v09 t15 start tables regenerate the stored role-sigma tables", () => {
  const start = JSON.parse(readFileSync(join(here, "results/direct-start.json"), "utf8"));
  const roles = startRoles(start);
  for (const role of Object.values(roles)) {
    const table = startTable(role.median, role.sigma, role.bound_s);
    assert.equal(table.length, 100);
    for (let i = 0; i < 100; i++) assert.ok(Math.abs(table[i] / role.quantiles_s[i] - 1) < 1e-7, `quantile ${i}: ${table[i]} vs ${role.quantiles_s[i]}`);
  }
});

test("v09 t15 the objective sums metric over threshold and counts a null as the penalty", () => {
  const metrics = { exit_flow_wape_car: 0.15, exit_flow_wape_motorcycle: 0.3, lead_mae_s: 0.5, headway_median_abs_diff_s: 0.3, headway_w1_s: 0.6, travel_time_mae_s: null };
  const { sum, terms } = clipObjective(metrics);
  assert.deepEqual([terms.exit_flow_wape_car, terms.exit_flow_wape_motorcycle, terms.lead_mae_s, terms.headway_w1_s], [1, 2, 1, 2]);
  assert.equal(terms.travel_time_mae_s, 10);
  assert.ok(Math.abs(sum - 17) < 1e-12);
  const c = candidateObjective([[{ sum: 4 }, { sum: 6 }], [{ sum: 1 }, { sum: 3 }]]);
  assert.deepEqual(c.per_seed, [5, 2]);
  assert.equal(c.f, 2);
  assert.deepEqual(SEEDS, [42, 43, 44]);
});

test("v09 t15 bounds are ordered, the dimension supports the K-503 floor", () => {
  for (const p of PARAMS) assert.ok(p.lo < p.hi, p.id);
  assert.equal(D, 9);
  assert.ok(1500 >= 40 * D);
  const mid = PARAMS.map(p => (p.lo + p.hi) / 2);
  fromUnit(toUnit(mid)).forEach((v, j) => assert.ok(Math.abs(v - mid[j]) < 1e-12));
});

test("v09 t15 trials stay in the unit cube and the DE parameters are the registered ones", () => {
  const rng = createRng(1);
  const pop = initialPopulation(rng, DE.popPerDim * D);
  assert.equal(pop.length, 90);
  const trials = makeTrials(pop, rng);
  for (const t of trials) for (const v of t.u) assert.ok(v >= 0 && v <= 1);
  assert.equal(DE.F, 0.5);
  assert.equal(DE.CR, 0.9);
});

// A synthetic objective with its minimum at 0.3 in every unit coordinate.
const synthetic = async x => { const u = toUnit(x); return { f: u.reduce((s, v) => s + (v - 0.3) ** 2, 0), per_seed: [0, 0, 0], seconds: 0 }; };

test("v09 t15 DE improves on a synthetic objective, and an interrupted run resumes to the same log", async () => {
  const a = scratch();
  const b = scratch();
  const full = await runRestart({ dir: a, restart: 1, evaluator: synthetic, budget: 600, popSize: 30 });
  assert.equal(full.evaluations, 600);
  const bestFull = evaluatedPoints(a, 1)[0].f;
  const first = evaluatedPoints(a, 1).filter(r => r.generation === 0).sort((p, q) => p.f - q.f)[0].f;
  assert.ok(bestFull < first / 5, `best ${bestFull} vs best of the initial population ${first}`);
  // interrupt after 130 evaluations (inside generation 1), then resume
  let calls = 0;
  const counting = async x => { calls++; return synthetic(x); };
  const stop = await runRestart({ dir: b, restart: 1, evaluator: counting, budget: 600, popSize: 30, maxSeconds: -1 });
  assert.equal(stop.done, false);
  // maxSeconds -1 stops before any work; emulate a mid-run stop with a budget-limited evaluator
  let n = 0;
  const limited = async x => { if (n++ >= 130) throw new Error("stop"); return synthetic(x); };
  await assert.rejects(runRestart({ dir: b, restart: 1, evaluator: limited, budget: 600, popSize: 30 }), /stop/);
  const resumed = await runRestart({ dir: b, restart: 1, evaluator: synthetic, budget: 600, popSize: 30 });
  assert.equal(resumed.evaluations, 600);
  const key = rows => JSON.stringify(rows.map(r => [r.generation, r.i, r.f]));
  assert.equal(key(evaluatedPoints(a, 1).sort((p, q) => p.generation - q.generation || p.i - q.i)), key(evaluatedPoints(b, 1).sort((p, q) => p.generation - q.generation || p.i - q.i)));
  assert.equal(calls, 0);
});

test("v09 t15 summary reports spread and parameters within 1% of a bound", () => {
  const mid = PARAMS.map(p => (p.lo + p.hi) / 2);
  const edge = mid.slice();
  edge[0] = PARAMS[0].lo;
  const s = summarise([{ x: mid, f: 1 }, { x: edge, f: 2 }, { x: mid, f: 3 }]);
  assert.deepEqual(s.at_bounds.map(r => [r.restart, r.id, r.side]), [[2, PARAMS[0].id, "lower"]]);
  assert.ok(s.spread[0].range_of_unit > 0.4);
});

test("v09 t15 the sources name only calibration data", () => {
  const forbidden = [/A01-0/, /A02-0/, /A04-0/, /A05-0/, /A06-0/, /2025-04-21/, /2025-04-28/, /2025-03-/, /2025-04-07/, /2025-05-/, /i-?80/i, /us-?101/i, /zhubei/i, /wugu/i];
  for (const file of ["closed-loop-fit.mjs", "closed-loop-ankeng.mjs"]) {
    const text = readFileSync(join(here, file), "utf8").split("\n").filter(line => !/^\/\/ /.test(line)).join("\n");
    for (const re of forbidden) assert.ok(!re.test(text), `${file} names ${re}`);
  }
  const text = readFileSync(join(here, "closed-loop-fit.mjs"), "utf8");
  assert.ok(/CLIPS = Object.freeze\(\["A03-01", "A03-02", "A03-03"\]\)/.test(text));
  assert.ok(/ANKENG_DAY = "ankeng-2025-04-14"/.test(text));
});
