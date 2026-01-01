import assert from "node:assert/strict";
import test from "node:test";
import { compareRadarClutter, createRadarClutterScenario } from "./corridor-radar-clutter-demo.mjs";
import { compileWeather } from "./corridor-weather.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { compileRangeSensors } from "./range-sensors.mjs";
import { ReplayWorld } from "./replay.mjs";
import { compileNativeReplayEnvironment } from "./sumo-native-replay.mjs";

const radar = {
  id: "roadside-radar", type: "radar", position_m: [0, 0, 1], yaw_rad: 0,
  period_ticks: 1, range_m: 40, half_fov_rad: 0.15, half_vertical_fov_rad: 0.1,
};
const clutter = {
  seed: 42, trials_per_scan: 64, reference_rain_mm_h: 20, probability_at_reference: 1,
};
const noise = { seed: 97, range_half_width_m: 0.5, radial_speed_half_width_mps: 0.3 };
const frame = (tick, agents = []) => ({ tick, time_ns: tick * 100_000_000, agents });
const car = (id, x, y = 0) => ({
  id, type: "car", valid: true, position_m: [x, y, 0], velocity_mps: [-4, 0, 0],
  yaw_rad: 0, length_m: 1, width_m: 0.5, height_m: 2,
});

test("disabled radar settings preserve the original report fields and values", () => {
  const input = frame(2, [car("target", 10)]);
  const ideal = compileRangeSensors({ sensors: [radar] }).sample(input);
  const disabled = compileRangeSensors({ sensors: [{
    ...radar, measurement_error: { seed: 0 }, rain_clutter: { ...clutter, probability_at_reference: 0 },
  }] });
  assert.deepEqual(disabled.sample(input, compileWeather({ ambient: { rain_mm_h: 50 } })), ideal);
  assert.deepEqual(ideal[0].detections, [
    { range_m: 10, azimuth_rad: 0, elevation_rad: 0, radial_speed_mps: -4 },
  ]);
});

test("hard radar errors are bounded and keyed by target, sensor, seed and acquisition tick", () => {
  const sensor = { ...radar, measurement_error: noise };
  const a = car("a", 10, 1.2);
  const b = car("b", 20, -1.2);
  const suite = compileRangeSensors({ sensors: [sensor] });
  const [ideal] = compileRangeSensors({ sensors: [radar] }).sample(frame(6, [a, b]));
  const [measured] = suite.sample(frame(6, [a, b]));
  assert.equal(measured.detections.length, 2);
  for (const [index, observed] of measured.detections.entries()) {
    const expected = ideal.detections[index];
    assert.equal(observed.return_kind, "hard_target");
    assert.equal(observed.azimuth_rad, expected.azimuth_rad);
    assert.equal(observed.elevation_rad, expected.elevation_rad);
    assert(Math.abs(observed.range_m - expected.range_m) <= noise.range_half_width_m);
    assert(Math.abs(observed.radial_speed_mps - expected.radial_speed_mps) <= noise.radial_speed_half_width_mps);
    assert.equal(Object.hasOwn(observed, "actor_id"), false);
  }
  assert.deepEqual(suite.sample(frame(6, [b, a])), [measured]);
  assert.deepEqual(suite.sample(frame(6, [b]))[0].detections, [measured.detections[1]]);
  assert.notDeepEqual(suite.sample(frame(7, [a, b]))[0].detections, measured.detections);
  assert.notDeepEqual(suite.sample(frame(6, [{ ...a, id: "renamed" }, b]))[0].detections, measured.detections);
  assert.notDeepEqual(compileRangeSensors({ sensors: [{ ...sensor, id: "alternate" }] })
    .sample(frame(6, [a, b]))[0].detections, measured.detections);
  assert.notDeepEqual(compileRangeSensors({ sensors: [{ ...sensor, measurement_error: { ...noise, seed: 98 } }] })
    .sample(frame(6, [a, b]))[0].detections, measured.detections);
});

test("hard radar selection and attenuation use the unperturbed geometry", () => {
  const rain_attenuation = { frequency_ghz: 77 };
  const sensor = { ...radar, rain_attenuation, measurement_error: { ...noise, range_half_width_m: 40 } };
  const wall = { id: "wall", min_m: [8, -1, 0], max_m: [9, 0, 3] };
  const obstacles = [wall];
  const agents = [car("visible", 9, 1), car("blocked", 10, -1), car("outside", 41, 1), car("attenuated", 39.98, 0.5)];
  const weather = compileWeather({ ambient: { rain_mm_h: 50 } });
  const [ideal] = compileRangeSensors({ sensors: [{ ...radar, rain_attenuation }], obstacles }).sample(frame(3, agents), weather);
  const [noisy] = compileRangeSensors({ sensors: [sensor], obstacles }).sample(frame(3, agents), weather);
  assert.equal(ideal.detections.length, 1);
  assert.equal(noisy.detections.length, 1);
  assert.equal(noisy.detections[0].rain_attenuation_db, ideal.detections[0].rain_attenuation_db);
  assert.equal(noisy.detections[0].detection_margin_db, ideal.detections[0].detection_margin_db);
  assert(noisy.detections[0].range_m >= 0 && noisy.detections[0].range_m <= radar.range_m);
});

