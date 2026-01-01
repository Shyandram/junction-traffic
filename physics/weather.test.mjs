import assert from "node:assert/strict";
import test from "node:test";

import { TrafficPhysics } from "./traffic.js";
import { WeatherModel } from "./weather.js";

const stormThenClear = [
  { t: 0, condition: "heavy_rain" },
  { t: 1, condition: "heavy_rain" },
  { t: 1, condition: "clear" },
];

test("configurable post-rain runoff preserves a wet road and reduces available tyre grip", () => {
  const standard = new TrafficPhysics({ weather: { timeline: stormThenClear } });
  const slowDraining = new TrafficPhysics({ weather: { timeline: stormThenClear,
    surface_drying: { drainage_time_s: 1200, evaporation_mm_h: 0 } } });
  const agent = { x: 0, y: 0, z: 0, road_class: "rural" };
  const before = slowDraining.ambient;
  assert.deepEqual(before, standard.ambient);

  const usual = standard.update(301, 300);
  const persistent = slowDraining.update(301, 300);
  assert.equal(persistent.rain_mm_h, 0);
  assert.equal(persistent.visibility_m, usual.visibility_m);
  assert.equal(usual.surface, "damp");
  assert.equal(usual.water_film_mm, 0.17);
  assert.equal(persistent.surface, "wet");
  assert.equal(persistent.water_film_mm, 1.71);
  assert.ok(slowDraining.friction(agent, 22).peak < standard.friction(agent, 22).peak);
});

test("combined runoff and evaporation give the same clear-weather film across step sizes", () => {
  const weather = { timeline: stormThenClear, surface_drying: { drainage_time_s: 600, evaporation_mm_h: 3.6 } };
  const oneStep = new WeatherModel(weather);
  const manySteps = new WeatherModel(weather);
  assert.equal(oneStep.update(301, 300).water_film_mm, 1.1);
  for (let t = 11; t <= 301; t += 10) manySteps.update(t, 10);
  assert.deepEqual(manySteps.ambient(), oneStep.ambient());
  assert.equal(oneStep.update(1801, 1500).water_film_mm, 0);
  assert.equal(oneStep.surface(), "dry");
});

test("invalid runoff or evaporation settings fail during construction", () => {
  for (const surface_drying of [null, [], false, { drainage_time_s: 0 }, { drainage_time_s: -1 },
    { drainage_time_s: Infinity }, { evaporation_mm_h: -1 }, { evaporation_mm_h: "3.6" }]) {
    assert.throws(() => new WeatherModel({ surface_drying }), /surface_drying/);
  }
});
