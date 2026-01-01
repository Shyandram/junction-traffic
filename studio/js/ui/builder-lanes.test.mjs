import assert from "node:assert/strict";
import test from "node:test";

import { compileScenario } from "../../builder/compile.mjs";
import { drawRoad } from "./builder-edit.js";
import { laneFrame, laneId, laneLateral, locateLane, trimOf } from "./builder-lanes.js";
import { newScenario, roadById } from "./builder-model.js";
import { snapPoint } from "./builder-snap.js";

const draw = (doc, ...points) => drawRoad(doc, points.map(([x, y]) => snapPoint(doc, [x, y], { scale: 4 }))).doc;
const twoWay = (lanes = { forward: 2, backward: 2 }) => {
  const doc = draw(newScenario(), [0, 0], [200, 0]);
  doc.roads[0].lanes = lanes;
  return doc;
};

test("lane ids are the compiler's ids", () => {
  assert.equal(laneId("r1", "forward", 0), "r1:f0");
  assert.equal(laneId("r1", "backward", 2), "r1:b2");
});

test("two-way road: forward lanes lie right of the line, backward lanes left, index 0 next to the centre line", () => {
  const road = twoWay().roads[0];
  assert.equal(laneLateral(road, "forward", 0), -1.625);
  assert.equal(laneLateral(road, "forward", 1), -4.875);
  assert.equal(laneLateral(road, "backward", 0), 1.625);
  assert.equal(laneLateral(road, "backward", 1), 4.875);
});

test("one-way road: the lane group is centred on the line, index 0 on the left of travel", () => {
  const forward = twoWay({ forward: 2, backward: 0 }).roads[0];
  assert.equal(laneLateral(forward, "forward", 0), 1.625);
  assert.equal(laneLateral(forward, "forward", 1), -1.625);
  const backward = twoWay({ forward: 0, backward: 2 }).roads[0];
  // travelling west, "left of travel" is south (negative y), which is right of the line direction
  assert.equal(laneLateral(backward, "backward", 0), -1.625);
  assert.equal(laneLateral(backward, "backward", 1), 1.625);
});

test("a click picks the nearest lane and the station along it", () => {
  const doc = twoWay();
  const hit = locateLane(doc, [60, -5], { scale: 4 });
  assert.deepEqual([hit.road, hit.direction, hit.lane_index], ["r1", "forward", 1]);
  assert.ok(Math.abs(hit.s_travel - 60) < 1e-9);
  const back = locateLane(doc, [150, 1.6], { scale: 4 });
  assert.deepEqual([back.direction, back.lane_index], ["backward", 0]);
  assert.ok(Math.abs(back.s_travel - 50) < 1e-9, "backward stations run from the `to` end");
  assert.equal(locateLane(doc, [60, 30], { scale: 4 }), null, "too far from the road");
});

test("lane frame: point and heading along the lane (backward lanes travel from the to end)", () => {
  const doc = twoWay();
  const road = roadById(doc, "r1");
  const f = laneFrame(doc, road, "forward", 0, 60);
  assert.ok(Math.abs(f.point[0] - 60) < 1e-9 && Math.abs(f.point[1] + 1.625) < 1e-9 && Math.abs(f.heading) < 1e-9);
  const b = laneFrame(doc, road, "backward", 0, 50);
  assert.ok(Math.abs(b.point[0] - 150) < 1e-9 && Math.abs(b.point[1] - 1.625) < 1e-9 && Math.abs(Math.abs(b.heading) - Math.PI) < 1e-9);
});

test("trimOf reads the compiler's lane report; without one the trim is zero", () => {
  const doc = draw(newScenario(), [0, 0], [200, 0]);
  const cut = draw(doc, [100, -100], [100, 100]);
  const compiled = compileScenario(cut);
  assert.ok(compiled.ok, JSON.stringify(compiled.report.issues.filter(i => i.level === "block")));
  const lanes = compiled.report.lanes;
  assert.ok(Array.isArray(lanes) && lanes.length >= 8);
  const west = lanes.find(row => row.id === "r1:f0");
  assert.equal(west.road, "r1"); assert.equal(west.direction, "forward"); assert.equal(west.index, 0);
  assert.ok(west.length_m > 80 && west.length_m < 100, "the lane stops short of the junction");
  assert.ok(west.start_trim_m === 0, "the lane starts at the far end of the road");
  const eastForward = lanes.find(row => row.road !== "r1" && row.direction === "forward" && row.id.endsWith(":f0") && row.start_trim_m > 0);
  assert.ok(eastForward, "a lane that starts at the junction has a trim");
  assert.equal(trimOf({ lanes }, "r1", "forward", 0), 0);
  assert.equal(trimOf(null, "r1", "forward", 0), 0);
  assert.equal(trimOf({ lanes }, eastForward.road, "forward", 0), eastForward.start_trim_m);
});
