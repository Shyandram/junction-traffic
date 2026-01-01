// G15 Task 13 (spec §5.2 S2, plan R15): per-vehicle signal stop-line setbacks drawn from an empirical quantile table.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";
import { canStopBefore } from "./corridor-longitudinal.mjs";
import { cannotStopEvents } from "./corridor-overrun.mjs";
import { compileSignalSetback, SIGNAL_SETBACK_SALT } from "./corridor-stop-setback.mjs";
import { resolveBehaviourLegacy } from "../physics/behaviour-legacy.js";
import { traitFraction } from "./corridor-trait-draw.mjs";

const addon = process.env.JUNCTION_NATIVE_CORE;
const profiles = new Map([["car", {}], ["motorcycle", {}]]);
// G27 1b (Ruling P1b-T2f): this test file is the entry point, so it resolves JUNCTION_BEHAVIOUR_LEGACY once; its tests run
// "off" in the default suite and "pre-g27" in the legacy-switch run. Explicit "pre-g27" stays only on tests pinning a BASE
// literal.
const SWITCH = resolveBehaviourLegacy(undefined);
// Direct compiles and draws pass it; the scenes they are compared with omit behaviour_legacy and follow it too.
const FOLLOW = { legacy: SWITCH };

// Pre-flight F10: recorded at commit 394ffc7 (unmodified corridor-world.mjs, before this file existed) by a standalone
// script that imports corridor-world.mjs only and runs setbackScene(1) and digest() exactly as written below, in JS and
// with the native addon (both gave this value). setback 0 gives cb572441…, setback 2.5 e7e148be…, so the scene is
// sensitive to the setback.
const PRE_CHANGE_DIGEST_SETBACK_1 = "b1d17638f5c9e4d5081537d03e44ee9a9acea60a860c2207824f9964b4c1c605";

// Two independent signalised approaches (n at y = 0, s at y = 40), each 80 m to its stop line, red for 15 s, then green.
// A car stops first on each approach, a motorcycle and a car queue behind it.
function setbackScene(setback, { order = "sorted", offset, behaviourLegacy } = {}) {
  const approach = (key, y) => ({
    lanes: [
      { id: `${key}-in`, centerline_m: [[-80, y, 0], [0, y, 0]], successors: [`${key}-out`], allowed_types: ["car", "motorcycle"] },
      { id: `${key}-out`, centerline_m: [[20, y, 0], [60, y, 0]], successors: [], allowed_types: ["car", "motorcycle"] }],
    movement: { id: `${key}-through`, incoming_lane_id: `${key}-in`, outgoing_lane_id: `${key}-out`, path_m: [[0, y, 0], [20, y, 0]] },
    stop: { id: `stopline:${key}`, line_m: [[0, y - 2, 0], [0, y + 2, 0]], lane_id: `${key}-in` },
    group: { id: `${key}T`, movement_ids: [`${key}-through`], stop_line_ids: [`stopline:${key}`] },
  });
  const parts = [approach("n", 0), approach("s", 40)];
  const map = { topology_version: "connected-3d-v1", coordinate_frame: { axes: "ENU", origin: null, registration: "unregistered_local" },
    lanes: parts.flatMap(p => p.lanes), movements: parts.map(p => p.movement), stop_lines: parts.map(p => p.stop),
    signal_groups: parts.map(p => p.group) };
  const vehicle = (id, type, tick, key) => ({ id, type, tick, start_lane_id: `${key}-in`, end_lane_id: `${key}-out`,
    desired_mps: type === "car" ? 13 : 14, entry_front_s_m: 5, entry_speed_mps: 8 });
  const sorted = [vehicle("c1", "car", 1, "n"), vehicle("c2", "car", 1, "s"), vehicle("m1", "motorcycle", 30, "n"),
    vehicle("m2", "motorcycle", 30, "s"), vehicle("c3", "car", 60, "n"), vehicle("c4", "car", 60, "s")];
  const arrivals = order === "sorted" ? sorted : [sorted[3], sorted[1], sorted[5], sorted[0], sorted[4], sorted[2]];
  const signalIntervals = parts.flatMap(p => [
    { signal_group_id: p.group.id, tick: 0, until_tick: 150, state: "red", source: "fixture" },
    { signal_group_id: p.group.id, tick: 150, until_tick: 301, state: "green", source: "fixture" }]);
  const manifest = { schema_version: "0.1", scenario_id: "g15-setback", site_id: "synthetic", coordinate_frame: map.coordinate_frame,
    step_ns: 100_000_000, duration_ticks: 300,
    closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", signal_stop_setback_m: setback,
      ...(offset !== undefined && { signal_stop_offset_m: offset }),
      ...(behaviourLegacy !== undefined && { behaviour_legacy: behaviourLegacy }) } };
  return { manifest, map, arrivals, signalIntervals };
}

