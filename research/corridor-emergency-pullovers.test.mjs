import assert from "node:assert/strict";
import test from "node:test";

import { createShoulderReentryScenario } from "./corridor-shoulder-reentry.mjs";
import { compareEmergencyPullovers } from "./corridor-pullover-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

function fixture(kind = "shoulder", faultTick = 20) {
  const { scenario, actions } = createShoulderReentryScenario("open");
  const entry = actions[0].arrivals[0];
  entry.route_lane_ids = ["approach", "mainline", "outlet"];
  if (kind !== "none") {
    const refuge = scenario.map.lanes.find(lane => lane.id === "shoulder");
    if (kind === "narrow") refuge.width_m = 1.6;
    scenario.map.emergency_pullovers = [{ id: "escape", entry_lane_id: "approach", refuge_lane_id: "shoulder", stop_front_s_m: 40 }];
  }
  actions[faultTick - 1].vehicle_failures = [{ agent_id: entry.id, max_speed_mps: 8 }];
  return { scenario, actions };
}

function run({ scenario, actions }) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const events = [];
  let frame;
  for (const action of actions) {
    frame = world.step(action);
    events.push(...frame.events.filter(row => row.agent_id === "recovering"));
  }
  return { events, car: frame.observation.agents.find(row => row.id === "recovering") };
}

test("recoverable mobility failure selects a reachable refuge and retains the stopped vehicle", () => {
  const { events, car } = run(fixture());
  const decision = events.find(row => row.type === "vehicle_failure");
  const stopped = events.filter(row => row.type === "vehicle_failure_stop");
  assert.equal(decision.pullover_id, "escape");
  assert.equal(stopped.length, 1);
  assert(stopped[0].tick > decision.tick);
  assert.equal(stopped[0].lane_id, "shoulder");
  assert.equal(car.lane_id, "shoulder");
  assert(Math.abs(car.s_m + car.length_m / 2 - 40) < 1e-6);
  assert.equal(Math.hypot(...car.velocity_mps), 0);
  assert.equal(car.vehicle_failure.state, "awaiting_recovery");
});

// T2 (G27 1b Task 7C, U8): the closure of the shoulder begins at tick 45 (a new table 4.1 instance under a car that was already driving) when the failing car, at 8 m/s,
// cannot stop before the lane end. pre-g27 clamps it (two safety_brakes) and it parks on "approach" ("refuge_wait_timeout"). "off" brakes it at capability, records one
// closure_overrun (a rule class, exogenous onset: a collision), it enters the closed refuge lane and parks at the refuge stop front (40 m), so the "unreached refuge" assertions
// do not hold; the repair, re-entry and exit assertions are unchanged.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`a direct refuge that closes with no backup can be abandoned before the fork and recovered later${suffix}`, () => {
  const { scenario, actions } = fixture();
  scenario.manifest.closed_loop.behaviour_legacy = legacy;
  scenario.closures = [{ lane_id: "shoulder", tick: 45, until_tick: 651 }];
  const world = new CorridorWorld();
  world.reset(scenario);
  const events = [];
  let frame;
  for (const action of actions.slice(0, 200)) {
    frame = world.step(action);
    events.push(...frame.events);
  }
  const [parked] = frame.observation.agents;
  if (legacy === "pre-g27") {
    assert.equal(parked.lane_id, "approach");
    assert.equal(parked.vehicle_failure.unreached_refuge_lane_id, "shoulder");
    assert(!events.some(row => row.type === "lane_enter" && row.lane_id === "shoulder"));
  } else {
    assert.deepEqual(events.filter(row => /_overrun$/.test(row.type)).map(row => [row.type, row.agent_id, row.tick, row.reason, row.onset, row.physical, row.counts_as_collision]),
      [["closure_overrun", "recovering", 46, "closure", "exogenous", false, true]]);
    assert.equal(events.filter(row => row.type === "safety_brake").length, 0);
    assert.equal(parked.lane_id, "shoulder");
    assert(Math.abs(parked.s_m + parked.length_m / 2 - 40) < 1e-6);
    assert.equal(events.filter(row => row.type === "lane_enter" && row.lane_id === "shoulder").length, 1);
  }
  assert.equal(parked.vehicle_failure.state, "awaiting_recovery");
  assert.equal(events.filter(row => row.type === "vehicle_failure_stop").length, 1);
  const first = world.step({ target_tick: 201, vehicle_repairs: [{ agent_id: "recovering" }] });
  const exits = [];
  if (legacy === "pre-g27") {
    assert(first.events.some(row => row.type === "vehicle_reentry" && row.end_lane_id === "outlet"));
    for (const action of actions.slice(201)) exits.push(...world.step(action).boundary.exited);
    assert.deepEqual(exits.map(row => [row.id, row.lane_id]), [["recovering", "outlet"]]);
  } else {
    // repaired inside the closed refuge lane, which stays closed until tick 651 (the run ends at 650): no route out, no re-entry and no exit yet
    assert(first.events.some(row => row.type === "vehicle_repair"));
    assert(!first.events.some(row => row.type === "vehicle_reentry"));
    for (const action of actions.slice(201)) {
      const next = world.step(action);
      assert(!next.events.some(row => row.type === "vehicle_reentry"));
      exits.push(...next.boundary.exited);
    }
    assert.deepEqual(exits, []);
  }
});

