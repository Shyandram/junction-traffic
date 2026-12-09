// v0.9 Task 14 tests: the shared DE loop, the objective arithmetic, the SUMO search space, the platoon check's pure parts, and the guard
// that nothing in the T14 files points at SUMO source. Synthetic inputs only; no SUMO run and no data are read.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { DE, initialState, reflect, runDe } from "./de-optimizer.mjs";
import { TERMS, clipScore, mrmin } from "./objective.mjs";
import { BOUNDS, COLUMNS, DIMENSIONS, PARAMETERS, variantOf } from "./sumo-calibrate.mjs";
import { codeProduct, complement, fullFactorial, halfFraction, judge, parseFcd, predictions, steadyGap } from "./sumo-platoon-check.mjs";
import { designPoints, steadyGaps } from "./junction-platoon-check.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const sphere = async x => x.reduce((a, b) => a + (b - 0.3) ** 2, 0);

test("v09 T14 de: the same seed gives the same evaluations, the budget counts the initial population and truncates the last generation", async () => {
  const bounds = Array.from({ length: 3 }, () => [-1, 1]); // population 30
  const run = async seed => {
    const seen = [];
    const state = await runDe({ bounds, budget: 100, state: initialState(seed), evaluate: sphere, onEvaluation: row => seen.push(row) });
    return { state, seen };
  };
  const a = await run(1), b = await run(1), c = await run(2);
  assert.deepEqual(a.seen, b.seen);
  assert.notDeepEqual(a.seen.map(r => r.x), c.seen.map(r => r.x));
  assert.equal(a.state.evaluations, 100);
  assert.equal(a.seen.length, 100);
  assert.equal(a.seen.filter(r => r.generation === 0).length, 30);
  assert.equal(a.state.done, true);
  assert.ok(a.seen.every(r => r.x.every(v => v >= -1 && v <= 1)));
  assert.ok(a.state.best.f <= Math.min(...a.seen.slice(0, 30).map(r => r.f)));
});

test("v09 T14 de: stopping after a generation and resuming from the JSON state equals one uninterrupted run", async () => {
  const bounds = Array.from({ length: 2 }, () => [0, 1]);
  const whole = [];
  await runDe({ bounds, budget: 90, state: initialState(3), evaluate: sphere, onEvaluation: row => whole.push(row) });
  const parts = [];
  let state = initialState(3);
  for (let pass = 0; pass < 20 && !state.done; pass++) {
    let generations = 0;
    state = JSON.parse(JSON.stringify(state));
    await runDe({ bounds, budget: 90, state, evaluate: sphere, onEvaluation: row => parts.push(row), onGeneration: () => { generations++; }, shouldPause: () => generations >= 1 });
  }
  assert.deepEqual(parts, whole);
});

test("v09 T14 de: the hyper-parameters are the registered K-517 values and reflection keeps a value in range", () => {
  assert.deepEqual(DE, { F: 0.5, CR: 0.9, populationPerDimension: 10 });
  assert.equal(reflect(-0.2, 0, 1), 0.2);
  assert.equal(reflect(1.3, 0, 1), 0.7);
  assert.equal(reflect(-3, 0, 1), 1); // reflected beyond the other bound, then clamped
});

test("v09 T14 objective: the six registered terms and thresholds; a null term makes a clip +Infinity; MRMin takes the smallest seed mean", () => {
  assert.deepEqual(TERMS, { exit_flow_wape_car: 0.15, exit_flow_wape_motorcycle: 0.15, lead_mae_s: 0.5, headway_median_abs_diff_s: 0.3, headway_w1_s: 0.3, travel_time_mae_s: 1.0 });
  assert.equal(clipScore({ a: 1, b: 2.5 }), 3.5);
  assert.equal(clipScore({ a: 1, b: null }), Infinity);
  const { objective, seeds } = mrmin({ 42: [4, 6], 43: [3, 3], 44: [Infinity, 1] });
  assert.equal(objective, 3);
  assert.deepEqual(seeds.map(s => s.score), [5, 3, Infinity]);
});

