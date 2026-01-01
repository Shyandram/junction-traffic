import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { compareSignalFaults, createSignalFaultScenario } from "./corridor-signal-fault-demo.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

function lane(id, centerline_m, successors = []) {
  return { id, centerline_m, successors, allowed_types: ["car", "motorcycle"] };
}

function scene(lanes, arrivals, extra = {}) {
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "controlled-corridor", site_id: "test",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 600,
      closed_loop: { model: "lane-following-v1" },
    },
    map: { topology_version: "connected-3d-v1", lanes, movements: [], stop_lines: [], signal_groups: [] },
    arrivals, ...extra,
  };
}

function arrival(id, entrance, exit, tick = 1) {
  return { id, type: "car", tick, start_lane_id: entrance, end_lane_id: exit, desired_mps: 8 };
}

function run(scenario) {
  const world = new CorridorWorld();
  const initial = world.reset(scenario);
  const steps = [];
  do steps.push(world.step()); while (!steps.at(-1).done);
  for (const [index, step] of steps.entries()) assert.equal(step.observation.tick, index + 1);
  return { initial, steps, events: steps.flatMap(step => step.events) };
}

function signalScene() {
  const scenario = scene([
    lane("west", [[-33, 0, 0], [-5, 0, 0]], ["east"]),
    lane("east", [[5, 0, 0], [80, 0, 0]]),
    lane("south", [[0, -33, 0], [0, -5, 0]], ["north"]),
    lane("north", [[0, 5, 0], [0, 80, 0]]),
  ], [arrival("a", "west", "east"), arrival("b", "south", "north")]);
  scenario.map.movements = [
    { id: "we", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-5, 0, 0], [5, 0, 0]],
      conflict_movement_ids: ["sn"] },
    { id: "sn", incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [[0, -5, 0], [0, 5, 0]] },
  ];
  scenario.map.stop_lines = [
    { id: "west-stop", lane_id: "west", line_m: [[-5, -1, 0], [-5, 1, 0]] },
    { id: "south-stop", lane_id: "south", line_m: [[-1, -5, 0], [1, -5, 0]] },
  ];
  scenario.map.signal_groups = [
    { id: "west-phase", stop_line_ids: ["west-stop"], movement_ids: ["we"] },
    { id: "south-phase", stop_line_ids: ["south-stop"], movement_ids: ["sn"] },
  ];
  scenario.signalIntervals = [
    { signal_group_id: "west-phase", state: "red", tick: 0, until_tick: 100, source: "test" },
    { signal_group_id: "west-phase", state: "green", tick: 100, until_tick: 110, source: "test" },
    { signal_group_id: "west-phase", state: "yellow", tick: 110, until_tick: 115, source: "test" },
    { signal_group_id: "west-phase", state: "red", tick: 115, until_tick: 601, source: "test" },
    { signal_group_id: "south-phase", state: "green", tick: 107, until_tick: 601, source: "test" },
  ];
  return scenario;
}

