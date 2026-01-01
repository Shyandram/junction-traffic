import assert from "node:assert/strict";
import test from "node:test";

import { createCorridorLoadScenario, runCorridorLoadBenchmark } from "./corridor-load-benchmark.mjs";
import { createLaneNetwork } from "./road-map.mjs";

test("stacked workload keeps demand and controls distinct and exposes fixed sensors", () => {
  const { map, arrivals, signalIntervals, closures, range_sensors } = createCorridorLoadScenario({ corridors: 2, mode: "detour", sensors: true });
  assert.equal(map.lanes.length, 16);
  assert.equal(new Set(map.lanes.map(lane => lane.id)).size, map.lanes.length);
  assert.equal(arrivals.length, 448);
  assert.equal(new Set(arrivals.map(row => row.id)).size, arrivals.length);
  assert.equal(signalIntervals.length, 2);
  assert.equal(closures.length, 2);
  assert.equal(range_sensors.sensors.length, 2);
  assert.deepEqual(closures.map(row => row.lane_id), ["0:tunnel", "1:tunnel"]);
  assert.throws(() => createCorridorLoadScenario({ corridors: 0 }), /corridors/i);
});

test("connected districts share a downstream tunnel, using one matched demand in each closure mode", () => {
  const settings = { corridors: 4, connected: true };
  const open = createCorridorLoadScenario({ ...settings, mode: "open" });
  const closed = createCorridorLoadScenario({ ...settings, mode: "closed" });
  const detour = createCorridorLoadScenario({ ...settings, mode: "detour" });
  assert.deepEqual(closed.arrivals, open.arrivals);
  assert.deepEqual(detour.arrivals, open.arrivals);
  const network = createLaneNetwork(open.map);
  for (let district = 0; district < 4; district++) {
    const route = network.findRoute(`${district}:town`, "metro:exit", "car");
    assert(route.includes("metro:tunnel"));
    assert.equal(network.findRoute(`${district}:lower-road`, "metro:exit", "car"), null);
  }
  assert.deepEqual(closed.closures.map(row => row.lane_id), ["metro:tunnel", "metro:detour"]);
  assert.deepEqual(detour.closures.map(row => row.lane_id), ["metro:tunnel"]);
});

test("merge alternatives use identical staggered arrivals and closure times at each step size", () => {
  for (const stepMs of [50, 100, 200]) {
    const settings = { corridors: 4, connected: true, mode: "detour", stepMs, districtStaggerMs: 800 };
    const baseline = createCorridorLoadScenario({ ...settings, mergePolicy: "approach-following" });
    const planned = createCorridorLoadScenario({ ...settings, mergePolicy: "following-committed" });
    assert.deepEqual(planned.arrivals, baseline.arrivals);
    assert.deepEqual(planned.closures, baseline.closures);
    assert.equal(planned.closures[0].tick * stepMs, 220_000);
    assert.equal((planned.arrivals.find(row => row.id === "3:upper-0-0").tick - 1) * stepMs, 2400);
    assert.equal(planned.manifest.duration_ticks * stepMs, 1_200_000);
  }
});

test("shared bottleneck closures spill back into multiple districts and detours relieve the queue", () => {
  const run = mode => runCorridorLoadBenchmark({ corridors: 4, connected: true, mode });
  const [open, closed, detour] = ["open", "closed", "detour"].map(run).map(row => row.traffic);
  assert(closed.peak_district_vehicles_stopped > open.peak_district_vehicles_stopped);
  assert(closed.peak_collector_stopped > open.peak_collector_stopped);
  assert(closed.peak_districts_stopped > 1);
  assert(closed.waiting_cohort_at_reopen > detour.waiting_cohort_at_reopen);
  assert(detour.rerouted > 0);
  assert(detour.completed_by_type.car > closed.completed_by_type.car);
  assert(closed.merge_entries["metro:exit"] > 0);
  assert(closed.cohort_not_past_gate_at_end < closed.waiting_cohort_at_reopen);
});

test("20-minute closed-loop stress balances traffic, recovers and produces deterministic traces", () => {
  const run = mode => runCorridorLoadBenchmark({ corridors: 1, mode, trace: true });
  const closed = run("closed");
  const detour = run("detour");
  assert.equal(closed.traffic.steps, 12_000);
  for (const { traffic, performance } of [closed, detour]) {
    assert.deepEqual(traffic.requested_by_type, { car: 140, motorcycle: 84 });
    for (const type of ["car", "motorcycle"]) assert.equal(traffic.completed_by_type[type] + traffic.final_active_by_type[type] +
      traffic.final_pending_by_type[type], traffic.requested_by_type[type]);
    assert.equal(traffic.cohort_not_past_gate_at_end, 0);
    assert.equal(traffic.final_pending, 0);
    assert(performance.step_ms.p99 >= performance.step_ms.p95 && performance.step_ms.p95 >= performance.step_ms.p50);
    assert(performance.memory.rss_peak_mib >= performance.memory.rss_initial_mib);
  }
  assert(closed.traffic.waiting_cohort_at_reopen > detour.traffic.waiting_cohort_at_reopen);
  assert(closed.traffic.recovery_after_reopen_s > detour.traffic.recovery_after_reopen_s);
  assert(detour.traffic.rerouted > 0);
  assert(closed.traffic.final_active > detour.traffic.final_active);
  const rerun = run("closed");
  assert.equal(closed.trace_sha256, rerun.trace_sha256);
  assert.deepEqual(closed.traffic, rerun.traffic);
});
