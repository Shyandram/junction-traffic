import assert from "node:assert/strict";
import test from "node:test";

import { nativeCore } from "../physics/native-core.js";
import { CorridorWorld } from "./corridor-world.mjs";
import { findYieldBlocker, predictPriorityApproaches } from "./corridor-yield.mjs";

test("native priority forecasts batch direct approaches and intermediate circulating links", { skip: !nativeCore }, () => {
  // Entry station, direct/roundabout lookahead, circulating source and target bits.
  const transitions = new Float64Array([8, -1, -1, 3, 13, 10, -1, 3, 19, 24, 24, 3, 10, 8, -1, 0]);
  // Transition start/count, front station, speed, cruise and acceleration.
  const vehicles = new Float64Array([0, 3, 6, 6, 6, 2, 0, 3, 14, 6, 6, 2, 3, 1, 6, 4, 4, 2]);
  const output = new Float64Array(25);
  assert.equal(nativeCore.predictPriorityApproaches(transitions, vehicles, 24, 1e-8, output), 5);
  assert.deepEqual([...output], [
    0, 0, 2, 0, 2,
    0, 1, 7, 0, 2,
    0, 2, 13, 13 / 6, 7,
    1, 2, 5, 5 / 6, 3,
    2, 0, 4, 1, 1,
  ]);
});

test("roundabout forecasts stay on the circulating route and stop at ineligible transitions", () => {
  const roundabout = { lanes: new Set(["ring-1", "ring-2", "ring-3", "ring-4"]),
    lookahead: new Map([["priority", 24]]), distance: 24 };
  const agent = { id: "other", position: 4, speed: 6, cruise: 6, profile: { length: 4, acceleration: 2 }, route: {
    laneIds: ["ring-1", "ring-2", "ring-3", "ring-4"],
    transitions: [
      { nextLane: "ring-2", entry: 8, movementId: "upstream" },
      { nextLane: "ring-3", entry: 13 },
      { nextLane: "ring-4", entry: 19, movementId: "priority" },
    ],
  } };
  const rule = { priorities: ["priority"], distance: 24, gap: 3, mode: "roundabout" };
  const predicts = (other, blocked, upstreamControl) => predictPriorityApproaches([other], roundabout.lookahead,
    (_, transition) => blocked === undefined || transition.movementId !== blocked, 1e-8, roundabout,
    (_, transition) => upstreamControl === undefined || transition.movementId !== upstreamControl);
  const normal = predicts(agent);
  assert.equal(findYieldBlocker(rule, normal, "entering").distance, 13);
  assert.equal(findYieldBlocker({ ...rule, mode: undefined }, normal, "entering"), null);
  assert.equal(findYieldBlocker({ ...rule, distance: 12 }, normal, "entering"), null);
  assert.equal(findYieldBlocker({ ...rule, gap: 2 }, normal, "entering"), null);
  assert.equal(findYieldBlocker(rule, predicts(agent, "upstream"), "entering"), null);
  assert.equal(findYieldBlocker(rule, predicts(agent, undefined, "upstream"), "entering"), null);

  const notYetCirculating = { ...agent, route: { ...agent.route, laneIds: ["side-road", ...agent.route.laneIds.slice(1)] } };
  assert.equal(findYieldBlocker(rule, predicts(notYetCirculating), "entering"), null);
  const leaving = { ...agent, route: { ...agent.route, transitions: [{ ...agent.route.transitions[0], nextLane: "exit" }] } };
  assert.equal(findYieldBlocker(rule, predicts(leaving), "entering"), null);
});

function scene({ highTick = 1, red = false, closed = false } = {}) {
  const lane = (id, type, centerline_m, successors = []) => ({ id, centerline_m, successors, allowed_types: [type] });
  const model = {
    manifest: { schema_version: "0.1", scenario_id: "yield-test", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 420, closed_loop: { model: "lane-following-v1" } },
    map: {
      topology_version: "connected-3d-v1",
      lanes: [
        lane("west", "car", [[-29, 0, 0], [-1, 0, 0]], ["east"]),
        lane("east", "car", [[4, 0, 0], [40, 0, 0]]),
        lane("south", "motorcycle", [[0, -58, 0], [0, -1, 0]], ["north"]),
        lane("north", "motorcycle", [[0, 4, 0], [0, 41, 0]]),
      ],
      movements: [
        { id: "turn", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-1, 0, 0], [4, 0, 0]] },
        { id: "through", incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [[0, -1, 0], [0, 4, 0]] },
      ],
      stop_lines: [], signal_groups: [],
      yield_rules: [{ id: "turn-yields", movement_id: "turn", priority_movement_ids: ["through"],
        min_gap_s: 3, priority_lookahead_m: 35 }],
    },
    arrivals: [
      { id: "car", type: "car", tick: 1, start_lane_id: "west", end_lane_id: "east", desired_mps: 6 },
      { id: "moto", type: "motorcycle", tick: highTick, start_lane_id: "south", end_lane_id: "north", desired_mps: 10 },
    ],
  };
  if (red) {
    model.map.stop_lines.push({ id: "south-stop", lane_id: "south", line_m: [[-1, -1, 0], [1, -1, 0]] });
    model.map.signal_groups.push({ id: "moto-light", movement_ids: ["through"], stop_line_ids: ["south-stop"] });
    model.signalIntervals = [
      { signal_group_id: "moto-light", state: "red", source: "test", tick: 0, until_tick: 150 },
      { signal_group_id: "moto-light", state: "green", source: "test", tick: 150, until_tick: 421 },
    ];
  }
  if (closed) model.closures = [{ lane_id: "north", tick: 0, until_tick: 150 }];
  return model;
}