// Fix round 1: yellow onset with each lead vehicle 21 m from the line at 12 m/s, so its comfortable braking distance
// (v²/2b: car b = 4, 18 m; motorcycle b = 3.5, 20.57 m) reaches past its drawn setback line. Green to tick 46, yellow
// 3 s, then red.
const YELLOW = 46;
function dilemmaScene(setback, yellow = YELLOW, behaviourLegacy) {
  const scene = setbackScene(setback, { behaviourLegacy });
  const vehicle = (id, type, key, speed) => ({ id, type, tick: 1, start_lane_id: `${key}-in`, end_lane_id: `${key}-out`,
    desired_mps: speed, entry_front_s_m: 5, entry_speed_mps: speed });
  scene.arrivals = [vehicle("c1", "car", "n", 12), vehicle("m1", "motorcycle", "s", 12)];
  scene.signalIntervals = ["nT", "sT"].flatMap(id => [
    { signal_group_id: id, tick: 0, until_tick: yellow, state: "green", source: "fixture" },
    { signal_group_id: id, tick: yellow, until_tick: yellow + 30, state: "yellow", source: "fixture" },
    { signal_group_id: id, tick: yellow + 30, until_tick: 301, state: "red", source: "fixture" }]);
  return scene;
}

// Pre-flight F10, fix round 1: recorded at commit 8bdbe47 (before the comfortable-stop change and before these tests)
// by .verification/t13-evidence/fr1/pre-change.mjs, a standalone script importing corridor-world.mjs only and running
// setbackScene/dilemmaScene and digest() as written here; JS and the native addon gave the same values. On 8bdbe47 both
// dilemma vehicles stop exactly at their drawn 4 m and 8 m (braking harder than the profile allows).
const PRE_CHANGE_8BDBE47 = {
  setback1: "b1d17638f5c9e4d5081537d03e44ee9a9acea60a860c2207824f9964b4c1c605",
  empirical: "d747d3a92b7d75aafc1cc0cfe1ed5e4a376d29981302df14f646d93c8b8b0d5e",
  dilemma0: "208dc29452ae7784fab7c3148dad7853d0d3e41754419400de25b87a41cdb940",
  dilemma4: "8909f12f8c5f92b68a35f0296d12fe9ccc0b24e0905298bc334331d5fd045a81",
  // dilemmaScene(4, 51): yellow 5 ticks later, the fronts 15 m out at 12 m/s, inside even the line's comfortable braking
  // distance; both vehicles stop at 4 m on 8bdbe47.
  late4: "a2a30f9b7c74b04aa5e65659fe41872870f2296b7a5d1202e5a09d37947cc355",
};
// G27 1b Task 2 (T2 twin): setbackScene(EMPIRICAL) in "off", where the setback draws engine.corridor.signal_stop_setback
// (D11); recorded at d9a7534, re-pinned in Task 5 (D58 and the rest rule move the queued followers' frames) on Actions 46688635123 at 22424f9.
const G27_1B_OFF_EMPIRICAL = "67d3309d1e560523955188ec8de8ffdf1693528ce3c75a7c3c35a60971b014df";

function stopsOf(scene) {
  const world = new CorridorWorld();
  world.reset(scene);
  let frame;
  const stops = {};
  const atYellow = {};
  const yellow = scene.signalIntervals.find(row => row.state === "yellow")?.tick;
  do {
    frame = world.step();
    for (const a of frame.observation.agents) {
      const front = a.position_m[0] + a.length_m / 2;
      if (frame.observation.tick === yellow) atYellow[a.id] = { front, speed: a.velocity_mps[0] };
      if (a.velocity_mps[0] === 0 && stops[a.id] === undefined) stops[a.id] = front;
    }
  } while (!frame.done);
  return { stops, atYellow };
}

