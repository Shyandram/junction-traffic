import assert from "node:assert/strict";
import test from "node:test";

import { CameraInstants } from "./camera-instants.js";

const RED = { state: "red" }, GREEN = { state: "green" };
const scene = { manifest: { step_ns: 1e8 }, map: { lanes: [{ id: "hill", centerline_m: [[0, 0, 0], [100, 0, 10]] }] } };
const car = (id, x, more = {}) => ({ id, type: "car", valid: true, length_m: 4.5, width_m: 1.8, position_m: [x, 0, 0], yaw_rad: 0, velocity_mps: [10, 0, 0], ...more });
const frame = (tick, agents, signals = {}) => ({ type: "frame", observation: { tick, time_ns: tick * 1e8, signals, agents } });
const of = (instant, id) => instant.agents.find(agent => agent.id === id);

test("the first frame is one instant, every later one two: halfway and itself", () => {
  const cameras = new CameraInstants(scene);
  assert.deepEqual(cameras.add(frame(5, [car("a", 0)])).map(o => o.time_ns), [5e8]);
  const [half, whole] = cameras.add(frame(6, [car("a", 1)]));
  assert.deepEqual([half.time_ns, whole.time_ns], [5.5e8, 6e8]);
  assert.ok(Math.abs(of(half, "a").position_m[0] - 0.5) < 1e-6);
  assert.equal(of(whole, "a").position_m[0], 1);
});

test("halfway, the heading goes the short way round", () => {
  const cameras = new CameraInstants(scene);
  cameras.add(frame(0, [car("a", 0, { yaw_rad: Math.PI - 0.1 })]));
  const [half] = cameras.add(frame(1, [car("a", 0, { yaw_rad: -Math.PI + 0.1 })]));
  assert.ok(Math.abs(Math.cos(of(half, "a").yaw_rad) + 1) < 1e-6, `${of(half, "a").yaw_rad}`);
});

test("halfway shows nothing of the next frame but places: signals, brake lamps, turn signals and newcomers wait", () => {
  const cameras = new CameraInstants(scene);
  cameras.add(frame(0, [car("a", 0, { brake: false, indicator: null })], { g: RED }));
  const [half, whole] = cameras.add(frame(1, [car("a", 1, { brake: true, indicator: "left" }), car("new", 50)], { g: GREEN }));
  assert.equal(half.signals.g.state, "red");
  assert.equal(whole.signals.g.state, "green");
  assert.deepEqual([of(half, "a").brake, of(whole, "a").brake], [false, true]);
  assert.deepEqual([of(half, "a").indicator ?? null, of(whole, "a").indicator], [null, "left"]);
  assert.equal(of(half, "new"), undefined);
  assert.ok(of(whole, "new"));
});

test("one that leaves drives on for the half step, and one that is placed anew does not slide there", () => {
  const cameras = new CameraInstants(scene);
  cameras.add(frame(0, [car("gone", 20), car("moved", 0)]));
  const [half, whole] = cameras.add(frame(1, [car("moved", 25)]));
  assert.ok(Math.abs(of(half, "gone").position_m[0] - 20.5) < 1e-6);
  assert.equal(of(whole, "gone"), undefined);
  assert.ok(Math.abs(of(half, "moved").position_m[0] - 0.5) < 1e-6);
});

test("on a hill a car without a pitch from the core has its climb, at the start and at a stop too", () => {
  const climb = Math.atan(0.1), up = x => car("a", x, { lane_id: "hill", position_m: [x, 0, x / 10] });
  const cameras = new CameraInstants(scene);
  const pitches = [];
  for (const [tick, x] of [10, 11, 11, 11].entries()) for (const o of cameras.add(frame(tick, [up(x)]))) pitches.push(of(o, "a").pitch_rad);
  assert.equal(pitches.length, 7);
  for (const pitch of pitches) assert.ok(Math.abs(pitch - climb) < 1e-6, `${pitches}`);
  // The core's own pitch is kept.
  const [given] = new CameraInstants(scene).add(frame(0, [{ ...up(10), pitch_rad: 0.02 }]));
  assert.equal(of(given, "a").pitch_rad, 0.02);
});
