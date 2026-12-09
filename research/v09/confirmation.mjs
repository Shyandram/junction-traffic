// v0.9 Task 16b: the pure parts of confirmation round 1 (rules register, "T16b 登記", T16b-5 to T16b-8): the K-520 label, the K-507 insufficiency
// reasons, the single-engine pooled error (the engine's half of the paired contrast of parity/experiment.mjs contrastTable, copied so the
// "in-sample vs confirmation" comparison of K-516 uses the same pooling), and the 2 delta trigger. No data is read here.
import { METRICS, blocks, mergedHeadways, windowSuperBlocks } from "../../parity/amit-metrics.mjs";
import { MIN_BLOCKS_PER_STRATUM } from "../../parity/delta.mjs";
import { MAX_NULL_DRAW_SHARE } from "../../parity/experiment.mjs";

export const PRIMARY = Object.freeze(Object.keys(METRICS).filter(name => METRICS[name].primary));
export const CONFIRMATION_SEEDS = Object.freeze([42, 43, 44, 45, 46, 47, 48, 49, 50, 51]); // K-500, K-517
export const MIN_CYCLES = 5; // K-507
export const MIN_EVENTS = 30; // K-507
export const CYCLE_METRICS = Object.freeze(PRIMARY.filter(name => METRICS[name].block === "cycle"));
const finite = v => typeof v === "number" && Number.isFinite(v);

/**
 * Pure. K-520: theta = Junction - SUMO error, upper = the 97.5th percentile of theta over the block resamples, delta = the locked delta.
 * `reasons` (T16b-7) non-empty => insufficient_data with those reasons. theta <= 0 and upper <= delta: pass; theta > 0 and upper <= delta:
 * equivalent-within-delta; theta > 0 and upper > delta: worse; theta <= 0 and upper > delta: insufficient_data (interval too wide).
 */
export function k520Label({ theta, upper, delta, reasons = [] }) {
  if (reasons.length) return { label: "insufficient_data", sublabel: reasons.join("; ") };
  if (!finite(theta) || !finite(upper) || !finite(delta)) return { label: "insufficient_data", sublabel: "theta, U or delta missing" };
  const covered = upper <= delta;
  if (theta <= 0) return covered ? { label: "pass", sublabel: null } : { label: "insufficient_data", sublabel: "區間過寬 (interval too wide: theta <= 0 but U > delta)" };
  return covered ? { label: "equivalent-within-δ", sublabel: null } : { label: "worse", sublabel: null };
}

/** Pure. The field-side counts a metric's K-507 floors read: complete cycles per clip, and the pooled number of events. */
export function fieldCounts(fields, metric) {
  const cycles = Object.fromEntries(fields.map(f => [f.clip, blocks(f, "cycle").length]));
  const events = fields.reduce((sum, field) => {
    if (metric === "headway_w1_s" || metric === "sub_half_second_share") return sum + field.cycles.filter(c => c.coverage === "complete").reduce((n, c) => n + mergedHeadways(c).length, 0);
    if (metric === "exit_flow_wape_car" || metric === "exit_flow_wape_motorcycle") {
      const type = metric.endsWith("car") ? "car" : "motorcycle";
      const wanted = new Set(windowSuperBlocks(field).flat());
      return sum + field.exit_windows.filter(w => wanted.has(w.start_s)).reduce((n, w) => n + w[type], 0);
    }
    if (metric === "travel_time_mae_s") return sum + blocks(field, "trip").length;
    return sum; // lead_mae_s: the observation unit is the cycle, so only the cycle floor applies (T16b-7 [assumption])
  }, 0);
  return { cycles_by_clip: cycles, events: metric === "lead_mae_s" ? null : events };
}

/** Pure. The T16b-7 reasons a metric is insufficient_data; `row` is a contrastTable row, `counts` is fieldCounts. */
export function insufficiencyReasons(row, counts) {
  const reasons = [];
  const lowBlocks = Object.entries(row.usable_by_clip).filter(([, n]) => n < MIN_BLOCKS_PER_STRATUM).map(([clip, n]) => `${clip}:${n}`);
  if (lowBlocks.length) reasons.push(`usable blocks < ${MIN_BLOCKS_PER_STRATUM} (${lowBlocks.join(", ")})`);
  if (row.draws > 0 && row.null_draws / row.draws > MAX_NULL_DRAW_SHARE) reasons.push(`null draws ${row.null_draws}/${row.draws} > ${MAX_NULL_DRAW_SHARE * 100}%`);
  if (!finite(row.point) || !finite(row.interval?.[1]) || !finite(row.delta)) reasons.push("theta, U or delta missing");
  if (CYCLE_METRICS.includes(row.metric)) {
    const low = Object.entries(counts.cycles_by_clip).filter(([, n]) => n < MIN_CYCLES).map(([clip, n]) => `${clip}:${n}`);
    if (low.length) reasons.push(`complete cycles < ${MIN_CYCLES} (${low.join(", ")})`);
  }
  if (counts.events !== null && counts.events < MIN_EVENTS) reasons.push(`field events ${counts.events} < ${MIN_EVENTS}`);
  return reasons;
}

// ---- single-engine pooled error (copy of the pooling in parity/experiment.mjs contrastTable, one engine) ---------------------------------------

function unitKeys(field, unit) {
  if (unit === "cycle_super_block") return windowSuperBlocks(field);
  if (["cycle", "window", "trip"].includes(unit)) return blocks(field, unit).map(key => [key]);
  throw new Error(`confirmation: unknown resampling unit ${unit}`);
}

