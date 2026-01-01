import assert from "node:assert/strict";
import test from "node:test";

import { BLOCK_KINDS, DESCRIPTORS, METRICS, blocks, chainHeadways, channelRows, mergedHeadways, saturationHeadways, withinChannelHeadways } from "./amit-metrics.mjs";
import { AMIT_RUN_SCHEMA, validateAmitRun } from "./amit-run.mjs";

const round3 = value => Math.round(value * 1000) / 1000;
const K = 1_000_000_000;
const STEP_NS = 100_100_100;

const motion = (patch = {}) => ({ status: "paired", stop_distance_m: null, green_to_move_s: null, move_to_stop_s: null, ...patch });

function cycle(key, times, { channels = times.map(() => 0), queued = true, first_s = times[0] ?? null, coverage = "complete",
  entries = [], move = {}, starts = [] } = {}) {
  return {
    green_start_ns: key, green_end_ns: key + 30 * K, coverage, queued, first_s,
    crossings: times.map((t_s, i) => ({ agent_id: `c${key}-${i}`, type: "car", t_s, channel: channels[i] })),
    entry_crossings: entries.map((t_s, i) => ({ agent_id: `e${key}-${i}`, type: "car", t_s })),
    motion: motion(move),
    starts: starts.map(row => ({ ...row, agent_id: row.agent_id ?? `c${key}-${row.position - 1}` })),
  };
}

/** A start row (Task 15); agent_id defaults to the crossing at index position − 1 of its cycle. */
const start = (position, onset_s, { status = "paired", channel = 0, type = "car", agent_id, leader_id = null, leader_start = null } = {}) => ({
  agent_id, type, position, position_group: position === 1 ? "1" : position <= 4 ? "2-4" : "5+", channel,
  onset_s, leader_id, leader_start, leader_trigger_s: position === 1 ? null : 0, status });
/** A leader chain of one cycle: start rows for `positions` (agent c{K}-{p−1}, crossing index p − 1), each led by p − 1. */
const chain = positions => positions.map(p => start(p, p - 1, p === 1 ? {} :
  { leader_id: `c${K}-${p - 2}`, leader_start: positions.includes(p - 1) }));

function run({ engine = "field", cycles = [], windows = [], partial = null, trips = [], admissions = [], channels = 1 } = {}) {
  return {
    schema: AMIT_RUN_SCHEMA, engine, clip: "A02-01", site: "A02", data_role: "development",
    variant: engine === "field" ? null : "I0", seed: engine === "field" ? null : 42, step_ns: STEP_NS, duration_ticks: 3000,
    channels: { count: channels }, cycles, exit_windows: windows, partial_window: partial, trips, admissions,
    pending_at_end: admissions.filter(a => a.spawn_s === null).length, collisions: 0,
    safety_brakes: engine === "field" ? null : 0, frames_sha256: engine === "field" ? null : "0".repeat(64),
  };
}

// Builders local to the brief's tests.
const modelSeed = first => run({ engine: "junction", cycles: [cycle(K, [first], { first_s: first })] });
const fieldFirst = (first, { queued }) => run({ cycles: [cycle(K, [first], { first_s: first, queued })] });
const windows = (cars, motorcycles = cars.map(() => 0)) =>
  run({ windows: cars.map((car, i) => ({ start_s: 120 * i, car, motorcycle: motorcycles[i] })) });
const twoChannelField = () => run({ channels: 2, cycles: [cycle(K, [0, 0.1, 2, 2.1, 4], { channels: [0, 1, 0, 1, 1] })] });
const singleFileModel = () => run({ engine: "junction", channels: 2, cycles: [cycle(K, [0, 1.5, 3, 4.5, 6], { channels: [0, 0, 0, 0, 0] })] });
const allKeys = () => [K];

test("within-channel headways drop cross-lane near-zero gaps", () => {
  const c = { crossings: [{ t_s: 0, channel: 0 }, { t_s: 0.1, channel: 1 }, { t_s: 2, channel: 0 }, { t_s: 2.1, channel: 1 }] };
  assert.deepEqual(withinChannelHeadways(c).sort(), [2, 2]); assert.deepEqual(mergedHeadways(c).map(round3), [0.1, 1.9, 0.1]);
});

