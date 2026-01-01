import assert from "node:assert/strict";
import test from "node:test";
import { compileRangeSensors } from "./range-sensors.mjs";
import { compileWeather } from "./corridor-weather.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { ReplayWorld } from "./replay.mjs";

const lidar = {
  id: "scan", type: "lidar", position_m: [0, 0, 1], yaw_rad: 0,
  period_ticks: 1, range_m: 30, azimuths_rad: [0],
};
const radar = {
  id: "speed", type: "radar", position_m: [0, 0, 1], yaw_rad: 0,
  period_ticks: 1, range_m: 30, half_fov_rad: Math.PI / 3,
};
const wall = { id: "wall", min_m: [3, -1, 0], max_m: [4, 1, 3] };
const frame = (tick, agents = []) => ({ tick, time_ns: tick * 100_000_000, agents });
const car = (id, fields = {}) => ({
  id, type: "car", valid: true, position_m: [10, 0, 0], velocity_mps: [-4, 0, 0],
  yaw_rad: 0, length_m: 4, width_m: 2, height_m: 2, ...fields,
});

test("schedules a horizontal LiDAR fan and returns the closest surface in sensor coordinates", () => {
  const configuration = {
    sensors: [{
      ...lidar, position_m: [0, 0, 1], yaw_rad: Math.PI / 2, azimuths_rad: [0, Math.PI / 2],
      period_ticks: 3, phase_tick: 1,
    }],
    obstacles: [{ id: "near", min_m: [-1, 3, 0], max_m: [1, 4, 2] }],
  };
  const compiled = compileRangeSensors(configuration);
  const outside = car("north", { position_m: [0, 12, 0], yaw_rad: Math.PI / 2 });
  const input = frame(4, [outside]);
  assert.deepEqual(compiled.sample(frame(0)), []);
  assert.deepEqual(compiled.sample(frame(2)), []);
  const [reading] = compiled.sample(input);
  assert.deepEqual(reading, {
    sensor_id: "scan", type: "lidar", tick: 4, time_ns: 400_000_000,
    points: [{ beam_index: 0, position_m: [3, 0, 0], range_m: 3, intensity: 1 }],
  });
  configuration.sensors[0].position_m[2] = 9;
  configuration.obstacles[0].min_m[1] = 7;
  assert.deepEqual(compiled.sample(input), [reading]);
});

test("LiDAR considers vehicle yaw, height, validity and finite range", () => {
  const compiled = compileRangeSensors({ sensors: [lidar, { ...lidar, id: "short", range_m: 8.9 }] });
  const observations = frame(1, [
    car("invisible", { position_m: [4, 0, 0], valid: false }),
    car("under", { position_m: [3, 0, -4] }),
    car("rotated", { yaw_rad: Math.PI / 2 }),
  ]);
  const [long, short] = compiled.sample(observations);
  assert.deepEqual(long.points, [{ beam_index: 0, position_m: [9, 0, 0], range_m: 9, intensity: 1 }]);
  assert.deepEqual(short.points, []);
});

test("a body with its center beyond range still returns a LiDAR point and occludes radar", () => {
  const suite = compileRangeSensors({ sensors: [{ ...lidar, range_m: 10 }, { ...radar, range_m: 10 }] });
  const surface = car("long-body", { position_m: [13, 0, 0], length_m: 10 });
  const target = car("radar-target", { position_m: [9, 0, 0], length_m: 1 });
  const [scan, echo] = suite.sample(frame(1, [surface, target]));
  assert.equal(scan.points[0].range_m, 8);
  assert.deepEqual(echo.detections, []);
});

test("radar measures line-of-sight relative speed and ignores occluded and out-of-FOV targets", () => {
  const compiled = compileRangeSensors({ sensors: [radar], obstacles: [wall] });
  const visible = car("visible", { position_m: [12, 6, 0], velocity_mps: [4, 2, 0] });
  const input = frame(1, [
    car("behind-wall"),
    visible,
    car("behind-sensor", { position_m: [-10, 0, 0] }),
    car("beyond-range", { position_m: [25, 25, 0] }),
  ]);
  const [reading] = compiled.sample(input);
  assert.equal(reading.detections.length, 1);
  const [returning] = reading.detections;
  assert.deepEqual(Object.keys(returning).sort(), ["azimuth_rad", "elevation_rad", "radial_speed_mps", "range_m"]);
  assert.equal(returning.range_m, Math.hypot(12, 6));
  assert.equal(returning.azimuth_rad, Math.atan2(6, 12));
  assert.equal(returning.elevation_rad, 0);
  assert(Math.abs(returning.radial_speed_mps - Math.hypot(4, 2)) < 1e-12);

  const approaching = compileRangeSensors({ sensors: [radar] }).sample(frame(1, [
    car("approaching"),
    car("overlapped-by-actor", { position_m: [20, 0, 0] }),
  ]))[0].detections;
  assert.deepEqual(approaching, [{ range_m: 10, azimuth_rad: 0, elevation_rad: 0, radial_speed_mps: -4 }]);
});

