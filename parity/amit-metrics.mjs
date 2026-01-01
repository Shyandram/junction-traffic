// G15 AMIT error metrics on g15-amit-run-v1 records (parity/amit-run.mjs). Spec §8.1 lists the primary metrics,
// §8.2 the pooling rule: a metric over a block multiset B is recomputed on the pooled blocks (never an average of
// per-block errors), and several seeds of one clip are pooled. Every error returns null, never NaN, when a side has
// no usable value (plan Review Focus 1); wasserstein1 only ever receives finite numbers.
import { quantile, wasserstein1 } from "./stats.mjs";

export const BLOCK_KINDS = ["cycle", "window", "trip"];

/** Spec §5.4 / §8.1 ②: the share of headways below 0.5 s. */
export const SUB_HALF_SECOND_S = 0.5;
/** A request counts as delayed when it spawns more than half a step after its request (`assumed`: tolerance for clock rounding). */
const DELAY_TOLERANCE_STEPS = 0.5;

const SECOND_NS = 1e9;
const finite = value => typeof value === "number" && Number.isFinite(value);
const mean = values => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const w1 = (a, b) => wasserstein1(a.filter(finite), b.filter(finite));

const gaps = times => times.slice(1).map((t, i) => t - times[i]);
const byTime = rows => rows.map(row => row.t_s).filter(finite).sort((a, b) => a - b);

const withinCache = new WeakMap();
const mergedCache = new WeakMap();

/** Per channel, consecutive differences of crossing times; then pooled in channel order. */
export function withinChannelHeadways(cycle) {
  if (withinCache.has(cycle)) return withinCache.get(cycle);
  const channels = new Map();
  for (const row of cycle.crossings) {
    if (!channels.has(row.channel)) channels.set(row.channel, []);
    channels.get(row.channel).push(row);
  }
  const out = [...channels.keys()].sort((a, b) => a - b).flatMap(channel => gaps(byTime(channels.get(channel))));
  withinCache.set(cycle, out);
  return out;
}

/** The single-file definition of headways() in research/amit-signal-acceptance.mjs:20-26: ties give zero gaps. */
export function mergedHeadways(cycle) {
  if (mergedCache.has(cycle)) return mergedCache.get(cycle);
  const out = gaps(byTime(cycle.crossings));
  mergedCache.set(cycle, out);
  return out;
}

const entryHeadways = cycle => gaps(byTime(cycle.entry_crossings));

const indexCache = new WeakMap();
function indexOf(run) {
  if (!indexCache.has(run)) {
    indexCache.set(run, {
      cycles: new Map(run.cycles.map(cycle => [cycle.green_start_ns, cycle])),
      windows: new Map(run.exit_windows.map(window => [window.start_s, window])),
      trips: new Map(run.trips.map(trip => [trip.agent_id, trip])),
    });
  }
  return indexCache.get(run);
}

function fieldItem(field, table, key) {
  const item = indexOf(field)[table].get(key);
  if (!item) throw new Error(`G15 metrics: field run ${field.clip} has no ${table} block ${key}`);
  return item;
}

const complete = cycle => cycle?.coverage === "complete";
const travel = trip => (trip && finite(trip.entry_s) && finite(trip.exit_s) ? trip.exit_s - trip.entry_s : null);

/** research/amit-holdout.mjs:46-59: exit windows are 120 s bins. */
export const EXIT_WINDOW_S = 120;
/**
 * Nominal signal cycle per site, from the field green-start spacing of the field runs: A02 179.98–180.08 s, A03
 * 119.92–120.02 s. A02-03 changes plan after about 760 s (spacing 153, 147, then 120 s), so the site's opening
 * cycle is the nominal one. A site not listed here has no super-block length until a protocol version records one.
 */
export const NOMINAL_CYCLE_S = { A02: 180, A03: 120 };

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

/** The smallest run of whole windows that spans whole cycles: lcm(cycle, window) / window. */
export function superBlockWindows(cycleS, windowS = EXIT_WINDOW_S) {
  if (!Number.isSafeInteger(cycleS) || cycleS <= 0 || !Number.isSafeInteger(windowS) || windowS <= 0)
    throw new Error("G15 metrics: cycle and window lengths must be whole positive seconds");
  return cycleS / gcd(cycleS, windowS);
}

