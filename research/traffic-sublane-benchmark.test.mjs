import assert from "node:assert/strict";
import test from "node:test";

import { compileLaneFiltering } from "./corridor-filtering.mjs";
import { compileSeamFiltering } from "./corridor-seam-filtering.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { createSublaneMonitor, junction } from "./traffic-sublane-benchmark.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";

test("rejects a seam crossed by an unmodeled road on the same level", () => {
  const lane = (id, centerline_m) => ({ id, width_m: 3.2, allowed_types: ["car", "motorcycle"], centerline_m, successors: [] });
  const source = { ...lane("source", [[0, 0, 0], [100, 0, 0]]),
    filtering: { side: "left", width_m: 3.2, start_s_m: 8, end_s_m: 92, seam_lane_id: "target" } };
  const target = lane("target", [[0, 3.2, 0], [100, 3.2, 0]]);
  const compile = elevation => {
    const map = { lanes: [source, target, lane("crossing", [[50, -10, elevation], [50, 10, elevation]])], movements: [] };
    return compileSeamFiltering(map, compileLaneFiltering(map), compileRoutes(map));
  };
  assert.throws(() => compile(0), /Motorcycle seam source intersects lane crossing/);
  assert.equal(compile(6).zones.size, 1);
});

test("a rider straddles the marking through a wide enough gap and returns to the source lane", () => {
  const result = junction({ width: 3.2, speed: 1.2, stagger: 0 }, 0.1, "seam");
  assert(result.straddling_s > 0);
  assert(result.seam_passes.length > 0);
  assert(result.minimum_projected_seam_clearance_m >= 0.15);
  assert.equal(result.lane_id_changes, 0);
  assert.equal(Object.keys(result.completed).length, 7);
});

test("a narrow gap keeps the motorcycle inside its own lane", () => {
  // Cars centred in two lanes leave lane width − car width between them across the seam: 0.95 m (the original 2.8 m lanes
  // with the 1.85 m car), too narrow for the rider.
  const result = junction({ width: corridorVehicleFootprint("car").width_m + 0.95, speed: 1.2, stagger: 0 }, 0.1, "seam");
  assert.equal(result.straddling_s, 0);
  assert.deepEqual(result.seam_decisions, []);
});

test("a wider rolling vehicle triggers a protected retreat from the seam", () => {
  for (const step of [0.05, 0.1, 0.2]) {
    const result = junction({ width: 3.2, speed: 1.7, stagger: 0, pinch: true }, step, "seam");
    const retreat = result.seam_decisions.find(event => event.type === "seam_filter_retreat" && event.reason === "pinched");
    assert(retreat && result.seam_decisions.some(event => event.type === "filter_end" && event.tick > retreat.tick));
    assert.equal(result.safety_brakes, 0);
    assert.equal(result.footprint.swept_actors.overlapping_intervals, 0);
    assert.equal(result.footprint.swept_actors.inconclusive_intervals, 0);
    assert(result.minimum_projected_seam_clearance_m >= 0.15);
    assert.equal(Object.keys(result.completed).length, 7);
  }
});

test("the rider backs out of the seam when a wider vehicle closes from behind", () => {
  for (const step of [0.05, 0.1, 0.2]) {
    const result = junction({ width: 3.2, speed: 1.2, stagger: 0, rearPinch: 8 }, step, "seam");
    const retreat = result.seam_decisions.find(event => event.type === "seam_filter_retreat" && event.reason === "pinched");
    assert(retreat && retreat.tick > result.first_by_agent["rear-truck"][0]);
    assert(result.seam_decisions.some(event => event.type === "seam_filter_clear" && event.tick > retreat.tick));
    assert.equal(result.safety_brakes, 0);
    assert.equal(result.footprint.swept_actors.overlapping_intervals, 0);
    assert.equal(result.footprint.swept_actors.inconclusive_intervals, 0);
    assert.equal(Object.keys(result.completed).length, 8);
  }
});