test("two-way optical attenuation affects LiDAR intensity without changing ideal radar", () => {
  const compiled = compileRangeSensors({
    sensors: [lidar, { ...lidar, id: "threshold", min_return_intensity: 0.3 }, radar],
  });
  const [attenuated, belowThreshold, radarInFog] = compiled.sample(frame(5, [car("vehicle")]), {
    opticalTransmission(from, to, tick) {
      assert.deepEqual(from, [0, 0, 1]);
      assert.deepEqual(to, [8, 0, 1]);
      assert.equal(tick, 5);
      return 0.5;
    },
  });
  assert.equal(attenuated.points[0].intensity, 0.25);
  assert.deepEqual(belowThreshold.points, []);
  assert.deepEqual(compiled.sample(frame(5, [car("vehicle")]))[2], radarInFog);
});

test("configured radar follows ITU reference attenuation and drops targets below the dry range margin", () => {
  const modeled = { ...radar, id: "rain", range_m: 100, rain_attenuation: { frequency_ghz: 77 } };
  const vertical = { ...modeled, id: "vertical", rain_attenuation: { frequency_ghz: 77, polarization_tilt_rad: Math.PI / 2 } };
  const compiled = compileRangeSensors({ sensors: [modeled, vertical, { ...radar, range_m: 100 }] });
  const observation = frame(5, [car("near", { position_m: [30, 0, 0] }), car("far", { position_m: [98, 12, 0] })]);
  const wet = compileWeather({ ambient: { rain_mm_h: 100 } });
  const dry = compileWeather();
  const sheltered = compileWeather({ ambient: { rain_mm_h: 100 }, volumes: [
    { id: "tunnel", tick: 0, until_tick: 6, min_m: [-1, -1, 0], max_m: [100, 13, 2], shelter_from_ambient: true },
  ] });
  const [wetH, wetV, ideal] = compiled.sample(observation, wet);
  for (const [reading, k, alpha] of [[wetH, 1.1320, 0.7177], [wetV, 1.1276, 0.7073]]) {
    const [row] = reading.detections;
    assert.equal(reading.detections.length, 1);
    assert.equal(row.range_m, 30);
    assert.equal(row.radial_speed_mps, -4);
    assert(Math.abs(row.rain_attenuation_db - 2 * 0.03 * k * 100 ** alpha) < 0.001);
    assert(Math.abs(row.detection_margin_db - (40 * Math.log10(100 / 30) - row.rain_attenuation_db)) < 1e-10);
  }
  assert.equal(ideal.detections.length, 2);
  assert.equal(compiled.sample(observation, dry)[0].detections.length, 2);
  assert.deepEqual(compiled.sample(observation, sheltered), compiled.sample(observation, dry));
  assert.deepEqual(compiled.sample(observation)[2], ideal);
  assert.throws(() => compileRangeSensors({ sensors: [{ ...modeled, rain_attenuation: { frequency_ghz: 0 } }] }), /rain|frequency/i);
  assert.throws(() => compiled.sample(observation, { rainExposure: false }), /rain exposure/i);
});

test("a sensor inside a solid uses the outgoing surface and an outward boundary gives no return", () => {
  const compiled = compileRangeSensors({
    obstacles: [{ id: "shell", min_m: [-1, -1, 0], max_m: [1, 1, 2] }],
    sensors: [lidar, { ...lidar, id: "at-wall", position_m: [1, 0, 1] }],
  });
  const [inside, boundary] = compiled.sample(frame(1));
  assert.equal(inside.points[0].range_m, 1);
  assert.deepEqual(boundary.points, []);
});