test("a scheduled signal fault preserves the command, overrides one display, and releases back to the current plan", () => {
  for (const [kind, state] of [["dark", "off"], ["stuck_red", "red"], ["stuck_green", "green"]]) {
    const scenario = signalScene();
    scenario.signalFaults = [{ id: "relay", signal_group_id: "west-phase", kind, tick: 90, until_tick: 140 }];
    scenario.signalIntervals.push({ signal_group_id: "west-phase", state: "green", tick: 180, until_tick: 270, source: "test" });
    scenario.signalIntervals.find(row => row.signal_group_id === "west-phase" && row.tick === 115).until_tick = 180;
    const { steps, events } = run(scenario);
    const at = tick => steps[tick - 1].observation;
    assert.equal(at(89).signal_faults, undefined);
    assert.deepEqual(at(100).signal_faults, [{ fault_id: "relay", signal_group_id: "west-phase", kind,
      commanded_state: "green", displayed_state: state }]);
    assert.equal(at(100).signals["west-phase"].state, state);
    assert.equal(at(120).signals["south-phase"].state, "green");
    assert.equal(events.find(event => event.type === "signal_fault_started").tick, 90);
    assert.equal(events.find(event => event.type === "signal_fault_cleared").tick, 140);
    assert.equal(at(140).signal_faults, undefined);
    assert.equal(at(140).signals["west-phase"].state, "red");
    const west = events.find(event => event.type === "signal_pass" && event.agent_id === "a");
    const south = events.find(event => event.type === "signal_pass" && event.agent_id === "b");
    if (state === "green") {
      assert(west.decision_tick >= 90 && west.decision_tick < 100 && west.tick < south.tick);
      assert.equal(west.signal_fault_id, "relay");
      assert.equal(west.commanded_signal_state, "red");
      assert.equal(west.signal_state, "green");
      assert(steps[south.tick - 2].observation.agents.find(agent => agent.id === "a").lane_id === "east");
    } else {
      assert(west.decision_tick >= 180 && south.tick < west.tick);
    }
    assert.equal(events.filter(event => event.type === "despawn").length, 2);
  }
});

test("signal fault schedules reject unknown groups, empty and overlapping intervals", () => {
  const model = signalScene();
  const fault = { id: "relay", signal_group_id: "west-phase", kind: "dark", tick: 90, until_tick: 140 };
  for (const signalFaults of [[{ ...fault, signal_group_id: "missing" }], [{ ...fault, kind: "unknown" }],
    [{ ...fault, tick: 140 }], [fault, { ...fault, id: "other", tick: 100 }]]) {
    assert.throws(() => new CorridorWorld().reset({ ...model, signalFaults }), /signal fault/i);
  }
});

test("a scheduled display fault overrides the output of an external signal command until clearance", () => {
  const model = signalScene();
  model.arrivals = [];
  Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1",
    external_signal_group_ids: ["west-phase"] });
  model.signalFaults = [{ id: "relay", signal_group_id: "west-phase", kind: "stuck_red", tick: 1, until_tick: 3 }];
  const world = new CorridorWorld();
  world.reset(model);
  const first = world.step({ target_tick: 1, signals: { "west-phase": "green" } });
  assert.equal(first.observation.signal_faults[0].commanded_state, "green");
  assert.equal(first.observation.signals["west-phase"].state, "red");
  const second = world.step({ target_tick: 2, signals: { "west-phase": "yellow" } });
  assert.equal(second.observation.signal_faults[0].commanded_state, "yellow");
  assert(!second.events.some(event => event.type === "signal_fault_started"));
  const cleared = world.step({ target_tick: 3, signals: { "west-phase": "green" } });
  assert.equal(cleared.observation.signals["west-phase"].state, "green");
  assert.equal(cleared.observation.signal_faults, undefined);
});

test("an independent signal fail-safe detects continuing faults and restarts all-red after a relapse", () => {
  const model = signalScene();
  model.arrivals = [];
  model.map.signal_fail_safes = [{ id: "cabinet", detection_ticks: 3, recovery_all_red_ticks: 4,
    fallback_displays: { "west-phase": "off", "south-phase": "off" } }];
  const fault = (id, signal_group_id, kind, tick, until_tick) => ({ id, signal_group_id, kind, tick, until_tick });
  model.signalFaults = [fault("green", "west-phase", "stuck_green", 1, 8), fault("red", "south-phase", "stuck_red", 6, 11),
    fault("relapse", "west-phase", "dark", 13, 14), fault("short", "west-phase", "stuck_red", 20, 22)];
  const { steps, events } = run(model);
  const at = tick => steps[tick - 1].observation;
  assert.equal(at(3).signals["west-phase"].state, "green");
  assert.equal(at(3).signal_fail_safes, undefined);
  assert.deepEqual(at(4).signal_faults[0], { fault_id: "green", signal_group_id: "west-phase", kind: "stuck_green",
    commanded_state: "red", fault_displayed_state: "green", displayed_state: "off", fail_safe_id: "cabinet" });
  for (const tick of [4, 8, 10, 13]) {
    assert.equal(at(tick).signal_fail_safes[0].phase, "fallback");
    assert(Object.values(at(tick).signals).every(({ state }) => state === "off"));
  }
  for (const tick of [11, 12, 14, 17]) {
    assert.equal(at(tick).signal_fail_safes[0].phase, "recovery_all_red");
    assert(Object.values(at(tick).signals).every(({ state }) => state === "red"));
  }
  assert.equal(at(18).signal_fail_safes, undefined);
  assert.equal(at(20).signal_fail_safes, undefined);
  assert.deepEqual(events.filter(event => event.type === "signal_fail_safe_phase").map(row => [row.tick, row.phase]),
    [[4, "fallback"], [11, "recovery_all_red"], [13, "fallback"], [14, "recovery_all_red"], [18, "normal"]]);
});