/**
 * Cycle-aligned super-blocks of a run's full exit windows (controller ruling, spec 決定紀錄 Q7; §8.1 ④): consecutive
 * windows in start order, superBlockWindows(NOMINAL_CYCLE_S[site]) per block, from the first window. Trailing windows
 * that do not fill a super-block are not a block. The metric unit stays the 120 s window; only the resample unit changes,
 * so that a resample does not mix signal phases (a 180 s cycle against 120 s windows repeats with a 360 s period).
 */
export function windowSuperBlocks(run) {
  const cycleS = NOMINAL_CYCLE_S[run.site];
  if (cycleS === undefined) throw new Error(`G15 metrics: no nominal cycle recorded for site ${run.site}`);
  const size = superBlockWindows(cycleS);
  const keys = blocks(run, "window").toSorted((a, b) => a - b);
  return Array.from({ length: Math.floor(keys.length / size) }, (_, b) => keys.slice(b * size, (b + 1) * size));
}

/** Block keys of a field run: complete-coverage cycles, 120 s exit windows, and trips the field completed. */
export function blocks(run, kind) {
  if (kind === "cycle") return run.cycles.filter(complete).map(cycle => cycle.green_start_ns);
  if (kind === "window") return run.exit_windows.map(window => window.start_s);
  if (kind === "trip") return run.trips.filter(trip => travel(trip) !== null).map(trip => trip.agent_id);
  throw new Error(`G15 metrics: unknown block kind ${kind}`);
}

/** Pool `extract` over the complete field cycles in keys (with multiplicity). */
function fieldCycles(field, keys, extract) {
  return keys.flatMap(key => {
    const cycle = fieldItem(field, "cycles", key);
    return complete(cycle) ? extract(cycle) : [];
  });
}

/** Pool `extract` over every seed's complete model cycle at each key; a seed missing the cycle contributes nothing. */
function modelCycles(modelRuns, keys, extract) {
  return modelRuns.flatMap(run => keys.flatMap(key => {
    const cycle = indexOf(run).cycles.get(key);
    return complete(cycle) ? extract(cycle) : [];
  }));
}

function distance(modelRuns, field, keys, extract) {
  if (!modelRuns.length) return null;
  return w1(modelCycles(modelRuns, keys, extract), fieldCycles(field, keys, extract));
}

const share = values => (values.length ? values.filter(h => h < SUB_HALF_SECOND_S).length / values.length : null);

/** (key, seed) pairs where both sides have a finite value of `pick`; returns the two pooled lists. */
function pairedValues(modelRuns, field, keys, pick) {
  const model = [];
  const reference = [];
  for (const run of modelRuns) {
    for (const key of keys) {
      const f = fieldItem(field, "cycles", key);
      const m = indexOf(run).cycles.get(key);
      if (!m) continue;
      const a = pick(m);
      const b = pick(f);
      if (finite(a) && finite(b)) { model.push(a); reference.push(b); }
    }
  }
  return { model, reference };
}

const queuedFirst = cycle => (cycle.queued === true && finite(cycle.first_s) ? cycle.first_s : null);

function leadError(modelRuns, field, keys) {
  const errors = [];
  for (const run of modelRuns) {
    for (const key of keys) {
      const reference = queuedFirst(fieldItem(field, "cycles", key));
      const model = indexOf(run).cycles.get(key)?.first_s;
      if (reference !== null && finite(model)) errors.push(Math.abs(model - reference));
    }
  }
  return mean(errors);
}

function wape(type) {
  return (modelRuns, field, keys) => {
    if (!modelRuns.length) return null;
    const observed = keys.map(key => fieldItem(field, "windows", key)[type]);
    const total = observed.reduce((sum, value) => sum + value, 0);
    if (!(total > 0)) return null;
    let absolute = 0;
    for (const run of modelRuns) {
      keys.forEach((key, i) => {
        const window = indexOf(run).windows.get(key);
        if (!window) throw new Error(`G15 metrics: model run ${run.clip} seed ${run.seed} has no exit window at ${key} s`);
        absolute += Math.abs(window[type] - observed[i]);
      });
    }
    return absolute / (modelRuns.length * total);
  };
}

