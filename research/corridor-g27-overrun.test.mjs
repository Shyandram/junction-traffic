// G27 phase 1b, Task 7 (D12 c, D13 b, R22, R31, N10). Sub-phase 7A: the longitudinal solver (mode 0 legacy, mode 1 "off"), the C++ mirror, the
// ABI constant and the stale-core fail-fast. Later sub-phases append the per-class overrun, yellow and early-deceleration tests to this file.
// Every kernel test runs the JavaScript reference and, when JUNCTION_NATIVE_CORE is set, the native kernel, and requires them to agree bit for bit.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { advanceLongitudinalReference, advanceLongitudinalVehicle, asksStartResponse, canStopBefore, LONGITUDINAL_ABI, solveLongitudinalReference,
  stationarySafeSpeed } from "./corridor-longitudinal.mjs";
import { nativeCore } from "../physics/native-core.js";
import { OVERRUN_GATE_SOURCES } from "./corridor-world.mjs";
import { WORLD_CASES } from "./corridor-g27-overrun-cases.mjs";
import { cannotStopEvents, collisionPairs, OVERRUN_CLASSES, OVERRUN_TYPES, overrunClass, overrunEpisodes, physicalOverruns } from "./corridor-overrun.mjs";

const addon = process.env.JUNCTION_NATIVE_CORE;
const kernelModule = new URL("./corridor-longitudinal.mjs", import.meta.url).href;
const worldModule = new URL("./corridor-world.mjs", import.meta.url).href;
const casesModule = new URL("./corridor-g27-overrun-cases.mjs", import.meta.url).href;
const DT = 0.1;
const TOL = 1e-8;
const kernels = [["reference", advanceLongitudinalReference]];
if (addon) kernels.push(["native", advanceLongitudinalVehicle]);

// speed, freeSpeed, room, stoppingRoom, braking, preferredBraking, dt, tolerance, pacedSpeed, spacing, leaderSpeed, leaderBraking, leaderHeadway,
// position, limit, restSnap, mode, contactRoom. Test fixture, not a model value.
const call = (kernel, over = {}) => {
  const a = { speed: 10, free: 10, room: 0.5, stopping: Infinity, braking: 4, preferred: 4, paced: Infinity, spacing: Infinity, leaderSpeed: 0,
    leaderBraking: 0, headway: 0, position: 100, limit: 1000, snap: 0, mode: 1, contact: Infinity, ...over };
  return kernel(a.speed, a.free, a.room, a.stopping, a.braking, a.preferred, DT, TOL, a.paced, a.spacing, a.leaderSpeed, a.leaderBraking,
    a.headway, a.position, a.limit, a.snap, a.mode, a.contact);
};

// C-MZ1 MZ-6 (spec section 8): ABI 3 adds the Member job column (33) and the visible limits
test("native core reports longitudinal ABI 3 and the 33-column centered job", { skip: !addon }, () => {
  assert.equal(LONGITUDINAL_ABI, 3);
  assert.equal(nativeCore.longitudinalAdvanceAbi, 3);
  assert.equal(nativeCore.centeredRoadJobStride, 33);
});

test("stationarySafeSpeed keeps the legacy formula: rest inside the tolerance, else the speed that still stops in the room", () => {
  assert.equal(stationarySafeSpeed(TOL, 4, DT, TOL), 0);
  assert.equal(stationarySafeSpeed(0, 4, DT, TOL), 0);
  const step = 4 * DT;
  assert.equal(stationarySafeSpeed(25, 4, DT, TOL), Math.sqrt(step ** 2 + 2 * 4 * 25) - step);
  // the solver's obstacle bound is this value, so the extraction changed nothing
  const solved = solveLongitudinalReference(10, 20, 30, 25, 4, 4, DT, TOL, Infinity, Infinity);
  assert.equal(solved.boundedSpeed, Math.min(20, Math.max(0, 10 - 4 * DT, stationarySafeSpeed(25, 4, DT, TOL))));
});

test("canStopBefore: the boundary of a multi-step rollout at capability; equality can stop", () => {
  // dt 1 s, capability 2 m/s2: stationarySafeSpeed(3) = sqrt(4 + 12) - 2 = 2, so speed 4 leaves exactly 4 - 2 = 2 after one step. Test fixture.
  assert.equal(stationarySafeSpeed(3, 2, 1, 0), 2);
  assert.equal(canStopBefore(3, 4, 2, 1, 0, 0), true, "equality does not trigger");
  assert.equal(canStopBefore(3, 4.0000001, 2, 1, 0, 0), false);
  assert.equal(canStopBefore(3.000001, 4.0000001, 2, 1, 0, 0), true, "a little more room restores it");
  // the reaction time spends distance at the current speed: 3 + 4 * 0.5 leaves 3 again
  assert.equal(canStopBefore(5, 4, 2, 1, 0.5, 0), true);
  assert.equal(canStopBefore(4.9999999, 4, 2, 1, 0.5, 0), false);
  // inside the tolerance only rest is safe, and the tolerance widens the comparison: floor 0.25 against 0 + tolerance 0.25
  assert.equal(canStopBefore(0.25, 1.25, 2, 0.5, 0, 0.25), true);
  assert.equal(canStopBefore(0.25, 1.2500001, 2, 0.5, 0, 0.25), false);
  // a vehicle that one step of braking brings to rest can always stop
  assert.equal(canStopBefore(0, 1, 2, 1, 0, 0), true);
  // the tolerance defaults to 0 (7A review: a four-argument call compared against NaN and always answered false), and a non-finite one throws
  assert.equal(canStopBefore(3, 4, 2, 1), true, "four arguments: equality can stop");
  assert.equal(canStopBefore(3, 4.0000001, 2, 1), false);
  assert.equal(canStopBefore(3, 4, 2, 1, 0), true, "five arguments");
  for (const bad of [NaN, Infinity, "0.1"]) assert.throws(() => canStopBefore(3, 4, 2, 1, 0, bad), /finite tolerance/, String(bad));
});

for (const [name, kernel] of kernels) {
  test(`${name}: mode 1 overruns when floor * dt > contactRoom + tolerance, and nothing clamps to room (R22)`, () => {
    const floorSpeed = 10 - 4 * DT; // 9.6 m/s, one step of braking at capability
    const floorTravel = floorSpeed * DT;
    const over = call(kernel, { room: 0.5, contact: floorTravel - 2 * TOL });
    assert.equal(over.overrun, true);
    assert.equal(over.gapIntrusion, false, "an overrun is not also a gap intrusion");
    assert.equal(over.safetyBrake, false, "safetyBrake keeps its legacy meaning and is reported in mode 0 only");
    assert.equal(over.nextSpeed, floorSpeed);
    assert.equal(over.nextPosition, 100 + floorSpeed * DT, "advances physically past the 0.5 m room");
    assert.ok(over.nextPosition - 100 > 0.5, "nothing clamps to room");
    // within the tolerance is not an overrun
    const within = call(kernel, { room: 0.5, contact: floorTravel - 0.5 * TOL });
    assert.equal(within.overrun, false);
  });

  test(`${name}: mode 1 without an overrun records a gap intrusion and keeps the planned speed (R22)`, () => {
    const intrusion = call(kernel, { room: 0.5, contact: 2 });
    assert.equal(intrusion.overrun, false);
    assert.equal(intrusion.gapIntrusion, true, "planned 1.0 m past a 0.5 m room");
    assert.equal(intrusion.nextSpeed, intrusion.plannedSpeed);
    assert.equal(intrusion.nextSpeed, 10);
    assert.equal(intrusion.nextPosition, 101, "not clamped to room");
    assert.equal(intrusion.safetyBrake, false);
    // the same call in mode 0 is the legacy clamp: safety brake, room / dt, clamped position
    const legacy = call(kernel, { room: 0.5, contact: 2, mode: 0 });
    assert.equal(legacy.safetyBrake, true);
    assert.equal(legacy.nextSpeed, 0.5 / DT);
    assert.equal(legacy.nextPosition, 100.5);
    assert.equal(legacy.overrun, false);
    assert.equal(legacy.gapIntrusion, false);
    // a planned step inside the room reports neither
    const clear = call(kernel, { room: 5, contact: 5 });
    assert.equal(clear.overrun, false);
    assert.equal(clear.gapIntrusion, false);
    assert.equal(clear.nextSpeed, 10);
  });

  test(`${name}: mode 1 still stops at the route limit`, () => {
    const result = call(kernel, { room: 5, contact: 5, limit: 100.4 });
    assert.equal(result.nextPosition, 100.4);
    const overrun = call(kernel, { room: 0.5, contact: 0.1, limit: 100.4 });
    assert.equal(overrun.overrun, true);
    assert.equal(overrun.nextPosition, 100.4, "an overrun near the end of the route still stops at the limit");
  });

  test(`${name}: mode 0 with and without the trailing arguments is the same legacy call, and an unknown mode throws`, () => {
    const six = call(kernel, { mode: 0, contact: Infinity });
    const args = [10, 10, 0.5, Infinity, 4, 4, DT, TOL, Infinity, Infinity, 0, 0, 0, 100, 1000];
    for (const trailing of [[], [0], [0, 0], [0, 0, Infinity]]) {
      assert.deepEqual(kernel(...args, ...trailing), six, `${trailing.length} trailing arguments`);
    }
    for (const bad of [2, -1, NaN, 0.5]) assert.throws(() => call(kernel, { mode: bad }), /mode/, `mode ${bad}`);
  });
}

test("mode 1: the 1b-M rest roll, restHeld and a NaN contact room are equal in the reference and the C++ kernel", () => {
  // The rest roll is the signed rest rule (rules 1b-M, 1b-R, 1b-S): a stated extension of the plan's mode 1 text. It stays in mode 1, within capability by
  // construction (the roll speed is at most speed - braking * dt up to the target). Each row: speed, room, spacing, leader speed, headway, contact room.
  const rows = [
    { speed: 0.05, room: 0.04, spacing: 0.04, leaderSpeed: 0, headway: 1 },             // rolls the last 0.04 m, then stops exactly
    { speed: 0, room: 5e-9, spacing: 5e-9, leaderSpeed: 0, headway: 0.1 },              // held at exact rest (restHeld), planned speed above the tolerance
    { speed: 0.3, room: 0.35, spacing: 0.35, leaderSpeed: 0, headway: 1 },              // a faster follower: not a roll
    { speed: 0, room: 20, spacing: 20, leaderSpeed: 0.5, headway: 1 },                  // a moving leader
    { speed: 0.45, room: 0.04, spacing: 0.04, leaderSpeed: 0, headway: 1, contact: 0.001 }, // an overrun (floor 0.05 m/s) while a roll to 0.1 m/s would otherwise apply
  ];
  const results = kernels.map(([name, kernel]) => [name, rows.map(row => call(kernel, { free: 13, stopping: 5, braking: 4, preferred: 4, leaderBraking: 4, snap: 0.1, mode: 1,
    position: 10, limit: 100, ...row }))]);
  const [reference] = results;
  assert.equal(reference[1][0].restHeld, false);
  assert.equal(reference[1][0].nextSpeed, Math.min(0.1, 0.04 / DT, 13), "the roll speed");
  assert.equal(reference[1][1].restHeld, true, "held at exact rest in mode 1");
  assert.equal(reference[1][1].nextSpeed, 0);
  assert.equal(reference[1][4].overrun, true, "an overrun takes the floor speed, not the roll");
  assert.ok(Math.abs(reference[1][4].nextSpeed - 0.05) < 1e-12);
  assert.equal(reference[1][4].restHeld, false);
  for (const [name, rowsOf] of results.slice(1)) assert.deepEqual(rowsOf, reference[1], `${name} equals the reference`);
  for (const [name, kernel] of kernels) {
    for (const contact of [NaN]) {
      const result = call(kernel, { speed: 12, free: 12, room: 0.5, contact });
      assert.equal(result.overrun, false, `${name}: a NaN contact room is never an overrun`);
      assert.equal(result.gapIntrusion, true, name);
    }
  }
});

test("the single-vehicle binding defaults mode and contact room for 15-argument callers", { skip: !addon }, () => {
  const args = [10, 13, 0.5, 5, 4, 3, DT, TOL, Infinity, 0.5, 0, 0, 0, 100, 1000];
  const legacy = advanceLongitudinalReference(...args);
  assert.deepEqual(nativeCore.advanceLongitudinalVehicle(...args), legacy, "15 arguments: mode 0, contact room infinity");
  assert.deepEqual(nativeCore.advanceLongitudinalVehicle(...args, 0), legacy, "16 arguments (the rest snap)");
  assert.deepEqual(nativeCore.advanceLongitudinalVehicle(...args, 0, 0), legacy, "17 arguments: mode 0");
  assert.deepEqual(nativeCore.advanceLongitudinalVehicle(...args, 0, 0, Infinity), legacy, "18 arguments");
  assert.equal(legacy.safetyBrake, true, "the fixture is a clamped step, so it would differ if the defaults were wrong");
  // a mode 1 call without a contact room has an infinite contact room: it never overruns
  const open = nativeCore.advanceLongitudinalVehicle(...args, 0, 1);
  assert.equal(open.overrun, false);
  assert.equal(open.gapIntrusion, true);
  assert.throws(() => nativeCore.advanceLongitudinalVehicle(...args.slice(0, 14)), /fifteen to twenty-one/);
  assert.throws(() => nativeCore.advanceLongitudinalVehicle(...args, 0, 2), /mode/);
});