test("merged headways keep tied crossings as zero gaps, as headways() in amit-signal-acceptance.mjs:20-26", () => {
  // Curve groups {1 s: 2 vehicles}, {2 s: 1 vehicle} give [0] then [1] there.
  const c = { crossings: [{ t_s: 1, channel: 0 }, { t_s: 1, channel: 1 }, { t_s: 2, channel: 0 }] };
  assert.deepEqual(mergedHeadways(c), [0, 1]);
  assert.deepEqual(withinChannelHeadways(c), [1]);
  assert.deepEqual(withinChannelHeadways({ crossings: [] }), []);
  assert.deepEqual(mergedHeadways({ crossings: [{ t_s: 3, channel: 0 }] }), []);
});

test("lead MAE pools seeds and skips unqueued cycles", () => {
  assert.equal(METRICS.lead_mae_s.error([modelSeed(1.5), modelSeed(2.5)], fieldFirst(2, { queued: true }), [K]), 0.5);
  assert.equal(METRICS.lead_mae_s.error([modelSeed(1.5)], fieldFirst(2, { queued: false }), [K]), null);
  assert.equal(METRICS.lead_mae_s.error([modelSeed(1.5)], fieldFirst(2, { queued: null }), [K]), null);
});

test("exit WAPE recomputes on the pooled block set", () => {
  assert.equal(METRICS.exit_flow_wape_car.error([windows([12, 18])], windows([10, 20]), [0, 120]), 4 / 30);
  // Two seeds: (2 + 2 + 0 + 4) / (2 · 30).
  assert.equal(METRICS.exit_flow_wape_car.error([windows([12, 18]), windows([10, 24])], windows([10, 20]), [0, 120]), 8 / 60);
});

test("exit WAPE is null, not NaN, when the field count is zero (pre-flight F5)", () => {
  assert.equal(METRICS.exit_flow_wape_motorcycle.error([windows([12, 18], [1, 0])], windows([10, 20]), [0, 120]), null);
  assert.equal(METRICS.exit_flow_wape_car.error([windows([12, 18])], windows([10, 20]), []), null);
});

test("a key drawn twice counts twice", () => {
  // (2 + 2 + 2) / (10 + 10 + 20)
  assert.equal(METRICS.exit_flow_wape_car.error([windows([12, 18])], windows([10, 20]), [0, 0, 120]), 6 / 40);
  const field = run({ cycles: [cycle(K, [1], { queued: true }), cycle(2 * K, [3], { queued: true })] });
  const model = run({ engine: "junction", cycles: [cycle(K, [2]), cycle(2 * K, [3])] });
  assert.equal(METRICS.lead_mae_s.error([model], field, [K, K, 2 * K]), 2 / 3);
  assert.equal(METRICS.lead_mae_s.fieldStatistic(field, [K, K, 2 * K]), 5 / 3);
});

test("a channel with no model vehicles does not produce NaN", () => {
  const v = METRICS.headway_w1_per_channel_s.error([singleFileModel()], twoChannelField(), allKeys());
  assert.ok(v === null || Number.isFinite(v));
  // Field within-channel headways [2] (channel 0) and [2, 1.9] (channel 1); model [1.5, 1.5, 1.5, 1.5].
  assert.ok(Math.abs(v - (0.5 + 0.4 + 0.5) / 3) < 1e-12);
  // The primary metric pools the approach: field [0.1, 1.9, 0.1, 1.9] against the same model, W1 = mean |h − 1.5|.
  assert.ok(Math.abs(METRICS.headway_w1_s.error([singleFileModel()], twoChannelField(), allKeys()) - 0.9) < 1e-12);
  // Channel rows expose the split: the model puts every crossing in channel 0.
  assert.deepEqual(channelRows(singleFileModel(), allKeys()), [
    { channel: 0, car: 5, motorcycle: 0, other: 0, headways: 4 }, { channel: 1, car: 0, motorcycle: 0, other: 0, headways: 0 }]);
  assert.equal(METRICS.headway_w1_per_channel_s.channel_rows, channelRows);
});

