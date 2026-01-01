import assert from "node:assert/strict";
import test from "node:test";

import { buildObservedVdSeries } from "./freeway-vd-study.mjs";
import { buildVdBoundaryDemand } from "./vd-boundary-demand.mjs";

const step_ns = 1e9;
const config = { start_at: "2025-03-17T08:00:00+08:00", timestamp_at: "start", minutes: 4,
  detectors: [{ id: "entry", role: "inlet", field_detector_id: "device", field_link_id: "south",
    lanes: [{ id: "outside", field_lane_id: 0 }, { id: "inside", field_lane_id: 1 }] }] };
const inventory = [{ id: "device", link_id: "south" }];
const outside = { detector_id: "entry", lane_id: "outside", start_lane_id: "entry-outside", end_lane_id: "exit" };
const inside = { detector_id: "entry", lane_id: "inside", start_lane_id: "entry-inside", end_lane_id: "exit" };

function lane(id, counts, speed_kph) {
  return { id, link_id: "south", speed_kph, occupancy_pct: 8,
    vehicle_classes: Object.entries(counts).map(([type, count]) => ({ type, count, speed_kph })) };
}

function snapshot(minute, lanes, status = 0) {
  return { interval_s: 60, detectors: [{ id: "device", collected_at: `2025-03-17T00:0${minute}:00Z`, status, lanes }] };
}

const demand = (observed, routes, options) => buildVdBoundaryDemand(observed, routes, { step_ns, ...options });

test("replays every measured class at evenly spaced ticks and preserves its origin", () => {
  const observed = buildObservedVdSeries(config, inventory, [snapshot(0, [lane(0, { M: 1, T: 1, S: 1, L: 1 }, 36)])]);
  const { arrivals, coverage } = demand(observed, [outside], { minutes: 1 });
  assert.deepEqual(arrivals.map(({ tick, type, desired_mps, entry_speed_mps, start_lane_id, end_lane_id, vd_origin }) =>
    [tick, type, desired_mps, entry_speed_mps, start_lane_id, end_lane_id, vd_origin.vehicle_class]), [
    [7, "car", 10, 10, "entry-outside", "exit", "S"],
    [22, "motorcycle", 10, 10, "entry-outside", "exit", "M"],
    [37, "car", 10, 10, "entry-outside", "exit", "L"],
    [52, "car", 10, 10, "entry-outside", "exit", "T"],
  ]);
  assert.equal(new Set(arrivals.map(row => row.id)).size, 4);
  assert.deepEqual(arrivals.map(row => row.vd_origin.car_proxy), [false, false, true, true]);
  assert.deepEqual(arrivals.map(row => row.vd_origin.label_utc), Array(4).fill("2025-03-17T00:00:00.000Z"));
  assert.equal(coverage.minutes[0].measured_volume, 4);
});

test("opts into measured vehicle shapes without reallocating any measured arrivals", () => {
  const observed = buildObservedVdSeries(config, inventory, [
    snapshot(0, [lane(0, { L: 1, T: 2, S: 3, M: 1 }, 36)]),
  ]);
  const legacy = demand(observed, [outside], { minutes: 1 });
  assert.deepEqual(demand(observed, [outside], { minutes: 1, vehicle_classes: "legacy" }), legacy);
  const measured = demand(observed, [outside], { minutes: 1, vehicle_classes: "measured" });
  const firstClass = new Map(measured.arrivals.map(row => [row.vd_origin.vehicle_class, row.type]));
  assert.deepEqual(Object.fromEntries(firstClass), { S: "car", M: "motorcycle", L: "heavy_vehicle", T: "articulated_vehicle" });
  assert(measured.arrivals.every(row => !row.vd_origin.car_proxy));
  const measuredBoundary = ({ type, vd_origin: { car_proxy, ...vd_origin }, ...row }) => ({ ...row, vd_origin });
  assert.deepEqual(measured.arrivals.map(measuredBoundary), legacy.arrivals.map(measuredBoundary));
  assert.deepEqual(measured.coverage, legacy.coverage);
  assert.throws(() => demand(observed, [outside], { minutes: 1, vehicle_classes: "other" }), /vehicle class policy/i);
});

