// v0.9 Task 16a: identifiability analysis, rankings, CF3 swap construction and the data guard, on synthetic inputs (no clip, no day, no run).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { SWAPS, cf3Label, isTestable, swapOverride } from "./cf3.mjs";
import { PARAMS, candidateOverride, loadBase, x0Of } from "./closed-loop-fit.mjs";
import { betterPoints, boundFlags, effectiveParameters, eliteCorrelation, ranks, rankings, restartDispersion, rUsInFittedSet, sampleSd, spearman, verdict } from "./identifiability.mjs";

const here = dirname(fileURLToPath(import.meta.url));

test("v09 t16a sample sd, average ranks and spearman", () => {
  assert.ok(Math.abs(sampleSd([1, 2, 3, 4]) - Math.sqrt(5 / 3)) < 1e-12);
  assert.deepEqual(ranks([3, 1, 1, 2]), [4, 1.5, 1.5, 3]);
  assert.ok(Math.abs(spearman([1, 2, 3, 4], [10, 20, 30, 40]) - 1) < 1e-12);
  assert.ok(Math.abs(spearman([1, 2, 3, 4], [4, 3, 2, 1]) + 1) < 1e-12);
});

test("v09 t16a bound flags use 1% of the width (K-530) and a 5% descriptive band", () => {
  const f = boundFlags([0.005, 0.5, 0.97, 0.9], [[0, 1], [0, 1], [0, 1], [0, 1]], ["a", "b", "c", "d"]);
  assert.deepEqual(f.map(r => r.at_bound), [true, false, false, false]);
  assert.deepEqual(f.map(r => r.near_bound), [false, false, true, false]);
  assert.equal(f[2].side, "upper");
});

test("v09 t16a restart dispersion is strict (K-518)", () => {
  assert.equal(restartDispersion([10, 10.2, 10.4], [10, 10.1, 9.9, 10.3, 10.4]).passes, true);
  assert.equal(restartDispersion([10, 11, 12], [10, 10.01, 9.99]).passes, false);
});

test("v09 t16a effective parameters compare the profile range with the restart's own seed noise", () => {
  const rows = [];
  for (const restart of [1, 2, 3]) for (let g = 0; g < 9; g++) {
    rows.push({ restart, param: "p", f: 10 + (g === 4 ? 0 : 0.05 * g) }); // range 0.4
    rows.push({ restart, param: "q", f: 10 + (restart === 1 ? 0.5 * g : 0.01 * g) }); // effective only in restart 1
    rows.push({ restart, param: "r", f: 10 });
  }
  const eff = effectiveParameters(rows, ["p", "q", "r"], { 1: 0.3, 2: 0.3, 3: 0.3 });
  assert.equal(eff[0].consistent, true);
  assert.equal(eff[1].effective_restarts, 1);
  assert.equal(eff[2].flat, true);
});

test("v09 t16a better points are listed with their gain and never replace anything", () => {
  const rows = [{ restart: 1, param: "a", value: 1, f: 9 }, { restart: 1, param: "b", value: 2, f: 11 }, { restart: 2, param: "a", value: 3, f: 8.5 }];
  const better = betterPoints(rows, { 1: 10, 2: 10 });
  assert.deepEqual(better.map(b => [b.restart, b.param, b.gain]), [[2, "a", 1.5], [1, "a", 1]]);
});

test("v09 t16a elite correlation finds a built-in dependence and respects the fraction", () => {
  const evaluations = [];
  let a = 7;
  const rand = () => { a = (a * 48271) % 2147483647; return a / 2147483647; };
  for (let i = 0; i < 400; i++) { const u = rand(); evaluations.push({ restart: 1, f: u + 0.001 * rand(), x: [u, u + 0.01 * rand(), rand()] }); }
  const c = eliteCorrelation(evaluations, [[0, 1.1], [0, 1.1], [0, 1]], ["a", "b", "c"], { fraction: 0.25 });
  assert.equal(c.elite_points, 100);
  assert.ok(c.pairs_above_limit.some(p => p.a === "a" && p.b === "b" && p.rho > 0.9));
  assert.ok(!c.pairs_above_limit.some(p => p.b === "c" || p.a === "c"));
});

test("v09 t16a verdict names every failing item", () => {
  const names = ["a", "b"];
  const effective = effectiveParameters([1, 2, 3].flatMap(restart => [{ restart, param: "a", f: 1 }, { restart, param: "a", f: 3 }, { restart, param: "b", f: 1 }]), names, { 1: 0.1, 2: 0.1, 3: 0.1 });
  const v = verdict({ dispersion: { passes: false }, names,
    boundFlagsByRestart: [{ restart: 1, flags: boundFlags([0, 0.5], [[0, 1], [0, 1]], names) }],
    effective, correlation: { pairs_above_limit: [{ a: "a", b: "b", rho: 0.8 }] } });
  assert.equal(v.identifiable, false);
  assert.equal(v.failing.length, 2); // dispersion and a main parameter at a bound; b is flat so the pair does not count
  assert.deepEqual(v.main_at_bound, [{ restart: 1, id: "a", side: "lower" }]);
});

