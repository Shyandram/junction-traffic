import assert from "node:assert/strict";
import test from "node:test";

import { nativeCore } from "../physics/native-core.js";
import { chooseFiltering, compileLaneFiltering } from "./corridor-filtering.mjs";
import { beginRoadOccupancy, createNativeRoadOccupancy } from "./corridor-native-occupancy.mjs";

function lane(overrides = {}) {
  return { id: "road", centerline_m: [[0, 0, 3], [100, 0, 3]],
    filtering: { width_m: 3.8, side: "right", start_s_m: 4, end_s_m: 80, ...overrides } };
}

function settings(overrides) {
  return compileLaneFiltering({ lanes: [lane(overrides)] }).get("road");
}

const bike = { id: "moto", type: "motorcycle", length_m: 1.9, width_m: 0.7, speed_mps: 0, offset_m: 0, leader_id: null };
const car = { id: "car", type: "car", from: 23, until: 27.5, min_lateral_m: -0.925, max_lateral_m: 0.925, speed_mps: 0 };
const road = createNativeRoadOccupancy();
const segment = {};

function decision({ actor = bike, local = 20, occupants = [car], config = settings(), dt = 0.5, rearClearance, frontClearance } = {}) {
  const occupied = beginRoadOccupancy(new Map([[segment, occupants]]), road);
  return chooseFiltering(actor, { settings: config, local_s_m: local, occupied, segment, dt, rearClearance, frontClearance });
}

test("compiles only marked straight, level lane sections and checks parameter bounds", () => {
  const checked = settings();
  assert.equal(checked.width_m, 3.8);
  assert.equal(checked.max_filter_speed_mps, 4);
  assert.equal(checked.max_lateral_speed_mps, 0.8);
  const narrow = compileLaneFiltering({ lanes: [{ ...lane(), width_m: 3.1 }] }).get("road");
  assert.equal(narrow.width_m, 3.1);
  assert.equal(decision({ config: narrow }).offset_m, 0);
  assert.equal(compileLaneFiltering({ lanes: [{ id: "clear" }] }).size, 0);
  for (const overrides of [{ side: "sideways" }, { width_m: 0 }, { start_s_m: -1 }, { end_s_m: 100 },
    { end_s_m: 3 }, { max_lateral_speed_mps: Infinity }, { edge_clearance_m: -1 }]) {
    assert.throws(() => settings(overrides), /filtering.*road/i);
  }
  const slope = { ...lane(), centerline_m: [[0, 0, 0], [100, 0, 1]] };
  const curve = { ...lane(), centerline_m: [[0, 0, 0], [50, 5, 0], [100, 0, 0]] };
  for (const invalid of [slope, curve]) assert.throws(() => compileLaneFiltering({ lanes: [invalid] }), /straight.*level/i);
});

test("a marked zone rejects crossings and stop lines on its road layer", () => {
  const road = lane();
  const crosswalk = { id: "walk", path_m: [[25, -5, 3], [25, 5, 3]] };
  assert.throws(() => compileLaneFiltering({ lanes: [road], crosswalks: [crosswalk] }), /filtering.*crosswalk/i);
  const stop = { id: "hold", line_m: [[65, -5, 3], [65, 5, 3]] };
  assert.throws(() => compileLaneFiltering({ lanes: [road], stop_lines: [stop] }), /filtering.*stop line/i);
  const below = { ...crosswalk, path_m: [[25, -5, 0], [25, 5, 0]] };
  const after = { ...stop, line_m: [[90, -5, 3], [90, 5, 3]] };
  assert(compileLaneFiltering({ lanes: [road], crosswalks: [below], stop_lines: [after] }).has("road"));
});

test("a stopped bike moves toward a usable edge space at the lateral rate limit", t => {
  const nativeDecision = nativeCore && t.mock.method(nativeCore, "chooseMotorcycleFiltering");
  const next = decision();
  assert.equal(next.leader_id, "car");
  assert.equal(next.offset_m, -0.4);
  assert.equal(next.speed_limit_mps, 4);
  assert(Math.abs(next.gate_gap_m - (80 - 20.95)) < 1e-9);
  const mirror = decision({ config: settings({ side: "left" }) });
  assert.equal(mirror.offset_m, 0.4);
  const tie = decision({ occupants: [car, { ...car, id: "車" }, { ...car, id: "A车" }] });
  assert.equal(tie.leader_id, "A车");
  if (nativeDecision) assert.equal(nativeDecision.mock.callCount(), 3);
});

