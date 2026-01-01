// G15 Task 9: admission modes I1 (demand-speed-v1), I2 (demand-speed-adaptive-v1) and I4 (field-replay-oracle-v1),
// spec §5.1 (docs/superpowers/specs/2026-11-24-car-traffic-parity-design.md:138-160).
//
// SUMO's insertion rule, read before coding (plan Task 9 Step 1), accessed 2026-11-25:
// - src/microsim/MSLane.cpp at tag v1_28_0 (https://github.com/eclipse-sumo/sumo/blob/v1_28_0/src/microsim/MSLane.cpp,
//   SHA-256 cb0de9a3631e64ea546c567184e1c4c690b103dc5685c86d851f6fb036b99280 of the raw file):
//   - getDepartSpeed :607-661. A numeric departSpeed is DepartSpeedDefinition::GIVEN, which sets patchSpeed = false
//     (:616-622): the speed is never lowered to fit.
//   - checkFailure :819-849. With patchSpeed false, a check whose safe speed is below the insertion speed fails the
//     insertion for this step (the vehicle waits) only when speed > 0 (:824). Emergency insertion is opt-in
//     (MSGlobals::gEmergencyInsert, :828).
//   - isInsertionSuccess :852-1420.
//     - Leader check :966-972: safeInsertionSpeed(aVehicle, -pos, leaders, speed) (:968), then checkFailure LEADER_GAP.
//       safeInsertionSpeed :1436-1473 takes gap = leader back − own front − minGap (:1446), refuses an overlap (gap < 0,
//       INVALID_SPEED :1451-1459), and bounds the speed by the car-following model's insertionFollowSpeed with the
//       leader's current speed and maximum deceleration (:1464).
//     - A link that is not open (red signal) :1058-1077: checkFailure against insertionStopSpeed to the stop line. The
//       error text is empty for a signal that does turn green, so the vehicle waits rather than being descheduled.
//     - Next lane's maximum speed :1188-1206.
//     - Follower back gap :1229-1252 and missing rear gap :1326-1331.
// - "Definition of Vehicles, Vehicle Types, and Routes", section departSpeed
//   (https://sumo.dlr.de/docs/Definition_of_Vehicles%2C_Vehicle_Types%2C_and_Routes.html#departspeed): "≥0: The vehicle is
//   tried to be inserted using the given speed. If that speed is unsafe, departure is delayed."
//
// I1 follows SUMO: insert at exactly the request speed, also after a delay, or wait; a zero-speed request never fails a
// speed check (MSLane.cpp:824). The leader bound is Junction's leader-braking-v1 safe speed leaderBrakingSpeed
// (research/corridor-leader-braking.mjs:12) with the leader at its current speed, SUMO's insertionFollowSpeed in the
// Junction model. Every other term of today's spacing minimum (research/corridor-world.mjs #admitToRoad) uses the
// stationary bound sqrt(2·b·room). Differences from SUMO, recorded here as the brief asks:
// 1. Follower and rear gap (:1229-1252, :1326-1331). I1 has no follower check. Every G15 line12 package inserts each
//    vehicle at the same entry front of its lane, and the footprint check (hasAdmissionSpace, with the standstill gap on
//    both sides) already refuses an overlap behind, so no follower can be behind an insertion point.
// 2. Next lane's maximum speed (:1188-1206). With a numeric departSpeed, SUMO removes the vehicle with an error
//    ("will not be able to depart using the given velocity") when route checks are on. I1 must not drop a vehicle
//    (plan Review Focus 4). When a later cap of #admitToRoad (motorcycle filtering speed, flashing yellow, road limit)
//    would lower the speed, I1 waits instead, with reason insertion_speed_limit. No G15 package has such a cap.
// 3. Stop bounds. SUMO's insertionStopSpeed uses the car-following model's discrete stop; I1 uses the continuous
//    stationary bound sqrt(2·b·room) of the interface, the same formula as today's rule (corridor-world.mjs #admitToRoad).
// 4. Leader search. SUMO looks ahead brakeGap(speed) + minGap (:882) for leaders on later lanes. I1 scans up to
//    v²/(2b) + v·max(dt, headway), beyond which leaderBrakingSpeed is at least v.
// The 1e-9 m/s comparison tolerance is `assumed` (a float tolerance).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { buildAmitThroughGeometry } from "./amit-corridor-geometry.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

