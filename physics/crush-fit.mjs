// Car front Campbell coefficients fitted to the repo's NHTSA NCAP full-width rigid-barrier tests (crush-calibration.mjs).
//
// Method (per test, then one class value):
//   1. Campbell's linear barrier model V = b0 + b1·C, with C the six-point average crush and b0 = 2.24 m/s (the 5 mph
//      no-damage speed, the same assumption crush-calibration.mjs makes).
//   2. V is the speed whose kinetic energy equals the energy the engine deposits: in a barrier hit PhysicsWorld dissipates
//      ½mv²(1 − e²) with its default restitution e, so V = v·√(1 − e²).
//   3. Per unit of the width the engine divides by, clamp(body width, 0.3, 1.8) m (damage.js, structure.js), not the
//      measured indentation width: A = m·b0·b1/w, B = m·b1²/w.
//   4. The class value is the geometric mean of the per-test A and B (least squares on log A and log B, matching the
//      log-ratio score below).
// Scoring runs the same barrier test through the engine (modelCrush) and compares with the measured average crush.
// Leave-one-out refits on ten cars and scores the eleventh.
// Run: node physics/crush-fit.mjs [--json]
import { B0, NCAP_FRONTAL, average, modelCrush } from "./crush-calibration.mjs";
import { STIFFNESS } from "./damage.js";
import { PhysicsWorld } from "./world.js";

export const CAR_FRONT_TESTS = NCAP_FRONTAL.filter(row => row.type === "car");
const RESTITUTION = new PhysicsWorld().material.restitution;
const engineWidth = width => Math.max(0.3, Math.min(width, 1.8));

const geometricMean = values => Math.exp(values.reduce((sum, value) => sum + Math.log(value), 0) / values.length);
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length % 2 ? sorted[sorted.length >> 1] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
};

// Per-test A and B. `width` "engine" (clamped body width) or "indentation" (measured damage width L); `energy`
// "dissipated" (½mv²(1 − e²)) or "kinetic" (½mv²).
export function perTestCoefficients(test, { width = "engine", energy = "dissipated" } = {}) {
  const v = test.speed_kmh / 3.6 * (energy === "dissipated" ? Math.sqrt(1 - RESTITUTION ** 2) : 1);
  const w = width === "engine" ? engineWidth(test.width_m) : test.indentation_m;
  const b1 = (v - B0) / average(test.profile_m);
  return { A: test.mass * B0 * b1 / w, B: test.mass * b1 * b1 / w };
}

export function fitCarFront(tests, { aggregate = "geometric", ...options } = {}) {
  const rows = tests.map(test => perTestCoefficients(test, options));
  const pick = aggregate === "median" ? median : geometricMean;
  return { A: pick(rows.map(row => row.A)), B: pick(rows.map(row => row.B)) };
}

// Pooled least squares on √(2E/w) = A/√B + √B·C (the Campbell energy curve is linear in C after the square root).
export function pooledFit(tests, { width = "engine", energy = "dissipated" } = {}) {
  const points = tests.map(test => {
    const v = test.speed_kmh / 3.6 * (energy === "dissipated" ? Math.sqrt(1 - RESTITUTION ** 2) : 1);
    const w = width === "engine" ? engineWidth(test.width_m) : test.indentation_m;
    return [average(test.profile_m), v * Math.sqrt(test.mass / w)];
  });
  const n = points.length, mx = points.reduce((s, p) => s + p[0], 0) / n, my = points.reduce((s, p) => s + p[1], 0) / n;
  const slope = points.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / points.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
  const intercept = my - slope * mx;
  return { A: intercept * slope, B: slope * slope };
}

// Model / measured average crush per test, with the car front A and B temporarily set to `coefficients`.
export function scoreCarFront(tests, coefficients) {
  const front = STIFFNESS.car.front;
  const saved = front.slice();
  try {
    front[0] = coefficients.A;
    front[1] = coefficients.B;
    return tests.map(test => modelCrush(test) / average(test.profile_m));
  } finally {
    front.splice(0, front.length, ...saved);
  }
}

export function leaveOneOut(tests, fit = rows => fitCarFront(rows)) {
  return tests.map((test, index) => scoreCarFront([test], fit(tests.filter((_, other) => other !== index)))[0]);
}

export const logRms = ratios => Math.sqrt(ratios.reduce((sum, ratio) => sum + Math.log(ratio) ** 2, 0) / ratios.length);
export const meanOf = values => values.reduce((sum, value) => sum + value, 0) / values.length;

// Every candidate tried, for the record (docs/vehicle-deformation-validation.md).
export function fitCandidates(tests = CAR_FRONT_TESTS) {
  const perTest = (width, energy, aggregate) => rows => fitCarFront(rows, { width, energy, aggregate });
  const pooled = (width, energy) => rows => pooledFit(rows, { width, energy });
  const candidates = [
    ["b0/b1 per test, engine width, dissipated energy, geometric mean (shipped)", perTest("engine", "dissipated", "geometric")],
    ["b0/b1 per test, engine width, dissipated energy, median", perTest("engine", "dissipated", "median")],
    ["b0/b1 per test, engine width, kinetic energy, geometric mean", perTest("engine", "kinetic", "geometric")],
    ["b0/b1 per test, engine width, kinetic energy, median", perTest("engine", "kinetic", "median")],
    ["b0/b1 per test, indentation width, kinetic energy, geometric mean", perTest("indentation", "kinetic", "geometric")],
    ["b0/b1 per test, indentation width, kinetic energy, median", perTest("indentation", "kinetic", "median")],
    ["pooled least squares, engine width, kinetic energy", pooled("engine", "kinetic")],
    ["pooled least squares, indentation width, kinetic energy", pooled("indentation", "kinetic")],
  ];
  return candidates.map(([label, fit]) => {
    const { A, B } = fit(tests);
    const inSample = scoreCarFront(tests, { A, B });
    const heldOut = leaveOneOut(tests, fit);
    return { label, A, B, in_sample: inSample, held_out: heldOut, in_sample_log_rms: logRms(inSample), held_out_log_rms: logRms(heldOut),
      in_sample_mean: meanOf(inSample), held_out_mean: meanOf(heldOut) };
  });
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("physics/crush-fit.mjs")) {
  const rows = fitCandidates();
  if (process.argv.includes("--json")) console.log(JSON.stringify({ tests: CAR_FRONT_TESTS.map(t => t.testNo), restitution: RESTITUTION, b0_mps: B0, rows }, null, 1));
  else {
    console.log(`tests ${CAR_FRONT_TESTS.map(t => t.testNo).join(", ")}; b0 ${B0} m/s; engine restitution ${RESTITUTION}`);
    for (const row of rows) {
      console.log(`${row.label}\n  A ${row.A.toFixed(0)} N/m, B ${row.B.toFixed(0)} N/m²; model/measured in-sample log-RMS ${row.in_sample_log_rms.toFixed(3)} (mean ${row.in_sample_mean.toFixed(2)}), leave-one-out ${row.held_out_log_rms.toFixed(3)} (mean ${row.held_out_mean.toFixed(2)})`);
    }
  }
}