/** The pooled pseudo-field and the (clip, kind, key) -> pooled key map (parity/experiment.mjs pooledField). */
export function pooledField(fields) {
  const keyOf = new Map();
  const cycles = [];
  const windows = [];
  const trips = [];
  for (const run of fields) {
    for (const cycle of run.cycles) { keyOf.set(`${run.clip}|cycle|${cycle.green_start_ns}`, cycles.length); cycles.push({ ...cycle, green_start_ns: cycles.length }); }
    for (const window of run.exit_windows) { keyOf.set(`${run.clip}|window|${window.start_s}`, windows.length); windows.push({ ...window, start_s: windows.length }); }
    for (const trip of run.trips) { keyOf.set(`${run.clip}|trip|${trip.agent_id}`, `${run.clip}/${trip.agent_id}`); trips.push({ ...trip, agent_id: `${run.clip}/${trip.agent_id}` }); }
  }
  return { run: { ...fields[0], clip: "pooled", cycles, exit_windows: windows, trips }, keyOf };
}

/** One pooled pseudo-run per seed of one engine's runs (parity/experiment.mjs pooledModel). Every clip must have the same seed set. */
export function pooledModel(runs, fields, keyOf) {
  const byClip = new Map(fields.map(field => [field.clip, new Map()]));
  for (const run of runs) {
    const seeds = byClip.get(run.clip);
    if (!seeds) throw new Error(`confirmation: run of ${run.clip} has no field run`);
    if (seeds.has(run.seed)) throw new Error(`confirmation: duplicate run ${run.clip} seed ${run.seed}`);
    seeds.set(run.seed, run);
  }
  const seedSets = [...byClip].map(([clip, seeds]) => [clip, [...seeds.keys()].sort((a, b) => a - b)]);
  for (const [clip, seeds] of seedSets) {
    if (!seeds.length) throw new Error(`confirmation: no run of ${clip}`);
    if (JSON.stringify(seeds) !== JSON.stringify(seedSets[0][1])) throw new Error(`confirmation: seeds differ between ${seedSets[0][0]} and ${clip}`);
  }
  return seedSets[0][1].map(seed => {
    const cycles = [];
    const windows = [];
    const trips = [];
    const admissions = [];
    for (const field of fields) {
      const run = byClip.get(field.clip).get(seed);
      for (const cycle of run.cycles) { const key = keyOf.get(`${field.clip}|cycle|${cycle.green_start_ns}`); if (key !== undefined) cycles.push({ ...cycle, green_start_ns: key }); }
      for (const window of run.exit_windows) { const key = keyOf.get(`${field.clip}|window|${window.start_s}`); if (key !== undefined) windows.push({ ...window, start_s: key }); }
      for (const trip of run.trips) { const key = keyOf.get(`${field.clip}|trip|${trip.agent_id}`); if (key !== undefined) trips.push({ ...trip, agent_id: key }); }
      admissions.push(...run.admissions.map(row => ({ ...row, agent_id: `${field.clip}/${row.agent_id}` })));
    }
    return { ...byClip.get(fields[0].clip).get(seed), clip: "pooled", cycles: cycles.sort((a, b) => a.green_start_ns - b.green_start_ns),
      exit_windows: windows.sort((a, b) => a.start_s - b.start_s), trips, admissions };
  });
}

/**
 * The pooled error of one engine for each primary metric on the clip-pooled block multiset (seeds pooled), as contrastTable's point estimate
 * is built (candidate error and reference error recomputed on the same multiset). `fields` are the clips' field runs, `runs` all runs of one engine.
 * `units` is protocol.experiments.<E>.contrast_resampling.units.
 */
export function pooledErrors(fields, runs, units, metrics = PRIMARY) {
  const sorted = fields.toSorted((a, b) => (a.clip < b.clip ? -1 : a.clip > b.clip ? 1 : 0));
  const { run: field, keyOf } = pooledField(sorted);
  const model = pooledModel(runs, sorted, keyOf);
  return Object.fromEntries(metrics.map(metric => {
    const m = METRICS[metric];
    const keys = sorted.flatMap(run => unitKeys(run, units[metric].unit).flat().map(key => keyOf.get(`${run.clip}|${m.block}|${key}`)));
    return [metric, m.error(model, field, keys)];
  }));
}

/** The error of one clip (seeds pooled) on that clip's own units, in the clip's own keys. */
export function clipErrors(field, runs, units, metrics = PRIMARY) {
  return Object.fromEntries(metrics.map(metric => {
    const m = METRICS[metric];
    const keys = unitKeys(field, units[metric].unit).flat();
    return [metric, m.error(runs, field, keys)];
  }));
}

/** Pure. K-516: the confirmation error minus the in-sample error per metric, and the 2 delta trigger (any metric whose gap exceeds 2 delta). */
export function twoDeltaTrigger(inSample, confirmation, deltas, metrics = PRIMARY) {
  const rows = metrics.map(metric => {
    const gap = finite(confirmation[metric]) && finite(inSample[metric]) ? confirmation[metric] - inSample[metric] : null;
    const delta = deltas[metric];
    return { metric, in_sample: inSample[metric], confirmation: confirmation[metric], gap, delta, two_delta: finite(delta) ? 2 * delta : null,
      exceeds_two_delta: gap !== null && finite(delta) ? gap > 2 * delta : null };
  });
  return { rows, triggered: rows.some(row => row.exceeds_two_delta === true), undecidable: rows.filter(row => row.exceeds_two_delta === null).map(row => row.metric) };
}