const addon = process.env.JUNCTION_NATIVE_CORE;
const worldModule = new URL("./corridor-world.mjs", import.meta.url).href;
const kernelModule = new URL("./corridor-longitudinal.mjs", import.meta.url).href;
const following = "leader-braking-v1";
const REQUESTED_MPS = 8;
// A desired speed of 1e-6 m/s keeps a car effectively stopped where it entered.
const STOPPED_MPS = 1e-6;

function road(arrivals, { lanes, durationTicks = 80 } = {}) {
  return {
    manifest: { schema_version: "0.1", scenario_id: "g15-admission", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: durationTicks, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", movements: [], signal_groups: [], stop_lines: [],
      lanes: lanes ?? [{ id: "road", centerline_m: [[0, 0, 0], [200, 0, 0]], allowed_types: ["car", "motorcycle"], successors: [] }] },
    arrivals,
  };
}
const car = (id, tick, front, speed, desired = REQUESTED_MPS, lane = "road", end = lane) =>
  ({ id, type: "car", tick, start_lane_id: lane, end_lane_id: end, desired_mps: desired, entry_front_s_m: front, entry_speed_mps: speed });

// Car profile (corridorVehicleProfile("car")): length 4.63 m, gap 1.7 m, braking 4 m/s².
const freeRoad = road([car("subject", 1, 5, REQUESTED_MPS)]);
const freeRoadZeroSpeed = road([car("subject", 1, 5, 0)]);
// A stopped car whose rear is 3.67 m beyond the subject's front plus gap: the footprints do not overlap.
const closeStoppedLeader = road([car("leader", 1, 15, 0, STOPPED_MPS), car("subject", 2, 5, REQUESTED_MPS)]);
const closeStoppedLeaderNoOverlap = closeStoppedLeader;
// The leader enters at 8 m/s, 3.67 m ahead; today's rule treats it as a wall and slows the subject. With a 0.3 s leader
// headway (a scene value) the leader-braking bound stays above 8 m/s; at the default 1 s headway I1 would wait.
const movingLeader = road([car("leader", 1, 15, REQUESTED_MPS), car("subject", 2, 5, REQUESTED_MPS)]);
movingLeader.manifest.closed_loop.leader_headway_s = 0.3;
// The leader starts from rest and drives off: the subject waits at its request tick, then the road clears.
const clearsAfterWait = road([car("leader", 1, 15, 0), car("subject", 2, 5, REQUESTED_MPS)]);
// The stopper sits on the subject's entry for the whole run.
const permanentlyBlocked = road([car("stopper", 1, 5, 0, STOPPED_MPS), car("subject", 2, 5, REQUESTED_MPS)]);
// A leader admitted in the same tick on the next lane is reserved without leader tracking (no speed): stationary fallback.
// It moves at 8 m/s, 3.67 m ahead of the subject's front plus gap; with the 0.3 s headway a tracked leader would not bind.
function twoLaneLeader(subjectTick) {
  const scenario = road([car("leader", 1, 8, REQUESTED_MPS, REQUESTED_MPS, "down"),
    car("subject", subjectTick, 18, REQUESTED_MPS, REQUESTED_MPS, "up", "down")], {
    lanes: [{ id: "up", centerline_m: [[0, 0, 0], [20, 0, 0]], allowed_types: ["car"], successors: ["down"] },
      { id: "down", centerline_m: [[20, 0, 0], [200, 0, 0]], allowed_types: ["car"], successors: [] }] });
  scenario.manifest.closed_loop.leader_headway_s = 0.3;
  return scenario;
}
const sameTickLeader = twoLaneLeader(1);
const trackedLeader = twoLaneLeader(2);

function withLoop(scenario, closedLoop) {
  const copy = structuredClone(scenario);
  Object.assign(copy.manifest.closed_loop, closedLoop);
  return copy;
}

function settings(admission) {
  if (admission === undefined) return { following };
  return { following, admission, ...(admission === "field-replay-oracle-v1" && { diagnostic_only: true }) };
}

function reset(closedLoop) {
  return new CorridorWorld().reset(withLoop(freeRoad, closedLoop));
}

function trial(scenario, admission, subject = "subject") {
  const blocked = [];
  let admitted = null;
  const world = new CorridorWorld({
    onAdmission: row => { if (row.agent_id === subject) admitted = row; },
    onAdmissionBlocked: row => { if (row.agent_id === subject) blocked.push(row.reason); },
  });
  world.reset(withLoop(scenario, settings(admission)));
  let frame;
  do frame = world.step(); while (!frame.done);
  const pending = frame.observation.pending;
  return { spawnTick: admitted?.tick ?? null, spawnSpeed: admitted?.admitted_mps ?? null, binding: admitted?.binding ?? null,
    requestTick: admitted?.request_tick ?? null, blocked, done: frame.done, pendingAtEnd: pending.car + pending.motorcycle };
}
const spawnSpeed = (scenario, admission) => trial(scenario, admission).spawnSpeed;