function travelError(modelRuns, field, keys) {
  const errors = [];
  for (const run of modelRuns) {
    for (const key of keys) {
      const reference = travel(fieldItem(field, "trips", key));
      const model = travel(indexOf(run).trips.get(key));
      if (reference !== null && model !== null) errors.push(Math.abs(model - reference));
    }
  }
  return mean(errors);
}

function medianDifference(modelRuns, field, keys) {
  const model = [];
  const reference = [];
  for (const run of modelRuns) {
    for (const key of keys) {
      const f = fieldItem(field, "cycles", key);
      const m = indexOf(run).cycles.get(key);
      if (!complete(f) || !complete(m)) continue;
      const a = mergedHeadways(m);
      const b = mergedHeadways(f);
      // As compareAmitSignalAcceptance's headwayCycles: both sides need at least one interval.
      if (a.length && b.length) { model.push(...a); reference.push(...b); }
    }
  }
  if (!model.length) return null;
  return Math.abs(quantile(model, 0.5) - quantile(reference, 0.5));
}

/**
 * The field side of a paired metric that has no δ (and so no fieldStatistic): the finite field values of `pick` over the
 * keys. contrastTable counts a unit usable when it holds one (Task 14 ruling, amends Tasks 10+11 M-1).
 */
function pairedObservation(pick) {
  return (field, keys) => keys.map(key => pick(fieldItem(field, "cycles", key))).filter(finite);
}

function pairedDistance(pick) {
  return (modelRuns, field, keys) => {
    const { model, reference } = pairedValues(modelRuns, field, keys, pick);
    return w1(model, reference);
  };
}

/**
 * The confirmed start onsets of a cycle by vehicle (Task 15): green-to-sustained-motion time, from green, of each queued
 * vehicle whose onset the motion audit confirmed (cycle.starts, research/amit-signal-motion.mjs), whatever its leader or
 * status. A record written before Task 15 has no starts and is refused: the first-vehicle fallback is never read in their
 * place (pre-flight F7). Motorcycles that crossed the stop line on red and wait downstream of it are never candidates, so
 * they have no start (green-only stop-line rows, amit-signal-acceptance.mjs:6-10).
 */
export function confirmedOnsets(cycle) {
  if (!Array.isArray(cycle.starts)) throw new Error(`G15 metrics: cycle ${cycle.green_start_ns} has no starts (a record from before Task 15)`);
  return new Map(cycle.starts.filter(row => finite(row.onset_s)).map(row => [row.agent_id, row.onset_s]));
}

/**
 * W1 over the paired starts (protocol.metrics.amit.green_to_move_w1_s; Tasks 15+16 ruling I3): "paired" is field–model
 * pairing, a vehicle with a confirmed onset in both the field cycle and the model run's cycle of the same key, each side's
 * onset from green. Leader status (pre_leader_start, no_leader_trigger) and queue position play no part, so the target
 * does not move with the leader or trigger rules. Pairs are pooled over every (cycle, seed); the field list repeats per
 * seed (as pairedValues).
 */
function startDistance(modelRuns, field, keys) {
  const model = [];
  const reference = [];
  for (const run of modelRuns) {
    for (const key of keys) {
      const f = confirmedOnsets(fieldItem(field, "cycles", key));
      const m = indexOf(run).cycles.get(key);
      if (!m) continue;
      const a = confirmedOnsets(m);
      for (const id of [...f.keys()].filter(agent => a.has(agent)).sort()) { model.push(a.get(id)); reference.push(f.get(id)); }
    }
  }
  return w1(model, reference);
}

const completeCycles = run => run.cycles.filter(complete);

