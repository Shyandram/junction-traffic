import assert from "node:assert/strict";
import test from "node:test";

import { compareAmitPassages, summarizeAmitPassages } from "./amit-holdout.mjs";

const step = 1e8;
const duration = 50;
const windows = { bin_s: 2 };

function crossing(line_id, agent_id, type, seconds) {
  const time_ns = Math.round(seconds * 1e9);
  return { line_id, agent_id, type, time_ns, tick: Math.ceil(time_ns / step), speed_mps: 5 };
}

const car = (line, id, seconds) => crossing(line, id, "car", seconds);
const motorcycle = (line, id, seconds) => crossing(line, id, "motorcycle", seconds);
const summarize = (records, options = windows) => summarizeAmitPassages(records, step, duration, options);

test("count windows keep empty bins, include the final sample and assign timings to the entry cohort", () => {
  const summary = summarize([
    car("exit", "a", 3.5), car("entry", "a", 0.5), car("stop", "a", 2),
    car("entry", "b", 1), car("stop", "b", 1.6), car("entry", "c", 4.3), car("exit", "c", 3),
    motorcycle("exit", "m", 5), motorcycle("entry", "m", 4.8), car("stop", "unpaired", 0.3),
  ]);
  assert.deepEqual(summary.windows.map(({ start_s, end_s }) => [start_s, end_s]), [[0, 2], [2, 4], [4, 5]]);
  assert.deepEqual(summary.windows.map(bin => bin.by_type.car.counts), [
    { entry: 2, stop: 2, exit: 0 }, { entry: 0, stop: 1, exit: 2 }, { entry: 1, stop: 0, exit: 0 },
  ]);
  assert.deepEqual(summary.windows.map(bin => bin.by_type.motorcycle.counts.exit), [0, 0, 1]);
  const { car: report } = summary.by_type;
  assert.deepEqual(report.counts, { entry: 3, stop: 3, exit: 2 });
  assert.deepEqual(report.target_without_earlier_entry, { stop: 1, exit: 1 });
  assert.deepEqual(report.entry_to_exit,
    { completed: 1, right_censored: 2, mean_s: 3, p50_s: 3, p90_s: 3 });
  assert.deepEqual(summary.windows[0].by_type.car.entry_to_exit,
    { completed: 1, right_censored: 1, mean_s: 3, p50_s: 3, p90_s: 3 });
  assert.deepEqual(summary.windows[1].by_type.car.entry_to_exit,
    { completed: 0, right_censored: 0, mean_s: null, p50_s: null, p90_s: null });
  assert.equal(report.entry_to_stop.completed, 2);
  assert.equal(report.entry_to_stop.right_censored, 1);
  assert(Math.abs(report.entry_to_stop.p50_s - 1.05) < 1e-10);
  assert(Math.abs(report.entry_to_stop.p90_s - 1.41) < 1e-10);
});

test("comparison distinguishes bin throughput drift, travel bias and exit censoring", () => {
  const field = summarize([car("entry", "a", 0.5), car("stop", "a", 1.5), car("exit", "a", 2.25)]);
  const delayed = summarize([car("entry", "a", 0.5), car("stop", "a", 2.1), car("exit", "a", 2.75)]);
  const unfinished = summarize([car("entry", "a", 0.5), car("stop", "a", 1.5)]);
  assert.equal(compareAmitPassages(field, field).score, 0);
  const timing = compareAmitPassages(field, delayed);
  assert.equal(timing.by_type.car.counts.stop.difference, 0);
  assert.equal(timing.windows[0].by_type.car.counts.stop.difference, -1);
  assert.equal(timing.windows[1].by_type.car.counts.stop.difference, 1);
  assert.equal(timing.by_type.car.entry_to_exit.mean_error_s, 0.5);
  assert(timing.score > 0);
  const missing = compareAmitPassages(field, unfinished);
  assert.equal(missing.by_type.car.entry_to_exit.mean_error_s, null);
  assert.equal(missing.by_type.car.entry_to_exit.sim_right_censored, 1);
  assert.equal(missing.by_type.car.entry_to_exit.completion_fraction_error, -1);
  assert(missing.score > timing.score);
  assert.deepEqual(JSON.parse(JSON.stringify(timing)), timing);
});

test("entry is exposure, unknown actor types are excluded, and the clock is enforced", () => {
  const field = summarize([crossing("entry", "ped", "pedestrian", 0.5)]);
  assert.equal(field.excluded_type_records, 1);
  assert.equal(compareAmitPassages(field, summarize([car("entry", "extra", 0.5)])).score, 0);
  assert.throws(() => summarize([car("entry", "a", 1), car("entry", "a", 2)]), /duplicate/i);
  assert.throws(() => summarize([car("exit", "a", 6)]), /observation/i);
  assert.throws(() => summarize([car("other", "a", 1)]), /line/i);
  assert.throws(() => compareAmitPassages(field, summarize([], { bin_s: 1 })), /window/i);
});