test("rejects malformed definitions and invalid optical transmission", () => {
  assert.deepEqual(compileRangeSensors().sample(frame(0)), []);
  assert.throws(() => compileRangeSensors({ sensors: [lidar, lidar] }), /duplicate sensor ID/i);
  assert.throws(() => compileRangeSensors({ sensors: [{ ...lidar, phase_tick: 1 }] }), /phase/i);
  assert.throws(() => compileRangeSensors({ sensors: [{ ...lidar, azimuths_rad: [NaN] }] }), /azimuth/i);
  assert.throws(() => compileRangeSensors({ obstacles: [{ ...wall, max_m: wall.min_m }] }), /obstacle bounds/i);
  const compiled = compileRangeSensors({ sensors: [lidar], obstacles: [wall] });
  assert.throws(() => compiled.sample(frame(1), { opticalTransmission: () => 1.2 }), /optical transmission/i);
});

test("mounted returns use the carrier at the sampled tick, omit its own body, and measure relative radial speed", () => {
  const mount = { agent_id: "ego", position_m: [0.5, 0, 1] };
  const sensor = compileRangeSensors({ sensors: [
    { id: "roof", type: "lidar", mount, range_m: 30, period_ticks: 1, azimuths_rad: [0] },
    { id: "bumper", type: "radar", mount, range_m: 30, period_ticks: 1, half_fov_rad: 0.4 },
  ] });
  const ego = car("ego", { position_m: [10, 20, 4], yaw_rad: Math.PI / 2, velocity_mps: [0, 6, 0] });
  const target = car("target", { position_m: [10, 30, 4], yaw_rad: Math.PI / 2, velocity_mps: [0, 2, 0] });
  const [scan, speed] = sensor.sample(frame(2, [ego, target]));
  assert.equal(scan.mount_agent_id, "ego");
  assert.deepEqual(scan.pose.position_m, [10, 20.5, 5]);
  assert.deepEqual(scan.points, [{ beam_index: 0, position_m: [7.5, 0, 0], range_m: 7.5, intensity: 1 }]);
  assert.equal(speed.detections.length, 1);
  assert.equal(speed.detections[0].range_m, 9.5);
  assert.equal(speed.detections[0].radial_speed_mps, -4);
  const turned = sensor.sample(frame(3, [{ ...ego, yaw_rad: 0, position_m: [11, 20, 4] }, target]))[0];
  assert.deepEqual(turned.pose.position_m, [11.5, 20, 5]);
  assert.deepEqual(turned.pose.basis_enu, [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  assert.deepEqual(turned.points, []);
  assert.deepEqual(sensor.sample(frame(4, [target])).map(row => [row.type, row.status, row.pose]),
    [["lidar", "mount_unavailable", undefined], ["radar", "mount_unavailable", undefined]]);
});

test("grade, mounting tilt and beam elevation compose in three dimensions", () => {
  const compiled = compileRangeSensors({ sensors: [{
    id: "roof", type: "lidar", mount: { agent_id: "ego", position_m: [0, 0, 0], pitch_rad: Math.PI / 12 },
    period_ticks: 1, range_m: 15, azimuths_rad: [0], elevations_rad: [0, Math.PI / 12],
  }], obstacles: [{ id: "wall", min_m: [4, -1, 0], max_m: [4.1, 1, 12] }] });
  const [reading] = compiled.sample(frame(4, [car("ego", {
    position_m: [0, 0, 0], velocity_mps: [0, 0, 0], pitch_rad: Math.PI / 6,
  })]));
  const close = (value, expected) => assert(Math.abs(value - expected) < 1e-12, `${value} differs from ${expected}`);
  close(reading.pose.basis_enu[0][2], Math.SQRT1_2);
  assert.deepEqual(reading.points.map(point => point.beam_index), [0, 1]);
  close(reading.points[0].range_m, 4 / Math.SQRT1_2);
  close(reading.points[1].range_m, 8);
  close(reading.points[1].position_m[2], 8 * Math.sin(Math.PI / 12));
});

test("mounted sensors distinguish missing carriers from deliberate unsampled ticks", () => {
  const mounted = { id: "probe", type: "radar", mount: { agent_id: "ego", position_m: [1, 0, 1] },
    period_ticks: 3, phase_tick: 2, range_m: 20, half_vertical_fov_rad: 0.2 };
  const compiled = compileRangeSensors({ sensors: [mounted] });
  assert.deepEqual(compiled.sample(frame(1)), []);
  const [missing] = compiled.sample(frame(2, [car("ego", { valid: false })]));
  assert.deepEqual(missing, { sensor_id: "probe", type: "radar", tick: 2, time_ns: 200_000_000, mount_agent_id: "ego",
    status: "mount_unavailable", detections: [] });
  const [observed] = compiled.sample(frame(5, [car("ego", { position_m: [0, 0, 0] }), car("top", { position_m: [7, 0, 3] })]));
  assert.deepEqual(observed.detections, []);
  assert(observed.pose);
  assert.throws(() => compileRangeSensors({ sensors: [{ ...mounted, position_m: [0, 0, 0], yaw_rad: 0 }] }), /pose/i);
  assert.throws(() => compileRangeSensors({ sensors: [{ ...lidar, elevations_rad: [Math.PI] }] }), /elevation/i);
});

test("delayed delivery preserves the mounted sensor pose, weather and failure status at capture", () => {
  const { position_m, yaw_rad, ...roof } = lidar;
  const config = { sensors: [{ ...roof, mount: { agent_id: "ego", position_m: [0, 0, 1] }, latency_ticks: 2 }] };
  const suite = compileRangeSensors(config);
  const ego = car("ego", { position_m: [3, 0, 0] });
  const target = car("target", { position_m: [15, 0, 0] });
  assert.equal(suite.hasDelayedSamples, true);
  assert.deepEqual(suite.sample(frame(0, [ego, target]), { opticalTransmission: () => 0.5 }), []);
  assert.deepEqual(suite.sample(frame(0)), []);
  assert.deepEqual(suite.sample(frame(1)), []);
  const [reading] = suite.sample(frame(2, [target]));
  assert.deepEqual(reading, {
    sensor_id: "scan", type: "lidar", tick: 0, time_ns: 0, mount_agent_id: "ego",
    pose: { position_m: [3, 0, 1], basis_enu: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
    points: [{ beam_index: 0, position_m: [10, 0, 0], range_m: 10, intensity: 0.25 }],
    available_tick: 2, available_time_ns: 200_000_000,
  });
  reading.pose.position_m[0] = 99;
  reading.points.length = 0;
  const [repeated] = suite.sample(frame(2, [ego, target]));
  assert.deepEqual(repeated.pose.position_m, [3, 0, 1]);
  assert.equal(repeated.points.length, 1);
  assert.deepEqual(suite.sample(frame(3, [ego, target])), [{
    sensor_id: "scan", type: "lidar", tick: 1, time_ns: 100_000_000, mount_agent_id: "ego",
    status: "mount_unavailable", points: [], available_tick: 3, available_time_ns: 300_000_000,
  }]);
  const fresh = compileRangeSensors(config);
  assert.deepEqual(fresh.sample(frame(0)), []);
  assert.deepEqual(fresh.sample(frame(1)), []);
  assert.equal(fresh.sample(frame(2))[0].status, "mount_unavailable");
});

test("different capture periods publish at the available tick beside immediate legacy readings", () => {
  const suite = compileRangeSensors({ sensors: [radar, { ...lidar, id: "even", period_ticks: 2, latency_ticks: 2 },
    { ...radar, id: "odd", period_ticks: 3, phase_tick: 1, latency_ticks: 1 },
    { ...lidar, id: "now", latency_ticks: 0 }] });
  const idsAndTicks = readings => readings.map(row => [row.sensor_id, row.tick, row.available_tick]);
  assert.deepEqual(idsAndTicks(suite.sample(frame(0))), [["speed", 0, undefined], ["now", 0, 0]]);
  assert.deepEqual(idsAndTicks(suite.sample(frame(1))), [["speed", 1, undefined], ["now", 1, 1]]);
  assert.deepEqual(idsAndTicks(suite.sample(frame(2))), [["even", 0, 2], ["odd", 1, 2], ["speed", 2, undefined], ["now", 2, 2]]);
  assert.deepEqual(idsAndTicks(suite.sample(frame(3))), [["speed", 3, undefined], ["now", 3, 3]]);
  assert.deepEqual(idsAndTicks(suite.sample(frame(5))), [["even", 2, 5], ["speed", 5, undefined], ["now", 5, 5]]);
});

test("a failed capture leaves pending delivery available for a valid retry", () => {
  const suite = compileRangeSensors({ sensors: [{ ...lidar, latency_ticks: 1 }], obstacles: [wall] });
  assert.deepEqual(suite.sample(frame(0)), []);
  assert.throws(() => suite.sample(frame(1), { opticalTransmission: () => 2 }), /optical transmission/i);
  const [reading] = suite.sample(frame(1));
  assert.equal(reading.tick, 0);
  assert.equal(reading.available_tick, 1);
  assert.equal(reading.points[0].range_m, 3);
  assert.throws(() => suite.sample(frame(0)), /clock|time/i);
  assert.throws(() => suite.sample({ ...frame(1), time_ns: 100_000_001 }), /clock|time/i);
  assert.deepEqual(suite.sample(frame(1)), [reading]);
});

test("rejects invalid sensor latency while zero latency provides provenance without a history dependency", () => {
  for (const latency_ticks of [-1, null, 1.5, "2", Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => compileRangeSensors({ sensors: [{ ...lidar, latency_ticks }] }), /latency/i);
  }
  const suite = compileRangeSensors({ sensors: [{ ...lidar, latency_ticks: 0 }] });
  assert.equal(suite.hasDelayedSamples, false);
  const [reading] = suite.sample(frame(8));
  assert.deepEqual([reading.tick, reading.time_ns, reading.available_tick, reading.available_time_ns],
    [8, 800_000_000, 8, 800_000_000]);
});

test("closed-loop sensor delivery can be reconstructed from a synthetic replay and reset cleanly", async t => {
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: "delayed-sensor", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 5, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      { id: "approach", centerline_m: [[0, 0, 0], [20, 0, 0]], successors: ["exit"], allowed_types: ["car"] },
      { id: "exit", centerline_m: [[20, 0, 0], [50, 0, 0]], successors: [], allowed_types: ["car"] },
    ], movements: [], stop_lines: [], signal_groups: [] },
    arrivals: [{ id: "ego", tick: 1, type: "car", start_lane_id: "approach", end_lane_id: "exit", desired_mps: 5 }],
    weather: { ambient: [
      { tick: 0, until_tick: 2, condition: "clear" }, { tick: 2, until_tick: 6, condition: "fog", visibility_m: 18 },
    ] },
    range_sensors: { sensors: [{ id: "roof", type: "lidar", mount: { agent_id: "ego", position_m: [0, 0, 1] },
      range_m: 30, period_ticks: 1, latency_ticks: 2, azimuths_rad: [0],
      fog_backscatter: { range_bin_m: 2, backscatter_fraction: 0.25 } }],
    obstacles: [{ id: "wall", min_m: [19, -2, 0], max_m: [20, 2, 3] }] },
  };
  const world = new CorridorWorld();
  const initial = world.reset(scenario);
  const observations = [initial];
  const frames = [{ tick: 0, agents: initial.agents }];
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const { observation, events } = world.step();
    observations.push(observation);
    frames.push({ tick, agents: observation.agents, events: events.filter(event => event.type === "spawn" || event.type === "despawn") });
  }
  assert.deepEqual(observations.map(({ range_measurements }) => range_measurements.map(row => [row.tick, row.available_tick])),
    [[], [], [[0, 2]], [[1, 3]], [[2, 4]], [[3, 5]]]);
  const [firstReturn] = observations[3].range_measurements;
  assert.equal(firstReturn.pose.position_m[0], observations[1].agents[0].position_m[0]);
  assert(firstReturn.pose.position_m[0] < observations[3].agents[0].position_m[0]);
  assert.equal(firstReturn.points.length, 1);
  assert.equal(firstReturn.points[0].return_kind, undefined);
  assert(observations[4].range_measurements[0].points.some(row => row.return_kind === "fog_backscatter"));

  const replay = new ReplayWorld();
  t.after(() => replay.close());
  const played = await replay.reset({ ...scenario, signalIntervals: [], async *frames() { yield* frames; } });
  assert.deepEqual(played.range_measurements, initial.range_measurements);
  for (const expected of observations.slice(1)) {
    const { observation } = await replay.step();
    assert.deepEqual(observation.range_measurements, expected.range_measurements);
  }
  assert.deepEqual(world.reset(scenario).range_measurements, []);
  assert.deepEqual(world.step().observation.range_measurements, []);
  assert.deepEqual(world.step().observation.range_measurements, observations[2].range_measurements);
});

