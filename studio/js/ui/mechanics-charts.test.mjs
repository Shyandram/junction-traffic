import assert from "node:assert/strict";
import test from "node:test";

import { bodySpeedSvg, collisionChartSvg, lineChartSvg, messageSvg, sensorScatterSvg, sensorTimelineSvg, weatherTimelineSvg } from "./mechanics-charts.js";

const count = (svg, pattern) => (svg.match(pattern) ?? []).length;
const curves = {
  participants: [
    { id: "a", speed: [{ t_s: -0.2, v: 10 }, { t_s: 0, v: 10 }, { t_s: 0.1, v: 4 }], decel: [{ t_s: 0.05, v: 60 }], disp: [{ t_s: 0, v: 0 }, { t_s: 0.1, v: 0.4 }] },
    { id: "b<x>", speed: [{ t_s: -0.2, v: 0 }, { t_s: 0.1, v: 2 }], decel: [], disp: [] },
  ],
};

test("collision charts: units on every axis, a marker at the contact, labels escaped", () => {
  const speed = collisionChartSvg({ curves, chart: "speed" });
  assert.match(speed, /Speed \(km\/h\)/u);
  assert.match(speed, /Time from impact \(s\)/u);
  assert.match(speed, /Impact<\/text>/u);
  assert.equal(count(speed, /<polyline/g), 2);
  assert.ok(!speed.includes("b<x>"));
  assert.match(speed, /B · b&lt;x&gt;/u);
  // 10 m/s is 36 km/h: the y ticks are in km/h (the data go up to 36), not in m/s.
  const ticks = [...speed.matchAll(/text-anchor="end">([^<]*)</g)].map(m => Number(m[1]));
  assert.ok(ticks.includes(30), ticks.join(","));
  const decel = collisionChartSvg({ curves, chart: "decel" });
  assert.match(decel, /Deceleration \(m\/s²\)/u);
  // One decel point only: a dot (with a title), no line; the other party has no decel and gets no mark.
  assert.equal(count(decel, /<circle/g), 1);
  assert.equal(count(decel, /<polyline/g), 0);
  assert.match(collisionChartSvg({ curves, chart: "disp" }), /Displacement \(m/u);
  assert.throws(() => collisionChartSvg({ curves, chart: "nope" }), /Unknown/);
});

test("collision charts without data say why instead of drawing an empty frame", () => {
  const empty = collisionChartSvg({ curves: { participants: [{ id: "a", speed: [], decel: [], disp: [] }] }, chart: "speed" });
  assert.match(empty, /Too few frames/u);
  assert.equal(count(empty, /<polyline/g), 0);
  assert.match(collisionChartSvg({ curves: null, chart: "decel" }), /Too few frames/u);
  assert.match(bodySpeedSvg({ people: [] }), /Body speed unavailable/u);
});

test("body speed chart converts m/s to km/h and names riders and pedestrians", () => {
  const svg = bodySpeedSvg({ people: [{ kind: "pedestrian", id: "p", curve: [{ t_s: 0, v: 8 }, { t_s: 0.1, v: 5 }] }, { kind: "rider", id: "m-rider", curve: [{ t_s: 0, v: 6 }, { t_s: 0.5, v: 2 }] }] });
  assert.match(svg, /Pedestrian p/u);
  assert.match(svg, /Rider m-rider/u);
  assert.match(svg, /Body speed \(km\/h\)/u);
  assert.equal(count(svg, /<polyline/g), 2);
});

test("lineChartSvg breaks the line at a missing value and handles one flat value", () => {
  const svg = lineChartSvg({ lines: [{ label: "x", points: [{ x: 0, y: 1 }, { x: 1, y: 2 }, { x: 2, y: null }, { x: 3, y: 3 }, { x: 4, y: 4 }] }], xTitle: "t \(s\)", yTitle: "y \(m\)" });
  assert.equal(count(svg, /<polyline/g), 2);
  const flat = lineChartSvg({ lines: [{ label: "x", points: [{ x: 1, y: 5 }] }], xTitle: "t \(s\)", yTitle: "y \(m\)" });
  assert.equal(count(flat, /<circle/g), 1);
  assert.ok(!flat.includes("NaN"));
  assert.ok(!svg.includes("NaN"));
});

test("messageSvg wraps long text inside the width and escapes it", () => {
  const svg = messageSvg("<b>" + "很長的說明".repeat(20), { width: 300 });
  assert.ok(count(svg, /<text /g) > 1);
  assert.ok(!svg.includes("<b>"));
});

const sensors = () => [
  { id: "s1", type: "radar", rated_range_m: 100, unavailable: 0, scans: [
    { t_s: 0, farthest_m: 97, rain_mm_h: 0, fog_per_m: 0, margin_db: 3 }, { t_s: 1, farthest_m: 97, rain_mm_h: 100, fog_per_m: 0, margin_db: 0.5 }, { t_s: 2, farthest_m: null, rain_mm_h: 100, fog_per_m: 0.1, margin_db: null }] },
  { id: "s2", type: "lidar", rated_range_m: 50, unavailable: 0, scans: [{ t_s: 0, farthest_m: 40, rain_mm_h: 0, fog_per_m: 0, margin_db: null }] },
];

test("sensor scatter: one dot per scan, a row for scans without a target, rated range lines, units", () => {
  const svg = sensorScatterSvg({ sensors: sensors() });
  assert.equal(count(svg, /<circle/g), 4);
  assert.match(svg, /No target/u);
  assert.match(svg, /Rainfall \(mm\/h\)/u);
  assert.match(svg, /Farthest real target \(m\)/u);
  assert.match(svg, /s1 rated 100 m/u);
  assert.match(svg, /Radar s1/u);
  assert.match(svg, /LiDAR s2/u);
  // The miss dot is below the plot: its y is larger than that of every other dot.
  const ys = [...svg.matchAll(/<circle cx="[\d.]+" cy="([\d.]+)"/g)].map(m => Number(m[1]));
  assert.equal(Math.max(...ys), ys[2]);
});

test("sensor scatter on the margin and on fog: the margin skips scans without a target; no weather gives a message", () => {
  const margin = sensorScatterSvg({ sensors: sensors(), yKey: "margin_db" });
  assert.equal(count(margin, /<circle/g), 2);
  assert.ok(!margin.includes("No target"));
  assert.match(margin, /Margin \(dB/u);
  const fog = sensorScatterSvg({ sensors: sensors(), xKey: "fog_per_m" });
  assert.match(fog, /Local fog extinction \(1\/m/u);
  const dry = sensors().map(sensor => ({ ...sensor, scans: sensor.scans.map(scan => ({ ...scan, rain_mm_h: null })) }));
  assert.match(sensorScatterSvg({ sensors: dry }), /Weather unavailable/u);
  assert.match(sensorScatterSvg({ sensors: [] }), /No sensor readings/u);
  assert.match(sensorScatterSvg({ sensors: [{ id: "x", type: "radar", scans: [], unavailable: 3 }] }), /No sensor readings/u);
  assert.throws(() => sensorScatterSvg({ sensors: sensors(), xKey: "bad" }), /Unknown/);
});

test("sensor scatter thins a huge replay and keeps every dot inside the frame", () => {
  const scans = Array.from({ length: 9000 }, (_, index) => ({ t_s: index / 10, farthest_m: 50 + (index % 7), rain_mm_h: index % 3 * 20, fog_per_m: 0, margin_db: null }));
  const svg = sensorScatterSvg({ sensors: [{ id: "big", type: "radar", rated_range_m: 100, unavailable: 0, scans }] });
  assert.ok(count(svg, /<circle/g) <= 2500);
  for (const m of svg.matchAll(/<circle cx="([\d.-]+)" cy="([\d.-]+)"/g)) {
    assert.ok(Number(m[1]) >= 0 && Number(m[1]) <= 640 && Number(m[2]) >= 0 && Number(m[2]) <= 300, m[0]);
  }
});

test("sensor and weather timelines", () => {
  const timeline = sensorTimelineSvg({ sensors: sensors() });
  assert.match(timeline, /Simulation time \(s\)/u);
  assert.match(timeline, /Farthest real target \(m\)/u);
  assert.match(timeline, /rated 100 m/u);
  assert.match(sensorTimelineSvg({ sensors: [] }), /No sensor readings/u);
  assert.match(weatherTimelineSvg({ sensors: sensors() }), /Rainfall \(mm\/h\)/u);
  assert.match(weatherTimelineSvg({ sensors: sensors(), key: "fog_per_m" }), /Local fog/u);
  assert.match(weatherTimelineSvg({ sensors: [] }), /Weather unavailable/u);
});
