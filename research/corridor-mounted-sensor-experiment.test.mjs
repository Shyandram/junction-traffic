import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { createMountedSensorScenario, runAmbientWeatherExperiment, runMountedSensorExperiment } from "./corridor-mounted-sensor-experiment.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";

test("optical fog changes LiDAR on a moving vehicle without changing traffic or ideal radar", () => {
  const report = runMountedSensorExperiment();
  const [clear, fog] = report.runs;
  assert.equal(clear.traffic_trace_sha256, fog.traffic_trace_sha256);
  assert.equal(clear.vehicles_completed, clear.vehicles_requested);
  assert.equal(clear.vehicles_completed, 4);
  assert.deepEqual(clear.radar, fog.radar);
  assert.notEqual(clear.lidar.trace_sha256, fog.lidar.trace_sha256);
  assert(clear.lidar.available_samples > 0);
  assert(clear.lidar.unavailable_before_spawn > 0);
  assert(clear.lidar.unavailable_after_departure > 0);
  assert.equal(clear.lidar.unavailable_samples, clear.lidar.unavailable_before_spawn + clear.lidar.unavailable_after_departure);
  assert.equal(clear.lidar.scheduled_samples, clear.lidar.available_samples + clear.lidar.unavailable_samples);
  assert(fog.lidar.returns > 0 && fog.lidar.returns < clear.lidar.returns);
  assert(clear.host_pose.lane_samples.approach > 0 && clear.host_pose.lane_samples.bridge > 0 && clear.host_pose.lane_samples.tunnel > 0);
  assert(Math.abs(clear.host_pose.peak_forward_up - 6 / Math.hypot(30, 6)) < 1e-10);
  assert(clear.radar.lower_layer.opportunities > 0);
  assert.equal(clear.radar.lower_layer.detections, 0);
  assert(clear.radar.aligned_targets.opportunities > 0);
  assert.equal(clear.radar.aligned_targets.near_visible, clear.radar.aligned_targets.opportunities);
  assert.equal(clear.radar.aligned_targets.far_visible, 0);
  assert(report.reference_wall.expected_suppressed > 0);
  assert(report.reference_wall.expected_attenuated_retained > 0);
  assert.equal(report.reference_wall.unexpected_detections_or_misses, 0);
  assert(report.reference_wall.max_retained_intensity_error < 1e-10);
  assert.deepEqual(runMountedSensorExperiment(), report);
});

test("ambient tunnel shelter changes only the exposed segment of a paired route", () => {
  const report = runAmbientWeatherExperiment();
  const [clear, fog, sheltered] = report.runs;
  for (const run of report.runs) assert.equal(run.vehicles_completed, 4);
  assert.equal(fog.host_mean_speed_mps.bridge, sheltered.host_mean_speed_mps.bridge);
  assert(fog.host_mean_speed_mps.bridge < clear.host_mean_speed_mps.bridge);
  assert(sheltered.host_mean_speed_mps.tunnel > fog.host_mean_speed_mps.tunnel);
  assert(sheltered.tunnel_lidar.wall_returns > fog.tunnel_lidar.wall_returns);
  assert(sheltered.host_travel_time_s < fog.host_travel_time_s);
  assert.deepEqual(runAmbientWeatherExperiment(), report);
});

test("the CLI exports the mounted sensor setup as a conventional offline corridor package", async t => {
  const directory = await mkdtemp(join(process.cwd(), ".junction-mounted-experiment-"));
  const destination = join(directory, "fog");
  t.after(async () => {
    const files = await readdir(destination).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (files) {
      await Promise.all(files.map(name => unlink(join(destination, name))));
      await rmdir(destination);
    }
    await rmdir(directory);
  });
  const command = spawnSync(process.execPath,
    ["research/corridor-mounted-sensor-experiment.mjs", "--export-fog", destination], { encoding: "utf8" });
  assert.equal(command.status, 0, command.stderr);
  const scenario = await loadCorridorScenario(join(destination, "manifest.json"));
  assert.deepEqual(scenario.weather, createMountedSensorScenario({ fog: true }).weather);
  assert.deepEqual(scenario.range_sensors, createMountedSensorScenario({ fog: true }).range_sensors);
  const world = new CorridorWorld();
  const initial = world.reset(scenario);
  assert(initial.range_measurements.every(row => row.status === "mount_unavailable"));
  assert.equal(initial.range_measurements.length, 2);
  let result;
  for (let tick = 1; tick <= 6; tick++) result = world.step();
  assert.equal(result.observation.range_measurements.length, 2);
  assert(result.observation.range_measurements.every(row => row.mount_agent_id === "sensor-car" && row.pose.basis_enu[0][2] > 0));
});