test("the centered batch carries Mode and ContactRoom and returns the winning contact operand", { skip: !addon }, () => {
  // One car, a fixed 0.5 m gate gap (a rule line, so it is also its contact room), 10 m/s, braking 4 m/s2, dt 0.1 s. Test fixture, not a model value.
  const overrunFlag = 2048, gapIntrusionFlag = 4096, ContactCaller = 0, ContactGate = 2;
  const run = (mode, contactRoom) => {
    const road = nativeCore.createRoadOccupancyIndex();
    const geometry = new Float64Array([0, 0, 1000, 0, 0, NaN, Infinity]); // ABI 3: VisibleLimit +Infinity
    const jobs = new Float64Array([0, 1, 1, 100, 2.25, 1.5, 10, 10, 4, 4, 0, 1000, -1, 0.5, 0, 0, 0, 0, 3.8, 0, 0, 0, 0, Infinity, 0.9, 1,
      Infinity, 0, 0, mode, contactRoom, 0, 0]); // ABI 3: Member 0
    const output = new Float64Array(17), sweeps = new Float64Array(6), empty = new Float64Array(0);
    // receiving slots, path states and merge states are written, so each needs its own array
    nativeCore.advanceCenteredRoadBatch(road, geometry, jobs, empty, new Float64Array(0), empty, empty, empty, empty, empty,
      new Float64Array(0), empty, new Float64Array(0), DT, TOL, output, sweeps);
    return { speed: output[0], position: output[1], safetyBrake: output[4], flags: output[9], contactRoom: output[12], winner: output[13],
      winnerIndex: output[14] };
  };
  const reference = (mode, contactRoom) => advanceLongitudinalReference(10, 10, 0.5, 0.5, 4, 4, DT, TOL, Infinity, Infinity, 0, 0, 0, 100, 1000, 0,
    mode, contactRoom);
  const legacy = run(0, Infinity);
  assert.equal(legacy.safetyBrake, 1);
  assert.equal(legacy.speed, reference(0, Infinity).nextSpeed);
  assert.equal(legacy.flags & (overrunFlag | gapIntrusionFlag), 0, "mode 0 sets neither flag");
  // mode 1: the gate line is the contact room, and braking at capability still reaches past it
  const gate = run(1, Infinity);
  assert.equal(gate.safetyBrake, 0);
  assert.equal(gate.flags & overrunFlag, overrunFlag);
  assert.equal(gate.contactRoom, 0.5);
  assert.equal(gate.winner, ContactGate);
  assert.equal(gate.winnerIndex, -1, "the static JS gate has no open-gate index");
  const expected = reference(1, 0.5);
  assert.equal(gate.speed, expected.nextSpeed);
  assert.equal(gate.position, expected.nextPosition);
  assert.equal(gate.speed, 10 - 4 * DT, "brakes at capability, no teleport");
  // a caller cap tighter than the line wins and is reported as the caller's
  const capped = run(1, 0.1);
  assert.equal(capped.winner, ContactCaller);
  assert.equal(capped.contactRoom, 0.1);
  assert.equal(capped.flags & overrunFlag, overrunFlag);
  // a caller cap beyond the line does not change the winner
  assert.equal(run(1, 5).winner, ContactGate);
  // an invalid mode in the job fails loudly (7A review): NaN, 2 and -1 never run as legacy
  for (const bad of [NaN, 2, -1]) {
    assert.throws(() => run(bad, Infinity), /Invalid centered road job/, `mode ${bad}`);
  }
});

test("moving-leader following at headway = dt for 60 s gives 0 overruns, JS equals C++ (C3)", () => {
  // Kernel level, mode 1: two cars at 8 m/s with a 0.5 m gap and headway 0.1 s = dt (test fixture, not a model value). The contact room is the
  // gap plus the leader's minimum travel max(0, vL - bL * dt) * dt. 600 ticks of 0.1 s.
  const trace = kernel => {
    const speedL = 8, brakingL = 4, headway = DT;
    let gap = 0.5, speed = 8, position = 0, overruns = 0, minimumGap = gap;
    const frames = [];
    for (let tick = 0; tick < 600; tick++) {
      const contact = gap + Math.max(0, speedL - brakingL * DT) * DT;
      const step = kernel(speed, Math.min(8, speed + 3 * DT), gap, Infinity, 4, 2, DT, TOL, Infinity, gap, speedL, brakingL, headway,
        position, 1e9, 0, 1, contact);
      overruns += step.overrun ? 1 : 0;
      gap += speedL * DT - (step.nextPosition - position);
      position = step.nextPosition;
      speed = step.nextSpeed;
      minimumGap = Math.min(minimumGap, gap);
      frames.push([step.nextSpeed, step.nextPosition, step.overrun, step.gapIntrusion]);
    }
    return { overruns, minimumGap, frames };
  };
  const reference = trace(advanceLongitudinalReference);
  assert.equal(reference.overruns, 0);
  assert.ok(reference.minimumGap > 0, `the follower never reaches the leader (${reference.minimumGap} m)`);
  if (addon) assert.deepEqual(trace(advanceLongitudinalVehicle), reference, "native kernel frames equal the reference");
});

const followingWorld = `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { longitudinalBackend } from ${JSON.stringify(kernelModule)};
const scene = {
  manifest: { schema_version: "0.1", scenario_id: "moving-leader-headway-dt", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 600,
    closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", leader_headway_s: 0.1, behaviour_legacy: "off" } },
  map: { topology_version: "connected-3d-v1", lanes: [{ id: "road", centerline_m: [[0, 0, 0], [1000, 0, 0]],
    allowed_types: ["car"], successors: [] }], movements: [], signal_groups: [], stop_lines: [] },
  arrivals: [
    { id: "leader", type: "car", tick: 1, start_lane_id: "road", end_lane_id: "road", desired_mps: 8, entry_front_s_m: 60, entry_speed_mps: 8 },
    { id: "follower", type: "car", tick: 1, start_lane_id: "road", end_lane_id: "road", desired_mps: 14, entry_front_s_m: 20, entry_speed_mps: 8 },
  ],
};
const world = new CorridorWorld();
const trace = createHash("sha256");
trace.update(JSON.stringify(world.reset(scene)));
let frame, ticks = 0, overruns = 0, gap = Infinity;
const eventTypes = new Set();
do {
  frame = world.step();
  trace.update(JSON.stringify(frame));
  ticks++;
  for (const event of frame.events) { eventTypes.add(event.type); if (/overrun/.test(event.type)) overruns++; }
  const [leader, follower] = frame.observation.agents;
  if (leader && follower) gap = Math.min(gap, leader.s_m - leader.length_m / 2 - follower.s_m - follower.length_m / 2);
} while (!frame.done);
console.log(JSON.stringify({ backend: longitudinalBackend, ticks, overruns, gap, eventTypes: [...eventTypes].sort(), hash: trace.digest("hex") }));
// 7B: "off" runs the kernel in mode 1 (safety_brake is never reported there), so the overrun count above is a real count; the queue case of
// WORLD_CASES (corridor-g27-overrun-cases.mjs) shows the mode-1 diagnostics (gap_intrusion) in a world.
`;

test("moving-leader following in the world at headway = dt for 60 s gives 0 overruns and equal frames in JS and C++", () => {
  // Admission cannot place a follower 0.5 m behind a leader, so the world scene lets a faster follower catch up and settle at headway = dt.
  const run = native => {
    const env = { ...process.env };
    if (native) env.JUNCTION_NATIVE_CORE = addon;
    else delete env.JUNCTION_NATIVE_CORE;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", followingWorld], { env, encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout.trim().split("\n").pop());
  };
  const js = run(false);
  assert.equal(js.backend, "javascript");
  assert.equal(js.ticks, 600);
  assert.equal(js.overruns, 0);
  assert.ok(!js.eventTypes.includes("safety_brake"), "off runs in mode 1: no safety_brake");
  assert.ok(js.gap > 0, `the follower never touches the leader (${js.gap} m)`);
  if (addon) {
    const cpp = run(true);
    assert.equal(cpp.backend, "cpp");
    assert.deepEqual({ ...cpp, backend: undefined }, { ...js, backend: undefined }, "frames, events and the trace hash are equal");
  }
});

// C7-1 (controller, 2026-12-02, Codex agrees): in mode 1 a resting follower behind a MOVING leader with room ~ 0 asks its start response when its planned step
// fits the contact room (the legacy clamp made nextSpeed ~ 0, so it never asked). The plan then decides: a required wait holds it (queue_start_response, speed 0), no
// wait lets it move at the planned speed, and the step records gap_intrusion either way. A follower the rest rule holds at exact rest (restHeld) never asks.
for (const [name, kernel] of kernels) {
  test(`${name}: C7-1 start response behind a moving leader (asks), no response at exact rest (restHeld)`, () => {
    const moving = { speed: 0, free: 10, room: 0.05, spacing: 0.05, leaderSpeed: 3, leaderBraking: 4, headway: 1, snap: 0.1, contact: 0.05 + (3 - 0.4) * 0.1 };
    const asks = call(kernel, moving);
    assert.equal(asks.gapIntrusion, true, "the step records gap_intrusion");
    assert.equal(asks.overrun, false);
    assert.ok(asks.nextSpeed > TOL && asks.nextSpeed === asks.plannedSpeed, "it moves at the planned speed unless the plan says wait");
    assert.equal(asksStartResponse(asks, TOL), true, "so it asks its start response");
    // the planned travel fits the contact room: the condition of the rule
    assert.ok(asks.plannedSpeed * DT <= moving.contact + TOL);
    // a required wait holds it: the world applies heldPosition, which is its start position
    assert.equal(asks.heldPosition, 100);
    // restHeld: exact rest, a gap too small to move into, the leader at rest: never asks
    const held = call(kernel, { speed: 0, free: 10, room: 5e-9, spacing: 5e-9, leaderSpeed: 0, headway: 0.1, snap: 0.1, contact: 5e-9 });
    assert.deepEqual([held.restHeld, held.nextSpeed], [true, 0]);
    assert.equal(asksStartResponse(held, TOL), false);
  });
}