function digest(scene) {
  const world = new CorridorWorld();
  const trace = createHash("sha256");
  trace.update(JSON.stringify(world.reset(scene)));
  let frame;
  const stops = {};
  do {
    frame = world.step();
    trace.update(JSON.stringify(frame));
    if (frame.observation.tick === 149) for (const a of frame.observation.agents) stops[a.id] = [a.position_m[0] + a.length_m / 2, a.velocity_mps[0]];
  } while (!frame.done);
  return { digest: trace.digest("hex"), stops };
}

/** Frames with agents and events in id order: equal exactly when every vehicle has the same history in both runs. */
function canonicalDigest(scene) {
  const world = new CorridorWorld();
  const trace = createHash("sha256");
  world.reset(scene);
  let frame;
  do {
    frame = world.step();
    const agents = frame.observation.agents.toSorted((a, b) => a.id.localeCompare(b.id));
    const events = frame.events.map(row => JSON.stringify(row)).sort();
    trace.update(JSON.stringify({ tick: frame.observation.tick, agents, events }));
  } while (!frame.done);
  return trace.digest("hex");
}

const EMPIRICAL = { model: "empirical-quantile-v1", seed: 7, by_type_m: { car: [0.5, 1.5, 4], motorcycle: [0, 0.25] } };

// Only a scene whose vehicles can all stop comfortably before the drawn line keeps its pre-change frames; numeric setbacks
// go through the comfortable-stop gate too (dilemmaScene(4) below changes).
// G27 1b Task 5 (D58 and the rest snap, T2): the queued followers stop exactly under "off" (rule 1b-M), so the frames of this scene move.
// The original is pinned "pre-g27" (the pre-change digest stays); the "(g27-1b)" twin pins the "off" frames, recorded on Actions
// 46688635123 at 22424f9 (rules 1b-R and 1b-S in; js-legacy, js and native identical).
const G27_1B_OFF_SETBACK_1 = "6ac712ffeb8c46a0841072e4346a6b44b990552555fc408e3fd7b67b0e0f07bb";
function numericSetbackCase(behaviourLegacy, expected) {
  const { digest: value, stops } = digest(setbackScene(1, { behaviourLegacy }));
  assert.equal(value, expected);
  assert.ok(Math.abs(stops.c1[0] + 1) < 1e-9 && stops.c1[1] === 0, "the lead car stops 1 m before the line");
}
test("a numeric setback the vehicles can stop for comfortably keeps its pre-change frames", () => {
  numericSetbackCase("pre-g27", PRE_CHANGE_DIGEST_SETBACK_1);
});
test("a numeric setback the vehicles can stop for comfortably keeps its pre-change frames (g27-1b)", () => {
  numericSetbackCase("off", G27_1B_OFF_SETBACK_1);
});

