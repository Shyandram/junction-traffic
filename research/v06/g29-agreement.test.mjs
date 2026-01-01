// v0.6 T13: the G29 measurer and bands on synthetic frames (no engine, no core). The report itself is report only (decision C3).
import assert from "node:assert/strict";
import test from "node:test";

import { BANDS, agree, createMeasurer, percentile, within } from "./g29-agreement.mjs";

const MAP = { lanes: [{ id: "a", centerline_m: [[0, 0, 0], [100, 0, 0]] }], stop_lines: [{ id: "s", lane_id: "a" }], signal_groups: [{ id: "g", stop_line_ids: ["s"] }] };
const car = (id, s, v, extra = {}) => ({ id, type: "car", valid: true, lane_id: "a", s_m: s, speed_mps: v, length_m: 4, ...extra });

test("v06 G29 percentile is nearest rank and the bands follow K-51 to K-55", () => {
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5), 5);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95), 10);
  assert.equal(percentile([], 0.5), null);
  assert.equal(within("completed", 100, 115), true);
  assert.equal(within("completed", 100, 116), false, "relative to the JS value");
  assert.equal(within("meanTravelS", 50, 60), true);
  assert.equal(within("meanTravelS", 50, 60.1), false);
  assert.equal(within("headwayP50", 2, 2.5), true);
  assert.equal(within("headwayP50", 2, 2.6), false, "absolute, in seconds");
  assert.equal(within("startupDelayS", 2, 3), true);
  assert.equal(within("startupDelayS", null, 3), null);
  assert.deepEqual(Object.keys(BANDS), ["completed", "meanTravelS", "headwayP5", "headwayP50", "headwayP95", "startupDelayS"]);
});

test("v06 G29 headway is the s_m gap over the follower speed, moving followers only, at whole seconds", () => {
  const measurer = createMeasurer(MAP);
  measurer.frame(1, { agents: [car("f", 10, 10), car("l", 30, 10), car("stopped", 50, 0), car("p", 60, 5, { type: "pedestrian" })], signals: {} });
  measurer.frame(1.5, { agents: [car("f", 10, 10), car("l", 12, 10)], signals: {} }); // not a whole second: ignored
  const result = measurer.result();
  assert.equal(result.samples.headways, 2, "f behind l and l behind the stopped car; the stopped car follows nobody and the pedestrian is no vehicle");
  assert.equal(result.headwayP50, 2);
});

test("v06 G29 start-up delay runs from green to the queue head moving, completions only count seen vehicles", () => {
  const measurer = createMeasurer(MAP);
  measurer.frame(10, { agents: [car("head", 98, 0), car("second", 90, 0)], signals: { g: { state: "red" } } });
  measurer.frame(10.1, { agents: [car("head", 98, 0), car("second", 90, 0)], signals: { g: { state: "green" } } });
  measurer.frame(11.1, { agents: [car("head", 98, 0.4), car("second", 90, 0)], signals: { g: { state: "green" } } });
  measurer.frame(12.1, { agents: [car("head", 99, 3), car("second", 90, 0)], signals: { g: { state: "green" } } });
  measurer.events(13, [{ type: "despawn", agent_id: "head" }, { type: "despawn", agent_id: "never-seen" }]);
  const result = measurer.result();
  assert.ok(Math.abs(result.startupDelayS - 2) < 1e-9, "head only, moving at 12.1 s after green at 10.1 s");
  assert.equal(result.completed, 1);
  assert.ok(Math.abs(result.meanTravelS - 3) < 1e-9, "from the first sampled frame (10 s)");
});

test("v06 agree lists a row per metric, leaves the start-up delay to the junction and skips a missing side", () => {
  const side = n => ({ completed: n, meanTravelS: 50, headwayP5: 1, headwayP50: 2, headwayP95: 5, startupDelayS: 2 });
  const measures = { js: { junction: { 1: side(100) }, narrow: { 1: side(10) } }, cpp: { junction: { 1: side(90) } } };
  const { rows } = agree({ scenarios: ["junction", "narrow"], seeds: [1], measures });
  assert.equal(rows.length, 6, "narrow has no cpp measure");
  assert.equal(rows.find(row => row.metric === "completed").within, true);
  const narrowOnly = agree({ scenarios: ["narrow"], seeds: [1], measures: { js: { narrow: { 1: side(10) } }, cpp: { narrow: { 1: side(10) } } } });
  assert.equal(narrowOnly.rows.some(row => row.metric === "startupDelayS"), false);
});
