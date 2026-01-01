import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { nativeCore } from "../physics/native-core.js";
import { compileMergeGuard, MERGE_OUTLET_CLEARANCE_M } from "./corridor-merge-guard.mjs";
import { collisionCounts, physicalOverruns } from "./corridor-overrun.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { CorridorWorld, corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here
const HALF_M = CAR_LENGTH_M / 2;
const MERGE_ROW = 8; // columns of a native merge row (1b-AF added Rank; C-AF2 StartHeld and C-AQ2 SeamLine)
// Rulings 1b-AF and 1b-AG: what must not depend on the processing order when vehicles that cannot stop overrun one merge region in one tick, or compete for it: who enters (owns the
// reservation), every overrun with its source, reason, onset and flags, and each vehicle's whole observed state (pose, speed, wait reason: nothing left out). The reason names the owner
// the loser is held by (merge_queue) whether or not that owner had already entered in the step: the loser is held by the step-start winner.
// pre-g27 keeps the original comparison (who enters, the overrun records without a reason, the centre s): its hold reason still depends on the processing order.
const orderFree = (frame, off = true) => off ? ({ enters: frame.events.filter(event => event.type === "merge_zone_enter").map(event => event.agent_id).sort(),
  overruns: frame.events.filter(event => event.type === "merge_overrun").map(event => [event.agent_id, event.onset, event.physical, event.counts_as_collision, event.source, event.reason]).sort(),
  agents: frame.observation.agents.map(agent => JSON.stringify(agent)).sort(), events: frame.events.map(event => JSON.stringify(event)).sort() }) :
  ({ enters: frame.events.filter(event => event.type === "merge_zone_enter").map(event => event.agent_id).sort(),
    overruns: frame.events.filter(event => event.type === "merge_overrun").map(event => [event.agent_id, event.onset, event.physical, event.counts_as_collision]).sort(),
    positions: Object.fromEntries(frame.observation.agents.map(agent => [agent.id, agent.s_m])) });
// Positions are centre s. Approach cars are placed by their front relative to the hold line (s = 15) and approach end
// (s = 30); outlet cars by their rear relative to the outlet clearance (MERGE_OUTLET_CLEARANCE_M).
const F = front_s => front_s - HALF_M;
const R = rear_s => rear_s + HALF_M;

function scenario() {
  function lane(id, centerline_m, successors) {
    return { id, centerline_m, successors, allowed_types: ["car"] };
  }
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "merge-guard", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 300, closed_loop: { model: "lane-following-v1", external_flow: true },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: [lane("main", [[0, 0, 0], [30, 0, 0]], ["out"]),
        lane("feeder", [[30, -30, 0], [30, 0, 0]], ["out"]), lane("out", [[30, 0, 0], [100, 0, 0]], [])],
      movements: [], stop_lines: [], signal_groups: [],
      merge_zones: [{ target_lane_id: "out", approach_lane_ids: ["main", "feeder"], hold_distance_m: 15 }],
    },
    arrivals: [],
  };
}

function approachFollowingScenario() {
  const scene = scenario();
  scene.map.merge_zones[0].mode = "approach_following";
  return scene;
}

function predictiveScenario() {
  const scene = scenario();
  scene.map.merge_zones[0].mode = "predictive_zipper";
  return scene;
}

function active(id, lane_id, s_m, speed_mps = 0, start_lane_id) {
  return { id, lane_id, s_m, speed_mps, start_lane_id, type: "car", tick: 1, desired_mps: 10, wait_reason: null };
}

function restore(world, scene, active, pending = []) {
  return world.restoreFlow(scene, { tick: 1, start_lane_id: "main", end_lane_id: "out", active, pending });
}

// Ruling 1b-AG: without the envelope policy nobody is nominated; the earliest request tick, then the lower id, owns the reservation: the challenger. It is not capped, so the
// baseline assertion of the original holds in "off" too (the Q1 cap now applies to the rival that does not own it). The rest of the test is unchanged.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`an approach-following braking envelope slows an uncommitted approach before the merge line${suffix}`, () => {
  const scene = approachFollowingScenario();
  scene.manifest.closed_loop.behaviour_legacy = legacy;
  const drivers = [active("challenger", "feeder", 9.95, 4.5, "feeder"), active("rival", "main", 11.8, 2.5)];
  const baseline = new CorridorWorld();
  restore(baseline, scene, drivers);
  const baselineSpeed = baseline.step().applied_actions.challenger.speed_mps;
  if (legacy === "pre-g27") assert(baselineSpeed > 4.5);
  else assert(baselineSpeed > 4.5, `ruling 1b-AG: with no nomination the challenger (lower id, same request tick) owns the reservation and is not capped: ${baselineSpeed}`);

  scene.map.merge_zones[0].approach_following_brake_envelope = "stop_safe";
  const world = new CorridorWorld();
  restore(world, scene, drivers);
  const first = world.step();
  assert(first.applied_actions.challenger.speed_mps < 4.5);
  assert(!first.events.some(event => event.type === "merge_zone_enter"));
  const admissions = [];
  for (let tick = 0; tick < 160 && admissions.length < 2; tick++) {
    const frame = world.step();
    assert(!frame.events.some(event => event.type === "safety_brake"));
    admissions.push(...frame.events.filter(event => event.type === "merge_zone_enter").map(event => event.agent_id));
  }
  assert.deepEqual(admissions, ["rival", "challenger"]);
});

// T2 (G27 1b Task 7C, U9): the restored committed arrival (8 m/s, 1.5 m before the hold line, 4 m/s2 needs 8 m) cannot stop. pre-g27 pins the
// safety_brake clamp. Its "(g27-1b)" twin (re-pinned by C-AG3 and C-AP3, review 7cQ I-1/I-2): the rival stands exactly on its line, so the zone has no
// occupant, and the committed arrival is the lone contender that cannot stop. It is the formal nomination of the entry planner as well as the yieldCaps
// and planRanks winner, so it enters first with no merge_overrun and no safety_brake, and the rival brakes early. This holds in either input order, with
// either id ("committed" ranks before "rival" by id, "z-committed" after it), under every approach-following envelope and every predictive-zipper approach
// policy, and the frames are identical in both orders over the whole run. With the rival 0.1 m past its line (an occupant) the overrun stays and is named
// merge_queue: corridor-g27-overrun "room:merge_queue (world)".
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`a free merge keeps an already committed arrival ahead of a stopped rival${suffix}`, () => {
  const scene = approachFollowingScenario();
  scene.manifest.closed_loop.behaviour_legacy = legacy;
  const drivers = [active("rival", "main", F(15)), active("committed", "feeder", F(13.5), 8, "feeder")];
  const run = policy => {
    scene.map.merge_zones[0].approach_following_brake_envelope = policy;
    const world = new CorridorWorld();
    restore(world, scene, drivers);
    return Array.from({ length: 5 }, () => world.step().events).flat();
  };
  if (legacy === "pre-g27") assert(run("same_approach").some(event => event.type === "safety_brake" && event.agent_id === "committed"));
  else {
    const zones = [...["same_approach", "stop_safe", undefined].map(policy => ["approach_following", { approach_following_brake_envelope: policy }]),
      ...[undefined, "stop_safe", "receiving_space"].map(policy => ["predictive_zipper", { zipper_approach_policy: policy }])];
    for (const [mode, options] of zones) for (const id of ["committed", "z-committed"]) {
      const frames = reversed => {
        const zoneScene = scenario();
        zoneScene.manifest.closed_loop.behaviour_legacy = "off";
        Object.assign(zoneScene.map.merge_zones[0], { mode }, JSON.parse(JSON.stringify(options)));
        const rows = [active("rival", "main", F(15)), active(id, "feeder", F(13.5), 8, "feeder")];
        const world = new CorridorWorld();
        restore(world, zoneScene, reversed ? rows.toReversed() : rows);
        return Array.from({ length: 80 }, () => {
          const frame = world.step();
          return { events: frame.events.map(event => JSON.stringify(event)).sort(), agents: frame.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : Number(a.id !== b.id)) };
        });
      };
      const label = `${mode} ${JSON.stringify(options)} ${id}`;
      const forward = frames(false);
      assert.deepEqual(forward, frames(true), `${label}: the same frames in either input order`);
      const events = forward.flatMap(frame => frame.events.map(event => JSON.parse(event)));
      assert.deepEqual(events.filter(event => event.type === "merge_zone_enter").map(event => event.agent_id), [id, "rival"], label);
      assert.deepEqual(events.filter(event => /_overrun$|^safety_brake$|^vehicle_contact$/.test(event.type)), [], label);
      // the rival stays at rest on its line until the unstoppable car has gone through
      assert.ok(forward.slice(0, 10).every(frame => frame.agents.find(agent => agent.id === "rival").s_m === F(15)), label);
    }
  }
  const events = run("continue_if_committed");
  assert(!events.some(event => event.type === "safety_brake"));
  assert(!events.some(event => event.type === "merge_overrun"), "a committed arrival that can pass is no overrun");
  assert.equal(events.find(event => event.type === "merge_zone_enter")?.agent_id, "committed");
});

// C-AG3 (delegated ruling, 2026-12-02; review 7cQ I-1), application of 1b-AG: two contenders the entry planner can nominate tie on committed, yielded and request tick (both at
// rest on their own line, both requested at tick 1). In "off" the lower id is nominated whichever is processed first; before, the first-processed one kept the nomination.
// pre-g27 keeps the first-processed rule (byte-identical).
test("C-AG3: an equal request tick gives the entry nomination to the lower id in either input order (g27-1b)", () => {
  for (const policy of ["same_approach", "stop_safe", "continue_if_committed", undefined]) for (const [mainId, feederId] of [["a-main", "b-feeder"], ["b-main", "a-feeder"]]) {
    const frames = reversed => {
      const scene = approachFollowingScenario();
      scene.manifest.closed_loop.behaviour_legacy = "off";
      scene.map.merge_zones[0].approach_following_brake_envelope = policy;
      const rows = [active(mainId, "main", F(15)), active(feederId, "feeder", F(15), 0, "feeder")];
      const world = new CorridorWorld();
      restore(world, scene, reversed ? rows.toReversed() : rows);
      return Array.from({ length: 80 }, () => {
        const frame = world.step();
        return { events: frame.events.map(event => JSON.stringify(event)).sort(), agents: frame.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : Number(a.id !== b.id)) };
      });
    };
    const forward = frames(false);
    assert.deepEqual(forward, frames(true), `${policy} ${mainId}: the same frames in either input order`);
    const events = forward.flatMap(frame => frame.events.map(event => JSON.parse(event)));
    const lower = mainId < feederId ? mainId : feederId;
    assert.deepEqual(events.filter(event => event.type === "merge_zone_enter").map(event => event.agent_id), [lower, lower === mainId ? feederId : mainId], `${policy} ${mainId}`);
    assert.deepEqual(events.filter(event => /_overrun$|^safety_brake$|^vehicle_contact$/.test(event.type)), []);
  }
});

test("a waiting rival receives the next turn once the current approach can safely stop adding followers", () => {
  const scene = approachFollowingScenario();
  const traffic = [active("owner", "main", F(25.25), 8), active("follower", "main", F(13.5), 2),
    active("rival", "feeder", F(15), 0, "feeder")];
  function admissionOrder(policy, drivers, batch) {
    Object.assign(scene.map.merge_zones[0], { approach_following_brake_envelope: policy, approach_following_batch_size: batch });
    const world = new CorridorWorld();
    restore(world, scene, drivers);
    const replay = new CorridorWorld();
    replay.restoreExactFlow(scene, world.checkpointExactFlow());
    const admitted = [];
    for (let step = 0; step < 150 && admitted.length < 2; step++) {
      const frame = world.step();
      assert.deepEqual(replay.step(), frame);
      const { events } = frame;
      assert(!events.some(event => event.type === "safety_brake"));
      admitted.push(...events.filter(event => event.type === "merge_zone_enter").map(event => event.agent_id));
    }
    return admitted;
  }
  assert.deepEqual(admissionOrder("continue_if_committed", traffic), ["follower", "rival"]);
  assert.deepEqual(admissionOrder("alternate_when_waiting", traffic), ["rival", "follower"]);
  assert.deepEqual(admissionOrder("alternate_when_waiting", traffic.map(agent =>
    agent.id === "follower" ? { ...agent, speed_mps: 4.2 } : agent)), ["follower", "rival"]);
  assert.deepEqual(admissionOrder("alternate_when_waiting", traffic, 3), ["follower", "rival"]);
  const twoDepartures = [active("previous-1", "out", R(12.75), 8, "main"), active("previous-2", "out", R(25.75), 8, "main")];
  assert.deepEqual(admissionOrder("alternate_when_waiting", [...traffic, ...twoDepartures], 3), ["rival", "follower"]);
});

// T2 (G27 1b Task 7C, ruling 1b-AG): two approaches at rest on their hold lines, equal request ticks, exclusive mode (no nomination). pre-g27 lets the first one processed
// (main, the input order) take the reservation. In "off" the one comparator (earliest request tick, then the lower id) picks feeder, in either input order.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`only one approach crosses its hold line in a tick${suffix}`, t => {
  const batches = nativeCore && t.mock.method(nativeCore, "advanceCenteredRoadBatch");
  const winner = legacy === "pre-g27" ? "main" : "feeder", loser = winner === "main" ? "feeder" : "main";
  const orders = legacy === "pre-g27" ? [["main", "feeder"]] : [["main", "feeder"], ["feeder", "main"]];
  for (const order of orders) {
    const world = new CorridorWorld();
    const scene = scenario();
    scene.manifest.closed_loop.behaviour_legacy = legacy;
    const rows = { main: active("main", "main", F(15)), feeder: active("feeder", "feeder", F(15), 0, "feeder") };
    restore(world, scene, order.map(id => rows[id]));

    const { events, observation } = world.step();
    assert.deepEqual(events.filter(event => event.type === "merge_zone_enter"), [{
      type: "merge_zone_enter", agent_id: winner, approach_lane_id: winner, target_lane_id: "out", decision_tick: 1, tick: 2,
    }]);
    const byId = Object.fromEntries(observation.agents.map(agent => [agent.id, agent]));
    assert(byId[winner].s_m > F(15));
    assert.equal(byId[loser].s_m, F(15));
    // the loser waits on the owner of the other approach, named merge_queue, in EITHER input order (ruling 1b-AG, order independence: a loser processed before the winner is held by the
    // step-start winner exactly as by the in-step owner), and in both backends
    assert.equal(byId[loser].wait_reason, "merge_queue", order.join());
  }
  // exactly one native road batch per world step, as before the twin: the off twin steps one world per input order (two), pre-g27 steps one (restored from `>= 1`, review I-5b)
  if (batches) assert.equal(batches.mock.callCount(), orders.length, "both competing approaches should run in one native road batch");
});

