import assert from "node:assert/strict";
import test from "node:test";

import { nativeCore } from "../physics/native-core.js";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { collisionCounts, physicalOverruns } from "./corridor-overrun.mjs";

function scene(legacy) {
  const lane = (id, centerline_m) => ({ id, centerline_m, allowed_types: ["car"], successors: [] });
  const section = id => ({ lane_id: id, start_s_m: 26, end_s_m: 34 });
  return {
    manifest: { schema_version: "0.1", scenario_id: "path-conflict", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 250, closed_loop: { model: "lane-following-v1", external_flow: true, ...(legacy && { behaviour_legacy: legacy }) } },
    map: { topology_version: "connected-3d-v1", lanes: [lane("main", [[-30, 0, 0], [30, 0, 0]]),
      lane("cross", [[0, -30, 0], [0, 30, 0]])], movements: [], stop_lines: [], signal_groups: [],
      path_conflicts: [{ id: "crossing", paths: [[section("main")], [section("cross")]] }] },
    arrivals: [],
  };
}

// Ruling 1b-AF: what must not depend on the processing order when vehicles that cannot stop overrun one path region in one tick: which vehicles record an overrun
// (type, onset, flags) and where every vehicle ends.
const orderFree = frame => ({ overruns: frame.events.filter(event => event.type === "path_overrun").map(event => [event.agent_id, event.onset, event.physical, event.counts_as_collision]).sort(),
  positions: Object.fromEntries(frame.observation.agents.map(agent => [agent.id, agent.s_m])) });
const pathOverruns = (events, agent) => events.filter(event => event.type === "path_overrun" && event.agent_id === agent);

function restore(world, scenario, positions, order = ["cross", "main"]) {
  return world.restoreExactFlow(scenario, { version: 1, tick: 1, reserved_ids: order, closed_lane_ids: [], pending: [],
    active: order.map(id => {
      const lane = id === "queue" || id === "owner" ? "main" : id;
      return { id, type: "car", tick: 1, desired_mps: 10, start_lane_id: lane, end_lane_id: lane,
        route_lane_ids: [lane], position: positions[id], speed_mps: id === "queue" ? 0 : 8, wait_reason: null };
    }) });
}

// C-ON2: the taker history (each step-start state since an exogenous takeover) is exact-checkpoint state in "off". cross takes the path region by overrunning at step 8 (exogenous)
// and touches main at step 9, unable to stop before that boundary at either step start: the contact inherits the exogenous onset, and the checkpoint between the two carries
// cross's history. That state itself cannot be restored (the restore footprint validation refuses two opposing bodies inside one path region, as it refuses two in a merge
// region: a U9 co-occupancy is not restorable, an existing limit), so the restore of the field is checked on a restorable checkpoint: it round-trips, and a malformed one throws.
test("C-ON2: exact checkpoints carry the taker history (g27-1b)", () => {
  const scenario = scene("off");
  const world = new CorridorWorld();
  restore(world, scenario, { main: 21, cross: 21 });
  const early = JSON.parse(JSON.stringify(world.checkpointExactFlow()));
  for (let step = 0; step < 9; step++) world.step();
  const checkpoint = JSON.parse(JSON.stringify(world.checkpointExactFlow()));
  assert.deepEqual(checkpoint.taker_history?.map(([id, rows]) => [id, rows.length]), [["cross", 1]]);
  assert.deepEqual(world.step().events.filter(event => event.type === "vehicle_contact").map(event => [event.follower_id, event.leader_id, event.onset]), [["cross", "main", "exogenous"]]);
  const history = [["cross", [[21, 8, 4], [21.8, 7.6, 4]]]];
  const restored = new CorridorWorld();
  restored.restoreExactFlow(scenario, { ...early, taker_history: history });
  assert.deepEqual(restored.checkpointExactFlow().taker_history, history, "the history round-trips");
  for (const bad of [[["cross", []]], [["cross", [[21, 8]]]], [["cross", [[21, NaN, 4]]]]]) {
    assert.throws(() => new CorridorWorld().restoreExactFlow(scenario, { ...early, taker_history: bad }), /Invalid exact corridor flow taker history/);
  }
});

