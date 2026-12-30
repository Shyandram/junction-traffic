import assert from "node:assert/strict";
import test from "node:test";
import { Camera } from "./camera.js";
import { drivingFocus, drivingPath, indexDrivingMap } from "./driving-view.js";
import { projectPoint } from "./math.js";

const lanes = [
  { id: "in", centerline_m: [[0, 0, 0], [20, 0, 0]] },
  { id: "deck", centerline_m: [[0, 0, 7], [20, 0, 7]] },
  { id: "left", centerline_m: [[26, 6, 0], [26, 100, 0]] },
  { id: "straight", centerline_m: [[26, 0, 0], [100, 0, 0]] },
];
const movements = [
  { id: "turn", incoming_lane_id: "in", outgoing_lane_id: "left", path_m: [[20, 0, 0], [24, 1, 0], [26, 6, 0]] },
  { id: "through", incoming_lane_id: "in", outgoing_lane_id: "straight", path_m: [[20, 0, 0], [26, 0, 0]] },
];
const index = indexDrivingMap({ lanes, movements });
const ego = { id: "ego", type: "car", lane_id: "in", position_m: [10, 0, 0], yaw_rad: 0, length_m: 4.5, speed: 12 };

test("driving cameras frame the lead car and keep its heading toward the top", () => {
  const camera = new Camera();
  for (const mode of ["assist", "surround"]) {
    camera.setMode(mode);
    const matrix = camera.update(900, 600, ego, 1 / 60);
    const center = projectPoint(matrix, ego.position_m, 900, 600);
    const ahead = projectPoint(matrix, [20, 0, 0], 900, 600);
    assert.ok(ahead[1] < center[1]);
    if (mode === "assist") assert.ok(center[1] > 330 && center[1] < 510);
    else assert.ok(Math.abs(center[1] - 300) < 1 && camera.eye[2] > 25);
    const oldHeight = camera.eye[2];
    camera.zoom(0.7);
    camera.update(900, 600, ego, 1 / 60);
    assert.ok(camera.eye[2] < oldHeight);
    assert.ok(camera.update(900, 600, undefined, 1 / 60).every(Number.isFinite));
  }
});

test("driving cameras snap to a new target and smooth heading across the angle seam", () => {
  const camera = new Camera();
  camera.setMode("assist");
  camera.update(900, 600, { ...ego, yaw_rad: 3.1 }, 0.016);
  camera.update(900, 600, { ...ego, yaw_rad: -3.1 }, 0.016);
  assert.ok(camera.followYaw > 3.1);
  camera.update(900, 600, { ...ego, id: "other", yaw_rad: 0 }, 0.016);
  assert.equal(camera.followYaw, 0);
});

test("focus is stable and allows explicit selection of a cyclist", () => {
  const bike = { ...ego, id: "bike", type: "bicycle" };
  const parked = { ...ego, id: "parked", roadside_stop_kind: "parking" };
  const other = { ...ego, id: "other" };
  assert.equal(drivingFocus([parked, bike, ego], null, null), ego);
  assert.equal(drivingFocus([parked, ego], null, parked.id), ego);
  assert.equal(drivingFocus([parked, ego], parked.id, null), parked);
  assert.equal(drivingFocus([other, ego], null, ego.id), ego);
  assert.equal(drivingFocus([ego, bike], bike.id, ego.id), bike);
  assert.equal(drivingFocus([{ ...ego, valid: false }], ego.id, ego.id), null);
});

test("an observed lane stops at its end unless a route identifies a connected movement", () => {
  const fallback = drivingPath(index, ego);
  assert.equal(fallback.kind, "lane");
  assert.deepEqual(fallback.points.at(-1), [20, 0, 0]);
  const planned = drivingPath(index, { ...ego, route_lane_ids: ["in", "left"] });
  assert.equal(planned.kind, "route");
  assert.ok(planned.points.some(p => p[0] === 24 && p[1] === 1));
  assert.ok(planned.points.at(-1)[1] > 6 && planned.points.at(-1)[1] < 55);
  const currentTurn = drivingPath(index, { ...ego, lane_id: null, movement_id: "turn", position_m: [24, 1, 0] });
  assert.deepEqual(currentTurn.points.at(-1), [26, 6, 0]);
  assert.deepEqual(drivingPath(index, { ...ego, route_lane_ids: ["in", "left"] }, ["left"]), fallback);
});

test("position-only logs use a compatible lane elevation and heading", () => {
  const onDeck = { ...ego, lane_id: null, position_m: [10, 0, 7] };
  assert.equal(drivingPath(index, onDeck).points[0][2], 7);
  assert.equal(drivingPath(index, { ...onDeck, yaw_rad: Math.PI }), null);
  assert.equal(drivingPath(index, { ...onDeck, position_m: [10, 0, 3.5] }), null);
  assert.equal(drivingPath(index, onDeck, ["deck"]), null);
  assert.equal(drivingPath(indexDrivingMap({ lanes: [lanes[0], { ...lanes[0], id: "duplicate" }] }),
    { ...ego, lane_id: null }), null);
  assert.equal(drivingPath(index, { ...ego, contact: true }), null);
});

test("when the car being looked from leaves, the view stays where it left", () => {
  for (const mode of ["ego", "follow", "assist", "surround"]) {
    const camera = new Camera();
    camera.frame({ center: [500, 500, 0], min: [0, 0, 0], size: 1000 });
    camera.setMode(mode);
    camera.update(900, 600, ego, 1 / 60, mode === "ego" ? { eye: [1, 0.4, 1.2] } : undefined);
    const last = [...camera.eye];
    camera.update(900, 600, undefined, 1 / 60);
    assert.deepEqual(camera.eye, last, `${mode}: the eye has not moved`);
    camera.setMode("orbit");
    camera.update(900, 600, undefined, 1 / 60);
    assert.notDeepEqual(camera.eye, last, `${mode}: asking for the overview still gives it`);
    camera.setMode(mode);
    camera.update(900, 600, undefined, 1 / 60);
    assert.ok(camera.eye[2] > 100, `${mode}: a place left behind is not looked at again`);
  }
});
