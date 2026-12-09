// G15 AMIT run records (g15-amit-run-v1): one engine on one clip, in field seconds, ready for parity/amit-metrics.mjs.
// Field runs come from the replay observers of research/amit-calibration.mjs prepareAmitSignalClip; model runs (Task 8)
// fill the same shape. Times: `cycles[].crossings[].t_s` and `cycles[].entry_crossings[].t_s` are seconds after that
// cycle's green onset; `first_s` is the first crossing's t_s; trips and exit windows use seconds from the clip start.
// `exit_windows` holds full 120 s bins only; a clip's final shorter bin is `partial_window` and is never a block
// (Tasks 4+5 ruling: a partial bin counted as full biases WAPE).
// Model runs (Task 8): junctionRun and sumoRun run one engine on a G15 package (`node parity/cli.mjs package`) after
// loadLockedProtocol(), with the observers of research/amit-sumo-ablation.mjs runJunction plus line fractions (pre-flight
// F8), the model collision audit (R8) and a frame SHA-256. Both report admissions in field seconds: request_s and spawn_s
// are (tick − 1) · step_ns / 1e9 (amit-sumo-ablation.mjs vehiclesFor: a request at tick k departs at (k − 1) · step).
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { amitInsertionEntries, amitSignalScenario, downstreamFraction } from "../research/amit-calibration.mjs";
import { summarizeAmitPassages } from "../research/amit-holdout.mjs";
import { createAmitQueueAudit } from "../research/amit-queue-audit.mjs";
import { measureAmitSignalDischarge } from "../research/amit-signal-acceptance.mjs";
import { START_RULE_FUNCTIONS, createAmitSignalMotionAudit } from "../research/amit-signal-motion.mjs";
import { buildSumoNetwork, checkVtypeDistribution, runSumoAblationVariant, statisticValue } from "../research/amit-sumo-ablation.mjs";
import { buildAmitSumoModel } from "../research/amit-sumo.mjs";
import { createCorridorFootprintAudit } from "../research/corridor-footprint-audit.mjs";
import { LOGNORMAL_POSITION_MODE, START_RELEASE_BASES, countStartReleases } from "../research/corridor-queue-start.mjs";
import { CorridorWorld, loadCorridorScenario } from "../research/corridor-world.mjs";
import { createDirectedLineObserver } from "../research/directed-line-observer.mjs";
import { loadYingcaiSumoTools } from "../research/yingcai-sumo.mjs";
import { CHANNELS_PATH, FIELD_PROBES_PATH, STANDING_JITTER_PATH } from "./amit-source.mjs";
import { assertUsable, loadLedger } from "./ledger.mjs";
import { loadLockedProtocol, protocolSha256 } from "./protocol.mjs";

export const AMIT_RUN_SCHEMA = "g15-amit-run-v1";

const SECOND_NS = 1e9;
const ENGINES = ["field", "junction", "sumo"];
const ROLES = ["calibration", "development", "holdout", "external_check"];
const COVERAGE = ["complete", "partial", "missing"];