// C-PC1 (open T3, round 8 ruling C-ON2u): a path takeover that could still stop before the old owner's body drives into it. main (centre 22 m, 3 m/s) owns the crossing; cross
// (centre 17 m, 9 m/s) cannot stop for the region at step 16 and takes it (exogenous path_overrun), then meets main's body at step 19, a model contact (at the takeover step start
// cross could still stop before that contact boundary). The scene must be contact-free once C-PC1 (the taker's stop target: whole-body clearance point, then the contact boundary,
// then capability braking) lands; asserting the model contact would pin the T3 as a pass condition. The "once avoidable, model" classification itself is the unit-level C-ON2u test
// (corridor-g27-overrun.test.mjs). Both input orders.
test("C-PC1: a path takeover that could still stop before the old owner's body ends with no contact (g27-1b)", { todo: "C-PC1: open T3, a model contact at step 19 until the path takeover stop target lands" }, () => {
  const scenario = scene("off");
  const runs = [["cross", "main"], ["main", "cross"]].map(order => {
    const world = new CorridorWorld();
    world.restoreExactFlow(scenario, { version: 1, tick: 1, reserved_ids: order, closed_lane_ids: [], pending: [],
      active: order.map(id => ({ id, type: "car", tick: 1, desired_mps: 10, start_lane_id: id, end_lane_id: id, route_lane_ids: [id],
        position: id === "main" ? 22 : 17, speed_mps: id === "main" ? 3 : 9, wait_reason: null })) });
    const events = [], audit = createCorridorFootprintAudit();
    for (let step = 0; step < 40; step++) {
      const frame = world.step();
      audit.step(frame.observation.agents);
      for (const event of frame.events) events.push({ ...event, step });
    }
    return { events, pairs: audit.result().unique_vehicle_pairs };
  });
  const key = events => events.filter(event => /_overrun$|^vehicle_contact$/.test(event.type)).map(event => [event.step, event.type, event.agent_id ?? event.follower_id, event.onset]);
  assert.deepEqual(key(runs[1].events), key(runs[0].events), "either input order");
  assert.deepEqual(key(runs[0].events).filter(([, type]) => type === "vehicle_contact"), [], "no contact");
  assert.equal(runs[0].pairs, 0, "no overlapping footprints");
  assert.equal(physicalOverruns(runs[0].events, "model"), 0);
});

test("native path forecasts use arrival windows and count an approach held by an existing owner", { skip: !nativeCore }, () => {
  // group, side, owner, entry/exit distance, speed, cruise, acceleration, entry/exit ETA, status
  const rows = new Float64Array([
    0, 0, -1, 4, 12, 8, 8, 2, 0, 0, 0,
    0, 1, -1, 3.6, 12, 8, 8, 2, 0, 0, 0,
    1, 0, 0, 1, 9, 8, 8, 2, 0, 0, 0,
    1, 1, 0, 2, 10, 8, 8, 2, 0, 0, 0,
    2, 0, -1, 40, 48, 8, 8, 2, 0, 0, 0,
    2, 1, -1, 1, 2, 8, 8, 2, 0, 0, 0,
  ]);
  nativeCore.preparePathConflictForecast(rows, 4);
  assert.deepEqual([...rows].filter((_, index) => index % 11 === 10), [2, 2, 2, 1, 0, 2]);
  assert.equal(rows[8], 0.5);
  assert.equal(rows[9], 1.5);
  rows[10] = rows[21] = rows[65] = 4; // Can clear downstream.
  rows[32] = 3; // Owner-side follower cannot clear.
  const output = new Float64Array(12);
  nativeCore.selectPathConflictEntries(rows, 0.1, output);
  assert.deepEqual([output[0], output[1], output[4], output[5], output[8], output[9]], [3, 0, 3, -1, 2, -1]);
});

