import assert from "node:assert/strict";
import test from "node:test";

import { createParallelRiderObserver } from "./parallel-rider-observer.mjs";

const NS = 1e9;
const geometry = { path_m: [[0, 0, 0], [10, 0, 0]], width_m: 4, laneByAgent: agent => agent.lane };

function rider(id, x, y, overrides = {}) {
  return { id, type: "motorcycle", valid: true, position_m: [x, y, 0], yaw_rad: Math.PI / 2,
    length_m: 2, width_m: 0.5, lane: 0, ...overrides };
}

test("counts unique same-lane riders across ticks and separates projection and clearance failures", () => {
  const observer = createParallelRiderObserver(geometry);
  const observe = (tick, agents) => observer.observe({ tick, time_ns: tick * NS, agents });
  observe(0, [rider("a", 4, 0), rider("b", 4.6, 0.7), rider("other", 5, 0, { lane: 1 })]);
  observe(1, [rider("b", 4.7, 0.7), rider("a", 4, 0)]);
  observe(3, [rider("a", 4, 0, { lane: 1 }), rider("b", 4.7, 0.7, { lane: 1 })]);
  observe(4, [rider("a", 4, 0, { yaw_rad: 0 }), rider("b", 4.7, 0.7, { yaw_rad: 0 })]);
  observe(5, [rider("a", 4, 0), rider("b", 4.4, 0.7)]);

  const report = observer.result();
  assert.equal(report.frames_observed, 5);
  assert.equal(report.missing_ticks, 1);
  assert.equal(report.candidate_pair_frames, 5);
  assert.equal(report.parallel_frames, 3);
  assert.equal(report.parallel_pair_frames, 3);
  assert.equal(report.distinct_pairs, 1);
  assert.equal(report.exclusions.no_longitudinal_overlap_pair_frames, 1);
  assert.equal(report.exclusions.insufficient_lateral_gap_pair_frames, 1);
  assert.deepEqual(report.by_lane.map(({ lane_index, parallel_frames, distinct_pairs }) =>
    [lane_index, parallel_frames, distinct_pairs]), [[0, 2, 1], [1, 1, 1]]);
  const [pair] = report.pairs;
  assert.deepEqual(pair.rider_ids, ["a", "b"]);
  assert.deepEqual(pair.lane_indexes, [0, 1]);
  assert.equal(pair.first_tick, 0);
  assert.equal(pair.last_tick, 3);
  assert(Math.abs(pair.min_lateral_gap_m - 0.1) < 1e-12);
  assert(Math.abs(pair.max_longitudinal_overlap_m - 1.3) < 1e-12);
});

test("closed painted geometry, unassigned or malformed lanes, and missing body data have explicit denominators", () => {
  const observer = createParallelRiderObserver({ ...geometry, min_lateral_gap_m: 0.2 });
  observer.observe({ tick: 2, time_ns: 2 * NS, agents: [
    rider("edge-a", 0, 2), rider("edge-b", 0.65, 2),
    rider("outside", 3, 2.01), rider("high", 3, 0, { position_m: [3, 0, 0.51] }),
    rider("invalid", 3, 0, { valid: false }), rider("unassigned", 3, 0, { lane: undefined }),
    rider("bad-lane", 3, 0, { lane: NaN }), rider("missing-yaw", 3, 0, { yaw_rad: undefined }),
    rider("car", 3, 0, { type: "car" }),
  ] });
  const report = observer.result();
  assert.equal(report.motorcycle_samples, 8);
  assert.equal(report.eligible_motorcycle_samples, 2);
  assert.equal(report.parallel_pair_frames, 0);
  assert.deepEqual(report.exclusions, { invalid_pose_samples: 1, outside_rectangle_samples: 2,
    unassigned_lane_samples: 1, invalid_lane_samples: 1, invalid_footprint_samples: 1,
    no_longitudinal_overlap_pair_frames: 0, insufficient_lateral_gap_pair_frames: 1 });
  assert.throws(() => observer.observe({ tick: 2, time_ns: 3 * NS, agents: [] }), /increasing.*ticks/i);
});

test("a rotated crosswalk defines the vehicle axes independently of world X and Y", () => {
  const rotated = { ...geometry, path_m: [[0, 0, 0], [0, 10, 0]] };
  const observer = createParallelRiderObserver(rotated);
  observer.observe({ tick: 0, time_ns: 0, agents: [
    rider("east-a", 0, 4, { yaw_rad: 0 }), rider("east-b", 0.6, 4.7, { yaw_rad: 0 }),
  ] });
  assert.equal(observer.result().parallel_pair_frames, 1);
});

test("a shared tick contributes once even with multiple qualifying pairs in different lanes", () => {
  const observer = createParallelRiderObserver(geometry);
  observer.observe({ tick: 0, time_ns: 0, agents: [
    rider("a", 1, 0), rider("b", 1.75, 0), rider("c", 2.5, 0),
    rider("d", 7, 0, { lane: 1 }), rider("e", 7.75, 0, { lane: 1 }),
  ] });
  const report = observer.result();
  assert.equal(report.parallel_frames, 1);
  assert.equal(report.parallel_pair_frames, 4);
  assert.equal(report.distinct_pairs, 4);
  assert.deepEqual(report.by_lane.map(({ parallel_frames, parallel_pair_frames }) => [parallel_frames, parallel_pair_frames]),
    [[1, 3], [1, 1]]);
});