// SUMO 1.28.0 MSVehicle::planMoveInternal (v1_28_0, MSVehicle.cpp:2837, raw-file SHA-256 7d02f211…):
// laneStopOffset = MIN2(laneStopOffset, seen − brakeDist) "to avoid emergency braking if possible".
// G27 1b Task 2 census: T2 (the empirical scene's frames pin the setback draw). The original runs "pre-g27" with its
// 8bdbe47 pins; the (g27-1b) twin runs "off" with the empirical scene repinned and every other assertion unchanged.
function comfortableStopCase(behaviourLegacy, expectedDigests, lateCase = lateStopsBeforeLine) {
  const dilemma = (setback, yellow = YELLOW) => dilemmaScene(setback, yellow, behaviourLegacy);
  const setbackAt = setback => setbackScene(setback, { behaviourLegacy });
  const { stops, atYellow } = stopsOf(dilemma(4));
  const profileBraking = { c1: 4, m1: 3.5 };
  for (const id of ["c1", "m1"]) {
    const { front, speed } = atYellow[id];
    const comfortable = Math.max(0, Math.min(4, -front - speed ** 2 / (2 * profileBraking[id])));
    assert.ok(comfortable > 0 && comfortable < 4, `${id} is inside its comfortable braking distance of the 4 m line`);
    assert.ok(Math.abs(stops[id] + comfortable) < 0.05, `${id} stops at ${-stops[id]} m, its comfortable stop is ${comfortable} m`);
  }
  // A larger draw cannot pull the stop further upstream than the comfortable stop.
  const large = stopsOf(dilemma(8)).stops;
  for (const id of ["c1", "m1"]) assert.ok(Math.abs(large[id] - stops[id]) < 0.05);
  // No setback (S0) and a numeric setback the vehicles can reach are frame-identical to 8bdbe47.
  // One assertion over the three frame digests, so a mismatch reports every actual value at once.
  assert.deepEqual({ dilemma0: digest(dilemma(0)).digest, setback1: digest(setbackAt(1)).digest, empirical: digest(setbackAt(EMPIRICAL)).digest },
    expectedDigests);
  assert.notEqual(digest(dilemma(4)).digest, PRE_CHANGE_8BDBE47.dilemma4);
  // SUMO applies the MIN2 only `if (canBrakeBeforeLaneEnd)`, seen >= brakeDist (MSVehicle.cpp:2806, :2836). A vehicle
  // that cannot stop comfortably even at the line keeps its drawn setback and brakes for it; once its braking distance
  // fits before the line again, the comfortable stop applies. It never ends at the line for want of the guard (an
  // unguarded max(0, min(drawn, seen − brake)) sends both vehicles to the line here), and never upstream of its draw.
  lateCase(dilemma(4, 51), profileBraking);
  assert.notEqual(digest(dilemma(4, 51)).digest, PRE_CHANGE_8BDBE47.late4);
}

function lateStopsBeforeLine(scene, profileBraking) {
  const late = stopsOf(scene);
  for (const id of ["c1", "m1"]) {
    const { front, speed } = late.atYellow[id];
    assert.ok(-front < speed ** 2 / (2 * profileBraking[id]), `${id} cannot stop comfortably before the line at yellow onset`);
    assert.ok(-late.stops[id] > 0.5 && -late.stops[id] <= 4 + 1e-9, `${id} stops ${-late.stops[id]} m before the line`);
  }
}

// G27 1b Task 7D (R25, T2 mover of the late case): in "off" a vehicle that cannot stop at capability before the line at yellow goes through. At yellow
// onset (tick 51) both fronts are 15 m out at 12 m/s; the capability (car 4, motorcycle 3.5 m/s2, grip 1) needs more than 15 m, so neither stops: each
// records one yellow_go on the first yellow step (tick 52), keeps 12 m/s, passes the line on tick 64 (signal_pass) and has no overrun. Pre-g27 keeps the
// original case above (the drawn setback is reached by the legacy one-tick stop).
function lateGoesOnYellow(scene, profileBraking) {
  const late = stopsOf(scene);
  const world = new CorridorWorld();
  world.reset(scene);
  const events = [];
  const speeds = { c1: [], m1: [] };
  let frame;
  do {
    frame = world.step();
    events.push(...frame.events.map(event => ({ ...event, tick: frame.observation.tick })));
    for (const a of frame.observation.agents) if (a.id in speeds && frame.observation.tick <= 70) speeds[a.id].push(a.velocity_mps[0]);
  } while (!frame.done);
  for (const id of ["c1", "m1"]) {
    const { front, speed } = late.atYellow[id];
    assert.ok(-front < speed ** 2 / (2 * profileBraking[id]), `${id} cannot stop comfortably before the line at yellow onset`);
    assert.equal(canStopBefore(-front, speed, profileBraking[id], 0.1, 0, 1e-8), false, `${id} cannot stop at capability either`);
    assert.equal(late.stops[id], undefined, `${id} never stops`);
    const go = events.filter(event => event.type === "yellow_go" && event.agent_id === id);
    assert.deepEqual(go.map(event => [event.tick, event.movement_id, event.speed_mps, event.capability_mps2]),
      [[52, id === "c1" ? "n-through" : "s-through", 12, profileBraking[id]]], `${id}: one yellow_go`);
    assert.ok(Math.abs(go[0].distance_m - -front) < 1e-9, `${id}: decided ${go[0].distance_m} m before the line`);
    assert.deepEqual(events.filter(event => event.type === "signal_pass" && event.agent_id === id).map(event => event.tick), [64]);
    assert.ok(speeds[id].every(value => value === 12), `${id} keeps 12 m/s through the yellow`);
  }
  assert.deepEqual(cannotStopEvents(events), [], "no overrun and no safety_brake");
}