// T2 (G27 1b Task 7C, U9): both restored cars (8 m/s, 2.7 m before the conflict, 8 m needed) cannot stop; pre-g27 clamps the yielder, "off" lets it cross at
// capability with one path_overrun (exogenous, a collision) and its body then touches the priority car's: one footprint pair, counted per R36.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`conflicting routes with distinct exits yield in either update order and replay exactly${suffix}`, t => {
  const batches = nativeCore && t.mock.method(nativeCore, "advanceCenteredRoadBatch");
  const scenario = scene(legacy);
  for (const order of [["cross", "main"], ["main", "cross"]]) {
    const world = new CorridorWorld();
    restore(world, scenario, { main: 21, cross: 21 }, order);
    const audit = createCorridorFootprintAudit();
    const step = world.step();
    assert(step.applied_actions.cross.speed_mps < step.applied_actions.main.speed_mps);
    let first;
    const finished = new Set();
    const events = [...step.events];
    const replay = new CorridorWorld();
    replay.restoreExactFlow(scenario, world.checkpointExactFlow());
    for (let tick = 0; tick < 120; tick++) {
      const frame = world.step();
      assert.deepEqual(replay.step(), frame);
      first ??= frame.observation.agents.find(agent => agent.s_m > 26)?.id;
      for (const event of frame.events) if (event.type === "despawn") finished.add(event.agent_id);
      events.push(...frame.events);
      audit.step(frame.observation.agents);
    }
    assert.equal(first, "main");
    // "off": after the contact both cars are held by the road incident (C-58) and nobody comes to clear it, so neither finishes (ruling 1b-Y)
    assert.equal(finished.size, legacy === "pre-g27" ? 2 : 0);
    if (legacy === "pre-g27") assert.equal(audit.result().unique_vehicle_pairs, 0);
    else {
      const [overrun, ...more] = pathOverruns(events, "cross");
      assert.deepEqual([more.length, overrun.onset, overrun.physical, overrun.counts_as_collision, pathOverruns(events, "main").length], [0, "exogenous", false, true, 0]);
      // I-5 (ruling 1b-AB/AC): the yielder's body reaches the priority car's: one contact, the yielder stops with no overlap, one incident (obstruction, closed)
      assert.equal(audit.result().unique_vehicle_pairs, 0, "no frame has overlapping bodies: the yielder stops at the contact");
      const contacts = events.filter(event => event.type === "vehicle_contact");
      assert.deepEqual(contacts.map(event => [event.follower_id, event.leader_id, event.onset]), [["cross", "main", "exogenous"]]);
      assert.equal(events.filter(event => event.type === "road_incident_applied").length, 1);
      assert.equal(physicalOverruns(events, "model"), 0);
      assert.deepEqual(collisionCounts(events, [["cross", "main"]]), { model: 0, exogenous: 2, total: 2 }, "the path pseudo-pair and the contact pair (R36)");
    }
  }
  if (batches) assert(batches.mock.callCount() > 0, "geometric path conflicts should use the native road batch");
});

test("braking-aware priority clears an approaching vehicle that has passed its stopping point", () => {
  const scenario = scene();
  scenario.map.path_conflicts[0].braking_approach_priority = true;
  for (const order of [["cross", "main"], ["main", "cross"]]) {
    const world = new CorridorWorld();
    restore(world, scenario, { main: 21, cross: 25.28 }, order);
    const checkpoint = world.checkpointExactFlow();
    checkpoint.active.find(agent => agent.id === "cross").speed_mps = 2;
    world.restoreExactFlow(scenario, checkpoint);
    const first = world.step();
    assert(first.applied_actions.main.speed_mps >= 8);
    assert(first.applied_actions.cross.speed_mps < 2.15);
    const crossed = new Set();
    for (let tick = 0; tick < 100; tick++) {
      const frame = world.step();
      assert(!frame.events.some(event => event.type === "safety_brake"));
      for (const agent of frame.observation.agents) if (agent.s_m > 26) crossed.add(agent.id);
    }
    assert.deepEqual([...crossed], ["main", "cross"]);
  }
});

