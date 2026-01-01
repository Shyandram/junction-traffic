import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { cannotStopEvents, OVERRUN_TYPES, physicalOverruns } from "./corridor-overrun.mjs";
const cannotStopTypes = new Set(OVERRUN_TYPES);

const worldModule = new URL("./corridor-world.mjs", import.meta.url).href;
const fixtureModule = new URL("./corridor-stop-compliance-demo.mjs", import.meta.url).href;
const kernelModule = new URL("./corridor-longitudinal.mjs", import.meta.url).href;
const vehicleModule = new URL("../physics/vehicle.js", import.meta.url).href;
const nativeModule = new URL("../physics/native-core.js", import.meta.url).href;
const addon = process.env.JUNCTION_NATIVE_CORE;
const countRoadBatches = `
import { nativeCore } from ${JSON.stringify(nativeModule)};
let roadBatches = 0;
if (nativeCore?.advanceCenteredRoadBatch) {
  const advanceBatch = nativeCore.advanceCenteredRoadBatch;
  nativeCore.advanceCenteredRoadBatch = (...args) => {
    roadBatches++;
    return advanceBatch(...args);
  };
}
`;
const fixture = `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { createStopComplianceScenario } from ${JSON.stringify(fixtureModule)};
import { longitudinalBackend } from ${JSON.stringify(kernelModule)};
${countRoadBatches}
const world = new CorridorWorld();
const trace = createHash("sha256");
trace.update(JSON.stringify(world.reset(createStopComplianceScenario("all-way-mixed"))));
let frame;
let frames = 1;
let violations = 0;
do {
  frame = world.step();
  trace.update(JSON.stringify(frame));
  violations += frame.events.filter(event => event.type === "stop_sign_violation").length;
  frames++;
} while (!frame.done);
const stopBatches = roadBatches;
const leaderScene = {
  manifest: { schema_version: "0.1", scenario_id: "native-leader-brake", site_id: "synthetic",
    coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 100,
    closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", leader_headway_s: 0.55 } },
  map: { topology_version: "connected-3d-v1", lanes: [{ id: "road", centerline_m: [[0, 0, 0], [200, 0, 0]],
    allowed_types: ["car", "motorcycle"], successors: [] }], movements: [], signal_groups: [], stop_lines: [] },
  arrivals: [
    { id: "leader", type: "car", tick: 1, start_lane_id: "road", end_lane_id: "road", desired_mps: 8,
      entry_front_s_m: 21, entry_speed_mps: 8 },
    { id: "follower", type: "motorcycle", tick: 3, start_lane_id: "road", end_lane_id: "road", desired_mps: 16,
      entry_front_s_m: 4, entry_speed_mps: 12 },
  ],
};
world.reset(leaderScene);
const following = [];
do {
  frame = world.step();
  const leader = frame.observation.agents.find(agent => agent.id === "leader");
  const follower = frame.observation.agents.find(agent => agent.id === "follower");
  if (leader && follower) following.push({
    gap: leader.s_m - follower.s_m - (leader.length_m + follower.length_m) / 2,
    station: follower.s_m, speed: follower.velocity_mps[0], wait: follower.wait_reason,
  });
} while (!frame.done);
console.log(JSON.stringify({ backend: longitudinalBackend, frames, violations, digest: trace.digest("hex"), following, stopBatches,
  followingBatches: roadBatches - stopBatches,
  nativeAdvance: typeof nativeCore?.advanceLongitudinalVehicle === "function",
  nativeAllWay: typeof nativeCore?.selectAllWayHeads === "function" }));`;

