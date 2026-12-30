import test from "node:test";
import assert from "node:assert/strict";
import { localResults, speedUnit, speedNumber, speedText, stepSpeed } from "./units.js";
import { bodySpeedSvg, collisionChartSvg } from "./ui/mechanics-charts.js";
import { timeSeriesSvg } from "./ui/experiment-timeseries.js";
import { driveRows, driveStrip } from "./drive-info.js";
import { speedReading } from "./render/cockpit.js";

const MPH = 0.44704;

test("Great Britain and the United States read miles, everywhere else kilometres", () => {
  assert.deepEqual(["GB", "US", "TW", "other", null, undefined].map(speedUnit), ["mph", "mph", "km/h", "km/h", "km/h", "km/h"]);
  assert.equal(speedNumber(30 * MPH, "US"), 30);
  assert.equal(speedNumber(13.89, "TW"), 50);
  assert.equal(speedNumber(undefined, "GB"), null);
  assert.equal(speedText(30 * MPH, "GB"), "30 mph");
  assert.equal(speedText(30 * MPH, "TW"), "48 km/h");
});

test("the dashboard and the panel are one rule", () => {
  for (const country of ["GB", "US", "TW", null]) {
    assert.deepEqual(speedReading(11, country), { value: speedNumber(11, country), unit: speedUnit(country) }, String(country));
  }
});

test("the panel and the phone's strip read in the place's unit", () => {
  const observation = { ego: { speed_mps: 25 * MPH }, objects: [],
    route: { speed_limit_mps: 30 * MPH, speed_limit_basis: "map", leader: { gap_m: 7, speed_mps: 20 * MPH }, around_m: 100 } };
  const value = (rows, name) => rows.find(row => row[0] === name)[1];
  const rows = driveRows(observation, "US");
  assert.equal(value(rows, "車速"), "25 mph");
  assert.equal(value(rows, "速限"), "30 mph（地圖標示）");
  assert.match(value(rows, "前車"), /20 mph$/);
  assert.doesNotMatch(rows.map(row => row[1]).join(), /km\/h/);
  assert.deepEqual([driveStrip(observation, { country: "GB" })].map(s => [s.speed, s.limit, s.unit])[0], ["25", "30", "mph"]);
  assert.equal(driveStrip(observation, { country: "TW" }).unit, "km/h");
});

test("a step is five of the unit to a round five, and stops at the limit on the way", () => {
  const miles = v => Math.round(v / MPH * 1000) / 1000, kilometres = v => Math.round(v * 3.6 * 1000) / 1000;
  assert.equal(miles(stepSpeed(30 * MPH, 1, "US")), 35);
  assert.equal(miles(stepSpeed(31.07 * MPH, -1, "US")), 25);
  assert.equal(miles(stepSpeed(27.2 * MPH, 1, "US")), 30);
  assert.equal(kilometres(stepSpeed(47 / 3.6, 1, "TW")), 50);
  assert.equal(kilometres(stepSpeed(47 / 3.6, -1, "TW")), 40);
  // a limit that is no multiple of five (an assumed 50 km/h is 31 mph) is a stop of its own, both ways
  const limit = 50 / 3.6;
  assert.equal(miles(stepSpeed(30 * MPH, 1, "US", limit)), 31.069);
  assert.equal(miles(stepSpeed(limit, 1, "US", limit)), 35);
  assert.equal(miles(stepSpeed(35 * MPH, -1, "US", limit)), 31.069);
  assert.equal(miles(stepSpeed(limit, -1, "US", limit)), 25);
  // a limit of 30 mph is 30
  assert.equal(miles(stepSpeed(25 * MPH, 1, "GB", 13.4112)), 30);
  assert.equal(speedNumber(stepSpeed(25 * MPH, 1, "GB", 13.41), "GB"), 30);
  assert.equal(stepSpeed(0, -1, "GB"), 0);
});