// T2 (G27 1b Task 7C, U9): the admitted cars (8 m/s, 4.25 m before the region) cannot stop; "off" lets the yielding connector car cross with one exogenous
// path_overrun and its body touches the main car's once (the audit pair), in either order.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`a movement interval and an approach lane protect the same crossing in either update order${suffix}`, () => {
  for (const order of [["cross", "main"], ["main", "cross"]]) {
    const scenario = scene(legacy);
    const { map } = scenario;
    const cross = map.lanes[1];
    cross.centerline_m[1] = [0, -7, 0];
    cross.successors.push("out");
    map.lanes.push({ id: "out", centerline_m: [[0, 7, 0], [0, 30, 0]], allowed_types: ["car"], successors: [] });
    map.movements.push({ id: "connector", incoming_lane_id: "cross", outgoing_lane_id: "out", path_m: [[0, -7, 0], [0, 7, 0]] });
    map.path_conflicts[0].paths[1] = [{ movement_id: "connector", start_s_m: 3, end_s_m: 11 }];
    scenario.arrivals = order.map(id => ({ id, type: "car", tick: 1, desired_mps: 8, entry_speed_mps: 8,
      start_lane_id: id, end_lane_id: id === "cross" ? "out" : "main", entry_front_s_m: 21.75 }));
    const world = new CorridorWorld();
    world.reset(scenario);
    const audit = createCorridorFootprintAudit({ includeMovements: true });
    const finished = new Set();
    let step;
    const events = [];
    do {
      step = world.step();
      audit.step(step.observation.agents);
      events.push(...step.events);
      for (const event of step.events) if (event.type === "despawn") finished.add(event.agent_id);
    } while (!step.done);
    if (legacy === "pre-g27") assert.equal(audit.result().overlapping_frames, 0);
    else {
      assert.deepEqual(pathOverruns(events, "cross").map(event => [event.onset, event.counts_as_collision]), [["exogenous", true]]);
      assert.equal(pathOverruns(events, "main").length, 0);
      assert.equal(audit.result().unique_vehicle_pairs, 0);
      assert.equal(audit.result().overlapping_frames, 0, "the yielder stops at the contact (I-5)");
      assert.deepEqual(events.filter(event => event.type === "vehicle_contact").map(event => [event.follower_id, event.onset]), [["cross", "exogenous"]]);
      assert.equal(physicalOverruns(events, "model"), 0);
    }
    assert.equal(finished.size, legacy === "pre-g27" ? 2 : 0, "off: both cars stay held by the contact incident (ruling 1b-Y), nobody clears it");

    map.path_conflicts[0].paths[1][0].end_s_m = 14.1;
    assert.throws(() => world.reset(scenario), /invalid path conflict interval.*connector/i);
  }
});

// T2 (G27 1b Task 7C, U9): the restored car (8 m/s, 0.5 m before the region, an owner inside it) cannot stop. pre-g27 pins the safety_brake clamp; "off" pins
// the one exogenous path_overrun that replaces it, with the same location fields and the capability braking.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`already occupied path has priority and an overlapping checkpoint is rejected${suffix}`, () => {
  const world = new CorridorWorld();
  const scenario = scene(legacy);
  assert.throws(() => restore(world, scenario, { main: 28, cross: 30 }), /path conflict/i);
  restore(world, scenario, { main: 25.5, cross: 30 }, ["main", "cross"]);
  const { observation, events, applied_actions } = world.step();
  if (legacy === "pre-g27") {
    assert(observation.agents.find(agent => agent.id === "main").s_m <= 26);
    const brake = events.find(event => event.type === "safety_brake" && event.agent_id === "main");
    assert.equal(brake.reason, "path_conflict");
    assert.equal(brake.lane_id, "main");
    assert.equal(brake.s_m, 25.5);
    assert.equal(brake.speed_before_mps, 8);
    assert.equal(brake.braking_limit_mps2, 4);
    assert(brake.planned_travel_m > brake.allowed_travel_m);
    assert.equal(brake.allowed_travel_m, applied_actions.main.speed_mps * 0.1);
  } else {
    assert(!events.some(event => event.type === "safety_brake"));
    const [overrun, ...more] = pathOverruns(events, "main");
    assert.equal(more.length, 0);
    assert.deepEqual([overrun.source, overrun.reason, overrun.onset, overrun.physical, overrun.counts_as_collision, overrun.lane_id, overrun.s_m,
      overrun.speed_before_mps, overrun.capability_mps2], ["room", "path_conflict", "exogenous", false, true, "main", 25.5, 8, 4]);
    assert.equal(applied_actions.main.speed_mps, 8 - 4 * 0.1, "braking at capability, no teleport");
    assert(observation.agents.find(agent => agent.id === "main").s_m > 26, "the overrunner crosses into the region");
    assert.equal(physicalOverruns(events, "model"), 0);
  }
});