test("the forecasted cap can open a return gap behind a moving car", () => {
  const spec = { width: 3.2, speed: 1.7, stagger: 4, pinch: true, carSpacing: 12, returnStudy: true };
  const clearDelay = result => {
    const retreat = result.seam_decisions.find(event => event.reason === "pinched");
    const clear = result.seam_decisions.find(event => event.type === "seam_filter_clear");
    assert(retreat && clear);
    return (clear.tick - retreat.tick) * 0.1;
  };
  const baseline = junction(spec, 0.1, "seam");
  const paced = junction(spec, 0.1, "seam", "gap");
  assert(paced.capped_steps > 0);
  assert(clearDelay(paced) < clearDelay(baseline) - 10);
  assert.equal(paced.completed.rider, baseline.completed.rider);
  assert.equal(paced.safety_brakes, 0);
  assert.equal(paced.footprint.swept_actors.overlapping_intervals, 0);
  assert.equal(paced.footprint.swept_actors.inconclusive_intervals, 0);
  assert.equal(Object.keys(paced.completed).length, 7);
});

test("touching a marking, straddling both queues and moving the whole body across are distinct", () => {
  const monitor = createSublaneMonitor({ width: 3.2 }, 0.1);
  const pose = (id, type, lane_id, y, width_m, length_m) => ({ id, type, lane_id, width_m, length_m,
    position_m: [30, y, 0], velocity_mps: [1, 0, 0], yaw_rad: 0, valid: true });
  const cars = [pose("right", "car", "0", -1.6, 1.85, 4.5), pose("left", "car", "1", 1.6, 1.85, 4.5)];
  const ride = (tick, y, lane) => monitor.stepFrame({ tick, time_ns: tick * 100_000_000,
    agents: [...cars, pose("rider", "motorcycle", lane, y, 0.7, 1.9)] });
  ride(1, -0.35, "0");
  assert.equal(monitor.result().straddling_s, 0);
  ride(2, 0.1, "1");
  let result = monitor.result();
  assert.equal(result.between_queues_s, 0.1);
  assert.equal(result.lane_id_changes, 1);
  assert.equal(result.full_body_lane_transfers, 0);
  ride(3, 0.4, "1");
  result = monitor.result();
  assert.equal(result.full_body_lane_transfers, 1);
  assert(Math.abs(result.minimum_projected_seam_clearance_m - 0.225) < 1e-8);
});

test("simultaneous riders keep separate counts for crossing and returning", () => {
  const monitor = createSublaneMonitor({ width: 3.2 }, 0.1);
  const bike = (id, x, y) => ({ id, type: "motorcycle", valid: true, lane_id: "0",
    position_m: [x, y, 0], velocity_mps: [2, 0, 0], yaw_rad: 0, ...corridorVehicleFootprint("motorcycle") });
  monitor.stepFrame({ tick: 1, time_ns: 100_000_000, agents: [bike("rider", 30, 0), bike("rider-2", 10, -1.6)] });
  monitor.stepFrame({ tick: 2, time_ns: 200_000_000, agents: [bike("rider", 30.2, -1.6), bike("rider-2", 10.2, 0)] });
  const { riders } = monitor.result();
  assert.equal(riders.rider.straddling_s, 0.1);
  assert.equal(riders["rider-2"].straddling_s, 0.1);
  assert.equal(riders.rider.last_straddle_tick, 1);
  assert.equal(riders["rider-2"].last_straddle_tick, 2);
});

test("riders from both stop-and-go queues can share a seam and return without overlap", () => {
  for (const step of [0.05, 0.1, 0.2]) {
    const result = junction({ width: 3.2, speed: 1.2, stagger: 0, stopGo: { riders: 3, phase_s: 2 } }, step, "shared");
    const stops = Object.values(result.lead_stops);
    for (const stop of stops) {
      assert(stop.stopped_tick >= stop.start_tick && stop.stopped_tick < stop.release_tick);
      assert(stop.restarted_tick >= stop.release_tick);
    }
    assert(result.riders.rider.seam_events.some(({ tick }) => stops.some(stop => tick >= stop.stopped_tick && tick < stop.restarted_tick)));
    for (const id of ["rider", "rider-2", "rider-3"]) {
      assert(result.riders[id].seam_passes.length > 0, id);
      assert(result.seam_decisions.some(event => event.agent_id === id && event.type === "seam_filter_clear"), id);
      assert.equal(result.riders[id].full_body_lane_transfers, 0);
    }
    assert.equal(Object.keys(result.completed).length, 9);
    assert.equal(result.safety_brakes, 0);
    assert.equal(result.footprint.swept_actors.overlapping_intervals, 0);
    assert.equal(result.footprint.swept_actors.inconclusive_intervals, 0);
  }
});