test("charts and results read the country's unit; kilometre countries see the numbers as written", () => {
  const data = { experiment: { id: "x" }, summary: { points: [{ metrics: {
    "traffic.mean_speed_kmh": { n: 2, mean: 16.09344, sd: 1.609344, ci95: [0, 32.18688], min: 0, max: 32.18688, unit: "km/h" },
    averageSpeed: { n: 1, mean: 0.44704 * 30, sd: null, ci95: null, min: 0.44704 * 30, max: 0.44704 * 30, unit: "m/s" },
    completed: { n: 1, mean: 7, unit: "count" } } }], paired: { baseline: 0, points: [{ design_point: 1, metrics: { averageSpeed: { n: 2, mean: -0.44704, unit: "m/s" } } }] } },
    runs: [{ run_id: "r", metrics: [{ name: "traffic.mean_speed_kmh", value: 1.609344, unit: "km/h" }, { name: "x", value: null, unit: "km/h" }] }] };
  const before = structuredClone(data);
  assert.equal(localResults(data, "TW"), data);
  const gb = localResults(data, "GB"), m = gb.summary.points[0].metrics;
  assert.deepEqual(data, before, "what was read is left as it is");
  const near = (got, want) => assert.ok(Math.abs(got - want) < 1e-9, `${got} ${want}`);
  near(m["traffic.mean_speed_kmh"].mean, 10); near(m["traffic.mean_speed_kmh"].sd, 1); near(m["traffic.mean_speed_kmh"].ci95[1], 20);
  near(m.averageSpeed.mean, 30);
  assert.equal(m["traffic.mean_speed_kmh"].unit, "mph"); assert.equal(m.averageSpeed.unit, "mph"); assert.equal(m.averageSpeed.sd, null);
  assert.equal(m.completed.mean, 7);
  const dist = localResults({ ...data, requestedMetric: "averageSpeed", series: [{ design_point: 1, values: [0.44704 * 30, null] }] }, "GB").series;
  near(dist[0].values[0], 30); assert.equal(dist[0].values[1], null);
  near(gb.summary.paired.points[0].metrics.averageSpeed.mean, -1);
  near(gb.runs[0].metrics[0].value, 1); assert.equal(gb.runs[0].metrics[0].unit, "mph"); assert.equal(gb.runs[0].metrics[1].value, null);
});

test("the charts' axes carry the country's unit", () => {
  const curves = { participants: [{ id: "a", speed: [{ t_s: 0, v: 0.44704 * 30 }, { t_s: 1, v: 0.44704 * 30 }], decel: [], disp: [] }] };
  assert.match(collisionChartSvg({ curves, chart: "speed", country: "US" }), /[Ss]peed \(mph\)/u);
  assert.match(collisionChartSvg({ curves, chart: "speed" }), /Speed \(km\/h\)/u);
  const people = [{ kind: "pedestrian", id: "p", curve: [{ t_s: 0, v: 1 }, { t_s: 1, v: 2 }] }];
  assert.match(bodySpeedSvg({ people, country: "GB" }), /[Ss]peed \(mph\)/u);
  const series = [{ label: "p", points: [{ t_end_s: 10, speed_kmh: 16.09344 }, { t_end_s: 20, speed_kmh: 32.18688 }] }];
  const gb = timeSeriesSvg({ series, key: "speed_kmh", country: "GB" });
  assert.match(gb, /平均速度（mph）/u);
  assert.match(gb, />20<\/text>/);
  assert.match(timeSeriesSvg({ series, key: "speed_kmh" }), /平均速度（km\/h）/u);
});

test("what is typed follows the country, is stored in SI, and comes back the same", async () => {
  const { typedUnit, toTyped, toStored, typedRange } = await import("./units.js");
  assert.deepEqual([typedUnit("speed", "TW").unit, typedUnit("speed", "GB").unit, typedUnit("speed", "US").unit, typedUnit("speed", null).unit], ["km/h", "mph", "mph", "km/h"]);
  assert.deepEqual([typedUnit("distance", "TW").unit, typedUnit("distance", "GB").unit, typedUnit("distance", "US").unit, typedUnit("distance", "other").unit], ["公尺", "碼", "英尺", "公尺"]);
  for (const country of ["GB", "US", "TW"]) {
    for (let typed = 1; typed <= 5000; typed++) {
      assert.equal(toTyped(toStored(typed, "speed", country, { whole: true }), "speed", country), typed, `${country} speed ${typed}`);
      assert.equal(toTyped(toStored(typed, "distance", country), "distance", country), typed, `${country} distance ${typed}`);
      assert.equal(toTyped(toStored(-typed, "distance", country), "distance", country), -typed);
    }
  }
  assert.equal(toStored(150.5, "distance", "TW"), 150.5, "metric is stored as typed");
  // The limits in the typed unit never let a value through that the stored limits refuse.
  const range = typedRange([10, 36], "speed", "US", { whole: true });
  assert.deepEqual(range, [7, 22]);
  assert.ok(toStored(range[0], "speed", "US", { whole: true }) >= 10 && toStored(range[1], "speed", "US", { whole: true }) <= 36);
});

test("results show the speed and distance settings in the units they were typed in", async () => {
  const { localResults, toStored } = await import("./units.js");
  const stored = toStored(18, "speed", "US", { whole: true });
  const shown = localResults({ experiment: { names: { crashKmh: "追撞後車初速（km/h）", half: "半寬（公尺）" } },
    summary: { points: [{ values: { crashKmh: stored, half: 152.4, trips: 4 } }] }, runs: [{ parameters: { crashKmh: stored } }] }, "US");
  assert.deepEqual(shown.experiment.names, { crashKmh: "追撞後車初速（mph）", half: "半寬（英尺）" });
  assert.deepEqual(shown.summary.points[0].values, { crashKmh: 18, half: 500, trips: 4 });
  assert.deepEqual(shown.runs[0].parameters, { crashKmh: 18 });
});