// T2 (G27 1b Task 7C, Q3): the car admitted at tick 446 meets the recovery all-red phase that begins at tick 450 under it (a red that appears under an existing car is
// in no row of census table 4): 2.5 m/s and 0.05 m left at tick 456, it cannot stop. pre-g27 clamps it at the line until 48 s; "off" brakes it at capability, records one
// red_overrun (model onset, a rule class: no collision) and it passes at tick 456 (45.6 s). Every other assertion is unchanged.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`the signal recovery comparison activates flashing road rules and waits for all-red clearance${suffix}`, () => {
  const { requested, cases } = compareSignalFaults({ recovery: true, behaviourLegacy: legacy });
  const unmanaged = cases["unmanaged-recovery"], cutoff = cases["cutoff-recovery"], flash = cases["flash-recovery"];
  for (const result of Object.values(cases)) {
    assert.equal(result.completed, requested);
    assert.equal(result.footprints.unique_vehicle_pairs, 0);
  }
  const pass = (result, id) => result.passes.find(row => row.agent_id === id);
  assert.equal(pass(unmanaged, "major-priority").commanded_state, "red");
  assert.equal(pass(cutoff, "major-priority").type, "junction_pass");
  assert.equal(pass(flash, "major-priority").displayed_state, "flashing_yellow");
  assert.equal(pass(flash, "minor-competing").displayed_state, "flashing_red");
  assert(pass(flash, "major-priority").time_s < pass(flash, "minor-competing").time_s);
  assert(pass(unmanaged, "major-at-recovery").time_s < 48);
  if (legacy === "pre-g27") for (const result of [cutoff, flash]) assert(pass(result, "major-at-recovery").time_s > 48);
  else for (const name of ["cutoff-recovery", "flash-recovery"]) {
    assert.equal(pass(cases[name], "major-at-recovery").time_s, 45.6);
    const world = new CorridorWorld();
    world.reset(createSignalFaultScenario(name, legacy));
    const events = [];
    let frame;
    do { frame = world.step(); events.push(...frame.events); } while (!frame.done);
    const overruns = events.filter(event => /_overrun$/.test(event.type) && event.agent_id === "major-at-recovery");
    assert.deepEqual(overruns.map(event => [event.type, event.tick, event.source, event.reason, event.onset, event.physical, event.counts_as_collision]),
      [["red_overrun", 456, "closedGate", "signal", "model", false, false]]);
    assert.equal(events.filter(event => event.type === "safety_brake").length, 0);
  }
});

test("signal fail-safe configurations reject duplicate group ownership and invalid indications", () => {
  const model = signalScene();
  const settings = { id: "cabinet", detection_ticks: 3, recovery_all_red_ticks: 4, fallback_displays: { "west-phase": "off" } };
  for (const rows of [[{ ...settings, fallback_displays: { missing: "off" } }],
    [{ ...settings, fallback_displays: { "west-phase": "green" } }], [settings, { ...settings, id: "second" }],
    [{ ...settings, recovery_all_red_ticks: 0 }]]) {
    model.map.signal_fail_safes = rows;
    assert.throws(() => new CorridorWorld().reset(model), /signal fail-safe/i);
  }
});