test("a priority approach held outside a geometric conflict lets the yielding owner clear its gate", () => {
  const scenario = scene();
  scenario.manifest.duration_ticks = 350;
  const lane = (id, from, to, successors = []) => ({ id, centerline_m: [from, to].map(xy => [...xy, 0]), allowed_types: ["car"], successors });
  scenario.map.lanes = [lane("ri", [-10, 0], [0, 0], ["ro"]), lane("ro", [5, 0], [40, 0]),
    lane("pi", [0, -10], [0, -0.3], ["po"]), lane("po", [0, 0.4], [0, 40])];
  scenario.map.movements = [
    { id: "right", incoming_lane_id: "ri", outgoing_lane_id: "ro", path_m: [[0, 0, 0], [5, 0, 0]] },
    { id: "priority", incoming_lane_id: "pi", outgoing_lane_id: "po", path_m: [[0, -0.3, 0], [0, 0.4, 0]] },
  ];
  scenario.map.yield_rules = [{ id: "yield", movement_id: "right", priority_movement_ids: ["priority"], min_gap_s: 1.5, priority_lookahead_m: 14 }];
  scenario.map.path_conflicts = [{ id: "physical", paths: [
    [{ lane_id: "pi", start_s_m: 5.5, end_s_m: 9.7 }, { movement_id: "priority", start_s_m: 0, end_s_m: 0.7 },
      { lane_id: "po", start_s_m: 0, end_s_m: 3.4 }],
    [{ lane_id: "ri", start_s_m: 5, end_s_m: 10 }, { movement_id: "right", start_s_m: 0, end_s_m: 4 }],
  ] }];
  scenario.arrivals = [
    { id: "right", type: "car", tick: 1, desired_mps: 4, entry_speed_mps: 4, entry_front_s_m: 9.5, start_lane_id: "ri", end_lane_id: "ro" },
    { id: "priority", type: "car", tick: 2, desired_mps: 4, entry_speed_mps: 4, entry_front_s_m: 6.9, start_lane_id: "pi", end_lane_id: "po" },
  ];
  const world = new CorridorWorld();
  world.reset(scenario);
  const finished = [];
  const audit = createCorridorFootprintAudit({ includeMovements: true });
  let step;
  do {
    step = world.step();
    audit.step(step.observation.agents);
    for (const event of step.events) if (event.type === "despawn") finished.push(event.agent_id);
  } while (!step.done);
  assert.deepEqual(finished, ["right", "priority"]);
  assert.equal(audit.result().overlapping_frames, 0);
});

// T2 (G27 1b Task 7C, ruling 1b-AF): both restored cars (8 m/s, 0.1 m before the region) cannot stop. pre-g27 keeps the original (the clamp holds main). In "off" main has no room
// to leave the conflict (queue ahead), so plan() blocked it: the approach that is not blocked (cross) is the step-start owner in either input order. main records its own overrun
// (exogenous, a collision), crosses without owning the region, and cross is not held by an owner that outranks it only by processing order.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`an approach without room to leave the conflict waits in either update order${suffix}`, () => {
  const outcomes = [];
  for (const order of [["main", "cross", "queue"], ["cross", "main", "queue"]]) {
    const world = new CorridorWorld();
    restore(world, scene(legacy), { main: 25.9, cross: 25.9, queue: 36 }, order);
    const frame = world.step();
    const { observation } = frame;
    const positions = Object.fromEntries(observation.agents.map(agent => [agent.id, agent.s_m]));
    if (legacy === "pre-g27") assert(positions.main <= 26);
    else {
      assert(positions.main > 26, "main cannot stop and crosses the line");
      assert.deepEqual(orderFree(frame).overruns, [["main", "exogenous", false, true]]);
      assert.equal(frame.events.filter(event => event.type === "safety_brake").length, 0);
    }
    assert(positions.cross > 26);
    outcomes.push(orderFree(frame));
  }
  assert.deepEqual(outcomes[0], outcomes[1], "swapped input order gives the same overruns and poses");
});