function runFixture(addon, code = fixture) {
  const env = { ...process.env };
  if (addon) env.JUNCTION_NATIVE_CORE = addon;
  else delete env.JUNCTION_NATIVE_CORE;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", code], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

test("the C++ kernel matches mixed four-way STOP and a motorcycle following a slower leader", {
  skip: !addon && "Set JUNCTION_NATIVE_CORE to the built addon",
}, t => {
  const { backend: jsBackend, following: jsFollowing, nativeAdvance: jsAdvance, nativeAllWay: jsAllWay,
    stopBatches: jsStopBatches, followingBatches: jsBatches, ...reference } = runFixture();
  const { backend: cppBackend, following: cppFollowing, nativeAdvance: cppAdvance, nativeAllWay: cppAllWay,
    stopBatches: cppStopBatches, followingBatches: cppBatches, ...native } = runFixture(addon);
  assert.equal(jsBackend, "javascript");
  assert.equal(cppBackend, "cpp");
  assert.equal(jsAdvance, false);
  assert.equal(cppAdvance, true);
  assert.equal(jsAllWay, false);
  assert.equal(cppAllWay, true);
  assert.equal(jsBatches, 0);
  assert.equal(jsStopBatches, 0);
  assert.equal(cppBatches, 99);
  assert(cppStopBatches > 0);
  assert.equal(native.frames, 501);
  assert.equal(native.violations, 2);
  assert.deepEqual(native, reference);
  assert.equal(jsFollowing.length, 98);
  assert.equal(cppFollowing.length, jsFollowing.length);
  assert(jsFollowing.at(-1).gap < jsFollowing[0].gap);
  assert(Math.abs(jsFollowing.at(-1).speed - 8) < 0.3);
  for (const [index, row] of cppFollowing.entries()) {
    const base = jsFollowing[index];
    assert(row.gap >= 0.7 - 1e-8);
    assert.equal(row.wait, base.wait);
    for (const key of ["gap", "station", "speed"]) assert(Math.abs(row[key] - base[key]) < 1e-9, `${index} ${key}`);
  }
  t.diagnostic(`501 matching frames, SHA-256 ${native.digest}`);
});

test("native batches advance centered cars while motorcycles filter on the same lane", { skip: !addon }, () => {
  const scene = new URL("./corridor-filtering-experiment.mjs", import.meta.url).href;
  const code = `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { createFilteringScenario } from ${JSON.stringify(scene)};
${countRoadBatches}
let indexedFilterCalls = 0;
let copiedFilterCalls = 0;
if (nativeCore) {
  const choose = nativeCore.chooseMotorcycleFiltering;
  nativeCore.chooseMotorcycleFiltering = (...args) => {
    if (ArrayBuffer.isView(args[0])) copiedFilterCalls++;
    else indexedFilterCalls++;
    return choose(...args);
  };
}
const world = new CorridorWorld();
const trace = createHash("sha256");
trace.update(JSON.stringify(world.reset(createFilteringScenario())));
let frame, passes = 0, sharedBatches = 0, frames = 1;
do {
  const before = roadBatches;
  frame = world.step();
  frames++;
  trace.update(JSON.stringify(frame));
  passes += frame.events.filter(event => event.type === "filter_pass").length;
  const agents = frame.observation.agents;
  if (roadBatches > before && agents.some(agent => agent.id === "slow-car" && agent.lane_id === "street") &&
      agents.some(agent => agent.lane_id === "street" && Math.abs(agent.lateral_offset_m) > 0.5)) sharedBatches++;
} while (!frame.done);
console.log(JSON.stringify({ digest: trace.digest("hex"), frames, passes, sharedBatches, indexedFilterCalls, copiedFilterCalls }));
`;
  const { sharedBatches: referenceBatches, indexedFilterCalls: referenceCalls, copiedFilterCalls: referenceCopies,
    ...reference } = runFixture(undefined, code);
  const { sharedBatches, indexedFilterCalls, copiedFilterCalls, ...native } = runFixture(addon, code);
  assert.equal(referenceBatches, 0);
  assert.equal(referenceCalls + referenceCopies, 0);
  assert(sharedBatches > 0, "the car should use native batched stepping while sharing the filtering lane");
  assert(indexedFilterCalls > 0, "the motorcycle should read the native road occupancy index");
  assert.equal(copiedFilterCalls, 0);
  assert(reference.passes > 0);
  assert.equal(native.frames, 1101);
  assert.deepEqual(native, reference);
});

test("native road batches publish a leading sweep and taper reservation before the next vehicle's clearance query", { skip: !addon }, async () => {
  const { nativeCore } = await import("../physics/native-core.js");
  // Geometry: segment, route start/end, first lead metadata row, count and optional lateral clearance.
  // ABI 3: and the visible limit (+Infinity: every row).
  const geometry = new Float64Array([0, 0, 10, 0, 0, NaN, Infinity, 1, 10, 30, 0, 0, NaN, Infinity,
    2, 0, 10, 0, 0, NaN, Infinity, 1, 10, 30, 0, 0, NaN, Infinity]);
  function advance(taper) {
    const road = nativeCore.createRoadOccupancyIndex();
    nativeCore.reserveRoadIntervals(road, new Float64Array([
      0, 1, 6.75, 9.75, NaN, NaN, 0, 1, 2, 2, 2, 7, 10, NaN, NaN, 0, 1, 2,
    ]));
    // The first connector starts at 13, outside the first driver's 2.625 m braking horizon.
    const reservations = new Float64Array(taper ? [9.8, 18, 13, 0, 0] : []);
    const conflicts = new Float64Array(taper ? [0, Infinity] : []);
    // Jobs: part range, owner, position, half-length, gap, speed, free speed, braking, preferred braking, headway,
    // position limit, receiving key, fixed gate gap, gates, reservations, length with gap, paths, merges, pacing, width, car flag, failure stop, start hold, rest snap (0 disables it), and the Task 7 columns: mode (0 legacy), contact room and ahead reserve; ABI 3: member.
    const jobs = new Float64Array([
      0, 2, 1, 8.25, 1.5, 0.2, 2, 3, 4, 4, 0, 30, -1, Infinity, 0, 0, 0, Number(taper), 3.2, 0, 0, 0, 0, Infinity, 0.9, 1, Infinity, 0, 0, 0, Infinity, 0, 0,
      2, 2, 2, 8.5, 1.5, 0.2, 2, 2, 4, 4, 0, 30, -1, Infinity, 0, 1, 0, 0, 3.2, 0, 0, 0, 0, Infinity, 0.9, 1, Infinity, 0, 0, 0, Infinity, 0, 0,
    ]);
    const output = new Float64Array(34), sweeps = new Float64Array(12); // 2 jobs x the 17-column result row
    const gates = new Float64Array([10, 10, 10, 1, 1, 0, Number(taper), -1, 0, 0]);
    nativeCore.advanceCenteredRoadBatch(road, geometry, jobs, new Float64Array(0), new Float64Array(0), gates,
      new Float64Array(0), conflicts, reservations, new Float64Array(0), new Float64Array(0),
      new Float64Array(0), new Float64Array(0), 0.5, 1e-8, output, sweeps);
    return { output, sweeps };
  }
  const { output, sweeps } = advance(false);
  assert.deepEqual([...output.subarray(0, 2)], [3, 9.75]);
  assert.deepEqual([...output.subarray(17, 21)], [0, 8.5, 0, 0]);
  assert.deepEqual([...output.subarray(22, 24)], [1, 0]);
  assert.equal(output[26], 8);
  assert.equal(advance(true).output[26], 16);
  assert.deepEqual([...sweeps.subarray(0, 6)], [0, 6.75, 10, 1, 0, 1.25]);
});

// T2 (G27 1b Task 7): the original pins `safety_brake` and runs under "pre-g27"; its "(g27-1b)" twin runs under "off" and asserts what replaces it.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`native road batches keep wet-grip and fog limits with a newly obstructed lane${suffix}`, { skip: !addon }, () => {
  const demo = new URL("./corridor-disabled-vehicle-demo.mjs", import.meta.url).href;
  const weatherFixture = `
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { createDisabledVehicleDemoScene, demoArrival } from ${JSON.stringify(demo)};
${countRoadBatches}
const scene = createDisabledVehicleDemoScene();
scene.manifest.closed_loop.behaviour_legacy = ${JSON.stringify(legacy)};
scene.weather = { ambient: [
  { tick: 0, until_tick: 2, condition: "clear" },
  { tick: 2, until_tick: 8, condition: "fog", visibility_m: 4, grip_scale: 0.8 },
] };
const world = new CorridorWorld();
world.reset(scene);
const frames = [
  world.step({ target_tick: 1, arrivals: ["ground", "next", "deck", "slope"].map(lane => ({
    ...demoArrival(lane, lane, lane === "slope" ? 160 : 12.25), desired_mps: 11,
  })) }),
  world.step({ target_tick: 2, physics: {
    surface_patches: [{ id: "spill", kind: "oil", min_m: [10.3, -1, -0.25], max_m: [10.4, 1, 0.25], grip_scale: 0.25 }],
    objects: [{ id: "road-block", kind: "obstruction", physics_state: "settled", position_m: [14.3, 0, 0], yaw_rad: 0,
      length_m: 0.4, width_m: 0.5, height_m: 0.5 }],
  } }),
  world.step({ target_tick: 3, physics: { cleared_surface_patches: ["spill"], cleared_objects: ["road-block"] } }),
];
console.log(JSON.stringify({ frames, roadBatches }));
`;
  const reference = runFixture(undefined, weatherFixture);
  const native = runFixture(addon, weatherFixture);
  assert.equal(native.roadBatches, 2);
  assert.deepEqual(native.frames, reference.frames);
  if (legacy === "pre-g27") {
    const brake = native.frames[1].events.find(event => event.type === "safety_brake" && event.agent_id === "ground");
    assert.equal(brake?.reason, "road_object");
    assert.equal(brake.braking_limit_mps2, 1);
  } else {
    // "off": the injected block is 0.15 m of room away but its rear is reached only after the standstill gap, so braking at capability (1 m/s2 on the
    // oil patch) still stops short of contact: a gap intrusion diagnostic, no teleport, no overrun
    const events = native.frames.flatMap(frame => frame.events);
    assert.equal(events.filter(event => event.type === "safety_brake").length, 0);
    assert.equal(cannotStopEvents(events).length, 0);
    const intrusion = native.frames[1].events.find(event => event.type === "gap_intrusion" && event.agent_id === "ground");
    assert.equal(intrusion?.reason, "road_object");
    assert.ok(intrusion.planned_travel_m > intrusion.allowed_travel_m);
  }
  assert.equal(native.frames[1].boundary.exited.find(row => row.id === "slope")?.lane_id, "slope");
  const { next, deck } = native.frames[2].applied_actions;
  assert.equal(next.speed_mps, deck.speed_mps);
  assert(Math.abs(next.acceleration_mps2 + 3.2) < 1e-9);
});

