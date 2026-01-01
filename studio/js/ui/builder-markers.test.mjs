import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compileScenario } from "../../builder/compile.mjs";
import { placeEgo } from "./builder-ego.js";
import { addEvent } from "./builder-events.js";
import { locateLane } from "./builder-lanes.js";
import { markerAt, markersOf } from "./builder-markers.js";

const fixture = () => JSON.parse(readFileSync(new URL("../../builder/fixtures/crossing.scenario.json", import.meta.url), "utf8"));
const lane = (doc, x, y) => locateLane(doc, [x, y], { scale: 4 });

test("each placed thing is drawn where it was clicked, on its own lane", () => {
  let doc = fixture();
  const report = compileScenario(doc).report;
  doc = placeEgo(doc, lane(doc, 60, -1.6), { report }).doc;
  doc = addEvent(doc, "breakdown", lane(doc, -80, 1.6), { report }).doc;
  doc = addEvent(doc, "closure", lane(doc, 1.6, 60), { report }).doc;
  doc = addEvent(doc, "pedestrian", { road: "rs", s_m: 50 }).doc;
  const markers = markersOf(doc, report);
  assert.deepEqual(markers.map(m => m.key), ["ego", "event:breakdown-1", "event:closure-1", "event:ped-1"]);
  const [ego, breakdown, closure, pedestrian] = markers;
  assert.ok(Math.hypot(ego.point[0] - 60, ego.point[1] + 1.625) < 0.6, `ego at ${ego.point}`);
  assert.ok(Math.abs(ego.heading) < 1e-9, "heading east");
  assert.ok(Math.hypot(breakdown.point[0] + 80, breakdown.point[1] - 1.625) < 0.6, `breakdown at ${breakdown.point}`);
  assert.ok(Math.abs(Math.abs(breakdown.heading) - Math.PI) < 1e-9, "heading west on the backward lane");
  assert.ok(closure.span.length >= 2 && Math.abs(closure.span[0][0] - 1.625) < 1e-6, "the closure follows its lane (north road, right of the line)");
  assert.ok(Math.hypot(pedestrian.point[0], pedestrian.point[1] + 50) < 1e-6, "road rs runs south: 50 m along it is y = -50");
});

test("hit test: the nearest marker within the pixel tolerance, a closure along its whole lane", () => {
  let doc = fixture();
  const report = compileScenario(doc).report;
  doc = placeEgo(doc, lane(doc, 60, -1.6), { report }).doc;
  doc = addEvent(doc, "closure", lane(doc, 1.6, 60), { report }).doc;
  const ego = markersOf(doc, report)[0];
  assert.equal(markerAt(doc, report, [ego.point[0] + 1, ego.point[1]], { scale: 4 })?.key, "ego", "1 m is 4 px at scale 4");
  assert.equal(markerAt(doc, report, [ego.point[0] + 10, ego.point[1]], { scale: 4 }), null);
  const closure = markersOf(doc, report)[1];
  const nearEnd = closure.span.at(-1);
  assert.equal(markerAt(doc, report, [nearEnd[0], nearEnd[1] - 0.2], { scale: 4 })?.key, "event:closure-1");
});
