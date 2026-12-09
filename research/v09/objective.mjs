// v0.9 Task 14 (K-517, K-532): the AMIT closed-loop objective of the field calibration, shared by the SUMO calibration (T14) and the
// Junction closed-loop fit (T15). Registered in docs/superpowers/research/2026-12-09-v09-rules-register.md (T14 registration, section D).
//   per seed, per clip: sum over six terms of (model error / G4 threshold); per seed: the mean over the clips; objective (MRMin):
//   the minimum over the seeds. A term that cannot be computed (null) makes that seed +Infinity (never replaced by a default).
import { METRICS, blocks } from "../../parity/amit-metrics.mjs";

/** metric name -> G4 threshold (K-532: flow 15%, first vehicle 0.5 s, headway median 0.3 s; K-517: headway W1 0.3 s, travel time 1 s). */
export const TERMS = Object.freeze({
  exit_flow_wape_car: 0.15,
  exit_flow_wape_motorcycle: 0.15,
  lead_mae_s: 0.5,
  headway_median_abs_diff_s: 0.3,
  headway_w1_s: 0.3,
  travel_time_mae_s: 1.0,
});

/** Pure. The six scaled terms of one run against its field run; `blockCache` (a Map) saves recomputing the field blocks per clip. */
export function runTerms(run, field, blockCache = new Map()) {
  const terms = {};
  for (const [name, threshold] of Object.entries(TERMS)) {
    const metric = METRICS[name];
    let keys = [];
    if (metric.block) {
      if (!blockCache.has(metric.block)) blockCache.set(metric.block, blocks(field, metric.block));
      keys = blockCache.get(metric.block);
    }
    const error = metric.error([run], field, keys);
    terms[name] = Number.isFinite(error) ? error / threshold : null;
  }
  return terms;
}

/** Pure. The sum of one clip's terms, or +Infinity if any is null. */
export const clipScore = terms => (Object.values(terms).some(v => v === null) ? Infinity : Object.values(terms).reduce((a, b) => a + b, 0));

/** Pure. MRMin of per-seed, per-clip scores: `scores` = { seed: [clipScore, ...] }; the seed score is the clip mean; the objective is the smallest seed score. */
export function mrmin(scores) {
  const seeds = Object.entries(scores).map(([seed, rows]) => ({ seed: Number(seed), score: rows.reduce((a, b) => a + b, 0) / rows.length }));
  return { objective: Math.min(...seeds.map(s => s.score)), seeds };
}
