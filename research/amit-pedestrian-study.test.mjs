import assert from "node:assert/strict";
import test from "node:test";

import { buildPedestrianDemand, comparePedestrianPassages } from "./amit-pedestrian-study.mjs";

test("estimates walking pace from the entry speed and keeps the fallback for missing speed", () => {
  const geometry = { path_m: [[0.4, 0, 0], [7.6, 0, 0]], width_m: 3,
    crosswalk_path_m: [[0, 0, 0], [8, 0, 0]], crosswalk_width_m: 2.4 };
  const recording = { manifest: { step_ns: 100_000_000, duration_ticks: 200 } };
  const pair = { id: "a", agent_id: "a", direction: "a_to_b", entry_time_ns: 2e9,
    exit_time_ns: 8e9, duration_s: 6, mean_speed_mps: 1.2 };
  const observed = { entries: [], censored: [], pairs: [
    { ...pair, entry_speed_mps: 2 }, { ...pair, id: "b", agent_id: "b" },
  ] };
  const options = { entry_speed_model: { intercept_mps: 0.5, slope: 0.5 } };
  assert.deepEqual(buildPedestrianDemand(recording, geometry, observed, options).case.requests.map(row => row.speed_mps), [1.5, 1.2]);
  observed.pairs[0].mean_speed_mps = 0.6;
  assert.equal(buildPedestrianDemand(recording, geometry, observed, options).case.requests[0].speed_mps, 1.5);
});

test("compares equal demands and recovers simultaneous crossings without artificial waiting", () => {
  const geometry = { path_m: [[1, 0, 0], [7, 0, 0]], width_m: 3, crosswalk_path_m: [[0, 0, 0], [8, 0, 0]],
    crosswalk_width_m: 2.4 };
  const recording = { manifest: { step_ns: 100_000_000, duration_ticks: 200, site_id: "test",
    coordinate_frame: { axes: "ENU" } } };
  const pass = (id, time, direction, speed) => ({ id, direction, entry_time_ns: time * 1e9,
    exit_time_ns: (time + 6 / speed) * 1e9, duration_s: 6 / speed, mean_speed_mps: speed });
  const observed = { pairs: [pass("a", 2, "a_to_b", 1), pass("b", 2, "b_to_a", 1), pass("outlier", 2, "b_to_a", 9)],
    entries: [{}, {}, {}, {}], censored: [{}] };
  const result = comparePedestrianPassages(recording, geometry, observed, { speed_mps: 1, columns: 2 });
  assert.equal(result.case.requests.length, 2);
  assert.equal(result.coverage.speed_excluded, 1);
  assert.equal(result.coverage.censored, 1);
  assert.equal(result.field.peak_concurrent, 2);
  assert.equal(result.serialized.peak_concurrent, 1);
  assert.equal(result.striped.peak_concurrent, 2);
  assert.equal(result.field.opposing_overlap_pairs_ge_0_5s, 1);
  assert.equal(result.striped.opposing_overlap_pairs_ge_0_5s, 1);
  assert.equal(result.striped.entry_mae_s, 0);
  assert(result.serialized.entry_mae_s > 0);
  assert.equal(result.striped.completed, 2);
  assert.equal(result.striped.body_overlap_frames, 0);
  assert.deepEqual(comparePedestrianPassages(recording, geometry, observed, { speed_mps: 1, columns: 2 }), result);
});