function execute(scenario) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const events = [];
  const held = new Set();
  let result;
  do {
    result = world.step();
    events.push(...result.events);
    for (const agent of result.observation.agents) if (agent.wait_reason === "yield") held.add(agent.id);
  } while (!result.done);
  return { events, held };
}

test("a permissive turn waits for an approaching priority motorcycle then clears after the motorcycle", t => {
  const batches = nativeCore && t.mock.method(nativeCore, "advanceCenteredRoadBatch");
  const model = scene();
  const { events, held } = execute(model);
  const entries = events.filter(event => event.type === "movement_enter");
  assert.deepEqual(entries.map(event => event.agent_id), ["moto", "car"]);
  assert.deepEqual(held, new Set(["car"]));
  const throughExit = events.find(event => event.type === "lane_enter" && event.agent_id === "moto");
  const release = events.find(event => event.type === "yield_pass");
  assert.equal(release.rule_id, "turn-yields");
  assert(release.tick > throughExit.tick);
  assert(events.some(event => event.type === "yield_wait" && event.rule_id === "turn-yields" && event.priority_movement_id === "through"));
  assert.equal(events.filter(event => event.type === "despawn").length, 2);
  assert(!events.some(event => event.type === "signal_pass"));
  assert.deepEqual(execute(model), { events, held });
  if (batches) assert(batches.mock.callCount() > 0, "yielding and priority-only routes should use the native batch");
});

test("future, red, or closed priority approaches do not suppress a free turn", () => {
  for (const options of [{ highTick: 150 }, { red: true }, { closed: true }]) {
    const { events, held } = execute(scene(options));
    assert.deepEqual(events.filter(event => event.type === "movement_enter").map(event => event.agent_id), ["car", "moto"]);
    assert.deepEqual(held, new Set());
  }
});

test("a configured yielding approach slows to its crossing speed without waiting for a visible rival", () => {
  function crossingSpeed(approachSpeed, signal) {
    const options = { highTick: 200 };
    const model = signal ? signalizedTurn(signal, options) : scene(options);
    const [rule] = model.map.yield_rules;
    if (approachSpeed !== undefined) rule.approach_speed_mps = approachSpeed;
    const world = new CorridorWorld();
    world.reset(model);
    for (let tick = 0; tick < 200; tick++) {
      const frame = world.step();
      assert(!frame.events.some(event => event.type === "safety_brake" || event.type === "yield_wait"));
      const car = frame.observation.agents.find(agent => agent.id === "car");
      if (car && car.position_m[0] + car.length_m / 2 >= -1) return Math.hypot(...car.velocity_mps);
    }
    assert.fail("The unobstructed yield movement should complete");
  }
  assert(crossingSpeed() > 5.9);
  const capped = crossingSpeed(3);
  assert(capped <= 3 + 1e-8, `Observed crossing speed ${capped}`);
  assert(crossingSpeed(3, "green") > 5.9);
  assert(crossingSpeed(3, "permissive_green") <= 3 + 1e-8);
  assert.throws(() => crossingSpeed(0), /Invalid approach speed/);
});

test("an optional clearance margin holds a slow vehicle whose rear would occupy the junction", () => {
  const make = enabled => {
    const model = scene();
    Object.assign(model.arrivals[0], { entry_front_s_m: 28, entry_speed_mps: 0, desired_mps: 2 });
    Object.assign(model.arrivals[1], { entry_front_s_m: 19, entry_speed_mps: 10 });
    Object.assign(model.map.yield_rules[0], { min_gap_s: 1, priority_lookahead_m: 55,
      ...(enabled && { clearance_margin_s: 0.5 }) });
    return model;
  };
  const entries = enabled => execute(make(enabled)).events.filter(event => event.type === "movement_enter").map(row => row.agent_id);
  assert.deepEqual(entries(false), ["car", "moto"]);
  assert.deepEqual(entries(true), ["moto", "car"]);
  const invalid = make(true);
  invalid.map.yield_rules[0].clearance_margin_s = -0.01;
  assert.throws(() => new CorridorWorld().reset(invalid), /Invalid clearance margin/);
});

test("a slow connector extends the predicted clearance even when the yielding driver has a higher cruise speed", () => {
  const model = scene();
  Object.assign(model.arrivals[0], { entry_front_s_m: 28, entry_speed_mps: 0, desired_mps: 8 });
  Object.assign(model.arrivals[1], { entry_front_s_m: 17, entry_speed_mps: 10 });
  Object.assign(model.map.yield_rules[0], { min_gap_s: 1, priority_lookahead_m: 55, clearance_margin_s: 0.5 });
  const first = () => execute(model).events.find(event => event.type === "movement_enter").agent_id;
  assert.equal(first(), "car");
  model.map.movements[0].speed_limit_mps = 2;
  assert.equal(first(), "moto");
});