test("a scripted vehicle can cross its red only after a committed conflicting vehicle has cleared", () => {
  const model = signalScene();
  model.signalIntervals = [
    { signal_group_id: "west-phase", state: "red", tick: 0, until_tick: 200, source: "test" },
    { signal_group_id: "west-phase", state: "green", tick: 200, until_tick: 601, source: "test" },
    { signal_group_id: "south-phase", state: "green", tick: 0, until_tick: 601, source: "test" },
  ];
  Object.assign(model.arrivals[0], { type: "motorcycle", entry_front_s_m: 25, entry_speed_mps: 1, desired_mps: 5,
    red_entry: { movement_id: "we", tick: 20, until_tick: 180 } });
  Object.assign(model.arrivals[1], { entry_front_s_m: 26, entry_speed_mps: 5, desired_mps: 5 });
  model.arrivals.push({ ...arrival("follower", "west", "east", 2), entry_front_s_m: 10 });
  const { events, steps } = run(model);
  const passes = events.filter(row => row.type === "signal_pass");
  assert.deepEqual(passes.map(row => row.agent_id), ["b", "a", "follower"]);
  const [, runner, follower] = passes;
  assert(runner.decision_tick >= 20 && runner.decision_tick < 180);
  assert(follower.decision_tick >= 200);
  const violations = events.filter(row => row.type === "vehicle_signal_violation");
  assert.equal(violations.length, 1);
  assert.equal(violations[0].tick, runner.tick);
  assert.equal(violations[0].movement_id, "we");
  assert.equal(violations[0].signal_state, "red");
  assert(steps.some(({ observation }) => observation.agents.some(row => row.id === "a" && row.wait_reason === "conflict")));
  const conflictingCar = steps[runner.tick - 2].observation.agents.find(row => row.id === "b");
  assert.equal(conflictingCar.lane_id, "north");
  assert(conflictingCar.s_m >= conflictingCar.length_m / 2);
});

test("a red entry window cannot bypass a closure or admit a vehicle on a yellow indication", () => {
  const model = signalScene();
  model.arrivals = [{ ...model.arrivals[0], red_entry: { movement_id: "we", tick: 20, until_tick: 90 } }];
  model.closures = [{ lane_id: "east", tick: 0, until_tick: 90 }];
  assert.equal(run(model).events.find(event => event.type === "signal_pass").decision_tick, 100);
  model.closures = [];
  model.signalIntervals[0].state = "yellow";
  assert.equal(run(model).events.find(event => event.type === "signal_pass").decision_tick, 100);
  for (const red_entry of [{ movement_id: "sn", tick: 20, until_tick: 180 }, { movement_id: "we", tick: 20, until_tick: 20 }]) {
    model.arrivals[0].red_entry = red_entry;
    assert.throws(() => new CorridorWorld().reset(model), /red entry/i);
  }
});

test("an occupied crosswalk and a rail warning can each outlast a vehicle's red entry window", () => {
  for (const guard of ["pedestrian", "rail"]) {
    const model = signalScene();
    model.arrivals = [{ ...model.arrivals[0], entry_front_s_m: 25, desired_mps: 5,
      red_entry: { movement_id: "we", tick: 20, until_tick: 90 } }];
    if (guard === "pedestrian") {
      model.map.crosswalks = [{ id: "walking", path_m: [[0, -4, 0], [0, 4, 0]], conflict_movement_ids: ["we"] }];
      model.pedestrians = [{ id: "walker", crosswalk_id: "walking", tick: 15, speed_mps: 1 }];
    } else model.map.rail_crossings = [{ id: "rails", movement_ids: ["we"],
      trains: [{ id: "train", warning_tick: 15, enter_tick: 25, exit_tick: 95 }] }];
    const { events, steps } = run(model);
    assert(!events.some(event => event.type === "vehicle_signal_violation"));
    assert.equal(events.find(event => event.type === "signal_pass").decision_tick, 100);
    assert(steps.slice(20, 89).some(({ observation }) => observation.agents.some(row => row.id === "a" &&
      row.wait_reason === (guard === "pedestrian" ? "pedestrian_crossing" : "rail_crossing"))));
  }
});

