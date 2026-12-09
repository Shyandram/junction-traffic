// G15 P0 field probes (spec §4, §5.1-5.4, §9 P0): visible approach length, the single-file measurement artefact, holdout
// feasibility (A05 upstream demand, A06 scorable through flows), the start-detection speed and the A03 line marking.
// Development and calibration clips are read for `develop`. Holdout clips are read only through `probe_structural`, and
// only feasibilityFromCounts keys leave a holdout probe (pre-flight F4, plan R10).
import { basename, resolve } from "node:path";

import { buildAmitThroughGeometry } from "../research/amit-corridor-geometry.mjs";
import { loadAmitReplay } from "../research/amit-replay.mjs";
import { compileDirectedLine, createDirectedLineObserver } from "../research/directed-line-observer.mjs";
import { continuousGreenWindows } from "../research/green-discharge-comparison.mjs";
import { SUB_HALF_SECOND_S, blocks, mergedHeadways, withinChannelHeadways } from "./amit-metrics.mjs";
import { AMIT_RELEASE } from "./amit-source.mjs";
import { ROOT, assertUsable, loadLedger } from "./ledger.mjs";
import { quantile } from "./stats.mjs";

export const PROBES_PATH = resolve(ROOT, "research/fixtures/g15/field-probes.json");
/** Today's insertion line, 12 m upstream (research/amit-corridor-geometry.mjs:33 `upstreamOffsetM = 12`); R18's floor. */
export const INSERTION_FLOOR_M = 12;
/** R18: the insertion offset is floored to 0.5 m. */
const INSERTION_STEP_M = 0.5;
/** `assumed`: A03-01's 5 paired cycles is the smallest sample used so far (3c87ff8:docs/engine-field-validation-results.md:240-245). */
export const MIN_RED_TO_GREEN_WINDOWS = 5;
export const THROUGH_MOVEMENTS = [{ approach: "A", exit: "C" }, { approach: "B", exit: "D" }, { approach: "C", exit: "A" }, { approach: "D", exit: "B" }];
export const FEASIBILITY_KEYS = ["buildable", "known_onset_greens", "reason", "red_to_green_windows", "scorable", "through_trips_by_type"];
export const FEASIBILITY_REASONS = ["scorable", "not_buildable", "too_few_red_to_green_windows", "no_upstream_through_trips"];

