import assert from "node:assert/strict";
import test from "node:test";

import { amitSourceDischargeBody, createAmitDischargeObserver } from "./amit-discharge-observer.mjs";

const NS = 1e9;
const line = { id: "stopline:A", line_m: [[0, 3, 0], [0, -3, 0]], direction_xy: [1, 0] };
const green = [{ tick: 0, until_tick: 50, state: "green" }];
const crossing = (agent_id, seconds, line_fraction, type = "motorcycle", signal_state = "green") =>
  ({ line_id: "stop", agent_id, type, time_ns: seconds * NS, line_fraction, signal_state });

function bike(id, x, y) {
  return { id, type: "motorcycle", valid: true, position_m: [x, y, 0], yaw_rad: 0, length_m: 2, width_m: 0.6 };
}

test("short crossings across bands require a same-frame witness to count side-by-side discharge", () => {
  const observer = createAmitDischargeObserver({ stop: line, signalIntervals: green, stepNs: NS / 10,
    stopBreaks: [0.1, 0.5, 0.9] });
  observer.observe({ tick: 10, time_ns: NS, agents: [bike("a", -1.4, 1), bike("b", -1.6, -1)] });
  observer.observe({ tick: 24, time_ns: 2.4 * NS, agents: [bike("b", -3.5, -1), bike("c", -5.7, -1)] });
  observer.observe({ tick: 42, time_ns: 4.2 * NS, agents: [bike("c", -1.2, -1), bike("d", -1.1, -2.8)] });
  const result = observer.result([
    crossing("a", 2, 0.3),
    crossing("b", 2.4, 0.7),
    crossing("c", 4, 0.7),
    crossing("d", 4.3, 0.98),
  ]);
  assert.equal(result.pairs, 3);
  assert.equal(result.by_band.different_band.body_evidence.side_by_side, 1);
  assert.equal(result.by_band.same_band.body_evidence.inline_only, 1);
  assert.equal(result.by_band.outside_band.body_evidence.no_common_snapshot, 1);
  assert.deepEqual(result.near_simultaneous, [
    { maximum_gap_s: 0.5, pairs: 2, fraction: 2 / 3, side_by_side_pairs: 1 },
    { maximum_gap_s: 1, pairs: 2, fraction: 2 / 3, side_by_side_pairs: 1 },
  ]);
});

test("cars interrupt adjacent motorcycle stops, and simultaneous and split-green passages remain explicit", () => {
  const observer = createAmitDischargeObserver({ stop: line, stepNs: NS, signalIntervals: [
    { tick: 0, until_tick: 2, state: "green" }, { tick: 2, until_tick: 4, state: "green" },
    { tick: 4, until_tick: 5, state: "red" }, { tick: 5, until_tick: 7, state: "green" },
  ] });
  const result = observer.result([
    crossing("a", 1), crossing("car", 1.1, undefined, "car"), crossing("b", 1.9), crossing("c", 2.1),
    crossing("d", 3), crossing("e", 3), crossing("f", 3), crossing("g", 3.8), crossing("h", 5.2),
  ]);
  assert.equal(result.pairs, 4);
  assert.equal(result.exactly_simultaneous_pairs, 3);
  assert.equal(result.skipped_ambiguous_adjacent_groups, 2);
  assert.equal(result.by_band.unknown_band.pairs, 4);
  assert.equal(result.body_evidence.no_common_snapshot, 4);
});

test("raw-front geometry reflects source Y and compares the same physical bands with reversed endpoints", () => {
  const first = { id: "a", type: "motorcycle", valid: true, position_m: [-20, -20, 0], width_m: 0.6,
    source_front_xy_m: [-0.2, -1], source_rear_xy_m: [-2.2, -1] };
  const second = { ...first, id: "b", source_front_xy_m: [-0.4, 1], source_rear_xy_m: [-2.4, 1] };
  assert.deepEqual(amitSourceDischargeBody(first), { front: [-0.2, 1], rear: [-2.2, 1], width_m: 0.6, z_m: 0 });
  const observer = createAmitDischargeObserver({ stop: { ...line, line_m: line.line_m.toReversed() }, signalIntervals: green,
    stepNs: NS / 10, stopBreaks: [0, 0.65, 1], body: amitSourceDischargeBody });
  observer.observe({ tick: 10, time_ns: NS, agents: [first, second] });
  const result = observer.result([crossing("a", 1.2, 2 / 3), crossing("b", 1.4, 1 / 3)]);
  assert.equal(result.by_band.different_band.body_evidence.side_by_side, 1);
});