const finite = value => typeof value === "number" && Number.isFinite(value);
const finiteOrNull = value => value === null || finite(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const id = value => typeof value === "string" && value.length > 0;
const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Channel index of a stop-line crossing: equal-width bands along the line in downstream order (plan R5, `assumed`). */
export function channelOf(record, observation, channels) {
  const total = channels?.count;
  if (!Number.isSafeInteger(total) || total < 1) throw new Error(`G15 run: invalid channel count ${total}`);
  if (!finite(record?.line_fraction)) throw new Error(`G15 run: crossing of ${record?.agent_id} has no finite line_fraction`);
  const fraction = downstreamFraction(record, observation.stop);
  return Math.min(total - 1, Math.max(0, Math.floor(fraction * total)));
}

/**
 * The channel function of the motion audit's start rows (research/amit-signal-motion.mjs `start.channelOf`): channelOf over
 * the line fraction where the candidate's pregreen front meets the stop line along the approach direction, with the model
 * snap of crossings for model runs (`model: true`), so a start and a crossing of the same vehicle fall in the same band.
 */
export function startChannelOf(channels, { model = false } = {}) {
  return (record, stop) => channelOf(model ? snapLineFraction(record) : record, { stop }, channels);
}

/**
 * The start rule of a clip's motion audit (G15 Task 15 fix rounds 1 and 2), the same for field and model runs and binding
 * on plan Task 17: the shared trigger, leader search and queued test (research/amit-signal-motion.mjs
 * START_RULE_FUNCTIONS), the channel function, the site's standing-jitter amplitude (research/fixtures/g15/standing-jitter.json, [derived]) and the start
 * window, the clip's I3 insertion offset L (field-probes.json /visibility/<clip>/insertion_offset_m, the pointer
 * protocol.packages.insertion.upstream.offset_m names). `jitterM` overrides the amplitude (the jitter command, which
 * measures it, passes 0; the amplitude does not change the standing rows); `windowM` overrides the window. A synthetic
 * test package states both (closed_loop.study.g15.start_rule).
 */
export function startOptions(channels, clip, { model = false, jitterM, windowM } = {}) {
  const site = clip.slice(0, 3);
  const jitter = jitterM ?? JSON.parse(readFileSync(STANDING_JITTER_PATH, "utf8")).sites?.[site]?.jitter_m;
  if (!finite(jitter)) throw new Error(`G15 start rule: research/fixtures/g15/standing-jitter.json has no jitter_m for ${site}`);
  const window = windowM ?? JSON.parse(readFileSync(FIELD_PROBES_PATH, "utf8")).visibility?.[clip]?.insertion_offset_m;
  if (!finite(window)) throw new Error(`G15 start rule: field-probes.json has no insertion_offset_m for ${clip}`);
  return { channelOf: startChannelOf(channels, { model }), jitter_m: jitter, window_m: window, ...START_RULE_FUNCTIONS };
}

export const START_STATUSES = ["paired", "no_sustained_motion", "track_gap_before_motion", "pre_leader_start", "no_leader_trigger"];
const positionGroup = position => (position === 1 ? "1" : position <= 4 ? "2-4" : "5+");

function checkStarts(starts, path, channelCount, errors) {
  if (!Array.isArray(starts)) { errors.push(`${path}.starts: not an array`); return; }
  starts.forEach((row, i) => {
    const push = message => errors.push(`${path}.starts[${i}]${message}`);
    if (!id(row?.agent_id) || !id(row?.type)) push(": missing agent_id or type");
    if (!Number.isSafeInteger(row?.position) || row.position < 1) push(".position: not a positive integer");
    else if (row.position_group !== positionGroup(row.position)) push(`.position_group: ${row.position_group} for position ${row.position}`);
    if (!Number.isSafeInteger(row?.channel) || row.channel < 0 || row.channel >= channelCount) push(`.channel: outside 0..${channelCount - 1}`);
    if (!START_STATUSES.includes(row?.status)) push(`.status: ${row?.status}`);
    if (!finiteOrNull(row?.onset_s)) push(".onset_s: not finite or null");
    else if (row.status === "paired" && row.onset_s === null) push(": a paired start needs a finite onset_s");
    if (!finiteOrNull(row?.detection_s) || (row?.onset_s === null) !== (row?.detection_s === null))
      push(".detection_s: finite exactly when onset_s is");
    if (!finite(row?.front_to_stop_m) || row.front_to_stop_m < 0) push(".front_to_stop_m: not a finite distance");
    if (!finiteOrNull(row?.leader_trigger_s)) push(".leader_trigger_s: not finite or null");
    if (row?.position === 1 && (row.leader_id !== null || row.leader_trigger_s !== null)) push(": position 1 has no leader");
    if (row?.position > 1 && !id(row.leader_id)) push(": a follower needs a leader_id");
    if (row?.leader_id === null ? row.leader_start !== null : typeof row?.leader_start !== "boolean")
      push(".leader_start: a boolean exactly when leader_id is set");
  });
}

/** Block keys must be unique: metrics index cycles, windows and trips by key (fix round 1). */
function duplicates(keys, message, errors) {
  const seen = new Set();
  const repeated = [...new Set(keys.filter(key => (seen.has(key) ? true : (seen.add(key), false))))];
  if (repeated.length) errors.push(`${message} ${repeated.join(", ")}`);
}

function checkOrder(rows, key, path, errors) {
  for (let i = 1; i < rows.length; i += 1) {
    if (finite(rows[i][key]) && finite(rows[i - 1][key]) && rows[i][key] < rows[i - 1][key]) {
      errors.push(`${path}: not in ${key} order at ${i}`);
      return;
    }
  }
}

function checkCycle(cycle, path, channelCount, errors) {
  const push = message => errors.push(`${path}.${message}`);
  if (!cycle || typeof cycle !== "object") { errors.push(`${path}: not an object`); return; }
  if (!count(cycle.green_start_ns)) push("green_start_ns: not a non-negative integer");
  if (!Number.isSafeInteger(cycle.green_end_ns) || !(cycle.green_end_ns > cycle.green_start_ns)) push("green_end_ns: not after green_start_ns");
  if (!COVERAGE.includes(cycle.coverage)) push(`coverage: ${cycle.coverage}`);
  if (!(cycle.queued === null || typeof cycle.queued === "boolean")) push("queued: not boolean or null");
  if (!finiteOrNull(cycle.first_s)) push("first_s: not finite or null");
  if (!Array.isArray(cycle.crossings)) push("crossings: not an array");
  else {
    cycle.crossings.forEach((row, i) => {
      if (!id(row?.agent_id) || !id(row?.type)) push(`crossings[${i}]: missing agent_id or type`);
      if (!finite(row?.t_s)) push(`crossings[${i}].t_s: not finite`);
      if (!Number.isSafeInteger(row?.channel) || row.channel < 0 || row.channel >= channelCount) push(`crossings[${i}].channel: outside 0..${channelCount - 1}`);
    });
    checkOrder(cycle.crossings, "t_s", `${path}.crossings`, errors);
  }
  if (!Array.isArray(cycle.entry_crossings)) push("entry_crossings: not an array");
  else {
    cycle.entry_crossings.forEach((row, i) => {
      if (!id(row?.agent_id) || !id(row?.type)) push(`entry_crossings[${i}]: missing agent_id or type`);
      if (!finite(row?.t_s)) push(`entry_crossings[${i}].t_s: not finite`);
    });
    checkOrder(cycle.entry_crossings, "t_s", `${path}.entry_crossings`, errors);
  }
  const motion = cycle.motion;
  if (!motion || typeof motion !== "object" || !id(motion.status)) push("motion: needs a status");
  else for (const key of ["stop_distance_m", "green_to_move_s", "move_to_stop_s"]) {
    if (!finiteOrNull(motion[key])) push(`motion.${key}: not finite or null`);
  }
  // Task 15: start rows. Optional, so records written before Task 15 (E1, E2) stay valid; every new record has them.
  if ("starts" in cycle) checkStarts(cycle.starts, path, channelCount, errors);
}

/** Every structural fault of a run record; empty means valid. Non-finite numbers are faults (JSON would write them as null). */
export function validateAmitRun(run) {
  if (!run || typeof run !== "object") return ["run: not an object"];
  const errors = [];
  if (run.schema !== AMIT_RUN_SCHEMA) errors.push(`schema: expected ${AMIT_RUN_SCHEMA}`);
  if (!ENGINES.includes(run.engine)) errors.push(`engine: ${run.engine}`);
  if (!id(run.clip) || !id(run.site)) errors.push("clip and site: need ids");
  if (!ROLES.includes(run.data_role)) errors.push(`data_role: ${run.data_role}`);
  if (!(run.variant === null || id(run.variant))) errors.push("variant: not a string or null");
  if (!(run.seed === null || Number.isSafeInteger(run.seed))) errors.push("seed: not an integer or null");
  if (!Number.isSafeInteger(run.step_ns) || run.step_ns <= 0) errors.push("step_ns: not a positive integer");
  if (!Number.isSafeInteger(run.duration_ticks) || run.duration_ticks <= 0) errors.push("duration_ticks: not a positive integer");
  const channelCount = run.channels?.count;
  if (!Number.isSafeInteger(channelCount) || channelCount < 1) errors.push("channels.count: not a positive integer");
  if (!Array.isArray(run.cycles)) errors.push("cycles: not an array");
  else {
    run.cycles.forEach((cycle, i) => checkCycle(cycle, `cycles[${i}]`, channelCount, errors));
    duplicates(run.cycles.map(cycle => cycle?.green_start_ns), "cycles: duplicate green_start_ns", errors);
    for (let i = 1; i < run.cycles.length; i += 1) {
      if (!(run.cycles[i]?.green_start_ns > run.cycles[i - 1]?.green_start_ns)) { errors.push(`cycles: green_start_ns not increasing at ${i}`); break; }
    }
  }
  if (Array.isArray(run.exit_windows)) duplicates([...run.exit_windows.map(w => w?.start_s), ...(run.partial_window ? [run.partial_window.start_s] : [])],
    "exit_windows: duplicate start_s", errors);
  if (!Array.isArray(run.exit_windows)) errors.push("exit_windows: not an array");
  else run.exit_windows.forEach((w, i) => {
    if (!finite(w?.start_s)) errors.push(`exit_windows[${i}].start_s: not finite`);
    for (const type of ["car", "motorcycle"]) if (!count(w?.[type])) errors.push(`exit_windows[${i}].${type}: not a count`);
  });
  const partial = run.partial_window;
  if (partial !== null) {
    if (!partial || typeof partial !== "object" || !finite(partial.start_s) || !finite(partial.end_s) || !(partial.end_s > partial.start_s))
      errors.push("partial_window: needs finite start_s < end_s, or null");
    else for (const type of ["car", "motorcycle"]) if (!count(partial[type])) errors.push(`partial_window.${type}: not a count`);
  }
  if (Array.isArray(run.trips)) duplicates(run.trips.map(trip => trip?.agent_id), "trips: duplicate agent_id", errors);
  if (!Array.isArray(run.trips)) errors.push("trips: not an array");
  else run.trips.forEach((trip, i) => {
    if (!id(trip?.agent_id) || !id(trip?.type)) errors.push(`trips[${i}]: missing agent_id or type`);
    if (!finiteOrNull(trip?.entry_s) || !finiteOrNull(trip?.exit_s)) errors.push(`trips[${i}]: entry_s/exit_s not finite or null`);
    else if (trip.exit_s !== null && (trip.entry_s === null || trip.exit_s < trip.entry_s)) errors.push(`trips[${i}]: exit_s before entry_s`);
  });
  if (!Array.isArray(run.admissions)) errors.push("admissions: not an array");
  else {
    run.admissions.forEach((row, i) => {
      if (!id(row?.agent_id) || !id(row?.type)) errors.push(`admissions[${i}]: missing agent_id or type`);
      if (!finite(row?.request_s) || !finite(row?.requested_mps)) errors.push(`admissions[${i}]: request_s/requested_mps not finite`);
      if (!finiteOrNull(row?.spawn_s) || !finiteOrNull(row?.admitted_mps)) errors.push(`admissions[${i}]: spawn_s/admitted_mps not finite or null`);
      if (!(row?.binding === null || id(row?.binding))) errors.push(`admissions[${i}].binding: not a string or null`);
      // M-2 (fix round 1): model records carry the field entry speed, null when the field has none.
      if (row && (run.engine !== "field" || "field_entry_mps" in row) && !finiteOrNull(row.field_entry_mps))
        errors.push(`admissions[${i}].field_entry_mps: missing, or not finite or null`);
    });
    checkOrder(run.admissions, "request_s", "admissions", errors);
    duplicates(run.admissions.map(row => row?.agent_id), "admissions: duplicate agent_id", errors);
    const pending = run.admissions.filter(row => row?.spawn_s === null).length;
    if (count(run.pending_at_end) && run.engine !== "field" && pending !== run.pending_at_end)
      errors.push(`pending_at_end: ${run.pending_at_end} but ${pending} admissions have spawn_s null`);
  }
  if (!count(run.pending_at_end)) errors.push("pending_at_end: not a count");
  if (!count(run.collisions)) errors.push("collisions: not a count");
  if (!(run.safety_brakes === null || count(run.safety_brakes))) errors.push("safety_brakes: not a count or null");
  if (!(run.frames_sha256 === null || (typeof run.frames_sha256 === "string" && /^[0-9a-f]{64}$/.test(run.frames_sha256)))) errors.push("frames_sha256: not a SHA-256 hex digest or null");
  // Task 17 fix round 1: a lognormal-position-v1 Junction run counts its queue_start_release events by base (last key).
  if ("start_releases" in run) {
    const releases = run.start_releases;
    if (run.engine !== "junction") errors.push("start_releases: only a Junction run counts start releases");
    if (!releases || typeof releases !== "object" || Object.keys(releases).sort().join() !== [...START_RELEASE_BASES].sort().join() ||
      !START_RELEASE_BASES.every(base => count(releases[base]))) errors.push(`start_releases: needs counts of ${START_RELEASE_BASES.join(", ")}`);
  }
  if (run.engine === "field") {
    if (run.variant !== null || run.seed !== null) errors.push("field: variant and seed must be null");
    if (Array.isArray(run.admissions) && run.admissions.length) errors.push("field: admissions must be empty");
    if (run.collisions !== 0) errors.push("field: collisions must be 0");
    if (run.safety_brakes !== null || run.frames_sha256 !== null) errors.push("field: safety_brakes and frames_sha256 must be null");
  }
  return errors;
}

const byTime = (a, b) => a.time_ns - b.time_ns || compareIds(a.agent_id, b.agent_id);

/**
 * Exit-line counts per window of a summarizeAmitPassages summary (research/amit-holdout.mjs:46-59, 120 s bins). Full
 * bins become `exit_windows`; the final bin, when the clip ends inside it, becomes `partial_window` (else null).
 */
export function exitWindows(summary) {
  const counts = w => ({ start_s: w.start_s, car: w.by_type.car.counts.exit, motorcycle: w.by_type.motorcycle.counts.exit });
  const full = w => w.end_s - w.start_s >= summary.bin_s - 1e-9;
  const last = summary.windows.at(-1);
  if (summary.windows.slice(0, -1).some(w => !full(w))) throw new Error("G15 run: only the final exit window may be partial");
  return {
    exit_windows: summary.windows.filter(full).map(counts),
    partial_window: last && !full(last) ? { start_s: last.start_s, end_s: last.end_s, car: counts(last).car, motorcycle: counts(last).motorcycle } : null,
  };
}

function motionOf(row) {
  if (!row) return { status: "not_audited", stop_distance_m: null, green_to_move_s: null, move_to_stop_s: null };
  const paired = row.status === "paired";
  return {
    status: row.status,
    stop_distance_m: finite(row.initial_front_to_stop_m) ? row.initial_front_to_stop_m : null,
    green_to_move_s: paired ? row.sustained_motion_offset_s : null,
    move_to_stop_s: paired ? row.motion_to_passage_s : null,
  };
}

/**
 * Model crossings only: the line fraction rounded to 1e-6 (`assumed`: a float tolerance, about 10 µm on A02's 10.27 m
 * stop line). A single-lane model path crosses the stop line at its midpoint (amit-corridor-geometry.mjs
 * straight_midpoints), which is the A02 band boundary. On A02-01 the noise split one file over both channels: Junction
 * ±4e-11, SUMO ±9e-10 (FCD coordinates at --precision 8, i.e. 1e-8 m). A rounded 0.5 goes to the upper channel
 * (channelOf floors). Field crossings are never rounded (pre-flight F8 check, Task 8).
 */
const MODEL_FRACTION_STEPS = 1e6; // 1 / tolerance: dividing exact integers keeps a rounded 0.5 exactly 0.5
const snapLineFraction = row => ({ ...row, line_fraction: Math.round(row.line_fraction * MODEL_FRACTION_STEPS) / MODEL_FRACTION_STEPS });

/**
 * The run record of one engine on one clip, from line records in field time. `cohort` holds the records of agents whose
 * entry crossing precedes them (research/amit-calibration.mjs prepareClip: a later track fragment cannot establish a trip),
 * `summary` is summarizeAmitPassages over it, `discharge`, `queue` and `motion` are the signal discharge, queue and motion
 * audits. Cycles are the known-onset green windows; `queued` follows compareAmitSignalAcceptance
 * (research/amit-signal-acceptance.mjs:39-43).
 */
export function assembleRun({ engine, clip, site, dataRole, variant, seed, stepNs, durationTicks, channels, observation, cohort, entries,
  summary, discharge, queue, motion, admissions, pendingAtEnd, collisions, safetyBrakes, framesSha256, startReleases }) {
  const endNs = durationTicks * stepNs;
  // The same stop-line filter as measureAmitSignalDischarge (research/amit-signal-acceptance.mjs:6-10).
  const stops = cohort.filter(row => row.line_id === "stop" && row.signal_state === "green").toSorted(byTime);
  const sortedEntries = entries.toSorted(byTime);
  const queues = new Map(queue.samples.map(sample => [sample.tick, sample]));
  const motions = new Map(motion.cycles.map(row => [row.green_start_ns, row]));
  const windows = discharge.windows.filter(window => window.known_onset);
  const starts = startsByCycle(motion, windows, { engine, observation, channels, clip });
  const cycles = windows.map((window, index) => {
    const start = window.green_start_ns;
    const end = window.green_end_ns;
    const nextStart = windows[index + 1]?.green_start_ns ?? endNs + 1;
    const crossings = stops.filter(row => row.time_ns >= start && row.time_ns < end).map(row => ({
      agent_id: row.agent_id, type: row.type, t_s: (row.time_ns - start) / SECOND_NS,
      channel: channelOf(engine === "field" ? row : snapLineFraction(row), observation, channels),
    }));
    if (window.coverage === "complete" && crossings.length !== window.final_count.total)
      throw new Error(`G15 run: ${clip} cycle ${start} has ${crossings.length} crossings but the discharge curve counts ${window.final_count.total}`);
    const sample = queues.get(start / stepNs - 1);
    return {
      green_start_ns: start, green_end_ns: end, coverage: window.coverage,
      queued: !sample || sample.missing ? null : sample.stopped.car + sample.stopped.motorcycle > 0,
      first_s: window.curve?.length ? window.curve[0].elapsed_ns / SECOND_NS : null,
      crossings,
      entry_crossings: sortedEntries.filter(row => row.time_ns >= start && row.time_ns < nextStart)
        .map(row => ({ agent_id: row.agent_id, type: row.type, t_s: (row.time_ns - start) / SECOND_NS })),
      motion: motionOf(motions.get(start)),
      // Last key: a record without it is byte-for-byte the record written before Task 15 (lockedRunBytes).
      starts: starts.get(start) ?? [],
    };
  });
  const exits = new Map(cohort.filter(row => row.line_id === "exit").map(row => [row.agent_id, row.time_ns]));
  const run = {
    schema: AMIT_RUN_SCHEMA, engine, clip, site, data_role: dataRole, variant, seed,
    step_ns: stepNs, duration_ticks: durationTicks, channels: { count: channels.count },
    cycles,
    ...exitWindows(summary),
    trips: sortedEntries.map(row => ({ agent_id: row.agent_id, type: row.type, entry_s: row.time_ns / SECOND_NS,
      exit_s: exits.has(row.agent_id) ? exits.get(row.agent_id) / SECOND_NS : null })),
    admissions, pending_at_end: pendingAtEnd, collisions, safety_brakes: safetyBrakes, frames_sha256: framesSha256,
    ...(startReleases && { start_releases: startReleases }),
  };
  const errors = validateAmitRun(run);
  if (errors.length) throw new Error(`G15 run: ${clip} ${engine} run is invalid: ${errors.join("; ")}`);
  return run;
}

/**
 * The motion audit's start rows by green onset, without the audit's green_start_ns and line_fraction. Each row's channel
 * must be the run's band of its line fraction (startChannelOf), so a clip prepared without the run's channelOf, which puts
 * every start in channel 0, is refused; every row must belong to a known-onset cycle.
 */
function startsByCycle(motion, windows, { engine, observation, channels, clip }) {
  if (!Array.isArray(motion.starts)) throw new Error(`G15 run: ${clip} motion audit has no start rows (research/amit-signal-motion.mjs, Task 15)`);
  const bands = startChannelOf(channels, { model: engine !== "field" });
  const known = new Set(windows.map(window => window.green_start_ns));
  const out = new Map();
  for (const { green_start_ns: key, line_fraction: lineFraction, ...row } of motion.starts) {
    if (!known.has(key)) throw new Error(`G15 run: ${clip} start of ${row.agent_id} at ${key} ns has no known-onset cycle`);
    const band = bands({ agent_id: row.agent_id, line_fraction: lineFraction }, observation.stop);
    if (row.channel !== band) throw new Error(`G15 run: ${clip} start of ${row.agent_id} is in channel ${row.channel} but the run's bands give ${band}`);
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(row);
  }
  return out;
}

/**
 * The bytes the `field` command writes for this run without its start rows: a run regenerated after Task 15 is its locked
 * record (protocol.inputs.field_runs) plus `starts`, the last key of every cycle (pre-flight F7).
 */
export function lockedRunBytes(run) {
  const bare = { ...run, cycles: run.cycles.map(cycle => {
    const { starts: _, ...rest } = cycle;
    return rest;
  }) };
  return `${JSON.stringify(bare, null, 2)}\n`;
}

/** The field run of a clip prepared by prepareAmitSignalClip (with `start: startOptions(channels, clip)` for its start rows). */
export function fieldRun(clip, { dataRole, channels }) {
  if (!ROLES.includes(dataRole)) throw new Error(`G15 run: unknown data role ${dataRole}`);
  if (!clip?.fieldSignalDischarge || !clip.fieldQueue || !clip.fieldSignalMotion) throw new Error("G15 run: clip needs prepareAmitSignalClip audits");
  // A replay has no admission queue: nothing is requested, so nothing can be pending.
  return assembleRun({ engine: "field", clip: clip.id, site: clip.siteId, dataRole, variant: null, seed: null, stepNs: clip.step_ns,
    durationTicks: clip.duration_ticks, channels, observation: clip.observation, cohort: clip.cohort, entries: clip.entries,
    summary: clip.field, discharge: clip.fieldSignalDischarge, queue: clip.fieldQueue, motion: clip.fieldSignalMotion,
    admissions: [], pendingAtEnd: 0, collisions: 0, safetyBrakes: null, framesSha256: null });
}

// ---------------------------------------------------------------------------------------------------------------------
// Model runs (Task 8).

export const G15_PACKAGE_SCHEMA = "g15-package-v1";
export const PACKAGE_INSERTIONS = ["line12", "upstream"];
export const SUMO_RELEASE = "1.28.0";
const exec = promisify(execFile);
const sha256 = text => createHash("sha256").update(text).digest("hex");

/**
 * The G15 package scenario of a prepared clip: amitSignalScenario (research/amit-calibration.mjs) at the protocol's desired
 * speeds, with `closed_loop.study.g15` naming the clip, its ledger dataset, the insertion, the protocol it was built under,
 * and each arrival's unclipped field entry speed (`field_entry_mps`: the requested speed is min(field, desired), so entry
 * fidelity against the field needs both; Tasks 4+5 carry). `upstream` (I3, plan Task 10) needs a clip prepared with
 * insertionOffsetM: each vehicle is inserted at its amitInsertionEntries crossing, `field_entry_mps` is the field speed at
 * the line the vehicle is inserted at (Task 10 ruling), `entry_offset_m` is L, and `insertion_lines` counts the vehicles
 * inserted at L and those kept at the 12 m line (R18).
 */
export function g15PackageScenario(clip, { datasetId, insertion, desiredMps, protocolSha256: protocolHash }) {
  if (!PACKAGE_INSERTIONS.includes(insertion)) throw new Error(`G15 package: unknown insertion ${insertion}`);
  const upstream = insertion === "upstream";
  if (upstream !== Number.isFinite(clip.observation.insertion_offset_m))
    throw new Error(`G15 package: ${insertion} insertion needs a clip prepared ${upstream ? "with" : "without"} insertionOffsetM`);
  const scenario = amitSignalScenario(clip, desiredMps, { insertion });
  const sources = upstream ? amitInsertionEntries(clip) : clip.entries;
  scenario.manifest.closed_loop.study.g15 = {
    schema: G15_PACKAGE_SCHEMA, clip: clip.id, site: clip.siteId, dataset_id: datasetId, synthetic: false, insertion,
    entry_offset_m: upstream ? clip.observation.insertion_offset_m : clip.observation.upstream_offset_m, protocol_sha256: protocolHash,
    field_entry_mps: Object.fromEntries(sources.map(row => [row.agent_id, finite(row.speed_mps) ? row.speed_mps : null])),
    ...(upstream && { insertion_lines: { inserted: sources.filter(row => row.line === "insertion").length,
      kept_12m: sources.filter(row => row.line === "line12").length } }),
  };
  return scenario;
}

/**
 * The clip, site and data role of a package. An AMIT package must name its ledger dataset, pass assertUsable(develop)
 * (holdout and external-check data are refused before anything runs), match the ledger role when the caller states one,
 * and have been built under the locked protocol. A synthetic test package (`synthetic: true`) may not reuse a ledger
 * dataset id and must state its role and its start rule (`start_rule: { jitter_m, window_m }`, no fixture covers it).
 */
export function packageIdentity(scenario, dataRole, protocolPath, purpose = "develop") {
  const g15 = scenario.manifest.closed_loop?.study?.g15;
  if (g15?.schema !== G15_PACKAGE_SCHEMA || !id(g15.clip) || !id(g15.site))
    throw new Error("G15 run: not a G15 package (closed_loop.study.g15 is missing; build it with node parity/cli.mjs package)");
  const ledger = loadLedger();
  if (g15.synthetic === true) {
    const reused = ledger.datasets.find(d => d.id === `amit-${g15.clip}` || d.id === g15.dataset_id);
    if (reused) throw new Error(`G15 run: synthetic package reuses ledger dataset ${reused.id}`);
    if (!ROLES.includes(dataRole)) throw new Error("G15 run: synthetic package needs an explicit dataRole");
    if (!finite(g15.start_rule?.jitter_m) || !finite(g15.start_rule?.window_m)) throw new Error("G15 run: synthetic package needs a start_rule { jitter_m, window_m }");
    return { clip: g15.clip, site: g15.site, dataRole, g15 };
  }
  if (g15.dataset_id !== `amit-${g15.clip}`) throw new Error(`G15 run: package dataset ${g15.dataset_id} does not match clip ${g15.clip}`);
  assertUsable(ledger, g15.dataset_id, purpose);
  const role = ledger.datasets.find(d => d.id === g15.dataset_id).role;
  if (dataRole !== undefined && dataRole !== role) throw new Error(`G15 run: dataRole ${dataRole} differs from the ledger role ${role} of ${g15.dataset_id}`);
  const locked = protocolSha256(protocolPath);
  if (g15.protocol_sha256 !== locked) throw new Error(`G15 run: package built under protocol ${g15.protocol_sha256}, locked protocol is ${locked}`);
  return { clip: g15.clip, site: g15.site, dataRole: role, g15 };
}

/** The start rule of a model run's package (startOptions); a synthetic package's own start_rule. */
export function modelStartOptions(identity, channelSpec) {
  // v0.9 T23: a holdout package carries its own start rule (no per-site fixture covers a holdout site); absent => the fixtures, as before.
  const rule = identity.g15.synthetic === true || identity.g15.start_rule !== undefined ? { jitterM: identity.g15.start_rule.jitter_m, windowM: identity.g15.start_rule.window_m } : {};
  return startOptions(channelSpec, identity.clip, { model: true, ...rule });
}

export function channelsFor(site, channels) {
  if (channels !== undefined) return channels;
  const row = JSON.parse(readFileSync(CHANNELS_PATH, "utf8"))[site];
  if (!row) throw new Error(`G15 channels: no entry for site ${site}`);
  return { count: row.count };
}

/** Manifest overrides of an experiment group: `null` unsets a field (protocol.experiment_value_forms). */
export function applyClosedLoop(closedLoop, overrides) {
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (value === null) delete closedLoop[key];
    else closedLoop[key] = structuredClone(value);
  }
}