test("native path occupancy blocks the second mover even without an advance preference", { skip: !addon }, async () => {
  const { nativeCore } = await import("../physics/native-core.js");
  const road = nativeCore.createRoadOccupancyIndex();
  const geometry = new Float64Array([0, 0, 30, 0, 0, NaN, Infinity, 1, 0, 30, 0, 0, NaN, Infinity]); // ABI 3: VisibleLimit +Infinity
  const jobs = new Float64Array([ // ABI 3: Member 0
    0, 1, 1, 9.5, 1.5, 0.2, 2, 2, 4, 4, 0, 30, -1, Infinity, 0, 0, 0, 0, 3.2, 0, 1, 0, 0, Infinity, 0.9, 1, Infinity, 0, 0, 0, Infinity, 0, 0,
    1, 1, 2, 9.5, 1.5, 0.2, 2, 2, 4, 4, 0, 30, -1, Infinity, 0, 0, 0, 0, 3.2, 1, 1, 0, 0, Infinity, 0.9, 1, Infinity, 0, 0, 0, Infinity, 0, 0,
  ]);
  // path row: key, side, start, end, blocked, rank (1b-AF: Infinity, not a contender); path state: actual side, preferred side, owner rank (-1: none), owner overran
  const paths = new Float64Array([0, 0, 10, 11, 0, Infinity, 0, 1, 10, 11, 0, Infinity]);
  const states = new Float64Array([-1, -1, -1, 0]);
  const output = new Float64Array(34), sweeps = new Float64Array(6); // 2 jobs x the 17-column result row
  const empty = new Float64Array(0);
  nativeCore.advanceCenteredRoadBatch(road, geometry, jobs, empty, new Float64Array(0), empty, empty, empty, empty,
    paths, states, empty, new Float64Array(0), 0.5, 1e-8, output, sweeps);
  assert.equal(output[1], 10.5);
  assert(output[18] <= 10);
  assert.equal(output[26], 32);
  assert.deepEqual([...states], [0, -1, -1, 0]);
});

// G27 1b C-MZ1 MZ-6, ABI 3 (spec section 8): a component member reads only the rows below the boundary's count (visible_limit, VisibleLimit), and the step-start copies of
// the batch arrays another job may write first (Member). Test fixtures, not model values.
test("ABI 3: a member query searches only the rows below its visible limit, in the route query and in the batch", { skip: !addon }, async () => {
  const { nativeCore } = await import("../physics/native-core.js");
  const { LONGITUDINAL_ABI } = await import("./corridor-longitudinal.mjs");
  assert.equal(LONGITUDINAL_ABI, 3);
  assert.equal(nativeCore.longitudinalAdvanceAbi, 3);
  assert.equal(nativeCore.centeredRoadJobStride, 33);
  const road = nativeCore.createRoadOccupancyIndex();
  // segment 0: row 0 (owner 1) from 20 m, row 1 (owner 2, appended later, nearer) from 12 m; interval rows: segment, owner, from, until, lateral min/max, curve, car, speed
  nativeCore.reserveRoadIntervals(road, new Float64Array([0, 1, 20, 25, NaN, NaN, 0, 1, 0, 0, 2, 12, 16, NaN, NaN, 0, 1, 0]));
  // section row: segment, offset, lateral min/max, clearance, curve, visible limit
  const query = limit => nativeCore.nearestRoadRoute(road, new Float64Array([0, 0, NaN, NaN, 0, 0, limit]), 1, new Float64Array(0), 9, 5, 1, 1e-8);
  assert.deepEqual([query(Infinity).intervalIndex, query(Infinity).room], [1, 6]);
  assert.deepEqual([query(2).intervalIndex, query(2).room], [1, 6]);
  assert.deepEqual([query(1).intervalIndex, query(1).room], [0, 14]);
  assert.equal(query(0).intervalIndex, -1);
  const batch = limit => {
    // one job at 0 m (front 1.5 m), 10 m/s: both rows are inside its horizon; the part's VisibleLimit decides which it sees
    const geometry = new Float64Array([0, 0, 100, 0, 0, NaN, limit]);
    const jobs = new Float64Array([0, 1, 9, 0, 1.5, 0.2, 10, 10, 4, 4, 0, 100, -1, Infinity, 0, 0, 0, 0, 3.2, 0, 0, 0, 0, Infinity, 0.9, 1, Infinity, 0, 0, 0, Infinity, 0,
      Number(limit !== Infinity)]);
    const output = new Float64Array(17), sweeps = new Float64Array(3), empty = new Float64Array(0);
    nativeCore.advanceCenteredRoadBatch(road, geometry, jobs, empty, new Float64Array(0), empty, empty, empty, empty, empty, new Float64Array(0), empty,
      new Float64Array(0), 0.5, 1e-8, output, sweeps);
    return [output[5], output[6]]; // leader part and leader index
  };
  assert.deepEqual(batch(Infinity), [0, 1]);
  assert.deepEqual(batch(1), [0, 0], "the member does not see the row appended after the boundary");
  assert.throws(() => batch(NaN), /visible limit/);
  assert.throws(() => batch(1.5), /visible limit/);
});

test("ABI 3: a member job reads the step-start receiving slots, not the slot an earlier job of the batch used", { skip: !addon }, async () => {
  const { nativeCore } = await import("../physics/native-core.js");
  const BOUNDARY_HOLD = 1, BOUNDARY_EXIT = 2;
  const run = member => {
    const road = nativeCore.createRoadOccupancyIndex();
    const geometry = new Float64Array([0, 0, 30, 0, 0, NaN, Infinity, 1, 0, 30, 0, 0, NaN, Infinity]);
    // job 0 leaves through the boundary (front 29.5 m, 2 m/s) and uses the one slot; job 1 (centre 20 m) shares receiving key 0
    const job = (part, owner, position, isMember) => [part, 1, owner, position, 1.5, 0.2, 2, 2, 4, 4, 0, 30, 0, Infinity, 0, 0, 0, 0, 3.2, 0, 0, 0, 0, Infinity, 0.9, 1,
      Infinity, 0, 0, 1, Infinity, 0, isMember];
    const jobs = new Float64Array([...job(0, 1, 28, 0), ...job(1, 2, 20, member)]);
    const receiving = new Float64Array([1]), output = new Float64Array(34), sweeps = new Float64Array(6), empty = new Float64Array(0);
    nativeCore.advanceCenteredRoadBatch(road, geometry, jobs, empty, receiving, empty, empty, empty, empty, empty, new Float64Array(0), empty,
      new Float64Array(0), 0.5, 1e-8, output, sweeps);
    return { first: output[9] & BOUNDARY_EXIT, second: output[17 + 9] & BOUNDARY_HOLD, slots: receiving[0] };
  };
  assert.deepEqual(run(0), { first: BOUNDARY_EXIT, second: BOUNDARY_HOLD, slots: 0 }, "an outside job reads the live slot count");
  assert.deepEqual(run(1), { first: BOUNDARY_EXIT, second: 0, slots: 0 }, "a member reads the step-start count");
});