test("green age uses the earlier crossing and includes exact lower boundaries and tied pairs", () => {
  const observer = createAmitDischargeObserver({ stop: line, stepNs: NS, signalIntervals: [
    { tick: 0, until_tick: 2, state: "green" },
    { tick: 2, until_tick: 4, state: "red" },
    { tick: 4, until_tick: 9, state: "green" },
    { tick: 9, until_tick: 20, state: "green" },
    { tick: 20, until_tick: 21, state: "yellow" },
    { tick: 21, until_tick: 29, state: "green" },
    { tick: 30, until_tick: 36, state: "green" },
    { tick: 36, until_tick: 37, state: "red" },
    { tick: 37, until_tick: 40, state: "green" },
  ] });
  const result = observer.result([
    crossing("before-a", 0.2), crossing("before-b", 0.7),
    crossing("early-a", 4), crossing("early-b", 4.5), crossing("separator-a", 6.9, 0.4, "car"),
    crossing("middle-a", 7), crossing("middle-b", 7), crossing("separator-b", 10, 0.4, "car"),
    crossing("late-a", 12), crossing("late-b", 12.5), crossing("late-c", 18),
    crossing("boundary-a", 23.75), crossing("boundary-b", 24.25), crossing("after-a", 30.25), crossing("after-b", 31),
  ]);

  const summary = ({ pairs, exactly_simultaneous_pairs, near_simultaneous }) =>
    [pairs, exactly_simultaneous_pairs, near_simultaneous.pairs, near_simultaneous.fraction];
  assert.deepEqual(result.by_green_age.bins.map(({ start_s, end_s, ...row }) => [start_s, end_s, ...summary(row)]), [
    [0, 3, 2, 0, 2, 1],
    [3, 8, 1, 1, 1, 1],
    [8, null, 2, 0, 1, 0.5],
  ]);
  assert.deepEqual(summary(result.by_green_age.unknown_onset), [2, 0, 1, 0.5]);
  assert.equal(result.pairs, 7);
  assert.equal(result.exactly_simultaneous_pairs, 1);
  assert.equal(result.near_simultaneous[0].pairs, 5);
  const { offset_p90_s, ...first } = result.first_motorcycle_passage_by_green;
  assert.deepEqual(first, { known_onset_windows: 3, known_onset_windows_with_passage: 2,
    unknown_onset_windows: 2, unknown_onset_windows_with_passage: 2, offset_p50_s: 1.375 });
  assert(Math.abs(offset_p90_s - 2.475) < 1e-12);
});

test("captures first clear motorcycle passages at matching known green onsets with nulls for unserved windows", () => {
  const observer = createAmitDischargeObserver({ stop: line, stepNs: NS, captureGreenWindows: true, signalIntervals: [
    { tick: 0, until_tick: 2, state: "green" }, { tick: 2, until_tick: 4, state: "red" },
    { tick: 4, until_tick: 8, state: "green" }, { tick: 8, until_tick: 9, state: "yellow" },
    { tick: 9, until_tick: 12, state: "green" }, { tick: 15, until_tick: 20, state: "green" },
  ] });
  const result = observer.result([crossing("early", 1.2), crossing("car-a", 4, 0.3, "car"),
    crossing("a", 4.75), crossing("b", 4.75), crossing("c", 5.2), crossing("car-b", 9.3, 0.3, "car")]);
  assert.deepEqual(result.first_motorcycle_passage_by_green.windows, [
    { green_start_ns: 4 * NS, first_passage_offset_s: 0.75 }, { green_start_ns: 9 * NS, first_passage_offset_s: null },
  ]);
});