// G27 1b Task 5 (D58, T2): without a following key the model is leader-braking-v1 in "off" and absent under "pre-g27".
test("demand-speed admission requires leader-braking-v1", () => {
  const legacy = { behaviour_legacy: "pre-g27" };
  assert.throws(() => reset({ ...legacy, admission: "demand-speed-v1" }), /requires leader-braking-v1/);
  assert.throws(() => reset({ ...legacy, admission: "demand-speed-adaptive-v1" }), /requires leader-braking-v1/);
  assert.doesNotThrow(() => reset({ ...legacy, admission: "demand-speed-v1", following }));
});

test("demand-speed admission requires leader-braking-v1 (g27-1b)", () => {
  // "off": the absent key is leader-braking-v1, so the admission modes need no explicit key; an explicit key still works.
  const off = { behaviour_legacy: "off" };
  assert.doesNotThrow(() => reset({ ...off, admission: "demand-speed-v1" }));
  assert.doesNotThrow(() => reset({ ...off, admission: "demand-speed-adaptive-v1" }));
  assert.doesNotThrow(() => reset({ ...off, admission: "demand-speed-v1", following }));
});

test("the oracle mode is diagnostic only", () => {
  assert.throws(() => reset({ admission: "field-replay-oracle-v1", following }), /diagnostic only/);
  assert.throws(() => reset({ admission: "field-replay-oracle-v1", diagnostic_only: false }), /diagnostic only/);
  assert.throws(() => reset({ admission: "field-replay-oracle-v1", diagnostic_only: "yes" }), /diagnostic_only/);
  assert.doesNotThrow(() => reset({ admission: "field-replay-oracle-v1", diagnostic_only: true }));
  assert.throws(() => reset({ admission: "demand-speed-v2", following }), /Unsupported corridor admission model/);
});

test("I1 inserts at the requested speed on a free road", () => {
  assert.equal(spawnSpeed(freeRoad, "demand-speed-v1"), REQUESTED_MPS);
  assert.equal(trial(freeRoad, "demand-speed-v1").binding, "none");
});

test("I1 waits behind a close stopped leader instead of slowing", () => {
  const r = trial(closeStoppedLeader, "demand-speed-v1");
  assert.equal(r.spawnTick, null);
  assert.equal(r.blocked.at(-1), "insertion_leader_speed");
  assert.ok(r.blocked.every(reason => reason === "insertion_leader_speed"));
  // Today's rule admits at once, slowed by the leader room.
  const today = trial(closeStoppedLeader, undefined);
  assert.equal(today.spawnTick, 2);
  assert.ok(today.spawnSpeed > 0 && today.spawnSpeed < REQUESTED_MPS);
});

test("I1 keeps the requested speed behind a moving leader where today's rule slows", () => {
  assert.equal(spawnSpeed(movingLeader, "demand-speed-v1"), REQUESTED_MPS);
  assert.equal(trial(movingLeader, "demand-speed-v1").spawnTick, 2);
  assert.ok(spawnSpeed(movingLeader, undefined) < REQUESTED_MPS);
});

test("I1 enters at exactly the requested speed after a delay", () => {
  const r = trial(clearsAfterWait, "demand-speed-v1");
  assert.ok(r.spawnTick > 2, "the subject waits while the leader is slow");
  assert.equal(r.spawnSpeed, REQUESTED_MPS);
  assert.equal(r.requestTick, 2);
  assert.ok(r.blocked.length > 0 && r.blocked.every(reason => reason === "insertion_leader_speed"));
});

test("I1 treats a leader without a tracked speed as stationary", () => {
  const r = trial(sameTickLeader, "demand-speed-v1");
  assert.notEqual(r.spawnTick, 1, "no insertion at full speed into a same-tick leader of unknown speed");
  assert.equal(r.blocked[0], "insertion_leader_speed");
  // One tick later the leader carries its speed, and the same gap admits at once.
  const tracked = trial(trackedLeader, "demand-speed-v1");
  assert.equal(tracked.spawnTick, 2);
  assert.equal(tracked.spawnSpeed, REQUESTED_MPS);
});