test("synchronous arrivals validate red entry atomically and carry valid windows into later steps", () => {
  const model = signalScene();
  const [{ tick, ...row }] = model.arrivals;
  model.arrivals = [];
  Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld();
  world.reset(model);
  const request = { ...row, entry_front_s_m: 25, red_entry: { movement_id: "we", tick: 20, until_tick: 95 } };
  assert.throws(() => world.step({ target_tick: tick, arrivals: [{ ...request, red_entry: { ...request.red_entry, movement_id: "sn" } }] }), /red entry/i);
  assert.deepEqual(world.step({ target_tick: tick, arrivals: [request] }).boundary.entered, [row.id]);
  const events = Array.from({ length: 99 }, (_, index) => world.step({ target_tick: index + 2 }).events).flat();
  const violations = events.filter(row => row.type === "vehicle_signal_violation");
  assert.equal(violations.length, 1);
  assert(20 <= violations[0].decision_tick && violations[0].decision_tick < 95);
});

test("signal grants use the decision tick and a committed car clears on red before opposing release", () => {
  const { initial, steps, events } = run(signalScene());
  assert.equal(initial.signals["west-phase"].state, "red");
  assert.equal(initial.signals["south-phase"].state, "unknown");
  assert(steps.slice(0, 100).some(({ observation }) => observation.agents.some(agent =>
    agent.id === "a" && agent.wait_reason === "signal")));
  const entered = events.filter(event => event.type === "signal_pass");
  assert.deepEqual(entered.map(event => event.agent_id), ["a", "b"]);
  assert(entered[0].decision_tick >= 100 && entered[0].decision_tick < 110);
  for (const { observation } of steps) {
    const west = observation.agents.find(agent => agent.id === "a");
    const south = observation.agents.find(agent => agent.id === "b");
    if (observation.tick === entered[1].tick - 1) {
      assert(west.lane_id === "east" && west.s_m >= west.length_m / 2);
      assert.equal(south.wait_reason, "conflict");
    }
    if (observation.tick < 101 && west) assert(west.position_m[0] + west.length_m / 2 <= -5 + 1e-8);
  }
  assert(events.some(event => event.agent_id === "a" && event.type === "lane_enter" &&
    event.lane_id === "east" && event.tick > 115));
  assert.equal(events.filter(event => event.type === "despawn").length, 2);
});

test("a scheduled arrival cannot enter at a speed that overruns a red signal", () => {
  const scenario = signalScene();
  scenario.arrivals = [{ ...scenario.arrivals[0], desired_mps: 12, entry_speed_mps: 12, entry_front_s_m: 27 }];
  scenario.map.lanes = scenario.map.lanes.slice(0, 2);
  scenario.map.stop_lines = scenario.map.stop_lines.slice(0, 1);
  scenario.map.movements = [{ ...scenario.map.movements[0], conflict_movement_ids: [] }];
  const state = state => [{ signal_group_id: "west-phase", state, tick: 0, until_tick: 601, source: "test" }];
  scenario.map.signal_groups = [scenario.map.signal_groups[0]];
  scenario.signalIntervals = state("red");
  const red = run(scenario);
  assert.equal(red.steps[0].observation.agents[0].velocity_mps[0], Math.sqrt(2 * 4 * 1));
  assert(red.steps.every(({ observation }) => observation.agents[0].position_m[0] + CAR_LENGTH_M / 2 <= -5 + 1e-8));
  assert(!red.events.some(event => event.type === "signal_pass" || event.type === "safety_brake"));
  const wet = run({ ...scenario, weather: { ambient: { grip_scale: 0.5 } } });
  assert.equal(wet.steps[0].observation.agents[0].velocity_mps[0], 2);
  assert(!wet.events.some(event => event.type === "signal_pass" || event.type === "safety_brake"));
  scenario.signalIntervals = [{ ...state("green")[0], until_tick: 1 }, { ...state("red")[0], tick: 1 }];
  assert.equal(run(scenario).steps[0].observation.agents[0].velocity_mps[0], Math.sqrt(2 * 4 * 1));
  scenario.signalIntervals = state("green");
  assert.equal(run(scenario).steps[0].observation.agents[0].velocity_mps[0], 12);
});