/**
 * The collision audit of model runs (plan R8). createCorridorFootprintAudit() with default options skips overlaps between
 * bodies on the same lane or movement, which is every pair on a single-lane AMIT package, so model runs also count
 * same-section overlaps (includeSameSection) by lane or movement (includeMovements, as amit-calibration.mjs simulate).
 */
export function modelCollisionAudit() {
  return createCorridorFootprintAudit({ includeMovements: true, includeSameSection: true });
}

export const monitoringLines = observation => [
  { ...observation.upstream, id: "entry", signal_group_id: observation.signal_group_id },
  { ...observation.stop, id: "stop", signal_group_id: observation.signal_group_id },
  { ...observation.exit_line, id: "exit" }];

/** Records after their agent's entry crossing (prepareClip's cohort rule, research/amit-calibration.mjs). */
export function cohortOf(records) {
  const entries = records.filter(record => record.line_id === "entry");
  const entryByAgent = new Map(entries.map(entry => [entry.agent_id, entry.time_ns]));
  return { entries, cohort: records.filter(record => entryByAgent.get(record.agent_id) <= record.time_ns) };
}

export const byRequest = (a, b) => a.request_s - b.request_s || compareIds(a.agent_id, b.agent_id);

export function fieldEntry(g15, agentId) {
  const value = g15.field_entry_mps?.[agentId];
  return finite(value) ? value : null;
}

