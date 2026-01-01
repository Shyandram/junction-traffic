import assert from "node:assert/strict";
import test from "node:test";

import { createAmitDischargeObserver } from "./amit-discharge-observer.mjs";
import { compareGreenDischarge, continuousGreenWindows, groupGreenCrossings, summarizeGreenDischarge } from "./green-discharge-comparison.mjs";

const NS = 1e9;
const cycles = [
  { tick: 0, until_tick: 2, state: "green" },
  { tick: 2, until_tick: 4, state: "red" },
  { tick: 4, until_tick: 6, state: "green" },
  { tick: 6, until_tick: 8, state: "green" },
  { tick: 8, until_tick: 10, state: "red" },
  { tick: 10, until_tick: 15, state: "green" },
  { tick: 15, until_tick: 16, state: "yellow" },
  { tick: 16, until_tick: 20, state: "green" },
  { tick: 22, until_tick: 26, state: "green" },
];
const range = (start, end) => ({ start_ns: start * NS, end_ns: end * NS });
const event = (agent_id, seconds, type = "motorcycle", line_id = "stop", signal_state = "green") =>
  ({ agent_id, time_ns: seconds * NS, type, line_id, signal_state });
const count = (car, motorcycle, other = 0) => ({ total: car + motorcycle + other, car, motorcycle, other });
const report = (events, coverage, timetable = cycles) => {
  const windows = continuousGreenWindows(timetable, NS);
  return summarizeGreenDischarge(windows, groupGreenCrossings(events, windows), coverage);
};

test("same-timestamp mixed crossings form one cumulative jump across split green intervals", () => {
  const events = [
    event("late-bike", 7), event("car", 5, "car"), event("bike", 5),
    event("start-car", 4, "car"), event("bus", 6, "bus"), event("end-bike", 8),
  ];
  const { windows } = report(events, [range(0, 26)]);
  assert.deepEqual(windows[1].curve, [
    { elapsed_ns: 0, crossings: count(1, 0), cumulative: count(1, 0) },
    { elapsed_ns: NS, crossings: count(1, 1), cumulative: count(2, 1) },
    { elapsed_ns: 2 * NS, crossings: count(0, 0, 1), cumulative: count(2, 1, 1) },
    { elapsed_ns: 3 * NS, crossings: count(0, 1), cumulative: count(2, 2, 1) },
  ]);
  assert.deepEqual(windows[1].final_count, count(2, 2, 1));
});

test("observed zero cycles stay distinct from missing coverage and unknown green onsets", () => {
  const { windows } = report([
    event("unobservable", 11), event("post-gap", 18, "car"), event("initial-green", 1.5), event("unknown-onset", 23),
  ], [range(0, 9), range(16, 17), range(18, 26)]);
  assert.deepEqual(windows.map(row => [row.green_start_ns / NS, row.known_onset, row.coverage,
    row.observed_count, row.final_count, row.curve]), [
    [0, false, "complete", count(0, 1), null, null],
    [4, true, "complete", count(0, 0), count(0, 0), []],
    [10, true, "missing", null, null, null],
    [16, true, "partial", count(1, 0), null, []],
    [22, false, "complete", count(0, 1), null, null],
  ]);
  assert.equal(windows[3].known_until_offset_ns, NS);
});

test("checkpoint comparison pairs equal known onsets and leaves unsupported checkpoints unscored", () => {
  const reference = report([event("reference-bike", 5)], [range(0, 8), range(10, 26)]);
  const candidate = report([event("candidate-car", 5, "car"), event("candidate-bike", 5)], [range(2, 13), range(16, 26)], cycles.slice(1, -1));
  const comparison = compareGreenDischarge(reference, candidate, [0, NS, 3 * NS, 4 * NS, 5 * NS]);
  assert.deepEqual(comparison.cycles.map(row => [row.green_start_ns / NS, row.reference_coverage, row.candidate_coverage]), [
    [0, "complete", "missing"], [4, "complete", "complete"], [10, "complete", "partial"],
    [16, "complete", "complete"], [22, "complete", "missing"],
  ]);
  const [atStart, atTie, atThree, atEnd, afterEnd] = comparison.cycles[1].checkpoints;
  assert.deepEqual(atStart.reference_count, count(0, 0));
  assert.deepEqual(atTie.difference, count(1, 0));
  assert.deepEqual(atThree.reference_count, count(0, 1));
  assert.deepEqual(atEnd.candidate_count, count(1, 1));
  assert.equal(afterEnd.difference, null);
  assert.equal(comparison.cycles[2].checkpoints[2].candidate_count, null);
  assert.equal(comparison.cycles[0].checkpoints[0].reference_count, null);
  assert.deepEqual(comparison.checkpoints[1], { elapsed_ns: NS, paired_cycles: 3,
    mean_signed_difference: { total: 1 / 3, car: 1 / 3, motorcycle: 0, other: 0 },
    mean_absolute_difference: { total: 1 / 3, car: 1 / 3, motorcycle: 0, other: 0 } });
});

test("the shared AMIT observer emits the metric only with declared crossing coverage", () => {
  const settings = { stop: { line_m: [[0, 1, 0], [0, -1, 0]], direction_xy: [1, 0] }, signalIntervals: cycles, stepNs: NS };
  const records = [event("car", 5, "car"), event("bike", 5), event("red", 6, "car", "stop", "red"),
    event("other-line", 6, "car", "count")];
  const regular = createAmitDischargeObserver(settings).result(records);
  const { cumulative_vehicle_discharge, ...otherwiseUnchanged } = createAmitDischargeObserver({
    ...settings, cumulativeDischargeCoverage: [range(2, 20)],
  }).result(records);
  assert.deepEqual(otherwiseUnchanged, regular);
  assert.equal(Object.hasOwn(regular, "cumulative_vehicle_discharge"), false);
  assert.deepEqual(cumulative_vehicle_discharge.windows[1].final_count, count(1, 1));
});