test("per-channel headway W1 and sub-0.5 s share use within-channel headways pooled over seeds", () => {
  const field = run({ channels: 2, cycles: [cycle(K, [0, 0.1, 0.4, 1], { channels: [0, 1, 0, 1] })] }); // [0.4, 0.9]
  const seedA = run({ engine: "junction", channels: 2, cycles: [cycle(K, [0, 0.3, 1], { channels: [0, 0, 0] })] }); // [0.3, 0.7]
  const seedB = run({ engine: "junction", channels: 2, cycles: [cycle(K, [0, 1], { channels: [1, 1] })] }); // [1]
  // W1 of field {0.4, 0.9} and model {0.3, 0.7, 1}: 0.1/3 + 0.3/6 + 0.2/6 + 0.1/3 = 0.15.
  assert.ok(Math.abs(METRICS.headway_w1_per_channel_s.error([seedA, seedB], field, [K]) - 0.15) < 1e-12);
  // Share: field 1/2 below 0.5 s; model pooled 1/3.
  assert.ok(Math.abs(METRICS.sub_half_second_share_per_channel.error([seedA, seedB], field, [K]) - (1 / 2 - 1 / 3)) < 1e-12);
  // Approach-pooled (primary): field {0.1, 0.3, 0.6}, model {0.3, 0.7, 1}; W1 = (0.2 + 0.4 + 0.4) / 3, shares 2/3 and 1/3.
  assert.ok(Math.abs(METRICS.headway_w1_s.error([seedA, seedB], field, [K]) - 1 / 3) < 1e-12);
  assert.ok(Math.abs(METRICS.sub_half_second_share.error([seedA, seedB], field, [K]) - 1 / 3) < 1e-12);
  // A cycle with one crossing per channel has no within-channel headway: the per-channel metrics are null.
  const lone = run({ channels: 2, cycles: [cycle(K, [0, 0.1], { channels: [0, 1] })] });
  assert.equal(METRICS.headway_w1_per_channel_s.error([seedA], lone, [K]), null);
  assert.equal(METRICS.sub_half_second_share_per_channel.error([seedA], lone, [K]), null);
  // A single crossing has no headway at all: the primary metrics are null too.
  const single = run({ cycles: [cycle(K, [0.1])] });
  assert.equal(METRICS.headway_w1_s.error([seedA], single, [K]), null);
  assert.equal(METRICS.sub_half_second_share.error([seedA], single, [K]), null);
  assert.equal(METRICS.headway_w1_s.fieldStatistic(single, [K]), null);
});

test("headway W1 matches a hand-computed distance", () => {
  // Field [1, 3], model [2]: |F_f − F_m| is 1/2 on [1, 2) and 1/2 on [2, 3), so W1 = 1.
  const field = run({ cycles: [cycle(K, [0, 1, 4])] });
  const model = run({ engine: "junction", cycles: [cycle(K, [0, 2])] });
  assert.equal(METRICS.headway_w1_s.error([model], field, [K]), 1);
});

test("travel-time MAE pairs trips completed in both, pooled over seeds", () => {
  const field = run({ trips: [{ agent_id: "a", type: "car", entry_s: 0, exit_s: 10 }, { agent_id: "b", type: "car", entry_s: 5, exit_s: 19 },
    { agent_id: "c", type: "car", entry_s: 6, exit_s: null }] });
  const seedA = run({ engine: "junction", trips: [{ agent_id: "a", type: "car", entry_s: 0, exit_s: 12 }, { agent_id: "b", type: "car", entry_s: 5, exit_s: null },
    { agent_id: "c", type: "car", entry_s: 6, exit_s: 20 }] });
  const seedB = run({ engine: "junction", trips: [{ agent_id: "a", type: "car", entry_s: 1, exit_s: 10 }, { agent_id: "b", type: "car", entry_s: 5, exit_s: 20 }] });
  // Pairs: a/A |12 − 10| = 2, a/B |9 − 10| = 1, b/B |15 − 14| = 1.
  assert.equal(METRICS.travel_time_mae_s.error([seedA, seedB], field, blocks(field, "trip")), 4 / 3);
  assert.deepEqual(blocks(field, "trip"), ["a", "b"]);
  assert.equal(METRICS.travel_time_mae_s.error([seedA], field, ["b"]), null);
});