/**
 * One Junction run of a G15 package. `closedLoop` overrides the package's closed_loop (null unsets); `variant` names the
 * experiment group and `seed` is the trait seed the caller set (null for a deterministic setting). Admissions list every
 * scenario arrival; an arrival never admitted keeps spawn_s, admitted_mps and binding null and counts in pending_at_end.
 */
export async function junctionRun(packageManifestPath, { variant = null, seed = null, dataRole, channels, closedLoop = {}, protocolPath } = {}) {
  loadLockedProtocol(protocolPath === undefined ? {} : { protocolPath });
  const scenario = await loadCorridorScenario(packageManifestPath, { useEnvLegacy: false });
  const identity = packageIdentity(scenario, dataRole, protocolPath);
  const channelSpec = channelsFor(identity.site, channels);
  applyClosedLoop(scenario.manifest.closed_loop, closedLoop);
  scenario.manifest.closed_loop.behaviour_legacy = "pre-g27"; // R20: G15 v1 is pinned in code
  const { step_ns: stepNs, duration_ticks: duration } = scenario.manifest;
  const observation = scenario.manifest.closed_loop.study.monitoring;
  const intervals = scenario.signalIntervals;
  // Observers of research/amit-sumo-ablation.mjs runJunction, with line fractions for the stop-line channels (F8).
  const detector = createDirectedLineObserver(monitoringLines(observation), { captureLineFraction: true });
  const queue = createAmitQueueAudit(observation, stepNs, intervals, { trackPending: true });
  const motion = createAmitSignalMotionAudit(observation, intervals, stepNs, { start: modelStartOptions(identity, channelSpec) });
  const footprints = modelCollisionAudit();
  const hooked = new Map();
  const world = new CorridorWorld({ onAdmission: row => hooked.set(row.agent_id, row), useEnvLegacy: false });
  const frames = createHash("sha256");
  let frame = world.reset(scenario);
  frames.update(JSON.stringify(frame));
  const observe = obs => { detector.observe(obs); queue.observe(obs); motion.observe(obs); };
  observe(frame);
  let safetyBrakes = 0;
  // A lognormal-position-v1 run records how its followers were released (green, leader_detection, leader_lost); other
  // settings emit no releases and their records keep their bytes.
  const countsReleases = scenario.manifest.closed_loop.queue_start_response?.mode === LOGNORMAL_POSITION_MODE;
  const releaseEvents = [];
  do {
    frame = world.step();
    if (countsReleases) releaseEvents.push(...frame.events.filter(event => event.type === "queue_start_release"));
    frames.update(JSON.stringify(frame));
    observe(frame.observation);
    footprints.step(frame.observation.agents);
    // R28 (G27 1b Task 7D): the G15 v1 field stays safety_brake only. junctionRun is pinned "pre-g27" (R20), so the count keeps its value; in an
    // "off" run it is a documented zero (the overrun events that replace it are counted by cannotStopEvents, research/corridor-overrun.mjs).
    safetyBrakes += frame.events.filter(event => event.type === "safety_brake").length;
  } while (!frame.done);
  const admissions = scenario.arrivals.map(arrival => {
    const row = hooked.get(arrival.id);
    if (row && row.request_tick !== arrival.tick) throw new Error(`G15 run: ${arrival.id} requested at ${arrival.tick} but admitted for ${row.request_tick}`);
    return { agent_id: arrival.id, type: arrival.type, request_s: (arrival.tick - 1) * stepNs / SECOND_NS,
      spawn_s: row ? (row.tick - 1) * stepNs / SECOND_NS : null, requested_mps: row?.requested_mps ?? arrival.entry_speed_mps ?? 0,
      admitted_mps: row?.admitted_mps ?? null, binding: row?.binding ?? null, field_entry_mps: fieldEntry(identity.g15, arrival.id) };
  }).sort(byRequest);
  const pendingAtEnd = admissions.filter(row => row.spawn_s === null).length;
  const pendingInWorld = Object.values(frame.observation.pending).reduce((sum, n) => sum + n, 0);
  if (pendingAtEnd !== pendingInWorld) throw new Error(`G15 run: ${pendingAtEnd} arrivals never admitted but the world reports ${pendingInWorld} pending`);
  const records = detector.result();
  const { entries, cohort } = cohortOf(records);
  return assembleRun({ engine: "junction", clip: identity.clip, site: identity.site, dataRole: identity.dataRole, variant, seed,
    stepNs, durationTicks: duration, channels: channelSpec, observation, cohort, entries,
    summary: summarizeAmitPassages(cohort, stepNs, duration),
    discharge: measureAmitSignalDischarge(cohort, intervals, stepNs, [{ start_ns: 0, end_ns: duration * stepNs }]),
    queue: queue.result(), motion: motion.result(cohort),
    admissions, pendingAtEnd, collisions: footprints.result().unique_vehicle_pairs, safetyBrakes, framesSha256: frames.digest("hex"),
    startReleases: countsReleases ? countStartReleases(releaseEvents) : null });
}