function responseScene(mode, seconds = 0.3) {
  const scenario = signalScene();
  scenario.arrivals = [scenario.arrivals[0]];
  scenario.signalIntervals = [
    { signal_group_id: "west-phase", state: "red", tick: 0, until_tick: 100, source: "test" },
    { signal_group_id: "west-phase", state: "green", tick: 100, until_tick: 601, source: "test" },
  ];
  scenario.manifest.closed_loop.queue_start_response = { mode, seed: 7, distance_m: 12, by_type_s: { car: [seconds, seconds] } };
  return scenario;
}

test("stopped signal heads honor the start response and rolling traffic keeps its original timing", () => {
  const head = responseScene("signal_head");
  const baseline = structuredClone(head);
  delete baseline.manifest.closed_loop.queue_start_response;
  const original = run(baseline).events.find(e => e.type === "signal_pass");
  const result = run(head);
  assert.deepEqual(result, run(head));
  const responded = result.events.find(e => e.type === "signal_pass");
  assert.equal(responded.decision_tick, original.decision_tick + 3);
  assert.equal(result.events.find(e => e.type === "queue_start_wait").delay_ticks, 3);
  assert(result.steps.slice(100, 103).every(({ observation }) => observation.agents[0].wait_reason === "queue_start_response"));

  for (const scenario of [head, baseline]) Object.assign(scenario.arrivals[0], { tick: 105, entry_front_s_m: 13, entry_speed_mps: 3 });
  assert.deepEqual(run(head), run(baseline));
});

test("a red after a short green cancels a pending start and requires a fresh response", () => {
  const scenario = responseScene("signal_head");
  scenario.signalIntervals.splice(1, 1,
    { signal_group_id: "west-phase", state: "green", tick: 100, until_tick: 102, source: "test" },
    { signal_group_id: "west-phase", state: "red", tick: 102, until_tick: 160, source: "test" },
    { signal_group_id: "west-phase", state: "green", tick: 160, until_tick: 601, source: "test" });
  const { events } = run(scenario);
  assert.deepEqual(events.filter(event => event.type === "queue_start_wait").map(event => event.decision_tick), [100, 160]);
  assert.equal(events.find(event => event.type === "signal_pass").decision_tick, 163);
});

// G27 1b Task 5 (D58, T3 re-expression, Ruling 1b-P). The scene assumes the follower is at rest behind `a` when the green comes at tick 100.
// Under the wall rule it is (it stops at its stopping-distance bound by tick 85). Under leader-braking-v1 it closes on a stopped queue
// at about gap / headway and creeps the last 1.3 m for more than 4 s (diag H, off: 0.29 -> 0.19 m/s at ticks 96-100, s 19.10-19.19), so
// it is still moving at green and the start response, which needs `speed === 0` and a "queue" wait, never asks it. The off twin keeps the
// assertion and moves the follower's arrival from tick 30 to tick 2 so it is at rest before the green; the original is pinned pre-g27.
function queueResponseFollower(behaviourLegacy, followerTick, greenTick = 100) {
  const head = responseScene("signal_head");
  const queue = responseScene("signal_queue");
  for (const scenario of [head, queue]) {
    scenario.manifest.closed_loop.behaviour_legacy = behaviourLegacy;
    scenario.arrivals.push(arrival("follower", "west", "east", followerTick));
    scenario.signalIntervals = [
      { signal_group_id: "west-phase", state: "red", tick: 0, until_tick: greenTick, source: "test" },
      { signal_group_id: "west-phase", state: "green", tick: greenTick, until_tick: 601, source: "test" },
    ];
  }
  const get = scenario => run(scenario).events.filter(e => e.type === "queue_start_wait").map(e => e.agent_id);
  assert.deepEqual(get(head), ["a"]);
  assert.deepEqual(get(queue), ["a", "follower"]);
}

