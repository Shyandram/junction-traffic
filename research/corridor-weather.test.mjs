import assert from "node:assert/strict";
import test from "node:test";

import { compileWeather } from "./corridor-weather.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { compileNativeReplayEnvironment } from "./sumo-native-replay.mjs";

function volume(id, overrides = {}) {
  return { id, min_m: [0, 0, 0], max_m: [10, 10, 10], tick: 3, until_tick: 7, ...overrides };
}

function closeTo(actual, expected) {
  assert(Math.abs(actual - expected) < 1e-12, `${actual} differs from ${expected}`);
}

test("no weather configuration leaves the world clear", () => {
  const weather = compileWeather();
  assert.deepEqual(weather.at(0), { volumes: [] });
  assert.deepEqual(weather.conditionsAt([0, 0, 0], 0), {
    optical_extinction_per_m: 0, grip_scale: 1, rain_mm_h: 0,
  });
  assert.equal(weather.gripAt([1, 1, 1], 0), 1);
  assert.equal(weather.opticalTransmission([1, 1, 1], [10, 10, 10], 0), 1);
});

test("localized bridge fog attenuates the path on the deck while the road below stays clear", () => {
  const weather = compileWeather({ volumes: [volume("bridge", {
    min_m: [7, -2, 3], max_m: [13, 2, 7], optical_extinction_per_m: 0.2, grip_scale: 0.7,
  })] });
  closeTo(weather.opticalTransmission([0, 0, 5], [20, 0, 5], 5), Math.exp(-0.2 * 6));
  closeTo(weather.opticalTransmission([20, 0, 5], [0, 0, 5], 5), Math.exp(-0.2 * 6));
  closeTo(weather.opticalTransmission([8, 0, 5], [10, 0, 5], 5), Math.exp(-0.2 * 2));
  assert.equal(weather.opticalTransmission([0, 0, 0], [20, 0, 0], 5), 1);
  assert.equal(weather.gripAt([10, 0, 5], 5), 0.7);
  assert.equal(weather.gripAt([10, 0, 0], 5), 1);
});

test("spatial overlap adds extinction alongside minimum grip and maximum rainfall", () => {
  const weather = compileWeather({ volumes: [
    volume("fog", { min_m: [-2, -1, -1], max_m: [4, 1, 1], optical_extinction_per_m: 0.2, rain_mm_h: 15, grip_scale: 0.8 }),
    volume("rain", { min_m: [2, -1, -1], max_m: [8, 1, 1], tick: 5, until_tick: 9,
      optical_extinction_per_m: 0.3, rain_mm_h: 35, grip_scale: 0.6 }),
  ] });
  assert.deepEqual(weather.conditionsAt([3, 0, 0], 5), {
    optical_extinction_per_m: 0.5, grip_scale: 0.6, rain_mm_h: 35,
  });
  closeTo(weather.opticalTransmission([0, 0, 0], [10, 0, 0], 5), Math.exp(-(0.2 * 4 + 0.3 * 6)));
  assert.deepEqual(weather.at(2), { volumes: [] });
  assert.deepEqual(weather.at(3).volumes.map(row => row.id), ["fog"]);
  assert.deepEqual(weather.at(5).volumes.map(row => row.id), ["fog", "rain"]);
  assert.deepEqual(weather.at(7).volumes.map(row => row.id), ["rain"]);
  assert.deepEqual(weather.at(9), { volumes: [] });
  assert.deepEqual(weather.at(5).volumes.map(row => row.id), ["fog", "rain"]);
});

test("ray clipping uses three dimensional length and ignores point tangencies", () => {
  const weather = compileWeather({ volumes: [volume("square", { max_m: [2, 2, 2], optical_extinction_per_m: 0.4 })] });
  closeTo(weather.opticalTransmission([-1, -1, -1], [3, 3, 3], 4), Math.exp(-0.4 * 2 * Math.sqrt(3)));
  assert.equal(weather.opticalTransmission([-1, 1, 1], [1, -1, 1], 4), 1);
  assert.equal(weather.opticalTransmission([1, 1, 1], [1, 1, 1], 4), 1);
  assert.equal(weather.opticalTransmission([-1, 2, 1], [3, 2, 1], 4), 1);
  closeTo(weather.opticalTransmission([-1, 0, 1], [3, 0, 1], 4), Math.exp(-0.4 * 2));
});