/** OLS slope of y on x; null without two distinct x. */
function olsSlope(points) {
  if (points.length < 2) return null;
  const mx = points.reduce((sum, [x]) => sum + x, 0) / points.length;
  const my = points.reduce((sum, [, y]) => sum + y, 0) / points.length;
  let sxx = 0;
  let sxy = 0;
  for (const [x, y] of points) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); }
  return sxx > 0 ? sxy / sxx : null;
}

/**
 * Queue position from which headways count as saturation headways: study §4.5 "Saturation headway from the 5th queued
 * vehicle onward" (Salles 2020: headways plateau from the 4th vehicle). A vehicle's headway is the gap to the crossing
 * before it, so the 5th vehicle's headway h5 = t5 − t4 is the first saturation headway (Tasks 15+16 fix round 1, M4).
 */
const SATURATION_FROM_POSITION = 5;

/**
 * Stop-line headways along the leader chains of one cycle (study §4.5 discharge-headway event: the green stop-line
 * crossing time). For each start row of position n ≥ 2 whose leader (position n − 1, same channel by the leader search)
 * also has a start row, h_n = t_n − t_(n−1). A row whose leader has no start row (a non-candidate leader, Tasks 15+16
 * fix round 2) gives no headway, so no headway spans a vehicle without a start row (fix round 3); nor does a pair where
 * either vehicle has no green crossing in the cycle. Returns the headways and the positions of the skipped rows.
 */
export function chainHeadways(cycle) {
  const crossed = new Map(cycle.crossings.map(row => [row.agent_id, row.t_s]));
  const byId = new Map(cycle.starts.map(row => [row.agent_id, row]));
  const headways = [];
  const skipped_no_start_row = [];
  const skipped_no_crossing = [];
  for (const row of cycle.starts) {
    if (row.position < 2) continue;
    const leader = row.leader_start === true ? byId.get(row.leader_id) : undefined;
    if (!leader || leader.position !== row.position - 1) skipped_no_start_row.push(row.position);
    else if (!crossed.has(row.agent_id) || !crossed.has(leader.agent_id)) skipped_no_crossing.push(row.position);
    else headways.push({ position: row.position, headway_s: crossed.get(row.agent_id) - crossed.get(leader.agent_id) });
  }
  return { headways, skipped_no_start_row, skipped_no_crossing };
}

/**
 * Saturation headways of a run (study §4.5, "from the 5th queued vehicle onward"): chainHeadways of position ≥ 5 over the
 * complete-coverage cycles, pooled in cycle and row order, with the skip counts of position ≥ 5 rows.
 */
export function saturationHeadways(run) {
  const result = { headways_s: [], skipped_no_start_row: 0, skipped_no_crossing: 0 };
  for (const cycle of completeCycles(run)) {
    const { headways, skipped_no_start_row, skipped_no_crossing } = chainHeadways(cycle);
    result.headways_s.push(...headways.filter(h => h.position >= SATURATION_FROM_POSITION).map(h => h.headway_s));
    result.skipped_no_start_row += skipped_no_start_row.filter(p => p >= SATURATION_FROM_POSITION).length;
    result.skipped_no_crossing += skipped_no_crossing.filter(p => p >= SATURATION_FROM_POSITION).length;
  }
  return result;
}

/**
 * Report-only descriptors of one run (plan Task 15): no δ, no field comparison, no gate. Both read the complete-coverage
 * cycles' start rows.
 * - start_wave_slope_s_per_pos: OLS slope of onset_s on queue position over paired starts.
 * - saturation_headway_s: median of saturationHeadways (h_n, n ≥ 5, between consecutive chain positions that both have
 *   start rows and green crossings). Queue positions are leader-chain depths (research/amit-signal-motion.mjs).
 * Start rows exist only for vehicles stopped inside the start window at pregreen: motorcycles that crossed the stop line
 * on red and wait downstream of it are not in them (and their crossings are not green stop-line rows either).
 */
export const DESCRIPTORS = {
  start_wave_slope_s_per_pos: run => olsSlope(completeCycles(run).flatMap(cycle => cycle.starts
    .filter(row => row.status === "paired" && finite(row.onset_s)).map(row => [row.position, row.onset_s]))),
  saturation_headway_s: run => quantile(saturationHeadways(run).headways_s, 0.5),
};