test("a missing or undersized refuge and a fault after the branch preserve the current path", () => {
  const closed = fixture();
  closed.scenario.closures = [{ lane_id: "shoulder", tick: 20, until_tick: 400 }];
  const occupied = fixture();
  occupied.scenario.map.roadside_stops = [{ id: "parked", lane_id: "shoulder", kind: "obstruction", type: "car",
    s_m: 38, lateral_offset_m: 0 }];
  const immobile = fixture();
  immobile.actions[19].vehicle_failures[0].max_speed_mps = 0;
  for (const input of [fixture("none"), fixture("narrow"), fixture("shoulder", 48), closed, occupied, immobile]) {
    const { events, car } = run(input);
    const decision = events.find(row => row.type === "vehicle_failure");
    assert.equal(decision.pullover_id, undefined);
    assert.equal(events.filter(row => row.type === "vehicle_failure_stop").length, 1);
    assert.notEqual(car.lane_id, "shoulder");
    assert.equal(car.vehicle_failure.state, "awaiting_recovery");
    assert.equal(Math.hypot(...car.velocity_mps), 0);
  }
});

test("failure causes a queue without a refuge while a shoulder or bay lets the follower complete", () => {
  const { normal, shoulder, bay, "no-refuge": blocked } = compareEmergencyPullovers();
  assert.equal(normal.onset, null);
  assert(normal.exits.follower > 0);
  assert.equal(shoulder.stop.lane_id, "shoulder");
  assert.equal(bay.stop.lane_id, "bay");
  assert(shoulder.exits.follower > 0 && bay.exits.follower > 0);
  assert.equal(blocked.stop.position_m[1], 0);
  assert.equal(blocked.stop.movement_id, "mainline-through");
  assert.equal(blocked.exits.follower, undefined);
  assert(blocked.follower_wait_ticks > 0);
  for (const { sweep } of [normal, shoulder, bay, blocked]) {
    assert.equal(sweep.overlapping_intervals, 0);
    assert.equal(sweep.inconclusive_intervals, 0);
  }
});

test("a fault cannot compete with same-step takeover and the stopped car can transfer to recovery physics", () => {
  const { scenario, actions } = fixture();
  const world = new CorridorWorld();
  let observation = world.reset(scenario);
  for (const action of actions.slice(0, 19)) ({ observation } = world.step(action));
  const car = observation.agents[0];
  assert.throws(() => world.step({ ...actions[19], physics: { disabled: [{ agent_id: car.id,
    position_m: car.position_m, yaw_rad: car.yaw_rad }] } }), /failure conflicts with physics takeover/i);
  for (const action of actions.slice(19, 180)) ({ observation } = world.step(action));
  const parked = observation.agents[0];
  assert.equal(parked.vehicle_failure.state, "awaiting_recovery");
  const takeover = world.step({ target_tick: 181, physics: { disabled: [{ agent_id: car.id,
    position_m: parked.position_m, yaw_rad: parked.yaw_rad }] } });
  assert.deepEqual(takeover.observation.agents[0].blocked_lane_ids, ["shoulder"]);
  assert.equal(takeover.observation.agents[0].id, car.id);
  const cleared = world.step({ target_tick: 182, physics: { cleared: [car.id] } });
  assert.equal(cleared.boundary.removed[0].id, car.id);
});

