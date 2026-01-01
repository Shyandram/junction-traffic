import assert from "node:assert/strict";
import test from "node:test";

import { createCrosswalkPassageObserver } from "./crosswalk-passage-observer.mjs";

const NS = 1e9;
const crossing = { path_m: [[0, 0, 0], [10, 0, 0]], width_m: 4 };

function pedestrian(id, x, y = 0, overrides = {}) {
  return { id, type: "pedestrian", valid: true, position_m: [x, y, 0], length_m: 0.6,
    width_m: 0.5, yaw_rad: 0, ...overrides };
}

function observe(observer, frames) {
  frames.forEach((agents, tick) => observer.observe({ tick, time_ns: tick * NS, agents }));
}

test("pairs interpolated center gates in both directions and measures overlapping body occupancy", () => {
  const observer = createCrosswalkPassageObserver(crossing);
  observe(observer, [
    [pedestrian("east", -0.2, 0), pedestrian("west", 10.5, 0.5)],
    [pedestrian("east", 1, 0), pedestrian("west", 9, 0.5), pedestrian("partial", 4, 2.2)],
    [pedestrian("east", 7, 0), pedestrian("west", 5, 0.5)],
    [pedestrian("east", 13, 0), pedestrian("west", 1, 0.5)],
    [pedestrian("west", -3, 0.5)],
  ]);
  const report = observer.result();
  assert.equal(report.duration_s, 4);
  assert.equal(report.overall.entries, 2);
  assert.equal(report.overall.exits, 2);
  assert.equal(report.overall.completed, 2);
  assert.equal(report.overall.censored, 0);
  assert.equal(report.overall.entries_per_minute, 30);
  assert.equal(report.by_direction.a_to_b.completed, 1);
  assert.equal(report.by_direction.b_to_a.completed, 1);
  assert.deepEqual(report.entries.map(({ agent_id, time_ns, direction }) => [agent_id, time_ns, direction]),
    [["east", 166666667, "a_to_b"], ["west", 333333333, "b_to_a"]]);
  assert.deepEqual(report.pairs.map(({ agent_id, exit_time_ns }) => [agent_id, exit_time_ns]),
    [["east", 2.5 * NS], ["west", 3.25 * NS]]);
  assert(Math.abs(report.pairs[0].mean_speed_mps - 30 / 7) < 1e-8);
  assert(Math.abs(report.overall.duration_p50_s - 2.625) < 1e-8);
  assert(Math.abs(report.overall.duration_p90_s - 2.858333333) < 1e-8);
  assert.equal(report.occupancy.peak_partial_or_full, 3);
  assert.equal(report.occupancy.peak_fully_inside, 2);
  assert.equal(report.occupancy.occupied_frames, 4);
  assert.equal(report.occupancy.mixed_direction_frames, 2);
  assert.equal(report.occupancy.p95_partial_or_full, 3);
});

test("separates interrupted tracks and reports progress and exit-only coverage", () => {
  const observer = createCrosswalkPassageObserver(crossing);
  observe(observer, [
    [pedestrian("same_id", -1), pedestrian("partial", -1, 1)],
    [pedestrian("same_id", 2), pedestrian("partial", 3, 1)],
    [pedestrian("partial", 7, 1)],
    [pedestrian("same_id", 9), pedestrian("partial", 7, 3)],
    [pedestrian("same_id", 11)],
  ]);
  const report = observer.result();
  assert.equal(report.overall.completed, 0);
  assert.equal(report.overall.censored, 2);
  assert.equal(report.overall.exit_without_earlier_entry, 1);
  assert.equal(report.overall.duration_p50_s, null);
  assert.deepEqual(Object.fromEntries(report.censored.map(row => [row.agent_id, row.max_progress_fraction])),
    { same_id: 0.2, partial: 0.7 });
});

test("finite gates and same-height footprint checks exclude exterior, elevated and filtered tracks", () => {
  const observer = createCrosswalkPassageObserver({ ...crossing, include: agent => agent.id !== "ignored" });
  observe(observer, [
    [pedestrian("outside", -1, 3), pedestrian("ignored", -1), pedestrian("high", -1, 0, { position_m: [-1, 0, 3] })],
    [pedestrian("outside", 6, 3), pedestrian("ignored", 6), pedestrian("high", 6, 0, { position_m: [6, 0, 3] }),
      pedestrian("no-shape", 6, 1, { yaw_rad: undefined }), pedestrian("car", 5, 0, { type: "car" })],
    [pedestrian("outside", 11, 3), pedestrian("ignored", 11), pedestrian("high", 11, 0, { position_m: [11, 0, 3] })],
  ]);
  const report = observer.result();
  assert.equal(report.overall.entries, 0);
  assert.equal(report.overall.exits, 0);
  assert.equal(report.occupancy.peak_partial_or_full, 0);
  assert.equal(report.occupancy.peak_center_inside, 1);
  assert.equal(report.occupancy.center_inside_samples_without_body, 1);
});

test("stopping exactly at the exit becomes a complete passage after a consecutive beyond-gate sample", () => {
  const observer = createCrosswalkPassageObserver(crossing);
  observe(observer, [[pedestrian("at-gate", 0)], [pedestrian("at-gate", 5)], [pedestrian("at-gate", 10)]]);
  const waiting = observer.result();
  assert.equal(waiting.overall.censored, 1);
  assert.equal(waiting.censored[0].max_progress_fraction, 1);
  observer.observe({ tick: 3, time_ns: 3 * NS, agents: [pedestrian("at-gate", 11)] });
  const crossed = observer.result();
  assert.equal(crossed.overall.completed, 1);
  assert.equal(crossed.pairs[0].entry_time_ns, 0);
  assert.equal(crossed.pairs[0].exit_time_ns, 2 * NS);
  assert.equal(crossed.pairs[0].mean_speed_mps, 5);
});