const fogBackscatter = { range_bin_m: 1, backscatter_fraction: 0.5 };
const uniformFog = compileWeather({ ambient: { condition: "fog", visibility_m: Math.log(20) / Math.log(2) } });

test("LiDAR fog backscatter integrates two-way transmission within bins up to the closest solid", () => {
  const near = { id: "near", min_m: [2.5, -1, 0], max_m: [3, 1, 2] };
  const far = { id: "far", min_m: [4, -2, 0], max_m: [5, 2, 3] };
  const definitions = { sensors: [{ ...lidar, fog_backscatter: fogBackscatter }], obstacles: [far, near] };
  const suite = compileRangeSensors(definitions);
  const [reading] = suite.sample(frame(0), uniformFog);
  assert.deepEqual(reading.points.map(row => [row.range_m, row.return_kind]), [
    [0.5, "fog_backscatter"], [1.5, "fog_backscatter"], [2.25, "fog_backscatter"], [2.5, undefined],
  ]);
  for (const [index, expected] of [0.1875, 0.046875, 0.0078125, 0.03125].entries()) {
    const row = reading.points[index];
    assert.deepEqual(row.position_m, [row.range_m, 0, 0]);
    assert(Math.abs(row.intensity - expected) < 1e-14);
  }
  assert.deepEqual(suite.sample(frame(0), uniformFog), [reading]);

  const threshold = compileRangeSensors({ ...definitions,
    sensors: [{ ...definitions.sensors[0], min_return_intensity: 0.04 }] });
  assert.deepEqual(threshold.sample(frame(0), uniformFog)[0].points.map(row => row.range_m), [0.5, 1.5]);
});

