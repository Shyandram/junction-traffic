import assert from "node:assert/strict";
import { test } from "node:test";

import { SERIES_KEYS, timeSeriesSvg } from "./experiment-timeseries.js";

const attrs = tag => Object.fromEntries([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
const tags = (svg, name) => [...svg.matchAll(new RegExp(`<${name}\\b[^>]*>`, "g"))].map(m => attrs(m[0]));
const polylines = svg => tags(svg, "polyline").map(p => p.points.split(" ").map(pair => pair.split(",").map(Number)));

const a = { label: "corner.c = 6", points: [{ t_end_s: 5, speed_kmh: 10, flow_veh_h: 0, queue_m: 0 }, { t_end_s: 10, speed_kmh: 30, flow_veh_h: 720, queue_m: 8 }, { t_end_s: 15, speed_kmh: 20, flow_veh_h: 360, queue_m: 4 }] };
const b = { label: "corner.c = 12", points: [{ t_end_s: 5, speed_kmh: 15, flow_veh_h: 0, queue_m: 2 }, { t_end_s: 10, speed_kmh: 25, flow_veh_h: 360, queue_m: 6 }, { t_end_s: 15, speed_kmh: 25, flow_veh_h: 360, queue_m: 6 }] };

test("one line per design point, x from time and y from the chosen measure, both linear", () => {
  const svg = timeSeriesSvg({ series: [a, b], key: "speed_kmh" });
  const [first, second] = polylines(svg);
  assert.equal(first.length, 3);
  assert.equal(second.length, 3);
  // equal time steps are equal pixel steps; the same time is the same x on both lines
  assert.ok(Math.abs((first[1][0] - first[0][0]) - (first[2][0] - first[1][0])) < 0.02);
  assert.deepEqual(first.map(p => p[0]), second.map(p => p[0]));
  // y grows upwards: speed 30 is above (smaller y than) speed 10, and 20 sits halfway between at the right scale
  assert.ok(first[1][1] < first[2][1] && first[2][1] < first[0][1]);
  assert.ok(Math.abs((first[0][1] - first[2][1]) / (first[0][1] - first[1][1]) - 0.5) < 0.01);
  // the second line's 25 lies between 20 and 30 of the first
  assert.ok(second[1][1] < first[2][1] && second[1][1] > first[1][1]);
});

test("the chart is titled with the measure and unit, lists every design point and names the time axis", () => {
  const svg = timeSeriesSvg({ series: [a, b], key: "queue_m" });
  assert.match(svg, /最大排隊長度（m）/);
  assert.match(svg, /corner\.c = 6/);
  assert.match(svg, /corner\.c = 12/);
  assert.match(svg, /模擬時間（s）/);
  assert.ok(SERIES_KEYS.speed_kmh.unit === "km/h" && SERIES_KEYS.flow_veh_h.unit === "veh/h" && SERIES_KEYS.queue_m.unit === "m");
  // queue is plotted from 0 so a short queue does not look like a long one
  const ticks = [...svg.matchAll(/<text x="[\d.]+" y="[\d.]+" text-anchor="end">([^<]*)<\/text>/g)].map(m => m[1]);
  assert.ok(ticks.includes("0"));
});

test("a missing value breaks the line instead of drawing a zero", () => {
  const gap = { label: "g", points: [{ t_end_s: 5, speed_kmh: 10 }, { t_end_s: 10, speed_kmh: null }, { t_end_s: 15, speed_kmh: 12 }, { t_end_s: 20, speed_kmh: 14 }] };
  const lines = polylines(timeSeriesSvg({ series: [gap], key: "speed_kmh" }));
  assert.deepEqual(lines.map(line => line.length), [2]);   // the run of 2 points after the gap; the lone point before it is a dot
  assert.equal(tags(timeSeriesSvg({ series: [gap], key: "speed_kmh" }), "circle").length, 1);
});

test("text from data is escaped, an empty chart says so", () => {
  const svg = timeSeriesSvg({ series: [{ label: "<img src=x onerror=alert(1)>", points: a.points }], key: "flow_veh_h" });
  assert.ok(!svg.includes("<img"));
  assert.match(svg, /&lt;img/);
  const none = timeSeriesSvg({ series: [{ label: "x", points: [] }], key: "speed_kmh" });
  assert.match(none, /沒有資料/);
  assert.equal(tags(none, "polyline").length, 0);
});