/**
 * The FCD output from its root element on. SUMO's header comment before it holds the wall-clock time and the run's
 * configuration with the temporary folder, so two identical runs differ there (fix round 1, I-1).
 */
function fcdBody(fcd) {
  const start = fcd.indexOf("<fcd-export");
  if (start < 0) throw new Error("G15 SUMO run: FCD output has no <fcd-export> element");
  return fcd.slice(start);
}

/** The variant fields sumoRun passes to runSumoAblationVariant; anything else would be silently ignored, so it is refused. */
const SUMO_VARIANT_KEYS = ["name", "depart_speed", "vtype", "vtype_distribution"];

/**
 * One SUMO 1.28.0 run of a G15 package through research/amit-sumo-ablation.mjs runSumoAblationVariant. `variant` is an
 * object { name, depart_speed?, vtype?, vtype_distribution? } (vtype_distribution: per-class member lists, routeXml there;
 * depart_speed "request" by default, the numeric departSpeed of
 * research/amit-sumo.mjs:149-151). A bare string is refused: it named a group but ran SUMO defaults (Tasks 8+9 carry).
 * SUMO runs the line12 package only (protocol.packages.sumo). `seed` is SUMO's --seed. requested_mps is the package request
 * speed whatever departSpeed rule the variant uses; admitted_mps is the first FCD sample's speed in field m/s; binding is
 * null (SUMO reports no binding rule). collisions is statistic-output `safety collisions` (R8); safety_brakes is null;
 * frames_sha256 hashes the FCD from <fcd-export> on.
 */