for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`native road batches conserve receiving slots across shared, independent and unassigned outlets${suffix}`, { skip: !addon }, () => {
  const demo = new URL("./corridor-disabled-vehicle-demo.mjs", import.meta.url).href;
  const exchange = `
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { createDisabledVehicleDemoScene, demoArrival } from ${JSON.stringify(demo)};
${countRoadBatches}
const world = new CorridorWorld();
const scene = createDisabledVehicleDemoScene();
scene.manifest.closed_loop.behaviour_legacy = ${JSON.stringify(legacy)};
world.reset(scene);
const frames = [
  world.step({ target_tick: 1, arrivals: ["ground", "next", "deck", "slope"].map(lane =>
    demoArrival(lane, lane, lane === "slope" ? 160.4 : 159.95)) }),
  world.step({ target_tick: 2, receiving_groups: [
    { id: "shared", slots: 1, agent_ids: ["ground", "next"] },
    { id: "independent", slots: 1, agent_ids: ["deck"] },
  ] }),
  world.step({ target_tick: 3, receiving_slots: 1 }),
  world.step({ target_tick: 4, receiving_groups: [] }),
  world.step({ target_tick: 5, receiving_slots: 1 }),
];
console.log(JSON.stringify({ frames, roadBatches }));
`;
  const reference = runFixture(undefined, exchange);
  const native = runFixture(addon, exchange);
  assert.equal(native.roadBatches, 4);
  assert.deepEqual(native.frames, reference.frames);
  assert.deepEqual(native.frames.map(frame => frame.boundary.exited.map(row => row.id)),
    [[], ["ground", "deck"], ["next"], [], ["slope"]]);
  if (legacy === "pre-g27") {
    assert.deepEqual(native.frames[1].events.filter(event => event.type === "safety_brake").map(event => [event.agent_id, event.reason]),
      [["next", "boundary_queue"], ["slope", "boundary_queue"]]);
  } else {
    // "off": the same two vehicles (admitted at 8 m/s within 0.05 m of the route end, an admission at speed) cannot stop before the end of the world:
    // one boundary_overrun each, physical, exogenous (a first tick has no previous tick, census table 4), and a collision
    const events = native.frames[1].events;
    assert.equal(events.filter(event => event.type === "safety_brake").length, 0);
    const overruns = events.filter(event => event.type === "boundary_overrun");
    assert.deepEqual(overruns.map(event => [event.agent_id, event.reason, event.onset, event.physical, event.counts_as_collision]),
      [["next", "boundary_queue", "exogenous", true, true], ["slope", "boundary_queue", "exogenous", true, true]]);
    assert.equal(physicalOverruns(native.frames.flatMap(frame => frame.events), "model"), 0);
    assert.equal(physicalOverruns(native.frames.flatMap(frame => frame.events), "exogenous"), 2);
  }
});

test("native road batches brake failed vehicles and preserve the follower's route outcome", { skip: !addon }, () => {
  const demo = new URL("./corridor-shoulder-reentry.mjs", import.meta.url).href;
  const fixture = `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { createShoulderReentryScenario } from ${JSON.stringify(demo)};
${countRoadBatches}
const results = [];
for (const refuge of [false, true]) {
  const { scenario, actions } = createShoulderReentryScenario("open", { scriptedReturn: false });
  const entry = actions[0].arrivals[0];
  entry.route_lane_ids = ["approach", "mainline", "outlet"];
  if (refuge) scenario.map.emergency_pullovers = [{ id: "refuge", entry_lane_id: "approach",
    refuge_lane_id: "shoulder", stop_front_s_m: 40 }];
  actions[19].vehicle_failures = [{ agent_id: entry.id, max_speed_mps: 8 }];
  actions[33].arrivals = [{ ...entry, id: "follower", entry_speed_mps: 12 }];
  const world = new CorridorWorld();
  const trace = createHash("sha256");
  trace.update(JSON.stringify(world.reset(scenario)));
  const exits = [], stops = [];
  let faultBatches = 0;
  for (const action of actions) {
    const before = roadBatches;
    const frame = world.step(action);
    trace.update(JSON.stringify(frame));
    if (action.target_tick === 20) faultBatches = roadBatches - before;
    exits.push(...frame.boundary.exited.map(row => row.id));
    stops.push(...frame.events.filter(event => event.type === "vehicle_failure_stop"));
  }
  results.push({ digest: trace.digest("hex"), exits, stops, faultBatches });
}
console.log(JSON.stringify(results));
`;
  const reference = runFixture(undefined, fixture);
  const native = runFixture(addon, fixture);
  for (let index = 0; index < native.length; index++) {
    const { faultBatches, ...trace } = native[index];
    assert.equal(faultBatches, 1, "the only car present at failure onset should use a native batch");
    assert.deepEqual({ ...trace, faultBatches: 0 }, reference[index]);
    assert.deepEqual(trace.exits, index ? ["follower"] : []);
    assert.equal(trace.stops.length, 1);
    const { lane_id, movement_id, position_m } = trace.stops[0];
    if (index) {
      assert.equal(lane_id, "shoulder");
      assert.equal(movement_id, undefined);
      assert.ok(position_m[0] > 110 && position_m[0] < 165);
    } else {
      assert.equal(movement_id, "mainline-through");
      assert.equal(lane_id, undefined);
      assert.ok(position_m[0] > 70 && position_m[0] < 110);
    }
  }
});

for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`native road batches retain closure braking when signal-controlled vehicles share the same step${suffix}`, { skip: !addon }, () => {
  const demo = new URL("./corridor-disabled-vehicle-demo.mjs", import.meta.url).href;
  const mixed = `
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { createDisabledVehicleDemoScene, demoArrival } from ${JSON.stringify(demo)};
${countRoadBatches}
const scene = createDisabledVehicleDemoScene();
scene.manifest.closed_loop.behaviour_legacy = ${JSON.stringify(legacy)};
const { map } = scene;
map.lanes.find(row => row.id === "ground").successors = ["tunnel"];
map.lanes.find(row => row.id === "next").successors = ["signal-exit"];
map.lanes.push({ id: "tunnel", centerline_m: [[160, 0, 0], [220, 0, 0]], width_m: 3.5, allowed_types: ["car"], successors: [] },
  { id: "signal-exit", centerline_m: [[163, 3.5, 0], [220, 3.5, 0]], width_m: 3.5, allowed_types: ["car"], successors: [] });
map.movements = [{ id: "controlled", incoming_lane_id: "next", outgoing_lane_id: "signal-exit", path_m: [[160, 3.5, 0], [163, 3.5, 0]] }];
map.stop_lines = [{ id: "stop", lane_id: "next", line_m: [[160, 2.5, 0], [160, 4.5, 0]] }];
map.signal_groups = [{ id: "phase", movement_ids: ["controlled"], stop_line_ids: ["stop"] }];
map.crosswalks = [{ id: "walk", path_m: [[161, 1.75, 0], [161, 5.25, 0]], conflict_movement_ids: ["controlled"] }];
scene.signalIntervals = [{ signal_group_id: "phase", state: "green", tick: 0, until_tick: 2, source: "test" },
  { signal_group_id: "phase", state: "red", tick: 2, until_tick: 4, source: "test" },
  { signal_group_id: "phase", state: "green", tick: 4, until_tick: 490, source: "test" },
  { signal_group_id: "phase", state: "flashing_red", tick: 490, until_tick: 501, source: "test" }];
scene.closures = [{ lane_id: "tunnel", tick: 2, until_tick: 5 }];
const world = new CorridorWorld();
world.reset(scene);
const frames = [world.step({ target_tick: 1, arrivals: [
  { ...demoArrival("ground", "ground", 158.7), end_lane_id: "tunnel" },
  { ...demoArrival("next", "next", 159.86), end_lane_id: "signal-exit" },
  demoArrival("deck", "deck", 12.25),
] }), ...Array.from({ length: 20 }, (_, index) => world.step({ target_tick: index + 2 }))];
console.log(JSON.stringify({ frames, roadBatches }));
`;
  const reference = runFixture(undefined, mixed);
  const native = runFixture(addon, mixed);
  assert.equal(native.roadBatches, 20);
  assert.deepEqual(native.frames, reference.frames);
  const hardBrakes = native.frames[2].events.filter(event => event.type === "safety_brake");
  if (legacy === "pre-g27") {
    assert.deepEqual(hardBrakes.map(event => [event.agent_id, event.reason]), [["ground", "closure"], ["next", "signal"]]);
  } else {
    // "off": the closure (a scheduled closure, a rule line) and the red line (the signal turned red one tick before the line) are crossed at
    // capability, one overrun event each. Both begin at a tick of the signal or closure, which census table 4 classes as exogenous; 7B records
    // "model" for them and 7C turns the onset on, so only the type, source and reason are asserted here.
    assert.equal(hardBrakes.length, 0);
    assert.deepEqual(native.frames[2].events.filter(event => cannotStopTypes.has(event.type)).map(event => [event.type, event.agent_id, event.source, event.reason, event.physical]),
      [["closure_overrun", "ground", "closedGate", "closure", false], ["red_overrun", "next", "closedGate", "signal", false]]);
  }
  const events = native.frames.flatMap(frame => frame.events);
  // pre-g27: the clamp holds "next" at the red line until the green at tick 4. off: it rolls through at capability (red_overrun, the signal_pass handover),
  // so the pass is recorded at the tick of the overrun.
  assert(events.some(event => event.type === "signal_pass" && event.agent_id === "next" && event.decision_tick >= (legacy === "pre-g27" ? 4 : 2)));
  assert(events.some(event => event.type === "lane_enter" && event.lane_id === "tunnel" && event.decision_tick >= 5));
});