test("blocks key complete cycles, windows and completed field trips", () => {
  const field = run({ cycles: [cycle(K, [1]), cycle(2 * K, [1], { coverage: "partial" }), cycle(3 * K, [])],
    windows: [{ start_s: 0, car: 1, motorcycle: 0 }, { start_s: 120, car: 0, motorcycle: 2 }],
    partial: { start_s: 240, end_s: 250, car: 4, motorcycle: 4 },
    trips: [{ agent_id: "x", type: "car", entry_s: 0, exit_s: 3 }] });
  assert.deepEqual(validateAmitRun(field), []);
  assert.deepEqual(BLOCK_KINDS, ["cycle", "window", "trip"]);
  assert.deepEqual(blocks(field, "cycle"), [K, 3 * K]);
  // The partial final window is never a block (Tasks 4+5 ruling), and a key naming it is refused.
  assert.deepEqual(blocks(field, "window"), [0, 120]);
  assert.throws(() => METRICS.exit_flow_wape_car.error([field], field, [240]), /no windows block 240/);
  assert.deepEqual(blocks(field, "trip"), ["x"]);
  assert.throws(() => blocks(field, "minute"), /block kind/);
});

test("the metric table follows the brief", () => {
  const primary = Object.entries(METRICS).filter(([, m]) => m.primary).map(([name, m]) => [name, m.unit, m.block, m.delta]);
  assert.deepEqual(primary, [
    ["headway_w1_s", "s", "cycle", "radius_w1"], ["sub_half_second_share", "1", "cycle", "halfwidth"],
    ["lead_mae_s", "s", "cycle", "halfwidth"], ["exit_flow_wape_car", "1", "window", "relative_halfwidth"],
    ["exit_flow_wape_motorcycle", "1", "window", "relative_halfwidth"], ["travel_time_mae_s", "s", "trip", "halfwidth"]]);
  const secondary = Object.entries(METRICS).filter(([, m]) => !m.primary).map(([name, m]) => [name, m.unit, m.block]);
  assert.deepEqual(secondary, [
    ["headway_w1_per_channel_s", "s", "cycle"], ["sub_half_second_share_per_channel", "1", "cycle"],
    ["headway_median_abs_diff_s", "s", "cycle"], ["stop_distance_w1_m", "m", "cycle"], ["green_to_move_w1_s", "s", "cycle"],
    ["entry_headway_w1_s", "s", "cycle"], ["delayed_admission_share", "1", null], ["admission_delay_median_s", "s", null],
    ["entry_speed_mae_mps", "m/s", null]]);
  for (const m of Object.values(METRICS)) if (!m.primary) assert.equal(m.delta, null);
  // No per-channel metric gates or carries a δ until the lane markings are surveyed (Tasks 4+5 ruling).
  for (const [name, m] of Object.entries(METRICS)) if (m.channel_rows) assert.ok(!m.primary && m.delta === null, name);
});

test("field statistics reproduce Task 7's hand values on the two-cycle fixture", () => {
  // Plan Task 7: cycle A crossings at 1, 1.2, 2.2 s; cycle B at 3, 5, 8 s; exit windows car 10 and 20; trips of 10 and 14 s.
  const A = K, B = 40 * K;
  const field = run({ cycles: [cycle(A, [1, 1.2, 2.2]), cycle(B, [3, 5, 8])],
    windows: [{ start_s: 0, car: 10, motorcycle: 0 }, { start_s: 120, car: 20, motorcycle: 0 }],
    trips: [{ agent_id: "p", type: "car", entry_s: 0, exit_s: 10 }, { agent_id: "q", type: "car", entry_s: 3, exit_s: 17 }] });
  assert.deepEqual(validateAmitRun(field), []);
  const draws = [[A, A], [A, B], [B, B]];
  assert.deepEqual(draws.map(keys => METRICS.lead_mae_s.fieldStatistic(field, keys)), [1, 2, 3]);
  assert.deepEqual(draws.map(keys => METRICS.sub_half_second_share.fieldStatistic(field, keys)), [0.5, 0.25, 0]);
  assert.deepEqual([[0, 0], [0, 120], [120, 120]].map(keys => METRICS.exit_flow_wape_car.fieldStatistic(field, keys)), [10, 15, 20]);
  assert.deepEqual([["p", "p"], ["p", "q"], ["q", "q"]].map(keys => METRICS.travel_time_mae_s.fieldStatistic(field, keys)), [10, 12, 14]);
  assert.deepEqual(METRICS.headway_w1_s.fieldStatistic(field, [A, B]).map(round3), [0.2, 1, 2, 3]);
});