test("native batches send only merges within braking reach or the swept footprint", { skip: !nativeCore }, t => {
  const batches = t.mock.method(nativeCore, "advanceCenteredRoadBatch");
  const world = new CorridorWorld();
  const scene = scenario();
  scene.manifest.closed_loop.behaviour_legacy = "off"; // the winner asserted below is the "off" comparator's (review I-5a)
  restore(world, scene, [active("main", "main", F(6.25))]);
  assert(!world.step().events.some(event => event.type === "merge_zone_enter"));
  assert.equal(batches.mock.calls.at(-1).arguments[11].length, 0);

  restore(world, scene, [active("main", "main", F(15)), active("feeder", "feeder", F(15), 0, "feeder")]);
  const frame = world.step();
  assert.equal(batches.mock.calls.at(-1).arguments[11].length, 2 * MERGE_ROW);
  assert.deepEqual(frame.events.filter(event => event.type === "merge_zone_enter").map(event => event.agent_id), ["feeder"]); // ruling 1b-AG: the lower id, off
});

test("different approach and vehicle-type hold lines still share one merge reservation after restore", () => {
  const scene = scenario();
  for (const lane of scene.map.lanes) lane.allowed_types.push("heavy_vehicle");
  scene.map.merge_zones[0].approach_hold_by_type_m = { feeder: { car: 9, heavy_vehicle: 12 } };
  for (const [type, hold] of [["car", 9], ["heavy_vehicle", 12]]) {
    const world = new CorridorWorld();
    const owner = active("owner", "main", 18);
    const { length_m: length } = corridorVehicleFootprint(type);
    const waiting = { ...active("challenger", "feeder", 30 - hold - length / 2, 0, "feeder"), type };
    restore(world, scene, [owner, waiting]);
    const copy = new CorridorWorld();
    copy.restoreExactFlow(scene, world.checkpointExactFlow());
    const first = world.step();
    assert.deepEqual(copy.step(), first);
    assert.equal(first.observation.agents.find(row => row.id === "challenger").s_m, waiting.s_m);
    assert(!first.events.some(row => row.type === "merge_zone_enter" && row.agent_id === "challenger"));
    let entered = false;
    for (let i = 0; i < 180; i++) {
      const frame = world.step();
      entered ||= frame.events.some(row => row.type === "merge_zone_enter" && row.agent_id === "challenger");
    }
    assert(entered);
  }
  for (const override of [{ out: { car: 9 } }, { feeder: { motorcycle: 9 } }, { feeder: { car: 16 } }, { feeder: { car: 0 } }]) {
    scene.map.merge_zones[0].approach_hold_by_type_m = override;
    assert.throws(() => new CorridorWorld().reset(scene), /approach hold/i);
  }
});

test("predictive zipper paces a challenger before the hold line while the moving owner clears", t => {
  const batches = nativeCore && t.mock.method(nativeCore, "advanceCenteredRoadBatch");
  const agents = [active("owner", "main", 25, 6), active("challenger", "feeder", 8, 5, "feeder")];
  const legacy = new CorridorWorld();
  restore(legacy, scenario(), agents);
  const baseline = legacy.step();
  const world = new CorridorWorld();
  restore(world, predictiveScenario(), agents);
  const predicted = world.step();
  const trace = createHash("sha256").update(JSON.stringify(predicted));
  assert(predicted.applied_actions.challenger.speed_mps < baseline.applied_actions.challenger.speed_mps);
  assert(predicted.events.some(event => event.type === "zipper_pace" && event.agent_id === "challenger"));
  assert(!predicted.events.some(event => event.type === "merge_zone_enter"));
  const scene = predictiveScenario();
  const replay = new CorridorWorld();
  replay.restoreExactFlow(scene, world.checkpointExactFlow());
  let entered = false;
  for (let tick = 0; tick < 60; tick++) {
    const step = world.step();
    assert.deepEqual(replay.step(), step);
    trace.update(JSON.stringify(step));
    entered ||= step.events.some(event => event.type === "merge_zone_enter" && event.agent_id === "challenger");
  }
  assert(entered);
  if (batches) assert(batches.mock.callCount() > 0, "predictive zipper pacing should use the native road batch");
  t.diagnostic(`61 frames SHA-256 ${trace.digest("hex")}`);
});

// T2 (G27 1b Task 7C, ruling 1b-AF): both restored cars (10 m/s, 0.535 m and 0.135 m before the hold line, 12.5 m needed) cannot stop and cross it in the first step. pre-g27 keeps
// the original (the clamp holds a-main). "off": the planner's nominated entry (b-feeder) keeps the single reservation in either input order; a-main records its own overrun
// (exogenous, a collision) and crosses without owning it.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`predictive zipper gives the imminent claim to the same vehicle in either update order${suffix}`, () => {
  const agents = [active("a-main", "main", 12.15, 10), active("b-feeder", "feeder", 12.55, 10, "feeder")];
  const outcomes = [];
  for (const order of [agents, agents.toReversed()]) {
    const world = new CorridorWorld();
    const scene = predictiveScenario();
    scene.manifest.closed_loop.behaviour_legacy = legacy;
    restore(world, scene, order);
    const frame = world.step();
    const { events, observation } = frame;
    assert.deepEqual(events.filter(event => event.type === "merge_zone_enter").map(event => event.agent_id), ["b-feeder"]);
    if (legacy === "pre-g27") assert(observation.agents.find(agent => agent.id === "a-main").s_m <= F(15));
    else {
      assert(observation.agents.find(agent => agent.id === "a-main").s_m > F(15), "a-main cannot stop and crosses the line");
      // T2 (1b-AG): a-main (not nominated) is held by the nominated winner b-feeder and the overrun is named merge_queue in BOTH input orders. The earlier twin pinned merge_yield for the
      // order in which a-main was processed first (no owner yet, only the planner's denial) and merge_queue for the other; the loser is now held by the step-start winner either way.
      assert.deepEqual(orderFree(frame).overruns, [["a-main", "exogenous", false, true, "room", "merge_queue"]]);
      assert.equal(events.filter(event => event.type === "safety_brake").length, 0);
    }
    outcomes.push(orderFree(frame, legacy !== "pre-g27"));
  }
  assert.deepEqual(outcomes[0], outcomes[1], "swapped input order gives the same owner, overruns and poses");
});

test("native zipper forecasts give independent merges their own prior approach, winner and clearance", { skip: !nativeCore }, () => {
  // group, kind (cleared rear=0, owner=1, claim=2), approach, distance/time, request tick, ID offset/length
  const observations = new Float64Array([
    0, 2, 4, 0.01, 1, 0, 1,
    1, 2, 4, 0.01, 1, 0, 1,
    0, 0, 4, 0.3, 0, 0, 0,
    1, 2, 7, 0.07, 1, 1, 1,
    0, 2, 7, 0.07, 2, 1, 1,
    0, 0, 7, 0.8, 0, 0, 0,
    1, 0, 4, 0.1, 0, 0, 0,
    2, 1, 0, 1.8, 0, 0, 0,
    0, 2, 7, 0.07, 2, 2, 1,
  ]);
  const output = new Float64Array(9);
  nativeCore.planZipperMerges(observations, new Float64Array([1, 0, 0]), new Float64Array([109, 122, 97]), output);
  assert.deepEqual([...output], [8, Infinity, 2, 1, Infinity, 6, -1, 1.8, -1]);
});

test("steady zipper pacing caps acceleration before the hold line without granting early entry", () => {
  const scene = predictiveScenario();
  const agents = [active("owner", "main", 25, 6), active("challenger", "feeder", 12.25, 0.2, "feeder")];
  const baseline = new CorridorWorld();
  restore(baseline, scene, agents);
  const base = baseline.step();
  scene.map.merge_zones[0].zipper_pacing = "steady_approach";
  const world = new CorridorWorld();
  restore(world, scene, agents);
  const first = world.step();
  const speed = first.applied_actions.challenger.speed_mps;
  assert(speed > 0.2 && speed < base.applied_actions.challenger.speed_mps);
  assert(first.events.some(event => event.type === "zipper_pace" && event.agent_id === "challenger"));
  const replay = new CorridorWorld();
  replay.restoreExactFlow(scene, world.checkpointExactFlow());
  let owner = first.observation.agents.find(row => row.id === "owner");
  let entered = false;
  for (let tick = 0; tick < 60 && !entered; tick++) {
    const step = world.step();
    assert.deepEqual(replay.step(), step);
    entered = step.events.some(event => event.type === "merge_zone_enter" && event.agent_id === "challenger");
    if (entered) assert(owner.lane_id === "out" && owner.s_m - owner.length_m / 2 >= 4 - 1e-8);
    owner = step.observation.agents.find(row => row.id === "owner");
  }
  assert(entered);
  scene.map.merge_zones[0].mode = "exclusive";
  assert.throws(() => new CorridorWorld().reset(scene), /zipper pacing/i);
});

// T2 (G27 1b Task 7C, ruling 1b-AF): the three restored cars (10 m/s, 0.15 m and 0.45 m before the line) cannot stop. The original assertions hold in "off" too (the claim goes
// to quick, or to rival with the prefer_ready_rival policy, and rival at 11 m is too far to compete); in addition the swapped input order gives the same owner, overruns and poses.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`predictive zipper can give a ready rival the next turn without waiting for a late rival${suffix}`, () => {
  const scene = predictiveScenario();
  scene.manifest.closed_loop.behaviour_legacy = legacy;
  const previous = active("previous", "out", R(4.05), 10, "main");
  const quick = active("quick", "main", F(14.85), 10);
  const rival = active("rival", "feeder", F(14.55), 10, "feeder");
  const outcomes = [];
  const next = (model, agents) => {
    const world = new CorridorWorld();
    restore(world, model, agents);
    const copy = new CorridorWorld();
    copy.restoreExactFlow(model, world.checkpointExactFlow());
    const first = world.step();
    assert.deepEqual(copy.step(), first);
    outcomes.push(orderFree(first, legacy !== "pre-g27"));
    const [owner, ...others] = [...new Set(first.events.filter(event => event.type === "merge_zone_enter").map(event => event.agent_id))];
    assert.deepEqual(others, [], "one reservation owner");
    return owner;
  };
  assert.equal(next(scene, [previous, quick, rival]), "quick");
  assert.equal(next(scene, [rival, quick, previous]), "quick");
  assert.deepEqual(outcomes[0], outcomes[1], "swapped input order, default policy");
  outcomes.length = 0;
  scene.map.merge_zones[0].zipper_turn_policy = "prefer_ready_rival";
  for (const order of [[previous, quick, rival], [rival, quick, previous]]) assert.equal(next(scene, order), "rival");
  assert.deepEqual(outcomes[0], outcomes[1], "swapped input order, prefer_ready_rival");
  if (legacy === "off") assert.deepEqual(outcomes[0].overruns, [["quick", "exogenous", false, true, "room", "merge_queue"]], "the vehicle that does not own the reservation records its overrun, held by the owner");
  assert.equal(next(scene, [previous, quick, { ...rival, s_m: 11 }]), "quick");

  scene.map.merge_zones[0].mode = "exclusive";
  assert.throws(() => new CorridorWorld().reset(scene), /zipper turn policy/i);
});

test("predictive zipper waits outside the protection line while the receiving lane is closed", () => {
  const scene = predictiveScenario();
  scene.closures = [{ lane_id: "out", tick: 1, until_tick: 5 }];
  const world = new CorridorWorld();
  restore(world, scene, [active("main", "main", F(15)), active("feeder", "feeder", F(15), 0, "feeder")]);
  for (let step = 0; step < 4; step++) {
    const { observation, events } = world.step();
    assert(observation.agents.every(agent => agent.s_m <= F(15)));
    assert(!events.some(event => event.type === "merge_zone_enter" || event.type === "zipper_pace"));
  }
  const open = world.step();
  assert.equal(open.events.filter(event => event.type === "merge_zone_enter").length, 1);
});

test("an outlet rear retains its merge zone for the entire clearing tick", t => {
  const batches = nativeCore && t.mock.method(nativeCore, "advanceCenteredRoadBatch");
  const world = new CorridorWorld();
  restore(world, scenario(), [active("owner", "out", R(3.75), 10), active("waiting", "main", F(15))]);

  const clearing = world.step();
  assert(clearing.observation.agents[0].s_m > R(MERGE_OUTLET_CLEARANCE_M));
  assert.equal(clearing.observation.agents[1].wait_reason, "merge_queue");
  assert(!clearing.events.some(event => event.type === "merge_zone_enter"));
  if (batches) assert.equal(batches.mock.calls.at(-1).arguments[11].length, 2 * MERGE_ROW);

  const next = world.step();
  assert(next.events.some(event => event.type === "merge_zone_enter" && event.agent_id === "waiting"));
  if (batches) assert.equal(batches.mock.calls.at(-1).arguments[11].length, MERGE_ROW);
});

test("stop-safe zipper holds the braking envelope during a gap between reservations and still releases", () => {
  const scene = predictiveScenario();
  const agents = [active("challenger", "feeder", 9.95, 4.5, "feeder"), active("rival", "main", 8, 1)];
  const ordinary = new CorridorWorld();
  restore(ordinary, scene, agents);
  assert(ordinary.step().applied_actions.challenger.speed_mps > 4.5);
  scene.map.merge_zones[0].zipper_approach_policy = "stop_safe";
  const world = new CorridorWorld();
  restore(world, scene, agents);
  const first = world.step();
  assert(first.applied_actions.challenger.speed_mps < 4.5);
  assert(!first.events.some(event => event.type === "merge_zone_enter"));
  const clone = new CorridorWorld();
  clone.restoreExactFlow(scene, world.checkpointExactFlow());
  const admitted = new Set();
  for (let index = 0; index < 170 && admitted.size < 2; index++) {
    const step = world.step();
    assert.deepEqual(clone.step(), step);
    for (const entry of step.events.filter(event => event.type === "merge_zone_enter")) admitted.add(entry.agent_id);
    assert(!step.events.some(event => event.type === "safety_brake"));
  }
  assert.deepEqual(admitted, new Set(["challenger", "rival"]));
});