test("sloping triangular shelters join without a weather seam and respect the roof and portals", () => {
  const shelter = floor_triangle_m => ({ floor_triangle_m, height_m: 3, shelter_from_ambient: true });
  const weather = compileWeather({ ambient: { visibility_m: 20, rain_mm_h: 40, grip_scale: 0.65 }, volumes: [
    volume("left", { min_m: undefined, max_m: undefined, ...shelter([[0, -2, 0], [10, -2, 2], [10, 2, 2]]) }),
    volume("right", { min_m: undefined, max_m: undefined, ...shelter([[0, -2, 0], [10, 2, 2], [0, 2, 0]]) }),
  ] });
  const dry = { optical_extinction_per_m: 0, rain_mm_h: 0, grip_scale: 1 };
  assert.deepEqual(weather.conditionsAt([5, 0, 1.1], 4), dry);
  assert.equal(weather.conditionsAt([5, 0, 4], 4).rain_mm_h, 40);
  assert.equal(weather.conditionsAt([0.5, 3, 0.7], 4).grip_scale, 0.65);
  const start = [-5, 0, 0], end = [15, 0, 4];
  const exposed = Math.hypot(10, 2);
  closeTo(weather.opticalTransmission(start, end, 4), Math.exp(-Math.log(20) * exposed / 20));
  closeTo(weather.opticalTransmission(end, start, 4), Math.exp(-Math.log(20) * exposed / 20));
  const [rain] = weather.rainExposure(start, end, 4);
  assert.equal(rain.rain_mm_h, 40);
  closeTo(rain.distance_m, exposed);
  const state = weather.at(4).volumes[0];
  assert.deepEqual(state.min_m, [0, -2, 0]);
  assert.deepEqual(state.max_m, [10, 2, 5]);
  state.floor_triangle_m[0][0] = 999;
  assert.equal(weather.at(4).volumes[0].floor_triangle_m[0][0], 0);
  assert.throws(() => compileWeather({ volumes: [volume("degenerate", shelter([[0, 0, 0], [1, 1, 0], [2, 2, 1]]))] }),
    /nondegenerate floor triangle/);
});

test("ambient weather composes with local conditions and copies its snapshots", () => {
  const ambient = { condition: "rain", visibility_m: 30, grip_scale: 0.8, rain_mm_h: 6, time_of_day_h: 17.5 };
  const fog = volume("fog", { optical_extinction_per_m: 0.2, grip_scale: 0.65, rain_mm_h: 15 });
  const weather = compileWeather({ ambient, volumes: [fog] });
  closeTo(weather.opticalTransmission([-10, 0, 0], [20, 0, 0], 0), 0.05);
  closeTo(weather.opticalTransmission([-10, 0, 0], [20, 0, 0], 5), 0.05 * Math.exp(-2));
  const inFog = weather.conditionsAt([5, 0, 0], 5);
  assert.equal(inFog.rain_mm_h, 15);
  closeTo(inFog.optical_extinction_per_m, Math.log(20) / 30 + 0.2);
  const outside = weather.driverConditionsAt([-10, 0, 0], 5);
  assert.equal(outside.grip_scale, 0.8);
  closeTo(outside.sight_distance_m, 30);
  assert.deepEqual(weather.driverConditionsAt([5, 0, 0], 5), { grip_scale: 0.65, sight_distance_m: Math.log(20) / inFog.optical_extinction_per_m });
  assert.deepEqual(weather.at(0), { volumes: [], ambient });
  weather.at(0).ambient.rain_mm_h = 100;
  ambient.visibility_m = 100;
  assert.equal(weather.at(0).ambient.rain_mm_h, 6);
  assert.equal(weather.at(0).ambient.visibility_m, 30);
});

test("overlapping shelters cut ambient exposure once and preserve interior fog", () => {
  const weather = compileWeather({ ambient: { visibility_m: 30, grip_scale: 0.7, rain_mm_h: 5 }, volumes: [
    volume("tunnel", { min_m: [5, -1, -1], max_m: [20, 1, 3], shelter_from_ambient: true }),
    volume("portal", { min_m: [15, -1, -1], max_m: [25, 1, 3], shelter_from_ambient: true }),
    volume("inner-fog", { min_m: [10, -1, -1], max_m: [14, 1, 1], optical_extinction_per_m: 0.1 }),
  ] });
  const expected = Math.exp(-Math.log(20) / 30 * 10 - 0.4);
  closeTo(weather.opticalTransmission([0, 0, 0], [30, 0, 0], 4), expected);
  closeTo(weather.opticalTransmission([30, 0, 0], [0, 0, 0], 4), expected);
  closeTo(weather.opticalTransmission([6, 0, 0], [9, 0, 0], 4), 1);
  closeTo(weather.opticalTransmission([0, 0, 4], [30, 0, 4], 4), 0.05);
  assert.deepEqual(weather.conditionsAt([11, 0, 0], 4), { optical_extinction_per_m: 0.1, grip_scale: 1, rain_mm_h: 0 });
  assert.deepEqual(weather.driverConditionsAt([8, 0, 0], 4), { grip_scale: 1, sight_distance_m: Infinity });
  assert.equal(weather.at(4).volumes[0].shelter_from_ambient, true);
  assert.equal(weather.gripAt([25, 0, 0], 4), 0.7);
});

