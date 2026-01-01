import assert from "node:assert/strict";
import test from "node:test";

import { createRampQueueObserver } from "./ramp-queue-observer.mjs";

const map = {
  lanes: [
    { id: "outer", centerline_m: [[0, 0, 0], [100, 0, 0]], successors: ["ramp"] },
    { id: "ramp", centerline_m: [[105, 0, 0], [130, 0, 0]], successors: [] },
  ],
  movements: [{ id: "fork", incoming_lane_id: "outer", outgoing_lane_id: "ramp", path_m: [[100, 0, 0], [105, 0, 0]] }],
};
const config = { lane_ids: ["outer", "ramp"], max_gap_m: 4, max_speed_mps: 2, step_ns: 100_000_000 };
const car = (id, section, s_m, speed = 0) => ({ id, ...section, s_m, valid: true, type: "car", length_m: 5, velocity_mps: [speed, 0, 0] });
const ramp = { lane_id: "ramp" }, outer = { lane_id: "outer" };
const queue = [car("a", ramp, 22.5), car("b", ramp, 16.5), car("c", ramp, 10.5), car("d", ramp, 4.5),
  car("e", { movement_id: "fork" }, 3.5), car("f", outer, 97.5), car("g", outer, 80)];

test("traces a queue from the stop line across a connector and excludes detached or moving traffic", () => {
  const observer = createRampQueueObserver(map, config);
  const first = observer.step({ tick: 0, agents: [...queue].reverse() });
  assert.equal(first.queued_vehicles, 6);
  assert.equal(first.queue_length_m, 35);
  assert.equal(first.mainline_extent_m, 5);
  const second = observer.step({ tick: 1, agents: queue.map(row => row.id === "e" ? { ...row, velocity_mps: [3, 0, 0] } : row) });
  assert.equal(second.queued_vehicles, 4);
  assert.equal(second.mainline_extent_m, 0);
  assert.equal(observer.step({ tick: 2, agents: queue.slice(1) }).queued_vehicles, 0);
});

test("missing ticks and incomplete coverage censor episodes without counting them as clear", () => {
  const observer = createRampQueueObserver(map, config);
  for (const [tick, agents, coverage_complete] of [
    [10, []], [11, queue], [12, queue], [14, queue], [15, [], false], [16, queue], [17, []],
  ]) observer.step({ tick, agents, coverage_complete });
  const result = observer.result();
  assert.deepEqual([result.usable_ticks, result.unknown_ticks, result.spillback_ticks], [6, 2, 4]);
  assert.deepEqual(result.episodes.map(row => [row.start_tick, row.end_tick_exclusive, row.left_censored, row.right_censored]),
    [[11, 13, false, true], [14, 15, true, true], [16, 17, true, false]]);
  assert(result.episodes.every(row => row.peak_mainline_extent_m === 5 && row.peak_queue_vehicles === 6));
  assert.equal(result.spillback_share_of_usable_ticks, 4 / 6);
});

test("groups brief confirmed breaks in a single queue event while keeping raw occupancy and unknown gaps", () => {
  const observer = createRampQueueObserver(map, { ...config, bridge_gap_ticks: 1 });
  for (const [tick, agents] of [[0, []], [1, queue], [2, []], [3, queue], [5, queue], [6, []]]) {
    observer.step({ tick, agents });
  }
  const result = observer.result();
  assert.equal(result.episodes.length, 3);
  assert.equal(result.spillback_ticks, 3);
  assert.deepEqual(result.events.map(row =>
    [row.start_tick, row.end_tick_exclusive, row.active_ticks, row.left_censored, row.right_censored]),
  [[1, 4, 2, false, true], [5, 6, 1, true, false]]);
});

test("reports when a queue extends to the upstream boundary of the measured path", () => {
  const observer = createRampQueueObserver(map, { ...config, max_gap_m: 140 });
  assert.equal(observer.step({ tick: 0, agents: [car("tail", outer, 1)] }).upstream_censored, true);
  assert.equal(observer.result().events[0].upstream_censored, true);
});