test("queue response also holds a previously blocked follower on the open approach", () => queueResponseFollower("pre-g27", 30));
// Arriving at tick 2 does not help alone: the follower cannot enter until `a` has moved 6 m up the lane (about tick 26), so it still settles
// about tick 100 (Actions 46688635123: the follower had not waited). The twin also moves the green to tick 160, so it is at rest before it.
test("queue response also holds a previously blocked follower on the open approach (g27-1b)", () => queueResponseFollower("off", 2, 160));

test("a closed lane without a detour queues at its entrance and drains after reopening", () => {
  const scenario = scene([
    lane("approach", [[0, 0, 0], [60, 0, 0]], ["tunnel"]),
    lane("tunnel", [[60, 0, 0], [130, 0, 0]]),
  ], [arrival("a", "approach", "tunnel"), arrival("b", "approach", "tunnel", 15)]);
  scenario.closures = [{ lane_id: "tunnel", tick: 5, until_tick: 170 }];
  const { steps, events } = run(scenario);
  assert(steps.some(({ observation }) => observation.agents.some(agent => agent.wait_reason === "closure")));
  assert.deepEqual(events.filter(event => event.type === "lane_closed" || event.type === "lane_reopened")
    .map(event => [event.type, event.tick]), [["lane_closed", 5], ["lane_reopened", 170]]);
  assert.deepEqual(steps[98].observation.closed_lane_ids, ["tunnel"]);
  const entries = events.filter(event => event.type === "lane_enter");
  assert.equal(entries.length, 2);
  assert(entries.every(event => event.decision_tick >= 170));
  assert.equal(events.filter(event => event.type === "despawn").length, 2);
});

test("leader braking cannot release a follower through a red signal", () => {
  const candidate = signalScene();
  candidate.manifest.closed_loop.following = "leader-braking-v1";
  candidate.arrivals.push(arrival("west-follower", "west", "east", 20));
  const { steps, events } = run(candidate);
  for (const { observation } of steps.slice(0, 100)) {
    for (const car of observation.agents.filter(row => row.lane_id === "west")) {
      assert(car.position_m[0] + car.length_m / 2 <= -5 + 1e-8);
    }
  }
  assert(events.every(event => event.type !== "signal_pass" || event.decision_tick >= 100));
});

test("changes the route ahead of the fork without resetting progress or the destination", () => {
  const scenario = scene([
    lane("approach", [[0, 0, 0], [60, 0, 0]], ["tunnel", "ridge"]),
    lane("tunnel", [[60, 0, 0], [130, 0, 0]], ["exit"]),
    lane("ridge", [[60, 0, 0], [95, 20, 10], [130, 0, 0]], ["exit"]),
    lane("exit", [[130, 0, 0], [200, 0, 0]]),
  ], [arrival("a", "approach", "exit")]);
  scenario.closures = [{ lane_id: "tunnel", tick: 30, until_tick: 280 }];
  const { steps, events } = run(scenario);
  const change = events.find(event => event.type === "route_changed");
  assert.equal(change.decision_tick, 30);
  assert.equal(change.destination_lane_id, "exit");
  const before = steps[28].observation.agents[0];
  const after = steps[30].observation.agents[0];
  assert(after.s_m > before.s_m && after.s_m - before.s_m <= 1.6 + 1e-8);
  assert.deepEqual(events.filter(event => event.type === "lane_enter").map(event => event.lane_id), ["ridge", "exit"]);
  assert.equal(events.filter(event => event.type === "despawn").length, 1);
});