test("a setback a vehicle cannot reach comfortably moves to its comfortable stop, never past the line (fix round 1)", () => {
  comfortableStopCase("pre-g27", { dilemma0: PRE_CHANGE_8BDBE47.dilemma0, setback1: PRE_CHANGE_8BDBE47.setback1, empirical: PRE_CHANGE_8BDBE47.empirical });
});

test("a setback a vehicle cannot reach comfortably moves to its comfortable stop, never past the line; the late vehicles that cannot stop at capability go on yellow (R25) (fix round 1) (g27-1b)", () => {
  // dilemma0 is unchanged under "off" (no queue); setback1 moves with the rest snap (above); the empirical digest was re-pinned from the TAP
  // in 5239290 (G27_1B_OFF_EMPIRICAL) and held by 1b-U.
  comfortableStopCase("off", { dilemma0: PRE_CHANGE_8BDBE47.dilemma0, setback1: G27_1B_OFF_SETBACK_1, empirical: G27_1B_OFF_EMPIRICAL }, lateGoesOnYellow);
});

// G27 1b Task 2 census: T2 (traitFraction is the draw this task changes). The original pins the legacy draw under
// "pre-g27"; the (g27-1b) twin pins the "off" draw, engine.corridor.<purpose of the salt>, recomputed with node:crypto.
test("traitFraction is the queue-start draw plus a salt", () => {
  const pre = { legacy: true };
  const expected = createHash("sha256").update(JSON.stringify([3, "c1", "salt"])).digest().readUInt32LE() / 2 ** 32;
  assert.equal(traitFraction(3, "c1", "salt", pre), expected);
  assert.notEqual(traitFraction(3, "c1", "other", pre), expected);
  assert.notEqual(traitFraction(4, "c1", "salt", pre), expected);
  for (const id of ["a", "b", "c", "d"]) { const u = traitFraction(1, id, "s", pre); assert.ok(u >= 0 && u < 1); }
  assert.throws(() => traitFraction(1.5, "c1", "salt", pre), /trait draw/);
  assert.throws(() => traitFraction(1, 2, "salt", pre), /trait draw/);
  assert.throws(() => traitFraction(1, "c1", "", pre), /trait draw/);
});

test("traitFraction is the queue-start draw plus a salt (g27-1b)", () => {
  const off = { legacy: false };
  const engineDraw = (seed, purpose, id) => (Number(createHash("sha256")
    .update(JSON.stringify(["g27-engine-streams-v1", seed, purpose, id, []])).digest().readBigUInt64BE(0) >> 12n) + 0.5) / 2 ** 52;
  const expected = engineDraw(3, "engine.corridor.signal_stop_setback", "c1");
  assert.equal(traitFraction(3, "c1", SIGNAL_SETBACK_SALT, off), expected);
  assert.equal(traitFraction(3, "c1", "queue_start", off), engineDraw(3, "engine.corridor.queue_start_quantile", "c1"));
  assert.notEqual(traitFraction(3, "c1", "queue_start", off), expected);
  assert.notEqual(traitFraction(4, "c1", SIGNAL_SETBACK_SALT, off), expected);
  for (const id of ["a", "b", "c", "d"]) { const u = traitFraction(1, id, SIGNAL_SETBACK_SALT, off); assert.ok(u > 0 && u < 1); }
  assert.throws(() => traitFraction(3, "c1", "salt", off), /no engine purpose for salt salt/);
  assert.throws(() => traitFraction(1.5, "c1", SIGNAL_SETBACK_SALT, off), /trait draw/);
  assert.throws(() => traitFraction(1, 2, SIGNAL_SETBACK_SALT, off), /trait draw/);
  assert.throws(() => traitFraction(1, "c1", "", off), /trait draw/);
});

