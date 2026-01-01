import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rmdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";

import { resolveBehaviourLegacy } from "../physics/behaviour-legacy.js";
import { compareSensorContinuity } from "./corridor-sensor-continuity.mjs";

test("mixed roads retain common truth while rain, fog and geometric occlusion affect different observations", () => {
  const { cases, weather } = compareSensorContinuity();
  assert.equal(new Set(Object.values(cases).map(row => row.traffic_sha256)).size, 1);
  for (const row of Object.values(cases)) {
    assert.equal(row.requested, 4);
    assert.equal(row.exited + row.removed, 4);
    assert(row.visibility.far_occluded_by_near > 0);
    assert(row.visibility.lower_outside_view > 0);
  }
  assert.equal(cases.clear.radar.rain_clutter, 0);
  assert(cases.weather.radar.rain_clutter > 0);
  assert.equal(cases.weather.radar.sheltered_clutter, 0);
  assert.equal(cases.weather.radar.clutter_outside_rain_window, 0);
  assert.equal(cases.clear.lidar.fog_backscatter, 0);
  assert(cases.weather.lidar.fog_backscatter > 0);
  assert.equal(cases.clear.visibility.near_attenuated, 0);
  assert(cases.weather.visibility.near_attenuated > 0);
  assert(weather.matching_hard_lidar_returns_attenuated > 0);
  assert.equal(weather.hard_radar_returns_unchanged, cases.clear.radar.hard_returns);
});

test("mount failure preserves in-flight readings, empties new radar samples, and leaves lidar healthy", () => {
  const { cases, delivery, fault } = compareSensorContinuity();
  assert.equal(fault.component_event_tick, fault.injected_tick);
  assert.equal(fault.first_damaged_capture_tick, fault.injected_tick);
  assert.equal(fault.first_damaged_available_tick, fault.injected_tick + 5);
  assert(fault.healthy_radar_deliveries_after_fault > 0);
  assert(fault.in_flight_hard_radar_returns > 0);
  assert(fault.lidar_returns_after_fault > 0);
  assert(cases.fault.radar.mount_damaged > 0);
  assert(cases.fault.radar.mount_unavailable > 0);
  assert.deepEqual(cases.fault.lidar, cases.weather.lidar);
  assert.equal(fault.damaged_samples_with_returns, 0);
  assert.equal(delivery.content_mismatches, 0);
  assert.equal(delivery.invalid_clock_rows, 0);
  assert.equal(delivery.duplicate_deliveries, 0);
  assert.equal(delivery.missing_deliveries, 0);
  assert.equal(delivery.unexpected_deliveries, 0);
  assert.equal(delivery.invalid_immediate_capture_schedule, 0);
  assert(delivery.compared_rows > 250);
  assert.equal(delivery.captures_not_yet_delivered_at_end, 4);
});

test("fault package replays the original captured and delivered samples identically", async t => {
  const scratch = resolve(".verification");
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(join(scratch, "sensor-continuity-test-"));
  const packageDir = join(directory, "fault");
  t.after(async () => {
    const names = await readdir(packageDir).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (names) {
      await Promise.all(names.map(name => unlink(join(packageDir, name))));
      await rmdir(packageDir);
    }
    await rmdir(directory);
  });
  // The corridor CLI is a record writer and never reads the test-only switch, so the export carries the flag the switch resolves to
  // and the in-process comparison below runs the same behaviour in every mode (G27 1b Task 5, T1).
  const flag = resolveBehaviourLegacy(undefined) ? "pre-g27" : "off";
  const exported = spawnSync(process.execPath, ["research/corridor-sensor-continuity.mjs", "--case", "fault", "--export", packageDir,
    "--behaviour-legacy", flag], { encoding: "utf8" });
  assert.equal(exported.status, 0, exported.stderr);
  const { manifest, actions_log } = JSON.parse(exported.stdout);
  const replay = () => spawnSync(process.execPath, ["research/corridor-cli.mjs", manifest, "--actions", actions_log], { maxBuffer: 18 * 1024 * 1024 });
  const first = replay(), second = replay();
  assert.equal(first.status, 0, first.stderr?.toString());
  assert.equal(second.status, 0, second.stderr?.toString());
  assert.deepEqual(first.stdout, second.stdout);
  const frames = first.stdout.toString().trim().split("\n").map(line => JSON.parse(line)).filter(row => row.type === "frame");
  assert.equal(frames.length, 301);
  const damaged = frames.flatMap(row => row.observation.range_measurements).find(row => row.status === "mount_damaged");
  assert.equal(damaged.available_tick - damaged.tick, 5);
  assert.deepEqual(damaged.detections, []);
  const trace = createHash("sha256");
  for (const frame of frames) trace.update(JSON.stringify(frame.observation.range_measurements) + "\n");
  assert.equal(trace.digest("hex"), compareSensorContinuity().cases.fault.sensor_sha256);
  assert.equal(frames.at(-1).done, true);
});