test("rolling approach waits for room to clear the protection zone and releases when space opens", () => {
  const scene = predictiveScenario();
  const [zone] = scene.map.merge_zones;
  const agents = [active("downstream", "out", R(6.25)), active("challenger", "feeder", F(15), 0, "feeder")];

  const baseline = new CorridorWorld();
  restore(baseline, scene, agents);
  assert(baseline.step().events.some(event => event.type === "merge_zone_enter"));

  zone.zipper_approach_policy = "receiving_space";
  zone.zipper_pacing = "steady_approach";
  const world = new CorridorWorld();
  restore(world, scene, agents);
  const held = world.step();
  assert(!held.events.some(event => event.type === "merge_zone_enter"));
  assert.equal(held.observation.agents.find(agent => agent.id === "challenger").s_m, F(15));

  let entered = false;
  for (let step = 0; step < 80 && !entered; step++) {
    const frame = world.step();
    assert(!frame.events.some(event => event.type === "safety_brake"));
    entered = frame.events.some(event => event.type === "merge_zone_enter" && event.agent_id === "challenger");
  }
  assert(entered);
});

test("rolling approach remains outside the protected area when the owner brakes and stops", () => {
  const scene = predictiveScenario();
  scene.manifest.closed_loop.boundary_exchange = "synchronous-v1";
  const [zone] = scene.map.merge_zones;
  zone.zipper_approach_policy = "receiving_space";
  zone.zipper_pacing = "steady_approach";
  const world = new CorridorWorld();
  world.reset(scene);
  const starting = world.step({ target_tick: 1, arrivals: [
    { id: "owner", type: "car", desired_mps: 10, start_lane_id: "out", end_lane_id: "out", entry_front_s_m: CAR_LENGTH_M, entry_speed_mps: 3.2 },
    { id: "challenger", type: "car", desired_mps: 10, start_lane_id: "feeder", end_lane_id: "out", entry_front_s_m: 12.25, entry_speed_mps: 4 },
  ] });
  assert.equal(starting.observation.agents.length, 2);

  let challengerStopped = false;
  for (let step = 0; step < 45; step++) {
    const frame = world.step({ target_tick: step + 2, speed_caps: [{ agent_id: "owner", max_speed_mps: 0 }] });
    const challenger = frame.observation.agents.find(agent => agent.id === "challenger");
    assert(challenger.s_m <= F(15) + 1e-8);
    assert(!frame.events.some(event => event.type === "merge_zone_enter" || event.type === "safety_brake"));
    challengerStopped ||= challenger.velocity_mps.every(value => value === 0);
  }
  assert(challengerStopped);
});

test("an approach body beyond the hold line owns the zone before update order runs", () => {
  const world = new CorridorWorld();
  restore(world, scenario(), [active("challenger", "main", F(15)), active("owner", "feeder", F(15.25), 0, "feeder")]);

  const { events, observation } = world.step();
  assert.equal(observation.agents[0].wait_reason, "merge_queue");
  assert(observation.agents[1].s_m > F(15.25));
  assert(!events.some(event => event.type === "merge_zone_enter"));
});

test("a closed target holds the committed approach at its seam", () => {
  const world = new CorridorWorld();
  const scene = scenario();
  scene.closures = [{ lane_id: "out", tick: 1, until_tick: 5 }];
  restore(world, scene, [active("committed", "main", F(30)), active("waiting", "feeder", F(15), 0, "feeder")]);

  const stopped = world.step();
  assert.deepEqual(stopped.observation.agents.map(agent => [agent.s_m, agent.wait_reason]),
    [[F(30), "closure"], [F(15), "merge_queue"]]);
  for (let step = 0; step < 4; step++) world.step();
  assert(world.checkpointFlow().active[0].s_m > F(30));
});

test("lane pending counts reflect restored and served arrivals", () => {
  const world = new CorridorWorld();
  restore(world, scenario(), [], ["one", "two"].map(id => ({
    id, type: "car", tick: 1, desired_mps: 10, start_lane_id: "feeder",
  })));
  assert.equal(world.pendingAt("feeder"), 2);
  assert.equal(world.pendingAt("main"), 0);
  world.step();
  assert.equal(world.pendingAt("feeder"), 1);
});

test("boundary injection waits when its initial footprint would enter an occupied zone", () => {
  const world = new CorridorWorld();
  restore(world, scenario(), [active("owner", "main", 13)]);
  const next = world.step({ arrivals: [{ id: "incoming", type: "car", desired_mps: 10,
    start_lane_id: "feeder", end_lane_id: "out", entry_front_s_m: 16 }] });

  assert.equal(next.observation.pending.car, 1);
  assert.deepEqual(next.observation.agents.map(agent => agent.id), ["owner"]);
});

test("a checkpoint cannot restore simultaneous physical owners of a merge", () => {
  const world = new CorridorWorld();
  assert.throws(() => restore(world, scenario(), [active("main", "main", 13), active("feeder", "feeder", 13, 0, "feeder")]),
    /overlapping merge zone footprints/i);
});

test("merge zone configuration rejects invalid targets, directed seams and bounds", () => {
  for (const [change, error] of [
    [map => { map.merge_zones[0].target_lane_id = "missing"; }, /merge.*target/i],
    [map => { map.merge_zones[0].approach_lane_ids = ["main", "missing"]; }, /merge.*approach/i],
    [map => { map.lanes[1].successors = []; }, /merge.*seam/i],
    [map => { map.lanes[1].centerline_m[1][1] = -0.01; }, /merge.*seam/i],
    [map => { map.merge_zones[0].hold_distance_m = 31; }, /merge.*hold/i],
    [map => { map.lanes[2].centerline_m[1][0] = 33; }, /merge.*clear/i],
    [map => { map.merge_zones[0].mode = "unknown"; }, /merge.*mode/i],
    [map => { map.merge_zones.push({ ...map.merge_zones[0] }); }, /merge.*duplicate/i],
  ]) {
    const scene = scenario();
    change(scene.map);
    assert.throws(() => new CorridorWorld().reset(scene), error);
  }
});

test("same directed approach can follow while its outlet rear still owns the zone", () => {
  const world = new CorridorWorld();
  const scene = approachFollowingScenario();
  restore(world, scene, [active("leader", "out", R(3.25), 2), active("follower", "main", F(15)),
    active("other", "feeder", F(14.9), 0, "feeder")]);

  const moved = world.step();
  assert(moved.events.some(event => event.type === "merge_zone_enter" && event.agent_id === "follower"));
  assert(moved.observation.agents.find(agent => agent.id === "follower").s_m > F(15));
  assert(moved.observation.agents.find(agent => agent.id === "other").s_m <= F(15));
  const replay = new CorridorWorld();
  replay.restoreExactFlow(scene, world.checkpointExactFlow());
  for (let step = 0; step < 70; step++) assert.deepEqual(replay.step(), world.step());
});

// T2 (G27 1b Task 7): the restored follower (10 m/s, 10.1 m behind a stopped leader, 4 m/s2) cannot stop before the leader's rear. pre-g27 pins the
// clamp that holds the standstill gap; its "(g27-1b)" twin pins the overrun that replaces it.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`ordinary rear spacing applies when two vehicles share a merge approach${suffix}`, () => {
  const world = new CorridorWorld();
  const scene = approachFollowingScenario();
  scene.manifest.closed_loop.behaviour_legacy = legacy;
  scene.closures = [{ lane_id: "out", tick: 1, until_tick: 100 }];
  restore(world, scene, [active("leader", "main", F(30)), active("follower", "main", F(15.25), 10)]);

  const events = [];
  for (let step = 0; step < 50; step++) {
    const frame = world.step();
    events.push(...frame.events);
    const [leader, follower] = frame.observation.agents;
    assert.equal(leader.s_m, F(30));
    if (legacy === "pre-g27") assert(leader.s_m - follower.s_m >= CAR_LENGTH_M + corridorVehicleSpacing("car").gap_m - 1e-8);
    else assert(leader.s_m - follower.s_m > 0, "off: the follower never passes its leader");
  }
  const [, follower] = world.checkpointExactFlow().active;
  assert(follower.position > F(30) - CAR_LENGTH_M - corridorVehicleSpacing("car").gap_m - 0.05); // queued just behind the leader
  if (legacy === "pre-g27") assert.equal(follower.wait_reason, "queue");
  else {
    // the restore is an exogenous onset (no previous tick): one queue_overrun for the pair, a collision, no safety_brake
    assert.equal(events.filter(event => event.type === "safety_brake").length, 0);
    const overruns = events.filter(event => event.type === "queue_overrun");
    assert.deepEqual(overruns.map(event => [event.agent_id, event.other_id, event.onset, event.counts_as_collision]), [["follower", "leader", "exogenous", true]]);
    // Task 7C (1b-Y): the follower touches the leader's rear on the tick it reaches it and stops there (no overlap); the pair becomes one road incident,
    // and the road-incident rules (C-58) hold both cars, so the wait reason is road_failure, not queue
    const contacts = events.filter(event => event.type === "vehicle_contact");
    assert.deepEqual(contacts.map(event => [event.follower_id, event.leader_id]), [["follower", "leader"]]);
    assert.equal(follower.wait_reason, "road_failure");
    assert(Math.abs(follower.position - (F(30) - CAR_LENGTH_M)) < 1e-9, "stopped at the leader's rear, no overlap");
  }
});

test("a ready rival drains the occupying approach and gets the next admission", () => {
  const world = new CorridorWorld();
  restore(world, approachFollowingScenario(), [active("leader", "main", F(26.25), 10), active("same", "main", F(15)),
    active("contender", "feeder", F(15), 0, "feeder")]);

  let firstEntry;
  for (let step = 0; step < 30 && !firstEntry; step++) {
    firstEntry = world.step().events.find(event => event.type === "merge_zone_enter");
  }
  assert.equal(firstEntry?.agent_id, "contender");
});

test("a directly injected rival can request a turn before admission", () => {
  const world = new CorridorWorld();
  restore(world, approachFollowingScenario(), [active("leader", "main", F(26.25), 10), active("same", "main", F(15))]);
  const arrivals = [{ id: "contender", type: "car", desired_mps: 10, start_lane_id: "feeder", end_lane_id: "out",
    entry_front_s_m: 16 }];

  const draining = world.step({ arrivals });
  assert.equal(draining.observation.agents[1].wait_reason, "merge_yield");
  assert.equal(world.pendingAt("feeder"), 1);
  let firstEntry;
  for (let step = 0; step < 30 && !firstEntry; step++) {
    firstEntry = world.step().events.find(event => event.type === "merge_zone_enter");
  }
  assert.equal(firstEntry?.agent_id, "contender");
});

// T2 (G27 1b Task 7): the restored leader (10 m/s at the closure line) cannot stop. pre-g27 teleports it to a stop at the line (wait_reason "closure");
// off crosses the scheduled-closure line at capability with one closure_overrun (a rule class; exogenous: an infeasible restore) and goes on.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`a closure detour cannot invalidate approach ownership under a committed follower${suffix}`, () => {
  const world = new CorridorWorld();
  const scene = approachFollowingScenario();
  scene.manifest.closed_loop.behaviour_legacy = legacy;
  const main = scene.map.lanes.find(lane => lane.id === "main");
  main.successors.push("detour");
  scene.map.lanes.push({ id: "detour", centerline_m: [[30, 0, 0], [40, 10, 0], [100, 0, 0]],
    successors: ["beyond"], allowed_types: ["car"] },
    { id: "beyond", centerline_m: [[100, 0, 0], [130, 0, 0]], successors: [], allowed_types: ["car"] });
  scene.map.lanes.find(lane => lane.id === "out").successors.push("beyond");
  scene.closures = [{ lane_id: "out", tick: 1, until_tick: 5 }];
  world.restoreFlow(scene, { tick: 1, start_lane_id: "main", end_lane_id: "beyond", pending: [],
    active: [active("leader", "main", F(30), 10), active("follower", "main", F(17.25))] });

  const stopped = world.step();
  assert(!stopped.events.some(event => event.type === "route_changed"));
  if (legacy === "pre-g27") {
    assert.equal(stopped.observation.agents[0].wait_reason, "closure");
  } else {
    const overruns = stopped.events.filter(event => event.type === "closure_overrun");
    assert.deepEqual(overruns.map(event => [event.agent_id, event.source, event.reason, event.physical, event.onset]),
      [["leader", "closedGate", "closure", false, "exogenous"]]);
    assert.equal(stopped.events.filter(event => event.type === "safety_brake").length, 0);
  }
  for (let step = 0; step < 4; step++) world.step();
  assert(world.checkpointExactFlow().active[0].position > F(30));
});

for (const [mode, buildScene] of [["approach-following", approachFollowingScenario], ["predictive zipper", predictiveScenario]]) {
test(`${mode} serves both saturated approaches without simultaneous rival sweeps`, () => {
  const world = new CorridorWorld();
  const scene = buildScene();
  world.reset(scene);
  const requests = ["main", "feeder"].flatMap(start_lane_id => Array.from({ length: 35 }, (_, i) => ({
    id: `${start_lane_id}-${i}`, type: "car", desired_mps: 10, start_lane_id, end_lane_id: "out",
  })));
  const admitted = new Map([["main", 0], ["feeder", 0]]);
  let previous = [];
  for (let step = 0; step < 300; step++) {
    const { events, observation } = world.step(step === 0 ? { arrivals: requests } : {});
    const overlappingApproaches = new Set([...previous, ...observation.agents].filter(agent =>
      agent.lane_id === "out" ? agent.s_m < R(MERGE_OUTLET_CLEARANCE_M) - 1e-8 : agent.s_m > F(15) + 1e-8)
      .map(agent => agent.id.split("-")[0]));
    assert(overlappingApproaches.size <= 1);
    for (const event of events.filter(event => event.type === "merge_zone_enter")) {
      const approach = event.approach_lane_id;
      admitted.set(approach, admitted.get(approach) + 1);
    }
    previous = observation.agents;
  }
  assert(admitted.get("main") >= 3 && admitted.get("feeder") >= 3, JSON.stringify(Object.fromEntries(admitted)));
  assert(world.pendingAt("main") > 0);
  assert(world.pendingAt("feeder") > 0);
});
}

test("an outlet-origin vehicle still owns an approach-following merge exclusively", () => {
  const world = new CorridorWorld();
  restore(world, approachFollowingScenario(), [active("owner", "out", R(3.75), 10, "out"), active("waiting", "main", F(15))]);

  assert.equal(world.step().observation.agents[1].wait_reason, "merge_queue");
  assert(world.step().events.some(event => event.type === "merge_zone_enter" && event.agent_id === "waiting"));
  assert.throws(() => restore(world, approachFollowingScenario(), [active("owner", "out", R(3.75), 10, "out"),
    active("inside", "main", F(15.25))]), /overlapping merge zone footprints/i);
});