test("secondary cycle metrics use their documented definitions", () => {
  const field = run({ cycles: [
    cycle(K, [1, 2, 4], { entries: [0, 1, 3], move: { stop_distance_m: 1, green_to_move_s: 1.0 } }),
    cycle(2 * K, [1, 3], { entries: [0, 2], move: { stop_distance_m: 3, green_to_move_s: null } })] });
  const model = run({ engine: "junction", cycles: [
    cycle(K, [1, 2.5, 4], { entries: [0, 2], move: { stop_distance_m: 2, green_to_move_s: 1.5 } }),
    cycle(2 * K, [2, 3], { entries: [0, 1], move: { stop_distance_m: null, green_to_move_s: 0.8 } })] });
  const keys = [K, 2 * K];
  // Merged headways: field [1, 2, 2] (median 2), model [1.5, 1.5, 1] (median 1.5).
  assert.equal(METRICS.headway_median_abs_diff_s.error([model], field, keys), 0.5);
  // Only cycle K has both stop distances (1 vs 2).
  assert.equal(METRICS.stop_distance_w1_m.error([model], field, keys), 1);
  // Entry headways: field {1, 2, 2}, model {2, 1}: |1/3 − 1/2| on [1, 2).
  assert.ok(Math.abs(METRICS.entry_headway_w1_s.error([model], field, keys) - 1 / 6) < 1e-12);
  assert.equal(METRICS.stop_distance_w1_m.error([model], field, [2 * K]), null);
});

test("admission metrics read admissions only", () => {
  const step = STEP_NS / 1e9;
  const model = run({ engine: "junction", admissions: [
    { agent_id: "a", type: "car", request_s: 1, spawn_s: 1, requested_mps: 8, admitted_mps: 8, binding: "none", field_entry_mps: 9 },
    { agent_id: "b", type: "car", request_s: 2, spawn_s: 2 + 3 * step, requested_mps: 8, admitted_mps: 6, binding: "leader_room",
      field_entry_mps: 8 },
    { agent_id: "c", type: "motorcycle", request_s: 3, spawn_s: null, requested_mps: 9, admitted_mps: null, binding: null, field_entry_mps: 9 },
    { agent_id: "d", type: "car", request_s: 4, spawn_s: 4 + 2 * step, requested_mps: 7, admitted_mps: 7, binding: "none", field_entry_mps: null }] });
  const field = run();
  assert.equal(METRICS.delayed_admission_share.error([model], field, []), 3 / 4);
  // Delays of admitted requests: 0, 3 and 2 steps; the never-admitted request is right-censored and left out.
  assert.ok(Math.abs(METRICS.admission_delay_median_s.error([model], field, []) - 2 * step) < 1e-12);
  // Ruling 201 (fix round 1): admitted speed against the field entry speed, |8 − 9| and |6 − 8|. The never-admitted
  // request and the request without a field speed are left out; |admitted − requested| would give 2/3.
  assert.equal(METRICS.entry_speed_mae_mps.error([model], field, []), 1.5);
  assert.equal(METRICS.admission_delay_median_s.n_censored([model]), 1);
  assert.equal(METRICS.admission_delay_median_s.n_censored([model, model]), 2);
  for (const name of ["delayed_admission_share", "admission_delay_median_s", "entry_speed_mae_mps"])
    assert.equal(METRICS[name].error([run({ engine: "junction" })], field, []), null);
});

test("no metric returns NaN on degenerate input", () => {
  const empty = run();
  const emptyModel = run({ engine: "junction" });
  const field = run({ cycles: [cycle(K, [], { queued: null, first_s: null })], windows: [{ start_s: 0, car: 0, motorcycle: 0 }] });
  const model = run({ engine: "junction", cycles: [cycle(K, [], { first_s: null })], windows: [{ start_s: 0, car: 0, motorcycle: 0 }] });
  for (const [name, metric] of Object.entries(METRICS)) {
    for (const [models, reference, keys] of [[[emptyModel], empty, []], [[model], field, [K]], [[], field, [K]], [[model], field, []]]) {
      // Keys of the metric's own block kind: window 0 exists in both runs; neither run has a trip.
      const usedKeys = metric.block === "window" ? keys.map(() => 0) : metric.block === "trip" ? [] : keys;
      const value = metric.error(models, reference, usedKeys);
      assert.ok(value === null || Number.isFinite(value), `${name} error gave ${value}`);
      const statistic = metric.fieldStatistic(reference, usedKeys);
      assert.ok(statistic === null || Number.isFinite(statistic) || (Array.isArray(statistic) && statistic.every(Number.isFinite)), `${name} statistic gave ${statistic}`);
    }
  }
});

