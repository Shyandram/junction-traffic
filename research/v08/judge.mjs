// v0.8 T4 judge (register rows K-411, K-412, K-449, K-451). Every limit comes from tolerances.json after its sha256 matches
// tolerance-lock.json; this file states no tolerance of its own (a test scans it for numeric literals). A failed comparison stays failed:
// nothing here retries, relaxes or re-seeds.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { compareRuns, criticalDensity, travelTimes } from "../meso-metrics.mjs";

const here = (name) => new URL(`./${name}`, import.meta.url);
const M_PER_KM = 1000; // unit conversion, not a tolerance

// Reads tolerances.json and refuses to return it when the lock does not match (also the other locked files).
export function loadTolerances() {
  const lock = JSON.parse(readFileSync(here("tolerance-lock.json"), "utf8"));
  const sha = (name) => createHash("sha256").update(readFileSync(here(name))).digest("hex");
  if (sha("tolerances.json") !== lock.sha256) throw new Error("judge: tolerances.json does not match tolerance-lock.json");
  for (const [name, expected] of Object.entries(lock.also_locked)) if (sha(name) !== expected) throw new Error(`judge: ${name} does not match tolerance-lock.json`);
  return JSON.parse(readFileSync(here("tolerances.json"), "utf8"));
}

// Mean vehicles per 60 s bin of one section, from either series shape (K-449): Junction rows carry mean_vehicles, SUMO rows density.
export function occupancySeries(series, section) {
  const row = series.sections[section.id];
  if (row.mean_vehicles) return row.mean_vehicles;
  return row.density_veh_per_km_lane.map((d) => (d * section.lanes * section.length_m) / M_PER_KM);
}

// K-411 non-vacuous test: the largest ratio of a section's bin mean occupancy to k_c * length * lanes, and whether it exceeds the limit.
export function nonVacuous(series, meso, tol = loadTolerances()) {
  let best = { ratio: 0, section: null };
  for (const section of meso.sections) {
    if (section.external || !series.sections[section.id]) continue;
    const capacity = (criticalDensity(section.fd) / M_PER_KM) * section.length_m * section.lanes;
    const ratio = Math.max(...occupancySeries(series, section)) / capacity;
    if (ratio > best.ratio) best = { ratio, section: section.id };
  }
  return { ...best, ok: best.ratio > tol.non_vacuous.occupancy_over_kc_lanes };
}

// The six checks on a metrics object { density_mae_over_kj, max_onset_diff_s, max_dissipation_diff_s, unmatched, completed_fraction_diff,
// travel_time_rel }; `tol` is the sumo_meso_ltm group.
export function judgeMetrics(metrics, tol = loadTolerances().sumo_meso_ltm) {
  const checks = {
    density: metrics.density_mae_over_kj <= tol.density_mae_over_kj,
    onset: metrics.max_onset_diff_s <= tol.time_s,
    dissipation: metrics.max_dissipation_diff_s <= tol.time_s,
    matched: metrics.unmatched <= tol.unmatched,
    completed: metrics.completed_fraction_diff <= tol.completed_fraction,
    travel_time: metrics.travel_time_rel <= tol.travel_time_rel,
  };
  return { pass: Object.values(checks).every(Boolean), checks };
}

// Metrics of one pair (K-449): `a` is the Junction run { series, trips }, `b` the SUMO run; `requested` is the number of requested trips.
export function pairMetrics(a, b, meso, requested = meso.demand.trips.length) {
  const cmp = compareRuns(a.series, b.series, meso);
  const done = (run) => run.trips.filter((t) => t.exit_s !== null && t.exit_s !== undefined).length;
  const ta = travelTimes(a.trips).mean_s;
  const tb = travelTimes(b.trips).mean_s;
  return {
    density_mae_over_kj: cmp.density_mae_over_kj, max_onset_diff_s: cmp.max_onset_diff_s, max_dissipation_diff_s: cmp.max_dissipation_diff_s,
    unmatched: cmp.unmatched,
    completed_a: done(a), completed_b: done(b), requested,
    completed_fraction_diff: Math.abs(done(a) - done(b)) / requested,
    mean_travel_a_s: ta, mean_travel_b_s: tb,
    travel_time_rel: ta === null || tb === null ? Infinity : Math.abs(ta - tb) / tb,
    sections: cmp.sections,
  };
}

// Verdict of one registered comparison: "non-discriminating" when either arm never exceeds the K-411 occupancy limit (not a pass),
// otherwise "pass" or "fail" by the six checks.
export function judgePair(a, b, meso, { tol = loadTolerances(), requested } = {}) {
  const metrics = pairMetrics(a, b, meso, requested);
  const vacuous = { a: nonVacuous(a.series, meso, tol), b: nonVacuous(b.series, meso, tol) };
  const { pass, checks } = judgeMetrics(metrics, tol.sumo_meso_ltm);
  const verdict = !(vacuous.a.ok && vacuous.b.ok) ? "non-discriminating" : pass ? "pass" : "fail";
  return { verdict, checks, metrics, non_vacuous: vacuous, thresholds: tol.sumo_meso_ltm };
}

// K-451: K-411 is discriminating only when both negative controls are judged fail and the S1 reference pair itself is not vacuous.
export function negativeControlStatus({ holes_off, js_fifo, reference_non_vacuous }, tol = loadTolerances()) {
  const must = tol.negative_controls.must_be_judged;
  const verdicts = { holes_off, js_fifo };
  const discriminating = holes_off === must && js_fifo === must && reference_non_vacuous === true;
  return { verdicts, must_be_judged: must, discriminating };
}