test("empirical setbacks interpolate the sorted sample", () => {
  const f = compileSignalSetback({ model: "empirical-quantile-v1", seed: 1, by_type_m: { car: [0, 2], motorcycle: [1] } }, profiles, undefined, FOLLOW);
  assert.equal(f({ id: "m", type: "motorcycle" }), 1);
  const v = f({ id: "c", type: "car" });
  assert.ok(v >= 0 && v <= 2);
  assert.equal(f({ id: "c", type: "car" }), v);
  // Linear interpolation at u·(n − 1) of the sorted sample, u = traitFraction(seed, id, "signal_stop_setback").
  assert.equal(SIGNAL_SETBACK_SALT, "signal_stop_setback");
  assert.equal(v, 2 * traitFraction(1, "c", SIGNAL_SETBACK_SALT, FOLLOW));
  const g = compileSignalSetback(EMPIRICAL, profiles, undefined, FOLLOW);
  for (const id of ["c1", "c2", "c3", "x", "y"]) {
    const at = traitFraction(7, id, SIGNAL_SETBACK_SALT, FOLLOW) * 2;
    const i = Math.floor(at);
    assert.equal(g({ id, type: "car" }), EMPIRICAL.by_type_m.car[i] + (at - i) * (EMPIRICAL.by_type_m.car[i + 1] - EMPIRICAL.by_type_m.car[i]));
  }
  // A numeric spec is today's constant; undefined is 0.
  assert.equal(compileSignalSetback(1.5, profiles, undefined, FOLLOW)({ id: "c", type: "car" }), 1.5);
  assert.equal(compileSignalSetback(undefined, profiles, undefined, FOLLOW)({ id: "c", type: "car" }), 0);
  assert.throws(() => g({ id: "b", type: "bus" }), /no signal stop setback sample for bus/);
});

test("setback draws do not depend on advance order", () => {
  const shuffledArrivalIds = setbackScene(EMPIRICAL, { order: "shuffled" });
  const sortedArrivalIds = setbackScene(EMPIRICAL);
  assert.equal(canonicalDigest(shuffledArrivalIds), canonicalDigest(sortedArrivalIds));
  // The draws differ between the two lead cars, so an order-dependent draw would swap them and change the frames.
  const f = compileSignalSetback(EMPIRICAL, profiles, undefined, FOLLOW);
  assert.notEqual(f({ id: "c1", type: "car" }), f({ id: "c2", type: "car" }));
  const { stops } = digest(sortedArrivalIds);
  for (const id of ["c1", "c2"]) {
    assert.ok(Math.abs(stops[id][0] + f({ id, type: "car" })) < 1e-8, `${id} stops at its own setback`);
    assert.equal(stops[id][1], 0);
  }
});

test("invalid setback specs are rejected", () => {
  const spec = by_type_m => ({ model: "empirical-quantile-v1", seed: 1, by_type_m });
  assert.throws(() => compileSignalSetback({ model: "empirical-quantile-v1", seed: 1, by_type_m: { car: [2, 1] } }, profiles, undefined, FOLLOW), /sorted/);
  assert.throws(() => compileSignalSetback(spec({ car: [-1, 1] }), profiles, undefined, FOLLOW), /finite nonnegative/);
  assert.throws(() => compileSignalSetback(spec({ car: [0, Infinity] }), profiles, undefined, FOLLOW), /finite nonnegative/);
  assert.throws(() => compileSignalSetback(spec({ car: [] }), profiles, undefined, FOLLOW), /non-empty/);
  assert.throws(() => compileSignalSetback(spec({ truck: [1] }), profiles, undefined, FOLLOW), /unknown vehicle type truck/);
  assert.throws(() => compileSignalSetback(spec({}), profiles, undefined, FOLLOW), /Invalid signal stop setback/);
  assert.throws(() => compileSignalSetback({ ...spec({ car: [1] }), model: "lognormal" }, profiles, undefined, FOLLOW), /Invalid signal stop setback/);
  assert.throws(() => compileSignalSetback({ ...spec({ car: [1] }), seed: "$run_seed" }, profiles, undefined, FOLLOW), /Invalid signal stop setback/);
  assert.throws(() => compileSignalSetback({ ...spec({ car: [1] }), extra: 1 }, profiles, undefined, FOLLOW), /Invalid signal stop setback/);
  assert.throws(() => compileSignalSetback(-1, profiles, undefined, FOLLOW), /nonnegative distance/);
  // The world validates the manifest field the same way.
  assert.throws(() => new CorridorWorld().reset(setbackScene({ model: "empirical-quantile-v1", seed: 1, by_type_m: { car: [2, 1] } })), /sorted/);
  assert.throws(() => new CorridorWorld().reset(setbackScene("1")), /nonnegative distance/);
});