test("a receiving-space guard brakes for a blocked exit before an opposing vehicle arrives", () => {
  const scenario = scene();
  scenario.manifest.closed_loop.boundary_exchange = "synchronous-v1";
  scenario.map.path_conflicts[0].receiving_approach_guard = true;
  const world = new CorridorWorld();
  world.reset(scenario);
  world.step({ target_tick: 1, arrivals: [
    { id: "queue", type: "car", desired_mps: 10, start_lane_id: "main", end_lane_id: "main", entry_front_s_m: 38.25, entry_speed_mps: 0 },
    { id: "main", type: "car", desired_mps: 10, start_lane_id: "main", end_lane_id: "main", entry_front_s_m: 20.25, entry_speed_mps: 8 },
  ] });
  let frame;
  for (let tick = 2; tick <= 45; tick++) {
    frame = world.step({ target_tick: tick, speed_caps: [{ agent_id: "queue", max_speed_mps: 0 }] });
    const main = frame.observation.agents.find(agent => agent.id === "main");
    if (tick === 3) assert(frame.applied_actions.main.speed_mps < 8);
    assert(main.s_m <= 26);
    assert(!frame.events.some(event => event.type === "safety_brake"));
  }
  assert.equal(frame.observation.agents.find(agent => agent.id === "main").wait_reason, "path_conflict");
  for (let tick = 46; tick <= 150; tick++) frame = world.step({ target_tick: tick });
  assert.equal(frame.observation.agents.length, 0);
});

// T2 (G27 1b Task 7C, ruling 1b-AF): as above, with an owner already inside the region (a follower without clearance cannot inherit it). pre-g27 keeps the original. In "off" main and
// cross are both blocked (the owner has not left), both cannot stop and cross the line, each records its own overrun, and the owner stays put, in either input order.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`a follower without clearance cannot inherit an occupied path ahead of an approaching opponent${suffix}`, () => {
  const outcomes = [];
  for (const order of [["owner", "main", "cross", "queue"], ["queue", "cross", "main", "owner"]]) {
    const world = new CorridorWorld();
    restore(world, scene(legacy), { main: 25.9, cross: 25.9, owner: 33.9, queue: 42 }, order);
    const frame = world.step();
    const positions = Object.fromEntries(frame.observation.agents.map(agent => [agent.id, agent.s_m]));
    assert(positions.owner > 34);
    if (legacy === "pre-g27") {
      assert(positions.main <= 26);
      assert(positions.cross <= 26);
    } else {
      assert(positions.main > 26 && positions.cross > 26, "both cross the line");
      assert.deepEqual(orderFree(frame).overruns, [["cross", "exogenous", false, true], ["main", "exogenous", false, true]]);
      assert.equal(frame.events.filter(event => event.type === "safety_brake").length, 0);
    }
    outcomes.push(orderFree(frame));
  }
  assert.deepEqual(outcomes[0], outcomes[1], "swapped input order gives the same overruns and poses");
});

test("only listed vehicle classes claim a configured path", () => {
  const scenario = scene();
  const cross = scenario.map.lanes.find(lane => lane.id === "cross");
  cross.allowed_types.push("heavy_vehicle");
  cross.centerline_m = cross.centerline_m.map(([x, y]) => [x, y, 8]);
  scenario.map.path_conflicts[0].vehicle_types = [["car"], ["heavy_vehicle"]];
  const world = new CorridorWorld();
  restore(world, scenario, { main: 30, cross: 30 });
  assert(world.step().observation.agents.every(agent => agent.s_m > 30));
  const checkpoint = world.checkpointExactFlow();
  checkpoint.active.find(agent => agent.id === "cross").type = "heavy_vehicle";
  assert.throws(() => world.restoreExactFlow(scenario, checkpoint), /path conflict/i);
});

test("lane changes can coexist with a distant conflict while the protected envelope stays clear", () => {
  const scenario = scene();
  scenario.map.lanes.push({ id: "parallel", centerline_m: [[-30, 4, 0], [30, 4, 0]], allowed_types: ["car"], successors: [] });
  const transfer = { id: "transfer", source_lane_id: "main", target_lane_id: "parallel", allowed_types: ["car"],
    source: "test marking", source_s_m: [5, 20], target_s_m: [5, 20] };
  scenario.map.lane_change_zones = [transfer];
  assert.doesNotThrow(() => new CorridorWorld().reset(scenario));

  // The transfer ends before the conflict's center stations, but its body envelope can reach them.
  transfer.source_s_m = transfer.target_s_m = [10, 25];
  assert.throws(() => new CorridorWorld().reset(scenario), /lane.change.*path conflict/i);
});