test("invalid and repeated failure inputs leave the synchronous world unchanged", () => {
  const { scenario, actions } = fixture();
  const world = new CorridorWorld();
  world.reset(scenario);
  for (const action of actions.slice(0, 19)) world.step(action);
  const action = actions[19];
  for (const rows of [[{ agent_id: "unknown", max_speed_mps: 5 }], [...action.vehicle_failures, ...action.vehicle_failures],
    [{ agent_id: "recovering", max_speed_mps: -1 }]]) {
    assert.throws(() => world.step({ ...action, vehicle_failures: rows }), /failure/i);
  }
  assert.equal(world.step(action).observation.tick, 20);
  assert.throws(() => world.step({ target_tick: 21, vehicle_failures: action.vehicle_failures }), /failure/i);
  assert.equal(world.step({ target_tick: 21 }).observation.tick, 21);
});

test("repair keeps the same vehicle and waits for the refuge exit to reopen", () => {
  const { scenario, actions } = fixture();
  scenario.closures = [{ lane_id: "acceleration", tick: 170, until_tick: 230 }];
  actions[179].vehicle_repairs = [{ agent_id: "recovering" }];
  const world = new CorridorWorld();
  world.reset(scenario);
  const events = [];
  let parked;
  let exited = [];
  for (const action of actions) {
    const frame = world.step(action);
    const actor = frame.observation.agents[0];
    if (action.target_tick === 179) parked = actor;
    if (action.target_tick >= 180 && action.target_tick < 230) {
      assert.equal(actor.id, parked.id);
      assert.deepEqual(actor.position_m, parked.position_m);
      assert.equal(actor.vehicle_failure.state, "awaiting_route");
    }
    if (action.target_tick === 230) {
      assert.equal(actor.vehicle_failure, undefined);
      assert(Math.abs(actor.s_m - parked.s_m) < 0.1);
      assert.equal(actor.request_tick, parked.request_tick);
    }
    exited.push(...frame.boundary.exited);
    events.push(...frame.events);
  }
  assert.deepEqual(events.filter(row => row.type === "vehicle_repair").map(row => row.tick), [180]);
  assert.deepEqual(events.filter(row => row.type === "vehicle_reentry").map(row => row.tick), [230]);
  assert.equal(events.filter(row => row.type === "spawn").length, 1);
  assert.equal(exited.length, 1);
  assert.equal(exited[0].id, parked.id);
  assert.equal(exited[0].lane_id, "outlet");
});

test("invalid repairs do not consume the tick and an in-lane repair preserves a committed movement", () => {
  const { scenario, actions } = fixture("none");
  const world = new CorridorWorld();
  world.reset(scenario);
  for (const action of actions.slice(0, 20)) world.step(action);
  const repair = [{ agent_id: "recovering" }];
  assert.throws(() => world.step({ target_tick: 21, vehicle_repairs: repair }), /vehicle repair/i);
  for (const action of actions.slice(20, 69)) world.step(action);
  assert.throws(() => world.step({ target_tick: 70, vehicle_repairs: [...repair, ...repair] }), /vehicle repair/i);
  assert.throws(() => world.step({ target_tick: 70, vehicle_repairs: repair,
    physics: { disabled: [{ agent_id: "recovering", position_m: [74.25, 0, 0], yaw_rad: 0 }] } }), /vehicle repair conflicts/i);
  const resumed = world.step({ target_tick: 70, vehicle_repairs: repair });
  assert.equal(resumed.observation.agents[0].movement_id, "mainline-through");
  assert.equal(resumed.observation.agents[0].vehicle_failure, undefined);
  assert(resumed.observation.agents[0].velocity_mps[0] > 0);
});
