// G15 δ: the field-noise margin of each primary metric (spec 決定紀錄 Q1; plan R3; pre-flight F5, F6). δ is a clip-stratified
// block bootstrap of the field statistic, computed on field runs only (calibration and development clips), never on a
// model run. Clips pool at the value level (spec §8.2: a metric over a block multiset is recomputed on the pooled blocks),
// through one pooled pseudo-run so that METRICS[*].fieldStatistic is the only definition of each statistic.
import { METRICS, blocks, windowSuperBlocks } from "./amit-metrics.mjs";
import { validateAmitRun } from "./amit-run.mjs";
import { bootstrap, halfWidth, quantile, wasserstein1 } from "./stats.mjs";

/** The primary metrics (spec §8.1 ①–⑤; ① and ② approach-pooled per spec 決定紀錄 Q6), in METRICS order. */
export const AMIT_DELTA_METRICS = Object.keys(METRICS).filter(name => METRICS[name].primary);

/** F5: every stratum needs at least this many usable blocks. */
export const MIN_BLOCKS_PER_STRATUM = 2;
/** R3: δ of a W1 metric is the 95% bootstrap radius; of a scalar, the half-width of the 95% percentile interval. */
const RADIUS_QUANTILE = 0.95;

const finite = value => typeof value === "number" && Number.isFinite(value);
const usableValue = value => (Array.isArray(value) ? value.some(finite) : finite(value));
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * One pseudo-run holding every clip's cycles, windows and trips under fresh unique keys, plus the map from (clip, kind,
 * key) to the pooled key. fieldStatistic over pooled keys equals the statistic of the pooled values with multiplicity.
 */
function pooledRun(runs) {
  const cycles = [];
  const windows = [];
  const trips = [];
  const keyOf = new Map();
  for (const run of runs) {
    for (const cycle of run.cycles) {
      keyOf.set(`${run.clip}|cycle|${cycle.green_start_ns}`, cycles.length);
      cycles.push({ ...cycle, green_start_ns: cycles.length });
    }
    for (const window of run.exit_windows) {
      keyOf.set(`${run.clip}|window|${window.start_s}`, windows.length);
      windows.push({ ...window, start_s: windows.length });
    }
    for (const trip of run.trips) {
      const key = `${run.clip}/${trip.agent_id}`;
      keyOf.set(`${run.clip}|trip|${trip.agent_id}`, key);
      trips.push({ ...trip, agent_id: key });
    }
  }
  return { run: { ...runs[0], clip: "pooled", cycles, exit_windows: windows, trips }, keyOf };
}

function checkRuns(fieldRuns) {
  if (!Array.isArray(fieldRuns) || !fieldRuns.length) throw new Error("G15 δ: needs at least one field run");
  const seen = new Set();
  for (const run of fieldRuns) {
    if (run?.engine !== "field") throw new Error(`G15 δ: δ accepts field runs only (${run?.clip} is ${run?.engine})`);
    const errors = validateAmitRun(run);
    if (errors.length) throw new Error(`G15 δ: ${run.clip}: ${errors.join("; ")}`);
    if (seen.has(run.clip)) throw new Error(`G15 δ: duplicate clip ${run.clip}`);
    seen.add(run.clip);
  }
  return fieldRuns.toSorted((a, b) => compare(a.clip, b.clip));
}

/**
 * Resample units of one clip: each a list of block keys. A unit is one block, except for metrics resampled by
 * cycle-aligned super-blocks (exit flow, spec 決定紀錄 Q7), whose unit is a run of whole windows spanning whole cycles.
 */
function unitsOf(run, metric) {
  if (metric.resample === "cycle_super_block") return windowSuperBlocks(run);
  return blocks(run, metric.block).map(key => [key]);
}