test("a vehicle whose nose already passed the closure point clears the lane while a follower waits", () => {
  const scenario = scene([
    lane("approach", [[0, 0, 0], [60, 0, 0]], ["tunnel"]),
    lane("tunnel", [[60, 0, 0], [130, 0, 0]]),
  ], [arrival("a", "approach", "tunnel"), arrival("b", "approach", "tunnel", 40)]);
  const { steps } = run(scenario);
  const before = steps.find(({ observation }) => observation.agents.some(agent => agent.id === "a" &&
    agent.lane_id === "approach" && agent.position_m[0] + agent.length_m / 2 > 60));
  const close = before.observation.tick;
  scenario.closures = [{ lane_id: "tunnel", tick: close, until_tick: 220 }];
  const entries = run(scenario).events.filter(event => event.type === "lane_enter" && event.lane_id === "tunnel");
  assert.deepEqual(entries.map(event => event.agent_id), ["a", "b"]);
  assert(entries[0].decision_tick >= close && entries[0].decision_tick < 220);
  assert(entries[1].decision_tick >= 220);
});

test("reconsiders a previously unavailable route when the alternate lane reopens", () => {
  const scenario = scene([
    lane("approach", [[0, 0, 0], [60, 0, 0]], ["tunnel", "ridge"]),
    lane("tunnel", [[60, 0, 0], [130, 0, 0]], ["exit"]),
    lane("ridge", [[60, 0, 0], [90, 20, 8], [130, 0, 0]], ["exit"]),
    lane("exit", [[130, 0, 0], [200, 0, 0]]),
  ], [arrival("a", "approach", "exit")]);
  scenario.closures = [
    { lane_id: "tunnel", tick: 1, until_tick: 280 },
    { lane_id: "ridge", tick: 1, until_tick: 130 },
  ];
  const report = run(scenario);
  assert(report.steps.slice(0, 129).some(({ observation }) => observation.agents[0]?.wait_reason === "closure"));
  const routeChange = report.events.find(event => event.type === "route_changed");
  assert.equal(routeChange.decision_tick, 130);
  assert.equal(routeChange.next_lane_id, "ridge");
  assert(report.events.some(event => event.type === "despawn" && event.agent_id === "a"));
});

test("validates stop position, signal intervals and closure intervals", () => {
  const world = new CorridorWorld();
  const badStop = signalScene();
  badStop.map.stop_lines[0].line_m = [[-9, -1, 0], [-9, 1, 0]];
  assert.throws(() => world.reset(badStop), /Stop line west-stop.*endpoint/);
  const overlap = signalScene();
  overlap.signalIntervals.push({ signal_group_id: "west-phase", state: "green", tick: 3, until_tick: 6, source: "test" });
  assert.throws(() => world.reset(overlap), /Signal intervals overlap/);
  const badClosure = signalScene();
  badClosure.closures = [{ lane_id: "west", tick: 3, until_tick: 10 }, { lane_id: "west", tick: 8, until_tick: 15 }];
  assert.throws(() => world.reset(badClosure), /Closure intervals overlap/);
});

test("the tunnel closure comparison preserves demand and measures a detour and recovery", () => {
  const cli = () => spawnSync(process.execPath, ["research/corridor-cli.mjs", "--compare-closure"], { encoding: "utf8" });
  const first = cli();
  assert.equal(first.status, 0, first.stderr);
  const report = JSON.parse(first.stdout);
  assert.equal(report.duration_s, 1260);
  const [blocked, detour] = report.runs;
  assert.equal(blocked.rerouted, 0);
  assert(detour.rerouted > 0);
  assert(blocked.peak_queue > detour.peak_queue);
  assert(blocked.peak_stopped_on_bridge > 0);
  assert.equal(detour.peak_stopped_on_bridge, 0);
  assert(blocked.seconds_to_recover > 0);
  assert.equal(detour.seconds_to_recover, 0);
  for (const run of report.runs) {
    assert.equal(run.requested, 224);
    assert.equal(run.completed, run.requested);
    assert.equal(run.unfinished, 0);
    assert.equal(run.safety_brakes, 0, "the portal must anticipate receiving-space occupancy");
  }
  const repeat = cli();
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.deepEqual(JSON.parse(repeat.stdout), report);
});
