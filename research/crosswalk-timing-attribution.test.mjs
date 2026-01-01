import assert from "node:assert/strict";
import test from "node:test";

import { compareCrosswalkTiming, compareCrosswalkVehicleEntryAlignment, compareCrosswalkVehicleTraversal } from "./crosswalk-timing-attribution.mjs";

const NS = 1e9;
const geometry = { path_m: [[0, 0, 0], [10, 0, 0]], width_m: 3 };

function snapshot(tick, pedestrianX, vehicleX, time_ns = tick * NS) {
  return { tick, time_ns, agents: [
    { id: "walker", type: "pedestrian", valid: true, position_m: [pedestrianX, 0, 0], length_m: 0.5, width_m: 0.5, yaw_rad: 0 },
    { id: "car", type: "car", valid: true, position_m: [vehicleX, 0, 0], length_m: 4.5, width_m: 1.8, yaw_rad: 0 },
  ] };
}

test("entry alignment preserves simulated dwell and excludes vehicles with missing occupancy frames", () => {
  function trace(carTicks, gapTicks) {
    return Array.from({ length: 8 }, (_, tick) => {
      const frame = snapshot(tick, [2, 3, 4].includes(tick) ? 4 : 12, carTicks.includes(tick) ? 5 : 12);
      if (gapTicks.includes(tick)) frame.agents.push({ ...frame.agents[1], id: "gap", position_m: [5, 0, 0] });
      return frame;
    });
  }
  const observed = trace([2, 3], [2, 4]);
  const simulated = trace([4, 5, 6], [3, 4, 5]);
  const result = compareCrosswalkVehicleEntryAlignment({ geometry, observed, simulated });
  assert.equal(result.matched_vehicles, 1);
  assert.deepEqual(result.paired_center_dwell_s, { field_mean: 2, simulated_mean: 3, bias: 1, mae: 1 });
  assert.equal(result.field.shared_frames, 2);
  assert.equal(result.observed_pedestrians_simulated_vehicles.shared_frames, 1);
  assert.equal(result.observed_pedestrians_aligned_vehicles.shared_frames, 3);
  assert.equal(result.observed_pedestrians_aligned_vehicles.frames_with_vehicle, 3);
});

test("traversal clips the boundary segments and requires visible entry and exit poses", () => {
  function trace(points) {
    return points.map((x, tick) => {
      const frame = snapshot(tick, 12, x);
      if (x >= 0 && x <= 10) frame.agents.push({ ...frame.agents[1], id: "truncated" });
      return frame;
    });
  }
  const result = compareCrosswalkVehicleTraversal({ geometry, observed: trace([-5, 5, 15, 25]),
    simulated: trace([-2.5, 2.5, 7.5, 12.5]), groupBy: () => "through" });
  assert.equal(result.matched_vehicles, 1);
  assert.equal(result.by_group.through.matched_vehicles, 1);
  assert.ok(Math.abs(result.dwell_s.field_mean - 1) < 1e-6);
  assert.ok(Math.abs(result.dwell_s.simulated_mean - 2) < 1e-6);
  assert.ok(Math.abs(result.path_m.field_mean - 10) < 1e-6);
  assert.ok(Math.abs(result.path_m.simulated_mean - 10) < 1e-6);
  assert.equal(result.mean_speed_mps.bias, -5);
});

test("the two diagnostic hybrids substitute only the documented role", () => {
  const observed = [snapshot(0, 2, 12), snapshot(1, 12, 4), snapshot(2, 2, 3), snapshot(3, 12, 13)];
  const simulated = [snapshot(0, 12, 3), snapshot(1, 8, 13), snapshot(2, 12, 13), snapshot(3, 1, 8)];
  const input = { geometry, observed, simulated };
  const original = structuredClone(input);
  const result = compareCrosswalkTiming(input);
  const metrics = ({ shared_frames, near_frames, body_overlap_frames, distinct_pairs }) =>
    [shared_frames, near_frames, body_overlap_frames, distinct_pairs];

  assert.deepEqual(metrics(result.field), [1, 1, 1, 1]);
  assert.deepEqual(metrics(result.simulated_pedestrians), [1, 0, 0, 1]);
  assert.deepEqual(metrics(result.simulated_vehicles), [1, 1, 1, 1]);
  assert.deepEqual(metrics(result.simulated), [1, 0, 0, 1]);
  assert.equal(result.trace.compared_frames, 4);
  assert.equal(result.trace.common_frames, 4);
  assert.deepEqual(input, original);
});

test("only requested common ticks contribute and omitted observations stay uncovered", () => {
  const observed = [snapshot(0, 2, 13), snapshot(1, 2, 3), snapshot(4, 12, 2), snapshot(5, 2, 3)];
  const simulated = [snapshot(0, 12, 2), snapshot(2, 2, 3), snapshot(4, 2, 13), snapshot(5, 2, 3)];
  const result = compareCrosswalkTiming({ geometry, observed, simulated, fieldTicks: new Set([0, 4, 7]) });
  assert.deepEqual(result.trace, {
    observed_frames: 4, simulated_frames: 4, common_frames: 3, compared_frames: 2,
    observed_only_frames: 1, simulated_only_frames: 1, excluded_common_frames: 1,
    requested_field_ticks: 3, requested_ticks_without_common_frames: 1,
    first_compared_tick: 0, last_compared_tick: 4,
  });
  assert.equal(result.simulated_vehicles.shared_frames, 1);
  assert.equal(result.simulated_pedestrians.shared_frames, 1);
  assert.equal(result.field.shared_frames, 0);
  assert.equal(result.simulated.shared_frames, 0);
  assert.equal(result.field.missing_ticks, 3);
  assert.equal(result.field.consecutive_observed_s, 0);
});

test("duplicate ticks, contradictory clocks and invalid tick restrictions are rejected", () => {
  const frame = snapshot(1, 2, 3);
  assert.throws(() => compareCrosswalkTiming({ geometry, observed: [frame, frame], simulated: [frame] }), /increasing.*ticks/i);
  assert.throws(() => compareCrosswalkTiming({ geometry, observed: [frame], simulated: [snapshot(1, 2, 3, NS + 1)] }), /clock.*tick 1/i);
  assert.throws(() => compareCrosswalkTiming({ geometry, observed: [frame], simulated: [frame], fieldTicks: new Set([-1]) }),
    /fieldTicks/i);
  const result = compareCrosswalkTiming({ geometry, observed: [frame], simulated: [snapshot(2, 2, 3)] });
  assert.equal(result.trace.compared_frames, 0);
  assert.equal(result.field.frames_observed, 0);
  assert.equal(result.simulated.frames_observed, 0);
  assert.equal(result.trace.first_compared_tick, null);
});