test("driving uses surface grip and sees localized fog at eye height", () => {
  const weather = compileWeather({ ambient: { visibility_m: 40 }, volumes: [
    volume("road-film", { min_m: [0, 0, -1], max_m: [10, 10, 0.5], grip_scale: 0.6 }),
    volume("raised-fog", { min_m: [0, 0, 1], max_m: [10, 10, 2], optical_extinction_per_m: 0.1 }),
  ] });
  const driving = weather.driverConditionsAt([1, 1, 0], 5);
  assert.equal(driving.grip_scale, 0.6);
  closeTo(driving.sight_distance_m, Math.log(20) / (Math.log(20) / 40 + 0.1));
});

test("ambient switches at exact ticks and out-of-order queries stay deterministic", () => {
  const weather = compileWeather({ ambient: [
    { tick: 0, until_tick: 5, condition: "clear", time_of_day_h: 16 },
    { tick: 5, until_tick: 10, condition: "fog", visibility_m: 12, time_of_day_h: 17.5 },
  ] });
  assert.deepEqual(weather.at(5), { volumes: [], ambient: { condition: "fog", visibility_m: 12, time_of_day_h: 17.5 } });
  assert.deepEqual(weather.at(10), { volumes: [] });
  assert.deepEqual(weather.at(4), { volumes: [], ambient: { condition: "clear", time_of_day_h: 16 } });
  assert.deepEqual(weather.driverConditionsAt([1, 1, 1], 4), { grip_scale: 1, sight_distance_m: Infinity });
  closeTo(weather.opticalTransmission([0, 0, 0], [12, 0, 0], 5), 0.05);
  assert.equal(weather.opticalTransmission([0, 0, 0], [12, 0, 0], 10), 1);
});

test("ray rainfall uses the maximum active local rain and clips overlapping shelters in three dimensions", () => {
  const box = (id, start, end, fields) => volume(id, { min_m: [start, -2, 0], max_m: [end, 2, 3], ...fields });
  const weather = compileWeather({ ambient: { rain_mm_h: 10 }, volumes: [
    box("cover-a", 5, 35, { shelter_from_ambient: true }),
    box("cover-b", 25, 45, { shelter_from_ambient: true }),
    box("rain-a", 20, 60, { rain_mm_h: 30 }),
    box("rain-b", 40, 80, { rain_mm_h: 50 }),
  ] });
  const from = [0, 0, 1], to = [100, 0, 1];
  const expected = [{ rain_mm_h: 10, distance_m: 25 }, { rain_mm_h: 30, distance_m: 20 }, { rain_mm_h: 50, distance_m: 40 }];
  for (const endpoints of [[from, to], [to, from]]) {
    const spans = weather.rainExposure(...endpoints, 5);
    assert.deepEqual(spans.map(row => row.rain_mm_h), expected.map(row => row.rain_mm_h));
    for (const [index, row] of spans.entries()) closeTo(row.distance_m, expected[index].distance_m);
  }
  assert.deepEqual(weather.rainExposure([0, 0, 3], [100, 0, 3], 5), [{ rain_mm_h: 10, distance_m: 100 }]);
  assert.deepEqual(weather.rainExposure(from, to, 7), [{ rain_mm_h: 10, distance_m: 100 }]);
  assert.deepEqual(weather.rainExposure(from, from, 5), []);
});

test("weather snapshots and supplied arrays can be mutated without changing the compiled model", () => {
  const row = volume("wet", { grip_scale: 0.6 });
  const weather = compileWeather({ volumes: [row] });
  row.min_m[0] = 100;
  row.grip_scale = 1;
  const first = weather.at(4);
  first.volumes[0].max_m[0] = -10;
  first.volumes.length = 0;
  assert.deepEqual(weather.at(4), { volumes: [volume("wet", {
    optical_extinction_per_m: 0, grip_scale: 0.6, rain_mm_h: 0,
  })] });
  assert.equal(weather.gripAt([0, 1, 1], 4), 0.6);
  assert.equal(weather.gripAt([10, 1, 1], 4), 1);
});