test("a stale native core fails loudly", () => {
  const dir = mkdtempSync(join(tmpdir(), "junction-g27-"));
  try {
    // A stub core that has the single-vehicle function (so the older check passes) but a missing or different longitudinalAdvanceAbi.
    const stubs = [["missing", "", "undefined"], ["abi1", "exports.longitudinalAdvanceAbi = 1;", "1"], ["abi2", "exports.longitudinalAdvanceAbi = 2;", "2"],
      ["abi4", "exports.longitudinalAdvanceAbi = 4;", "4"]];
    for (const [label, abi, shown] of stubs) {
      const stub = join(dir, `${label}.cjs`);
      writeFileSync(stub, `exports.advanceLongitudinalVehicle = () => ({});\n${abi}\n`);
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(kernelModule)});`],
        { env: { ...process.env, JUNCTION_NATIVE_CORE: stub }, encoding: "utf8" });
      assert.notEqual(child.status, 0, `${label}: the import must fail`);
      assert.match(child.stderr, /Rebuild JUNCTION_NATIVE_CORE/, label);
      assert.ok(child.stderr.includes(`longitudinal ABI ${shown}, expected 3`), `${label}: ${child.stderr}`);
    }
    // the matching ABI imports
    const good = join(dir, "good.cjs");
    writeFileSync(good, "exports.advanceLongitudinalVehicle = () => ({});\nexports.longitudinalAdvanceAbi = 3;\n");
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(kernelModule)});`],
      { env: { ...process.env, JUNCTION_NATIVE_CORE: good }, encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// 7B: typed overruns (research/corridor-overrun.mjs), per class.

test("OVERRUN_CLASSES is the frozen census table 1: keys are <source>:<reason>, names follow the plan and SR-2", () => {
  assert.ok(Object.isFrozen(OVERRUN_CLASSES));
  for (const [key, klass] of Object.entries(OVERRUN_CLASSES)) {
    assert.match(key, /^[A-Za-z]+:[a-z_]+$/, key);
    assert.ok(Object.isFrozen(klass), key);
    assert.match(klass.row, /^1\.\d+[ab]?$/, `${key} cites a census table 1 row`);
    assert.equal(typeof klass.physical, "boolean", key);
    assert.match(klass.type, /_overrun$/, key);
  }
  // the plan's names win over the census aliases
  assert.equal(OVERRUN_CLASSES["leaderWaitReason:disabled_vehicle"].type, "stalled_vehicle_overrun");
  assert.equal(OVERRUN_CLASSES["room:boundary_queue"].type, "boundary_overrun");
  assert.equal(OVERRUN_CLASSES["leaderWaitReason:queue"].type, "queue_overrun");
  // SR-2: 1.7a a scheduled closure is a rule, 1.7b an incident closure is physical; rail_crossing is physical, conflict is a rule
  assert.equal(OVERRUN_CLASSES["closedGate:closure"].physical, false);
  assert.equal(OVERRUN_CLASSES["incidentGate:closure"].physical, true);
  assert.equal(OVERRUN_CLASSES["closedGate:rail_crossing"].physical, true);
  assert.equal(OVERRUN_CLASSES["gateAhead:conflict"].physical, false);
  // the physical types of the plan
  for (const type of ["queue_overrun", "closure_overrun", "stalled_vehicle_overrun", "boundary_overrun", "pedestrian_overrun"]) assert.ok(OVERRUN_TYPES.includes(type), type);
  // the rule types of the plan
  for (const type of ["red_overrun", "stop_sign_overrun", "rail_overrun", "merge_overrun", "path_overrun"]) assert.ok(OVERRUN_TYPES.includes(type), type);
});

test("every gate reason of census table 2 resolves to an overrun class (a missing one would throw in off)", () => {
  const reasons = ["closure", "pedestrian_crossing", "turn_restriction", "rail_crossing", "rail_pre_signal", "emergency_yield", "signal", "waiting_area_stop",
    "waiting_area_full", "single_lane_control", "single_lane_yield", "stop_sign", "junction_stop", "right_turn_on_red_stop", "all_way_stop", "conflict",
    "junction_alternation", "yield", "waiting_area_blocked", "downstream_queue"];
  for (const reason of reasons) assert.ok(`${OVERRUN_GATE_SOURCES[reason]}:${reason}` in OVERRUN_CLASSES, reason);
  // the leader reasons of leaderWaitReason and the room variables of the longitudinal step
  for (const reason of ["queue", "road_incident", "pedestrian_crossing", "road_object", "disabled_vehicle", "roadside_stop"]) assert.ok(`leaderWaitReason:${reason}` in OVERRUN_CLASSES, reason);
  for (const reason of ["parking_gate", "filter_merge", "boundary_queue", "merge_yield", "merge_queue", "lane_change_target", "path_conflict", "required_lane_change",
    "vehicle_failure", "transit_stop", "motorcycle_seam_clearance", "emergency_passage_clearance"]) assert.ok(`room:${reason}` in OVERRUN_CLASSES, reason);
});

test("an unknown overrun class throws instead of teleporting", () => {
  assert.throws(() => overrunClass("noSuchGate", "no_reason"), /^Error: no overrun class for noSuchGate:no_reason$/);
  const episodes = overrunEpisodes();
  assert.throws(() => episodes.observe({ id: "a", type: "car" }, "k", true, { source: "closedGate", reason: "not_a_reason" }), /no overrun class for closedGate:not_a_reason/);
  // not detected: nothing is looked up, so closing an episode never throws
  assert.equal(episodes.observe({ id: "a", type: "car" }, "k", false, { source: "closedGate", reason: "not_a_reason" }), null);
});

test("an overrun episode emits one event, not one per tick", () => {
  const episodes = overrunEpisodes();
  const agent = { id: "a", type: "car" };
  const details = { source: "leaderWaitReason", reason: "queue", onset: "model", other_id: "b", speed_before_mps: 6, capability_mps2: 4, contact_room_m: 0.1 };
  const key = "leaderWaitReason:queue#b";
  const events = [];
  for (let tick = 0; tick < 5; tick++) {
    const event = episodes.observe(agent, key, true, details);
    if (event) events.push(event);
    episodes.settle("a", key, false);
  }
  assert.equal(events.length, 1);
  assert.equal(collisionPairs(events).size, 1);
  assert.equal(physicalOverruns(events), 1);
  assert.equal(episodes.hasOpen("a"), true);
  // the constraint stops binding: the episode ends, and a new overrun of the same instance is a new episode
  episodes.settle("a", undefined, false);
  assert.equal(episodes.hasOpen("a"), false);
  assert.ok(episodes.observe(agent, key, true, details));
  // the agent stops: every episode of it ends
  episodes.settle("a", key, true);
  assert.equal(episodes.hasOpen("a"), false);
  // another instance of the same class is its own episode
  assert.ok(episodes.observe(agent, "leaderWaitReason:queue#c", true, details));
  assert.ok(episodes.observe(agent, key, true, details));
});

test("physicalOverruns, collisionPairs and cannotStopEvents count by the rules of U8, R24 and R28", () => {
  const episodes = overrunEpisodes();
  const make = (id, key, details) => episodes.observe({ id, type: "car" }, key, true, details);
  const body = make("a", "k1", { source: "leaderWaitReason", reason: "queue", onset: "model", other_id: "b" });
  const line = make("c", "k2", { source: "closedGate", reason: "closure", onset: "model", constraint_id: "out" });
  const exogenousLine = make("d", "k3", { source: "closedGate", reason: "signal", onset: "exogenous", constraint_id: "m1" });
  assert.deepEqual([body.physical, body.counts_as_collision], [true, true], "a model-onset body overrun is a collision");
  assert.deepEqual([line.physical, line.counts_as_collision], [false, false], "a model-onset rule overrun is not");
  assert.deepEqual([exogenousLine.physical, exogenousLine.counts_as_collision], [false, true], "every exogenous overrun is, rule types included (U8)");
  const events = [body, line, exogenousLine, { type: "safety_brake", agent_id: "e" }, { type: "lane_enter", agent_id: "a" }];
  assert.equal(physicalOverruns(events), 2);
  assert.equal(physicalOverruns(events, "model"), 1);
  assert.equal(physicalOverruns(events, "exogenous"), 1);
  // the contact pair is counted once with the footprint audit's pair, in either order
  assert.deepEqual([...collisionPairs(events, [["b", "a"], ["x", "y"]])].sort(), ["a|b", "d|closure_overrun:m1".replace("closure_overrun", "red_overrun"), "x|y"].sort());
  assert.deepEqual(cannotStopEvents(events).map(event => event.type), ["queue_overrun", "closure_overrun", "red_overrun", "safety_brake"]);
});

// The kernel part of every class: braking at capability with a contact room inside the capability distance, mode 1 against mode 0.
const WORLD_TODO = Object.freeze({
  "room:merge_yield": "7C: covered by the ruling 1b-AF merge tests (corridor-merge-guard :214 twin records a merge_overrun with reason merge_yield). No world fixture satisfies the generic pre-g27 check: in every one the clamp's second tick brakes for merge_queue (the nominated car then owns the region), and the check needs every legacy brake to carry the class's reason and two rows to see a teleport",
  "leaderWaitReason:road_incident": "7D: C-58 exposure keeps its stop (Ruling 1b-AA: an exempt contact state, no capability braking), so this generic case does not apply; the exposure event has its own test (C-58 exposure keeps its stop ...) and the kernel overrun of an incident body is the corridor-road-incidents (g27-1b) twin",
  "leaderWaitReason:pedestrian_crossing": "7C: a person as a body (cosim physics takeover, census table 6; Ruling 1b-Y)",
  "leaderWaitReason:road_object": "7C: an injected object as a body (exogenous onset by census table 4; the contact path of table 6)",
  "leaderWaitReason:disabled_vehicle": "7C: a disabled vehicle body (Ruling 1b-Y contact to incident)",
  "leaderWaitReason:roadside_stop": "7C: a stopped roadside body (table 6)",
  "incidentGate:closure": "7C: an incident lane closure is a region (U8, 1b-AC); needs the incident adapter",
  "gateAhead:waiting_area_blocked": "7C: a queued body in the box, 1b-Y contact to incident (no line of its own: its body is the route's leader)",
  "canReceiveBody:downstream_queue": "7C: a body in the receiving lane (JS canReceive returns a boolean; the body is the route's leader)",
  "room:lane_change_target": "7C: a body term in the target lane, by the binding term (SR-2) with 1b-Y",
  "waitingPlan:waiting_area_stop": "7E: not built in 7D, which changed only the transfer clock (resolution 6), not the waiting-plan stop",
  "waitingPlan:waiting_area_next_green": "7E: not built in 7D, which changed only the transfer clock (resolution 6), not the waiting-plan stop",
});
// Classes with no world case by R35 mechanism, each tried in a real scene and not reached (7B2). They are todos with the reason; none is faked.
const UNREACHED = Object.freeze({
  "closedGate:pedestrian_crossing": "unreached: oracle admission into the red-pedestrian scene (ticks 203 to 240, fronts 50 to 57.5 m, 8 m/s): no tick had a walker in the conflict band with a vehicle still inside its capability distance",
  "closedGate:turn_restriction": "unreached: needs a scheduled turn calendar (route_restrictions with intervals); no fixture, not attempted",
  "closedGate:emergency_yield": "unreached: needs an emergency responder approaching the junction (emergency_junction); not attempted",
  "closedGate:waiting_area_stop": "unreached: the waiting-area scene's queued motorcycle is the nearer contact (queue_overrun) before the exit-area stop binds",
  "gateAhead:waiting_area_full": "unreached: same scene; the vehicle that finds the box full is stopped behind its leader first",
  "requiredStopReason:all_way_stop": "unreached: the stop-sign stop (1.20) binds first, and all_way_stop binds only once the vehicle has stopped; the all-way scenes never leave a moving vehicle at that line",
  "unsignalizedGate:junction_alternation": "unreached: the alternating-junction scene's releases bind only after a completed junction_stop",
  "unsignalizedGate:yield": "unreached: the junction decision's blocker never binds a moving vehicle inside its capability distance in the junction scenes tried",
  "room:parking_gate": "unreached: the parking facility scene was not set up (corridor-parking.mjs); not attempted",
  "room:filter_merge": "unreached: a motorcycle sweep of the filtering scene (fronts 12 to 76 m, 4 to 8 m/s, ticks 20 to 200) never made the strip end the nearest contact",
  "room:required_lane_change": "unreached: a sweep of the freeway-exit scene (fronts 200 to 599 m, 10 and 25 m/s) never reached the transfer hold line inside its capability distance",
  "room:vehicle_failure": "unreached: the shoulder-refuge failure (fault ticks 4 to 30) brakes at capability to the refuge; no tick put the stop front inside the capability distance",
  "room:motorcycle_seam_clearance": "unreached: needs the seam-filtering scene (corridor-seam-filtering.mjs); not attempted",
  "room:emergency_passage_clearance": "unreached: needs the emergency-passage scene (corridor-emergency-passage.mjs); not attempted",
});

for (const [key, klass] of Object.entries(OVERRUN_CLASSES)) {
  test(`${key}: infeasible set-up brakes at capability, no teleport, emits ${klass.type}`, () => {
    // 12 m/s, braking 4 m/s2, dt 0.1 s: one step of braking leaves 11.6 m/s, which travels 1.16 m. Contact room 0.5 m (inside it). Test fixture.
    for (const [name, kernel] of kernels) {
      const brake = call(kernel, { speed: 12, free: 12, room: 0.5, contact: 0.5, braking: 4, preferred: 4 });
      assert.equal(brake.overrun, true, name);
      assert.equal(brake.nextSpeed, 12 - Math.min(12, 4 * DT), `${name}: speed drops by exactly min(v, capability * dt)`);
      assert.equal(brake.nextPosition, 100 + brake.nextSpeed * DT, `${name}: position advances by speed * dt, nothing clamped to room`);
      assert.equal(brake.safetyBrake, false, name);
      // the pre-g27 twin: the same inputs teleport (room / dt) and report safety_brake
      const legacy = call(kernel, { speed: 12, free: 12, room: 0.5, contact: 0.5, braking: 4, preferred: 4, mode: 0 });
      assert.equal(legacy.safetyBrake, true, name);
      assert.equal(legacy.nextSpeed, 0.5 / DT, `${name}: legacy removes ${12 - legacy.nextSpeed} m/s in one tick`);
      assert.equal(legacy.nextPosition, 100.5, name);
    }
    // the typed event: one per episode, the class's type, physical flag and onset
    const episodes = overrunEpisodes();
    const [source, reason] = key.split(":");
    const agent = { id: "v", type: "car" };
    const details = { source, reason, onset: "model", other_id: klass.physical ? "w" : undefined, constraint_id: "c1", speed_before_mps: 12, capability_mps2: 4, contact_room_m: 0.5 };
    const event = episodes.observe(agent, `${key}#c1`, true, details);
    assert.equal(event.type, klass.type);
    assert.deepEqual([event.source, event.reason, event.onset, event.physical], [source, reason, "model", klass.physical]);
    assert.equal(event.counts_as_collision, klass.physical, "a model-onset rule overrun is no collision");
    assert.equal(episodes.observe(agent, `${key}#c1`, true, details), null, "the same episode emits nothing more");
    const exogenous = overrunEpisodes().observe(agent, `${key}#c1`, true, { ...details, onset: "exogenous" });
    assert.equal(exogenous.counts_as_collision, true, "every exogenous onset counts as a collision (U8)");
  });
}

// The world part of every class: a restore or an admission at speed inside the capability distance, run in "off" and in "pre-g27".
function childTraces() {
  const env = { ...process.env };
  delete env.JUNCTION_NATIVE_CORE;
  const code = `import { WORLD_CASES } from ${JSON.stringify(casesModule)};
const out = {};
for (const [key, run] of Object.entries(WORLD_CASES)) out[key] = { off: run("off"), legacy: run("pre-g27") };
console.log(JSON.stringify(out));`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}
const javascriptTraces = Object.keys(WORLD_CASES).length ? (() => { let cached; return () => cached ??= childTraces(); })() : () => ({});

const MODEL_ONSET_IN_7B = new Set(["closedGate:signal", "signalSetbackGate:signal", "canReceive:downstream_queue"]);
const speedsOf = (rows, id) => rows.flatMap(row => row.agents.filter(agent => agent.id === id).map(agent => ({ ...agent })));
for (const key of Object.keys(OVERRUN_CLASSES)) {
  const klass = OVERRUN_CLASSES[key];
  if (!(key in WORLD_CASES)) {
    const reason = WORLD_TODO[key] ?? UNREACHED[key];
    assert.ok(reason, `${key} has a world case or a named reason`);
    test(`${key} (world): the infeasible set-up emits ${klass.type}`, { todo: reason }, () => assert.fail(reason));
    continue;
  }
  test(`${key} (world): the infeasible set-up brakes at capability, no teleport, emits ${klass.type}; pre-g27 teleports with safety_brake`, () => {
    const off = WORLD_CASES[key]("off");
    const legacy = WORLD_CASES[key]("pre-g27");
    const events = off.flatMap(row => row.events);
    const [source, reason] = key.split(":");
    const overruns = events.filter(event => event.type === klass.type);
    assert.ok(overruns.length >= 1, "the class's event");
    assert.ok(overruns.every(event => event.source === source && event.reason === reason && event.physical === klass.physical), JSON.stringify(overruns));
    // the onset (census table 4): an infeasible first tick (a restore or an admission at speed) is exogenous. A red that appears under a car already on the
    // road is "model" in 7B and becomes exogenous in 7C (the todo below); a downstream queue filled by other cars is "model" by table 4 and stays so.
    const expectedOnset = MODEL_ONSET_IN_7B.has(key) ? "model" : "exogenous";
    assert.ok(overruns.every(event => event.onset === expectedOnset), `onset ${expectedOnset}: ${JSON.stringify(overruns.map(event => event.onset))}`);
    assert.ok(overruns.every(event => event.counts_as_collision === (klass.physical || expectedOnset === "exogenous")));
    // one event per (agent, constraint instance), however many ticks the overrun lasts
    const perAgent = new Map();
    for (const event of overruns) perAgent.set(event.agent_id, (perAgent.get(event.agent_id) ?? 0) + 1);
    assert.ok([...perAgent.values()].every(count => count === 1), JSON.stringify([...perAgent]));
    assert.equal(events.filter(event => event.type === "safety_brake").length, 0, "off never emits safety_brake");
    // no teleport: from the tick of the event, every vehicle that overruns loses exactly min(v, capability * dt) per tick and moves speed * dt (the end of
    // the world holds the position at its limit, 1.36), until it leaves the lane, speeds up again or stops
    for (const event of overruns) {
      const rows = speedsOf(off.slice(off.findIndex(row => row.events.includes(event))), event.agent_id);
      let before = { v: event.speed_before_mps, s: event.s_m, lane: event.lane_id }, checked = 0;
      for (const row of rows) {
        if (row.contact) { // 1b-Y: the follower stops at the leader's rear on the contact tick, with no overlap
          assert.equal(row.v, 0, `${event.agent_id}: stopped on contact`);
          checked++;
          break;
        }
        if (row.lane !== before.lane || row.v > before.v + 1e-9) break;
        assert.ok(Math.abs(before.v - row.v - Math.min(before.v, event.capability_mps2 * DT)) < 1e-9, `${event.agent_id}: speed ${before.v} to ${row.v}`);
        const advance = row.s - before.s;
        const expected = key === "room:boundary_queue" ? Math.min(row.v * DT, advance) : row.v * DT;
        assert.ok(Math.abs(advance - expected) < 1e-9 && advance > -1e-9, `${event.agent_id}: position advanced ${advance} at speed ${row.v}`);
        before = row;
        checked++;
        if (row.v === 0) break;
      }
      assert.ok(checked >= 1, `${event.agent_id}: the event tick is checked`);
    }
    // the pre-g27 twin: the same set-up emits safety_brake and removes more than capability * dt in a tick
    const brakes = legacy.flatMap(row => row.events).filter(event => event.type === "safety_brake");
    assert.ok(brakes.length >= 1 && brakes.every(event => event.reason === reason), JSON.stringify(brakes));
    assert.equal(legacy.flatMap(row => row.events).filter(event => event.type === klass.type).length, 0);
    const teleported = brakes.some(event => {
      const rows = speedsOf(legacy, event.agent_id);
      return rows.some((row, index) => index && rows[index - 1].v - row.v > event.braking_limit_mps2 * DT + 1e-9);
    });
    assert.ok(teleported, "legacy removed more than capability * dt in one tick");
    // physical classes count a collision; the exogenous onset of an infeasible restore or admission is recorded, a model-onset physical overrun is a T3
    assert.equal(physicalOverruns(events, "model"), 0, "model-onset physical overruns are 0");
    // JS equals C++: the JavaScript core in a child process gives the same trace
    if (addon) assert.deepEqual(JSON.parse(JSON.stringify({ off, legacy })), javascriptTraces()[key], "JS equals C++");
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// 7C: U8 onset by census table 4 (N3), and the collision counts of R36.

import { U8_CASES } from "./corridor-g27-overrun-cases.mjs";
import { collisionCounts } from "./corridor-overrun.mjs";

const javascriptU8 = (() => {
  let cached;
  return () => {
    if (cached) return cached;
    const env = { ...process.env };
    delete env.JUNCTION_NATIVE_CORE;
    const code = `import { U8_CASES } from ${JSON.stringify(casesModule)};
const out = {};
for (const [name, run] of Object.entries(U8_CASES)) out[name] = { off: run("off"), legacy: run("pre-g27") };
console.log(JSON.stringify(out));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8", maxBuffer: 1 << 26 });
    assert.equal(child.status, 0, child.stderr);
    return cached = JSON.parse(child.stdout);
  };
})();
const eventsOfTrace = rows => rows.flatMap(row => row.events);
const only = (events, type) => events.filter(event => event.type === type);
const identical = (name, off, legacy) => { if (addon) assert.deepEqual(JSON.parse(JSON.stringify({ off, legacy })), javascriptU8()[name], `JS equals C++: ${name}`); };

test("every exogenous onset counts as a collision: line, region and body (U8, R36)", async t => {
  // a scheduled closure that begins at tick 5 under a car with 9 m left (12.5 m needed): a new table 4.1 instance under an existing agent, a line
  await t.test("closure interval at tick k", () => {
    const off = U8_CASES.closureAtK("off"), legacy = U8_CASES.closureAtK("pre-g27");
    const events = eventsOfTrace(off);
    const [overrun, ...more] = only(events, "closure_overrun");
    assert.equal(more.length, 0);
    assert.deepEqual([overrun.source, overrun.reason, overrun.onset, overrun.physical, overrun.counts_as_collision], ["closedGate", "closure", "exogenous", false, true]);
    assert.equal(events.filter(event => event.type === "safety_brake").length, 0);
    assert.deepEqual(collisionCounts(events), { model: 0, exogenous: 1, total: 1 });
    assert.ok(eventsOfTrace(legacy).some(event => event.type === "safety_brake"), "pre-g27 clamps it");
    identical("closureAtK", off, legacy);
  });
  // the receiving slot at the route end is withdrawn at tick 32 when the car cannot stop at the end any more: table 4.4, a line, and the end of the world holds it
  await t.test("receiving-slot drop", () => {
    const off = U8_CASES.slotDrop("off"), legacy = U8_CASES.slotDrop("pre-g27");
    const events = eventsOfTrace(off);
    const [overrun, ...more] = only(events, "boundary_overrun");
    assert.equal(more.length, 0);
    assert.deepEqual([overrun.reason, overrun.onset, overrun.physical, overrun.counts_as_collision], ["boundary_queue", "exogenous", true, true]);
    assert.deepEqual(collisionCounts(events), { model: 0, exogenous: 1, total: 1 });
    identical("slotDrop", off, legacy);
  });
  // a settled object injected 5.7 m ahead of a car at 8 m/s: a body, table 4.3; the overrun pair and the footprint pair are one collision
  await t.test("physics.objects injection", () => {
    const off = U8_CASES.objectInjection("off"), legacy = U8_CASES.objectInjection("pre-g27");
    const events = eventsOfTrace(off);
    const [overrun, ...more] = only(events, "object_overrun");
    assert.equal(more.length, 0);
    assert.deepEqual([overrun.agent_id, overrun.other_id, overrun.onset, overrun.physical], ["car", "crate", "exogenous", true]);
    assert.ok(only(events, "gap_intrusion").length > 0 && only(events, "safety_brake").length === 0);
    assert.deepEqual(collisionCounts(events), { model: 0, exogenous: 1, total: 1 });
    assert.deepEqual(collisionCounts(events, [["crate", "car"]]), { model: 0, exogenous: 1, total: 1 }, "the footprint audit's pair is the same collision");
    identical("objectInjection", off, legacy);
  });
  // an imported state at a red line it cannot stop for: a line, table 4.7 and 4.8; the same red that appears under a car that was already driving is not
  await t.test("an imported state facing a red line", () => {
    const off = U8_CASES.redAdmitted("off"), legacy = U8_CASES.redAdmitted("pre-g27");
    const events = eventsOfTrace(off);
    const [overrun, ...more] = only(events, "red_overrun");
    assert.equal(more.length, 0);
    assert.deepEqual([overrun.onset, overrun.physical, overrun.counts_as_collision], ["exogenous", false, true]);
    assert.deepEqual(collisionCounts(events), { model: 0, exogenous: 1, total: 1 });
    identical("redAdmitted", off, legacy);
  });
  // a restored state at speed behind a stopped leader: a body, table 4.8; one contact, counted once
  await t.test("a restored state behind a stopped leader", () => {
    const events = eventsOfTrace(WORLD_CASES["leaderWaitReason:queue"]("off"));
    const overruns = only(events, "queue_overrun");
    assert.deepEqual(overruns.map(event => [event.agent_id, event.other_id, event.onset]), [["follower", "leader", "exogenous"]]);
    assert.deepEqual(collisionCounts(events, [["leader", "follower"]]), { model: 0, exogenous: 1, total: 1 });
    assert.equal(only(events, "vehicle_contact").length, 1, "one contact (and one incident), not two");
  });
});

// Q3 (controller): a red that appears under a car that already existed on the previous tick is in no row of table 4: model onset, no collision.
test("a signal turning red under an existing car is a model onset, one red_overrun, no collision", () => {
  for (const key of ["closedGate:signal", "signalSetbackGate:signal"]) {
    const events = eventsOfTrace(WORLD_CASES[key]("off"));
    const overruns = only(events, "red_overrun");
    assert.equal(overruns.length, 1, key);
    assert.deepEqual([overruns[0].onset, overruns[0].physical, overruns[0].counts_as_collision], ["model", false, false], key);
    assert.deepEqual(collisionCounts(events), { model: 0, exogenous: 0, total: 0 }, key);
  }
});

test("a lane changer cutting in is a model onset", { todo: "7C: no lane-change cut-in fixture that overruns (gap acceptance prevents it); the classification is that only a corridor body with no previous tick (admitted or imported) is table 4.7 or 4.9" }, () => assert.fail("cut-in"));
// ---------------------------------------------------------------------------------------------------------------------------------------------
// 7D, Step 3c (R25, I3, N4): yellow on the three approach paths. In native mode the car is batched (centeredGates) and the motorcycle, on a filtering lane,
// is not (the advance's gateAhead); the "Setback" cases add a 4 m signal setback (signalSetbackGate). JS mode runs every vehicle through gateAhead.
import { LANE_CHANGE_YELLOW_CASES, YELLOW_CASES } from "./corridor-g27-7d-cases.mjs";
import { closedGateForTest, gateAheadForTest, signalEntryPlanForTest } from "./corridor-world.mjs";

const sevenDModule = new URL("./corridor-g27-7d-cases.mjs", import.meta.url).href;
const javascript7D = (() => {
  const cached = new Map();
  return name => {
    if (cached.has(name)) return cached.get(name);
    const env = { ...process.env };
    delete env.JUNCTION_NATIVE_CORE;
    const code = `import * as cases from ${JSON.stringify(sevenDModule)};
const out = {};
for (const [key, run] of Object.entries(cases[${JSON.stringify(name)}])) out[key] = { off: run("off"), legacy: run("pre-g27") };
console.log(JSON.stringify(out));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8", maxBuffer: 1 << 28 });
    assert.equal(child.status, 0, child.stderr);
    cached.set(name, JSON.parse(child.stdout));
    return cached.get(name);
  };
})();
const frameEvents = frames => frames.flatMap(frame => frame.events.map(event => ({ ...event, tick: frame.observation.tick })));
const frontOf = agent => agent.position_m[0] + agent.length_m / 2;
// the stop line of both approaches is x = 0; a vehicle's history is its rows from the frames
const historyOf = (frames, id) => frames.flatMap(frame => frame.observation.agents.filter(agent => agent.id === id)
  .map(agent => ({ tick: frame.observation.tick, front: frontOf(agent), v: agent.velocity_mps[0] })));

test("yellow cannot-stop goes on every gate path; a vehicle that can stop, stops; JS equals C++ frame by frame (R25, I3)", () => {
  const capability = { car: 4, moto: 3.5 }; // the corridor car and motorcycle (grip 1)
  const goes = { go: ["car", "moto"], goSetback: ["car", "moto"], stop: [], stopSetback: [], split: ["moto"], splitSetback: ["moto"] };
  for (const [name, run] of Object.entries(YELLOW_CASES)) {
    const off = run("off"), legacy = run("pre-g27");
    const events = frameEvents(off);
    assert.deepEqual(cannotStopEvents(events), [], `${name}: no overrun and no safety_brake in off`);
    const go = events.filter(event => event.type === "yellow_go");
    // once per agent, movement and yellow, on the first yellow step (onset 51 or 48: the decision is the step after the onset tick's observation)
    assert.deepEqual(go.map(event => event.agent_id), goes[name], `${name}: yellow_go`);
    for (const event of go) {
      const before = historyOf(off, event.agent_id).find(row => row.tick === event.tick - 1);
      assert.equal(event.speed_mps, before.v);
      assert.ok(Math.abs(event.distance_m + before.front) < 1e-9, `${name}: ${event.agent_id} decided ${event.distance_m} m out`);
      assert.equal(event.capability_mps2, capability[event.agent_id]);
      assert.equal(canStopBefore(event.distance_m, event.speed_mps, event.capability_mps2, DT, 0, TOL), false, "it could not stop at capability");
      // it keeps its speed through the line and is never stopped
      const rows = historyOf(off, event.agent_id).filter(row => row.tick >= event.tick && row.front <= 0.6);
      assert.ok(rows.every(row => row.v === event.speed_mps), `${name}: ${event.agent_id} keeps its speed`);
      assert.ok(events.some(row => row.type === "signal_pass" && row.agent_id === event.agent_id), `${name}: ${event.agent_id} passes`);
    }
    for (const id of ["car", "moto"].filter(id => !goes[name].includes(id))) {
      const rows = historyOf(off, id);
      const stop = rows.find(row => row.v === 0);
      assert.ok(stop && stop.front <= 1e-9, `${name}: ${id} stops before the line (${stop?.front})`);
      assert.ok(rows.every((row, index) => !index || rows[index - 1].v - row.v <= capability[id] * DT + 1e-9), `${name}: ${id} within capability`);
      assert.equal(events.some(row => row.type === "signal_pass" && row.agent_id === id), false);
    }
    assert.equal(frameEvents(legacy).filter(event => event.type === "yellow_go").length, 0, `${name}: pre-g27 has no yellow_go`);
    if (name.startsWith("go")) assert.ok(frameEvents(legacy).some(event => event.type === "safety_brake"), `${name}: pre-g27 stops with the legacy clamp`);
    if (addon) assert.deepEqual(JSON.parse(JSON.stringify({ off, legacy })), javascript7D("YELLOW_CASES")[name], `JS equals C++: ${name}`);
  }
});

// Ruling C-R25a (R25 at the lane-change target gate, review M-5): the advance's target gate passes the approach in the target path's frame (front, speed
// and capability scaled by the zone ratio, 1 here). Lane changers are never batched, so both backends run this gate in JS; the frames must still agree.
test("a car mid lane change that cannot stop at yellow goes; one that can, stops; a closure still holds it; JS equals C++ frame by frame (C-R25a)", () => {
  for (const [name, run] of Object.entries(LANE_CHANGE_YELLOW_CASES)) {
    const off = run("off"), legacy = run("pre-g27");
    const events = frameEvents(off);
    const rows = off.flatMap(frame => frame.observation.agents.filter(agent => agent.id === "car")
      .map(agent => ({ tick: frame.observation.tick, front: frontOf(agent), v: Math.hypot(...agent.velocity_mps), vx: agent.velocity_mps[0], lane: agent.lane_id,
        changing: Boolean(agent.lane_change),
        wait: agent.wait_reason })));
    assert.deepEqual(cannotStopEvents(events), [], `${name}: no overrun and no safety_brake in off`);
    const go = events.filter(event => event.type === "yellow_go");
    if (name === "go") {
      // the decision on the first yellow step, the car still changing lanes (front 85.4 m, 14.6 m before the line on the target path)
      assert.deepEqual(go.map(event => [event.tick, event.agent_id, event.movement_id, event.capability_mps2]), [[69, "car", "m", 4]]);
      const before = rows.find(row => row.tick === 68);
      assert.ok(before.changing, "mid lane change");
      // C-R25b: measured on the target path from its mapped front at the half length (ratio 1 here: the observed front), 14.6 m (C-R25a used the
      // lane change envelope, about 14.4 m)
      assert.ok(Math.abs(go[0].distance_m - (100 - before.front)) < 1e-9, `${go[0].distance_m} m out`);
      assert.equal(canStopBefore(go[0].distance_m, go[0].speed_mps, go[0].capability_mps2, DT, 0, TOL), false, "it could not stop at capability");
      // no braking toward the line (at capability it would lose 0.4 m/s a tick): it passes
      assert.ok(rows.every((row, index) => !index || row.tick < 69 || row.front > 100 || rows[index - 1].v - row.v < 0.05), "keeps its speed");
      assert.ok(events.some(event => event.type === "signal_pass" && event.agent_id === "car"));
      // pre-g27: the target gate closes at yellow and the car brakes, then the legacy clamp stops it at the line
      assert.ok(frameEvents(legacy).some(event => event.type === "safety_brake" && event.reason === "signal"));
    } else {
      assert.deepEqual(go, [], `${name}: no yellow_go`);
      const stop = rows.find(row => row.v === 0);
      assert.ok(stop && stop.front <= 100 + 1e-9 && stop.lane === "main", `${name}: stops before the line (${stop?.front})`);
      assert.equal(events.some(event => event.type === "signal_pass"), false);
      // along the lanes (x; the lateral speed of the change is not braking)
      assert.ok(rows.every((row, index) => !index || rows[index - 1].vx - row.vx <= 4 * DT + 1e-9), `${name}: within capability`);
      assert.equal(rows.at(-1).wait, name === "closure" ? "closure" : "signal");
    }
    assert.equal(frameEvents(legacy).filter(event => event.type === "yellow_go").length, 0, `${name}: pre-g27 has no yellow_go`);
    if (addon) assert.deepEqual(JSON.parse(JSON.stringify({ off, legacy })), javascript7D("LANE_CHANGE_YELLOW_CASES")[name], `JS equals C++: ${name}`);
  }
});

test("closedGate opens a yellow only for the approach of the vehicle's real front (R25)", () => {
  // a yellow movement 15 m ahead of a car at 12 m/s (it cannot stop at 4 m/s2): only a call with the approach of the vehicle's real front goes
  const recorded = [];
  const motion = legacy => ({ legacy, dt: DT, tick: 5, traffic: { closed: new Set(), signals: { g: { state: "yellow", source: "fixture" } } },
    permits: new Map([["m", { groupId: "g" }]]), blockedCrossings: new Set(), recordYellowGo: (...args) => recorded.push(args) });
  const agent = { id: "car", type: "car", speed: 12 };
  const transition = { entry: 15, exit: 35, movementId: "m", nextLane: "out" };
  const approach = { capability: 4, front: 0 };
  for (const call of [[agent, transition], [agent, undefined], [undefined, undefined]]) {
    assert.equal(closedGateForTest(motion(false), "out", "m", ...call), "signal");
    assert.equal(closedGateForTest(motion(true), "out", "m", ...call), "signal");
  }
  assert.deepEqual(recorded, []);
  assert.equal(closedGateForTest(motion(true), "out", "m", agent, transition, approach), "signal", "pre-g27 ignores the approach");
  assert.equal(closedGateForTest(motion(false), "out", "m", agent, transition, { capability: 4, front: -10 }), "signal", "25 m out it can stop");
  assert.deepEqual(recorded, []);
  assert.equal(closedGateForTest(motion(false), "out", "m", agent, transition, approach), null, "the vehicle's own approach goes");
  assert.deepEqual(recorded, [[agent, "m", "g", 15, 4]]);
  // red is never a yellow_go
  const red = motion(false);
  red.traffic.signals.g.state = "red";
  assert.equal(closedGateForTest(red, "out", "m", agent, transition, approach), "signal");
  assert.equal(recorded.length, 1);
});

// a yellow movement m 15 m ahead of a car at 12 m/s (it cannot stop at 4 m/s2); m leaves the waiting area `area` (test fixture)
const n4Area = { id: "wa" };
const n4Motion = (legacy, recorded, extra = {}) => ({ legacy, dt: DT, tick: 5, traffic: { closed: new Set(), signals: { g: { state: "yellow", source: "fixture" } } },
  permits: new Map([["m", { groupId: "g", conflicts: new Set() }]]), reservations: new Map(), crossingMovements: new Set(), blockedCrossings: new Set(),
  occupied: new Map(), waitingAreas: { byExit: new Map([["m", n4Area]]), byEntry: new Map() }, recordYellowGo: (...args) => recorded.push(args.slice(1)), ...extra });
const n4Agent = waitingArea => ({ id: "car", type: "car", speed: 12, position: -4.63 / 2, profile: { length: 4.63, gap: 1.7 }, ...(waitingArea && { waitingArea }),
  route: { parts: [{ offset: 0, end: 100, length: 100, segment: "in" }], transitions: [{ entry: 15, exit: 35, movementId: "m", nextLane: "out" }] } });

test("non-approach callers are unchanged at yellow in off: signalEntryPlan's hasSpaceAtGate and the waiting-area exit line (N4, review M-7)", () => {
  for (const legacy of [false, true]) {
    const recorded = [], answers = [];
    // hasSpaceAtGate, as signalEntryPlan hands it to the yellow commitment (a permission for another movement, so only the signal decides): 20 m of
    // room is not there in either flag, the yellow closes the gate at 15 m
    const motion = n4Motion(legacy, recorded, { yellowCommitment: (agent, front, _motion, grip, hasSpace) => { answers.push(hasSpace({ movement: "other" }, 20)); return null; } });
    const agent = n4Agent({ area: n4Area, stage: "waiting", exitLine: 15 });
    assert.equal(signalEntryPlanForTest(agent, 0, motion, 1, undefined).yellowState, null);
    assert.deepEqual(answers, [false], `legacy ${legacy}: hasSpaceAtGate`);
    // the waiting-area exit line (waitingExitHolds' gateAhead at the exit line, horizon 0)
    assert.deepEqual(gateAheadForTest(agent, agent.waitingArea.exitLine, 0, motion), { gap: 0, reason: "signal" }, `legacy ${legacy}: exit line`);
    assert.deepEqual(recorded, [], `legacy ${legacy}: no yellow_go from a non-approach caller`);
    // the same vehicle's own approach (the advance's gateAhead) goes in "off" only: the yellow is one it cannot stop for
    assert.deepEqual(gateAheadForTest(agent, 0, 20, motion, false, { capability: 4, front: 0 }), legacy ? { gap: 15, reason: "signal" } : { gap: Infinity, reason: null });
    assert.deepEqual(recorded, legacy ? [] : [["m", "g", 15, 4]]);
  }
});

test("a vehicle the waiting area holds stays held at a yellow it cannot stop for, with no yellow_go (review M-2)", () => {
  const transition = { entry: 15, exit: 35, movementId: "m", nextLane: "out" };
  const approach = { capability: 4, front: 0 };
  for (const [waitingArea, expected] of [[undefined, "waiting_area_stop"], [{ area: { id: "elsewhere" }, stage: "waiting" }, "waiting_area_stop"],
    [{ area: n4Area, stage: "entering" }, "waiting_area_stop"], [{ area: n4Area, stage: "waiting" }, null]]) {
    const recorded = [];
    const agent = n4Agent(waitingArea);
    assert.equal(closedGateForTest(n4Motion(false, recorded), "out", "m", agent, transition, approach), expected, JSON.stringify(waitingArea));
    assert.deepEqual(recorded, expected ? [] : [["m", "g", 15, 4]], "yellow_go only for the vehicle that goes");
    // a vehicle that can stop (25 m out) stops at the signal; pre-g27 ignores the approach
    assert.equal(closedGateForTest(n4Motion(false, recorded), "out", "m", agent, transition, { capability: 4, front: -10 }), "signal");
    assert.equal(closedGateForTest(n4Motion(true, recorded), "out", "m", agent, transition, approach), "signal");
    // green: the held vehicle is held, the one in the area goes
    const green = n4Motion(false, recorded);
    green.traffic.signals.g.state = "green";
    assert.equal(closedGateForTest(green, "out", "m", agent, transition, approach), expected);
    assert.equal(recorded.length, expected ? 0 : 1);
  }
});
// ---------------------------------------------------------------------------------------------------------------------------------------------
// 7D, Step 3d (R12, U3, R35): the ahead reserve. Comfort is the D15 trait each vehicle draws in "off" (grip 1 on these dry roads).
import { FOLLOWER_EXIT_CASES, RESERVE_CASES } from "./corridor-g27-7d-cases.mjs";
import { aheadReserveForTest, aheadReservesForTest, comfortTraitDrawer } from "./corridor-world.mjs";

test("the ahead reserve sums length and gap of the vehicles nearer the same movement's entry, less its follower-exit owners (R12, M7, review I-1, M-1)", () => {
  const car = { length: 4.63, gap: 1.7 }, moto = { length: 1.8, gap: 0.7 };
  const carRoom = car.length + car.gap, motoRoom = moto.length + moto.gap;
  // a plain lane continuation (a seam, movementId null) at 20, the movement m at 50 and a later movement at 90 (route coordinates; test fixture)
  const route = (movementId = "m") => ({ transitions: [{ entry: 20, movementId: null, nextLane: "seam" }, { entry: 50, movementId },
    { entry: 90, movementId: "later" }] });
  const agent = (id, front, movementId = "m", body = car) => ({ id, position: front - body.length / 2, profile: body, route: route(movementId) });
  const agents = [agent("c", 30), agent("a", 48, "m", moto), agent("b", 40), agent("owner", 45), agent("other", 44, "n"), agent("past", 51),
    agent("upstream", 10)];
  const rows = aheadReservesForTest(agents);
  // grouped by the next movement transition (the seam is skipped, so "upstream" before the seam is a row of m), nearest first
  assert.deepEqual([...rows.keys()].sort(), ["later", "m", "n"]);
  assert.deepEqual(rows.get("m").map(row => [row.id, row.distance, row.lengthWithGap]),
    [["a", 2, motoRoom], ["owner", 5, carRoom], ["b", 10, carRoom], ["c", 20, carRoom], ["upstream", 40, carRoom]]);
  const motion = { aheadReserve: rows, permits: new Map([["m", { followerExitMovement: "fx" }]]), reservations: new Map([["fx", new Set(["owner"])]]) };
  const reserve = (id, movementId = "m", front) => aheadReserveForTest(motion, agents.find(row => row.id === id), movementId, front);
  // a (2 m out) is nearest; owner is a follower-exit owner and adds nothing; b counts a; c counts a and b
  assert.equal(reserve("a"), 0);
  assert.equal(reserve("owner"), motoRoom);
  assert.equal(reserve("b"), motoRoom);
  assert.equal(reserve("c"), motoRoom + carRoom);
  // review I-1: before the seam the next transition is the plain continuation, and the reserve at m still counts everyone nearer m
  assert.equal(reserve("upstream"), motoRoom + 2 * carRoom);
  assert.equal(reserve("other", "n"), 0);
  assert.equal(reserve("past"), 0, "a vehicle past m's entry has no reserve at m");
  assert.equal(reserve("past", "later"), 0);
  assert.equal(reserve("c", null), 0);
  // a lane changer's target route (m at 70 on it) passes its mapped front (55, 15 m out): a, owner and b are nearer, owner is left out
  const changer = { id: "lc", position: 0, profile: car, route: { transitions: [{ entry: 70, movementId: "m" }] } };
  assert.equal(aheadReserveForTest(motion, changer, "m", 55), motoRoom + carRoom);
  assert.equal(aheadReserveForTest(motion, changer, "m", 75), 0, "past the entry on the target route");
  // review M-1: an owner added during the tick (b takes the follower-exit reservation) leaves c's reserve; canReceive charges b as an owner
  motion.reservations.get("fx").add("b");
  assert.equal(reserve("c"), motoRoom);
  assert.equal(reserve("upstream"), motoRoom + carRoom);
  // pre-g27 has no rows: 0
  assert.equal(aheadReserveForTest({ ...motion, aheadReserve: undefined }, agents[0], "m"), 0);
});

test("early deceleration: ahead reserve closes the gate before capability distance; G21 never brakes beyond capability; JS equals C++ (R12, R35)", () => {
  const comfort = comfortTraitDrawer();
  const capability = { car: 4, motorcycle: 3.5 };
  for (const [name, run] of Object.entries(RESERVE_CASES)) {
    const off = run("off"), legacy = run("pre-g27");
    const events = frameEvents(off);
    if (name !== "g21Late") {
      assert.deepEqual(cannotStopEvents(events), [], `${name}: no overrun and no safety_brake in off`);
      for (const id of new Set(off.flatMap(frame => frame.observation.agents.map(agent => agent.id)))) {
        const rows = off.flatMap(frame => frame.observation.agents.filter(agent => agent.id === id).map(agent => ({ type: agent.type, v: Math.hypot(...agent.velocity_mps) })));
        // preferred braking: min(capability, comfort·grip); the "Comfort" cases set every driver's comfort to 2.5 (review M-7: below capability)
        const limit = Math.min(name.endsWith("Comfort") ? 2.5 : comfort(rows[0].type, id), capability[rows[0].type]);
        rows.forEach((row, index) => assert.ok(!index || rows[index - 1].v - row.v <= limit * DT + 1e-9, `${name}: ${id} brakes within comfort at row ${index}`));
      }
    }
    // the stop line is x = 0 (the end of the west lane, after the seam too)
    const stoppedAtLine = (frames, id) => frames.some(frame => frame.observation.agents.some(agent => agent.id === id && agent.lane_id === "west" &&
      Math.hypot(...agent.velocity_mps) === 0 && Math.abs(frontOf(agent)) < 1e-6));
    const enters = (frames, id) => frameEvents(frames).filter(event => event.type === "movement_enter" && event.agent_id === id).map(event => event.tick);
    if (name.startsWith("platoonRoomForTwo")) {
      assert.ok(stoppedAtLine(off, "p3"), "the third stops at the line");
      assert.equal(enters(off, "p1").length + enters(off, "p2").length, 2, "the first two enter");
      assert.deepEqual(enters(off, "p3"), []);
    }
    if (name.startsWith("platoonRoomForOne")) {
      assert.ok(stoppedAtLine(off, "p2") && !enters(off, "p2").length, "the second stops at the line");
      assert.ok(!enters(off, "p3").length);
    }
    if (name === "g21" || name === "g21Comfort") {
      assert.ok(stoppedAtLine(off, "m"), "the motorcycle stops at the line");
      assert.equal(frameEvents(legacy).filter(event => event.type === "safety_brake").length, 0, "from 30 m out pre-g27 also stops in time");
    }
    if (name === "g21Late") {
      // G21 as pre-g27 has it: from 1.5 m out the closure clamps the motorcycle above capability
      const brakes = frameEvents(legacy).filter(event => event.type === "safety_brake");
      assert.ok(brakes.length > 0 && brakes.every(event => event.agent_id === "m" && event.reason === "downstream_queue"), "pre-g27 safety_brake downstream_queue");
      const rows = legacy.flatMap(frame => frame.observation.agents.filter(agent => agent.id === "m").map(agent => Math.hypot(...agent.velocity_mps)));
      assert.ok(rows.some((v, index) => index && rows[index - 1] - v > capability.motorcycle * DT + 1e-9), "above capability");
      // in "off" the late start is an exogenous onset (the oracle admitted it inside its capability distance), never a model one
      assert.deepEqual(cannotStopEvents(events).map(event => [event.type, event.agent_id, event.onset]), [["downstream_queue_overrun", "m", "exogenous"]]);
    }
    assert.equal(frameEvents(legacy).filter(event => /_overrun$/.test(event.type)).length, 0, `${name}: pre-g27 has no overrun type`);
    if (addon) assert.deepEqual(JSON.parse(JSON.stringify({ off, legacy })), javascript7D("RESERVE_CASES")[name], `JS equals C++: ${name}`);
  }
});
test("an owner added during the tick is not counted twice: the follower keeps its speed when the leader takes the reservation; JS equals C++ (review M-1, M7)", () => {
  const off = FOLLOWER_EXIT_CASES.platoon("off"), legacy = FOLLOWER_EXIT_CASES.platoon("pre-g27");
  const events = frameEvents(off);
  const enters = id => events.filter(event => event.type === "movement_enter" && event.agent_id === id).map(event => event.tick);
  // p1 takes the follower-exit reservation on tick 37 (it enters on 40); p2, 16.63 m behind, needs 10.96 m (its length plus p1's length and gap) and the
  // receiving lane has it: no braking on tick 38. Counting p1 twice (17.29 m) closed p2's gate there and braked it at capability (13.754 to 13.354 m/s).
  const speed = tick => Math.hypot(...off.find(frame => frame.observation.tick === tick).observation.agents.find(agent => agent.id === "p2").velocity_mps);
  assert.deepEqual(enters("p1"), [40]);
  assert.ok(speed(38) >= speed(37), `p2 ${speed(37)} to ${speed(38)}`);
  assert.deepEqual(collisionCounts(events), { model: 0, exogenous: 0, total: 0 });
  assert.equal(physicalOverruns(events), 0);
  if (addon) assert.deepEqual(JSON.parse(JSON.stringify({ off, legacy })), javascript7D("FOLLOWER_EXIT_CASES").platoon, "JS equals C++");
});

// 7D, Step 3f (Ruling 1b-AA, census table 3 row 3.1, table 4 row 4.5): C-58 keeps its stop (an exempt contact state) and a new exposure is one
// exogenous collision with the incident body. The plan's I8 wording (brake at capability, incident_overlap) is superseded by 1b-AA.
import { createRoadIncidentScene } from "./corridor-road-incident-demo.mjs";
import { CorridorWorld, corridorVehicleFootprint, exposureCoveredForTest } from "./corridor-world.mjs";
import { restoreRows, roadScene } from "./corridor-g27-contact-cases.mjs";

test("C-58 exposure keeps its stop and records one exogenous road_incident_overrun per new exposure (1b-AA)", () => {
  const incident = { id: "span-loss", kind: "bridge_failure", lane_ids: ["span"] };
  const run = legacy => {
    const world = new CorridorWorld();
    const scene = createRoadIncidentScene(false);
    scene.manifest.closed_loop.behaviour_legacy = legacy;
    world.reset(scene);
    const frames = [world.step({ target_tick: 1, arrivals: [{ id: "stranded", type: "car", start_lane_id: "span", end_lane_id: "span", desired_mps: 8,
      entry_front_s_m: 40, entry_speed_mps: 8 }] })];
    frames.push(world.step({ target_tick: 2, physics: { road_incidents: [incident] } }));
    for (let tick = 3; tick <= 6; tick++) frames.push(world.step({ target_tick: tick }));
    return frames;
  };
  for (const legacy of ["off", "pre-g27"]) {
    const frames = run(legacy);
    const events = frames.flatMap(frame => frame.events);
    const overruns = events.filter(event => OVERRUN_TYPES.includes(event.type));
    const stranded = frames.map(frame => frame.observation.agents.find(agent => agent.id === "stranded"));
    // the existing stop: speed 0 and the position held on the exposure tick, C-58's road_failure_hold, in both flags
    assert.deepEqual(stranded[1].velocity_mps, [0, 0, 0]);
    assert.deepEqual(stranded[1].position_m, stranded[0].position_m);
    assert.equal(frames[1].applied_actions.stranded.reason, "road_failure_hold");
    assert.equal(stranded.at(-1).wait_reason, "road_failure");
    assert.deepEqual(events.filter(event => event.type === "road_incident_exposure").map(event => event.agent_id), ["stranded"]);
    if (legacy === "pre-g27") {
      assert.deepEqual(overruns, []);
      continue;
    }
    const length = corridorVehicleFootprint("car").length_m;
    assert.equal(overruns.length, 1, "one event, on the exposure tick only");
    const { s_m: rear, ...event } = overruns[0];
    assert.ok(Math.abs(rear - (40 - length / 2)) < 1e-9, `the car's centre where it was held (${rear})`);
    assert.deepEqual(event, { type: "road_incident_overrun", agent_id: "stranded", agent_type: "car", source: "leaderWaitReason", reason: "road_incident",
      onset: "exogenous", physical: true, counts_as_collision: true, other_id: incident.id, constraint_id: incident.id, lane_id: "span",
      speed_before_mps: 8, capability_mps2: 4, decision_tick: 1, tick: 2 }); // review M-4: the capability field of recordCannotStop
    assert.deepEqual(collisionCounts(events), { model: 0, exogenous: 1, total: 1 });
    assert.equal(events.some(event => event.type === "safety_brake"), false);
  }
});

test("C-58 exposure dedup: an exposure covered by a contact, an earlier collision with the incident or an overrun of its closure is not counted again (review M-3, C-58 state)", () => {
  // the C-58 state ruling: structured (vehicle, incident) pairs, agent id -> Set(incident ids); an overrun of the body, or of the closure of a lane that
  // the incident alone closes, records the pair (the world tests of corridor-g27-incident-onset check both records)
  const none = new Set(), noPairs = new Map();
  assert.equal(exposureCoveredForTest(noPairs, none, "a", "X"), false);
  assert.equal(exposureCoveredForTest(noPairs, new Set(["X"]), "a", "X"), true, "a vehicle of the contact that made the incident (1b-Y)");
  assert.equal(exposureCoveredForTest(new Map([["a", new Set(["X"])]]), none, "a", "X"), true, "already recorded for this agent and incident");
  assert.equal(exposureCoveredForTest(new Map([["b", new Set(["X"])], ["a", new Set(["Y"])]]), none, "a", "X"), false, "another agent or another incident");
  // the lane-keyed record let an old incident cover a new one on the same lane; a pair names its incident only
  assert.equal(exposureCoveredForTest(new Map([["a", new Set(["old"])]]), none, "a", "new"), false, "a later incident on the same lane");
  // ids that contain the old key's separator are plain ids
  assert.equal(exposureCoveredForTest(new Map([["a|b", new Set(["c"])]]), none, "a", "b|c"), false);
  assert.equal(exposureCoveredForTest(new Map([["a|b", new Set(["c"])]]), none, "a|b", "c"), true);
});

test("C-58: an exposure after the episode has closed is not a second collision (review M-3)", () => {
  // the incident covers the car on tick 2, moves off it on tick 3 (a lane range ahead: the car is released and its episode closes) and covers it again
  // on tick 4: two exposures, one collision. Test fixture.
  const incident = { id: "span-loss", kind: "bridge_failure", lane_ids: ["span"] };
  const updates = { 2: [incident], 3: [{ ...incident, lane_ranges: [{ lane_id: "span", from_s_m: 30, to_s_m: 40 }] }], 4: [incident] };
  for (const legacy of ["off", "pre-g27"]) {
    const world = new CorridorWorld();
    const scene = createRoadIncidentScene(false);
    scene.manifest.closed_loop.behaviour_legacy = legacy;
    world.reset(scene);
    const frames = [world.step({ target_tick: 1, arrivals: [{ id: "stranded", type: "car", start_lane_id: "span", end_lane_id: "exit", desired_mps: 8,
      entry_front_s_m: 20, entry_speed_mps: 8 }] })];
    for (let tick = 2; tick <= 7; tick++) frames.push(world.step({ target_tick: tick, ...(updates[tick] && { physics: { road_incidents: updates[tick] } }) }));
    const at = type => frames.flatMap(frame => frame.events.filter(event => event.type === type).map(event => [frame.observation.tick, event.agent_id]));
    assert.deepEqual(at("road_incident_exposure"), [[2, "stranded"], [4, "stranded"]]);
    assert.equal(frames[2].observation.agents[0].wait_reason, null, "released on tick 3");
    assert.deepEqual(at("road_incident_overrun"), legacy === "off" ? [[2, "stranded"]] : []);
  }
});

test("C-58: the exact checkpoint carries the recorded (vehicle, incident) pairs; an absent field restores as empty (review M-3, C-58 state)", () => {
  // an exact checkpoint needs a migrating world, which takes no road-incident input: the contact scene of 1b-AD (corridor-g27-contact), checkpointed
  // with its incident open, carries the two new fields through a round trip
  const rows = [
    { id: "leader", lane_id: "road", s_m: 70, speed_mps: 4, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null },
    { id: "follower", lane_id: "road", s_m: 64.8, speed_mps: 10, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null }];
  for (const legacy of ["off", "pre-g27"]) {
    const scene = roadScene(legacy);
    const world = new CorridorWorld();
    world.restoreFlow(scene, restoreRows(rows));
    for (let tick = 2; tick <= 4; tick++) world.step();
    const checkpoint = JSON.parse(JSON.stringify(world.checkpointExactFlow()));
    assert.equal(checkpoint.incident_pairs, undefined);
    if (legacy === "pre-g27") continue;
    const incident = checkpoint.road_incidents[0].id;
    const carried = { ...checkpoint, incident_pairs: [["follower", [incident]], ["leader", [incident]]] };
    const restored = new CorridorWorld();
    restored.restoreExactFlow(scene, carried);
    const again = restored.checkpointExactFlow();
    assert.deepEqual(again.incident_pairs, carried.incident_pairs);
    // a pair of a vehicle that is not in the checkpoint is dropped
    const absent = new CorridorWorld();
    absent.restoreExactFlow(scene, { ...carried, incident_pairs: [["gone", [incident]], ["leader", [incident]]] });
    assert.deepEqual(absent.checkpointExactFlow().incident_pairs, [["leader", [incident]]]);
    assert.throws(() => new CorridorWorld().restoreExactFlow(scene, { ...carried, incident_pairs: "no" }), /incident pairs/);
    assert.throws(() => new CorridorWorld().restoreExactFlow(scene, { ...carried, incident_pairs: [["follower"]] }), /incident pairs/);
    assert.throws(() => new CorridorWorld().restoreExactFlow(scene, { ...carried, incident_pairs: [["follower", "x"]] }), /incident pairs/);
  }
});

// C7-3 (U9, plan Step 3e), step by step in both backends: the overrunning vehicle takes the reservation without a throw, the contact of a body is counted once, and a nearer
// body binds before the merge line. A binding constraint with an empty region exists only in the fixtures with two same-tick overrunners (Q2, waiting for the ruling).
import { U9_CASES } from "./corridor-g27-overrun-cases.mjs";

const javascriptU9 = (() => {
  let cached;
  return () => {
    if (cached) return cached;
    const env = { ...process.env };
    delete env.JUNCTION_NATIVE_CORE;
    const code = `import { U9_CASES } from ${JSON.stringify(casesModule)};
console.log(JSON.stringify({ nearerBody: { off: U9_CASES.nearerBody("off"), legacy: U9_CASES.nearerBody("pre-g27") } }));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8", maxBuffer: 1 << 26 });
    assert.equal(child.status, 0, child.stderr);
    return cached = JSON.parse(child.stdout);
  };
})();

test("a merge overrun records merge_overrun, takes the reservation and never throws; JS equals C++ (U9)", () => {
  const rows = WORLD_CASES["room:merge_queue"]("off");
  const events = eventsOfTrace(rows);
  const [overrun, ...more] = only(events, "merge_overrun");
  assert.equal(more.length, 0, "one event per episode");
  assert.deepEqual([overrun.agent_id, overrun.source, overrun.reason, overrun.onset, overrun.physical, overrun.counts_as_collision],
    ["committed", "room", "merge_queue", "exogenous", false, true]);
  // the overrunner enters the region on the tick of the overrun (it holds the reservation) and goes on; the rival that owned it is not an overrunner
  const tick = rows.findIndex(row => row.events.includes(overrun));
  assert.ok(rows[tick].events.some(event => event.type === "merge_zone_enter" && event.agent_id === "committed"));
  assert.ok(!events.some(event => event.agent_id === "rival" && event.type.endsWith("_overrun")));
  assert.equal(only(events, "safety_brake").length, 0);
  assert.deepEqual(collisionCounts(events), { model: 0, exogenous: 1, total: 1 });
  // the path twin: the overrunner takes the path side; the owner on the other side is already inside and yields under its existing rule
  const pathEvents = eventsOfTrace(WORLD_CASES["room:path_conflict"]("off"));
  const [path, ...morePath] = only(pathEvents, "path_overrun");
  assert.equal(morePath.length, 0);
  assert.deepEqual([path.agent_id, path.onset], ["main", "exogenous"]);
  assert.equal(physicalOverruns(pathEvents, "model"), 0);
});

test("a nearer body binding before the merge line is a contact of the body, not a merge overrun", () => {
  const off = U9_CASES.nearerBody("off"), legacy = U9_CASES.nearerBody("pre-g27");
  const events = eventsOfTrace(off);
  assert.deepEqual(only(events, "queue_overrun").map(event => [event.agent_id, event.other_id, event.onset, event.physical]), [["follower", "leader", "exogenous", true]]);
  assert.equal(only(events, "merge_overrun").length, 0, "the body binds first: no merge or path event");
  assert.equal(only(events, "vehicle_contact").length, 1);
  assert.equal(events.filter(event => event.type === "merge_zone_enter" && event.agent_id === "follower").length, 0, "it never reaches the line");
  assert.deepEqual(collisionCounts(events, [["leader", "follower"]]), { model: 0, exogenous: 1, total: 1 }, "the collision is counted once");
  const last = off.at(-1).agents.find(agent => agent.id === "follower");
  assert.equal(last.v, 0);
  assert.ok(only(eventsOfTrace(legacy), "safety_brake").length > 0, "pre-g27 clamps");
  if (addon) assert.deepEqual(JSON.parse(JSON.stringify({ off, legacy })), javascriptU9().nearerBody, "JS equals C++");
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Ruling 1b-AF (option b, signed 2026-12-02): vehicles that cannot stop overrun one merge or path region in one tick. One reservation owner is picked from the step-start snapshot
// (the planner's nominated entry or preferred side, then the earliest arrival, then request tick and id; an approach plan() found blocked ranks last); each vehicle still records its
// own overrun; the result does not depend on the processing order; JS equals C++.
import { Q2_CASES } from "./corridor-g27-overrun-cases.mjs";

const javascriptQ2 = (() => {
  let cached;
  return () => {
    if (cached) return cached;
    const env = { ...process.env };
    delete env.JUNCTION_NATIVE_CORE;
    const code = `import { Q2_CASES } from ${JSON.stringify(casesModule)};
const out = {};
for (const [name, run] of Object.entries(Q2_CASES)) out[name] = run("off");
console.log(JSON.stringify(out));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8", maxBuffer: 1 << 26 });
    assert.equal(child.status, 0, child.stderr);
    return cached = JSON.parse(child.stdout);
  };
})();
// what the processing order must not change (rulings 1b-AF and 1b-AG): everything a tick reports, by vehicle id and with no field left out: each vehicle's lane, centre s, speed, wait
// reason and contact flag (trace), and the whole filtered event list (every overrun with its reason, source, onset and flags, the reservation holder's enter events), the
// events sorted because their sequence inside a tick follows the processing order by construction. The poses and events of EVERY traced tick are compared.
const orderFreeTrace = rows => ({
  ticks: rows.map(row => ({ agents: row.agents.toSorted((a, b) => a.id < b.id ? -1 : Number(a.id !== b.id)), events: row.events.map(event => JSON.stringify(event)).sort() })),
  overruns: rows.flatMap((row, tick) => row.events.filter(event => /_overrun$/.test(event.type)).map(event => [tick, event.type, event.agent_id, event.onset, event.counts_as_collision])).sort(),
  enters: rows.flatMap((row, tick) => row.events.filter(event => event.type === "merge_zone_enter").map(event => [tick, event.agent_id])).sort() });

test("ruling 1b-AF: one reservation owner, the same in either input order, JS equals C++", () => {
  for (const [forward, reversed, expectedOverruns] of [["pathForward", "pathReversed", ["main"]], ["ownerForward", "ownerReversed", ["cross", "main"]], ["mergeForward", "mergeReversed", ["a-main"]]]) {
    // every traced tick of the whole case, not only the arbitration tick
    const first = orderFreeTrace(Q2_CASES[forward]("off")), second = orderFreeTrace(Q2_CASES[reversed]("off"));
    assert.deepEqual(first, second, `${forward} against ${reversed}`);
    assert.deepEqual([...new Set(first.overruns.map(row => row[2]))].sort(), expectedOverruns, forward);
    assert.ok(first.overruns.every(row => row[3] === "exogenous" && row[4] === true), "each vehicle records its own exogenous overrun");
    if (addon) {
      assert.deepEqual(JSON.parse(JSON.stringify(Q2_CASES[forward]("off"))), javascriptQ2()[forward], `JS equals C++: ${forward}`);
      assert.deepEqual(JSON.parse(JSON.stringify(Q2_CASES[reversed]("off"))), javascriptQ2()[reversed], `JS equals C++: ${reversed}`);
    }
  }
  // the merge pair: the nominated entry (b-feeder) is the single owner
  assert.deepEqual(orderFreeTrace(Q2_CASES.mergeForward("off")).enters.map(row => row[1]), ["b-feeder"]);
});

test("C7-3: an empty region with one overrunner: it takes the path side and the other approach yields, step by step, JS equals C++", () => {
  const rows = Q2_CASES.emptyRegionPath("off");
  const overruns = rows.flatMap((row, tick) => row.events.filter(event => /_overrun$/.test(event.type)).map(event => [tick, event.type, event.agent_id, event.onset]));
  assert.deepEqual(overruns, [[0, "path_overrun", "main", "exogenous"]], "one event, at the first tick");
  assert.equal(rows.flatMap(row => row.events).filter(event => event.type === "safety_brake").length, 0);
  // main crosses into the region at capability (speed falls by 4 * dt = 0.4 m/s per tick) and goes on; cross is 12 m before the region, 8 m/s, and yields: it never enters
  let mainSpeed = 8;
  for (const [tick, row] of rows.entries()) {
    const main = row.agents.find(agent => agent.id === "main"), cross = row.agents.find(agent => agent.id === "cross");
    assert.ok(cross.s <= 26, `tick ${tick}: cross stays before the region (${cross.s})`);
    assert.ok(main.s > 26, `tick ${tick}: main is inside`);
    assert.ok(Math.abs(mainSpeed - main.v - 0.4) < 1e-9, `tick ${tick}: main brakes at capability (${mainSpeed} to ${main.v})`);
    mainSpeed = main.v;
  }
  const crossSpeeds = rows.map(row => row.agents.find(agent => agent.id === "cross").v);
  assert.ok(crossSpeeds.at(-1) < crossSpeeds[0], "cross slows under its existing rule while main owns the region");
  const legacy = Q2_CASES.emptyRegionPath("pre-g27");
  assert.ok(legacy.flatMap(row => row.events).some(event => event.type === "safety_brake" && event.agent_id === "main"), "pre-g27 clamps main");
  if (addon) assert.deepEqual(JSON.parse(JSON.stringify(rows)), javascriptQ2().emptyRegionPath, "JS equals C++");
});

test("M-2: a model-onset overrun is not made exogenous by another open exogenous episode of the same agent (per constraint instance)", () => {
  const episodes = overrunEpisodes();
  const agent = { id: "v", type: "car" };
  assert.ok(episodes.observe(agent, "room:merge_yield#out", true, { source: "room", reason: "merge_yield", onset: "exogenous" }));
  assert.equal(episodes.hasExogenousOpen("v", "out"), true, "the same region inherits");
  assert.equal(episodes.hasExogenousOpen("v", "other-region"), false, "another instance does not");
  episodes.settle("v", [], false);
  assert.equal(episodes.hasExogenousOpen("v", "out"), false, "closed with its episode");
  const snapshot = episodes.snapshot(new Set(["v"]));
  const restored = overrunEpisodes();
  restored.restoreSnapshot(snapshot, new Set(["v"]));
  assert.deepEqual(restored.snapshot(new Set(["v"])), snapshot);
});

test("M-6: an operand with no overrun class throws the named error", () => {
  assert.throws(() => overrunClass("room", "no_such_reason"), /^Error: no overrun class for room:no_such_reason$/);
});

test("I-4: a takeover is durable: the owner of a region that several bodies occupy does not depend on the input order, and a pending branch is named", () => {
  // the path fixture of ruling 1b-AF: main (blocked, overruns) takes nothing from cross; run both orders for ticks, the durable owner and the poses agree
  const forward = orderFreeTrace(Q2_CASES.pathForward("off")), reversed = orderFreeTrace(Q2_CASES.pathReversed("off"));
  assert.deepEqual(forward, reversed);
});

// Ruling 1b-AG with no nomination: the lower id owns the reservation in either input order, and the loser that cannot stop is held by the step-start winner whether or not the winner
// was processed first (a loser processed before the winner records the same overrun with the same reason, merge_queue, as one processed after it). Every traced tick (twelve) is
// compared, and JS equals C++.
test("ruling 1b-AG: a no-nomination tie gives the same owner, overruns, reasons, wait reasons, events and poses in either input order (g27-1b)", () => {
  const forward = Q2_CASES.tieForward("off"), reversed = Q2_CASES.tieReversed("off");
  assert.deepEqual(orderFreeTrace(forward), orderFreeTrace(reversed));
  assert.equal(forward.length, 12);
  // the winner is the lower id (a-main) in both orders; the loser (b-feeder) records its own overrun, named merge_queue (the owner it is held by), and slows after it
  const overruns = forward.flatMap(row => row.events.filter(event => /_overrun$/.test(event.type)));
  assert.deepEqual(overruns.map(event => [event.type, event.agent_id, event.source, event.reason, event.onset]), [["merge_overrun", "b-feeder", "room", "merge_queue", "exogenous"]]);
  assert.deepEqual(forward.flatMap(row => row.events).filter(event => event.type === "merge_zone_enter").map(event => event.agent_id), ["a-main"]);
  const speeds = id => forward.map(row => row.agents.find(agent => agent.id === id).v);
  assert.ok(speeds("b-feeder")[11] < speeds("b-feeder")[0], "the loser slows under its hold while the winner keeps its speed");
  assert.ok(speeds("a-main").every(speed => speed === 10), "the winner is not held");
  if (addon) {
    assert.deepEqual(JSON.parse(JSON.stringify(forward)), javascriptQ2().tieForward, "JS equals C++: tieForward");
    assert.deepEqual(JSON.parse(JSON.stringify(reversed)), javascriptQ2().tieReversed, "JS equals C++: tieReversed");
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// C-AF1 (delegated ruling, 2026-12-02; review 7cP I-8): a ranked owner gives up a merge or path region only when an overrun of that region explains the conflict (the owner took it
// by overrunning, or the newcomer overran into it). A co-entry that no overrun explains is a model error and still throws (plan Step 3e); the gate that would let the better-ranked
// vehicle drive into an ordinary owner's region is the same rule, so that vehicle is held at the region start instead. The 1b-AG comparator still ranks the step-start yields and the
// overrun contest. Unit level, because the step-start holds keep the world from reaching a non-overrun co-entry.
import { compileRoutes } from "./route-geometry.mjs";
import { compileMergeGuard } from "./corridor-merge-guard.mjs";
import { compilePathConflicts } from "./corridor-path-conflicts.mjs";

test("C-AF1: an ordinary path owner holds a better-ranked opposing vehicle, and a co-entry no overrun explains throws (g27-1b)", () => {
  const lane = (id, centerline_m) => ({ id, centerline_m, allowed_types: ["car"], successors: [] });
  const section = id => ({ lane_id: id, start_s_m: 26, end_s_m: 34 });
  const map = { lanes: [lane("main", [[-30, 0, 0], [30, 0, 0]]), lane("cross", [[0, -30, 0], [0, 30, 0]])], movements: [], stop_lines: [], signal_groups: [],
    path_conflicts: [{ id: "crossing", paths: [[section("main")], [section("cross")]] }] };
  const buildRoute = compileRoutes(map);
  const entries = { blocked: new Map(), preferred: new Map() };
  const car = (id, position) => ({ id, route: buildRoute([id]), type: "car", position, speed: 8, cruise: 8, profile: { acceleration: 2, length: 4.5, gap: 2 }, tick: 1 });
  const fresh = () => {
    const paths = compilePathConflicts(map, buildRoute, new Map(), new Map(), TOL);
    const main = car("main", 25.5), cross = car("cross", 25.5);
    const ranks = paths.planRanks(entries, [main, cross], DT);
    // 1b-AG with no nomination: equal request ticks, so the lower id (cross) ranks first
    assert.deepEqual([...ranks.get("crossing")], [["cross", 0], ["main", 1]]);
    return { paths, main, cross, owners: new Map() };
  };
  // main (rank 1) enters without overrunning: an ordinary owner
  let { paths, main, cross, owners } = fresh();
  paths.reserve(owners, main, 25.5, 26.3, { overrun: false, handovers: [] });
  assert.equal(paths.room(owners, entries, cross, 25.5, 10), 0.5, "cross is held at the region start by the ordinary owner, whatever its rank");
  assert.throws(() => paths.reserve(owners, cross, 25.5, 26.3, { overrun: false, handovers: [] }), /^Error: Opposing paths inside path conflict crossing$/);
  // controls (1b-AF unchanged): cross overruns into the ordinary owner's region and, ranking better, takes it
  ({ paths, main, cross, owners } = fresh());
  paths.reserve(owners, main, 25.5, 26.3, { overrun: false, handovers: [] });
  const handovers = [];
  paths.reserve(owners, cross, 25.5, 26.3, { overrun: true, handovers });
  assert.deepEqual([owners.get("crossing"), handovers], [1, ["crossing"]]);
  // an owner that took the region by overrunning does not hold the better-ranked vehicle, which displaces it
  ({ paths, main, cross, owners } = fresh());
  paths.reserve(owners, main, 25.5, 26.3, { overrun: true, handovers: [] });
  assert.equal(paths.room(owners, entries, cross, 25.5, 10), Infinity);
  const displaced = [];
  paths.reserve(owners, cross, 25.5, 26.3, { overrun: false, handovers: displaced });
  assert.deepEqual([owners.get("crossing"), displaced], [1, ["crossing"]]);
});

test("C-AF1: an ordinary merge owner holds a better-ranked rival, and a co-entry no overrun explains throws (g27-1b)", () => {
  const lane = (id, centerline_m, successors) => ({ id, centerline_m, successors, allowed_types: ["car"] });
  const map = { lanes: [lane("main", [[0, 0, 0], [30, 0, 0]], ["out"]), lane("feeder", [[30, -30, 0], [30, 0, 0]], ["out"]), lane("out", [[30, 0, 0], [100, 0, 0]], [])],
    movements: [], stop_lines: [], signal_groups: [], merge_zones: [{ target_lane_id: "out", approach_lane_ids: ["main", "feeder"], hold_distance_m: 15, mode: "exclusive" }] };
  const buildRoute = compileRoutes(map);
  const profile = { acceleration: 2, length: 4.5, gap: 2 };
  // fronts 14.6 m, 0.4 m before the hold line at 15 m; one 0.1 s step at 8 m/s crosses it
  const car = (id, lanes) => ({ id, route: buildRoute(lanes), type: "car", position: 12.35, speed: 8, cruise: 8, profile, tick: 1 });
  const fresh = () => {
    const guard = compileMergeGuard(map, buildRoute, TOL);
    const main = car("a-main", ["main", "out"]), feeder = car("b-feeder", ["feeder", "out"]);
    const ranks = guard.planRanks(undefined, [main, feeder], DT);
    assert.deepEqual([...ranks.get("out")], [["a-main", 0], ["b-feeder", 1]], "1b-AG: no nomination, the lower id ranks first");
    return { guard, main, feeder, owners: new Map() };
  };
  // b-feeder (rank 1) enters without overrunning: an ordinary owner
  let { guard, main, feeder, owners } = fresh();
  // C-AF3: before any entry b-feeder (rank 1) is held at its line by the step-start winner a-main, the only hold a driving vehicle reads in "off"
  assert.ok(Math.abs(guard.roomAhead(owners, feeder, 14.6, 10) - 0.4) < 1e-9, "C-AF3: b-feeder is held by the step-start winner");
  guard.reserve(owners, feeder, 12.35 - 2.25, 15.4, 14.6, [], { overrun: false, handovers: [], pending: [] });
  // C-AF3 re-pin (was 0.4, held by the in-step owner): in "off" a driving vehicle reads only the step-start owner, else the step-start winner by rank, never an owner
  // that entered this tick, so a-main (rank 0, no step-start owner) has no line; an admission request and legacy keep the live test
  assert.equal(guard.roomAhead(owners, main, 14.6, 10), Infinity, "C-AF3: a-main is not held by an in-step owner");
  assert.ok(Math.abs(guard.roomAhead(owners, main, 14.6, 10, { admission: true }) - 0.4) < 1e-9, "an admission keeps the live owner's line");
  // the co-entry no overrun explains still throws (reserve)
  assert.throws(() => guard.reserve(owners, main, 12.35 - 2.25, 15.4, 14.6, [], { overrun: false, handovers: [], pending: [] }),
    /^Error: Overlapping merge zone footprints for out: b-feeder, a-main$/);
  // legacy (no ranking): the live owner holds, as before
  ({ guard, main, feeder, owners } = fresh());
  guard.reserve(owners, feeder, 12.35 - 2.25, 15.4, 14.6, [], { overrun: false, handovers: [], pending: [] });
  guard.clearRanks();
  assert.ok(Math.abs(guard.roomAhead(owners, main, 14.6, 10) - 0.4) < 1e-9, "legacy: a-main is held by the live owner");
  // controls (1b-AF unchanged): a-main overruns and, ranking better, takes the region; an overrunning owner is displaced by the better rank
  ({ guard, main, feeder, owners } = fresh());
  guard.reserve(owners, feeder, 12.35 - 2.25, 15.4, 14.6, [], { overrun: false, handovers: [], pending: [] });
  guard.reserve(owners, main, 12.35 - 2.25, 15.4, 14.6, [], { overrun: true, handovers: [], pending: [] });
  assert.equal(owners.get("out").id, "a-main");
  ({ guard, main, feeder, owners } = fresh());
  guard.reserve(owners, feeder, 12.35 - 2.25, 15.4, 14.6, [], { overrun: true, handovers: [], pending: [] });
  assert.equal(guard.roomAhead(owners, main, 14.6, 10), Infinity);
  guard.reserve(owners, main, 12.35 - 2.25, 15.4, 14.6, [], { overrun: false, handovers: [], pending: [] });
  assert.equal(owners.get("out").id, "a-main");
});

// The same rule in the C++ batch: two mode-1 jobs on opposing sides of one region with no step-start winner; the first (rank 1) enters an empty region, the second (rank 0) comes next in
// processing order. C-AF3 re-pin: in mode 1 the in-step owner holds nobody (only the step-start hold, StartHeld, does), so the second job enters too and the co-entry no overrun
// explains throws (it was held, MERGE_QUEUE, before C-AF3); mode 0 (legacy) keeps the live hold. With the step-start winner fixture (the first job rank 0 and the start winner,
// the second rank 1 and StartHeld, as the JS packer writes them) the second job is held at rest, and at 8 m/s overruns without taking the region (it does not outrank the owner).
test("C-AF1: the native batch keeps an ordinary owner's region and hands it over only to an overrun (g27-1b)", { skip: !addon }, () => {
  const run = (kind, speed, { rows, states, mode = 1 } = {}) => {
    const road = nativeCore.createRoadOccupancyIndex();
    const geometry = new Float64Array([0, 0, 60, 0, 0, NaN, Infinity, 1, 0, 60, 0, 0, NaN, Infinity]); // ABI 3: VisibleLimit +Infinity
    const position = kind === "path" ? 25.9 : 12.65; // path: centre 0.1 m before 26; merge: front 0.1 m before 15
    // parts, owner, position, half length, gap, speed, free speed, braking, preferred braking, headway, limit, receiving, gate gap, gates, reservations, length with gap,
    // paths, merges, pacing, half width, car, failure stop, start hold, rest snap, mode 1 ("off"), contact room, ahead reserve, member (ABI 3)
    const job = (part, owner, region, v) => [part, 1, owner, position, 2.25, 2, v, Math.max(1, v), 4, 4, 0, 60, -1, Infinity, 0, 0, 0, 0, 6.5,
      kind === "path" ? region : 0, Number(kind === "path"), kind === "merge" ? region : 0, Number(kind === "merge"), Infinity, 0.9, 1, Infinity, 0, 0, mode, Infinity, 0, 0];
    const jobs = new Float64Array([...job(0, 1, 0, 0), ...job(1, 2, 1, speed)]);
    const paths = new Float64Array(kind === "path" ? [0, 0, 26, 34, 0, 1, 0, 1, 26, 34, 0, 0] : []);
    const pathStates = new Float64Array(kind === "path" ? [-1, -1, -1, 0] : []);
    const merges = new Float64Array(kind === "merge" ? rows ?? [0, 15, 34, 1, 0, 1, 0, -1, 0, 15, 34, 0, 0, 0, 0, -1] : []); // C-AF2 StartHeld 0 and C-AQ2 SeamLine -1 appended to each row
    const mergeStates = new Float64Array(kind === "merge" ? states ?? [-1, -1, 0, -1, 0, -1, -1] : []);
    const output = new Float64Array(34), sweeps = new Float64Array(6);
    nativeCore.advanceCenteredRoadBatch(road, geometry, jobs, new Float64Array(0), new Float64Array(0), new Float64Array(0), new Float64Array(0),
      new Float64Array(0), new Float64Array(0), paths, pathStates, merges, mergeStates, 0.5, TOL, output, sweeps);
    // second job: flags, merge handover, path handover; region owner after the batch
    return { flags: output[17 + 9], handover: output[17 + (kind === "path" ? 16 : 15)], owner: kind === "path" ? pathStates[0] : mergeStates[0] };
  };
  const PATH_HOLD = 32, MERGE_QUEUE = 64, OVERRUN = 2048;
  assert.deepEqual(run("path", 0), { flags: PATH_HOLD, handover: 0, owner: 0 }, "path: held by the ordinary owner (side 0)");
  assert.throws(() => run("merge", 0), /^Error: Unable to advance centered road batch$/, "C-AF3: merge, mode 1: not held by the in-step owner, the co-entry throws");
  assert.throws(() => run("merge", 8), /^Error: Unable to advance centered road batch$/, "C-AF3: merge, mode 1: no line to overrun, the co-entry throws");
  assert.deepEqual(run("merge", 0, { mode: 0 }), { flags: MERGE_QUEUE, handover: 0, owner: 1 }, "merge, mode 0 (legacy): held by the live owner (key 1)");
  // the step-start winner fixture: the first job (key 1, rank 0) is the start winner, the second (rank 1) is held by it (StartHeld 1)
  const winner = { rows: [0, 15, 34, 1, 0, 0, 0, -1, 0, 15, 34, 0, 0, 1, 1, -1], states: [-1, -1, 0, -1, 0, 1, 1] };
  assert.deepEqual(run("merge", 0, winner), { flags: MERGE_QUEUE, handover: 0, owner: 1 }, "C-AF3: merge: held by the step-start winner");
  const pathOverrun = run("path", 8), mergeOverrun = run("merge", 8, winner);
  assert.ok(pathOverrun.flags & OVERRUN && pathOverrun.handover === 1 && pathOverrun.owner === 1, JSON.stringify(pathOverrun));
  assert.ok(mergeOverrun.flags & OVERRUN && mergeOverrun.handover === 0 && mergeOverrun.owner === 1, JSON.stringify(mergeOverrun));
});

// C-PC1: the hysteresis memory (the path regions that constrained each vehicle at the last step start) is exact-checkpoint state in "off": a resumed world equals the continuous one.
test("C-PC1: exact checkpoints carry the path hold memory; continuous equals restored (g27-1b)", async () => {
  const { CorridorWorld } = await import("./corridor-world.mjs");
  const lane = (id, centerline_m) => ({ id, centerline_m, allowed_types: ["car"], successors: [] });
  const section = id => ({ lane_id: id, start_s_m: 26, end_s_m: 34 });
  const scene = { manifest: { schema_version: "0.1", scenario_id: "path-conflict", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
    duration_ticks: 250, closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: "off" } },
  map: { topology_version: "connected-3d-v1", lanes: [lane("main", [[-30, 0, 0], [30, 0, 0]]), lane("cross", [[0, -30, 0], [0, 30, 0]])], movements: [],
    stop_lines: [], signal_groups: [], path_conflicts: [{ id: "crossing", paths: [[section("main")], [section("cross")]] }] }, arrivals: [] };
  // the C7-3 fixture: main overruns the empty region and owns it, cross (12 m before it, 8 m/s) is held by the owner
  const row = (id, lane, position, speed) => ({ id, type: "car", tick: 1, desired_mps: 10, start_lane_id: lane, end_lane_id: lane, route_lane_ids: [lane], position, speed_mps: speed, wait_reason: null });
  const active = [row("main", "main", 25.9, 8), row("cross", "cross", 14, 8), row("queue", "main", 36, 0)];
  const world = new CorridorWorld();
  world.restoreExactFlow(scene, { version: 1, tick: 1, reserved_ids: active.map(agent => agent.id), closed_lane_ids: [], pending: [], active });
  for (let tick = 0; tick < 3; tick++) world.step();
  const checkpoint = JSON.parse(JSON.stringify(world.checkpointExactFlow()));
  assert.deepEqual(checkpoint.path_holds, [["cross", ["crossing"]]], "cross was constrained by the region at the last step start");
  const restored = new CorridorWorld();
  restored.restoreExactFlow(scene, checkpoint);
  assert.deepEqual(restored.checkpointExactFlow(), checkpoint, "the checkpoint round-trips");
  for (let tick = 0; tick < 20; tick++) assert.equal(JSON.stringify(restored.step()), JSON.stringify(world.step()), `tick ${tick}`);
});

// C-PC1, review M-1: the hysteresis decides only the nearest section ahead of each region id, the section room() holds at. A route with two separate sections of one id (main
// runs m1 -> m2 -> m3 and crosses "crossing" on m2 at 26-30 m and again on m3 at 40-48 m) must not get a hold decided on the far section (stoppable now, not after a free step)
// applied at the near line, which it can no longer meet (a model-onset overrun). main: 12 m/s at 21.5 m, 4.5 m before the near section; cross has an overlapping window.
test("C-PC1 (review M-1): a hold is decided on the nearest section of a region id, never on a later one (g27-1b)", () => {
  const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, allowed_types: ["car"], successors });
  const map = { lanes: [lane("m1", [[-30, 0, 0], [-10, 0, 0]], ["m2"]), lane("m2", [[-10, 0, 0], [10, 0, 0]], ["m3"]), lane("m3", [[10, 0, 0], [30, 0, 0]]),
    lane("cross", [[0, -30, 0], [0, 30, 0]])], movements: [], stop_lines: [], signal_groups: [],
  path_conflicts: [{ id: "crossing", paths: [[{ lane_id: "m2", start_s_m: 6, end_s_m: 10 }, { lane_id: "m3", start_s_m: 0, end_s_m: 8 }],
    [{ lane_id: "cross", start_s_m: 26, end_s_m: 34 }]] }] };
  const buildRoute = compileRoutes(map);
  const paths = compilePathConflicts(map, buildRoute, new Map(), new Map(), TOL);
  const car = (id, lanes, position, speed) => ({ id, route: buildRoute(lanes), type: "car", position, speed, cruise: 12, profile: { acceleration: 2, length: 4.5, gap: 2 }, tick: 1 });
  const main = car("main", ["m1", "m2", "m3"], 21.5, 12), cross = car("cross", ["cross"], 20, 8);
  const entries = { blocked: new Map(), preferred: new Map() };
  const { held } = paths.hysteresis(new Map([["main", new Set(["crossing"])]]), new Map(), entries, [main, cross], DT, () => 4);
  assert.equal(held.has("main"), false, "the near section (4.5 m at 12 m/s) is no longer stoppable: no hold");
  entries.held = held;
  assert.equal(paths.room(new Map(), entries, main, main.position, 40), Infinity, "no line ahead that main cannot meet");
});

// C-ON2u (round 8, the unit-level C-ON2 classification): a contact that follows a takeover inherits the takeover's exogenous onset only if the taker could not stop before the
// contact boundary at any step start from the takeover to the contact (discrete canStopBefore, that tick's capability, tau = 0). The same pair once able to stop, then a contact:
// model; never able: exogenous. A model onset stays model, and no recorded history is model. collisionCounts reads the per-pair onset of the contact event.
import { takeoverContactOnset } from "./corridor-overrun.mjs";

test("C-ON2u: a takeover contact is exogenous only if the taker could never stop before the contact boundary (g27-1b)", () => {
  const dt = 0.1, tolerance = 1e-9, boundary = 6;
  // never able: 10 m/s at 0 m and 9.6 m/s at 1 m, 4 m/s2 (12.5 m and 11.5 m needed, 6 m and 5 m left)
  const never = [[0, 10, 4], [1, 9.6, 4]];
  assert.ok(never.every(([position, speed, braking]) => !canStopBefore(boundary - position, speed, braking, dt, 0, tolerance)), "premise: never able to stop");
  // once able: the second step start is 6 m/s at 1 m, 4 m/s2 (about 4.5 m needed, 5 m left)
  const once = [[0, 10, 4], [1, 6, 4]];
  assert.ok(canStopBefore(boundary - 1, 6, 4, dt, 0, tolerance) && !canStopBefore(boundary, 10, 4, dt, 0, tolerance), "premise: able at the second step start only");
  assert.equal(takeoverContactOnset("exogenous", never, boundary, dt, tolerance), "exogenous");
  assert.equal(takeoverContactOnset("exogenous", once, boundary, dt, tolerance), "model");
  assert.equal(takeoverContactOnset("exogenous", [], boundary, dt, tolerance), "model", "no recorded takeover history");
  assert.equal(takeoverContactOnset("exogenous", undefined, boundary, dt, tolerance), "model");
  assert.equal(takeoverContactOnset("model", never, boundary, dt, tolerance), "model");
  const contact = onset => ({ type: "vehicle_contact", follower_id: "taker", leader_id: "other", onset });
  const overrun = { type: "merge_overrun", agent_id: "taker", reason: "merge_queue", source: "mergeQueue", onset: "exogenous", physical: false, counts_as_collision: true };
  assert.deepEqual(collisionCounts([overrun, contact(takeoverContactOnset("exogenous", once, boundary, dt, tolerance))], [["taker", "other"]]), { model: 1, exogenous: 1, total: 2 });
  assert.deepEqual(collisionCounts([overrun, contact(takeoverContactOnset("exogenous", never, boundary, dt, tolerance))], [["taker", "other"]]), { model: 0, exogenous: 2, total: 2 });
});
