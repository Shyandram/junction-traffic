import assert from "node:assert/strict";
import test from "node:test";

import { drawRoad, setRoad } from "./builder-edit.js";
import { newScenario } from "./builder-model.js";
import { hitTest, snapPoint, SNAP_PX } from "./builder-snap.js";

const free = (x, y) => ({ x, y, kind: "free" });
let doc = drawRoad(newScenario(), [free(0, 0), free(100, 0)]).doc; // road r1 along y = 0, half width 3.25 m, two-way one lane each way
const scale = 4; // 8 px = 2 m

test("an end node within 8 px wins over everything", () => {
  const hit = snapPoint(doc, [101.5, 1], { scale, gridM: 5 });
  assert.equal(hit.kind, "node");
  assert.deepEqual([hit.x, hit.y], [100, 0]);
  assert.equal(snapPoint(doc, [102.5, 0], { scale }).kind, "free", "just outside 8 px");
  assert.equal(SNAP_PX, 8);
});

test("near a road's edge snaps onto the centre line and names the road (the caller cuts it there)", () => {
  const hit = snapPoint(doc, [40, 5], { scale }); // 5 m from the line = 1.75 m from the edge, inside 2 m
  assert.equal(hit.kind, "road");
  assert.equal(hit.roadId, "r1");
  assert.deepEqual([hit.x, hit.y], [40, 0]);
  assert.ok(Math.abs(hit.s - 40) < 1e-9);
  assert.equal(snapPoint(doc, [40, 5.5], { scale }).kind, "free", "outside the edge tolerance");
  const wide = setRoad(doc, "r1", { lanes: { forward: 2, backward: 2 } }).doc;
  assert.equal(snapPoint(wide, [40, 8], { scale }).kind, "road", "the edge moves with the road width");
});

test("grid snapping, and Alt turns every snap off", () => {
  assert.deepEqual(snapPoint(doc, [33.2, 48.7], { scale, gridM: 5 }), { x: 35, y: 50, kind: "grid" });
  assert.deepEqual(snapPoint(doc, [33.2, 48.7], { scale, gridM: 1 }), { x: 33, y: 49, kind: "grid" });
  assert.deepEqual(snapPoint(doc, [33.2, 48.7], { scale }), { x: 33.2, y: 48.7, kind: "free" });
  assert.deepEqual(snapPoint(doc, [100.4, 0.3], { scale, disabled: true, gridM: 5 }), { x: 100.4, y: 0.3, kind: "free" });
  assert.equal(snapPoint(doc, [100.4, 0.3], { scale, ignoreNode: "n2" }).kind, "road", "ignored nodes do not snap");
});

test("the pixel tolerance scales with zoom", () => {
  assert.equal(snapPoint(doc, [103, 0], { scale: 1 }).kind, "node", "8 px is 8 m at 1 px/m");
  assert.equal(snapPoint(doc, [100.5, 0], { scale: 40 }).kind, "free", "8 px is 0.2 m at 40 px/m");
});

test("hit testing prefers nodes, then middle points, then roads", () => {
  const bent = drawRoad(newScenario(), [free(0, 0), free(50, 20), free(100, 0)]).doc;
  assert.deepEqual(hitTest(bent, [0.5, 0.2], { scale }), { type: "node", id: "n1" });
  assert.deepEqual(hitTest(bent, [50.4, 20.4], { scale }), { type: "via", road: "r1", index: 0 });
  const road = hitTest(bent, [25, 10 + 1], { scale });
  assert.equal(road.type, "road");
  assert.equal(road.id, "r1");
  assert.equal(hitTest(bent, [50, -30], { scale }), null);
});