test("rain clutter is dry-weather silent and appears only in visible wet space", () => {
  const sensor = { ...radar, rain_clutter: clutter };
  const barriers = [{ id: "wall", min_m: [25, -20, -20], max_m: [26, 20, 20] }];
  const suite = compileRangeSensors({ sensors: [sensor], obstacles: barriers });
  const weather = compileWeather({ ambient: { rain_mm_h: 20 }, volumes: [
    { id: "tunnel", tick: 1, until_tick: 4, min_m: [-1, -20, -20], max_m: [12, 20, 20], shelter_from_ambient: true },
  ] });
  assert.deepEqual(suite.sample(frame(2), compileWeather())[0].detections, []);
  assert.deepEqual(suite.sample(frame(2))[0].detections, []);
  const [wet] = suite.sample(frame(2, [car("target", 6)]), weather);
  assert.equal(wet.detections[0].return_kind, "hard_target");
  assert.deepEqual(wet.detections[0], {
    range_m: 6, azimuth_rad: 0, elevation_rad: 0, radial_speed_mps: -4, return_kind: "hard_target",
  });
  assert(wet.detections.length > 1);
  for (const measured of wet.detections.slice(1)) {
    const { range_m, azimuth_rad, elevation_rad } = measured;
    const x = range_m * Math.cos(elevation_rad) * Math.cos(azimuth_rad);
    assert.equal(measured.return_kind, "rain_clutter");
    assert(x > 12 && x < 25);
    assert(Math.abs(azimuth_rad) <= radar.half_fov_rad);
    assert(Math.abs(elevation_rad) <= radar.half_vertical_fov_rad);
  }
  assert.deepEqual(suite.sample(frame(2, [car("target", 6)]), weather), [wet]);
});

test("rain intensity gates the same per-scan opportunities", () => {
  const sensor = { ...radar, rain_clutter: clutter };
  const suite = compileRangeSensors({ sensors: [sensor] });
  const light = compileWeather({ ambient: { rain_mm_h: 5 } });
  const heavy = compileWeather({ ambient: { rain_mm_h: 60 } });
  const [lightScan] = suite.sample(frame(5), light);
  const [heavyScan] = suite.sample(frame(5), heavy);
  assert.equal(heavyScan.detections.length, clutter.trials_per_scan);
  assert(lightScan.detections.length > 0 && lightScan.detections.length < heavyScan.detections.length);
  const heavyRanges = new Set(heavyScan.detections.map(row => row.range_m));
  assert(lightScan.detections.every(row => heavyRanges.has(row.range_m)));
  const [reseeded] = compileRangeSensors({ sensors: [{ ...sensor, rain_clutter: { ...clutter, seed: 43 } }] })
    .sample(frame(5), heavy);
  assert.notDeepEqual(reseeded.detections, heavyScan.detections);
});

test("a dynamic body removes only the clutter behind its first surface", () => {
  const sensor = { ...radar, half_fov_rad: 0, half_vertical_fov_rad: 0, rain_clutter: clutter };
  const suite = compileRangeSensors({ sensors: [sensor] });
  const weather = compileWeather({ ambient: { rain_mm_h: 20 } });
  const [empty] = suite.sample(frame(1), weather);
  const [occupied] = suite.sample(frame(1, [car("blocker", 16)]), weather);
  const surviving = empty.detections.filter(row => row.range_m < 15.5);
  assert(surviving.length > 0 && surviving.length < empty.detections.length);
  assert.deepEqual(occupied.detections.filter(row => row.return_kind === "rain_clutter"), surviving);
  assert.deepEqual(occupied.detections.at(-1), {
    range_m: 16, azimuth_rad: 0, elevation_rad: 0, radial_speed_mps: -4, return_kind: "hard_target",
  });
});

test("rain clutter Doppler projects world fall and carrier translation on the sampled ray", () => {
  const { position_m, yaw_rad, ...fields } = radar;
  const sensor = { ...fields, mount: { agent_id: "carrier", position_m, yaw_rad: Math.PI / 2 },
    rain_clutter: { ...clutter, fall_speed_mps: 5 } };
  const carrier = {
    ...car("carrier", 0), yaw_rad: Math.PI / 2, velocity_mps: [0, 6, 0],
  };
  const suite = compileRangeSensors({ sensors: [sensor] });
  const [report] = suite.sample(frame(2, [carrier]), compileWeather({ ambient: { rain_mm_h: 20 } }));
  assert.equal(report.detections.length, clutter.trials_per_scan);
  for (const { azimuth_rad, elevation_rad, radial_speed_mps } of report.detections) {
    const expected = 6 * Math.sin(azimuth_rad) * Math.cos(elevation_rad) - 5 * Math.sin(elevation_rad);
    assert(Math.abs(radial_speed_mps - expected) < 1e-12);
  }
});