export async function sumoRun(packageManifestPath, { variant, seed, dataRole, channels, protocolPath, purpose = "develop" } = {}) {
  loadLockedProtocol(protocolPath === undefined ? {} : { protocolPath });
  if (!Number.isSafeInteger(seed)) throw new Error("G15 SUMO run: needs an integer seed");
  if (variant === null || typeof variant !== "object" || Array.isArray(variant))
    throw new Error("G15 SUMO run: the variant must be an object { name, depart_speed?, vtype?, vtype_distribution? }; a bare name would run SUMO defaults");
  const unknown = Object.keys(variant).filter(key => !SUMO_VARIANT_KEYS.includes(key));
  if (unknown.length) throw new Error(`G15 SUMO run: variant ${variant.name} carries ${unknown.join(", ")}, which the SUMO runner does not consume`);
  const spec = variant;
  if (!id(spec.name)) throw new Error("G15 SUMO run: the variant needs a name");
  checkVtypeDistribution(spec);
  const scenario = await loadCorridorScenario(packageManifestPath);
  const identity = packageIdentity(scenario, dataRole, protocolPath, purpose);
  if (identity.g15.insertion !== undefined && identity.g15.insertion !== "line12")
    throw new Error(`G15 SUMO run: SUMO runs the line12 package only (protocol.packages.sumo); got ${identity.g15.insertion}`);
  const channelSpec = channelsFor(identity.site, channels);
  const model = buildAmitSumoModel(scenario);
  const { binaries, versions } = await loadYingcaiSumoTools({});
  if (!versions.sumo.includes(SUMO_RELEASE)) throw new Error(`G15 SUMO run: needs SUMO ${SUMO_RELEASE}, found ${versions.sumo}`);
  const folder = await mkdtemp(join(tmpdir(), "g15-sumo-"));
  try {
    const run = (program, args) => exec(binaries[program], args, { cwd: folder, maxBuffer: 1 << 26 });
    const net = await buildSumoNetwork(model, folder, run);
    const { fcd, stats, measured } = await runSumoAblationVariant({ model, net, folder, run, variant: spec, seed,
      measure: { records: true, start: modelStartOptions(identity, channelSpec) } });
    const { step_ns: stepNs, duration_ticks: duration } = scenario.manifest;
    const first = new Map(measured.first_samples.map(row => [row.id, row]));
    const admissions = scenario.arrivals.map(arrival => {
      const row = first.get(arrival.id);
      return { agent_id: arrival.id, type: arrival.type, request_s: (arrival.tick - 1) * stepNs / SECOND_NS,
        spawn_s: row ? (row.tick - 1) * stepNs / SECOND_NS : null, requested_mps: arrival.entry_speed_mps ?? 0,
        admitted_mps: row ? row.speed_mps : null, binding: null, field_entry_mps: fieldEntry(identity.g15, arrival.id) };
    }).sort(byRequest);
    const pendingAtEnd = admissions.filter(row => row.spawn_s === null).length;
    const admitted = measured.admitted_by_type.car + measured.admitted_by_type.motorcycle;
    if (pendingAtEnd !== scenario.arrivals.length - admitted) throw new Error(`G15 SUMO run: ${pendingAtEnd} pending but ${admitted} of ${scenario.arrivals.length} admitted`);
    const collisions = statisticValue(stats, "safety", "collisions");
    if (!count(collisions)) throw new Error("G15 SUMO run: statistic-output has no safety collisions count");
    const observation = scenario.manifest.closed_loop.study.monitoring;
    const { entries, cohort } = cohortOf(measured.records);
    // measureAmitSumoFcd's motion audit reads every record; it equals the cohort's only if no record precedes its entry.
    if (cohort.length !== measured.records.length) throw new Error("G15 SUMO run: a line record precedes its vehicle's entry crossing");
    return assembleRun({ engine: "sumo", clip: identity.clip, site: identity.site, dataRole: identity.dataRole, variant: spec.name, seed,
      stepNs, durationTicks: duration, channels: channelSpec, observation, cohort, entries,
      summary: summarizeAmitPassages(cohort, stepNs, duration),
      discharge: measureAmitSignalDischarge(cohort, model.intervals, stepNs, [{ start_ns: 0, end_ns: duration * stepNs }]),
      queue: measured.queue_audit, motion: measured.signal_motion,
      admissions, pendingAtEnd, collisions, safetyBrakes: null, framesSha256: sha256(fcdBody(fcd)) });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
