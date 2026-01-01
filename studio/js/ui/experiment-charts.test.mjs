import assert from "node:assert/strict";
import { test } from "node:test";

import { diffBarsSvg, distributionSvg, heatColor, heatmapSvg, quantile, standaloneSvg, svgDownloadHref } from "./experiment-charts.js";

const count = (svg, pattern) => (svg.match(pattern) ?? []).length;
const num = text => Number(text);
const attrs = tag => Object.fromEntries([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
const tags = (svg, name) => [...svg.matchAll(new RegExp(`<${name}\\b[^>]*>`, "g"))].map(m => attrs(m[0]));

// --- difference bars -----------------------------------------------------------------------------------------------

test("difference bars: bar length is proportional to the difference, the zero line sits where bars start", () => {
  const svg = diffBarsSvg({ metric: { name: "delay", unit: "s" }, baselineLabel: "demand = 1",
    rows: [{ label: "demand = 2", mean: 2, ci95: [1, 3], n: 4 }, { label: "demand = 0.5", mean: -1, ci95: null, n: 4 }] });
  const bars = tags(svg, "rect").filter(r => r.class === "bar");
  assert.equal(bars.length, 2);
  const [up, down] = bars;
  const zero = num(tags(svg, "line").find(l => l.class === "zero").x1);
  assert.ok(Math.abs(num(up.x) - zero) < 0.02, "a positive bar starts at zero");
  assert.ok(Math.abs(num(down.x) + num(down.width) - zero) < 0.02, "a negative bar ends at zero");
  assert.ok(Math.abs(num(up.width) / num(down.width) - 2) < 0.01, `lengths ${up.width}:${down.width}`);
  // The interval line runs from 1 to 3: its length equals the length of the bar 0..2 and it starts at one bar-half from zero.
  const ci = tags(svg, "line").filter(l => l.class === "ci");
  assert.equal(ci.length, 1);
  assert.ok(Math.abs((num(ci[0].x2) - num(ci[0].x1)) - num(up.width)) < 0.02);
  assert.ok(Math.abs((num(ci[0].x1) - zero) - num(up.width) / 2) < 0.02);
  // Rows are stacked top to bottom in the order given.
  assert.ok(num(up.y) < num(down.y));
});

test("difference bars: labels, unit, control name and the no-interval case are shown", () => {
  const svg = diffBarsSvg({ metric: { name: "delay", unit: null }, baselineLabel: "demand = 1", rows: [{ label: "demand = 2", mean: 1, ci95: null, n: 1 }] });
  assert.match(svg, /demand = 2/);
  assert.match(svg, /單位未知/);
  assert.match(svg, /各點 − demand = 1/);
  assert.equal(count(svg, /class="ci"/g), 0);
  assert.match(svg, /<title>[^<]*無信賴區間[^<]*n = 1/);
  assert.match(svg, /<svg[^>]*viewBox=/);
});

test("difference bars: ticks include a true zero and rows without a finite mean are dropped; empty input still draws", () => {
  const svg = diffBarsSvg({ metric: { name: "m", unit: "s" }, baselineLabel: "b",
    rows: [{ label: "a", mean: -0.03, ci95: null, n: 2 }, { label: "b", mean: 0.02, ci95: null, n: 2 }, { label: "c", mean: null, ci95: null, n: 0 }] });
  assert.equal(count(svg, /class="bar"/g), 2);
  assert.doesNotMatch(svg, /e-\d+</);
  assert.match(svg, />0</);
  const empty = diffBarsSvg({ metric: { name: "m", unit: "s" }, baselineLabel: "b", rows: [] });
  assert.match(empty, /<svg/);
  assert.equal(count(empty, /class="bar"/g), 0);
});

test("difference bars: all text is escaped", () => {
  const svg = diffBarsSvg({ metric: { name: "<m>", unit: "&" }, baselineLabel: "<b>", rows: [{ label: "<script>", mean: 1, ci95: [0, 2], n: 3 }] });
  assert.doesNotMatch(svg, /<m>|<b>|<script>/);
  assert.doesNotMatch(svg, /&(?!(amp|lt|gt|quot|#39);)/);
});

// --- distribution --------------------------------------------------------------------------------------------------

test("quantile follows the linear interpolation between order statistics (type 7)", () => {
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.25), 2);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.75), 4);
  assert.equal(quantile([10, 20], 0.25), 12.5);
  assert.equal(quantile([7], 0.9), 7);
  assert.equal(quantile([], 0.5), null);
});

test("distribution: one dot per value, a box and median from four values on, whiskers from two", () => {
  const svg = distributionSvg({ metric: { name: "m", unit: "s" }, groups: [
    { label: "x = 1", values: [{ seed: 1, value: 1 }, { seed: 2, value: 2 }, { seed: 3, value: 3 }, { seed: 4, value: 4 }, { seed: 5, value: 5 }] },
    { label: "x = 2", values: [{ seed: 1, value: 10 }, { seed: 2, value: 12 }] },
    { label: "x = 3", values: [{ seed: 1, value: 7 }] }] });
  assert.equal(count(svg, /<circle/g), 8);
  assert.equal(count(svg, /class="box"/g), 1);
  assert.equal(count(svg, /class="median"/g), 2);
  assert.equal(count(svg, /class="whisker"/g), 2);
  // The box of the first group spans Q1 = 2 .. Q3 = 4 on the value scale; the median of 1..5 is 3.
  const box = tags(svg, "rect").find(r => r.class === "box");
  const median = tags(svg, "line").find(l => l.class === "median");
  assert.ok(Math.abs(num(median.y1) - (num(box.y) + num(box.height) / 2)) < 0.02, "median halfway between Q1 and Q3 for 1..5");
  // Larger values are higher on the page (smaller y): group 2 (10, 12) sits above group 1 (1..5); circles come in group order.
  const ys = tags(svg, "circle").map(c => num(c.cy));
  assert.ok(Math.max(...ys.slice(5, 7)) < Math.min(...ys.slice(0, 5)));
  assert.ok(ys[6] < ys[5]); // 12 above 10
  assert.match(svg, /x = 1/); assert.match(svg, /seed 3/);
  assert.match(svg, /m（s）/);
});

test("distribution: no data draws an empty plot, text is escaped, groups without values are skipped", () => {
  assert.equal(count(distributionSvg({ metric: { name: "m", unit: "s" }, groups: [] }), /<circle/g), 0);
  const svg = distributionSvg({ metric: { name: "<m>", unit: null }, groups: [{ label: "<g>", values: [{ seed: 1, value: 1 }] }, { label: "empty", values: [] }] });
  assert.doesNotMatch(svg, /<m>|<g>/);
  assert.equal(count(svg, /<circle/g), 1);
});

// --- heat map ------------------------------------------------------------------------------------------------------

test("heat map: one cell per value pair, a darker-to-lighter colour with the value, missing cells marked", () => {
  const cells = [{ x: 1, y: "a", mean: 10, n: 3 }, { x: 2, y: "a", mean: 20, n: 3 }, { x: 1, y: "b", mean: 30, n: 3 }];
  const svg = heatmapSvg({ cells, xKey: "demand", yKey: "mode", metric: { name: "m", unit: "s" } });
  assert.equal(count(svg, /class="cell"/g), 3);
  assert.equal(count(svg, /class="cell empty"/g), 1); // (x=2, y=b) was never run
  const rects = tags(svg, "rect").filter(r => r.class === "cell");
  const at = (x, y) => rects.find(r => r["data-x"] === String(x) && r["data-y"] === String(y));
  assert.equal(at(1, "a").fill, heatColor(0));
  assert.equal(at(2, "a").fill, heatColor(0.5));
  assert.equal(at(1, "b").fill, heatColor(1));
  // Columns left to right in ascending numeric order; the first y value is at the bottom.
  assert.ok(num(at(1, "a").x) < num(at(2, "a").x));
  assert.ok(num(at(1, "b").y) < num(at(1, "a").y));
  assert.match(svg, />10</); assert.match(svg, />20</); assert.match(svg, />30</);
  assert.match(svg, /demand/); assert.match(svg, /mode/);
  assert.match(svg, /linearGradient/);
});

test("heat map: one colour for equal values, escaped text, no cells", () => {
  const flat = heatmapSvg({ cells: [{ x: 1, y: 1, mean: 5, n: 1 }, { x: 2, y: 1, mean: 5, n: 1 }], xKey: "<x>", yKey: "y", metric: { name: "m", unit: null } });
  assert.doesNotMatch(flat, /<x>/);
  assert.equal(new Set(tags(flat, "rect").filter(r => r.class === "cell").map(r => r.fill)).size, 1);
  assert.match(heatmapSvg({ cells: [], xKey: "x", yKey: "y", metric: { name: "m", unit: "s" } }), /<svg/);
});

test("heatColor interpolates between two fixed colours and clamps", () => {
  assert.equal(heatColor(-1), heatColor(0));
  assert.equal(heatColor(2), heatColor(1));
  assert.notEqual(heatColor(0), heatColor(1));
  assert.match(heatColor(0.3), /^#[0-9a-f]{6}$/);
});

// --- download --------------------------------------------------------------------------------------------------------

test("a downloaded SVG is self-contained: no CSS variables, a background, its own styles; the link is a data URL", () => {
  const svg = diffBarsSvg({ metric: { name: "m", unit: "s" }, baselineLabel: "b", rows: [{ label: "a", mean: 1, ci95: [0, 2], n: 3 }] });
  assert.match(svg, /var\(--/);
  const file = standaloneSvg(svg);
  assert.doesNotMatch(file, /var\(--/);
  assert.match(file, /<style>/);
  assert.match(file, /^<\?xml/);
  assert.match(file, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  const href = svgDownloadHref(svg);
  assert.ok(href.startsWith("data:image/svg+xml;charset=utf-8,"));
  assert.equal(decodeURIComponent(href.slice("data:image/svg+xml;charset=utf-8,".length)), file);
});