// Task 15: green-to-move over the paired starts (protocol.metrics.amit.green_to_move_w1_s, plan R17; fix round 1 ruling
// I3: a vehicle with a confirmed onset on both the field and the model side, from green, whatever its leader status), and
// the report-only descriptors.

const confirmed = (agent_id, onset_s, patch = {}) => ({ ...start(1, onset_s, { agent_id }), ...patch });

test("green-to-move W1 pairs field and model starts by vehicle: a confirmed onset on both sides, from green", () => {
  const field = run({ cycles: [
    cycle(K, [1, 2, 3, 4], { starts: [confirmed("a1", 1), confirmed("a2", 2), confirmed("a3", 3),
      confirmed("a4", 9, { status: "pre_leader_start" }), confirmed("a5", null, { status: "no_sustained_motion" })] }),
    cycle(2 * K, [1], { starts: [confirmed("a7", 5)] })] });
  const model = run({ engine: "junction", cycles: [
    cycle(K, [1, 2, 3], { starts: [confirmed("a1", 1.5), confirmed("a2", 2.5), confirmed("a3", 3.5), confirmed("a4", 9.5),
      confirmed("a5", 7), confirmed("a6", 4)] }),
    cycle(2 * K, [1], { starts: [confirmed("a7", null, { status: "no_sustained_motion" })] })] });
  const keys = [K, 2 * K];
  // Cycle K pairs a1..a4 (a4 is a pre-leader start in the field: still a confirmed onset); a5 has none in the field and a6
  // no field row. Cycle 2K has no model onset, so neither side counts it.
  assert.equal(METRICS.green_to_move_w1_s.error([model], field, keys), 0.5);
  assert.equal(METRICS.green_to_move_w1_s.error([model, model], field, keys), 0.5);
  assert.equal(METRICS.green_to_move_w1_s.error([model], field, [2 * K]), null);
  // The first-vehicle motion fields are not read: a cycle with starts and a null motion green_to_move_s still counts.
  assert.equal(field.cycles[0].motion.green_to_move_s, null);
  // Field observation (usable units, Task 14 ruling): the confirmed field onsets of the keys.
  assert.deepEqual(METRICS.green_to_move_w1_s.fieldObservation(field, keys), [1, 2, 3, 9, 5]);
  assert.deepEqual(METRICS.green_to_move_w1_s.fieldObservation(run({ cycles: [cycle(K, [1])] }), [K]), []);
  // A record without starts (before Task 15) is refused, never read as the first-vehicle fallback.
  const old = run({ cycles: [cycle(K, [1])] });
  delete old.cycles[0].starts;
  assert.throws(() => METRICS.green_to_move_w1_s.error([model], old, [K]), /starts/);
  assert.throws(() => METRICS.green_to_move_w1_s.fieldObservation(old, [K]), /starts/);
});

test("the green-to-move target does not move with the leader rule (ruling I3)", () => {
  const onsets = { a1: [1, 1.5], a2: [2, 2.25], a3: [3, 4], a4: [6, 5] };
  const side = (index, leaders) => run({ engine: index ? "junction" : "field", cycles: [cycle(K, [1], {
    starts: Object.entries(onsets).map(([id, pair], i) => ({ ...start(1, pair[index], { agent_id: id }), ...leaders(id, i) })) })] });
  // As the audit writes them (single file), with every start a head, and with leaders that make starts pre-leader or untriggered.
  const file = (id, i) => ({ position: i + 1, position_group: i ? "2-4" : "1", leader_id: i ? `a${i}` : null, leader_trigger_s: i ? i - 0.5 : null });
  const heads = () => ({ position: 1, position_group: "1", leader_id: null, leader_trigger_s: null, status: "paired" });
  const shuffled = (id, i) => ({ ...file(id, i), status: ["paired", "pre_leader_start", "no_leader_trigger", "pre_leader_start"][i] });
  const value = leaders => METRICS.green_to_move_w1_s.error([side(1, leaders)], side(0, leaders), [K]);
  const reference = value(file);
  assert.ok(reference > 0);
  assert.equal(value(heads), reference);
  assert.equal(value(shuffled), reference);
  assert.deepEqual(METRICS.green_to_move_w1_s.fieldObservation(side(0, shuffled), [K]), [1, 2, 3, 6]);
});

