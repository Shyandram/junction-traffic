// v0.9 Task 7: the K-503 closed-loop budget and the K-526 heavy-hours estimate, computed from the measured evaluation times of
// research/v09/baseline-field.mjs. Pure arithmetic over registered constants; nothing here is fitted.
//
// K-503: per restart N = min(1500, floor(8 h / t_eval / 3)), 3 restarts, floor N >= 40 * D (D = fittable dimension, plan 4.2 says 8 to 12).
// t_eval is the wall time of ONE CANDIDATE EVALUATION as K-517 defines the objective: R = 3 simulation seeds, each over every
// calibration segment (A03-01, A03-02, A03-03 and the Ankeng calibration day). [assumption: the register does not say whether an
// "evaluation" is a candidate or one simulation; the candidate reading is the one that makes "both engines get the same number of
// evaluations" and the R = 3 repetition of K-517 meaningful. The single-simulation reading is reported next to it.]
//
// Usage: node research/v09/budget.mjs --amit FILE --ankeng FILE [--out FILE]
import { readFileSync, writeFileSync } from "node:fs";

export const BUDGET = Object.freeze({ max_evaluations_per_restart: 1500, hours: 8, restarts: 3, min_evaluations_per_dimension: 40, seeds_per_candidate: 3 });
export const HEAVY_LIMIT_DAYS = 3; // K-526
export const DIMENSIONS = Object.freeze([8, 12]); // plan 4.2: D about 8 to 12

/** Pure. N per restart for a candidate-evaluation time in seconds. */
export function evaluationsPerRestart(tEvalSeconds, budget = BUDGET) {
  if (!(tEvalSeconds > 0)) throw new Error("budget: the evaluation time must be positive");
  return Math.min(budget.max_evaluations_per_restart, Math.floor(budget.hours * 3600 / tEvalSeconds / budget.restarts));
}

/** Pure. The decision of K-503 for N and D: run DE, or follow the fall-back order (freeze, surrogate, controller). */
export function floorDecision(n, d, budget = BUDGET) {
  const floor = budget.min_evaluations_per_dimension * d;
  const freezable = Math.floor(n / budget.min_evaluations_per_dimension); // largest D that N still supports
  return { d, floor, n, runs_de: n >= floor, max_supported_dimension: freezable };
}

const mean = v => v.reduce((s, x) => s + x, 0) / v.length;

/** Pure. Evaluation times from the two baseline documents (mean over the passes, pre-g27 = the scoring line of R20). */
export function measuredTimes(amit, ankeng, mode = "pre-g27") {
  const clipSeconds = id => { const row = amit.rows.find(r => r.clip === id); return mean(row.modes[mode].passes.map(p => p.seconds)); };
  const a03 = ["A03-01", "A03-02", "A03-03"].map(clipSeconds);
  const a02 = ["A02-01", "A02-02", "A02-03"].map(clipSeconds);
  const day = ankeng.rows.find(r => r.day === "ankeng-2025-04-14");
  const dayPasses = day.modes[mode].passes;
  const calibrationDay = mean(dayPasses.map(p => p.seconds)) + day.load_s;
  const developmentDays = ankeng.rows.filter(r => r.modes?.[mode] && r.role === "development").map(r => ({ day: r.day, seconds: mean(r.modes[mode].passes.map(p => p.seconds)) + r.load_s }));
  return { a03_clip_s: a03, a03_sum_s: a03.reduce((s, x) => s + x, 0), a02_clip_s: a02, a02_sum_s: a02.reduce((s, x) => s + x, 0), ankeng_calibration_day_s: calibrationDay, ankeng_development_days: developmentDays };
}

/** Pure. The budget block and the heavy-hours table. `sumoSeconds` are the SUMO per-clip wall times of the archived P3 records. */
export function budgetReport(times, { sumoAmitCalibrationSumS, sumoAnkengDayS, budget = BUDGET } = {}) {
  const tFull = budget.seeds_per_candidate * (times.a03_sum_s + times.ankeng_calibration_day_s);
  const tAmit = budget.seeds_per_candidate * times.a03_sum_s;
  const tSingle = times.ankeng_calibration_day_s;
  const reading = (name, t) => ({ name, t_eval_s: t, n_per_restart: evaluationsPerRestart(t, budget), decisions: DIMENSIONS.map(d => floorDecision(evaluationsPerRestart(t, budget), d, budget)) });
  const full = reading("candidate = 3 seeds x (A03-01..03 + Ankeng calibration day)", tFull);
  const readings = [full, reading("candidate = 3 seeds x A03-01..03 only (Ankeng calibration day scored at the end)", tAmit),
    reading("one simulation = the Ankeng calibration day", tSingle)];
  // K-526 heavy hours (single pinned core, no lock waiting). Each line is an upper bound or a measured product.
  const nFull = full.n_per_restart;
  const hours = s => s / 3600;
  const t = {
    t15_junction_de: hours(budget.restarts * nFull * tFull), // by construction at most budget.hours
    t14_sumo_calibration_equal_budget: hours(budget.restarts * nFull * budget.seeds_per_candidate * ((sumoAmitCalibrationSumS ?? 0) + (sumoAnkengDayS ?? times.ankeng_calibration_day_s))),
    // [assumption] 2 candidates per engine; the plan's six development days (3 per round) as if all were scorable (only 3 of 7 Ankeng days are, see the baseline); 10 seeds; A02 as one set.
    t16_confirmation: hours(2 * 2 * 10 * (times.a02_sum_s + 6 * times.ankeng_calibration_day_s)),
    t23_holdout: hours(2 * 10 * (3 * times.ankeng_calibration_day_s) + 2 * 10 * 0.5 * 16), // three replacement days, both engines, 10 seeds, plus 16 AMIT holdout clips at about 0.5 s
    t24_us101_single_run: 0.5, // [assumption] one frozen run, order of half an hour
    t19_puding: 0.5, // [assumption] two backends, one run each
    t7_baseline: hours(times.a03_sum_s * 4 + times.a02_sum_s * 4 + times.ankeng_calibration_day_s * 4 + times.ankeng_development_days.reduce((s, d) => s + d.seconds, 0) * 4),
  };
  const total = Object.values(t).reduce((s, x) => s + x, 0);
  return { constants: budget, dimensions: DIMENSIONS, readings, locked_reading: full.name, heavy_hours: { ...t, total_cpu_hours: total, limit_days: HEAVY_LIMIT_DAYS, limit_hours: HEAVY_LIMIT_DAYS * 24,
    within_limit: total <= HEAVY_LIMIT_DAYS * 24, margin_factor_to_limit: (HEAVY_LIMIT_DAYS * 24) / total } };
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const flag = name => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
  const amit = JSON.parse(readFileSync(flag("--amit"), "utf8"));
  const ankeng = JSON.parse(readFileSync(flag("--ankeng"), "utf8"));
  const sumoAmit = ["A03-01", "A03-02", "A03-03"].reduce((s, id) => s + (amit.rows.find(r => r.clip === id).sumo_default.wall_s_median ?? 0), 0);
  const report = { schema: "v09-budget-v1", measured: measuredTimes(amit, ankeng), ...budgetReport(measuredTimes(amit, ankeng), { sumoAmitCalibrationSumS: sumoAmit }) };
  const text = `${JSON.stringify(report, null, 1)}\n`;
  if (flag("--out")) writeFileSync(flag("--out"), text); else process.stdout.write(text);
}
