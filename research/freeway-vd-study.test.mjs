import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { buildObservedVdSeries, compareVdSeries } from "./freeway-vd-study.mjs";

const config = { start_at: "2025-03-17T08:00:00+08:00", timestamp_at: "end", minutes: 3,
  detectors: [{ id: "main", field_detector_id: "d", field_link_id: "a", role: "mainline",
    lanes: [{ id: "outside", field_lane_id: 0 }] }] };
const inventory = [{ id: "d", link_id: "a", road_direction: "S" }, { id: "d", link_id: "b", road_direction: "N" }];
const lane = (count, speed_kph = 70, occupancy_pct = 8) => ({ id: 0, link_id: "a", speed_kph, occupancy_pct,
  vehicle_classes: [{ type: "S", count, speed_kph }] });
const snapshot = (collected_at, lanes, status = 0) => ({ interval_s: 60, detectors: [{ id: "d", collected_at, status, lanes }] });

test("aligns an end-labeled observation by timezone and never uses a different link or stale minute", () => {
  const zero = snapshot("2025-03-17T00:01:00Z", [lane(0, 0, 0), { ...lane(99), link_id: "b" }]);
  const failed = snapshot("2025-03-17T08:02:00+08:00", [lane(12)], 1);
  const series = buildObservedVdSeries(config, inventory, [zero, failed, zero]);
  const rows = series.bins.map(bin => bin.detectors[0].lanes[0]);
  assert.deepEqual(rows.map(({ volume, speed_kph, occupancy_pct, status }) => [volume, speed_kph, occupancy_pct, status]), [
    [0, null, 0, "observed"], [null, null, null, "detector_status"], [null, null, null, "missing_detector"],
  ]);
  assert.deepEqual(series.bins.map(row => row.minute_index), [0, 1, 2]);
  assert.throws(() => buildObservedVdSeries(config, inventory, [zero, snapshot("2025-03-17T00:01:00Z", [lane(1)])]), /conflicting/i);
  assert.throws(() => buildObservedVdSeries({ ...config, timestamp_at: undefined }, inventory, []), /timestamp_at/);
});

test("reports identified coverage and signed errors for matched lane-minutes only", () => {
  const observed = buildObservedVdSeries(config, inventory, [
    snapshot("2025-03-17T08:01:00+08:00", [lane(10, 80)]),
    snapshot("2025-03-17T08:02:00+08:00", [lane(12, 70)]),
  ]);
  const simulated = [{ minute_index: 0, detectors: [{ id: "main", lanes: [{ id: "outside", volume: 14, speed_kph: 74, occupancy_pct: null }] }] }];
  const metrics = compareVdSeries(observed, simulated).detectors[0].lanes[0].metrics;
  assert.deepEqual(metrics.volume, { paired: 1, field_only: 1, sim_only: 0, neither: 1, mae: 4, rmse: 4, bias: 4 });
  assert.equal(metrics.speed_kph.bias, -6);
  assert.equal(metrics.occupancy_pct.paired, 0);
  assert.equal(metrics.occupancy_pct.mae, null);
});

test("separates an explicit empty or invalid volume record and labels warm-up outside the field window", () => {
  const start = { ...config, timestamp_at: "start" };
  const observed = buildObservedVdSeries(start, inventory, [
    snapshot("2025-03-17T07:59:00+08:00", [lane(19)]),
    snapshot("2025-03-17T08:00:00+08:00", [{ ...lane(0, 0), vehicle_classes: [] }]),
    snapshot("2025-03-17T08:01:00+08:00", [lane(null, 32)]),
    snapshot("2025-03-17T08:02:00+08:00", [{ ...lane(17, 32), vehicle_classes: null }]),
  ]);
  assert.deepEqual(observed.bins.map(bin => bin.detectors[0].lanes[0].volume), [0, null, null]);
  assert.deepEqual(observed.bins.map(bin => bin.detectors[0].lanes[0].speed_kph), [null, null, null]);
});

test("a missing minute splits low-speed episodes and censors unknown starts and recoveries", () => {
  const study = { ...config, timestamp_at: "start", minutes: 8, slowdown: { speed_below_kph: 40, min_consecutive_minutes: 2 } };
  const values = [[0, 60], [1, 34], [2, 33], [4, 22], [5, 30], [6, 40], [7, 39]];
  const observed = buildObservedVdSeries(study, inventory, values.map(([minute, speed]) =>
    snapshot(`2025-03-17T00:0${minute}:00Z`, [lane(10, speed)])));
  assert.deepEqual(observed.slowdown.detectors[0], { id: "main", comparable_minutes: 7, low_speed_minutes: 5, episodes: [
    { start_minute: 1, end_minute: 2, duration_minutes: 2, onset_observed: true, recovery_observed: false },
    { start_minute: 4, end_minute: 5, duration_minutes: 2, onset_observed: false, recovery_observed: true },
  ] });
});

test("the published Ankeng archive subset preserves measured gaps and station counts in the offline program", () => {
  const base = "research/fixtures/ankeng-vd";
  const run = spawnSync(process.execPath, ["research/freeway-vd-cli.mjs", `${base}/study.json`, `${base}/VD.xml`, base], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.source.snapshots.length, 21);
  assert.equal(report.field.minutes, 22);
  assert.deepEqual(report.field.totals.map(({ id, complete_minutes, measured_volume }) => [id, complete_minutes, measured_volume]), [
    ["upstream-reference", 15, 917], ["mainline-inlet", 15, 753], ["ramp-ws", 15, 269], ["ramp-es", 15, 239],
    ["merge-section", 15, 1243], ["downstream", 15, 1264],
  ]);
  assert.equal(report.field.slowdown.detectors.find(row => row.id === "merge-section").low_speed_minutes, 15);
  assert(report.field.slowdown.detectors.find(row => row.id === "merge-section").episodes.every(row =>
    !row.onset_observed && !row.recovery_observed));
  assert.equal(report.comparison, undefined);
});
