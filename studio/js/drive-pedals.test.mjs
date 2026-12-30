// Steering wheel and pedals: what each control says for one step of the run, and what the panel says of it.
import assert from "node:assert/strict";
import test from "node:test";

import { PEDALS, pedalsControl, pedalsRows, standardPad, violationText } from "./drive-pedals.js";

const held = (...keys) => new Set(keys);

test("the wheel turns at a rate while held and comes back to the middle when let go", () => {
  let steer = 0;
  for (let i = 0; i < 5; i++) steer = pedalsControl(steer, held("left"), null, 0.1).steer_rad;
  assert.ok(Math.abs(steer - 5 * 0.1 * PEDALS.turn_rad_s) < 1e-9, `${steer}`);
  for (let i = 0; i < 100; i++) steer = pedalsControl(steer, held("left"), null, 0.1).steer_rad;
  assert.equal(steer, PEDALS.max_rad);
  steer = pedalsControl(steer, held(), null, 0.1).steer_rad;
  assert.ok(Math.abs(steer - (PEDALS.max_rad - 0.1 * PEDALS.return_rad_s)) < 1e-9);
  for (let i = 0; i < 100; i++) steer = pedalsControl(steer, held(), null, 0.1).steer_rad;
  assert.equal(steer, 0);
  assert.ok(pedalsControl(0, held("right"), null, 0.1).steer_rad < 0, "left is positive");
  assert.ok(PEDALS.max_rad <= 0.6, "no more than the car's own limit");
});

test("a released pedal is said to be 0, never left out (the port holds what is not said)", () => {
  assert.deepEqual(pedalsControl(0, held(), null, 0.1), { mode: "pedals", steer_rad: 0, throttle: 0, brake: 0 });
  assert.deepEqual(pedalsControl(0, held("throttle"), null, 0.1), { mode: "pedals", steer_rad: 0, throttle: PEDALS.throttle, brake: 0 });
  assert.deepEqual(pedalsControl(0, held("throttle", "brake"), null, 0.1), { mode: "pedals", steer_rad: 0, throttle: 0, brake: PEDALS.brake });
});

test("a game controller overrides the keys where it is moved, and not where it rests", () => {
  const pad = (x, brake, throttle) => ({ axes: [x, 0], buttons: Array.from({ length: 8 }, (_, i) => ({ value: i === 6 ? brake : i === 7 ? throttle : 0 })) });
  assert.deepEqual(pedalsControl(0, held("throttle"), pad(0.03, 0, 0), 0.1), { mode: "pedals", steer_rad: 0, throttle: PEDALS.throttle, brake: 0 });
  const full = pedalsControl(0, held(), pad(-1, 0.5, 0), 0.1);
  assert.equal(full.steer_rad, PEDALS.max_rad);
  assert.equal(full.brake, 0.5);
  assert.equal(pedalsControl(0, held(), pad(0, 0, 0.8), 0.1).throttle, 0.8);
});

test("the panel says the wheel's angle, the route and the road in words", () => {
  const ego = { steer_rad: 0.1, on_route: true, off_road: { beyond_edge_m: 0, distance_m: 0, duration_s: 0 } };
  assert.deepEqual(pedalsRows({ ego }), [["方向盤（前輪轉角）", "左 6 度", false], ["路線", "在路線上", false], ["出路面", "沒有", false]]);
  const off = pedalsRows({ ego: { steer_rad: -0.2, on_route: false, off_road: { beyond_edge_m: 1.25, distance_m: 14.4, duration_s: 3.2 } } });
  assert.deepEqual(off, [["方向盤（前輪轉角）", "右 11 度", false], ["路線", "偏離路線超過 5 公尺", true], ["出路面", "超出路邊 1.3 公尺；累計 14 公尺、3.2 秒", true]]);
  assert.equal(pedalsRows({ ego: { ...ego, off_road: { beyond_edge_m: 0, distance_m: 8, duration_s: 2 } } })[2][1], "已回到路上；累計 8.0 公尺、2.0 秒");
  assert.equal(pedalsRows(null)[0][1], "沒有資料");
  assert.equal(violationText("vehicle_signal_violation"), "闖紅燈");
  assert.equal(violationText("stop_sign_violation"), "停車再開的線沒有停下");
  assert.equal(violationText("right_of_way_violation"), "沒有讓有路權的車");
  assert.equal(violationText("contact"), null);
});

test("at speed a held key turns the wheel no further than the car can follow", () => {
  let steer = 0;
  for (let i = 0; i < 100; i++) steer = pedalsControl(steer, held("left"), null, 0.1, 14).steer_rad;
  assert.ok(Math.abs(14 ** 2 * Math.tan(steer) / PEDALS.wheelbase_m - PEDALS.lateral_mps2) < 1e-6, `${steer}`);
  for (let i = 0; i < 100; i++) steer = pedalsControl(steer, held("left"), null, 0.1, 3).steer_rad;
  assert.equal(steer, PEDALS.max_rad, "slow: full lock");
});

test("only a controller of the standard layout is read", () => {
  const odd = { mapping: "", axes: [1], buttons: [] };
  assert.equal(standardPad([null, odd]), null);
  const pad = { mapping: "standard", axes: [0], buttons: [] };
  assert.equal(standardPad([odd, pad]), pad);
});
