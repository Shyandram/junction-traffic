import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";

function scenario() {
  const lane = (id, from, to, successors = []) => ({ id, centerline_m: [from, to], successors, allowed_types: ["car"] });
  return { manifest: { schema_version: "0.1", scenario_id: "stop-sign", site_id: "test", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 240, closed_loop: { model: "lane-following-v1" } },
  map: { topology_version: "connected-3d-v1",
    lanes: [lane("in", [-50, 0, 0], [-3, 0, 0], ["out"]), lane("out", [3, 0, 0], [55, 0, 0])],
    movements: [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: [[-3, 0, 0], [3, 0, 0]] }],
    stop_lines: [{ id: "line", lane_id: "in", line_m: [[-3, -2, 0], [-3, 2, 0]] }], signal_groups: [],
    stop_controls: [{ id: "STOP", stop_line_id: "line", movement_id: "through", min_stop_s: 0.4 }] },
  arrivals: [{ id: "through-car", type: "car", tick: 1, start_lane_id: "in", end_lane_id: "out", entry_front_s_m: 47,
    entry_speed_mps: 8, desired_mps: 8 }] };
}

test("a standalone STOP sign holds the vehicle at the line for complete stopped ticks before crossing", () => {
  const world = new CorridorWorld();
  world.reset(scenario());
  let step = world.step();
  let stopped, passed;
  assert.equal(step.observation.agents[0].velocity_mps[0], 0);
  do {
    const actor = step.observation.agents[0];
    // Front at the stop line. x = −50 + (47 − L/2) and the + L/2 here round when L/2 is not a binary fraction.
    if (!stopped) assert(Math.abs(actor.position_m[0] + actor.length_m / 2 + 3) < 1e-9);
    for (const event of step.events) {
      if (event.type === "stop_sign_full_stop") {
        assert.equal(stopped, undefined);
        stopped = event;
      }
      if (event.type === "stop_sign_pass") passed = event;
    }
    if (step.done) break;
    step = world.step();
  } while (true);
  assert.equal(stopped.tick, 5);
  assert.equal(stopped.stop_control_id, "STOP");
  assert.equal(stopped.stopped_ticks, 4);
  assert.equal(passed.tick, 6);
  assert.equal(passed.stop_line_id, "line");
});

function flashingScenario(state, { until = 241, nextState, cap = 3 } = {}) {
  const model = scenario();
  delete model.map.stop_controls;
  model.map.signal_groups = [{ id: "phase", movement_ids: ["through"], stop_line_ids: ["line"], flashing_yellow_speed_mps: cap }];
  model.signalIntervals = [{ signal_group_id: "phase", state, tick: 0, until_tick: until, source: "test" }];
  if (nextState) model.signalIntervals.push({ signal_group_id: "phase", state: nextState, tick: until, until_tick: 241, source: "test" });
  return model;
}

test("flashing red earns one full stationary tick before crossing and steady green needs no stop", () => {
  for (const [state, firstStopped, passed] of [["flashing_red", 2, 3], ["green", undefined, 2]]) {
    const world = new CorridorWorld();
    assert.equal(world.reset(flashingScenario(state)).signals.phase.state, state);
    const events = [];
    for (let i = 0; i < 5; i++) events.push(...world.step().events);
    assert.equal(events.find(event => event.type === "stop_sign_full_stop")?.tick, firstStopped);
    const pass = events.find(event => event.type === "signal_pass");
    assert.equal(pass.tick, passed);
    if (state === "flashing_red") assert.equal(pass.signal_state, state);
  }
});

test("flashing yellow limits speed through the connector and normal green lets traffic accelerate again", () => {
  const world = new CorridorWorld();
  const model = flashingScenario("flashing_yellow", { until: 70, nextState: "green" });
  model.arrivals[0].entry_front_s_m = 34;
  world.reset(model);
  let entered, cleared, sawRecovery = false;
  for (let i = 0; i < 130; i++) {
    const { observation, events } = world.step();
    const actor = observation.agents.find(agent => agent.id === "through-car");
    const pass = events.find(event => event.type === "signal_pass");
    if (pass) {
      assert.equal(pass.signal_state, "flashing_yellow");
      assert(actor.velocity_mps[0] <= 3 + 1e-8);
      entered = observation.tick;
    }
    if (actor?.movement_id === "through") assert(actor.velocity_mps[0] <= 3 + 1e-8);
    if (actor?.lane_id === "out" && actor.position_m[0] >= 5.25) cleared ??= observation.tick;
    if (observation.tick > 70 && actor?.velocity_mps[0] > 3.1) sawRecovery = true;
  }
  assert(entered < cleared && cleared < 70 && sawRecovery);
});

