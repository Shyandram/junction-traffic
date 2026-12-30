// What the site preview says and outlines of its area: a square by its half width, or a stated rectangle (Hsinchu).
import assert from "node:assert/strict";
import test from "node:test";

import { areaBox, areaText } from "./site-preview.js";

test("a square area is its half width, a rectangle its width and height", () => {
  assert.equal(areaText({ half_size_m: 150 }), "半寬 150 公尺");
  const area = { origin: { lat: 24.801577, lon: 120.9716085 }, bounds: { minlat: 24.798882, minlon: 120.96765, maxlat: 24.804272, maxlon: 120.975567 } };
  assert.equal(areaText(area), "固定範圍約 800 × 600 m");
  assert.deepEqual(areaBox({ half_size_m: 150 }, [100_000, 110_000]), { west: -150, south: -150, east: 150, north: 150 });
  const box = areaBox(area, [101_000, 111_000]);
  assert.ok(Math.abs(box.east - 399.8) < 1 && Math.abs(box.north - 299.1) < 1, JSON.stringify(box));
});