// Fix round 1 (I-2): a stopped car 12 m ahead (23.33 − 4.63 − 5 − 1.7) at the default 1 s headway. Today's rule needs
// only v²/(2b) = 8 m and admits at 8 m/s; I1's leader scan reaches v²/(2b) + v·1 s = 16 m and must see the car.
const farStoppedLeader = road([car("leader", 1, 23.33, 0, STOPPED_MPS), car("subject", 2, 5, REQUESTED_MPS)]);

test("I1 scans for a leader beyond today's stopping horizon (fix round 1, I-2)", () => {
  assert.equal(farStoppedLeader.manifest.closed_loop.leader_headway_s, undefined);
  const r = trial(farStoppedLeader, "demand-speed-v1");
  assert.equal(r.spawnTick, null);
  assert.ok(r.blocked.length > 0 && r.blocked.every(reason => reason === "insertion_leader_speed"));
  const today = trial(farStoppedLeader, undefined);
  assert.equal(today.spawnTick, 2);
  assert.equal(today.spawnSpeed, REQUESTED_MPS);
});

// Fix round 1 (I-3): the marking fixture of research/amit-corridor-geometry.test.mjs:8-28. The entry front is 12 m
// before the stop line, and the signal is red for 2 s.
function signalScene(speed) {
  const { map } = buildAmitThroughGeometry({
    coordinate_frame: { axes: "ENU", origin: null, registration: "unregistered_local" },
    lanes: [], movements: [],
    stop_lines: [{ id: "stopline:A", line_m: [[0, -2, 0], [0, 2, 0]], source: { approach_id: "A" } }],
    exit_lines: [{ id: "exitline:C", line_m: [[30, 2, 0], [30, -2, 0]], source: { approach_id: "C" } }],
    signal_groups: [{ id: "AT", movement_ids: [], stop_line_ids: ["stopline:A"], source: { approach_id: "A", turn: "through" } }],
    import_metadata: { format: "amit-si", controls_resolved: false },
  });
  const scenario = road([car("subject", 1, 13, speed, speed, "approach", "departure")]);
  scenario.map = map;
  scenario.signalIntervals = [{ signal_group_id: "AT", tick: 0, until_tick: 20, state: "red", source: "fixture" },
    { signal_group_id: "AT", tick: 20, until_tick: 81, state: "green", source: "fixture" }];
  return scenario;
}

test("I1 waits for a red signal inside its stopping distance (fix round 1, I-3)", () => {
  // 13 m/s needs 13²/(2·4) = 21.1 m to stop, more than the 12 m to the red stop line; 8 m/s needs 8 m.
  const r = trial(signalScene(13), "demand-speed-v1");
  assert.equal(r.blocked[0], "insertion_stationary_speed");
  assert.ok(r.blocked.every(reason => reason === "insertion_stationary_speed"));
  assert.ok(r.spawnTick >= 20, "admitted once the signal is green");
  assert.equal(r.spawnSpeed, 13);
  const slow = trial(signalScene(REQUESTED_MPS), "demand-speed-v1");
  assert.equal(slow.spawnTick, 1);
  assert.deepEqual(slow.blocked, []);
});

// Fix round 1 (I-3): a motorcycle entering a surveyed filtering zone (default max_filter_speed_mps 4,
// research/corridor-filtering.mjs defaults) 1 m right of the lane centre, requesting 8 m/s.
const filteringZone = road([{ ...car("subject", 1, 10, REQUESTED_MPS), type: "motorcycle", entry_lateral_offset_m: -1 }], {
  lanes: [{ id: "road", centerline_m: [[0, 0, 0], [200, 0, 0]], width_m: 3.8, allowed_types: ["car", "motorcycle"], successors: [],
    filtering: { width_m: 3.8, side: "right", start_s_m: 4, end_s_m: 80 } }] });

test("I1 waits instead of entering below the request at a speed cap; I4 ignores the cap (fix round 1, I-3)", () => {
  const r = trial(filteringZone, "demand-speed-v1");
  assert.equal(r.spawnTick, null);
  assert.ok(r.blocked.length > 0 && r.blocked.every(reason => reason === "insertion_speed_limit"));
  const oracle = trial(filteringZone, "field-replay-oracle-v1");
  assert.equal(oracle.spawnTick, 1);
  assert.equal(oracle.spawnSpeed, REQUESTED_MPS);
  const today = trial(filteringZone, undefined);
  assert.equal(today.spawnSpeed, 4);
  assert.equal(today.binding, "filter_speed");
});