test("delayed radar values remain tied to the geometry and rain of the capture tick", () => {
  const sensor = { ...radar, measurement_error: noise, rain_clutter: clutter };
  const delayed = compileRangeSensors({ sensors: [{ ...sensor, latency_ticks: 2 }] });
  const immediate = compileRangeSensors({ sensors: [sensor] });
  const weather = compileWeather({ volumes: [
    { id: "rain", tick: 2, until_tick: 3, min_m: [-1, -50, -50], max_m: [50, 50, 50], rain_mm_h: 30 },
  ] });
  const captured = frame(2, [car("target", 12)]);
  const [expected] = immediate.sample(captured, weather);
  assert(expected.detections.some(row => row.return_kind === "rain_clutter"));
  assert.deepEqual(delayed.sample(captured, weather), []);
  assert.deepEqual(delayed.sample(frame(3), weather), []);
  const [received] = delayed.sample(frame(5, [car("target", 16)]), weather);
  assert.deepEqual(received, { ...expected, available_tick: 5, available_time_ns: 500_000_000 });
  received.detections.length = 0;
  assert.deepEqual(delayed.sample(frame(5), weather)[0].detections, expected.detections);
});

test("closed-loop, recorded, and native replay observations agree on the same synthetic radar frames", async t => {
  const scenario = createRadarClutterScenario();
  const world = new CorridorWorld();
  const observations = [world.reset(scenario)];
  const frames = [{ tick: 0, agents: observations[0].agents }];
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const { observation, events } = world.step();
    observations.push(observation);
    frames.push({ tick, agents: observation.agents, events: events.filter(({ type }) => ["spawn", "despawn"].includes(type)) });
  }
  const [wet] = observations[22].range_measurements;
  assert.equal(wet.tick, 20);
  assert.equal(wet.available_tick, 22);
  assert(wet.detections.some(row => row.return_kind === "hard_target"));
  assert(wet.detections.some(row => row.return_kind === "rain_clutter"));
  assert.equal(observations[82].range_measurements[0].tick, 80);
  assert(observations[82].range_measurements[0].detections.every(row => row.return_kind === "hard_target"));
  const replay = new ReplayWorld();
  t.after(() => replay.close());
  const initial = await replay.reset({ ...scenario, signalIntervals: [], async *frames() { yield* frames; } });
  assert.deepEqual(initial.range_measurements, observations[0].range_measurements);
  for (const expected of observations.slice(1)) {
    const { observation } = await replay.step();
    assert.deepEqual(observation.range_measurements, expected.range_measurements);
  }
  const observeNativeEnvironment = compileNativeReplayEnvironment(scenario, 1, scenario.manifest.duration_ticks);
  for (const expected of observations) {
    const observation = frame(expected.tick, expected.agents);
    observeNativeEnvironment(observation);
    assert.deepEqual(observation.range_measurements, expected.range_measurements);
  }
});

test("the paired demo preserves hard counts and rain clutter beyond the portal", () => {
  const first = compareRadarClutter();
  assert.deepEqual(compareRadarClutter(), first);
  const { dry, wet, tunnel } = first.cases;
  const hardCounts = row => Object.values(row.intervals).map(({ hard_targets }) => hard_targets);
  assert.deepEqual(hardCounts(dry), [9, 23, 0]);
  assert.deepEqual(hardCounts(wet), hardCounts(dry));
  assert.deepEqual(hardCounts(tunnel), hardCounts(dry));
  assert.equal(wet.traffic_sha256, dry.traffic_sha256);
  assert.equal(tunnel.traffic_sha256, dry.traffic_sha256);
  assert.equal(dry.intervals.rain_window.rain_clutter, 0);
  assert.equal(wet.intervals.before_rain.rain_clutter, 0);
  assert.equal(wet.intervals.after_rain.rain_clutter, 0);
  assert.equal(wet.intervals.rain_window.rain_clutter_inside_portal, 136);
  assert.equal(wet.intervals.rain_window.rain_clutter_beyond_portal, 149);
  assert.equal(tunnel.intervals.rain_window.rain_clutter_inside_portal, 0);
  assert.equal(tunnel.intervals.rain_window.rain_clutter_beyond_portal, 149);
});

test("radar optional model settings reject invalid configurations", () => {
  for (const invalid of [
    { measurement_error: { ...noise, seed: -1 } },
    { measurement_error: { ...noise, range_half_width_m: -1 } },
    { measurement_error: { ...noise, radial_speed_half_width_mps: Infinity } },
    { rain_clutter: { ...clutter, trials_per_scan: 4097 } },
    { rain_clutter: { ...clutter, reference_rain_mm_h: 0 } },
    { rain_clutter: { ...clutter, probability_at_reference: 1.01 } },
    { rain_clutter: { ...clutter, fall_speed_mps: -1 } },
  ]) {
    assert.throws(() => compileRangeSensors({ sensors: [{ ...radar, ...invalid }] }), /radar (measurement error|rain clutter)/);
  }
  const lidar = { ...radar, type: "lidar", azimuths_rad: [0] };
  assert.throws(() => compileRangeSensors({ sensors: [{ ...lidar, rain_clutter: clutter }] }), /require radar/i);
  assert.throws(() => compileRangeSensors({ sensors: [{ ...lidar, measurement_error: noise }] }), /require radar/i);
});
