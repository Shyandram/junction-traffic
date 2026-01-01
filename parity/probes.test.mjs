import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { AMIT_RUN_SCHEMA } from "./amit-run.mjs";
import { ROOT, assertUsable, loadLedger } from "./ledger.mjs";
import {
  FEASIBILITY_KEYS, PROBES_PATH, artefactShare, assertScorableApproach, detectionSpeeds, feasibility, feasibilityFromCounts,
  firstSeenUpstream, insertionOffset, markingDistanceCheck, markingOutcome,
} from "./probes.mjs";

const K = 1_000_000_000;

function cycle(key, times, channels) {
  return {
    green_start_ns: key, green_end_ns: key + 30 * K, coverage: "complete", queued: true, first_s: times[0],
    crossings: times.map((t_s, i) => ({ agent_id: `c${key}-${i}`, type: "car", t_s, channel: channels[i] })),
    entry_crossings: [], motion: { status: "paired", stop_distance_m: null, green_to_move_s: null, move_to_stop_s: null },
  };
}

function twoChannelRun() {
  return {
    schema: AMIT_RUN_SCHEMA, engine: "field", clip: "A02-01", site: "A02", data_role: "development", variant: null, seed: null,
    step_ns: 100_100_100, duration_ticks: 3000, channels: { count: 2 },
    // one cycle, crossings 0/0.1/2/2.1 s in channels 0/1/0/1 (the Task 5 fixture without its fifth crossing)
    cycles: [cycle(K, [0, 0.1, 2, 2.1], [0, 1, 0, 1])],
    exit_windows: [], partial_window: null, trips: [], admissions: [], pending_at_end: 0, collisions: 0,
    safety_brakes: null, frames_sha256: null,
  };
}

const sampleCounts = { buildable: true, through_trips_by_type: { car: 40, motorcycle: 90 }, known_onset_greens: 7, red_to_green_windows: 6 };

test("feasibility output carries only structural counts", () => {
  assert.deepEqual(Object.keys(feasibilityFromCounts(sampleCounts)).sort(),
    ["buildable", "known_onset_greens", "reason", "red_to_green_windows", "scorable", "through_trips_by_type"]);
  assert.deepEqual(FEASIBILITY_KEYS, ["buildable", "known_onset_greens", "reason", "red_to_green_windows", "scorable", "through_trips_by_type"]);
});

test("insertion offset is the floored 5th percentile, at least 12 m", () => {
  assert.equal(insertionOffset([30, 31, 40, 45, 50]), 30); assert.equal(insertionOffset([8, 9, 30]), 12);
});

test("artefact share separates cross-lane from within-lane gaps", () => {
  // one cycle, crossings 0/0.1/2/2.1 s in channels 0/1/0/1 (the Task 5 fixture)
  assert.deepEqual(artefactShare(twoChannelRun()), { merged_share: 2 / 3, within_channel_share: 0, merged_n: 3, within_n: 2 });
});

test("feasibilityFromCounts refuses anything but the four structural counts", () => {
  assert.throws(() => feasibilityFromCounts({ ...sampleCounts, headways_s: [1.2] }), /only structural counts/);
  assert.throws(() => feasibilityFromCounts({ ...sampleCounts, through_trips_by_type: { car: 1, motorcycle: 2, median_s: 1 } }), /car and motorcycle/);
  assert.throws(() => feasibilityFromCounts({ ...sampleCounts, red_to_green_windows: 2.5 }), /red_to_green_windows/);
  const { red_to_green_windows: _omit, ...missing } = sampleCounts;
  assert.throws(() => feasibilityFromCounts(missing), /only structural counts/);
});

test("scorable needs a buildable approach, at least 5 red-to-green windows and upstream through trips", () => {
  assert.deepEqual(feasibilityFromCounts(sampleCounts), { ...sampleCounts, scorable: true, reason: "scorable" });
  assert.equal(feasibilityFromCounts({ ...sampleCounts, red_to_green_windows: 4 }).reason, "too_few_red_to_green_windows");
  assert.equal(feasibilityFromCounts({ ...sampleCounts, red_to_green_windows: 5 }).scorable, true);
  assert.equal(feasibilityFromCounts({ ...sampleCounts, through_trips_by_type: { car: 0, motorcycle: 0 } }).reason, "no_upstream_through_trips");
  const unbuildable = feasibilityFromCounts({ buildable: false, through_trips_by_type: null, known_onset_greens: null, red_to_green_windows: null });
  assert.deepEqual(unbuildable, { buildable: false, through_trips_by_type: null, known_onset_greens: null, red_to_green_windows: null,
    scorable: false, reason: "not_buildable" });
});