test("invalid spatial, temporal and weather inputs are rejected", () => {
  for (const config of [null, {}, { volumes: [volume("a"), volume("a")] }]) {
    assert.throws(() => compileWeather(config));
  }
  for (const invalid of [
    { id: "" }, { min_m: [0, 0] }, { max_m: [0, 1, 1] }, { max_m: [1, Infinity, 1] },
    { tick: -1 }, { tick: 3.5 }, { until_tick: 3 }, { until_tick: Infinity },
    { optical_extinction_per_m: -0.1 }, { optical_extinction_per_m: NaN },
    { grip_scale: 0 }, { grip_scale: 1.1 }, { rain_mm_h: -1 }, { rain_mm_h: null }, { shelter_from_ambient: "true" },
  ]) assert.throws(() => compileWeather({ volumes: [volume("a", invalid)] }));
  for (const ambient of [null, {}, [], { visibility_m: 0 }, { visibility_m: 1e-323 }, { cloud_cover: 1.1 }, { time_of_day_h: 24 },
    { grip_scale: 0 }, { rain_mm_h: -1 }, { surface: "" }, { visibility: 12 },
    [{ tick: 4, until_tick: 5, condition: "fog" }, { tick: 3, until_tick: 7, condition: "clear" }],
    [{ tick: 2, until_tick: 2, condition: "fog" }], [{ condition: "fog" }],
  ]) assert.throws(() => compileWeather({ volumes: [], ambient }), /ambient/i);
  const weather = compileWeather();
  assert.throws(() => weather.at(-1), /tick/i);
  assert.throws(() => weather.gripAt([1, 1, NaN], 0), /point/i);
  assert.throws(() => weather.opticalTransmission([0, 0, 0], [0, 0], 0), /endpoint/i);
});

const drying = { tick: 10, until_tick: 30, initial_water_film_mm: 2, drainage_time_ticks: 10,
  evaporation_mm_per_tick: 0.1, wet_grip_scale: 0.75 };

test("ambient rain and fog stop at the configured tick while surface grip recovers as the film decays", () => {
  const ambient = [
    { tick: 0, until_tick: 10, condition: "rain", rain_mm_h: 12, visibility_m: 20, grip_scale: 0.65, water_film_mm: 2 },
    { tick: 10, until_tick: 30, condition: "clear", rain_mm_h: 0 },
  ];
  const weather = compileWeather({ ambient, surface_drying: drying });
  const from = [0, 0, 0], to = [20, 0, 0];
  closeTo(weather.opticalTransmission(from, to, 9), 0.05);
  assert.deepEqual(weather.rainExposure(from, to, 9), [{ rain_mm_h: 12, distance_m: 20 }]);
  assert.equal(weather.gripAt(from, 9), 0.65);

  assert.equal(weather.opticalTransmission(from, to, 10), 1);
  assert.deepEqual(weather.rainExposure(from, to, 10), []);
  assert.deepEqual(weather.at(10).ambient, { condition: "clear", rain_mm_h: 0, water_film_mm: 2, grip_scale: 0.75 });
  assert.deepEqual(weather.driverConditionsAt(from, 10), { grip_scale: 0.75, sight_distance_m: Infinity });

  const remaining = 3 / Math.E - 1;
  const grip = 1 - remaining / 8;
  closeTo(weather.at(20).ambient.water_film_mm, remaining);
  closeTo(weather.gripAt(from, 20), grip);
  assert.deepEqual(weather.conditionsAt(from, 23), { optical_extinction_per_m: 0, grip_scale: 1, rain_mm_h: 0, water_film_mm: 0 });
  assert.deepEqual(weather.at(30), { volumes: [] });
  closeTo(weather.conditionsAt(from, 20).water_film_mm, remaining);
  assert.equal(weather.at(10).ambient.water_film_mm, 2);
});