test("a flash-yellow arrival uses local wet-road grip when choosing its initial caution speed", () => {
  const spawnSpeeds = [];
  for (const wet of [false, true]) {
    const model = flashingScenario("flashing_yellow");
    model.arrivals[0].entry_front_s_m = 42;
    if (wet) model.weather = { volumes: [{ id: "rain", tick: 0, until_tick: 241, min_m: [-55, -4, -1], max_m: [12, 4, 4],
      grip_scale: 0.35 }] };
    const world = new CorridorWorld();
    world.reset(model);
    spawnSpeeds.push(world.step().observation.agents[0].velocity_mps[0]);
    for (let i = 0; i < 100; i++) {
      const { observation, events } = world.step();
      if (events.some(event => event.type === "signal_pass")) assert(observation.agents[0].velocity_mps[0] <= 3 + 1e-8);
    }
  }
  assert(spawnSpeeds[1] < spawnSpeeds[0]);
});

test("a dark signal holds at the line until its next known permissive state", () => {
  const world = new CorridorWorld();
  world.reset(flashingScenario("off", { until: 10, nextState: "green" }));
  const events = [];
  for (let i = 0; i < 20; i++) events.push(...world.step().events);
  assert.equal(events.find(event => event.type === "signal_pass")?.tick, 11);
  assert(!events.some(event => event.type === "stop_sign_full_stop"));
});

test("flashing red re-arms the stop requirement after a dark interval", () => {
  const world = new CorridorWorld();
  const model = flashingScenario("flashing_red", { until: 2, nextState: "off" });
  model.signalIntervals[1].until_tick = 8;
  model.signalIntervals.push({ signal_group_id: "phase", state: "flashing_red", tick: 8, until_tick: 241, source: "test" });
  world.reset(model);
  const events = [];
  for (let i = 0; i < 20; i++) events.push(...world.step().events);
  assert.deepEqual(events.filter(event => event.type === "stop_sign_full_stop").map(event => event.tick), [2, 9]);
  assert.equal(events.find(event => event.type === "signal_pass")?.tick, 10);
});

test("a flashing-red approach yields to an approaching flashing-yellow vehicle in a declared conflict", () => {
  const model = flashingScenario("flashing_red");
  model.map.lanes.push({ id: "main-in", allowed_types: ["car"], centerline_m: [[0, -50, 0], [0, -3, 0]], successors: ["main-out"] },
    { id: "main-out", allowed_types: ["car"], centerline_m: [[0, 3, 0], [0, 55, 0]], successors: [] });
  model.map.movements.push({ id: "main", incoming_lane_id: "main-in", outgoing_lane_id: "main-out", path_m: [[0, -3, 0], [0, 3, 0]],
    conflict_movement_ids: ["through"] });
  model.map.stop_lines.push({ id: "main-line", lane_id: "main-in", line_m: [[-2, -3, 0], [2, -3, 0]] });
  model.map.signal_groups.push({ id: "main-signal", movement_ids: ["main"], stop_line_ids: ["main-line"] });
  model.signalIntervals.push({ signal_group_id: "main-signal", state: "flashing_yellow", tick: 0, until_tick: 241, source: "test" });
  model.arrivals.push({ id: "main-car", type: "car", tick: 1, start_lane_id: "main-in", end_lane_id: "main-out",
    entry_front_s_m: 44, entry_speed_mps: 5, desired_mps: 5 });
  const world = new CorridorWorld();
  world.reset(model);
  const ordered = [];
  let waitedForMajor = false;
  for (let i = 0; i < 100; i++) {
    for (const event of world.step().events) {
      if (event.type === "signal_pass") ordered.push(event.agent_id);
      if (event.type === "yield_wait" && event.agent_id === "through-car" && event.priority_agent_id === "main-car") waitedForMajor = true;
    }
  }
  assert.deepEqual(ordered, ["main-car", "through-car"]);
  assert(waitedForMajor);
});