// E2 S3 (Task 13 ruling): the site's per-class stop-position offset is geometry (A03 cars stop at the upstream edge of the
// waiting box, 5.36 m); the drawn trait is the signed residual about it, and only the total is clamped at 0.
const RESIDUAL = { model: "empirical-quantile-v1", seed: 7, by_type_m: { car: [-1.042, -0.423, 0.063, 0.842], motorcycle: [0.3, 0.5] } };
const A03_OFFSET = { car: 5.36, motorcycle: 0 };
const interpolate = (values, u) => { const at = u * (values.length - 1); const i = Math.floor(at);
  return i + 1 < values.length ? values[i] + (at - i) * (values[i + 1] - values[i]) : values[i]; };
const IDS = ["c1", "c2", "c3", "c4", "a", "b", "c", "d", "e", "f", "g", "h"];

test("a site stop offset is geometry added to the signed residual; only the total is clamped at 0", () => {
  const f = compileSignalSetback(RESIDUAL, profiles, A03_OFFSET, FOLLOW);
  const residual = id => interpolate(RESIDUAL.by_type_m.car, traitFraction(7, id, SIGNAL_SETBACK_SALT, FOLLOW));
  for (const id of IDS) assert.equal(f({ id, type: "car" }), Math.max(0, 5.36 + residual(id)));
  // Negative residuals survive: some cars stop inside the box, downstream of the 5.36 m line, and the clamp does not bind.
  const inside = IDS.filter(id => residual(id) < 0);
  assert.ok(inside.length > 0, "the fixture ids draw at least one negative residual");
  for (const id of inside) { assert.ok(f({ id, type: "car" }) < 5.36); assert.ok(f({ id, type: "car" }) > 0); }
  // At a site without an offset (A02), a negative total is clamped at the stop line.
  const g = compileSignalSetback(RESIDUAL, profiles, { car: 0, motorcycle: 0 }, FOLLOW);
  for (const id of IDS) assert.equal(g({ id, type: "car" }), Math.max(0, residual(id)));
  assert.ok(inside.every(id => g({ id, type: "car" }) === 0));
  // The draw is the same trait with or without the offset: the offset moves the line, not the driver.
  const m = id => interpolate(RESIDUAL.by_type_m.motorcycle, traitFraction(7, id, SIGNAL_SETBACK_SALT, FOLLOW));
  for (const id of IDS.map(id => `m-${id}`)) assert.equal(f({ id, type: "motorcycle" }), m(id));
  // Offsets apply to numeric setbacks too; an absent offset is today's behaviour.
  assert.equal(compileSignalSetback(1, profiles, { car: 2, motorcycle: 0 }, FOLLOW)({ id: "x", type: "car" }), 3);
  assert.equal(compileSignalSetback(1, profiles, undefined, FOLLOW)({ id: "x", type: "car" }), 1);
});

test("invalid stop offsets are rejected, and signed samples need an offset", () => {
  assert.throws(() => compileSignalSetback(RESIDUAL, profiles, undefined, FOLLOW), /finite nonnegative/);
  assert.throws(() => compileSignalSetback(RESIDUAL, profiles, { truck: 1 }, FOLLOW), /unknown vehicle type truck/);
  assert.throws(() => compileSignalSetback(RESIDUAL, profiles, { car: -1, motorcycle: 0 }, FOLLOW), /stop offset .*finite nonnegative/);
  assert.throws(() => compileSignalSetback(RESIDUAL, profiles, { car: Infinity }, FOLLOW), /stop offset .*finite nonnegative/);
  assert.throws(() => compileSignalSetback(RESIDUAL, profiles, 5, FOLLOW), /Invalid signal stop offset/);
  assert.throws(() => compileSignalSetback(RESIDUAL, profiles, {}, FOLLOW), /Invalid signal stop offset/);
  assert.throws(() => compileSignalSetback({ ...RESIDUAL, by_type_m: { car: [0, NaN] } }, profiles, A03_OFFSET, FOLLOW), /finite/);
  assert.throws(() => compileSignalSetback(RESIDUAL, profiles, { car: 5.36 }, FOLLOW)({ id: "m", type: "motorcycle" }), /no signal stop offset for motorcycle/);
  assert.throws(() => new CorridorWorld().reset(setbackScene(1, { offset: { car: -2 } })), /stop offset/);
  assert.throws(() => new CorridorWorld().reset(setbackScene(1, { offset: "5" })), /Invalid signal stop offset/);
});