// A synthetic AMIT source: approach A runs east along y = 0, stop line at x = 0, exit line at x = 20 (the C leg).
function syntheticSource({ trackXs, preGreen = () => "red" }) {
  const line = (id, x) => ({ id, line_m: [[x, -2, 0], [x, 2, 0]] });
  const map = {
    coordinate_frame: { kind: "local" }, import_metadata: {},
    stop_lines: [line("stopline:A", 0)], exit_lines: [line("exitline:C", 20)],
    signal_groups: [{ id: "AT", stop_line_ids: ["stopline:A"] }],
  };
  const step = 100_000_000;
  const signalIntervals = [];
  for (let c = 0; c < 6; c += 1) {
    signalIntervals.push({ signal_group_id: "AT", tick: 20 * c, until_tick: 20 * c + 10, state: preGreen(c) });
    signalIntervals.push({ signal_group_id: "AT", tick: 20 * c + 10, until_tick: 20 * c + 20, state: "green" });
  }
  const frames = async function* frames() {
    for (let tick = 0; tick < 120; tick += 1) {
      const agents = trackXs.flatMap(([id, x0, type, from = 0]) => {
        const x = x0 + tick - from;
        return tick < from || x > 30 ? [] : [{ id: `amit:${id}`, type, source_track_id: String(id), source_entry_label: "AI", source_exit_label: "CO",
          source_front_xy_m: [x, 0], valid: true, position_m: [x, 0, 0], velocity_mps: [10, 0, 0] }];
      });
      yield { tick, agents, events: [] };
    }
  };
  return { manifest: { step_ns: step, duration_ticks: 120 }, map, signalIntervals, frames };
}

test("a holdout probe passes probe_structural and returns only the feasibility keys", async () => {
  const ledger = { datasets: [{ id: "amit-A06-01", role: "holdout", status: "local", conditional: "scorable approaches per field-probes.json",
    files: [{ path: "x/A06/A06-01_TRJ.csv", sha256: "", bytes: null }] }] };
  const calls = [];
  // Two through tracks starting 15 m and 30 m upstream of the stop line; both cross the 12 m line and the exit line.
  const load = async prefix => { calls.push(prefix); return syntheticSource({ trackXs: [[1, -15, "car"], [2, -30, "motorcycle"]]
    .map(([id, x, type]) => [id, x - 1, type]) }); };
  const row = await feasibility(join(ROOT, "x/A06/A06-01"), { approach: "A", exit: "C" }, { ledger, load });
  assert.deepEqual(Object.keys(row).sort(), FEASIBILITY_KEYS);
  assert.deepEqual(row.through_trips_by_type, { car: 1, motorcycle: 1 });
  // Six red-preceded greens have a known onset; the last one runs past the usable end (prepareClip's duration rule: the last
  // known interval's end minus one tick), so five end inside the data.
  assert.equal(row.known_onset_greens, 6);
  assert.equal(row.red_to_green_windows, 5);
  assert.equal(calls.length, 1);
});