test("an elevated shelter clears the background film only inside the tunnel and retains local grip", () => {
  const weather = compileWeather({ ambient: { condition: "clear", grip_scale: 0.88 }, surface_drying: drying, volumes: [
    volume("tunnel", { min_m: [0, -2, 3], max_m: [10, 2, 7], tick: 0, until_tick: 30, shelter_from_ambient: true }),
    volume("wet-patch", { min_m: [3, -1, 3], max_m: [4, 1, 3.5], tick: 0, until_tick: 30, grip_scale: 0.55,
      rain_mm_h: 2, optical_extinction_per_m: 0.05 }),
  ] });
  const over = [3.5, 0, 3.2], under = [3.5, 0, 0], dryTunnel = [5, 0, 3.2];
  assert.deepEqual(weather.conditionsAt(over, 10), { optical_extinction_per_m: 0.05, grip_scale: 0.55, rain_mm_h: 2, water_film_mm: 0 });
  assert.deepEqual(weather.conditionsAt(dryTunnel, 10), { optical_extinction_per_m: 0, grip_scale: 1, rain_mm_h: 0, water_film_mm: 0 });
  assert.deepEqual(weather.conditionsAt(under, 10), { optical_extinction_per_m: 0, grip_scale: 0.75, rain_mm_h: 0, water_film_mm: 2 });
  assert.equal(weather.gripAt(under, 20), 0.88);
  assert.equal(weather.opticalTransmission([-3, 0, 3.5], [12, 0, 3.5], 10), 1);
  closeTo(weather.opticalTransmission([-3, 0, 3.25], [12, 0, 3.25], 10), Math.exp(-0.05));
});

test("surface drying validates a single precipitation-free episode and handles zero initial film", () => {
  for (const invalid of [null, [], {}, { ...drying, tick: -1 }, { ...drying, until_tick: 10 }, { ...drying, until_tick: Infinity },
    { ...drying, initial_water_film_mm: -1 }, { ...drying, drainage_time_ticks: 0 }, { ...drying, evaporation_mm_per_tick: -1 },
    { ...drying, wet_grip_scale: 0 }, { ...drying, drainage_time_s: 60 }]) {
    assert.throws(() => compileWeather({ surface_drying: invalid }), /surface_drying/i);
  }
  for (const rates of [{ rain_mm_h: 1 }, { snow_mm_h: 1 }]) {
    assert.throws(() => compileWeather({ surface_drying: drying,
      ambient: [{ tick: 29, until_tick: 32, ...rates }] }), /precipitation/i);
  }
  const weather = compileWeather({ surface_drying: { ...drying, initial_water_film_mm: 0 },
    ambient: [{ tick: 30, until_tick: 32, rain_mm_h: 1 }] });
  assert.deepEqual(weather.at(10), { volumes: [], ambient: { water_film_mm: 0, grip_scale: 1 } });
  assert.deepEqual(weather.at(30), { volumes: [], ambient: { rain_mm_h: 1 } });
});

test("native replay computes historical film at sampled ticks without advancing the intervening steps", () => {
  const config = { surface_drying: { ...drying, evaporation_mm_per_tick: undefined } };
  const applyWeather = compileNativeReplayEnvironment({ weather: config }, 5, 30);
  for (const tick of [10, 25, 20, 15]) {
    const observation = { tick, time_ns: tick * 100_000_000, agents: [] };
    applyWeather(observation);
    const film = 2 * Math.exp(-(tick - 10) / 10);
    closeTo(observation.weather.ambient.water_film_mm, film);
    closeTo(observation.weather.ambient.grip_scale, 1 - film / 8);
  }
});

test("the shared corridor applies film grip to vehicle acceleration while publishing clear atmospheric weather", () => {
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: "road-drying", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 4, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      { id: "road", centerline_m: [[0, 0, 0], [80, 0, 0]], successors: [], allowed_types: ["car"] },
    ], movements: [], stop_lines: [], signal_groups: [] },
    arrivals: [{ id: "vehicle", tick: 1, type: "car", start_lane_id: "road", end_lane_id: "road", desired_mps: 5 }],
    weather: { ambient: { condition: "clear", rain_mm_h: 0 } },
  };
  const dry = new CorridorWorld();
  const wet = new CorridorWorld();
  dry.reset(scenario);
  wet.reset({ ...scenario, weather: { ...scenario.weather, surface_drying: { ...drying, tick: 1, wet_grip_scale: 0.5 } } });
  dry.step();
  const admitted = wet.step();
  assert.equal(admitted.observation.weather.ambient.rain_mm_h, 0);
  assert.equal(admitted.observation.weather.ambient.water_film_mm, 2);
  const dryStart = dry.step().applied_actions.vehicle.acceleration_mps2;
  const wetStart = wet.step().applied_actions.vehicle.acceleration_mps2;
  assert(dryStart > 0);
  closeTo(wetStart, dryStart / 2);
});