test("v09 t16a rankings give both orders, the margin and whether the leaders agree", () => {
  const rows = [{ key: "x", amit_f: 8, ankeng: 3 }, { key: "y", amit_f: 9, ankeng: 1 }, { key: "z", amit_f: 10, ankeng: 2 }];
  const r = rankings(rows);
  assert.equal(r.leader_amit_only, "x");
  assert.equal(r.leader_combined, "y");
  assert.equal(r.leaders_agree, false);
  assert.equal(r.margin_amit_only, 1);
  assert.equal(r.margin_combined, 1);
  assert.deepEqual(r.table.map(t => t.key), ["y", "x", "z"]);
  assert.equal(r.table[1].rank_amit_only, 1);
  // ties on S fall to the smaller AMIT f
  assert.equal(rankings([{ key: "p", amit_f: 5, ankeng: 2 }, { key: "q", amit_f: 4, ankeng: 3 }]).leader_combined, "q");
});

test("v09 t16a the fitted ids of both engines contain no R_us member", () => {
  assert.deepEqual(rUsInFittedSet(PARAMS.map(p => p.id)), []);
  assert.deepEqual(rUsInFittedSet(["car.tau", "car.sigma", "car.startupDelay"]), []);
  assert.deepEqual(rUsInFittedSet(["reaction_time_sigma"]), ["reaction_time_sigma"]);
});

const start = JSON.parse(readFileSync(join(here, "results/direct-start.json"), "utf8"));
const base = loadBase(start);
const x = x0Of(base).map((v, j) => (j === 4 ? 3.4 : v));
const args = { clip: "A03-01", seed: 42, r0: { admission: "demand-speed-adaptive-v1" } };

test("v09 t16a swapOverride with no swap equals candidateOverride exactly", () => {
  assert.deepEqual(swapOverride(base, x, { ...args, swap: null }), candidateOverride(base, x, args));
});

test("v09 t16a each swap changes only its own family", () => {
  const plain = swapOverride(base, x, { ...args, swap: null });
  const diffs = id => {
    const s = swapOverride(base, x, { ...args, swap: id });
    return { set: JSON.stringify(s.behaviour_set) !== JSON.stringify(plain.behaviour_set), start: JSON.stringify(s.behaviour.start_response) !== JSON.stringify(plain.behaviour.start_response),
      stop: JSON.stringify(s.behaviour.signal_stop) !== JSON.stringify(plain.behaviour.signal_stop) };
  };
  for (const id of ["gap", "headway", "acceleration", "comfort_decel"]) assert.deepEqual(diffs(id), { set: true, start: false, stop: false }, id);
  assert.deepEqual(diffs("start_follower"), { set: false, start: true, stop: false });
  const s = swapOverride(base, x, { ...args, swap: "start_follower" });
  const p = swapOverride(base, x, { ...args, swap: null });
  assert.deepEqual(s.behaviour.start_response.cells["car:2-4"], p.behaviour.start_response.cells["motorcycle:2-4"]);
  assert.deepEqual(s.behaviour.start_response.cells["motorcycle:5+"], p.behaviour.start_response.cells["car:5+"]);
  assert.deepEqual(s.behaviour.start_response.cells["car:1"], p.behaviour.start_response.cells["car:1"]);
  assert.throws(() => swapOverride(base, x, { ...args, swap: "start_head" }), /unknown swap/);
});

test("v09 t16a CF3 labels follow the registered rule and the testability table", () => {
  assert.deepEqual(SWAPS.filter(isTestable).map(s => s.id), ["start_follower", "comfort_decel"]);
  assert.equal(SWAPS.find(s => s.id === "start_follower").target, "headway_w1_s");
  assert.equal(cf3Label([0.3, 0.2, 0.25], 0.163, true).label, "discriminating");
  const non = cf3Label([0.1, 0.0, 0.05], 0.163, true);
  assert.equal(non.label, "non_discriminating");
  assert.equal(non.swapped_is_better, false);
  assert.equal(cf3Label([-0.3, -0.2], 0.163, true).swapped_is_better, true);
  assert.equal(cf3Label([5, 5], 0.163, false).label, "not_testable");
});

test("v09 t16a sources name no confirmation, development, holdout or external data", () => {
  for (const file of ["cf3.mjs", "identifiability.mjs", "identifiability-run.mjs", "identifiability-report.mjs"]) {
    const text = readFileSync(join(here, file), "utf8").replace(/\/\/.*$/gm, "");
    for (const name of ["A01-", "A02-", "A04", "A05", "A06", "2025-04-21", "2025-04-28", "2025-05", "2025-03", "us101", "i80", "holdout", "external_check", "contaminated", "alternate"]) {
      assert.ok(!text.toLowerCase().includes(name.toLowerCase()), `${file} names ${name}`);
    }
  }
});