test("native road batches run through emergency signal priority and alongside a blocked rescue bend", { skip: !addon }, () => {
  const demo = new URL("./corridor-emergency-demo.mjs", import.meta.url).href;
  const emergency = `
import { measureEmergencyCondition } from ${JSON.stringify(demo)};
${countRoadBatches}
const priority = measureEmergencyCondition("signal-priority");
const priorityBatches = roadBatches;
const bend = measureEmergencyCondition("curve-blocked");
console.log(JSON.stringify({ priority, bend, priorityBatches, bendBatches: roadBatches - priorityBatches }));
`;
  const { priority, bend, priorityBatches, bendBatches } = runFixture(addon, emergency);
  const reference = runFixture(undefined, emergency);
  assert(priorityBatches > 0 && bendBatches > 0);
  assert.deepEqual(priority, reference.priority);
  assert.deepEqual(bend, reference.bend);
  assert(priority.signal_passes.some(row => row.agent_id === "medic" && row.signal_state === "green"));
  assert.equal(bend.obstruction_cleared_tick, 130);
});

test("native queue response retains the stopped sweep and restarts after a short green", { skip: !addon }, () => {
  const demo = new URL("./corridor-emergency-demo.mjs", import.meta.url).href;
  const fixture = `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { createEmergencyDemoReplay } from ${JSON.stringify(demo)};
${countRoadBatches}
const { scenario, actions } = createEmergencyDemoReplay("red-ordinary");
const west = scenario.signalIntervals[0];
scenario.signalIntervals.splice(0, 1,
  { ...west, until_tick: 80 }, { ...west, state: "green", tick: 80, until_tick: 82 },
  { ...west, tick: 82, until_tick: 110 }, { ...west, state: "green", tick: 110 });
const lead = actions[0].arrivals[1];
actions[0].arrivals.push({ ...lead, id: "follower", response_role: undefined, entry_front_s_m: 57 });
scenario.manifest.closed_loop.queue_start_response = { mode: "signal_queue", seed: 7, distance_m: 12, by_type_s: { car: [0.3, 0.3] } };
const world = new CorridorWorld();
const hash = createHash("sha256");
hash.update(JSON.stringify(world.reset(scenario)));
const waits = [], passes = [];
for (const action of actions) {
  const frame = world.step(action);
  hash.update(JSON.stringify(frame));
  for (const event of frame.events) {
    if (event.type === "queue_start_wait") waits.push([event.agent_id, event.decision_tick]);
    if (event.type === "signal_pass") passes.push([event.agent_id, event.decision_tick]);
  }
}
console.log(JSON.stringify({ waits, passes, hash: hash.digest("hex"), roadBatches }));
`;
  const { roadBatches, ...native } = runFixture(addon, fixture);
  const { roadBatches: referenceBatches, ...reference } = runFixture(undefined, fixture);
  assert(roadBatches > referenceBatches);
  assert.deepEqual(native, reference);
  assert.deepEqual(native.waits.filter(([id]) => id === "medic"), [["medic", 80], ["medic", 110]]);
  assert(native.waits.some(([id]) => id === "follower"));
  assert.deepEqual(native.passes.filter(([id]) => id !== "crossing").map(([id]) => id), ["medic", "follower"]);
});

test("native through traffic shares crossing reservations with a staggered motorcycle waiting area", { skip: !addon }, () => {
  const demo = new URL("./corridor-waiting-area-demo.mjs", import.meta.url).href;
  const waitingArea = `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { createStaggeredWaitingAreaScenario } from ${JSON.stringify(demo)};
${countRoadBatches}
const world = new CorridorWorld();
const hash = createHash("sha256");
hash.update(JSON.stringify(world.reset(createStaggeredWaitingAreaScenario())));
let frame, clears = 0, crossings = 0;
const completed = [];
do {
  frame = world.step();
  hash.update(JSON.stringify(frame));
  for (const event of frame.events) {
    if (event.type === "box_clear") clears++;
    if (event.type === "signal_pass" && event.agent_id === "crossing-car") crossings++;
    if (event.type === "despawn") completed.push(event.agent_id);
  }
} while (!frame.done);
console.log(JSON.stringify({ hash: hash.digest("hex"), clears, crossings, completed, roadBatches }));
`;
  const { roadBatches, ...native } = runFixture(addon, waitingArea);
  const { roadBatches: referenceBatches, ...reference } = runFixture(undefined, waitingArea);
  assert(roadBatches > referenceBatches);
  assert.deepEqual(native, reference);
  assert.equal(native.clears, 4);
  assert.equal(native.crossings, 1);
  assert.deepEqual(native.completed.sort(), ["crossing-car", "m0", "m1", "m2", "m3"]);
});

test("native road batches wait for downstream room on green and report the original signal pass", { skip: !addon }, () => {
  const demo = new URL("./corridor-disabled-vehicle-demo.mjs", import.meta.url).href;
  const green = `
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { createDisabledVehicleDemoScene, demoArrival } from ${JSON.stringify(demo)};
${countRoadBatches}
const scene = createDisabledVehicleDemoScene();
const { map } = scene;
map.lanes[0].successors = ["out"];
map.lanes.push({ id: "out", centerline_m: [[163, 0, 0], [220, 0, 0]], width_m: 3.5, allowed_types: ["car"], successors: [] });
map.movements = [{ id: "through", incoming_lane_id: "ground", outgoing_lane_id: "out", path_m: [[160, 0, 0], [163, 0, 0]] }];
map.stop_lines = [{ id: "line", lane_id: "ground", line_m: [[160, -1, 0], [160, 1, 0]] }];
map.signal_groups = [{ id: "light", movement_ids: ["through"], stop_line_ids: ["line"] }];
map.roadside_stops = [{ id: "blocked-outlet", lane_id: "out", s_m: 4, type: "car", kind: "obstruction", lateral_offset_m: 0, clear_tick: 7 }];
scene.signalIntervals = [
  { signal_group_id: "light", state: "red", tick: 0, until_tick: 3, source: "test" },
  { signal_group_id: "light", state: "green", tick: 3, until_tick: 501, source: "test" },
];
const world = new CorridorWorld();
world.reset(scene);
const frames = [world.step({ target_tick: 1, arrivals: [
  { ...demoArrival("car", "ground", 159.99), end_lane_id: "out" },
] }), ...Array.from({ length: 12 }, (_, index) => world.step({ target_tick: index + 2 }))];
console.log(JSON.stringify({ frames, roadBatches }));
`;
  const reference = runFixture(undefined, green);
  const native = runFixture(addon, green);
  assert.deepEqual(native.frames, reference.frames);
  const held = native.frames[5].observation.agents.find(agent => agent.id === "car");
  assert.equal(held.wait_reason, "downstream_queue");
  assert(held.s_m + held.length_m / 2 <= 160 + 1e-8);
  const passes = native.frames.flatMap(frame => frame.events.filter(event => event.type === "signal_pass"));
  assert.equal(passes.length, 1);
  assert.equal(passes[0].stop_line_id, "line");
  assert(passes[0].tick >= 7);
  assert.equal(native.roadBatches, 12);
});