// Ruling 1b-AG (no nomination, equal request ticks, the lower id owns) and 1b-AF (the result must not depend on the processing order): two approaches at rest on their hold lines are
// stepped in both input orders. EVERY field of EVERY frame of a 25-tick run is compared (observation poses, speeds, wait reasons and every other agent field, the whole applied action,
// the events with their order inside a tick the only thing normalised, and every other frame key), and the loser waits on the owner (merge_queue) in both.
test("ruling 1b-AG: a no-nomination tie gives the same frames, reasons, wait reasons, events and poses in either input order (g27-1b)", () => {
  const frames = order => {
    const world = new CorridorWorld();
    const scene = scenario();
    scene.manifest.closed_loop.behaviour_legacy = "off";
    const rows = { main: active("main", "main", F(15)), feeder: active("feeder", "feeder", F(15), 0, "feeder") };
    restore(world, scene, order.map(id => rows[id]));
    return Array.from({ length: 25 }, () => {
      const frame = world.step();
      return { ...frame, events: frame.events.map(event => JSON.stringify(event)).sort(),
        observation: { ...frame.observation, agents: frame.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : Number(a.id !== b.id)) } };
    });
  };
  const forward = frames(["main", "feeder"]), reversed = frames(["feeder", "main"]);
  assert.deepEqual(forward, reversed);
  const wait = (run, tick, id) => run[tick].observation.agents.find(agent => agent.id === id).wait_reason;
  assert.equal(wait(forward, 0, "main"), "merge_queue");
  assert.equal(wait(reversed, 0, "main"), "merge_queue");
  assert.equal(wait(forward, 0, "feeder"), null);
  assert.deepEqual(forward.flatMap(frame => frame.events.map(event => JSON.parse(event))).filter(event => event.type === "merge_zone_enter").map(event => event.agent_id)[0], "feeder");
});

// R-4 ("off"): a vehicle that cannot enter (a failure that stops it, speed limit 0) and has not reached the zone holds nobody. It stops just short of the hold line (front 14.95 against
// the line at 15); the feeder car arriving later at 10 m/s goes through at speed, with no overrun and no contact. A control case: the planner's own nomination already keeps the
// failed vehicle from owning the entry, and the contender ranking skips it as well.
test("R-4: a failed vehicle short of the merge line holds no other approach (g27-1b)", () => {
  const scene = scenario();
  scene.manifest.closed_loop.behaviour_legacy = "off";
  scene.manifest.closed_loop.boundary_exchange = "synchronous-v1";
  const request = (id, start, speed) => ({ id, type: "car", start_lane_id: start, end_lane_id: "out", desired_mps: 10, entry_speed_mps: speed, entry_front_s_m: 5,
    route_lane_ids: [start, "out"] });
  const world = new CorridorWorld();
  world.reset(scene);
  const frames = [];
  for (let tick = 0; tick < 120; tick++) {
    const action = { target_tick: tick + 1 };
    if (tick === 0) action.arrivals = [request("a-main", "main", 7.3)];
    if (tick === 20) action.arrivals = [request("b-feeder", "feeder", 10)];
    if (tick === 4) action.vehicle_failures = [{ agent_id: "a-main", max_speed_mps: 0 }];
    frames.push(world.step(action));
  }
  const failed = frames.at(-1).observation.agents.find(agent => agent.id === "a-main");
  assert.equal(failed.vehicle_failure.state, "awaiting_recovery");
  assert(failed.s_m + HALF_M < 15 && failed.s_m + HALF_M > 14.8, `stopped inside the contender reach, short of the line: ${failed.s_m + HALF_M}`);
  const speeds = frames.map(frame => frame.observation.agents.find(agent => agent.id === "b-feeder")).filter(Boolean).map(agent => Math.hypot(...agent.velocity_mps));
  assert(speeds.length > 40 && speeds.every(speed => speed > 9.99), "b-feeder goes through at speed");
  const events = frames.flatMap(frame => frame.events);
  assert.equal(events.filter(event => event.type === "merge_zone_enter").map(event => event.agent_id).join(), "b-feeder");
  for (const type of ["merge_overrun", "vehicle_contact", "road_incident_applied", "queue_overrun", "safety_brake"]) {
    assert.equal(events.filter(event => event.type === type).length, 0, type);
  }
});

// BUG 641/642 (a merge-zone twin of the path-conflict admission fix): an admission request whose body is already past the hold line of a zone that the main approach owns does not
// throw and is not admitted into the owned zone: it waits as a pending request until the owner has cleared.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`an admission past the hold line of an owned merge zone waits instead of throwing${suffix}`, () => {
  const scene = scenario();
  scene.manifest.closed_loop.behaviour_legacy = legacy;
  const world = new CorridorWorld();
  restore(world, scene, [active("owner", "main", F(25), 0, "main")]);
  const blocked = world.step({ arrivals: [{ id: "late", type: "car", desired_mps: 10, start_lane_id: "feeder", end_lane_id: "out", entry_front_s_m: 20 }] });
  assert.equal(world.pendingAt("feeder"), 1);
  assert(!blocked.observation.agents.some(agent => agent.id === "late"));
  assert(!blocked.events.some(event => event.type === "merge_zone_enter" && event.agent_id === "late"));
});

