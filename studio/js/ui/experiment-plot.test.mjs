import assert from "node:assert/strict";
import { test } from "node:test";

import { SOURCE_LABELS, niceTicks, plotSvg } from "./experiment-plot.js";

// pt(values, mean, ci) of the brief, with the metric name chosen per test.
const pt = (values, mean, ci = null, { name = "m", n = 3 } = {}) => ({ values, metrics: { [name]: { mean, ci95: ci, n } } });
const count = (svg, pattern) => (svg.match(pattern) ?? []).length;

test("numeric x axis with one series and interval bars", () => {
  const svg = plotSvg({ xKey: "demandScale", metric: { name: "completed", unit: "count" }, groupKeys: [],
    points: [pt({ demandScale: 0.5 }, 10, [8, 12], { name: "completed" }), pt({ demandScale: 1 }, 20, [17, 23], { name: "completed" }),
      pt({ demandScale: 2 }, 30, null, { name: "completed" })] });
  assert.equal(count(svg, /<circle/g), 3);
  assert.equal(count(svg, /class="ci"/g), 2);
  assert.match(svg, /demandScale/);
  assert.match(svg, /completed/);
  assert.match(svg, /count/);
  assert.doesNotMatch(svg, /單位未知/);
});

test("other varied keys become separate series; categorical x works", () => {
  const svg = plotSvg({ xKey: "fidelity", metric: { name: "m", unit: null }, groupKeys: ["weather"],
    points: [pt({ fidelity: "minimal", weather: "rain" }, 1), pt({ fidelity: "detailed", weather: "rain" }, 2),
      pt({ fidelity: "minimal", weather: "fog" }, 3), pt({ fidelity: "detailed", weather: "fog" }, 4)] });
  assert.equal(count(svg, /<polyline/g), 2);
  assert.equal(count(svg, /<circle/g), 4);
  assert.match(svg, /單位未知/);
  assert.match(svg, /weather=rain/);
  assert.match(svg, /weather=fog/);
});

test("categorical x keeps first-seen order; numeric x is sorted ascending", () => {
  const cat = plotSvg({ xKey: "k", metric: { name: "m", unit: "s" }, groupKeys: [],
    points: ["zeta", "alpha", "mid"].map((k, i) => pt({ k }, i + 1)) });
  assert.ok(cat.indexOf(">zeta<") < cat.indexOf(">alpha<") && cat.indexOf(">alpha<") < cat.indexOf(">mid<"));
  const num = plotSvg({ xKey: "x", metric: { name: "m", unit: "s" }, groupKeys: [],
    points: [pt({ x: 3 }, 1), pt({ x: 1 }, 2), pt({ x: 2 }, 3)] });
  // Given as 3, 1, 2; the polyline must still run left to right, with y following the sorted order (2, 3, 1).
  const pairs = num.match(/<polyline[^>]*points="([^"]+)"/)[1].split(" ").map(pair => pair.split(",").map(Number));
  assert.equal(pairs.length, 3);
  assert.ok(pairs[0][0] < pairs[1][0] && pairs[1][0] < pairs[2][0]);
  // SVG y grows downwards: mean 2 (x=1) is lower on the page than mean 3 (x=2) and higher than mean 1 (x=3).
  assert.ok(pairs[1][1] < pairs[0][1] && pairs[0][1] < pairs[2][1]);
});

test("points without the metric or with n 0 are skipped, not plotted at 0", () => {
  const svg = plotSvg({ xKey: "x", metric: { name: "m", unit: "s" }, groupKeys: [],
    points: [pt({ x: 1 }, 5), pt({ x: 2 }, 7, null, { name: "other" }), pt({ x: 3 }, null, null, { n: 0 }), { values: { x: 4 }, metrics: {} }] });
  assert.equal(count(svg, /<circle/g), 1);
});

test("a single x value still draws its point; no data draws an empty plot", () => {
  const one = plotSvg({ xKey: "x", metric: { name: "m", unit: "s" }, groupKeys: [], points: [pt({ x: 1 }, 5, [4, 6])] });
  assert.equal(count(one, /<circle/g), 1);
  assert.equal(count(one, /class="ci"/g), 1);
  const none = plotSvg({ xKey: "x", metric: { name: "m", unit: "s" }, groupKeys: [], points: [] });
  assert.equal(count(none, /<circle/g), 0);
  assert.match(none, /<svg/);
});

test("series cycle through the Studio colour variables", () => {
  const points = ["a", "b", "c", "d", "e", "f"].flatMap(g => [pt({ x: 1, g }, 1), pt({ x: 2, g }, 2)]);
  const svg = plotSvg({ xKey: "x", metric: { name: "m", unit: "s" }, groupKeys: ["g"], points });
  assert.equal(count(svg, /<polyline/g), 6);
  for (const name of ["green", "cyan", "orange", "violet", "red"]) assert.match(svg, new RegExp(`var\\(--${name}\\)`));
});

test("every embedded text is XML-escaped", () => {
  const nasty = `<b>&"'`;
  const svg = plotSvg({ xKey: nasty, metric: { name: nasty, unit: nasty }, groupKeys: ["g<i>"],
    points: [pt({ [nasty]: nasty, "g<i>": "<u>" }, 1, null, { name: nasty }), pt({ [nasty]: "<script>", "g<i>": "<u>" }, 2, null, { name: nasty })] });
  assert.doesNotMatch(svg, /<b>|<i>|<u>|<script>/);
  assert.match(svg, /&lt;b&gt;&amp;&quot;&#39;/);
  // Still well-formed: every "&" starts one of the five entities.
  assert.doesNotMatch(svg, /&(?!(amp|lt|gt|quot|#39);)/);
});

test("source labels", () => {
  assert.deepEqual(Object.keys(SOURCE_LABELS).sort(), ["export-json", "replay", "result-json", "sandbox", "stdout-json", "traffic"]);
  assert.equal(SOURCE_LABELS["result-json"], "核心結果檔");
  assert.equal(SOURCE_LABELS.traffic, "交通指標");
});

test("ticks across zero are computed from the first tick, so zero is exactly 0", () => {
  // Accumulating the step from -0.03 gave 3.5e-18 where the tick should be 0.
  const ticks = niceTicks(-0.03, 0.02);
  assert.ok(ticks.includes(0), ticks.join(" "));
  assert.ok(ticks.every(tick => tick === 0 || Math.abs(tick) > 1e-3), ticks.join(" "));
  assert.ok(!ticks.some(tick => Object.is(tick, -0)));
  const svg = plotSvg({ xKey: "x", metric: { name: "m", unit: "s" }, groupKeys: [], points: [pt({ x: 1 }, -0.03), pt({ x: 2 }, 0.02)] });
  assert.doesNotMatch(svg, /e-\d+</, "no exponent label for what should be zero");
});