test("native signal batches honor whole-rear and geometric conflict clearance", { skip: !addon }, () => {
  const crossing = `
import { CorridorWorld } from ${JSON.stringify(worldModule)};
${countRoadBatches}
const lane = (id, a, b, successors = []) => ({ id, centerline_m: [a, b], width_m: 3.5, allowed_types: ["car"], successors });
const scene = {
  manifest: { schema_version: "0.1", scenario_id: "native-conflicting-signals", site_id: "synthetic",
    coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 55,
    closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } },
  map: { topology_version: "connected-3d-v1",
    lanes: [lane("west", [-31, 0, 0], [-3, 0, 0], ["east"]), lane("east", [13, 0, 0], [80, 0, 0]),
      lane("south", [0, -31, 0], [0, -3, 0], ["north"]), lane("north", [0, 13, 0], [0, 80, 0])],
    movements: [
      { id: "we", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-3, 0, 0], [13, 0, 0]], conflict_movement_ids: ["sn"] },
      { id: "sn", incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [[0, -3, 0], [0, 13, 0]] },
    ],
    signal_groups: [{ id: "we-green", movement_ids: ["we"], stop_line_ids: ["we-stop"] },
      { id: "sn-green", movement_ids: ["sn"], stop_line_ids: ["sn-stop"] }],
    stop_lines: [{ id: "we-stop", lane_id: "west", line_m: [[-3, -1, 0], [-3, 1, 0]] },
      { id: "sn-stop", lane_id: "south", line_m: [[-1, -3, 0], [1, -3, 0]] }],
  },
  signalIntervals: ["we-green", "sn-green"].map(signal_group_id => ({
    signal_group_id, state: "green", tick: 0, until_tick: 56, source: "test",
  })),
  arrivals: [],
};
const arrival = (id, start_lane_id, end_lane_id) => ({ id, start_lane_id, end_lane_id, type: "car",
  entry_front_s_m: 27.99, entry_speed_mps: 8, desired_mps: 8 });
function run(geometric) {
  const before = roadBatches;
  const world = new CorridorWorld();
  world.reset({ ...scene, map: { ...scene.map, geometric_movement_clearance: geometric } });
  const frames = [world.step({ target_tick: 1, arrivals: [arrival("first", "west", "east"), arrival("second", "south", "north")] }),
    ...Array.from({ length: 54 }, (_, index) => world.step({ target_tick: index + 2 }))];
  return { frames, roadBatches: roadBatches - before };
}
console.log(JSON.stringify({ whole: run(false), geometric: run(true) }));
`;
  const reference = runFixture(undefined, crossing);
  const native = runFixture(addon, crossing);
  function release(result) {
    const passes = result.frames.flatMap(frame => frame.events.filter(event => event.type === "signal_pass"));
    assert.deepEqual(passes.map(pass => [pass.agent_id, pass.stop_line_id]), [["first", "we-stop"], ["second", "sn-stop"]]);
    assert.equal(passes[0].tick, 2);
    assert(result.frames[4].observation.agents.some(agent => agent.id === "second" && agent.wait_reason === "conflict"));
    const tick = passes[1].tick;
    const first = result.frames[tick - 2].observation.agents.find(agent => agent.id === "first");
    return { tick, rear: first.position_m[0] - first.length_m / 2 };
  }
  const whole = release(native.whole), geometric = release(native.geometric);
  assert(whole.rear >= 13 - 1e-8);
  assert(geometric.rear < 13 - 1e-8 && geometric.tick < whole.tick);
  for (const mode of ["whole", "geometric"]) {
    assert.deepEqual(native[mode].frames, reference[mode].frames);
    assert.equal(native[mode].roadBatches, 54, mode);
  }
});

test("native STOP and flashing-signal batches preserve dwell, release order and approach speed", { skip: !addon }, () => {
  const demo = new URL("./corridor-all-way-demo.mjs", import.meta.url).href;
  const stop = `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { createAllWayStopDemoScenario } from ${JSON.stringify(demo)};
${countRoadBatches}
function run(scenario) {
  const before = roadBatches;
  const world = new CorridorWorld();
  const hash = createHash("sha256");
  hash.update(JSON.stringify(world.reset(scenario)));
  const fullStops = [], passes = [];
  let frame;
  do {
    frame = world.step();
    hash.update(JSON.stringify(frame));
    for (const event of frame.events) {
      if (event.type === "stop_sign_full_stop") fullStops.push(event);
      if (event.type === "stop_sign_pass" || event.type === "signal_pass") {
        passes.push({ ...event, speed: frame.applied_actions[event.agent_id].speed_mps });
      }
    }
  } while (!frame.done);
  return { frameHash: hash.digest("hex"), fullStops, passes, roadBatches: roadBatches - before };
}
const flash = createAllWayStopDemoScenario();
const phases = new Map([["north", "flashing_red"], ["south", "flashing_yellow"]]);
delete flash.map.all_way_stops;
delete flash.map.stop_controls;
flash.map.stop_lines = flash.map.stop_lines.filter(({ id }) => phases.has(id.split(":")[0]));
flash.arrivals = flash.arrivals.filter(({ start_lane_id }) => phases.has(start_lane_id.split(":")[0]));
flash.map.signal_groups = [...phases].map(([id]) => ({ id, movement_ids: [id + ":through"], stop_line_ids: [id + ":line"],
  flashing_yellow_speed_mps: 5 }));
flash.signalIntervals = [...phases].map(([signal_group_id, state]) => ({ signal_group_id, state, tick: 0, until_tick: 241, source: "test" }));
console.log(JSON.stringify({ signed: run(createAllWayStopDemoScenario()), flash: run(flash) }));
`;
  const reference = runFixture(undefined, stop);
  const native = runFixture(addon, stop);
  for (const mode of ["signed", "flash"]) {
    const { roadBatches, ...result } = native[mode];
    const { roadBatches: referenceBatches, ...expected } = reference[mode];
    assert.deepEqual(result, expected);
    assert.equal(referenceBatches, 0);
    assert(roadBatches > 0);
  }
  assert.equal(native.signed.fullStops.length, 4);
  assert.equal(native.signed.passes.length, 4);
  for (const pass of native.signed.passes) {
    const full = native.signed.fullStops.find(row => row.agent_id === pass.agent_id);
    assert(full.tick < pass.tick);
    assert.equal(full.stopped_ticks, 4);
    assert.equal(pass.all_way_stop_id, "intersection-stop");
  }
  assert.equal(native.flash.fullStops.length, 1);
  const red = native.flash.passes.find(row => row.type === "signal_pass" && row.signal_state === "flashing_red");
  const yellow = native.flash.passes.find(row => row.type === "signal_pass" && row.signal_state === "flashing_yellow");
  assert(native.flash.fullStops[0].tick < red?.tick);
  assert(yellow?.speed <= 5 + 1e-8);
});