test("decelerates a faster bike before it starts moving sideways", () => {
  const next = decision({ actor: { ...bike, speed_mps: 5 } });
  assert.equal(next.offset_m, 0);
  assert.equal(next.leader_id, null);
  assert.equal(next.speed_limit_mps, 4);
  assert.equal(next.gate_gap_m, Infinity);
});

test("rejects insufficient width, geometry outside the section and an occupied sweep", () => {
  const sideBike = { ...car, id: "other", type: "motorcycle", from: 18, until: 21,
    min_lateral_m: -1.5, max_lateral_m: -0.57 };
  for (const next of [decision({ config: settings({ width_m: 2.75 }) }), decision({ local: 4.2 }),
    decision({ occupants: [car, sideBike] }), decision({ actor: { ...bike, type: "car" } }),
    decision({ occupants: [{ ...car, speed_mps: 3.8 }] })]) {
    assert.equal(next.offset_m, 0);
    assert.equal(next.leader_id, null);
    assert.equal(next.gate_gap_m, Infinity);
  }
});

test("stays in the side space alongside, then counts a pass exactly once and recenters gradually", () => {
  const alongside = { ...bike, offset_m: -1.45, leader_id: "car", speed_mps: 3 };
  const held = decision({ actor: alongside, local: 24 });
  assert(Math.abs(held.offset_m + 1.45) < 1e-9);
  assert.equal(held.pass_completed, false);
  const passed = decision({ actor: alongside, local: 29 });
  assert.equal(passed.pass_completed, true);
  assert.equal(passed.leader_id, null);
  assert(Math.abs(passed.offset_m + 1.05) < 1e-9);
  const next = decision({ actor: { ...alongside, offset_m: passed.offset_m, leader_id: null }, local: 31 });
  assert.equal(next.pass_completed, false);
  assert(Math.abs(next.offset_m + 0.65) < 1e-9);
});

test("a completed pass may delay its inward move without counting the pass again", () => {
  const actor = { ...bike, offset_m: -1.45, leader_id: "car", speed_mps: 3 };
  const occupants = [{ ...car, filteringFollower: { speed: 1.7 } }];
  const rearClearance = follower => 1.7 + follower.speed * 0.5;
  const blocked = decision({ actor, local: 29, occupants, rearClearance });
  assert.equal(blocked.offset_m, actor.offset_m);
  assert.equal(blocked.pass_completed, true);
  assert.equal(blocked.leader_id, null);
  const returning = decision({ actor: { ...actor, leader_id: blocked.leader_id }, local: 32, occupants, rearClearance });
  assert.equal(returning.pass_completed, false);
  assert(Math.abs(returning.offset_m - (-1.05)) < 1e-9);
});

test("holds the offset when recentering would leave too little braking space ahead", () => {
  const actor = { ...bike, offset_m: -1.45, leader_id: "car", speed_mps: 4 };
  const nextCar = { ...car, id: "ahead", from: 32, until: 36.5 };
  const frontClearance = () => 4;
  const held = decision({ actor, local: 29, occupants: [car, nextCar], frontClearance });
  assert.equal(held.offset_m, actor.offset_m);
  assert.equal(held.pass_completed, true);
  assert.equal(held.leader_id, null);
  const returning = decision({ actor: { ...actor, leader_id: null }, local: 29,
    occupants: [car, { ...nextCar, from: 34, until: 38.5 }], frontClearance });
  assert(Math.abs(returning.offset_m - (-1.05)) < 1e-9);
});

test("holds at the marked end while alongside, and the final centering step still obeys the end limit", () => {
  const actor = { ...bike, offset_m: -1.45, leader_id: "car", speed_mps: 2 };
  const atEnd = decision({ actor, local: 79.05, occupants: [{ ...car, from: 77, until: 81.5 }] });
  assert.equal(atEnd.offset_m, -1.45);
  assert.equal(atEnd.gate_gap_m, 0);
  assert.equal(atEnd.pass_completed, false);
  const reclaim = decision({ actor: { ...actor, offset_m: -0.3 }, local: 79.05, occupants: [] });
  assert.equal(reclaim.offset_m, 0);
  assert.equal(reclaim.leader_id, null);
  assert.equal(reclaim.gate_gap_m, 0);
  assert.equal(reclaim.pass_completed, false);
});