function signalizedTurn(state, options) {
  const model = scene(options);
  model.map.stop_lines.push({ id: "west-stop", lane_id: "west", line_m: [[-1, -1, 0], [-1, 1, 0]] });
  model.map.signal_groups.push({ id: "turn-light", movement_ids: ["turn"], stop_line_ids: ["west-stop"] });
  model.map.yield_rules[0].when_signal = "permissive_green";
  (model.signalIntervals ??= []).push({ signal_group_id: "turn-light", state, source: "test", tick: 0, until_tick: 421 });
  return model;
}

test("a permissive green yields to eligible priority traffic while a protected green uses the conflict reservation only", () => {
  const permissive = execute(signalizedTurn("permissive_green"));
  const protectedTurn = execute(signalizedTurn("green"));
  const entries = run => run.events.filter(event => event.type === "movement_enter").map(event => event.agent_id);
  assert.deepEqual(entries(permissive), ["moto", "car"]);
  assert.deepEqual(entries(protectedTurn), ["car", "moto"]);
  assert(permissive.held.has("car"));
  assert(!protectedTurn.held.has("car"));
  assert.equal(permissive.events.find(event => event.type === "signal_pass").signal_state, "permissive_green");
  assert.deepEqual(entries(execute(signalizedTurn("permissive_green", { red: true }))), ["car", "moto"]);
});

test("external permissive green uses the declared yield rule and rejects unbound states before any admission", () => {
  const model = signalizedTurn("red", { red: true });
  Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1",
    external_signal_group_ids: ["turn-light", "moto-light"] });
  const world = new CorridorWorld();
  world.reset(model);
  assert.throws(() => world.step({ target_tick: 1, signals: { "turn-light": "red", "moto-light": "permissive_green" } }), /permissive green.*yield/i);
  const entries = [];
  for (let tick = 1; tick <= 240; tick++) {
    const frame = world.step({ target_tick: tick, signals: { "turn-light": "permissive_green", "moto-light": "green" } });
    entries.push(...frame.events.filter(event => event.type === "movement_enter").map(event => event.agent_id));
  }
  assert.deepEqual(entries, ["moto", "car"]);
  const invalid = signalizedTurn("permissive_green");
  invalid.map.yield_rules = [];
  assert.throws(() => world.reset(invalid), /permissive green.*yield/i);
});

test("queued entry anticipates a priority vehicle admitted in the same tick", () => {
  const model = scene({ highTick: 2 });
  model.manifest.closed_loop.admission = "adaptive-queued-v1";
  model.closures = [{ lane_id: "west", tick: 0, until_tick: 2 }];
  Object.assign(model.arrivals[0], { desired_mps: 12, entry_speed_mps: 12, entry_front_s_m: 28 });
  Object.assign(model.arrivals[1], { entry_speed_mps: 10, entry_front_s_m: 56 });
  const world = new CorridorWorld();
  world.reset(model);
  world.step();
  const admitted = world.step();
  assert.equal(admitted.events.filter(event => event.type === "spawn").length, 2);
  assert.equal(admitted.observation.agents.find(agent => agent.id === "car").velocity_mps[0], 0);
  assert(!world.step().events.some(event => event.type === "safety_brake" && event.agent_id === "car"));
});

test("a priority vehicle behind the yielding car on a shared approach cannot deadlock the queue", () => {
  const model = scene({ highTick: 12 });
  model.map.lanes = model.map.lanes.filter(lane => lane.id !== "south");
  const west = model.map.lanes.find(lane => lane.id === "west");
  west.allowed_types.push("motorcycle");
  west.successors.push("north");
  const through = model.map.movements.find(movement => movement.id === "through");
  through.incoming_lane_id = "west";
  through.path_m[0] = west.centerline_m.at(-1);
  model.arrivals[1].start_lane_id = "west";
  model.map.yield_rules[0].min_gap_s = 100;

  const { events } = execute(model);
  assert.deepEqual(events.filter(event => event.type === "movement_enter").map(event => event.agent_id), ["car", "moto"]);
  assert.equal(events.filter(event => event.type === "despawn").length, 2);
});

test("cycles and unresolved imported controls fail before the existing world is replaced", () => {
  const world = new CorridorWorld();
  world.reset(scene());
  const cycle = scene();
  cycle.map.yield_rules.push({ id: "reverse-yield", movement_id: "through", priority_movement_ids: ["turn"],
    min_gap_s: 3, priority_lookahead_m: 35 });
  assert.throws(() => world.reset(cycle), /cycle/i);
  const unresolved = scene();
  unresolved.map.import_metadata = { controls_resolved: false };
  assert.throws(() => world.reset(unresolved), /unresolved.*controls/i);
  assert.equal(world.step().observation.tick, 1);
});