test("native right turns on red keep the full stop and yield to vehicles and pedestrians", { skip: !addon }, () => {
  const demo = new URL("./corridor-right-turn-on-red-demo.mjs", import.meta.url).href;
  const turn = `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { createRightTurnOnRedScenario } from ${JSON.stringify(demo)};
${countRoadBatches}
function run(withPriority, withWalk = false) {
  const scene = createRightTurnOnRedScenario("california-circular");
  if (!withWalk) {
    scene.map.crosswalks = [];
    scene.pedestrians = [];
    scene.map.signal_groups = scene.map.signal_groups.filter(row => row.id !== "walk-signal");
    scene.signalIntervals = scene.signalIntervals.filter(row => row.signal_group_id !== "walk-signal");
  }
  const turnId = withWalk ? "turn-pedestrian" : "turn-priority-car";
  scene.arrivals = scene.arrivals.filter(({ id }) => id === turnId || withPriority && id === "priority-car");
  const world = new CorridorWorld();
  const hash = createHash("sha256");
  const before = roadBatches, turns = [];
  let pedestrianWaits = 0;
  hash.update(JSON.stringify(world.reset(scene)));
  for (let index = 0; index < (withWalk ? 220 : 120); index++) {
    const frame = world.step();
    hash.update(JSON.stringify(frame));
    turns.push(...frame.events.filter(event => event.agent_id === turnId &&
      ["right_turn_on_red_full_stop", "yield_wait", "signal_pass"].includes(event.type)));
    if (frame.observation.agents.some(agent => agent.id === turnId && agent.wait_reason === "pedestrian_crossing")) pedestrianWaits++;
  }
  return { hash: hash.digest("hex"), turns, pedestrianWaits, batches: roadBatches - before };
}
console.log(JSON.stringify({ clear: run(false), priority: run(true), pedestrian: run(false, true) }));
`;
  const reference = runFixture(undefined, turn), native = runFixture(addon, turn);
  for (const mode of ["clear", "priority", "pedestrian"]) {
    const { batches, ...result } = native[mode];
    const { batches: referenceBatches, ...expected } = reference[mode];
    assert.deepEqual(result, expected);
    assert.equal(referenceBatches, 0);
    assert(batches > 0);
    const stop = result.turns.find(event => event.type === "right_turn_on_red_full_stop");
    const pass = result.turns.find(event => event.type === "signal_pass");
    assert(stop?.tick < pass?.tick);
    assert.equal(pass.entry_source, "right_turn_on_red");
  }
  assert(native.priority.turns.some(event => event.type === "yield_wait" && event.priority_agent_id === "priority-car"));
  assert(native.pedestrian.pedestrianWaits > 0);
});

test("native signal entry preserves red behavior and yellow continuation after live clearance checks", { skip: !addon }, () => {
  const demo = new URL("./corridor-red-vehicle-demo.mjs", import.meta.url).href;
  const fixture = `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { createRedVehicleScenario } from ${JSON.stringify(demo)};
${countRoadBatches}
function run(yellow) {
  const scene = createRedVehicleScenario("compliant");
  const model = scene.manifest.closed_loop;
  if (yellow) {
    model.yellow_commitment = { reaction_s: 1, comfortable_deceleration_mps2: 3, max_red_carry_s: 1 };
    scene.arrivals = [{ ...scene.arrivals[0], tick: 20, entry_front_s_m: 49, entry_speed_mps: 5 }];
    scene.signalIntervals = [["green", 0, 21], ["yellow", 21, 31], ["red", 31, 100], ["green", 100, 601]]
      .map(([state, tick, until_tick]) => ({ signal_group_id: "major-signal", state, tick, until_tick, source: "synthetic" }));
  } else {
    model.red_entry_behavior = { seed: 42, min_red_s: 3, clear_s: 0.5, approach_m: 12, willingness_by_type: { motorcycle: 1 } };
  }
  const before = roadBatches;
  const world = new CorridorWorld();
  const hash = createHash("sha256");
  hash.update(JSON.stringify(world.reset(scene)));
  let frame;
  const entries = [];
  do {
    frame = world.step();
    hash.update(JSON.stringify(frame));
    for (const row of frame.events) {
      if (row.type === "vehicle_signal_violation") entries.push([row.agent_id, row.red_entry_source, row.tick]);
    }
  } while (!frame.done);
  return { entries, hash: hash.digest("hex"), batches: roadBatches - before };
}
console.log(JSON.stringify({ behavior: run(false), yellow_commitment: run(true) }));
`;
  const native = runFixture(addon, fixture), reference = runFixture(undefined, fixture);
  for (const mode of ["behavior", "yellow_commitment"]) {
    const { batches, ...result } = native[mode];
    const { batches: referenceBatches, ...expected } = reference[mode];
    assert(batches > referenceBatches);
    assert.deepEqual(result, expected);
    assert.deepEqual(result.entries.map(([actor, source]) => [actor, source]), [["motorcycle", mode]]);
  }
});

test("native occupancy projects across route seams and preserves lateral clearance and leader order", {
  skip: !addon && "Set JUNCTION_NATIVE_CORE to the built addon",
}, async () => {
  const { appendRoadOccupancy, beginRoadOccupancy, createNativeRoadOccupancy, nativeRoadClearance, projectNativeOccupancy,
    projectNativeOccupancyBatch, nativeRoadAdmissionBlocked } = await import("./corridor-native-occupancy.mjs");
  const route = { parts: [
    { segment: { location: { lane_id: "entry" } }, offset: 0, end: 30 },
    { segment: { location: { movement_id: "turn" } }, offset: 30, end: 35 },
    { segment: { location: { lane_id: "exit" } }, offset: 35, end: 75 },
  ] };
  const filtering = new Map([["entry", { extent: () => ({ radius: 3, lateral: 1.25 }) }], ["exit", {}]]);
  const agent = { route, offset_m: -0.25, position: 29.25, profile: { length: 4, width: 2 } };
  const projected = [];
  projectNativeOccupancy(agent, 28.5, 37, filtering, 1.25, false, (segment, ...bounds) => {
    projected.push([segment.location, ...bounds]);
  });
  assert.deepEqual(projected, [
    [{ lane_id: "entry" }, 27.5, 30, 2, -1.5, 2.5, 29.25],
    [{ movement_id: "turn" }, 0, 5, 0, undefined, undefined, undefined],
    [{ lane_id: "exit" }, 0, 2, 1, -1.25, 2.25, undefined],
  ]);
  const pending = { ...agent, position: undefined };
  const admission = [];
  projectNativeOccupancy(pending, 28.5, 30, filtering, 1.25, false, (segment, ...bounds) => admission.push(bounds));
  assert.deepEqual(admission, [[27.5, 30, 2, -1.5, 2.5, undefined]]);
  const index = createNativeRoadOccupancy();
  const segment = route.parts[0].segment;
  const intervals = [{ id: "self", from: 1, until: 6 }, { id: "behind", from: 2, until: 3 },
    { id: "apart", from: 7, until: 11, min_lateral_m: 1, max_lateral_m: 2, curveEnvelope: true },
    { id: "first", from: 10, until: 13 }, { id: "second", from: 10, until: 15 }];
  const lateral = { segment, min: -1, max: 0.75, clearance: 0.25, curve: true };
  const step = beginRoadOccupancy(new Map([[segment, intervals]]), index);
  const reserve = projectNativeOccupancyBatch(step, [
    { order: 0, agent, start: 28.5, end: 37, nextOffset: 1.25, unbounded: false },
    { order: 1, agent, start: 30, end: 36.5, nextOffset: 1.25, unbounded: true },
  ], filtering);
  const batched = [];
  reserve(0, (owner, section, ...bounds) => batched.push([section.location, ...bounds]));
  assert.deepEqual(batched, projected);
  reserve(1, (owner, section, ...bounds) => batched.push([section.location, ...bounds]));
  assert.deepEqual(batched.slice(3), [
    [{ movement_id: "turn" }, 0, 5, 0, undefined, undefined, undefined],
    [{ lane_id: "exit" }, 0, 1.5, 0, undefined, undefined, undefined],
  ]);
  const scan = (occupancy = step) => nativeRoadClearance(occupancy, route, "self", 4, 40, 1.7, 1e-8, lateral).leader;
  assert.equal(scan()?.id, "first");
  assert.equal(nativeRoadAdmissionBlocked(step, route, 8, 8.2, 1.7, 1e-8, lateral), false);
  appendRoadOccupancy(step, segment, { id: "swept-new", from: 6, until: 12, min_lateral_m: 1, max_lateral_m: 2 });
  assert.equal(scan()?.id, "swept-new");
  assert.equal(nativeRoadAdmissionBlocked(step, route, 8, 8.2, 1.7, 1e-8, lateral), true);
  const next = beginRoadOccupancy(new Map([[segment, intervals]]), index);
  assert.equal(scan(next)?.id, "first");
  appendRoadOccupancy(next, route.parts[1].segment, { id: "credited", from: 0, until: 2 });
  appendRoadOccupancy(next, route.parts[2].segment, { id: "outgoing", from: 0, until: 5 });
  const seam = nativeRoadClearance(next, route, "self", 30, 15, 0, 1e-8, undefined, new Set(["credited"]));
  assert.equal(seam.leader?.id, "outgoing");
  assert.equal(seam.room, 5);
});