const COUNT_KEYS = ["buildable", "known_onset_greens", "red_to_green_windows", "through_trips_by_type"];
const TYPES = ["car", "motorcycle"];
const PHASES = new Set(["green", "yellow", "red"]);
const finite = value => typeof value === "number" && Number.isFinite(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const movementKey = ({ approach, exit }) => `${approach}:${exit}`;
// The frame front point of research/amit-calibration.mjs prepareClip: image y points down, map y up.
const front = agent => [agent.source_front_xy_m[0], -agent.source_front_xy_m[1]];

/** R18: the 5th percentile of first-seen distances, floored to 0.5 m, and never below today's 12 m line. */
export function insertionOffset(distances_m) {
  const values = distances_m.filter(finite);
  if (!values.length) return INSERTION_FLOOR_M;
  return Math.max(INSERTION_FLOOR_M, Math.floor(quantile(values, 0.05) / INSERTION_STEP_M) * INSERTION_STEP_M);
}

/** The clip's ledger row and a check that `prefix` is the ledger's own trajectory prefix for it. */
function ledgerClip(ledger, prefix, purpose) {
  const clip = basename(prefix);
  const id = `amit-${clip}`;
  assertUsable(ledger, id, purpose);
  const dataset = ledger.datasets.find(d => d.id === id);
  const listed = dataset.files.find(f => f.path.endsWith(`/${clip}_TRJ.csv`));
  if (!listed || resolve(ROOT, listed.path.slice(0, -"_TRJ.csv".length)) !== resolve(prefix))
    throw new Error(`G15 probe: ${prefix} is not the ledger's trajectory prefix for ${id}`);
  return { clip, id };
}

const includeThrough = observation => agent => TYPES.includes(agent.type) &&
  agent.source_entry_label === observation.entry_label && agent.source_exit_label === observation.exit_label;

/**
 * Distance upstream of the stop line (along the approach) of each through track's first observation (spec §5.1 I3).
 * Two kinds of first observation are censored, counted and not used: tracks already present in the clip's first
 * non-empty frame (their first observation is not where they came into view), and tracks first seen at or past the stop
 * line (controller ruling, Tasks 6+7 review: fragments re-acquired near the signal pole, not appearances; such a vehicle
 * keeps the 12 m entry, protocol packages.insertion.upstream).
 */
export async function firstSeenUpstream(prefix, movement, { ledger = loadLedger(), load = loadAmitReplay, release = AMIT_RELEASE, purpose = "develop" } = {}) {
  ledgerClip(ledger, prefix, purpose); // v0.9 T23: the holdout gate passes `score_holdout` (the caller has already rehashed the files)
  const source = await load(prefix, { release });
  const { observation } = buildAmitThroughGeometry(source.map, movement);
  const stop = compileDirectedLine(observation.stop);
  const include = includeThrough(observation);
  const first = new Map();
  let firstTick = null;
  for await (const frame of source.frames()) {
    if (frame.agents.length && firstTick === null) firstTick = frame.tick;
    for (const agent of frame.agents) {
      if (agent.valid !== true || !include(agent) || first.has(agent.source_track_id)) continue;
      const distance = -stop.project([...front(agent), agent.position_m[2]]).distance;
      first.set(agent.source_track_id, { tick: frame.tick, distance });
    }
  }
  const rows = [...first.values()];
  const inFirstFrame = rows.filter(row => row.tick === firstTick);
  const appeared = rows.filter(row => row.tick !== firstTick);
  const distances_m = appeared.map(row => row.distance).filter(d => d > 0).sort((a, b) => a - b);
  return {
    distances_m, p05_m: quantile(distances_m, 0.05), p50_m: quantile(distances_m, 0.5), p95_m: quantile(distances_m, 0.95),
    insertion_offset_m: insertionOffset(distances_m),
    n_tracks: rows.length, present_in_first_frame: inFirstFrame.length,
    first_seen_at_or_past_stop: appeared.filter(row => !(row.distance > 0)).length,
    first_seen_within_floor: distances_m.filter(d => d < INSERTION_FLOOR_M).length,
  };
}

const shareBelow = values => (values.length ? values.filter(h => h < SUB_HALF_SECOND_S).length / values.length : null);

/** Sub-0.5 s share of approach-pooled (single-file) against within-channel stop-line headways, complete cycles only (spec §5.4). */
export function artefactShare(fieldRun) {
  const cycles = new Map(fieldRun.cycles.map(cycle => [cycle.green_start_ns, cycle]));
  const complete = blocks(fieldRun, "cycle").map(key => cycles.get(key));
  const merged = complete.flatMap(mergedHeadways);
  const within = complete.flatMap(withinChannelHeadways);
  return { merged_share: shareBelow(merged), within_channel_share: shareBelow(within), merged_n: merged.length, within_n: within.length };
}

/** Speeds of paired first vehicles at the sustained-motion onset and at its detection (spec §5.3, study §4.9). */
export function detectionSpeeds(clip) {
  const paired = clip.fieldSignalMotion.cycles.filter(row => row.status === "paired");
  return { onset_mps: paired.map(row => row.onset_speed_mps).filter(finite), detection_mps: paired.map(row => row.detection_speed_mps).filter(finite) };
}

/**
 * The only shape that leaves a holdout probe (R10). `counts` must hold exactly the four structural counts; anything else
 * (a speed, a headway, a time) is refused, so a probe cannot carry a holdout statistic out by accident. `reason` is an enum.
 */
export function feasibilityFromCounts(counts) {
  const keys = Object.keys(counts ?? {}).sort();
  if (keys.join() !== COUNT_KEYS.join()) throw new Error(`G15 probe: only structural counts leave a holdout probe (${COUNT_KEYS.join(", ")}); got ${keys.join(", ")}`);
  const { buildable, through_trips_by_type: trips, known_onset_greens, red_to_green_windows } = counts;
  if (typeof buildable !== "boolean") throw new Error("G15 probe: buildable must be a boolean");
  if (buildable) {
    if (!trips || Object.keys(trips).sort().join() !== TYPES.join() || !TYPES.every(type => count(trips[type])))
      throw new Error("G15 probe: through_trips_by_type must hold car and motorcycle counts only");
    if (!count(known_onset_greens)) throw new Error("G15 probe: known_onset_greens must be a count");
    if (!count(red_to_green_windows)) throw new Error("G15 probe: red_to_green_windows must be a count");
  } else if (trips !== null || known_onset_greens !== null || red_to_green_windows !== null) {
    throw new Error("G15 probe: an unbuildable approach carries null counts");
  }
  const reason = !buildable ? "not_buildable"
    : red_to_green_windows < MIN_RED_TO_GREEN_WINDOWS ? "too_few_red_to_green_windows"
      : trips.car + trips.motorcycle === 0 ? "no_upstream_through_trips" : "scorable";
  return { buildable, through_trips_by_type: buildable ? { car: trips.car, motorcycle: trips.motorcycle } : null,
    known_onset_greens, red_to_green_windows, scorable: reason === "scorable", reason };
}

/** prepareClip's signal window (research/amit-calibration.mjs:63-80): the through group, trimmed to the last known interval. */
function throughSignal(source, observation) {
  const selected = source.signalIntervals.filter(row => row.signal_group_id === observation.signal_group_id);
  const known = selected.filter(row => PHASES.has(row.state));
  if (!known.some(row => row.state === "green")) return null;
  const duration = Math.min(source.manifest.duration_ticks, Math.max(...known.map(row => row.until_tick)) - 1);
  if (!(duration > 0)) return null;
  const intervals = selected.filter(row => row.tick <= duration).map(row => ({ ...row, until_tick: Math.min(row.until_tick, duration + 1) }));
  return { duration, intervals };
}

/**
 * Structural counts of each through approach of one holdout clip, in one pass over the frames. A through trip is a
 * labelled through track whose front crosses the 12 m upstream line and later the exit line: the upstream demand that
 * A05's downstream boundary lacked (spec §4). Red-to-green windows are known-onset greens after a red that end inside
 * the data. Nothing but feasibilityFromCounts rows is returned; a read failure is reported without its message.
 */
export async function feasibilityByApproach(prefix, movements, { ledger = loadLedger(), load = loadAmitReplay, release = AMIT_RELEASE } = {}) {
  const { id } = ledgerClip(ledger, prefix, "probe_structural");
  let source;
  try {
    source = await load(prefix, { release });
  } catch {
    throw new Error(`G15 probe: ${id} could not be read`);
  }
  const stepNs = source.manifest.step_ns;
  const approaches = movements.map(movement => {
    let observation;
    try {
      observation = buildAmitThroughGeometry(source.map, movement).observation;
    } catch {
      return { movement, buildable: false };
    }
    const signal = throughSignal(source, observation);
    if (!signal) return { movement, buildable: false };
    const windows = continuousGreenWindows(signal.intervals, stepNs);
    const redEnds = new Set(signal.intervals.filter(row => row.state === "red").map(row => row.until_tick));
    const known = windows.filter(window => window.knownOnset);
    const lines = [{ ...observation.upstream, id: "entry" }, { ...observation.stop, id: "stop" }, { ...observation.exit_line, id: "exit" }];
    const detector = createDirectedLineObserver(lines, { include: includeThrough(observation), identity: agent => agent.source_track_id, front });
    return { movement, buildable: true, duration: signal.duration, detector,
      known_onset_greens: known.length,
      red_to_green_windows: known.filter(window => redEnds.has(window.start / stepNs) && window.end / stepNs <= signal.duration).length };
  });
  const maxDuration = Math.max(0, ...approaches.filter(row => row.buildable).map(row => row.duration));
  try {
    for await (const frame of source.frames()) {
      if (frame.tick > maxDuration) break;
      for (const row of approaches) {
        if (row.buildable && frame.tick <= row.duration) row.detector.observe({ tick: frame.tick, time_ns: frame.tick * stepNs, agents: frame.agents });
      }
    }
  } catch {
    throw new Error(`G15 probe: ${id} could not be read`);
  }
  return Object.fromEntries(approaches.map(row => {
    if (!row.buildable) return [movementKey(row.movement), feasibilityFromCounts({ buildable: false, through_trips_by_type: null,
      known_onset_greens: null, red_to_green_windows: null })];
    const records = row.detector.result();
    const entered = new Map(records.filter(r => r.line_id === "entry").map(r => [r.source_track_id, r.time_ns]));
    const trips = { car: 0, motorcycle: 0 };
    for (const r of records) if (r.line_id === "exit" && entered.has(r.source_track_id) && entered.get(r.source_track_id) <= r.time_ns) trips[r.type] += 1;
    return [movementKey(row.movement), feasibilityFromCounts({ buildable: true, through_trips_by_type: trips,
      known_onset_greens: row.known_onset_greens, red_to_green_windows: row.red_to_green_windows })];
  }));
}

/** One through approach of a holdout clip, counts only. */
export async function feasibility(prefix, movement, options = {}) {
  return (await feasibilityByApproach(prefix, [movement], options))[movementKey(movement)];
}

/**
 * The gate a holdout scorer (P10) calls before scoring an A05/A06 approach: the ledger's `conditional` text is never read
 * by assertUsable, so the field-probes.json outcome is what admits or refuses the approach (spec §4 rule 5).
 */
export function assertScorableApproach(probes, clip, movement) {
  const key = `${clip}:${movementKey(movement)}`;
  const row = probes?.feasibility?.[key];
  if (!row) throw new Error(`G15 probe: no feasibility row for ${key}`);
  if (Object.keys(row).sort().join() !== FEASIBILITY_KEYS.join()) throw new Error(`G15 probe: ${key} row holds more than only structural counts`);
  const { scorable, reason, ...counts } = row;
  const checked = feasibilityFromCounts(counts);
  if (checked.scorable !== scorable || checked.reason !== reason) throw new Error(`G15 probe: ${key} row does not match its counts`);
  if (!scorable) throw new Error(`G15 probe: ${key} is insufficient_data: ${reason}`);
}

/**
 * Read with the Read tool on 2026-11-25 (A02/A03 images only; no A04–A06 image was opened). Pixel readings are by eye on
 * 3× crops of the 1920×1080 backgrounds, so the box depth carries an `assumed` ±0.5 m reading error.
 */
export const MARKING_IMAGE_CHECK = {
  A03: { waiting_box_upstream_of_csv_stop_line: true, box_depth_m: 5.36,
    basis: "A03_linemarking.jpg and A03-01_background.jpg: the CSV stop line A (X 32.13 m, Y 32.66–37.80 m, A03-01_linemarking.csv) drawn at 0.0539 m/px (research/fixtures/amit-a03-following-gates.json:2) falls on the downstream bar of a painted motorcycle waiting box that spans the single A approach lane; the box's upstream edge is at about x = 497 px against the line's 596 px, so (596 − 497) · 0.0539 ≈ 5.36 m upstream (image estimate, ±0.5 m assumed)" },
  A02: { waiting_box_upstream_of_csv_stop_line: "outer lane only",
    basis: "A02_linemarking.jpg and A02-01_background.jpg: the CSV stop line A (X 65.80 m, A02-01_linemarking.csv) falls on a painted stop bar across both A lanes; a motorcycle box sits upstream of it in the outer lane only, so inner-lane vehicles stop at the CSV line" },
};

const median = values => quantile(values, 0.5);
/** `assumed` reading error of the by-eye box depth (MARKING_IMAGE_CHECK.A03.basis). */
export const MARKING_READ_ERROR_M = 0.5;

/**
 * First-vehicle stop distance (the motion audit's initial_front_to_stop_m: stopped at pre-green) per class and site, and
 * whether it agrees with the A03 box: the A03 car median must exceed the A02 car median by at least half the box depth
 * (`assumed`: drivers may creep into the box, so half the painted depth is the smallest shift attributed to it).
 */
export function markingDistanceCheck(stopsBySite, boxDepthM) {
  const summary = rows => Object.fromEntries(TYPES.map(type => {
    const values = rows.filter(row => row.type === type).map(row => row.stop_distance_m);
    return [type, { n: values.length, median_m: median(values) }];
  }));
  const a02 = summary(stopsBySite.A02);
  const a03 = summary(stopsBySite.A03);
  const shift = a03.car.median_m !== null && a02.car.median_m !== null ? a03.car.median_m - a02.car.median_m : null;
  const cars = rows => rows.filter(row => row.type === "car").map(row => row.stop_distance_m);
  const a02Max = cars(stopsBySite.A02).length ? Math.max(...cars(stopsBySite.A02)) : null;
  const a03Min = cars(stopsBySite.A03).length ? Math.min(...cars(stopsBySite.A03)) : null;
  return { A02: a02, A03: a03, car_median_shift_m: shift, required_shift_m: boxDepthM / 2,
    supports_offset: shift === null ? null : shift >= boxDepthM / 2,
    // Reported beside the verdict (Tasks 6+7 review): whether every A03 car stop lies beyond every A02 car stop, and
    // whether the verdict survives the ±0.5 m box-depth reading error (the required shift at the deepest box).
    a02_car_max_m: a02Max, a03_car_min_m: a03Min, cars_separated: a02Max === null || a03Min === null ? null : a03Min > a02Max,
    supports_at_box_depth_plus_error: shift === null ? null : shift >= (boxDepthM + MARKING_READ_ERROR_M) / 2,
    rule: "supports when the A03 car median exceeds the A02 car median by at least half the image box depth (assumed)" };
}

/** spec §5.2 S3: decided only from both checks; agreement sets true or false, a single or split verdict stays "undetermined". */
export function markingOutcome(imageSupports, distanceSupports) {
  if (imageSupports === true && distanceSupports === true) return true;
  if (imageSupports === false && distanceSupports === false) return false;
  return "undetermined";
}