test("opt-in fog returns use uncovered ranges and produce no points on clear empty rays", () => {
  const suite = compileRangeSensors({ sensors: [{ ...lidar, range_m: 4, fog_backscatter: fogBackscatter }] });
  const covered = compileWeather({ ambient: { condition: "fog", visibility_m: 10 }, volumes: [
    { id: "portal", tick: 0, until_tick: 1, min_m: [-1, -2, 0], max_m: [2, 2, 3], shelter_from_ambient: true },
  ] });
  assert.deepEqual(suite.sample(frame(0))[0].points, []);
  assert.deepEqual(suite.sample(frame(0), compileWeather())[0].points, []);
  assert.deepEqual(suite.sample(frame(0), covered)[0].points.map(row => row.range_m), [2.5, 3.5]);
  assert.deepEqual(suite.sample(frame(1), covered)[0].points.map(row => row.range_m), [0.5, 1.5, 2.5, 3.5]);
});

test("a solid shields fog farther along the ray and excludes soft echoes within the solid", () => {
  const fogBehind = compileWeather({ volumes: [{ id: "fog", tick: 0, until_tick: 1, min_m: [4, -1, 0], max_m: [20, 1, 2],
    optical_extinction_per_m: 0.25 }] });
  const sensor = { ...lidar, fog_backscatter: fogBackscatter };
  const obstructed = compileRangeSensors({ sensors: [sensor], obstacles: [wall] });
  assert.deepEqual(obstructed.sample(frame(0), fogBehind)[0].points, [{ beam_index: 0, position_m: [3, 0, 0], range_m: 3, intensity: 1 }]);
  const inside = compileRangeSensors({ sensors: [sensor], obstacles: [
    { id: "solid", min_m: [-1, -1, 0], max_m: [2, 1, 2] },
  ] });
  const [reading] = inside.sample(frame(0), uniformFog);
  assert.deepEqual(reading.points.map(row => [row.range_m, row.return_kind]), [[2, undefined]]);
});

test("fog backscatter rejects invalid configuration and preserves hard-only output when disabled", () => {
  for (const config of [null, {}, { ...fogBackscatter, range_bin_m: 0 }, { ...fogBackscatter, range_bin_m: 1e-9 },
    { ...fogBackscatter, backscatter_fraction: 2 }, { ...fogBackscatter, backscatter_fraction: -1 }]) {
    assert.throws(() => compileRangeSensors({ sensors: [{ ...lidar, fog_backscatter: config }] }), /fog backscatter/i);
  }
  assert.throws(() => compileRangeSensors({ sensors: [{ ...radar, fog_backscatter: fogBackscatter }] }), /fog backscatter/i);
  const baseline = compileRangeSensors({ sensors: [lidar], obstacles: [wall] });
  const disabled = compileRangeSensors({ sensors: [{ ...lidar, fog_backscatter: { ...fogBackscatter, backscatter_fraction: 0 } }], obstacles: [wall] });
  assert.equal(JSON.stringify(disabled.sample(frame(0), uniformFog)), JSON.stringify(baseline.sample(frame(0), uniformFog)));
});