test("a holdout probe refuses a development row and a path the ledger does not list", async () => {
  const ledger = { datasets: [
    { id: "amit-A02-01", role: "development", status: "local", conditional: null, files: [{ path: "x/A02/A02-01_TRJ.csv", sha256: "", bytes: null }] },
    { id: "amit-A06-01", role: "holdout", status: "local", conditional: null, files: [{ path: "x/A06/A06-01_TRJ.csv", sha256: "", bytes: null }] },
  ] };
  const load = async () => { throw new Error("must not read"); };
  await assert.rejects(feasibility(join(ROOT, "x/A02/A02-01"), { approach: "A", exit: "C" }, { ledger, load }), /development; probe_structural not allowed/);
  await assert.rejects(feasibility(join(ROOT, "y/A06/A06-01"), { approach: "A", exit: "C" }, { ledger, load }), /not the ledger's/);
});

test("a read failure on a holdout leaves no message from the data", async () => {
  const ledger = { datasets: [{ id: "amit-A06-01", role: "holdout", status: "local", conditional: null,
    files: [{ path: "x/A06/A06-01_TRJ.csv", sha256: "", bytes: null }] }] };
  const load = async () => { throw new Error("row 17: speed 12.3"); };
  await assert.rejects(feasibility(join(ROOT, "x/A06/A06-01"), { approach: "A", exit: "C" }, { ledger, load }),
    error => error.message === "G15 probe: amit-A06-01 could not be read" && !/12\.3/.test(error.message));
});

test("assertUsable ignores the conditional field; field-probes.json gates A05/A06", () => {
  const row = conditional => ({ datasets: [{ id: "amit-A06-01", role: "holdout", status: "local", conditional,
    files: [{ path: "a", sha256: "0".repeat(64), bytes: 1 }] }] });
  for (const conditional of [null, "scorable approaches per field-probes.json", "anything"]) {
    assert.doesNotThrow(() => assertUsable(row(conditional), "amit-A06-01", "score_holdout"));
    assert.throws(() => assertUsable(row(conditional), "amit-A06-01", "develop"), /holdout; develop not allowed/);
  }
  const probes = { feasibility: {
    "A06-01:A:C": { ...feasibilityFromCounts(sampleCounts) },
    "A06-01:B:D": feasibilityFromCounts({ ...sampleCounts, red_to_green_windows: 3 }),
  } };
  assert.doesNotThrow(() => assertScorableApproach(probes, "A06-01", { approach: "A", exit: "C" }));
  assert.throws(() => assertScorableApproach(probes, "A06-01", { approach: "B", exit: "D" }), /insufficient_data: too_few_red_to_green_windows/);
  assert.throws(() => assertScorableApproach(probes, "A06-01", { approach: "C", exit: "A" }), /no feasibility row/);
  assert.throws(() => assertScorableApproach({ feasibility: { "A06-01:A:C": { ...sampleCounts, scorable: true, reason: "scorable", extra: 1 } } },
    "A06-01", { approach: "A", exit: "C" }), /only structural counts/);
});

test("detection speeds come from paired rows only and drop non-finite speeds", () => {
  const clip = { fieldSignalMotion: { cycles: [
    { status: "paired", onset_speed_mps: 0.1, detection_speed_mps: 0.9 },
    { status: "paired", onset_speed_mps: null, detection_speed_mps: 1.1 },
    { status: "no_sustained_motion" },
  ] } };
  assert.deepEqual(detectionSpeeds(clip), { onset_mps: [0.1], detection_mps: [0.9, 1.1] });
});

test("the A03 marking outcome needs both checks to agree", () => {
  assert.equal(markingOutcome(true, true), true);
  assert.equal(markingOutcome(false, false), false);
  assert.equal(markingOutcome(true, false), "undetermined");
  assert.equal(markingOutcome(true, null), "undetermined");
  const stops = (type, values) => values.map(stop_distance_m => ({ type, stop_distance_m }));
  const check = markingDistanceCheck({ A02: [...stops("car", [0.2, 0.4, 0.6]), ...stops("motorcycle", [1])],
    A03: [...stops("car", [3, 4, 5]), ...stops("motorcycle", [0.5])] }, 6);
  assert.equal(check.car_median_shift_m, 3.6);
  assert.equal(check.supports_offset, true);
  assert.equal(markingDistanceCheck({ A02: stops("car", [0.4]), A03: stops("car", [2]) }, 6).supports_offset, false);
  assert.equal(markingDistanceCheck({ A02: stops("car", [0.4]), A03: stops("motorcycle", [2]) }, 6).supports_offset, null);
});

test("the probe fixture gates every A05/A06 through approach and holds only structural rows for them", () => {
  const probes = JSON.parse(readFileSync(PROBES_PATH, "utf8"));
  const ledger = loadLedger();
  const holdoutClips = ledger.datasets.filter(d => /^amit-A0[56]-\d\d$/.test(d.id)).map(d => d.id.slice(5));
  for (const clip of holdoutClips) {
    for (const key of ["A:C", "B:D", "C:A", "D:B"]) {
      const row = probes.feasibility[`${clip}:${key}`];
      assert.ok(row, `${clip}:${key}`);
      assert.deepEqual(Object.keys(row).sort(), FEASIBILITY_KEYS);
    }
  }
  assert.deepEqual(Object.keys(probes.feasibility).filter(key => !/^A0[56]-\d\d:[A-D]:[A-D]$/.test(key)), []);
  for (const section of ["visibility", "artefact", "detection"]) {
    assert.deepEqual(Object.keys(probes[section]).filter(key => /A0[456]/.test(key)), [], `${section} holds no holdout clip`);
  }
  assert.ok([true, false, "undetermined"].includes(probes.a03_marking.offset_supported));
});

const holdoutLedger = { datasets: [{ id: "amit-A06-01", role: "holdout", status: "local", conditional: null,
  files: [{ path: "x/A06/A06-01_TRJ.csv", sha256: "", bytes: null }] }] };
const twoTracks = [[1, -16, "car"], [2, -31, "motorcycle"]];

test("a green after yellow is a known-onset green but not a red-to-green window", async () => {
  // As the holdout fixture above, but cycle 2's pre-green phase is yellow: six known-onset greens, four red-preceded
  // greens end inside the data (cycles 0, 1, 3, 4; cycle 5 runs past the end).
  const load = async () => syntheticSource({ trackXs: twoTracks, preGreen: c => (c === 2 ? "yellow" : "red") });
  const row = await feasibility(join(ROOT, "x/A06/A06-01"), { approach: "A", exit: "C" }, { ledger: holdoutLedger, load });
  assert.equal(row.known_onset_greens, 6);
  assert.equal(row.red_to_green_windows, 4);
  assert.equal(row.reason, "too_few_red_to_green_windows");
});

test("first sightings in the first frame or at or past the stop line are censored and counted", async () => {
  const ledger = { datasets: [{ id: "amit-A03-01", role: "calibration", status: "local", conditional: null,
    files: [{ path: "x/A03/A03-01_TRJ.csv", sha256: "0".repeat(64), bytes: 1 }] }] };
  // Track 1 is in the first frame (tick 0) at 40 m; track 2 appears at tick 5, 25 m upstream; track 3 at tick 6, 18 m
  // upstream; track 4 appears at tick 7 exactly on the stop line; track 5 at tick 8, 2 m past it.
  const load = async () => syntheticSource({ trackXs: [[1, -40, "car"], [2, -25, "car", 5], [3, -18, "motorcycle", 6],
    [4, 0, "car", 7], [5, 2, "motorcycle", 8]] });
  const seen = await firstSeenUpstream(join(ROOT, "x/A03/A03-01"), { approach: "A", exit: "C" }, { ledger, load });
  assert.deepEqual(seen.distances_m, [18, 25]);
  assert.equal(seen.n_tracks, 5);
  assert.equal(seen.present_in_first_frame, 1);
  assert.equal(seen.first_seen_at_or_past_stop, 2);
  assert.equal(seen.first_seen_within_floor, 0);
  assert.equal(seen.insertion_offset_m, 18);   // floor(q0.05 of {18, 25} = 18.35 / 0.5) · 0.5
});

test("a feasibility row whose scorable flag disagrees with its counts is refused", () => {
  const thin = feasibilityFromCounts({ ...sampleCounts, red_to_green_windows: 3 });
  const probes = { feasibility: { "A06-01:B:D": { ...thin, scorable: true, reason: "scorable" } } };
  assert.throws(() => assertScorableApproach(probes, "A06-01", { approach: "B", exit: "D" }), /does not match its counts/);
  const flipped = { feasibility: { "A06-01:A:C": { ...feasibilityFromCounts(sampleCounts), scorable: false } } };
  assert.throws(() => assertScorableApproach(flipped, "A06-01", { approach: "A", exit: "C" }), /does not match its counts/);
});

test("the distance check reports car separation and the verdict at the deepest box", () => {
  const stops = (type, values) => values.map(stop_distance_m => ({ type, stop_distance_m }));
  const check = markingDistanceCheck({ A02: stops("car", [0.5, 1, 2]), A03: stops("car", [4, 5, 6]) }, 5);
  assert.deepEqual([check.a02_car_max_m, check.a03_car_min_m, check.cars_separated], [2, 4, true]);
  assert.equal(check.car_median_shift_m, 4);
  assert.equal(check.supports_at_box_depth_plus_error, true);   // 4 ≥ (5 + 0.5) / 2
  assert.equal(markingDistanceCheck({ A02: stops("car", [1]), A03: stops("car", [3.7]) }, 5).supports_at_box_depth_plus_error, false);
});