test("I2 enters at the queued speed after waiting", () => {
  const r = trial(clearsAfterWait, "demand-speed-adaptive-v1");
  assert.ok(r.spawnTick > 2);
  assert.ok(r.spawnSpeed > 0 && r.spawnSpeed <= REQUESTED_MPS);
  assert.equal(r.blocked[0], "insertion_leader_speed", "I1's rule at the request tick");
  assert.equal(r.binding, r.spawnSpeed < REQUESTED_MPS ? "adaptive_queued" : "none");
  // I2 follows I1 at the request tick: a free road admits on time at the requested speed.
  assert.equal(spawnSpeed(freeRoad, "demand-speed-adaptive-v1"), REQUESTED_MPS);
});

test("I4 checks only the footprint", () => {
  assert.equal(spawnSpeed(closeStoppedLeaderNoOverlap, "field-replay-oracle-v1"), REQUESTED_MPS);
  assert.equal(trial(closeStoppedLeaderNoOverlap, "field-replay-oracle-v1").spawnTick, 2);
  const r = trial(permanentlyBlocked, "field-replay-oracle-v1");
  assert.equal(r.spawnTick, null);
  assert.equal(r.blocked.at(-1), "entry_footprint_space");
});

test("a zero-speed request is admitted at 0 m/s, not refused", () => {
  for (const mode of ["demand-speed-v1", "demand-speed-adaptive-v1", "field-replay-oracle-v1"]) {
    const r = trial(freeRoadZeroSpeed, mode);
    assert.notEqual(r.spawnTick, null, mode);
    assert.equal(r.spawnSpeed, 0, mode);
  }
  // Behind a close stopped leader too: a zero speed never fails a speed check (MSLane.cpp:824).
  const zeroBehind = structuredClone(closeStoppedLeader);
  zeroBehind.arrivals[1].entry_speed_mps = 0;
  assert.equal(trial(zeroBehind, "demand-speed-v1").spawnTick, 2);
});

test("a never-admitted request is pending at the end and the run ends", () => {
  for (const mode of ["demand-speed-v1", "demand-speed-adaptive-v1", "field-replay-oracle-v1"]) {
    const r = trial(permanentlyBlocked, mode);
    assert.equal(r.done, true, mode);
    assert.equal(r.pendingAtEnd, 1, mode);
    assert.equal(r.spawnTick, null, mode);
  }
});

// A stream of requests behind a slow leader exercises waits, delayed entries and on-time entries in every mode.
const stream = road([car("leader", 1, 30, 2, 2), ...Array.from({ length: 8 }, (_, i) => car(`c${i}`, 2 + 6 * i, 5, REQUESTED_MPS))],
  { durationTicks: 300 });

function fixtureCode(mode) {
  return `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { longitudinalBackend } from ${JSON.stringify(kernelModule)};
const scenario = ${JSON.stringify(withLoop(stream, settings(mode)))};
const rows = [];
const blocked = [];
const world = new CorridorWorld({ onAdmission: row => rows.push(row), onAdmissionBlocked: row => blocked.push(row) });
const hash = createHash("sha256");
hash.update(JSON.stringify(world.reset(scenario)));
let frame;
do {
  frame = world.step();
  hash.update(JSON.stringify(frame));
} while (!frame.done);
console.log(JSON.stringify({ backend: longitudinalBackend, digest: hash.digest("hex"), rows, blocked }));`;
}

function runFixture(withAddon, mode) {
  const env = { ...process.env };
  if (withAddon) env.JUNCTION_NATIVE_CORE = withAddon;
  else delete env.JUNCTION_NATIVE_CORE;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", fixtureCode(mode)], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

test("C++ and JS frames match for every admission mode", { skip: !addon && "Set JUNCTION_NATIVE_CORE to the built addon" }, () => {
  const digests = new Set();
  for (const mode of ["demand-speed-v1", "demand-speed-adaptive-v1", "field-replay-oracle-v1"]) {
    const js = runFixture(undefined, mode), cpp = runFixture(addon, mode);
    assert.equal(js.backend, "javascript");
    assert.equal(cpp.backend, "cpp");
    assert.equal(cpp.digest, js.digest, mode);
    assert.deepEqual(cpp.rows, js.rows, mode);
    assert.deepEqual(cpp.blocked, js.blocked, mode);
    assert.ok(js.blocked.length > 0, `${mode}: the stream waits at least once`);
    digests.add(js.digest);
  }
  assert.equal(digests.size, 3, "the three modes produce different runs");
});