// C-AP2 (delegated ruling, 2026-12-02; test 891): 1b-AP at a merge region with no occupant. From the step-start snapshot, by each car's distance to its OWN hold line: exactly one
// contender that can no longer stop (canStopBefore, tau 0, this tick's capability) goes first, and every stoppable contender, the comparator winner included, brakes early
// (stationarySafeSpeed); several that cannot stop: the nomination, request tick, id comparator picks among them, and each records its own overrun. yieldCaps, planRanks and the C++
// batch share the result. a-main (4 m/s, front 2.5 m before the line) wins the comparator (lower id) but can stop; b-feeder (10 m/s, 0.4 m before) cannot. In the second case c-ramp
// (10 m/s, 0.8 m before) cannot stop either: the comparator picks b-feeder among the two, c-ramp records its merge_overrun (held by the winner), a-main still brakes early.
// Before the ruling a-main was capped or not depending on the input order.
function unoccupiedMergeScene(three) {
  const scene = scenario();
  scene.manifest.closed_loop.behaviour_legacy = "off";
  if (three) {
    scene.map.lanes.splice(2, 0, { id: "ramp", centerline_m: [[30, 30, 0], [30, 0, 0]], successors: ["out"], allowed_types: ["car"] });
    scene.map.merge_zones[0].approach_lane_ids.push("ramp");
  }
  return scene;
}
function unoccupiedMergeRun(three, reversed) {
  const rows = [active("a-main", "main", F(12.5), 4, "main"), active("b-feeder", "feeder", F(14.6), 10, "feeder"), ...(three ? [active("c-ramp", "ramp", F(14.2), 10, "ramp")] : [])];
  const world = new CorridorWorld();
  restore(world, unoccupiedMergeScene(three), reversed ? rows.toReversed() : rows);
  return Array.from({ length: 160 }, () => {
    const frame = world.step();
    return { events: frame.events.map(event => JSON.stringify(event)).sort(), agents: frame.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : Number(a.id !== b.id)) };
  });
}
test("C-AP2: at an unoccupied merge region the one vehicle that cannot stop goes first and the stoppable comparator winner brakes early; several: the comparator picks (g27-1b)", () => {
  const runs = {};
  for (const three of [false, true]) {
    const forward = unoccupiedMergeRun(three, false), reversed = unoccupiedMergeRun(three, true);
    // C-OR1: the same frames in either input order over the whole run (160 steps), the convergence included. Before C-OR1 they split at step 15, when b-feeder's body
    // entered out while c-ramp, still on ramp, was the next vehicle bound for out: processed after b-feeder it saw b-feeder's swept body in out (queue), processed before
    // it did not (merge_queue). The step-start owner's predicted sweep is now shared at that merge point (as R-3 at a bare seam).
    assert.deepEqual(forward, reversed, `the same frames in either input order (${three ? "two" : "one"} that cannot stop)`);
    const outcome = run => run.flatMap((frame, tick) => frame.events.map(event => JSON.parse(event)).filter(event => /_overrun$|^vehicle_contact$|^merge_zone_enter$|^despawn$/.test(event.type))
      .map(event => [tick, event.type, event.agent_id, event.reason ?? null].join()));
    assert.deepEqual(outcome(forward).sort(), outcome(reversed).sort());
    runs[three ? "two" : "single"] = forward;
    const events = forward.flatMap(frame => frame.events.map(event => JSON.parse(event)));
    assert.deepEqual(events.filter(event => event.type === "merge_zone_enter").map(event => event.agent_id), ["b-feeder", "a-main"]);
    assert.deepEqual(events.filter(event => /_overrun$|^vehicle_contact$|^safety_brake$/.test(event.type)).map(event => [event.type, event.agent_id, event.reason]),
      three ? [["merge_overrun", "c-ramp", "merge_queue"]] : []);
    assert.deepEqual(events.filter(event => event.type === "despawn" && event.reason === "route_completed").map(event => event.agent_id).sort(), three ? ["a-main", "b-feeder", "c-ramp"] : ["a-main", "b-feeder"]);
    // a-main brakes from the first step (capped: 4.09 m/s, not the free 4.2) and stops short of its line before b-feeder's region is free
    const main = forward.map(frame => frame.agents.find(agent => agent.id === "a-main"));
    assert.ok(Math.abs(Math.hypot(...main[0].velocity_mps) - 4.09) < 0.01, `a-main capped at the first step: ${Math.hypot(...main[0].velocity_mps)}`);
    assert.ok(main.slice(0, 12).every(agent => agent.s_m + HALF_M <= 15 + 1e-9), "a-main stays behind its own hold line");
  }
  if (nativeCore) {
    const env = { ...process.env };
    delete env.JUNCTION_NATIVE_CORE;
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, ["--test-name-pattern=^C-AP2", "--test-reporter=tap", new URL(import.meta.url).pathname], { env: { ...env, C_AP2_DUMP: "1" }, encoding: "utf8", maxBuffer: 1 << 28 });
    const dumped = child.stdout.split("\n").map(line => /^(?:# )?C-AP2 (\{.*)$/.exec(line)?.[1]).find(Boolean);
    assert.ok(dumped, child.stderr);
    assert.deepEqual(JSON.parse(JSON.stringify(runs)), JSON.parse(dumped), "JS equals C++");
  }
  if (process.env.C_AP2_DUMP) console.log(`C-AP2 ${JSON.stringify(runs)}`);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Fixer Q part 3: C-AQ2, C-AF2, C-OR2 (delegated rulings, 2026-12-02). Scenes: approaches converging on "out" at s = 30 (each approach ends there); "off" only.
function convergeScene(approaches, zone, outLength = 70) {
  const lane = (id, centerline_m, successors) => ({ id, centerline_m, successors, allowed_types: ["car"] });
  const ends = { main: [[0, 0, 0], [30, 0, 0]], feeder: [[30, -30, 0], [30, 0, 0]], ramp: [[30, 30, 0], [30, 0, 0]] };
  return { manifest: { schema_version: "0.1", scenario_id: "merge-guard", site_id: "test", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 400,
    closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: "off" } },
  map: { topology_version: "connected-3d-v1", lanes: [...approaches.map(id => lane(id, ends[id], ["out"])), lane("out", [[30, 0, 0], [30 + outLength, 0, 0]], [])],
    movements: [], stop_lines: [], signal_groups: [], merge_zones: [{ target_lane_id: "out", approach_lane_ids: approaches, hold_distance_m: 15, ...zone }] }, arrivals: [] };
}
// runs `steps` steps from the restored rows (in the given or reversed input order); `actions(frames)` gives each step's actions from the frames so far
function convergeRun(scene, rows, reversed, steps, actions = () => ({})) {
  const world = new CorridorWorld();
  world.restoreFlow(scene, { tick: 1, start_lane_id: rows[0].start_lane_id, end_lane_id: "out", active: reversed ? rows.toReversed() : rows, pending: [] });
  const frames = [];
  for (let step = 0; step < steps; step++) {
    const frame = world.step(actions(frames));
    frames.push({ events: frame.events.map(event => JSON.stringify(event)).sort(), agents: frame.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : Number(a.id !== b.id)) });
    if (frame.done) break;
  }
  return frames;
}
const eventsOf = frames => frames.flatMap((frame, step) => frame.events.map(event => ({ ...JSON.parse(event), step })));
const frontOf = (frame, id) => { const agent = frame.agents.find(row => row.id === id); return agent && (agent.lane_id === "out" ? 30 : 0) + agent.s_m + HALF_M; };
const speedOf = (frame, id) => Math.hypot(...frame.agents.find(row => row.id === id).velocity_mps);
// JS equals C++: the same runs from a child process on the JavaScript core
function assertJsEqualsNative(name, runs) {
  if (process.env.MERGE_Q3_DUMP === name) console.log(`${name} ${JSON.stringify(runs)}`);
  if (!nativeCore) return;
  const env = { ...process.env, MERGE_Q3_DUMP: name };
  delete env.JUNCTION_NATIVE_CORE;
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, [`--test-name-pattern=^${name}`, "--test-reporter=tap", new URL(import.meta.url).pathname], { env, encoding: "utf8", maxBuffer: 1 << 28 });
  const dumped = child.stdout.split("\n").map(line => line.replace(/^# /, "")).find(line => line.startsWith(`${name} `))?.slice(name.length + 1);
  assert.ok(dumped, child.stderr);
  assert.deepEqual(JSON.parse(JSON.stringify(runs)), JSON.parse(dumped), "JS equals C++");
}
const convergeRows = (three) => [...(three ? [active("a-main", "main", F(12.5), 4, "main")] : []), active("b-feeder", "feeder", F(14.6), 10, "feeder"),
  active("c-ramp", "ramp", F(14.2), 10, "ramp")];

// C-AQ2 (T3-A, a 1b-AQ analogue): in an approach-following zone the approach region runs across the seam and a vehicle already past its entry line had no merge line at all, so
// c-ramp (its exogenous merge_overrun at step 0: it cannot stop for b-feeder, the step-start winner) drove on at 10 m/s and met b-feeder at the seam (a model-onset queue_overrun
// and vehicle_contact). Now a non-owner of another approach that has crossed its entry line yields at its own seam from the step start, braking at capability, until the
// step-start owner's rear is past its seam by the yielding vehicle's standstill gap. Every following envelope, both input orders, JS and C++: no model-onset overrun, no contact,
// the exogenous merge_overrun kept, all three cars complete.
test("C-AQ2: a non-owner inside an approach-following region yields at its own seam; no model-onset overrun or contact under any envelope (g27-1b)", () => {
  const runs = {};
  for (const envelope of [undefined, "same_approach", "stop_safe", "continue_if_committed", "alternate_when_waiting"]) {
    const scene = () => convergeScene(["main", "feeder", "ramp"], { mode: "approach_following", ...(envelope && { approach_following_brake_envelope: envelope }) });
    const forward = convergeRun(scene(), convergeRows(true), false, 200), reversed = convergeRun(scene(), convergeRows(true), true, 200);
    assert.deepEqual(forward, reversed, `${envelope}: the same frames in either input order`);
    const events = eventsOf(forward);
    assert.deepEqual(events.filter(event => /_overrun$|^vehicle_contact$|^safety_brake$/.test(event.type)).map(event => [event.step, event.type, event.agent_id, event.reason, event.onset]),
      [[0, "merge_overrun", "c-ramp", "merge_queue", "exogenous"]], `${envelope}`);
    assert.equal(physicalOverruns(events, "model"), 0);
    assert.deepEqual(events.filter(event => event.type === "despawn" && event.reason === "route_completed").map(event => event.agent_id).sort(), ["a-main", "b-feeder", "c-ramp"]);
    // c-ramp's front stays behind its own seam until b-feeder's rear is past the seam by c-ramp's standstill gap
    const gap = corridorVehicleSpacing("car").gap_m;
    for (const [step, frame] of forward.entries()) if (step && frontOf(forward[step - 1], "b-feeder") - CAR_LENGTH_M - 30 < gap - 1e-9) {
      assert.ok(frontOf(frame, "c-ramp") <= 30 + 1e-9, `${envelope} step ${step}: c-ramp past its seam`);
    }
    runs[envelope ?? "none"] = forward;
  }
  assertJsEqualsNative("C-AQ2: a non-owner", runs);
});

// C-AQ2 release boundary: the seam line binds a non-owner until the owner's rear is past the seam by the yielding vehicle's standstill gap (car 1.7 m), not by the region's outlet
// clearance. c-ramp (its exogenous merge_overrun at step 0) brakes for its seam as the solver needs to.
//  - Outlet clearance 6 m (> gap): released at the first step start with b-feeder's rear 1.97 m past the seam, while b-feeder still owns the region (its rear is inside the 6 m
//    clearance): c-ramp, braking until then, accelerates from that step.
//  - Outlet clearance 0.5 m (< gap): at the step start with the rear 0.97 m past, b-feeder has left the region and c-ramp is its owner, which C-AQ2 does not constrain. From then
//    car following on b-feeder's body in out keeps c-ramp's front behind its seam until the rear is 1.7 m past (asserted below); the seam line itself ends with the ownership.
test("C-AQ2: the seam hold releases at the yielding vehicle's standstill gap, whatever the outlet clearance (g27-1b)", () => {
  const gap = corridorVehicleSpacing("car").gap_m, runs = {};
  for (const clearance of [6, 0.5]) {
    const frames = convergeRun(convergeScene(["feeder", "ramp"], { mode: "approach_following", outlet_clearance_m: clearance }), convergeRows(false), false, 80);
    const past = step => frontOf(frames[step - 1], "b-feeder") - CAR_LENGTH_M - 30; // b-feeder's rear past its seam at the start of `step`
    const release = frames.findIndex((frame, step) => step > 0 && past(step) >= gap - 1e-9);
    // until the rear is a standstill gap past the seam, c-ramp's front never passes its own seam
    for (let step = 1; step < release; step++) assert.ok(frontOf(frames[step], "c-ramp") <= 30 + 1e-9, `${clearance}: c-ramp behind its seam at step ${step}`);
    if (clearance > gap) {
      for (let step = release - 3; step < release; step++) assert.ok(speedOf(frames[step], "c-ramp") < speedOf(frames[step - 1], "c-ramp"), `held at step ${step}`);
      assert.ok(speedOf(frames[release], "c-ramp") > speedOf(frames[release - 1], "c-ramp"), `released at step ${release}`);
      assert.ok(past(release) < clearance, "released while the owner's rear is still inside the outlet clearance");
    } else assert.ok(past(release - 1) >= clearance && past(release - 1) < gap, "a step start with the rear past the clearance but not the gap");
    assert.equal(eventsOf(frames).filter(event => /_overrun$|^vehicle_contact$/.test(event.type) && event.onset === "model").length, 0);
    runs[clearance] = frames;
  }
  assertJsEqualsNative("C-AQ2: the seam hold", runs);
});

// C-AF2 (T3-B, application of 1b-AF): an exclusive zone; lead (on out, the step-start owner) and two cars that cannot stop for it (b-feeder ranks 0, c-ramp 1). Whether a vehicle is
// held by the line is judged against the immutable step-start owner snapshot, so an in-step handover to c-ramp (processed first, it overruns and takes the region from lead) no longer
// lifts b-feeder's line: both record one exogenous merge_overrun, and the existing order gives the reservation to b-feeder alone. Before, with c-ramp first, b-feeder recorded none.
test("C-AF2: a line held at the step start stays held after an in-step handover; both overruns are recorded in either order (g27-1b)", () => {
  const scene = () => convergeScene(["feeder", "ramp"], {}, 100);
  const rows = [...convergeRows(false), active("lead", "out", 6, 8, "out")];
  const forward = convergeRun(scene(), rows, false, 120), reversed = convergeRun(scene(), rows, true, 120);
  assert.deepEqual(forward, reversed, "the same frames in either input order");
  const events = eventsOf(forward);
  assert.deepEqual(events.filter(event => /_overrun$|^vehicle_contact$|^safety_brake$|^merge_zone_enter$/.test(event.type))
    .map(event => [event.step, event.type, event.agent_id, event.reason ?? null, event.onset ?? null]).sort(),
  [[0, "merge_overrun", "b-feeder", "merge_queue", "exogenous"], [0, "merge_overrun", "c-ramp", "merge_queue", "exogenous"], [0, "merge_zone_enter", "b-feeder", null, null]]);
  assertJsEqualsNative("C-AF2: a line held", { forward });
});

// C-OR2: the C-OR1 predicted sweep of the merge owner is bounded by this step's caps, gate lines and entry denial before it is written onto out. Paired cases on the C-AQ2 scene (c-ramp
// overran at step 0 and waits at its own seam while b-feeder owns the region):
//  - stop: b-feeder creeps to 0.015 m before its seam under speed caps and is held there (cap 0, it can stop). No sweep is written onto out, so c-ramp stays held by its seam line
//    (merge_queue); the unbounded sweep (one free step, 0.02 m) put a phantom body onto out and c-ramp reported queue.
//  - overrun: b-feeder (released, then capped to 0 within 0.5 m of its seam at about 3 m/s) cannot stop even at capability: the reachable sweep is still written and U9 stands
//    (it enters out), so c-ramp at its seam sees the same body whichever is processed first.
test("C-OR2: the merge owner's predicted sweep is bounded by its caps and lines; a line it cannot stop for leaves the reachable sweep (g27-1b)", () => {
  const scene = () => convergeScene(["feeder", "ramp"], { mode: "approach_following" });
  const capAt = (frames, cap) => cap === Infinity ? {} : { speed_caps: [{ agent_id: "b-feeder", max_speed_mps: cap }] };
  const stop = frames => { const front = frames.length ? frontOf(frames.at(-1), "b-feeder") : 0; return capAt(frames, front > 29.985 ? 0 : front > 29 ? 0.15 : 1); };
  const go = frames => { const front = frames.length ? frontOf(frames.at(-1), "b-feeder") : 0; return capAt(frames, frames.length < 60 ? 1 : front > 29.5 ? 0 : Infinity); };
  const runs = {};
  for (const [name, actions, steps] of [["stop", stop, 150], ["overrun", go, 90]]) {
    const forward = convergeRun(scene(), convergeRows(false), false, steps, actions), reversed = convergeRun(scene(), convergeRows(false), true, steps, actions);
    assert.deepEqual(forward, reversed, `${name}: the same frames in either input order`);
    assert.deepEqual(eventsOf(forward).filter(event => /_overrun$|^vehicle_contact$|^safety_brake$/.test(event.type)).map(event => [event.step, event.type, event.agent_id, event.onset]),
      [[0, "merge_overrun", "c-ramp", "exogenous"]], name);
    runs[name] = forward;
  }
  // Re-pinned by C-AQ7 (controller ruling 2026-12-03; c-ramp's front was asserted at 30, its seam): front = 30 is geometrically infeasible with 0 contacts (planar body,
  // head-on). C-AQ7 holds a non-owner seam yielder at its whole-body clearance point; 2026-12-03. Here that point is 30 - HALF_M: b-feeder's body at its part boundary
  // (still along feeder) reaches HALF_M past the convergence point.
  // stop: b-feeder is held 0.015 m before its seam from step 119 and never enters out; c-ramp, at rest on its clearance point, stays held by its seam yield (merge_queue)
  const held = runs.stop.slice(119);
  assert.ok(held.every(frame => frame.agents.find(agent => agent.id === "b-feeder").lane_id === "feeder" && Math.abs(frontOf(frame, "b-feeder") - 29.985) < 1e-6));
  assert.ok(held.every(frame => frame.agents.find(agent => agent.id === "c-ramp").wait_reason === "merge_queue" && Math.abs(frontOf(frame, "c-ramp") - (30 - HALF_M)) < 1e-6));
  // overrun: capped to 0 within 0.5 m of its seam, b-feeder still crosses it (braking at capability); c-ramp waits on its clearance point until then
  const capped = runs.overrun.findIndex((frame, step) => step >= 60 && frontOf(frame, "b-feeder") > 29.5) + 1;
  assert.ok(capped > 60 && frontOf(runs.overrun[capped], "b-feeder") > 30, `b-feeder crosses its seam at step ${capped}`);
  assert.ok(speedOf(runs.overrun[capped], "b-feeder") < speedOf(runs.overrun[capped - 1], "b-feeder"));
  assert.ok(Math.abs(frontOf(runs.overrun[capped - 1], "c-ramp") - (30 - HALF_M)) < 1e-6, "c-ramp is at its clearance point when b-feeder crosses");
  assertJsEqualsNative("C-OR2: the merge owner", runs);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Fixer Q parts 4 and 5: C-AF3, C-ON2, C-AQ4 (delegated rulings, 2026-12-02). The same converging scenes; "off" only.
// runs like convergeRun and also records the overrun owners of the merge regions after each step (the exact checkpoint's region_owners)
function ownedRun(scene, rows, reversed, steps, actions = () => ({})) {
  const world = new CorridorWorld();
  world.restoreFlow(scene, { tick: 1, start_lane_id: rows[0].start_lane_id, end_lane_id: "out", active: reversed ? rows.toReversed() : rows, pending: [] });
  const frames = [];
  for (let step = 0; step < steps; step++) {
    const frame = world.step(actions(frames));
    frames.push({ events: frame.events.map(event => JSON.stringify(event)).sort(), agents: frame.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : Number(a.id !== b.id)),
      owners: world.checkpointExactFlow().region_owners?.merge ?? [] });
    if (frame.done) break;
  }
  return frames;
}
const keyEvents = frames => eventsOf(frames).filter(event => /_overrun$|^vehicle_contact$|^safety_brake$|^merge_zone_enter$/.test(event.type))
  .map(event => [event.step, event.type, event.agent_id ?? event.follower_id, event.reason ?? null, event.onset ?? null]);
const completed = frames => eventsOf(frames).filter(event => event.type === "despawn" && event.reason === "route_completed").map(event => event.agent_id).sort();
// the footprint audit's overlapping pairs over a run's frames
const auditPairs = frames => { const audit = createCorridorFootprintAudit(); for (const frame of frames) audit.step(frame.agents); return audit.result().unique_vehicle_pairs; };
// C-CD1 detector completeness: the frames' overlapping pairs (the audit's conditions: distinct lanes, overlapping planar footprints, overlapping heights) that have no
// vehicle_contact event for that pair at or before the overlap frame
const unreported = frames => {
  const touched = new Set(), missed = [];
  for (const [step, frame] of frames.entries()) {
    for (const event of frame.events.map(row => JSON.parse(row))) if (event.type === "vehicle_contact") touched.add([event.follower_id, event.leader_id].sort().join("|"));
    for (const [index, a] of frame.agents.entries()) for (const b of frame.agents.slice(index + 1)) {
      if (a.lane_id === b.lane_id || a.position_m[2] >= b.position_m[2] + (b.height_m ?? 1.5) || b.position_m[2] >= a.position_m[2] + (a.height_m ?? 1.5)) continue;
      const key = [a.id, b.id].sort().join("|");
      if (!touched.has(key) && footprintsOverlap(footprint(a), footprint(b))) missed.push(`${step}:${key}`);
    }
  }
  return missed;
};

// C-AF3 (review I1, application of 1b-AF/C-AF2), stoppable fixture: a-main (front 14.6 m, 10 m/s) ranks 0 and enters at step 0; b-feeder (front 12 m, 4 m/s) cannot reach its line
// this step, so it is unranked, and it can stop. In "off" a driving vehicle reads only the step-start owner (else the step-start winner by rank), never the live owner: the same
// frames and overrun owners in either order, JS and C++, in every mode; b-feeder stops and enters once a-main has cleared, with no overrun. A scan of the round 3 code
// (a-main front 12 to 14.6 m at 2 to 10 m/s, b-feeder front 5 to 13 m at 1 to 9 m/s, every mode) found no order dependence for a b-feeder that can stop at step 0 (yieldCaps
// already holds it then), so this fixture does not discriminate C-AF3; the next test does.
test("C-AF3: the entry hold reads only the step-start owner; a stoppable rival, the same frames in either order and both backends, every mode (g27-1b)", () => {
  const rows = [active("a-main", "main", F(14.6), 10, "main"), active("b-feeder", "feeder", F(12), 4, "feeder")];
  const runs = {};
  for (const mode of ["exclusive", "approach_following", "predictive_zipper"]) {
    const scene = () => convergeScene(["main", "feeder"], { mode });
    const forward = ownedRun(scene(), rows, false, 200), reversed = ownedRun(scene(), rows, true, 200);
    assert.deepEqual(forward, reversed, `${mode}: the same frames and owners in either input order`);
    assert.deepEqual(keyEvents(forward), [[0, "merge_zone_enter", "a-main", null, null], [25, "merge_zone_enter", "b-feeder", null, null]], mode);
    assert.deepEqual(completed(forward), ["a-main", "b-feeder"], mode);
    runs[mode] = forward;
  }
  assertJsEqualsNative("C-AF3: the entry hold", runs);
});

// C-AF3, the discriminating check (the reviewer's probe: b-feeder front 12 m at 10 m/s cannot stop): before C-AF3 its hold read the live owner too, so whether a-main had already
// entered when b-feeder was processed decided its line at step 0 (forward an exogenous merge_overrun at 3 and contact at 19, reversed both model). Only the order independence
// is asserted here (both orders the same frames and owners, JS equals C++, every mode); it fails before C-AF3. The outcome is a T3 diagnostic, the todo below.
const af3Probe = () => [active("a-main", "main", F(14.6), 10, "main"), active("b-feeder", "feeder", F(12), 10, "feeder")];
test("C-AF3: an unstoppable unranked rival gets the same frames in either order and both backends, every mode (g27-1b)", () => {
  const runs = {};
  for (const mode of ["exclusive", "approach_following", "predictive_zipper"]) {
    const scene = () => convergeScene(["main", "feeder"], { mode });
    const forward = ownedRun(scene(), af3Probe(), false, 130), reversed = ownedRun(scene(), af3Probe(), true, 130);
    assert.deepEqual(forward, reversed, `${mode}: the same frames and owners in either input order`);
    runs[mode] = forward;
  }
  assertJsEqualsNative("C-AF3: an unstoppable", runs);
});

// C-AQ5 (round 6; it was the round 5 T3 diagnostic): b-feeder overruns at 3 (model: no constraint was in force at step 0, table 4.8) and takes the region (U9). a-main, the old
// owner, is the body it yields to: b-feeder brakes for its whole-body clearance point (29.11 m on its route, reachable from step 4: 13.35 m ahead at 8.8 m/s, capability 4 m/s2)
// and, in exclusive and predictive_zipper, b-feeder's hold on a-main at a-main's seam (the target-lane region start, corridor-merge-guard roomAhead) is lifted. Before, a-main
// was held at its seam and b-feeder, the owner, had no line, so the bodies met at the merge point at 19 in exclusive and predictive_zipper. Every mode, both input orders, JS equals
// C++: the model merge_overrun at 3 stays (U8), no contact, no overlapping footprints, both complete.
test("C-AF3/C-AQ5: the unstoppable rival's takeover ends in no contact in every mode (g27-1b)", () => {
  const runs = {};
  for (const mode of ["exclusive", "approach_following", "predictive_zipper"]) {
    const scene = () => convergeScene(["main", "feeder"], { mode });
    const forward = ownedRun(scene(), af3Probe(), false, 130), reversed = ownedRun(scene(), af3Probe(), true, 130);
    assert.deepEqual(forward, reversed, `${mode}: the same frames and owners in either input order`);
    assert.deepEqual(keyEvents(forward), [[0, "merge_zone_enter", "a-main", null, null], [3, "merge_overrun", "b-feeder", "merge_queue", "model"],
      [3, "merge_zone_enter", "b-feeder", null, null]], mode);
    assert.equal(auditPairs(forward), 0, `${mode}: no overlapping footprints`);
    assert.deepEqual([...unreported(forward), ...unreported(reversed)], [], `${mode}: every overlapping pair has a contact event (C-CD1)`);
    assert.deepEqual(completed(forward), ["a-main", "b-feeder"], mode);
    runs[mode] = forward;
  }
  assertJsEqualsNative("C-AF3/C-AQ5: the unstoppable", runs);
});

// probe 5 of the round 3 review: b-feeder is held at rest (speed cap 0) with its front at 29.99 m, inside the region it owns; c-ramp (front 14.9 m, 10 m/s) cannot stop for it,
// overruns at step 0 (exogenous) and takes the region (U9). At step 0 c-ramp is about 14.2 m from b-feeder's body and needs about 11.5 m: the contact that followed was avoidable.
const probe5Rows = (front, bFront = 29.99) => [active("b-feeder", "feeder", F(bFront), 0, "feeder"), active("c-ramp", "ramp", F(front), 10, "ramp")];
const capFor = (steps) => frames => frames.length < steps ? { speed_caps: [{ agent_id: "b-feeder", max_speed_mps: 0 }] } : {};

// C-AQ4 (replaces C-AQ3), approach_following: the C-AQ3 trigger (an overrunning owner that has not crossed its seam while another approach's body occupies the region) and priority
// (the body most advanced towards its seam, then the lower id; its body is the convergence sweep). The yielding taker's braking target is the front position where its whole body
// stays clear of the priority body's remaining swept path through the merge (until the priority's rear is a standstill gap past its seam), reachable at this tick's capability;
// none when it cannot reach one. Probe 5 with b-feeder held (60 steps), and with b-feeder at rest at 29.99, 25 and 20 m released at step 40: no contact, no model-onset physical
// overrun, no overlapping footprints, both complete after a release, the same frames in either order, JS equals C++. The C-AQ2 scene keeps 0 overlapping pairs.
test("C-AQ4: an overrunning taker stops clear of the priority body's path through the merge; no contact in probe 5 or its releases (g27-1b)", () => {
  const scene = () => convergeScene(["feeder", "ramp"], { mode: "approach_following" });
  const runs = {};
  for (const [name, bFront, steps, cap] of [["held", 29.99, 60, 60], ["29.99", 29.99, 200, 40], ["25", 25, 200, 40], ["20", 20, 200, 40]]) {
    const forward = ownedRun(scene(), probe5Rows(14.9, bFront), false, steps, capFor(cap)), reversed = ownedRun(scene(), probe5Rows(14.9, bFront), true, steps, capFor(cap));
    assert.deepEqual(forward, reversed, `${name}: the same frames and owners in either input order`);
    assert.deepEqual(keyEvents(forward).filter(([, type]) => type !== "merge_zone_enter"), [[0, "merge_overrun", "c-ramp", "merge_queue", "exogenous"]], name);
    assert.deepEqual(forward[1].owners, [["out", "c-ramp", "exogenous"]], `${name}: c-ramp took the region (U9 kept)`);
    assert.equal(physicalOverruns(eventsOf(forward), "model"), 0, name);
    assert.equal(auditPairs(forward), 0, `${name}: no overlapping footprints`);
    assert.deepEqual([...unreported(forward), ...unreported(reversed)], [], `${name}: every overlapping pair has a contact event (C-CD1)`);
    if (cap < steps) assert.deepEqual(completed(forward), ["b-feeder", "c-ramp"], name);
    else assert.ok(frontOf(forward.at(-1), "c-ramp") < 30 - 1 && speedOf(forward.at(-1), "c-ramp") === 0, `${name}: c-ramp waits clear of the merge`);
    runs[name] = forward;
  }
  const aq2 = convergeRun(convergeScene(["main", "feeder", "ramp"], { mode: "approach_following" }), convergeRows(true), false, 200);
  assert.equal(auditPairs(aq2), 0, "the C-AQ2 scene: no overlapping footprints");
  assertJsEqualsNative("C-AQ4: an overrunning taker", runs);
});

// C-AQ5 (extends C-AQ4 to exclusive and predictive_zipper): the same trigger, priority and whole-body clearance point, located from each vehicle's path-to-target-lane boundary
// (an exclusive or zipper approach region ends at the seam), at this tick's capability, from the step-start state. While the taker has a reachable clearance point the hold it
// puts on the priority body (the step-start owner's hold at the target-lane region start) is lifted, and in predictive_zipper the release forecast is the priority body's. Probe 5
// (c-ramp's exogenous merge_overrun at step 0, U9 takeover) with b-feeder held (60 steps) and released at step 40 from 29.99, 25 and 20 m: no contact, no model-onset physical
// overrun, no overlapping footprints, both complete after a release, the same frames in either order, JS equals C++. Before, c-ramp met b-feeder at 15 (model).
test("C-AQ5: in exclusive and predictive_zipper zones an overrunning taker stops clear of the priority body; no contact in probe 5 or its releases (g27-1b)", () => {
  const runs = {};
  for (const mode of ["exclusive", "predictive_zipper"]) {
    const scene = () => convergeScene(["feeder", "ramp"], { mode });
    for (const [name, bFront, steps, cap] of [["held", 29.99, 60, 60], ["29.99", 29.99, 200, 40], ["25", 25, 200, 40], ["20", 20, 200, 40]]) {
      const forward = ownedRun(scene(), probe5Rows(14.9, bFront), false, steps, capFor(cap)), reversed = ownedRun(scene(), probe5Rows(14.9, bFront), true, steps, capFor(cap));
      assert.deepEqual(forward, reversed, `${mode} ${name}: the same frames and owners in either input order`);
      assert.deepEqual(keyEvents(forward).filter(([, type]) => type !== "merge_zone_enter"), [[0, "merge_overrun", "c-ramp", "merge_queue", "exogenous"]], `${mode} ${name}`);
      assert.deepEqual(forward[1].owners, [["out", "c-ramp", "exogenous"]], `${mode} ${name}: c-ramp took the region (U9 kept)`);
      assert.equal(physicalOverruns(eventsOf(forward), "model"), 0, `${mode} ${name}`);
      assert.equal(auditPairs(forward), 0, `${mode} ${name}: no overlapping footprints`);
      assert.deepEqual([...unreported(forward), ...unreported(reversed)], [], `${mode} ${name}: every overlapping pair has a contact event (C-CD1)`);
      if (cap < steps) assert.deepEqual(completed(forward), ["b-feeder", "c-ramp"], `${mode} ${name}`);
      else assert.ok(frontOf(forward.at(-1), "c-ramp") < 30 - 1 && speedOf(forward.at(-1), "c-ramp") === 0, `${mode} ${name}: c-ramp waits clear of the merge`);
      runs[`${mode} ${name}`] = forward;
    }
  }
  assertJsEqualsNative("C-AQ5: in exclusive", runs);
});

// C-AQ5, the guard decisions in isolation (step-start snapshot, no world): an exclusive and a predictive_zipper zone, b-feeder the overrunning owner (front 20 m at 6 m/s, seam
// 30 m), a-main of the other approach inside the region (front 28 m at 10 m/s). With a reachable clearance point b-feeder yields at it and a-main has no merge line (the owner's
// hold at a-main's seam is lifted). In predictive_zipper the release forecast is a-main's (its rear clears the seam plus the outlet clearance: (30 + 4 - 23.5) / 10 s), not the
// yielding owner's. b-feeder at 10 m/s, 3 m before the point, cannot reach it: no line, the hold on a-main stays (at its seam, 2 m ahead) and b-feeder predicts the release.
test("C-AQ5: the lifted hold, the taker's clearance line and the zipper release forecast follow the body that goes first (g27-1b)", () => {
  const lane = (id, centerline_m) => ({ id, centerline_m, successors: ["out"], allowed_types: ["car"] });
  const profile = { acceleration: 2, length: 4.5, gap: 2 };
  for (const mode of ["exclusive", "predictive_zipper"]) {
    const map = { lanes: [lane("main", [[0, 0, 0], [30, 0, 0]]), lane("feeder", [[30, -30, 0], [30, 0, 0]]),
      { id: "out", centerline_m: [[30, 0, 0], [100, 0, 0]], successors: [], allowed_types: ["car"] }], movements: [], stop_lines: [], signal_groups: [],
    merge_zones: [{ target_lane_id: "out", approach_lane_ids: ["main", "feeder"], hold_distance_m: 15, mode }] };
    const buildRoute = compileRoutes(map);
    const car = (id, lane, front, speed) => ({ id, route: buildRoute([lane, "out"]), type: "car", position: front - 2.25, speed, cruise: 10, profile, tick: 1 });
    const decide = (feederFront, feederSpeed) => {
      const guard = compileMergeGuard(map, buildRoute, 1e-8);
      const main = car("a-main", "main", 28, 10), feeder = car("b-feeder", "feeder", feederFront, feederSpeed);
      const owners = new Map([["out", { id: "b-feeder", source: undefined, shared: false, overran: true }]]);
      // the clearance geometry: b-feeder's front is clear of a-main's path up to 1 m before its seam
      guard.planYields(owners, [main, feeder], 0.1, () => 4, (first, at) => first.id === "b-feeder" && at + 2.25 > 29);
      const forecast = guard.planZipper?.(owners, [main, feeder], 0.1, () => true, () => true);
      guard.planRanks(undefined, [main, feeder], 0.1, undefined, () => 4, owners);
      return { main: guard.roomAhead(owners, main, 28, 40), feeder: guard.roomAhead(owners, feeder, feederFront, 40), forecast: forecast?.clearances.get("out") };
    };
    const yielding = decide(20, 6);
    assert.equal(yielding.main, Infinity, `${mode}: the hold on a-main is lifted`);
    assert.ok(Math.abs(yielding.feeder - 9) < 1e-6, `${mode}: b-feeder yields at its clearance point (29 m): ${yielding.feeder}`);
    const doomed = decide(26, 10);
    assert.ok(Math.abs(doomed.main - 2) < 1e-9, `${mode}: no reachable point, a-main stays held at its seam: ${doomed.main}`);
    assert.equal(doomed.feeder, Infinity, `${mode}: no line for a taker that cannot reach its point`);
    if (mode === "predictive_zipper") {
      assert.ok(Math.abs(yielding.forecast - (30 + MERGE_OUTLET_CLEARANCE_M - 23.5) / 10) < 1e-9, `the release forecast is a-main's: ${yielding.forecast}`);
      assert.ok(Math.abs(doomed.forecast - (30 + MERGE_OUTLET_CLEARANCE_M - 21.5) / 10) < 1e-9, `the taker that cannot yield predicts it: ${doomed.forecast}`);
    }
  }
});

// C-AQ3/C-AQ4, the priority among several bodies (without a geometry callback the guard falls back to the seams, so this checks the priority alone): c-ramp owns the region by overrunning (front 20 m, before its seam at 30 m) while a-main and b-feeder, two other approaches, are inside.
// The body most advanced towards its own seam has the priority (no line), then the lower id; every other vehicle, the owner included, yields at its own seam. An ordinary owner
// (not an overrun) or a taker past its seam keeps the C-AQ2 priority. One vehicle always has no line, so the region never deadlocks.
test("C-AQ4: one seam priority among several bodies: the most advanced, then the lower id; an ordinary owner keeps it (g27-1b)", () => {
  const lane = (id, centerline_m) => ({ id, centerline_m, successors: ["out"], allowed_types: ["car"] });
  const map = { lanes: [lane("main", [[0, 0, 0], [30, 0, 0]]), lane("feeder", [[30, -30, 0], [30, 0, 0]]), lane("ramp", [[30, 30, 0], [30, 0, 0]]),
    { id: "out", centerline_m: [[30, 0, 0], [100, 0, 0]], successors: [], allowed_types: ["car"] }], movements: [], stop_lines: [], signal_groups: [],
  merge_zones: [{ target_lane_id: "out", approach_lane_ids: ["main", "feeder", "ramp"], hold_distance_m: 15, mode: "approach_following" }] };
  const buildRoute = compileRoutes(map);
  const profile = { acceleration: 2, length: 4.5, gap: 2 };
  const car = (id, lane, front) => ({ id, route: buildRoute([lane, "out"]), type: "car", position: front - 2.25, speed: 0, cruise: 10, profile, tick: 1 });
  const rooms = (fronts, owner) => {
    const guard = compileMergeGuard(map, buildRoute, 1e-8);
    const agents = [car("a-main", "main", fronts[0]), car("b-feeder", "feeder", fronts[1]), car("c-ramp", "ramp", fronts[2])];
    const owners = new Map([["out", owner]]);
    guard.planRanks(undefined, agents, 0.1, undefined, undefined, owners);
    return Object.fromEntries(agents.map(agent => [agent.id, guard.roomAhead(owners, agent, agent.position + 2.25, 40)]));
  };
  const taker = { id: "c-ramp", source: "ramp", shared: false, overran: true };
  const near = (actual, expected) => Object.entries(expected).every(([id, room]) => room === Infinity ? actual[id] === Infinity : Math.abs(actual[id] - room) < 1e-9);
  let actual = rooms([25, 27, 20], taker);
  assert.ok(near(actual, { "a-main": 5, "b-feeder": Infinity, "c-ramp": 10 }), `b-feeder, the most advanced, has the priority: ${JSON.stringify(actual)}`);
  actual = rooms([27, 27, 20], taker);
  assert.ok(near(actual, { "a-main": Infinity, "b-feeder": 3, "c-ramp": 10 }), `a tie: the lower id: ${JSON.stringify(actual)}`);
  actual = rooms([25, 27, 20], { ...taker, overran: false });
  assert.ok(near(actual, { "a-main": 5, "b-feeder": 3, "c-ramp": Infinity }), `an ordinary owner keeps the C-AQ2 priority: ${JSON.stringify(actual)}`);
  actual = rooms([25, 27, 31], taker);
  assert.ok(near(actual, { "a-main": 5, "b-feeder": 3, "c-ramp": Infinity }), `a taker past its seam keeps the priority: ${JSON.stringify(actual)}`);
});

// Review C1 (round 7, pre-existing since C-AF3): exclusive and predictive_zipper (approach_following as the control), hold 15 m. b-feeder is the step-start owner, moving across its
// seam (front 29.6 m at 5 m/s, 29.2 m at 8 m/s, or at rest uncapped at 29.99 m); c-ramp, 0.1 m before the hold line at 10 m/s, overruns at step 0 and takes the region in the step.
// b-feeder is not held (the step-start snapshot reads its own ownership) and enters the target-lane region. With c-ramp processed first that entry met the in-step owner c-ramp and
// threw (JS "Overlapping merge zone footprints", C++ "Unable to advance centered road batch"). Now an entry by a vehicle the step-start snapshot did not hold into a region an
// overrunner took in this step is tolerated (the in-step owner keeps the reservation); every other co-entry still throws. Both orders: the same frames and owners, no contact, no
// overlapping footprints, both complete; JS equals C++.
test("Review C1: a moving step-start owner and an overrunning taker on the takeover tick, either order, every mode (g27-1b)", () => {
  const runs = {};
  for (const mode of ["exclusive", "predictive_zipper", "approach_following"]) {
    const scene = () => convergeScene(["feeder", "ramp"], { mode });
    for (const [bFront, bSpeed] of [[29.6, 5], [29.2, 8], [29.99, 0]]) {
      const rows = [active("b-feeder", "feeder", F(bFront), bSpeed, "feeder"), active("c-ramp", "ramp", F(14.9), 10, "ramp")];
      const forward = ownedRun(scene(), rows, false, 200), reversed = ownedRun(scene(), rows, true, 200);
      assert.deepEqual(forward, reversed, `${mode} ${bFront}: the same frames and owners in either input order`);
      assert.deepEqual(keyEvents(forward).filter(([, type]) => type !== "merge_zone_enter"), [[0, "merge_overrun", "c-ramp", "merge_queue", "exogenous"]], `${mode} ${bFront}`);
      assert.equal(auditPairs(forward), 0, `${mode} ${bFront}: no overlapping footprints`);
      assert.deepEqual([...unreported(forward), ...unreported(reversed)], [], `${mode} ${bFront}: every overlapping pair has a contact event (C-CD1)`);
      assert.deepEqual(completed(forward), ["b-feeder", "c-ramp"], `${mode} ${bFront}`);
      runs[`${mode} ${bFront}`] = forward;
    }
  }
  assertJsEqualsNative("Review C1: a moving", runs);
});

// C-AQ6 (round 7): when the taker's whole-body clearance point cannot be reached this tick, its stop target is the same-pair contact boundary predicted from the step-start
// snapshot (the priority body at its step-start pose), re-evaluated every step (the clearance point takes over as soon as it can be reached); when neither can be reached it
// brakes at capability (a speed cap 0, no position line). Without a reachable clearance point the taker still goes first: the owner's hold on the priority body stays, and so do
// the C-OR1 sweep and the zipper forecast. The gap band of round 6 (probe 5, b-feeder held at rest at 29.99 m or at 25 m, c-ramp 0.1 m before hold lines of 8 to 14 m at 10 m/s,
// overrunning on its way): every mode, both orders, JS equals C++: no contact (before, a model contact at 29.99 m in every mode). b-feeder at 25 m: c-ramp passes, both complete.
// At 29.99 m c-ramp stops short of b-feeder, which then cannot move without touching it: a stand-off after b-feeder's release (C-LV1, a liveness gap handed to G26; the todo below).
test("C-AQ6: without a reachable clearance point the taker stops at the contact boundary; no contact in the gap band, every mode (g27-1b)", () => {
  const runs = {};
  for (const mode of ["exclusive", "predictive_zipper", "approach_following"]) {
    for (const [hold, front] of [[14, 15.9], [12, 16], [10, 17], [8, 17]]) {
      const scene = () => convergeScene(["feeder", "ramp"], { mode, hold_distance_m: hold });
      for (const bFront of [29.99, 25]) {
        const forward = ownedRun(scene(), probe5Rows(front, bFront), false, 200, capFor(40)), reversed = ownedRun(scene(), probe5Rows(front, bFront), true, 200, capFor(40));
        const name = `${mode} hold ${hold} b-feeder ${bFront}`;
        // approach_following keeps a pre-existing order dependence of b-feeder's wait reason in this band (review M3, a 7E inventory item): its events and poses are compared
        if (mode === "approach_following") assert.deepEqual(forward.map(frame => [frame.events, frame.agents.map(({ wait_reason, ...pose }) => pose), frame.owners]),
          reversed.map(frame => [frame.events, frame.agents.map(({ wait_reason, ...pose }) => pose), frame.owners]), `${name}: the same events and poses in either order`);
        else assert.deepEqual(forward, reversed, `${name}: the same frames and owners in either input order`);
        const overrun = keyEvents(forward).filter(([, type]) => type !== "merge_zone_enter");
        assert.equal(overrun.length, 1, name);
        assert.deepEqual(overrun[0].slice(1), ["merge_overrun", "c-ramp", "merge_queue", "exogenous"], name);
        assert.equal(physicalOverruns(eventsOf(forward), "model"), 0, name);
        assert.equal(auditPairs(forward), 0, `${name}: no overlapping footprints`);
        assert.deepEqual([...unreported(forward), ...unreported(reversed)], [], `${name}: every overlapping pair has a contact event (C-CD1)`);
        if (bFront === 25) assert.deepEqual(completed(forward), ["b-feeder", "c-ramp"], name); // b-feeder at 29.99 m: liveness is the C-LV1 todo below, not a pass condition (review I2)
        runs[name] = forward;
      }
    }
  }
  assertJsEqualsNative("C-AQ6: without a reachable", runs);
});

// C-LV1 (a liveness gap in the 7E inventory, handed to G26 lateral kinematics / swept envelope): in the C-AQ6 gap band with b-feeder held at rest at 29.99 m, c-ramp stops short of
// b-feeder and, after b-feeder's release, neither completes (no contact; the model has no reversing). Review I2: the stand-off is not a pass condition; both must complete.
test("C-LV1: gap-band stand-off liveness (G26)", { todo: "C-LV1: the gap-band stand-off after b-feeder's release (G26; 7E inventory)" }, () => {
  for (const mode of ["exclusive", "predictive_zipper", "approach_following"]) {
    const scene = () => convergeScene(["feeder", "ramp"], { mode, hold_distance_m: 14 });
    assert.deepEqual(completed(ownedRun(scene(), probe5Rows(15.9), false, 300, capFor(40))), ["b-feeder", "c-ramp"], mode);
  }
});

// C-AQ6b (round 8, closes review I1): the yielding taker's clearance takes in every other-approach body of the region that has not cleared (the priority and, here, the platoon
// follower b2 behind it), the most restrictive binding; the priority stays a single body and the extra bodies constrain only the taker. The fallback contact boundary is swept
// over the taker's braking window against each body at constant step-start speed (a body at rest is its step-start pose: the C-AQ6 boundary). I1: approach_following, hold 15 m,
// b-feeder 29.6 m at 5 m/s, b2 22 m at 8 m/s, c-ramp 14.9 m at 10 m/s. Before, c-ramp yielded at its clearance point against b-feeder only, re-accelerated once b-feeder cleared,
// and met b2 at step 20 (model). Now it holds at the clearance point until b2 has cleared too. In exclusive and predictive_zipper b2 cannot start inside the region (restore
// validation), so the platoon scene is hold 12 m, b-feeder 29.6 m at 5 m/s, b2 17.6 m at 8 m/s (it overruns at step 0, exogenous), c-ramp 15 m at 10 m/s (step 3, exogenous);
// before, a model contact c-ramp/b2 at step 20. Both orders, the exogenous overruns kept, no contact, no model physical overrun, all complete; JS equals C++.
test("C-AQ6b: a platoon follower behind the priority body constrains the yielding taker; no contact, every mode (g27-1b)", () => {
  const runs = {};
  for (const [mode, hold, b2, cRamp, overruns] of [
    ["approach_following", 15, [22, 8], 14.9, [[0, "merge_overrun", "c-ramp", "merge_queue", "exogenous"]]],
    ["exclusive", 12, [17.6, 8], 15, [[0, "merge_overrun", "b2", "merge_queue", "exogenous"], [3, "merge_overrun", "c-ramp", "merge_queue", "exogenous"]]],
    ["predictive_zipper", 12, [17.6, 8], 15, [[0, "merge_overrun", "b2", "merge_queue", "exogenous"], [3, "merge_overrun", "c-ramp", "merge_queue", "exogenous"]]]]) {
    const scene = () => convergeScene(["feeder", "ramp"], { mode, hold_distance_m: hold });
    const rows = [active("b-feeder", "feeder", F(29.6), 5, "feeder"), active("b2", "feeder", F(b2[0]), b2[1], "feeder"), active("c-ramp", "ramp", F(cRamp), 10, "ramp")];
    const forward = ownedRun(scene(), rows, false, 300), reversed = ownedRun(scene(), rows, true, 300);
    assert.deepEqual(forward, reversed, `${mode}: the same frames and owners in either input order`);
    assert.deepEqual(keyEvents(forward).filter(([, type]) => type !== "merge_zone_enter"), overruns, `${mode}: the exogenous overruns kept, no other overrun, no contact`);
    assert.equal(physicalOverruns(eventsOf(forward), "model"), 0, mode);
    assert.equal(auditPairs(forward), 0, `${mode}: no overlapping footprints`);
    assert.deepEqual([...unreported(forward), ...unreported(reversed)], [], `${mode}: every overlapping pair has a contact event (C-CD1)`);
    assert.deepEqual(completed(forward), ["b-feeder", "b2", "c-ramp"], mode);
    runs[mode] = forward;
  }
  assertJsEqualsNative("C-AQ6b: a platoon follower", runs);
});

// C-AQ6c (round 9, review C1 on 67cb9c5): when the taker can stop neither at its clearance point nor before the contact boundary, C-AQ6b braked at capability, which is the
// profile the boundary was found touching; against an accelerating body it made new contacts. Now two profiles are swept in lockstep from the step-start snapshot (braking at
// capability, and proceeding under the taker's own limits) against each body's legal envelope (capability braking to unconstrained acceleration): exactly one contact-free is
// taken, both free the region owner proceeds, both touching the lower worst-case normal closing speed, then the later earliest impact, ties brake. The reviewer's 10 two-car
// scenes (b-feeder at 22 m or 28.5 m, accelerating from 1.5 or 3 m/s, c-ramp at 10 m/s overrunning; contact-free at f27800d, a model contact at 67cb9c5): no contact in
// either order, no unreported overlap, both complete; JS equals C++. The same frames in either order for the seven scenes that were order independent at f27800d; the other
// three (approach_following, hold 10 m, and hold 12 m at 17.9 and 17 m) differ in their poses from step 12 or 13 exactly as at f27800d (review M3 / I3 family, 7E inventory),
// and that strict check is the todo below.
const caq6cScenes = [["exclusive", 8, 3, 22, 1.5], ["approach_following", 8, 3, 22, 1.5], ["exclusive", 8, 3, 22, 3], ["exclusive", 10, 3, 22, 1.5],
  ["approach_following", 10, 3, 22, 1.5], ["exclusive", 10, 3, 28.5, 3], ["exclusive", 12, 0.1, 22, 1.5], ["approach_following", 12, 0.1, 22, 1.5], ["exclusive", 12, 1, 22, 1.5],
  ["approach_following", 12, 1, 22, 1.5]];
const caq6cOrderDependent = ([mode, hold]) => mode === "approach_following" && hold > 8;
const caq6cRun = ([mode, hold, off, bFront, bSpeed], reversed) => ownedRun(convergeScene(["feeder", "ramp"], { mode, hold_distance_m: hold }),
  [active("b-feeder", "feeder", F(bFront), bSpeed, "feeder"), active("c-ramp", "ramp", F(30 - hold - off), 10, "ramp")], reversed, 200);
test("C-AQ6c: with no reachable stop line the taker brakes or proceeds by the two-profile sweep; review C1's scenes stay contact-free, every mode (g27-1b)", () => {
  const runs = {};
  for (const row of caq6cScenes) {
    const [mode, hold, off, bFront, bSpeed] = row;
    const forward = caq6cRun(row, false), reversed = caq6cRun(row, true);
    const name = `${mode} hold ${hold} c-ramp ${30 - hold - off} b-feeder ${bFront} at ${bSpeed}`;
    if (!caq6cOrderDependent(row)) assert.deepEqual(forward, reversed, `${name}: the same frames and owners in either input order`);
    for (const frames of [forward, reversed]) {
      assert.deepEqual(eventsOf(frames).filter(event => event.type === "vehicle_contact"), [], `${name}: no contact`);
      assert.deepEqual(unreported(frames), [], `${name}: no unreported overlap`);
      assert.deepEqual(completed(frames), ["b-feeder", "c-ramp"], name);
    }
    runs[name] = forward;
  }
  assertJsEqualsNative("C-AQ6c: with no reachable", runs);
});
test("Review M3/I3: the order-dependent C-AQ6c approach_following scenes give the same frames in either order (g27-1b)",
  { todo: "M3/I3: approach_following pose order dependence from step 12-13, present at f27800d (7E inventory)" }, () => {
  for (const row of caq6cScenes.filter(caq6cOrderDependent)) assert.deepEqual(caq6cRun(row, false), caq6cRun(row, true), `${row}`);
});

// C-AQ6c: a taker with no braking capability (braking <= 0) cannot stop before anything; the contact-boundary sweep returns at once (it used to loop without end) and the guard
// decides by the two profiles (here, with no pose callback, it brakes)
test("C-AQ6c: a taker with no braking capability ends the contact-boundary sweep (g27-1b)", () => {
  const lane = (id, centerline_m) => ({ id, centerline_m, successors: ["out"], allowed_types: ["car"] });
  const map = { lanes: [lane("main", [[0, 0, 0], [30, 0, 0]]), lane("feeder", [[30, -30, 0], [30, 0, 0]]),
    { id: "out", centerline_m: [[30, 0, 0], [100, 0, 0]], successors: [], allowed_types: ["car"] }], movements: [], stop_lines: [], signal_groups: [],
  merge_zones: [{ target_lane_id: "out", approach_lane_ids: ["main", "feeder"], hold_distance_m: 15, mode: "exclusive" }] };
  const buildRoute = compileRoutes(map), profile = { acceleration: 2, length: 4.5, gap: 2 };
  const car = (id, lane, front, speed) => ({ id, route: buildRoute([lane, "out"]), type: "car", position: front - 2.25, speed, cruise: 10, profile, tick: 1 });
  const guard = compileMergeGuard(map, buildRoute, 1e-8);
  const owners = new Map([["out", { id: "b-feeder", source: undefined, shared: false, overran: true }]]);
  guard.planYields(owners, [car("a-main", "main", 28, 0), car("b-feeder", "feeder", 24, 10)], 0.1, agent => agent.id === "b-feeder" ? 0 : 4,
    (first, at) => first.id === "b-feeder" && at + 2.25 > 29);
  assert.deepEqual([...guard.yieldBrakes()], [["b-feeder", 0]]);
});

// C-CD1 (round 9, the detector T3): I-5 checks every unordered body pair touching a merge or path region (or a current or displaced taker) on the same end-of-step,
// pre-correction snapshot with the footprint audit's planar and height conditions, collects the actual overlaps first, dedupes them by pair key and then resolves them. The 9
// scenes of the round 8 platoon scan where the audit found an overlap with no contact event: hold 10 m, b-feeder held at rest at 29.99 m (released at step 40), b2 17.99 m at
// 5 m/s, c-ramp at 19.9, 19 or 17 m at 10 m/s, every mode. b2 displaces the overrunning c-ramp, which then drove across b-feeder's nose as a non-taker and I-5 never looked at
// the pair. Both input orders, JS equals C++: the same frames, and every overlapping pair has a contact event at or before the overlap.
test("C-CD1: every overlapping body pair in a merge region has a contact event; the displaced-taker scenes, every mode (g27-1b)", () => {
  const runs = {};
  for (const mode of ["exclusive", "predictive_zipper", "approach_following"]) {
    const scene = () => convergeScene(["feeder", "ramp"], { mode, hold_distance_m: 10 });
    for (const front of [19.9, 19, 17]) {
      const rows = [active("b-feeder", "feeder", F(29.99), 0, "feeder"), active("b2", "feeder", F(17.99), 5, "feeder"), active("c-ramp", "ramp", F(front), 10, "ramp")];
      const forward = ownedRun(scene(), rows, false, 300, capFor(40)), reversed = ownedRun(scene(), rows, true, 300, capFor(40));
      const name = `${mode} c-ramp ${front}`;
      assert.deepEqual(forward, reversed, `${name}: the same frames and owners in either input order`);
      assert.deepEqual([...unreported(forward), ...unreported(reversed)], [], `${name}: every overlapping pair has a contact event`);
      runs[name] = forward;
    }
  }
  assertJsEqualsNative("C-CD1: every overlapping", runs);
});

// Review I3 (a C-AF / 7E inventory item; checked after C-AQ6b, still present). Exclusive, hold 15 m: b-feeder 28 m at 10 m/s, b2 14.8 m at 10 m/s and c-ramp 14.9 m at 10 m/s, both
// overrunning at step 0: the frames differ by processing order (c-ramp completes at 118 or 119) and the footprint audit finds one overlapping pair in both orders.
test("Review I3: exclusive, two overrunners on one tick give the same frames in either order (g27-1b)", { todo: "I3: exclusive two-overrun order dependence (C-AF series; 7E inventory)" }, () => {
  const scene = () => convergeScene(["feeder", "ramp"], { mode: "exclusive", hold_distance_m: 15 });
  const rows = [active("b-feeder", "feeder", F(28), 10, "feeder"), active("b2", "feeder", F(14.8), 10, "feeder"), active("c-ramp", "ramp", F(14.9), 10, "ramp")];
  const forward = ownedRun(scene(), rows, false, 300);
  assert.deepEqual(forward, ownedRun(scene(), rows, true, 300));
  assert.equal(auditPairs(forward), 0);
});
// Review I3, approach_following, hold 15 m: b-feeder 29.6 m at 5 m/s, b2 14.6 m at 8 m/s, c-ramp 14.9 m at 10 m/s. On the takeover tick c-ramp (rank 1) takes the region by
// overrunning; with c-ramp processed first, b2 (rank 0, a same-approach follower of the step-start owner b-feeder, unheld) then displaces the overrunning owner (1b-AF), while with
// b2 processed first it joins b-feeder's record and c-ramp takes the region from it. In the order where c-ramp loses the reservation it is a non-owner overrunner on the C-AQ2 seam
// line, which releases on b-feeder alone, and it meets b2 (a model contact at step 24); in the other order C-AQ6b holds it and the run is contact-free.
test("Review I3: approach_following, a better-ranked same-approach follower on the takeover tick gives the same events in either order (g27-1b)", { todo: "I3: approach_following takeover-tick reservation order dependence (C-AF series; 7E inventory; a model contact in one order)" }, () => {
  const scene = () => convergeScene(["feeder", "ramp"], { mode: "approach_following", hold_distance_m: 15 });
  const rows = [active("b-feeder", "feeder", F(29.6), 5, "feeder"), active("b2", "feeder", F(14.6), 8, "feeder"), active("c-ramp", "ramp", F(14.9), 10, "ramp")];
  const forward = ownedRun(scene(), rows, false, 300), reversed = ownedRun(scene(), rows, true, 300);
  assert.deepEqual(keyEvents(reversed), keyEvents(forward));
  assert.equal(physicalOverruns(eventsOf(reversed), "model"), 0);
});

// Review M3 (pre-existing, a 7E inventory item): in approach_following the C-AQ6 gap band above is order dependent in b-feeder's wait reason (null or queue as c-ramp's body
// reaches the merge first or second in processing order; events, poses and owners agree). The same 91 scan cases were order dependent before round 7.
test("Review M3: approach_following, the C-AQ6 gap band gives the same frames in either order (g27-1b)", { todo: "M3: b-feeder's wait reason depends on the processing order (pre-existing; 7E inventory)" }, () => {
  const scene = () => convergeScene(["feeder", "ramp"], { mode: "approach_following", hold_distance_m: 14 });
  assert.deepEqual(ownedRun(scene(), probe5Rows(15.9), false, 60, capFor(40)), ownedRun(scene(), probe5Rows(15.9), true, 60, capFor(40)));
});

// Review M1 (round 7): the C-AQ5 zipper release forecast in a world run. predictive_zipper, the C-AF3 scene (b-feeder overruns at 3 and takes the region, then yields to a-main at its
// clearance point) with a third car, c-ramp (front 8 m at 6 m/s), approaching the region's entry line on the zipper pacing (zipperSpeed: the constant deceleration that delays its
// front until the forecast release). From step 4, the first step b-feeder owns the region, c-ramp is paced on a-main's release (it goes first) and not on the yielding b-feeder's:
// its speed equals the pacing on a-main's forecast (within 1e-6; review minor, round 8) and is more than 1e-3 off b-feeder's at every step to 11. No contact, all complete,
// both orders, JS equals C++.
test("C-AQ5: the zipper paces a third car on the release of the body that goes first, not the yielding taker (g27-1b)", () => {
  const scene = () => convergeScene(["main", "feeder", "ramp"], { mode: "predictive_zipper" });
  const rows = [...af3Probe(), active("c-ramp", "ramp", F(8), 6, "ramp")];
  const forward = ownedRun(scene(), rows, false, 250), reversed = ownedRun(scene(), rows, true, 250);
  assert.deepEqual(forward, reversed, "the same frames and owners in either input order");
  assert.deepEqual(keyEvents(forward).filter(([, type]) => type === "vehicle_contact"), []);
  assert.equal(auditPairs(forward), 0);
  assert.deepEqual(completed(forward), ["a-main", "b-feeder", "c-ramp"]);
  // zipperSpeed from the previous frame: c-ramp's entry line is at 15 m; a release `time` s ahead (the forecast plus dt); capability 4 m/s2
  const pace = (frame, time) => {
    const front = frontOf(frame, "c-ramp"), speed = speedOf(frame, "c-ramp"), distance = 15 - front, until = time + 0.1;
    return distance >= speed * until ? Infinity : Math.max(0, speed + Math.max(-4, 2 * (distance - speed * until) / until ** 2) * 0.1);
  };
  // the forecast release of a body inside the region: its rear past the seam plus the outlet clearance, at its speed
  const release = (frame, id) => (30 + MERGE_OUTLET_CLEARANCE_M - (frontOf(frame, id) - CAR_LENGTH_M)) / speedOf(frame, id);
  for (let step = 4; step <= 11; step++) {
    const speed = speedOf(forward[step], "c-ramp"), previous = forward[step - 1];
    assert.ok(Math.abs(speed - pace(previous, release(previous, "a-main"))) < 1e-6 && Math.abs(speed - pace(previous, release(previous, "b-feeder"))) > 1e-3,
      `step ${step}: c-ramp is paced on a-main's release (${speed}, ${pace(previous, release(previous, "a-main"))}, ${pace(previous, release(previous, "b-feeder"))})`);
  }
  assertJsEqualsNative("C-AQ5: the zipper paces", { forward });
});

// C-ON2 (T3-E (b), a narrow revision of R36): a contact inherits the takeover's exogenous onset only if the taker could not stop before the actual contact boundary at every step start
// from the takeover to the contact (discrete canStopBefore, that tick's capability, tau = 0). Round 7: C-AQ6 now stops c-ramp at the contact boundary in the 14 m pair (probe 5 with
// a 14 m hold line, c-ramp 0.1 m before it at 10 m/s: the clearance point out of reach, the contact boundary within it), so that pair is contact-free: only the exogenous
// merge_overrun counts. The same pair made unavoidable (hold line 5 m, c-ramp 0.1 m before it at 10 m/s, about 4.8 m from the contact, 12.5 m needed) still meets b-feeder, braking at
// capability (C-AQ6): exogenous. The exogenous merge_overrun is unchanged (U8), and collisionCounts reads the contact's per-pair onset for the footprint pair. The controlled
// "once avoidable, model" contact is on a path-conflict takeover (no merge line involved), corridor-path-conflicts.test.mjs, as is the exact-checkpoint carry of the taker history
// (an exact restore of a merge region with two bodies inside is refused by the restore footprint validation).
test("C-ON2: a takeover's exogenous onset reaches a later contact only if the pair could never stop before it; events and counts agree (g27-1b)", () => {
  const runs = {};
  // the footprint pairs are the run's: none when the pair never touches (asserted with the audit), the contact pair otherwise
  for (const [name, zone, front, expected, counts, pairs] of [
    ["avoidable", { hold_distance_m: 14 }, 15.9, [[0, "merge_overrun", "c-ramp", "merge_queue", "exogenous"]], { model: 0, exogenous: 1, total: 1 }, []],
    ["unavoidable", { hold_distance_m: 5 }, 24.9, [[0, "merge_overrun", "c-ramp", "merge_queue", "exogenous"], [5, "vehicle_contact", "c-ramp", null, "exogenous"]], { model: 0, exogenous: 2, total: 2 },
      [["c-ramp", "b-feeder"]]]]) {
    const scene = () => convergeScene(["feeder", "ramp"], zone);
    const forward = ownedRun(scene(), probe5Rows(front), false, 30, capFor(30)), reversed = ownedRun(scene(), probe5Rows(front), true, 30, capFor(30));
    assert.deepEqual(forward, reversed, `${name}: the same frames in either input order`);
    assert.deepEqual(keyEvents(forward).filter(([, type]) => type !== "merge_zone_enter"), expected, name);
    const events = eventsOf(forward);
    if (!pairs.length) assert.equal(auditPairs(forward), 0, `${name}: no overlapping footprints`);
    assert.deepEqual(collisionCounts(events, pairs), counts, `${name}: the footprint pair counts as the contact's onset`);
    runs[name] = forward;
  }
  assertJsEqualsNative("C-ON2: a takeover", runs);
});
