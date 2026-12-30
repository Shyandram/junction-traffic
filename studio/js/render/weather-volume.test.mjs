import assert from "node:assert/strict";
import test from "node:test";
import { weatherVolumeMarks } from "./weather-volume.js";

// The fog bank of the 分隔帶側翻 package (median-visibility): it covers both ground lanes up to 4 m.
const FOG = { id: "median-fog", min_m: [0, -2, 0], max_m: [160, 11, 4], optical_extinction_per_m: 0.8 };

test("a weather volume is drawn as a faint footprint and an outline, never as filled faces over what it contains", () => {
  const marks = weatherVolumeMarks(FOG);
  assert.equal(marks.fills.length, 1, "only the ground footprint is filled");
  assert(marks.fills[0].points.every(point => point[2] === 0), "the fill lies on the volume floor");
  assert(marks.fills[0].rgba[3] <= 0.12, "the footprint stays see-through");
  assert.deepEqual(marks.rings.map(ring => ring.points[0][2]), [0, 4], "outline at floor and ceiling");
  assert.equal(marks.posts.length, 4);
  assert(marks.posts.every(([from, to]) => from[2] === 0 && to[2] === 4));
});

test("a shelter volume keeps its blue-grey tint", () => {
  const marks = weatherVolumeMarks({ ...FOG, shelter_from_ambient: true });
  assert(marks.rings[0].rgba[2] > marks.rings[0].rgba[0], "blue dominates");
});

test("a volume without bounds draws nothing", () => {
  assert.equal(weatherVolumeMarks({ id: "x" }), null);
});

test("observer cameras keep a fog bank see-through; the shader takes the same cap", async () => {
  const { OBSERVER_VOLUME_FOG_MAX } = await import("./weather-volume.js");
  assert(OBSERVER_VOLUME_FOG_MAX > 0 && OBSERVER_VOLUME_FOG_MAX <= 0.6, "fog still reads, vehicles inside stay visible");
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./gl.js", import.meta.url), "utf8");
  assert.match(source, /if \(uObserverView > 0\.5\) volume = min\(volume, \$\{OBSERVER_VOLUME_FOG_MAX/);
  const renderer = readFileSync(new URL("./renderer.js", import.meta.url), "utf8");
  assert.match(renderer, /uObserverView, this\.drivingView \|\| this\.camera\.mode === "ego" \|\| this\.camera\.mode === "sensor" \? 0 : 1/, "driving, first-person and sensor views keep the physical extinction");
});
