// E-M3 (spec §8.5): the −6.6% ablation design, the micro free-speed measurement and the shared demand (plan Task 16).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { createExplorationTrial } from "./exploration-corridor.mjs";
import { ablationTrial, IN_SAMPLE_ARM, measureMicroFreeSpeed, planAblation, scoreAblation, V3_ARM, v3Line, waveSpeeds } from "./meso-ablation.mjs";

const demandSha256 = trial => createHash("sha256").update(JSON.stringify(trial.demand)).digest("hex");

test("the plan is the 2×2×2 design", () => {
  const plan = planAblation();
  assert.equal(plan.length, 8);
  const keys = plan.map(({ mesoHoles, closure, speed }) => `${mesoHoles}/${closure}/${speed}`);
  assert.equal(new Set(keys).size, 8);
  for (const row of plan) {
    assert.deepEqual(Object.keys(row), ["arm", "mesoHoles", "closure", "speed"]);
    assert.equal(typeof row.mesoHoles, "boolean");
    assert.equal(typeof row.closure, "boolean");
    assert.ok(row.speed === "nominal" || row.speed === "measured");
    assert.equal(row.arm, `${row.mesoHoles ? "holes-on" : "holes-off"}/${row.closure ? "closure" : "open"}/${row.speed}`);
  }
  assert.equal(new Set(plan.map(row => row.arm)).size, 8);
  // V3 is scored at the fixed nominal speed (final review I1); the measured-speed arm is an in-sample calibration.
  assert.equal(V3_ARM, "holes-on/closure/nominal");
  assert.equal(IN_SAMPLE_ARM, "holes-on/closure/measured");
  assert.ok(plan.some(row => row.arm === V3_ARM) && plan.some(row => row.arm === IN_SAMPLE_ARM));
});

test("measured free speed is positive and deterministic", () => {
  const trial = createExplorationTrial({ chunks: 3, microFrom: -4, microChunks: 1, closure: false });
  const first = measureMicroFreeSpeed(trial);
  assert.deepEqual(measureMicroFreeSpeed(trial), first);
  assert.ok(first.speed_mps > 0 && Number.isFinite(first.speed_mps));
  // Every trip spawns on lane 1 and enters lanes 2 and 3: two complete traversals each (lane 2, then lane 3 to despawn).
  assert.equal(first.traversals, 2 * trial.demand.length);
  // Space-mean speed: Σ length / Σ time, so it lies inside the desired speeds of the demand (12–15.0 m/s).
  assert.ok(first.speed_mps > 5 && first.speed_mps < 15.1, `${first.speed_mps}`);
  assert.throws(() => measureMicroFreeSpeed(createExplorationTrial({ chunks: 3, microFrom: -4, microChunks: 1 })), /open trial/);
});

test("arms share one demand", () => {
  const trials = planAblation().map(row => [row, ablationTrial(row, { seed: 47, measuredSpeedMps: 12.25 })]);
  const hashes = new Set(trials.map(([, trial]) => demandSha256(trial)));
  assert.equal(hashes.size, 1);
  assert.equal([...hashes][0], demandSha256(createExplorationTrial()));
  for (const [row, trial] of trials) {
    assert.deepEqual(trial.meso, { model: "ltm", holes: row.mesoHoles, speedMps: row.speed === "measured" ? 12.25 : 13 });
    assert.equal(trial.restrictions !== null, row.closure);
    assert.equal(trial.manifest.generation.seed, 47);
  }
});

// R13 on the synthetic FD: w = C/(k_j − C/v_f), k_j = 1/8 veh/m, C = 1/(headway · 0.1 s).
test("wave speeds follow R13 per headway class", () => {
  const { open, tunnel } = waveSpeeds(13);
  assert.equal(open.headway_ticks, 15);
  assert.equal(tunnel.headway_ticks, 19);
  assert.ok(Math.abs(open.w_mps - 9.04) < 0.01);
  assert.equal(open.limit_mps, (1 / 1.5) / (1 / 8));
  assert.equal(open.hole_ticks_400m, Math.ceil(Number((400 / open.w_mps / 0.1).toFixed(6))));
  assert.ok(tunnel.w_mps < open.w_mps);
});