test("stratified timing changes only selected entrance ticks and is stable for the same source minute", () => {
  const observed = buildObservedVdSeries(config, inventory, [snapshot(1, [lane(0, { S: 4, L: 1 }, 36), lane(1, { T: 2 }, 27)])]);
  const options = { arrival_timing: { seed: 42, detector_ids: ["entry"] } };
  const evenlySpaced = demand(observed, [outside, inside], { start_minute_index: 1, minutes: 1 });
  const changed = demand(observed, [outside, inside], { ...options, start_minute_index: 1, minutes: 1 });
  const identity = ({ tick, ...row }) => row;
  const sortedRows = rows => rows.map(identity).toSorted((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(sortedRows(changed.arrivals), sortedRows(evenlySpaced.arrivals));
  assert.notDeepEqual(changed.arrivals.map(row => row.tick), evenlySpaced.arrivals.map(row => row.tick));
  for (const route of [outside, inside]) {
    const times = changed.arrivals.filter(row => row.start_lane_id === route.start_lane_id).map(row => row.tick);
    for (const [index, tick] of times.entries()) assert(tick >= 60 * index / times.length && tick < 60 * (index + 1) / times.length);
  }
  const whole = demand(observed, [inside, outside], options);
  assert.deepEqual(whole.arrivals.map(({ tick, id }) => [Math.max(1, tick - 60), id]).sort(),
    changed.arrivals.map(({ tick, id }) => [tick, id]).sort());
});

test("reports original minute indexes and distinguishes known zero, missing lane, and unavailable detector", () => {
  const observed = buildObservedVdSeries(config, inventory, [
    snapshot(0, [lane(0, {}, 0), lane(1, {}, 0)]),
    snapshot(1, [lane(0, { S: 2 }, 36)]),
    snapshot(2, [lane(0, { S: 5 }, 36), lane(1, {}, 0)], 1),
  ]);
  const { arrivals, coverage } = demand(observed, [outside, inside]);
  assert.deepEqual(arrivals.map(row => row.tick), [75, 105]);
  assert.deepEqual(coverage.missing_minutes, [1, 2, 3]);
  assert.deepEqual(coverage.minutes.map(row => [row.minute_index, row.complete, row.measured_volume, row.known_volume]), [
    [0, true, 0, 0], [1, false, null, 2], [2, false, null, null], [3, false, null, null],
  ]);
  assert.deepEqual(coverage.minutes.map(row => row.lanes.map(reading => [reading.lane_id, reading.status, reading.volume])), [
    [["outside", "observed", 0], ["inside", "observed", 0]],
    [["outside", "observed", 2], ["inside", "missing_lane", null]],
    [["outside", "detector_status", null], ["inside", "detector_status", null]],
    [["outside", "missing_detector", null], ["inside", "missing_detector", null]],
  ]);
});

test("rebases requests to a selected slice while preserving stable IDs and explicit speed fallback", () => {
  const observed = buildObservedVdSeries(config, inventory, [
    snapshot(1, [lane(0, { S: 1 }, null), lane(1, { M: 1 }, 0)]),
  ]);
  const full = demand(observed, [outside, inside]);
  const sliced = demand(observed, [inside, outside], { start_minute_index: 1, minutes: 1, fallback_desired_mps: 4 });
  assert.deepEqual(sliced.coverage.missing_minutes, []);
  assert.equal(sliced.coverage.minutes[0].minute_index, 1);
  assert.deepEqual(sliced.arrivals.map(row => row.id), full.arrivals.map(row => row.id));
  assert.deepEqual(full.arrivals.map(row => row.tick), [90, 90]);
  assert.deepEqual(sliced.arrivals.map(row => row.tick), [30, 30]);
  const byLane = new Map(sliced.arrivals.map(row => [row.vd_origin.lane_id, row]));
  for (const row of byLane.values()) {
    assert.equal(row.desired_mps, 4);
    assert.equal(row.entry_speed_mps, 0);
  }
  assert.equal(byLane.get("outside").vd_origin.speed_kph, null);
  assert.equal(byLane.get("inside").vd_origin.speed_kph, 0);
});

test("keeps requests inside their half-open observed minute when the step does not divide a minute", () => {
  const observed = buildObservedVdSeries(config, inventory, [
    snapshot(0, [lane(0, { S: 3 }, 36)]), snapshot(1, [lane(0, { S: 3 }, 36)]),
  ]);
  const { arrivals } = demand(observed, [outside], { step_ns: 13e9, minutes: 2 });
  assert.deepEqual(arrivals.map(({ tick, vd_origin }) => [tick, vd_origin.minute_index]), [
    [1, 0], [2, 0], [3, 0], [5, 1], [6, 1], [8, 1],
  ]);
});

test("rejects routes for unknown or repeated observations and classes with no simulator profile mapping", () => {
  const observed = buildObservedVdSeries(config, inventory, [snapshot(0, [lane(0, { X: 1 }, 36)])]);
  assert.throws(() => demand(observed, [{ ...outside, lane_id: "absent" }]), /unknown.*lane/i);
  assert.throws(() => demand(observed, [outside, { ...outside, start_lane_id: "another-entry" }]), /repeated.*lane/i);
  assert.throws(() => demand(observed, [outside]), /unsupported.*class.*X/i);
});