const runWithOnsets = onsets => run({ cycles: [cycle(K, onsets.map((_, i) => i + 1), { starts: onsets.map((onset, i) => start(i + 1, onset)) })] });

test("start wave slope is the OLS slope", () => assert.equal(DESCRIPTORS.start_wave_slope_s_per_pos(runWithOnsets([0, 1, 2])), 1));

test("start wave slope pools paired starts of complete cycles and is null without two positions", () => {
  // Positions 1, 2, 3 at 0, 1.5, 1.5: Sxy = 1.5, Sxx = 2.
  assert.equal(DESCRIPTORS.start_wave_slope_s_per_pos(runWithOnsets([0, 1.5, 1.5])), 0.75);
  const mixed = run({ cycles: [
    cycle(K, [1, 2], { starts: [start(1, 0), start(2, 2), start(3, 50, { status: "pre_leader_start" })] }),
    cycle(2 * K, [1, 2], { starts: [start(1, 0), start(2, 2)] }),
    cycle(3 * K, [1, 2], { coverage: "partial", starts: [start(1, 0), start(2, 40)] })] });
  assert.equal(DESCRIPTORS.start_wave_slope_s_per_pos(mixed), 2);
  assert.equal(DESCRIPTORS.start_wave_slope_s_per_pos(runWithOnsets([1])), null);
  assert.equal(DESCRIPTORS.start_wave_slope_s_per_pos(run()), null);
});

test("saturation headway is the median stop-line headway h_n = t_n − t_(n−1) of position 5 or more along the leader chain", () => {
  // Channel 0: positions 1..7 cross at 2, 4, 5, 7, 8, 10, 13 s; positions 5, 6, 7 have headways 1 (h5 = t5 − t4), 2 and 3.
  // A position-5 vehicle of channel 1 crossing at 9 s, led by nobody with a start row there, makes no headway with channel 0.
  const times = [2, 4, 5, 7, 8, 9, 10, 13];
  const channel = [0, 0, 0, 0, 0, 1, 0, 0];
  const starts = chain([1, 2, 3, 4, 5]).concat([
    start(5, 4, { channel: 1, agent_id: `c${K}-5`, leader_id: "elsewhere", leader_start: false }),
    start(6, 5, { agent_id: `c${K}-6`, leader_id: `c${K}-4`, leader_start: true }),
    start(7, 6, { agent_id: `c${K}-7`, leader_id: `c${K}-6`, leader_start: true }),
    start(8, 7, { agent_id: "never-crossed", leader_id: `c${K}-7`, leader_start: true })]);
  const r = run({ channels: 2, cycles: [cycle(K, times, { channels: channel, starts })] });
  assert.equal(DESCRIPTORS.saturation_headway_s(r), 2);
  assert.deepEqual(saturationHeadways(r), { headways_s: [1, 2, 3], skipped_no_start_row: 1, skipped_no_crossing: 1 });
  assert.equal(DESCRIPTORS.saturation_headway_s(runWithOnsets([0, 1, 2])), null);
  assert.deepEqual(Object.keys(DESCRIPTORS).sort(), ["saturation_headway_s", "start_wave_slope_s_per_pos"]);
});

test("a headway spans only consecutive chain positions with start rows: no h(2→4) when position 3 has none (fix round 3)", () => {
  // Positions 1, 2, 4, 5 have start rows; position 3 (crossing index 2, at 5 s) is a vehicle without one. Crossings at
  // 2, 4, 5, 7, 8 s: h2 = 2 and h5 = 1; position 4 led by the row-less 3 gives no headway and is counted as skipped.
  const c = cycle(K, [2, 4, 5, 7, 8], { starts: chain([1, 2, 4, 5]) });
  assert.deepEqual(chainHeadways(c), { headways: [{ position: 2, headway_s: 2 }, { position: 5, headway_s: 1 }],
    skipped_no_start_row: [4], skipped_no_crossing: [] });
  // In the saturation range: positions 1..7 without 5 give h7 = 4 only; h6 = t6 − t4 = 3 would span the row-less position 5.
  const r = run({ cycles: [cycle(K, [2, 4, 5, 7, 8, 10, 14], { starts: chain([1, 2, 3, 4, 6, 7]) })] });
  assert.equal(DESCRIPTORS.saturation_headway_s(r), 4);
  assert.deepEqual(saturationHeadways(r), { headways_s: [4], skipped_no_start_row: 1, skipped_no_crossing: 0 });
});