test("lane changes preview downstream conflict room from the target center", () => {
  for (const entry of [215, 216]) {
    const scenario = scene();
    const lane = (id, y) => ({ id, centerline_m: [[0, y, 0], [400, y, 0]], allowed_types: ["car"], successors: [] });
    scenario.map.lanes = [lane("main", 0), lane("parallel", 4), lane("cross", -10)];
    scenario.map.destination_groups = [{ id: "through", lane_ids: ["main", "parallel"] }];
    scenario.map.path_conflicts[0].paths = [[{ lane_id: "parallel", start_s_m: entry, end_s_m: 235 }],
      [{ lane_id: "cross", start_s_m: 215, end_s_m: 235 }]];
    scenario.map.lane_change_zones = [{ id: "transfer", source_lane_id: "main", target_lane_id: "parallel", allowed_types: ["car"],
      source: "test marking", source_s_m: [96, 201], target_s_m: [96, 201] }];
    scenario.arrivals = [
      { id: "moving", type: "car", tick: 1, desired_mps: 30, entry_speed_mps: 30, entry_front_s_m: 100 + corridorVehicleFootprint("car").length_m / 2, // centre at 100
        start_lane_id: "main", end_lane_id: "main", destination_group_id: "through" },
      { id: "owner", type: "car", tick: 1, desired_mps: 1, entry_front_s_m: 220 + corridorVehicleFootprint("car").length_m / 2, start_lane_id: "cross", end_lane_id: "cross" },
    ];
    const world = new CorridorWorld();
    world.reset(scenario);
    world.step();
    const { events } = world.step();
    if (entry === 215) {
      const blocked = events.find(event => event.type === "lane_change_blocked");
      assert.equal(blocked.reason, "target_control");
      assert.equal(blocked.gap_m, 115);
      assert.equal(blocked.required_gap_m, 115.5);
    } else assert(events.some(event => event.type === "lane_change_start"));
  }
});

// C-PC1a (ruling, 2026-12-02): in the C-PC1 safe-passage test a vehicle behind this one on its route path (its route reaches this vehicle's current position before the
// region start: the same lane behind it, or a predecessor lane that leads to it) is no opposing traffic; in centred traffic it cannot reach the region start first.
// A diverge: `stem` splits into `a` and `b`, and the region `split` reserves the shared pavement (s 0 to 10 on each branch). In the rain (grip 0.78) `leader` (motorcycle, to b)
// is held at the split by `blocked` (`queue`, stopped on b, leaves no room to clear the region) and stops at the line; its follower (car, to a) queues behind it. When `queue`
// pulls away the hold lapses; one free step from rest would cost the leader its ability to stop at the line (wet capability below its acceleration) and the follower's free
// window overlaps the leader's, so before C-PC1a the hysteresis kept the leader at the line for ever, its own follower counted as opposing traffic (the mountain parking
// diverge stall, scenario-generator rain and fog test). Variant "same lane": the follower is on `stem`; "predecessor lane": `stem` is 3 m long and the follower's centre is
// still on `pre`. Both must complete with no contact, overrun or safety brake, and the native core gives the same frames as JavaScript. The opposite case, a genuine opposing
// vehicle on another approach (not behind on the route), still counts: traffic-congestion-routing "C-PC1" (queue-2 on `short` against `early` on `detour`).
function divergeScene(stem) {
  const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, allowed_types: ["car", "motorcycle"], successors, speed_limit_mps: 12 });
  return {
    manifest: { schema_version: "0.1", scenario_id: "path-diverge", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 400, closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: "off" } },
    map: { topology_version: "connected-3d-v1", lanes: [lane("pre", [[-100, 0, 0], [0, 0, 0]], ["stem"]), lane("stem", [[0, 0, 0], [stem, 0, 0]], ["a", "b"]),
      lane("a", [[stem, 0, 0], [stem + 60, 25, 0]]), lane("b", [[stem, 0, 0], [stem + 60, -25, 0]])], movements: [], stop_lines: [], signal_groups: [],
      path_conflicts: [{ id: "split", paths: [[{ lane_id: "a", start_s_m: 0, end_s_m: 10 }], [{ lane_id: "b", start_s_m: 0, end_s_m: 10 }]] }] },
    arrivals: [],
    weather: { ambient: { condition: "rain", rain_mm_h: 30, visibility_m: 220, grip_scale: 0.78, surface: "wet" }, volumes: [] },
  };
}