test("v09 T14 sumo-calibrate: D = 14, per-class registered bounds, floor 40 x D = 560 is below 1500, and variantOf writes both classes", () => {
  assert.equal(DIMENSIONS, 14);
  assert.equal(BOUNDS.length, 14);
  assert.equal(COLUMNS[0], "car.tau");
  assert.equal(COLUMNS[7], "motorcycle.tau");
  assert.ok(40 * DIMENSIONS <= 1500);
  assert.ok(PARAMETERS.every(p => p.hi > p.lo && p.lo >= 0));
  const x = BOUNDS.map(([lo, hi]) => (lo + hi) / 2);
  const variant = variantOf(x);
  assert.deepEqual(Object.keys(variant.vtype), ["car", "motorcycle"]);
  assert.equal(variant.vtype.car.tau, "1");
  assert.equal(variant.vtype.motorcycle.jmStoplineGap, "1");
  assert.equal(variant.vtype.car.speedFactor, undefined);
  assert.equal(variant.depart_speed, "request");
});

test("v09 T14 platoon design: the registered half fraction has 8 points with coded product +1, its complement the other 8, and predictions follow the registered formulas", () => {
  assert.equal(fullFactorial().length, 16);
  assert.equal(halfFraction().length, 8);
  assert.equal(complement().length, 8);
  assert.ok(halfFraction().every(p => codeProduct(p) === 1));
  const p = predictions({ tau: 1.5, speed: 25, length: 4.5, minGap: 1.0 });
  assert.ok(Math.abs(p.H0 - 1.68) < 1e-12 && Math.abs(p.H1 - 1.72) < 1e-12 && Math.abs(p.H2 - 1.8) < 1e-12);
  assert.ok(halfFraction().filter(q => q.length === 7.5).every(q => Math.abs(predictions(q).H0 - predictions(q).H2) < 1e-12)); // H0 and H2 coincide at L = 7.5
});

test("v09 T14 platoon measure: a synthetic steady platoon gives its head-to-head time gap, an unsettled follower is left out, and judge applies the 1% rule", () => {
  const ticks = (gapS, speed, extra = 0) => {
    const xml = ['<fcd-export>'];
    for (let step = 0; step <= 400; step++) {
      const t = step * 0.1;
      const lead = 1000 + speed * t;
      const follower = lead - gapS * speed;
      const wobble = extra ? extra * Math.sin(t) : 0;
      xml.push(`<timestep time="${t.toFixed(2)}"><vehicle id="p00" pos="${lead}" speed="${speed}"/><vehicle id="p01" pos="${follower}" speed="${speed}"/><vehicle id="p02" pos="${follower - gapS * speed}" speed="${speed + wobble}"/></timestep>`);
    }
    xml.push("</fcd-export>");
    return parseFcd(xml.join(""));
  };
  const result = steadyGap(["p00", "p01", "p02"], ticks(1.5, 20, 0.5), { windowS: 10 });
  assert.equal(result.settled, 1);
  assert.ok(Math.abs(result.gap_s - 1.5) < 1e-9);
  const rows = [{ predicted: { H0: 1.3, H1: 1.5, H2: 1.4 }, measured_gap_s: 1.5 }, { predicted: { H0: 1.2, H1: 1.5, H2: 1.4 }, measured_gap_s: 1.5 }];
  const verdict = judge(rows);
  assert.equal(verdict.H1.holds, true);
  assert.equal(verdict.H0.holds, false);
});

test("v09 T14 junction platoon: 8 car points and the net gap removes length and gap_m", () => {
  assert.equal(designPoints("car").length, 8);
  const ticks = [];
  for (let k = 0; k <= 400; k++) ticks.push({ t: k * 0.1, ids: new Map([["p00", { x: 500 + 20 * k * 0.1, speed: 20 }], ["p01", { x: 500 + 20 * k * 0.1 - 20 * 1.2 - 4.63 - 1.7, speed: 20 }]]) });
  const r = steadyGaps(["p00", "p01"], ticks, { length: 4.63, gap: 1.7, windowS: 10 });
  assert.ok(Math.abs(r.net_s - 1.2) < 1e-9);
});

test("v09 T14 guard: no T14 file refers to a SUMO source directory or source symbols", () => {
  const patterns = [/src\/(?:microsim|mesosim|netbuild|netimport|utils)\b/, /\bmicrosim\//, /\bsumo\/src\b/, /\bMSCFModel\b|\bMSVehicle\b|\bMSLane\b|\bMELoop\b/, /\.junction-env\/ext/];
  const files = ["sumo-platoon-check.mjs", "junction-platoon-check.mjs", "sumo-calibrate.mjs", "de-optimizer.mjs", "objective.mjs", "entry-speed-check.mjs"];
  const hits = [];
  for (const name of files) {
    const body = readFileSync(join(here, name), "utf8");
    for (const re of patterns) if (re.test(body)) hits.push(`${name}: ${re}`);
  }
  assert.deepEqual(hits, []);
});