// Synthetic means, not measured: each arm is scored against full micro with the same closure setting.
test("arms are scored against full micro with the same closure; V3 on the nominal arm, the measured arm kept apart", () => {
  const full_micro = { closure: { mean_travel_s: 400 }, open: { mean_travel_s: 300 } };
  const mean = row => (row.closure ? 380 : 297) + (row.speed === "measured" ? 15 : 0) + (row.mesoHoles ? 2 : 0);
  const score = scoreAblation(planAblation().map(row => ({ ...row, mean_travel_s: mean(row) })), full_micro);
  const { arms, v3, v3_calibrated_in_sample: calibrated, closure_increment_s } = score;
  for (const arm of arms) {
    const micro = arm.closure ? 400 : 300;
    assert.ok(Math.abs(arm.error_vs_micro - (arm.mean_travel_s - micro) / micro) < 1e-15, arm.arm);
  }
  // V3: 380 + 2 = 382 against 400 → −4.5%, a pass at the fixed nominal speed.
  assert.deepEqual(Object.keys(v3).sort(), ["arm", "basis", "error", "pass", "threshold"]);
  assert.equal(v3.arm, V3_ARM);
  assert.ok(Math.abs(v3.error - -18 / 400) < 1e-15);
  assert.equal(v3.pass, true);
  assert.equal(v3.threshold, 0.05);
  // In-sample: 380 + 15 + 2 = 397 → −0.75%. It never carries `pass`; admissibility is null until the user's rules exist.
  assert.deepEqual(Object.keys(calibrated).sort(), ["admissible", "arm", "basis", "error", "within_5pct"]);
  assert.equal(calibrated.arm, IN_SAMPLE_ARM);
  assert.ok(Math.abs(calibrated.error - -3 / 400) < 1e-15);
  assert.equal(calibrated.within_5pct, true);
  assert.equal(calibrated.admissible, null);
  assert.match(calibrated.basis, /in-sample/);
  // (hybrid − micro) with closure minus without: (380 − 400) − (297 − 300) = −17 s for every holes/speed pair here.
  assert.deepEqual(Object.keys(closure_increment_s).sort(), ["holes-off/measured", "holes-off/nominal", "holes-on/measured", "holes-on/nominal"]);
  for (const value of Object.values(closure_increment_s)) assert.ok(Math.abs(value - -17) < 1e-12);
  // Boundaries on the nominal arm: −5.25% fails, −5.00% exactly passes.
  const nominalAt = closed => scoreAblation(planAblation().map(row => ({ ...row, mean_travel_s: row.closure ? (row.speed === "nominal" ? closed : 400) : 300 })), full_micro);
  assert.equal(nominalAt(379).v3.pass, false);
  assert.equal(nominalAt(380).v3.pass, true);
  // A calibrated arm inside 5% does not rescue a nominal fail.
  assert.equal(nominalAt(379).v3_calibrated_in_sample.within_5pct, true);
});

// The E-M3 shape as measured at 4bff605 (nominal −6.60%, in-sample −1.86%), with synthetic means: nothing reads it as a pass.
test("a nominal fail with an in-sample arm inside 5% is V3 fail, and the CLI line says so", () => {
  const full_micro = { closure: { mean_travel_s: 1000 }, open: { mean_travel_s: 900 } };
  const score = scoreAblation(planAblation().map(row => ({ ...row,
    mean_travel_s: !row.closure ? 900 : row.speed === "nominal" ? 934 : 981.4 })), full_micro);
  assert.equal(score.v3.arm, "holes-on/closure/nominal");
  assert.ok(Math.abs(score.v3.error - -0.066) < 1e-12);
  assert.equal(score.v3.pass, false);
  assert.equal(score.v3_calibrated_in_sample.arm, "holes-on/closure/measured");
  assert.ok(Math.abs(score.v3_calibrated_in_sample.error - -0.0186) < 1e-12);
  assert.equal(score.v3_calibrated_in_sample.within_5pct, true);
  assert.equal(score.v3_calibrated_in_sample.admissible, null);
  assert.equal(v3Line(score), "V3 fail (nominal −6.60%); −1.86% only with in-sample v_f, admissibility pending");
});
