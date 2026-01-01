import assert from "node:assert/strict";
import test from "node:test";

import { offsetPolyline, polylineLength, sliceByS } from "./builder-geom.js";
import { createView, fitBounds, gridLines, keyboardView, niceStep, panBy, resizeView, scaleBar, screenToWorld, worldToScreen, zoomAt, MAX_SCALE, MIN_SCALE } from "./builder-view.js";

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const view = createView({ cx: 10, cy: -20, scale: 5, width: 800, height: 600 });

test("world and screen coordinates round trip, with y flipped", () => {
  assert.deepEqual(worldToScreen(view, [10, -20]), [400, 300]);
  const [sx, sy] = worldToScreen(view, [12, -15]);
  assert.equal(sx, 410);
  assert.equal(sy, 275, "north is up the screen");
  const [x, y] = screenToWorld(view, [sx, sy]);
  near(x, 12); near(y, -15);
});

test("panning moves the world with the pointer", () => {
  const moved = panBy(view, 50, 25);
  const [sx, sy] = worldToScreen(moved, [10, -20]);
  near(sx, 450); near(sy, 325);
});

test("zooming keeps the point under the cursor fixed and clamps the scale", () => {
  const at = [123, 456];
  const before = screenToWorld(view, at);
  const zoomed = zoomAt(view, 2, at);
  assert.equal(zoomed.scale, 10);
  const after = screenToWorld(zoomed, at);
  near(after[0], before[0]); near(after[1], before[1]);
  assert.equal(zoomAt(view, 1e9, at).scale, MAX_SCALE);
  assert.equal(zoomAt(view, 1e-9, at).scale, MIN_SCALE);
  assert.equal(zoomAt(createView({ scale: MAX_SCALE }), 2, at).scale, MAX_SCALE);
});

test("grid step is a 1-2-5 number and lines cover the screen", () => {
  assert.equal(niceStep(5, 56), 20);
  assert.equal(niceStep(1, 56), 100);
  assert.equal(niceStep(40, 56), 2);
  const grid = gridLines(view);
  assert.equal(grid.step, 10);
  const [left] = screenToWorld(view, [0, 0]);
  assert.ok(grid.xs[0].value >= left && grid.xs[0].value - left <= grid.step);
  assert.ok(grid.ys.every(line => Number.isFinite(line.value)));
});

test("scale bar is a round length no longer than the limit", () => {
  const bar = scaleBar(view, 140);
  assert.equal(bar.metres, 20);
  assert.equal(bar.px, 100);
  assert.equal(bar.text, "20 m");
  assert.equal(scaleBar(createView({ scale: 0.1 }), 140).text, "1 km");
  for (const scale of [0.07, 0.3, 1, 2.5, 9, 33]) {
    const result = scaleBar(createView({ scale }), 140);
    assert.ok(result.px <= 140 + 1e-9 && result.px > 140 / 2.6, `${scale}: ${result.px}`);
  }
});

test("fitBounds shows the whole drawing; an empty drawing keeps the view", () => {
  const fitted = fitBounds(view, { minX: -100, maxX: 100, minY: -50, maxY: 50 });
  const [a, b] = [worldToScreen(fitted, [-100, -50]), worldToScreen(fitted, [100, 50])];
  assert.ok(a[0] >= 0 && b[0] <= fitted.width && a[1] <= fitted.height && b[1] >= 0);
  assert.equal(fitBounds(view, null), view);
});

test("keyboard pans and zooms", () => {
  assert.ok(keyboardView(view, "ArrowLeft").cx < view.cx, "left arrow moves the window west");
  assert.ok(keyboardView(view, "ArrowUp").cy > view.cy, "up arrow moves the window north");
  assert.ok(keyboardView(view, "+").scale > view.scale);
  assert.ok(keyboardView(view, "-").scale < view.scale);
  assert.equal(keyboardView(view, "x"), null);
  assert.equal(resizeView(view, 0, 0).width, 1);
});



test("offsetting a polyline moves it to the left, keeps corners mitred, and slices cut by arc length", () => {
  assert.deepEqual(offsetPolyline([[0, 0], [10, 0]], 2), [[0, 2], [10, 2]]);
  assert.deepEqual(offsetPolyline([[0, 0], [10, 0]], -2), [[0, -2], [10, -2]]);
  const bent = offsetPolyline([[0, 0], [10, 0], [10, 10]], 1);
  near(bent[1][0], 9); near(bent[1][1], 1);
  assert.deepEqual(sliceByS([[0, 0], [10, 0], [10, 10]], 5, 15), [[5, 0], [10, 0], [10, 5]]);
  assert.deepEqual(sliceByS([[0, 0], [10, 0]], 4, 4), []);
  near(polylineLength(sliceByS([[0, 0], [10, 0], [10, 10]], 0, 30)), 20);
});