// A4 (C-MZ1 integration round 2): the body contact room. JS forms the distance to the leader's rear directly (offset + from - front); the C++ search formed it
// as (that - gap) + gap, which rounds differently, so restore-committed's contact plays reported contact_room_m 0.16000000000000014 (JS) and
// 0.15999999999999992 (native). The search now returns its own distance (raw) and the batch's contact room is raw + travel.
test("A4: the native road search returns the leader distance as JS forms it, not room + gap", { skip: !addon && "Set JUNCTION_NATIVE_CORE to the built addon" }, async () => {
  const { beginRoadOccupancy, createNativeRoadOccupancy, nativeRoadClearance } = await import("./corridor-native-occupancy.mjs");
  const segment = { location: { lane_id: "road" } };
  const route = { parts: [{ segment, offset: 0, end: 100 }] };
  const step = beginRoadOccupancy(new Map([[segment, [{ id: "leader", from: 10, until: 14.63 }]]]), createNativeRoadOccupancy());
  const gap = 1.7, front = 10.36, raw = 10 - front;
  assert.notEqual((raw - gap) + gap, raw, "a case where subtracting and re-adding the gap rounds differently");
  const found = nativeRoadClearance(step, route, "self", front, 40, gap, 1e-8);
  assert.equal(found.leader?.id, "leader");
  assert.ok(Object.is(found.raw, raw), `raw ${found.raw} vs ${raw}`);
  assert.equal(found.room, 0, "the room is clamped at 0 as before");
});

test("A4: restore-committed's contact plays give identical frames on JS and native", { skip: !addon && "Set JUNCTION_NATIVE_CORE to the built addon" }, () => {
  const code = `
import { createHash } from "node:crypto";
import { corpusScenes } from ${JSON.stringify(new URL("./corridor-merge-corpus.mjs", import.meta.url).href)};
import { runArbiter } from ${JSON.stringify(new URL("./corridor-merge-lookahead.mjs", import.meta.url).href)};
const plays = [];
for (const row of corpusScenes({ tier: "core", families: ["restore-committed"], raw: true })) {
  const listed = row.vehicles.map((_, index) => index);
  for (const order of [listed, listed.toReversed()]) {
    const run = runArbiter(row, { order });
    plays.push([row.id, order.join(","), run.ended, createHash("sha256").update(run.frames.join("\\n")).digest("hex")]);
  }
}
console.log(JSON.stringify(plays));`;
  const js = runFixture(null, code), native = runFixture(addon, code);
  assert.equal(js.length, 6);
  assert.ok(js.every(play => play[2] === "contact"), "the six plays end in their contact");
  assert.deepEqual(native, js);
});

test("native wheels and body motion match the reference through braking, suspension and lean", {
  skip: !addon && "Set JUNCTION_NATIVE_CORE to the built addon",
}, () => {
  const code = `
import { VehicleBody } from ${JSON.stringify(vehicleModule)};
import { nativeCore } from ${JSON.stringify(nativeModule)};
const body = new VehicleBody("car", { vx: 14, vy: 0.8, r: 0.12 });
const motorcycle = new VehicleBody("motorcycle", { speed: 1.8, yaw: 0.15, r: 0.12 });
body.setControl({ brake: 1, steer: 0.13 });
body.addFault({ kind: "brake_limited", component_id: "wheel-front-left", capacity: 0.25 });
const steps = [];
for (let tick = 0; tick < 20; tick++) {
  if (tick === 15) body.corners = { "rear-right": { detached: true } };
  body.step(0.005, { abs: tick < 10, mu: { peak: 0.35, slide: 0.22 } });
  motorcycle.setControl(tick < 10 ? { throttle: 0.1, steer: 0.24 } : { brake: 0.9, steer: 0.24 });
  motorcycle.step(0.005, { integrate: tick < 10 });
  steps.push({
    values: [body.x, body.y, body.yaw, body.vx, body.vy, body.r, body.pitch, body.pitchRate, body.roll, body.rollRate,
      motorcycle.x, motorcycle.y, motorcycle.yaw, motorcycle.vx, motorcycle.vy, motorcycle.r, motorcycle.pitch, motorcycle.roll,
      ...body.wheels.flatMap(wheel => [wheel.fz_n, wheel.fx_n, wheel.fy_n, wheel.body_fx_n, wheel.body_fy_n, wheel.saturation])],
    flags: body.wheels.map(wheel => [wheel.locked, wheel.sliding, wheel.detached ?? false]),
  });
}
console.log(JSON.stringify({ native: typeof nativeCore?.integrateVehicleBody === "function", steps }));`;
  const reference = runFixture(undefined, code);
  const result = runFixture(addon, code);
  assert.equal(reference.native, false);
  assert.equal(result.native, true);
  assert(reference.steps.slice(0, 10).some(step => step.flags.some(([, sliding]) => sliding)));
  assert(reference.steps.slice(0, 10).every(step => step.flags.every(([locked]) => !locked)));
  assert(reference.steps.slice(10, 15).some(step => step.flags.some(([locked]) => locked)));
  assert(reference.steps[15].flags.at(-1)[2]);
  assert(Math.abs(reference.steps.at(-1).values[6]) > 0.001);
  assert(Math.abs(reference.steps.at(-1).values[17]) > 0.001);
  for (const [index, step] of result.steps.entries()) {
    assert.deepEqual(step.flags, reference.steps[index].flags);
    for (const [field, value] of step.values.entries()) {
      const expected = reference.steps[index].values[field];
      assert(Math.abs(value - expected) <= 1e-9, `step ${index} field ${field}: ${value} differs from ${expected}`);
    }
  }
});