test("vehicles stop at the offset line plus their residual", () => {
  const scene = setbackScene(RESIDUAL, { offset: A03_OFFSET });
  const f = compileSignalSetback(RESIDUAL, profiles, A03_OFFSET, FOLLOW);
  const { stops } = digest(scene);
  for (const id of ["c1", "c2"]) {
    assert.ok(Math.abs(stops[id][0] + f({ id, type: "car" })) < 1e-8, `${id} stops ${f({ id, type: "car" })} m before the line`);
    assert.equal(stops[id][1], 0);
  }
  assert.equal(canonicalDigest(setbackScene(RESIDUAL, { offset: A03_OFFSET, order: "shuffled" })), canonicalDigest(scene));
});

const worldModule = new URL("./corridor-world.mjs", import.meta.url).href;
const kernelModule = new URL("./corridor-longitudinal.mjs", import.meta.url).href;

function runFixture(nativeAddon, scene = setbackScene(EMPIRICAL)) {
  const code = `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { longitudinalBackend } from ${JSON.stringify(kernelModule)};
const world = new CorridorWorld();
const trace = createHash("sha256");
trace.update(JSON.stringify(world.reset(${JSON.stringify(scene)})));
let frame;
let frames = 1;
do { frame = world.step(); trace.update(JSON.stringify(frame)); frames++; } while (!frame.done);
console.log(JSON.stringify({ backend: longitudinalBackend, frames, digest: trace.digest("hex") }));`;
  const env = { ...process.env };
  if (nativeAddon) env.JUNCTION_NATIVE_CORE = nativeAddon;
  else delete env.JUNCTION_NATIVE_CORE;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", code], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

test("C++ and JS frames match with empirical setbacks", { skip: !addon && "Set JUNCTION_NATIVE_CORE to the built addon" }, t => {
  const js = runFixture();
  const native = runFixture(addon);
  assert.equal(js.backend, "javascript");
  assert.equal(native.backend, "cpp");
  assert.equal(native.frames, 301);
  assert.equal(native.digest, js.digest);
  assert.equal(js.digest, digest(setbackScene(EMPIRICAL)).digest, "the child process runs the same scene");
  t.diagnostic(`301 matching frames, SHA-256 ${native.digest}`);
});

test("C++ and JS frames match when the comfortable stop binds (fix round 1)", { skip: !addon && "Set JUNCTION_NATIVE_CORE to the built addon" }, t => {
  const scene = dilemmaScene(4);
  const js = runFixture(undefined, scene);
  const native = runFixture(addon, scene);
  assert.equal(js.backend, "javascript");
  assert.equal(native.backend, "cpp");
  assert.equal(native.frames, 301);
  assert.equal(native.digest, js.digest);
  assert.equal(js.digest, digest(scene).digest, "the child process runs the same scene");
  t.diagnostic(`301 matching frames, SHA-256 ${native.digest}`);
});

test("C++ and JS frames match with a site stop offset and signed residuals (E2 S3)", { skip: !addon && "Set JUNCTION_NATIVE_CORE to the built addon" }, t => {
  const scene = setbackScene(RESIDUAL, { offset: A03_OFFSET });
  const js = runFixture(undefined, scene);
  const native = runFixture(addon, scene);
  assert.equal(js.backend, "javascript");
  assert.equal(native.backend, "cpp");
  assert.equal(native.frames, 301);
  assert.equal(native.digest, js.digest);
  assert.equal(js.digest, digest(scene).digest, "the child process runs the same scene");
  t.diagnostic(`301 matching frames, SHA-256 ${native.digest}`);
});