const divergeCases = [["same lane", 60, ["stem", "a"], 54], ["predecessor lane", 3, ["pre", "stem", "a"], 97]];

function runDiverge(stem, followerRoute, followerPosition) {
  const vehicle = (id, type, route, position) => ({ id, type, tick: 1, desired_mps: 10, start_lane_id: route[0], end_lane_id: route.at(-1),
    route_lane_ids: route, position, speed_mps: 0, wait_reason: null });
  const active = [vehicle("queue", "car", ["b"], 11), vehicle("leader", "motorcycle", ["stem", "b"], stem - 0.5), vehicle("follower", "car", followerRoute, followerPosition)];
  const world = new CorridorWorld();
  world.restoreExactFlow(divergeScene(stem), { version: 1, tick: 1, reserved_ids: active.map(row => row.id), closed_lane_ids: [], pending: [], active });
  const frames = [];
  let frame;
  do {
    frame = world.step();
    frames.push({ tick: frame.observation.tick, agents: frame.observation.agents.map(agent => [agent.id, agent.lane_id, agent.s_m, Math.hypot(...agent.velocity_mps), agent.wait_reason]),
      events: frame.events.filter(event => event.type !== "lane_enter") });
  } while (!frame.done && frame.observation.agents.length);
  return frames;
}

for (const [variant, stem, followerRoute, followerPosition] of divergeCases) {
  test(`C-PC1a: a follower behind the held vehicle on its route (${variant}) is no opposing traffic at a diverge (g27-1b)`, async t => {
    const batches = nativeCore && t.mock.method(nativeCore, "advanceCenteredRoadBatch");
    const frames = runDiverge(stem, followerRoute, followerPosition);
    const events = frames.flatMap(row => row.events);
    assert.deepEqual(events.filter(event => /_overrun$|^vehicle_contact$|^safety_brake$/.test(event.type)), []);
    assert.deepEqual(events.filter(event => event.type === "despawn" && event.reason === "route_completed").map(event => event.agent_id).sort(), ["follower", "leader", "queue"]);
    // the scene does exercise the mechanism: the leader first waits at the split (path_conflict: `blocked`), stopped at the line, then leaves before its follower
    const waiting = frames.filter(row => row.agents.some(([id, , , speed, reason]) => id === "leader" && reason === "path_conflict" && speed === 0));
    assert.ok(waiting.length > 0, "the leader is held at rest at the split");
    const leaves = id => frames.find(row => row.agents.some(([agent, lane]) => agent === id && (lane === "a" || lane === "b")))?.tick;
    assert.ok(leaves("leader") < leaves("follower"), "the leader takes the split first");
    if (batches) assert(batches.mock.callCount() > 0, "the diverge should use the native road batch");
    if (process.env.JUNCTION_NATIVE_CORE) {
      const { spawnSync } = await import("node:child_process");
      const env = { ...process.env };
      delete env.JUNCTION_NATIVE_CORE;
      delete env.NODE_TEST_CONTEXT; // the child is its own test run (the JavaScript core), not a subtest of this one
      const child = spawnSync(process.execPath, [`--test-name-pattern=^C-PC1a: .*\\(${variant}\\)`, "--test-reporter=tap", new URL(import.meta.url).pathname],
        { env: { ...env, C_PC1A_DUMP: "1" }, encoding: "utf8", maxBuffer: 1 << 26 });
      const dumped = child.stdout.split("\n").map(line => /^(?:# )?C-PC1a (\[.*)$/.exec(line)?.[1]).find(Boolean);
      assert.ok(dumped, child.stderr);
      assert.deepEqual(JSON.parse(JSON.stringify(frames)), JSON.parse(dumped), "JS equals C++");
    }
    if (process.env.C_PC1A_DUMP) console.log(`C-PC1a ${JSON.stringify(frames)}`);
  });
}