const admissionsOf = modelRuns => modelRuns.flatMap(run => run.admissions.map(row => ({ ...row, step_s: run.step_ns / SECOND_NS })));

// The three admission definitions below are `assumed` (spec §5.1 names them without defining them; adopted as assumed,
// Tasks 4+5 ruling). Task 8 carries the change to compare entry speed against the field entry speed.

/** `assumed`: delayed = never admitted, or admitted more than DELAY_TOLERANCE_STEPS steps after the request. */
function delayedShare(modelRuns) {
  const rows = admissionsOf(modelRuns);
  if (!rows.length) return null;
  const delayed = rows.filter(row => row.spawn_s === null || row.spawn_s - row.request_s > DELAY_TOLERANCE_STEPS * row.step_s);
  return delayed.length / rows.length;
}

/** `assumed`: median spawn − request delay over admitted requests; never-admitted ones are censored (see censoredCount). */
function delayMedian(modelRuns) {
  const delays = admissionsOf(modelRuns).filter(row => finite(row.spawn_s)).map(row => row.spawn_s - row.request_s);
  return quantile(delays, 0.5);
}

/** Requests never admitted by the end of the run: the right-censored delays left out of the median. */
export function censoredCount(modelRuns) {
  return admissionsOf(modelRuns).filter(row => row.spawn_s === null).length;
}

/**
 * `assumed`: mean |admitted − field| entry speed (ruling 201, fix round 1): the admitted speed against the field's unclipped
 * entry speed (field_entry_mps); requests never admitted or without a field speed are left out.
 */
function entrySpeedError(modelRuns) {
  const rows = admissionsOf(modelRuns).filter(row => finite(row.admitted_mps) && finite(row.field_entry_mps));
  return mean(rows.map(row => Math.abs(row.admitted_mps - row.field_entry_mps)));
}

function shareError(extract) {
  return (modelRuns, field, keys) => {
    if (!modelRuns.length) return null;
    const model = share(modelCycles(modelRuns, keys, extract));
    const reference = share(fieldCycles(field, keys, extract));
    return model === null || reference === null ? null : Math.abs(model - reference);
  };
}

/**
 * Per-channel rows over the complete cycles in keys (with multiplicity): stop-line crossings by class and the number
 * of within-channel headways, so the class confound of the equal-width bands stays visible next to per-channel metrics.
 */
export function channelRows(run, keys) {
  const rows = Array.from({ length: run.channels.count }, (_, channel) => ({ channel, car: 0, motorcycle: 0, other: 0, headways: 0 }));
  for (const key of keys) {
    const cycle = indexOf(run).cycles.get(key);
    if (!complete(cycle)) continue;
    for (const row of cycle.crossings) {
      const target = rows[row.channel];
      target[row.type === "car" || row.type === "motorcycle" ? row.type : "other"] += 1;
    }
    const perChannel = new Map();
    for (const row of cycle.crossings) perChannel.set(row.channel, (perChannel.get(row.channel) ?? 0) + 1);
    for (const [channel, n] of perChannel) rows[channel].headways += Math.max(0, n - 1);
  }
  return rows;
}

const nullIfEmpty = values => (values.length ? values : null);
const none = () => null;

/**
 * error(modelRuns, field, keys): modelRuns are seeds of one clip, pooled; keys is a block-key multiset (a key drawn
 * twice counts twice). fieldStatistic(field, keys) is what Task 7's δ bootstraps; `delta` names its δ rule (plan R3).
 */
