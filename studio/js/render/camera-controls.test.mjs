import assert from "node:assert/strict";
import test from "node:test";
import { bindCameraControls, Camera } from "./camera.js";
import { projectPoint } from "./math.js";

const width = 900;
const height = 600;
const left = 27;
const top = 18;

function setup(mode) {
  const camera = new Camera();
  camera.setMode(mode);
  const canvas = new EventTarget();
  const picks = [];
  canvas.setPointerCapture = () => {};
  canvas.getBoundingClientRect = () => ({ left, top, width, height });
  const classes = new Set();
  canvas.classList = { toggle: (name, active) => active ? classes.add(name) : classes.delete(name) };
  bindCameraControls(canvas, camera, { onPick: (...point) => picks.push(point) });

  function send(type, x, y, options = {}) {
    const event = new Event(type, { cancelable: true });
    Object.assign(event, { pointerId: 1, pointerType: "mouse", button: 0, shiftKey: false, clientX: left + x, clientY: top + y }, options);
    canvas.dispatchEvent(event);
    return event;
  }

  function project(point) {
    return projectPoint(camera.update(width, height, undefined, 0), point, width, height).slice(0, 2);
  }

  return { camera, picks, send, project, classes };
}

function near(actual, expected) {
  assert(Math.hypot(actual[0] - expected[0], actual[1] - expected[1]) < 0.002, `${actual} should match ${expected}`);
}

test("dragging a map moves the point under the pointer and does not change its heading", () => {
  for (const mode of ["top", "orbit"]) {
    const { camera, send, project, picks, classes } = setup(mode);
    const point = [14, -8, 0];
    const [x, y] = project(point);
    const yaw = camera.yaw;
    send("pointerdown", x, y);
    send("pointermove", x + 2, y + 1);
    near(project(point), [x, y]);
    send("pointermove", x + 67, y + 40);
    near(project(point), [x + 67, y + 40]);
    assert.equal(camera.yaw, yaw);
    assert(classes.has("is-dragging"));
    send("pointerup", x + 67, y + 40);
    assert(!classes.has("is-dragging"));
    assert.deepEqual(picks, []);
  }
});

test("only a primary tap picks a vehicle, and canceled or interrupted gestures never pick", () => {
  const { send, picks } = setup("top");
  for (const [type, options] of [["pointerup", { button: 2 }], ["pointerup", { button: 1 }], ["pointerup", { shiftKey: true }],
    ["pointercancel", {}], ["lostpointercapture", {}]]) {
    send("pointerdown", 200, 300, options);
    send(type, 200, 300, options);
  }
  assert.deepEqual(picks, []);
  send("pointerdown", 200, 300);
  send("pointermove", 202, 301);
  send("pointerup", 202, 301);
  assert.deepEqual(picks, [[202, 301]]);
});

test("right and shift drags rotate the map while a vehicle-view drag looks around the vehicle", () => {
  for (const options of [{ button: 2 }, { shiftKey: true }]) {
    const { camera, send, picks } = setup("orbit");
    const yaw = camera.yaw;
    send("pointerdown", 200, 300, options);
    send("pointermove", 255, 320, options);
    send("pointerup", 255, 320, options);
    assert.notEqual(camera.yaw, yaw);
    assert.deepEqual(camera.target, [0, 0, 0]);
    assert.deepEqual(picks, []);
  }
  const { camera, send } = setup("follow");
  send("pointerdown", 200, 300);
  send("pointermove", 255, 300);
  send("pointerup", 255, 300);
  assert.notEqual(camera.followOffset, 0);
});

test("wheel zoom keeps the focus under the cursor and normalizes line deltas", () => {
  const { camera, send, project } = setup("orbit");
  const point = [12, 17, 0];
  const pixel = project(point);
  const oldDistance = camera.distance;
  const event = send("wheel", ...pixel, { deltaY: -3, deltaMode: 1 });
  assert(event.defaultPrevented);
  assert(camera.distance < oldDistance - 4);
  near(project(point), pixel);
});

test("the first pinch frame moves and scales around the midpoint, and lifting never picks", () => {
  const { camera, send, project, picks } = setup("top");
  const a = { pointerId: 10, pointerType: "touch" };
  const b = { pointerId: 11, pointerType: "touch" };
  const yaw = camera.yaw;
  send("pointerdown", 350, 300, a);
  send("pointerdown", 550, 300, b);
  send("pointermove", 300, 280, a);
  assert(camera.distance < 110);
  assert.notEqual(camera.yaw, yaw);
  near(project([0, 0, 0]), [425, 290]);
  send("pointerup", 550, 300, b);
  send("pointermove", 310, 293, a);
  // The remaining finger is now the anchor, so a nearby ground point may shift by a subpixel amount.
  const [x, y] = project([0, 0, 0]);
  assert(Math.hypot(x - 435, y - 303) < 1);
  send("pointerup", 310, 293, a);
  assert.deepEqual(picks, []);
  send("pointerdown", 400, 300, b);
  send("pointerup", 400, 300, b);
  assert.deepEqual(picks, [[400, 300]]);
});