/** δ of one metric over the strata in `runs` (sorted by clip). */
function deltaOf(name, runs, { draws, seed }) {
  const metric = METRICS[name];
  const { run: pooled, keyOf } = pooledRun(runs);
  const units = new Map(runs.map(run => [run.clip, unitsOf(run, metric)]));
  // Strata hold unit indices; a pair [clip, index] expands to the unit's block keys.
  const strata = new Map(runs.map(run => [run.clip, units.get(run.clip).map((_, index) => index)]));
  const pooledKeys = pairs => pairs.flatMap(([clip, index]) => units.get(clip)[index].map(key => keyOf.get(`${clip}|${metric.block}|${key}`)));
  const statistic = pairs => metric.fieldStatistic(pooled, pooledKeys(pairs));
  const usable = Object.fromEntries(runs.map(run => [run.clip,
    strata.get(run.clip).filter(index => usableValue(statistic([[run.clip, index]]))).length]));
  const allPairs = runs.flatMap(run => strata.get(run.clip).map(index => [run.clip, index]));
  const full = statistic(allPairs);

  let result;
  let point;
  let fieldN = null;
  if (metric.delta === "radius_w1") {
    // W1(F, F) = 0, so a W1 metric has no two-sided interval; its half-width analogue is the 95% radius of W1(F*, F) (F6).
    const reference = Array.isArray(full) ? full.filter(finite) : [];
    fieldN = reference.length;
    point = null;
    result = bootstrap(strata, pairs => {
      const sample = statistic(pairs);
      return Array.isArray(sample) && reference.length ? wasserstein1(sample.filter(finite), reference) : null;
    }, { draws, seed });
  } else {
    point = finite(full) ? full : null;
    result = bootstrap(strata, statistic, { draws, seed });
  }

  const row = { unit: metric.unit, kind: metric.delta, resample: metric.resample ?? "block",
    blocks_by_clip: Object.fromEntries([...units].map(([clip, list]) => [clip, list.reduce((n, unit) => n + unit.length, 0)])),
    units_by_clip: Object.fromEntries([...units].map(([clip, list]) => [clip, list.length])),
    usable_by_clip: usable, field_point: point, ...(fieldN === null ? {} : { field_n: fieldN }), draws, seed, null_draws: result.null_draws };
  const thin = Object.entries(usable).filter(([, n]) => n < MIN_BLOCKS_PER_STRATUM);
  const insufficient = reason => ({ status: "insufficient_data", value: null, ...row, reason });
  if (thin.length) return insufficient(thin.map(([clip, n]) => `${clip} has ${n} usable ${metric.resample ? "super-block" : "block"}${n === 1 ? "" : "s"} (< ${MIN_BLOCKS_PER_STRATUM})`).join("; "));
  if (result.null_draws > 0) return insufficient(`${result.null_draws} null draws of ${draws}`);
  let value;
  if (metric.delta === "radius_w1") value = quantile(result.samples, RADIUS_QUANTILE);
  else if (metric.delta === "halfwidth") value = halfWidth(result.samples);
  else if (metric.delta === "relative_halfwidth") {
    if (point === null || point === 0) return insufficient("zero field point: a relative half-width is undefined");
    value = halfWidth(result.samples) / Math.abs(point);
  } else throw new Error(`G15 δ: ${name} has no δ rule`);
  if (!finite(value)) return insufficient("non-finite δ");
  return { status: "locked", value, ...row };
}

/**
 * computeAmitDeltas(fieldRuns, { draws, seed }) -> { <primary metric>: { status, value, unit, kind, blocks_by_clip,
 * usable_by_clip, field_point, null_draws, draws, seed, per_clip } }. Strata are clips; each metric uses its own block
 * kind (cycle, full 120 s window, completed trip). `per_clip` repeats the rule on each clip alone, as a diagnostic only.
 */
export function computeAmitDeltas(fieldRuns, { draws = 10000, seed = 42 } = {}) {
  const runs = checkRuns(fieldRuns);
  return Object.fromEntries(AMIT_DELTA_METRICS.map(name => {
    const pooled = deltaOf(name, runs, { draws, seed });
    const perClip = Object.fromEntries(runs.map(run => {
      const one = deltaOf(name, [run], { draws, seed });
      return [run.clip, { status: one.status, value: one.value, field_point: one.field_point, usable_blocks: one.usable_by_clip[run.clip] }];
    }));
    return [name, { ...pooled, per_clip: perClip }];
  }));
}