export const METRICS = {
  // Approach-pooled: all channels as one file. The primary at every site, holdouts A04–A06 included, until lane-marking
  // positions are surveyed from the video frame (spec 決定紀錄 Q6: the equal-width bands split partly by vehicle class).
  headway_w1_s: { unit: "s", block: "cycle", primary: true, delta: "radius_w1",
    error: (modelRuns, field, keys) => distance(modelRuns, field, keys, mergedHeadways),
    fieldStatistic: (field, keys) => nullIfEmpty(fieldCycles(field, keys, mergedHeadways)) },
  sub_half_second_share: { unit: "1", block: "cycle", primary: true, delta: "halfwidth",
    error: shareError(mergedHeadways), fieldStatistic: (field, keys) => share(fieldCycles(field, keys, mergedHeadways)) },
  lead_mae_s: { unit: "s", block: "cycle", primary: true, delta: "halfwidth",
    error: leadError,
    // The same cycles the error scores: field-queued with a first crossing.
    fieldStatistic: (field, keys) => mean(keys.map(key => queuedFirst(fieldItem(field, "cycles", key))).filter(finite)) },
  exit_flow_wape_car: { unit: "1", block: "window", resample: "cycle_super_block", primary: true, delta: "relative_halfwidth",
    error: wape("car"), fieldStatistic: (field, keys) => mean(keys.map(key => fieldItem(field, "windows", key).car)) },
  exit_flow_wape_motorcycle: { unit: "1", block: "window", resample: "cycle_super_block", primary: true, delta: "relative_halfwidth",
    error: wape("motorcycle"), fieldStatistic: (field, keys) => mean(keys.map(key => fieldItem(field, "windows", key).motorcycle)) },
  travel_time_mae_s: { unit: "s", block: "trip", primary: true, delta: "halfwidth",
    error: travelError, fieldStatistic: (field, keys) => mean(keys.map(key => travel(fieldItem(field, "trips", key))).filter(finite)) },

  // Per-channel (spec §5.4, R5 equal-width bands `assumed`): reported, never gating, and never given a δ, at every site
  // until the lane-marking positions are surveyed (spec 決定紀錄 Q6). `channel_rows` gives each channel's car/motorcycle counts.
  headway_w1_per_channel_s: { unit: "s", block: "cycle", primary: false, delta: null, channel_rows: channelRows,
    error: (modelRuns, field, keys) => distance(modelRuns, field, keys, withinChannelHeadways), fieldStatistic: none },
  sub_half_second_share_per_channel: { unit: "1", block: "cycle", primary: false, delta: null, channel_rows: channelRows,
    error: shareError(withinChannelHeadways), fieldStatistic: none },
  // Reported, not judged. G4 column: the merged (single-file) definition, as amit-signal-acceptance.mjs:63-65.
  headway_median_abs_diff_s: { unit: "s", block: "cycle", primary: false, delta: null, error: medianDifference, fieldStatistic: none },
  // First stopped vehicle of each red-preceded cycle (motion audit).
  stop_distance_w1_m: { unit: "m", block: "cycle", primary: false, delta: null,
    error: pairedDistance(cycle => cycle.motion.stop_distance_m), fieldStatistic: none,
    fieldObservation: pairedObservation(cycle => cycle.motion.stop_distance_m) },
  // Task 15 (protocol.metrics.amit.green_to_move_w1_s, plan R17): over the paired starts of queued vehicles, a vehicle
  // with a confirmed onset on both the field and the model side, from green (ruling I3, startDistance); the first-vehicle
  // fallback ends here (pre-flight F7).
  green_to_move_w1_s: { unit: "s", block: "cycle", primary: false, delta: null,
    error: startDistance, fieldStatistic: none,
    fieldObservation: (field, keys) => keys.flatMap(key => [...confirmedOnsets(fieldItem(field, "cycles", key)).values()]) },
  entry_headway_w1_s: { unit: "s", block: "cycle", primary: false, delta: null,
    error: (modelRuns, field, keys) => distance(modelRuns, field, keys, entryHeadways), fieldStatistic: none },
  // Entry fidelity (spec §5.1), from model admissions only; the field has no admission queue.
  delayed_admission_share: { unit: "1", block: null, primary: false, delta: null, error: delayedShare, fieldStatistic: none },
  // n_censored(modelRuns) is reported beside the median: requests never admitted, excluded from it.
  admission_delay_median_s: { unit: "s", block: null, primary: false, delta: null, error: delayMedian, fieldStatistic: none,
    n_censored: censoredCount },
  entry_speed_mae_mps: { unit: "m/s", block: null, primary: false, delta: null, error: entrySpeedError, fieldStatistic: none },
};
