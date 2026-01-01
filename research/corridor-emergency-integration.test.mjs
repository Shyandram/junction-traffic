import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";

const lane = (id, centerline_m, successors = [], width_m = 3.5) =>
  ({ id, centerline_m, successors, width_m, allowed_types: ["car", "motorcycle"] });
const arrival = (id, start, end, front, extra = {}) => ({ id, type: "car", start_lane_id: start, end_lane_id: end,
  entry_front_s_m: front, desired_mps: 9, entry_speed_mps: 7, ...extra });
const call = (agent_id, active = true) => ({ agent_id, active, siren: active, lights: active });

function scenario(lanes, map = {}, emergency_response = {}) {
  return { manifest: { schema_version: "0.1", scenario_id: "emergency-integration", site_id: "synthetic",
    coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 250,
    closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } },
  map: { topology_version: "connected-3d-v1", lanes, movements: [], stop_lines: [], signal_groups: [], ...map },
  arrivals: [], emergency_response };
}

test("same-step responder input is validated atomically and reported through arrival, reaction and cancellation", () => {
  const world = new CorridorWorld();
  world.reset(scenario([lane("road", [[0, 0, 0], [250, 0, 0]])], {}, { default_reaction_ticks: 2 }));
  const arrivals = [arrival("lead", "road", "road", 50), arrival("medic", "road", "road", 18, { response_role: "ambulance" })];
  assert.throws(() => world.step({ target_tick: 1, arrivals, emergency_signals: [call("lead")] }), /emergency_signals snapshot/);
  const first = world.step({ target_tick: 1, arrivals, emergency_signals: [call("medic")] });
  assert.deepEqual(first.boundary.requested.map(row => row.id), ["lead", "medic"]);
  assert.deepEqual(first.observation.emergency_signals, [call("medic")]);
  assert.deepEqual(world.step({ target_tick: 2 }).boundary.entered, ["medic"]);
  const seen = world.step({ target_tick: 3 });
  assert(seen.events.some(row => row.type === "emergency_warning_noticed" && row.agent_id === "lead"));
  assert(!world.step({ target_tick: 4 }).events.some(row => row.type === "emergency_driver_ready"));
  assert(world.step({ target_tick: 5 }).events.some(row => row.type === "emergency_driver_ready" && row.agent_id === "lead"));
  const off = world.step({ target_tick: 6, emergency_signals: [call("medic", false)] });
  assert.deepEqual(off.observation.emergency_signals, [call("medic", false)]);
  assert(off.events.some(row => row.type === "emergency_warning_cleared" && row.agent_id === "lead"));
});

function junctionScenario() {
  const model = scenario([
    lane("west", [[-90, 0, 0], [-4, 0, 0]], ["east"]), lane("east", [[4, 0, 0], [90, 0, 0]]),
    lane("south", [[0, -90, 0], [0, -4, 0]], ["north"]), lane("north", [[0, 4, 0], [0, 90, 0]]),
  ], {
    movements: [
      { id: "we", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-4, 0, 0], [4, 0, 0]], conflict_movement_ids: ["sn"] },
      { id: "sn", incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [[0, -4, 0], [0, 4, 0]], conflict_movement_ids: ["we"] },
    ],
    stop_lines: [{ id: "west-stop", lane_id: "west", line_m: [[-4, -1.5, 0], [-4, 1.5, 0]] },
      { id: "south-stop", lane_id: "south", line_m: [[-1.5, -4, 0], [1.5, -4, 0]] }],
    signal_groups: [{ id: "west-light", movement_ids: ["we"], stop_line_ids: ["west-stop"] },
      { id: "south-light", movement_ids: ["sn"], stop_line_ids: ["south-stop"] }],
  });
  model.signalIntervals = [{ signal_group_id: "west-light", tick: 0, until_tick: 251, state: "red", source: "synthetic" },
    { signal_group_id: "south-light", tick: 0, until_tick: 251, state: "green", source: "synthetic" }];
  return model;
}

test("a ready ambulance crosses red after vehicles and pedestrians already occupying the junction clear", () => {
  const world = new CorridorWorld();
  const model = junctionScenario();
  model.map.crosswalks = [{ id: "walk", path_m: [[2, -4, 0], [2, 4, 0]], conflict_movement_ids: ["we"] }];
  model.pedestrians = [{ id: "walker", crosswalk_id: "walk", tick: 1, speed_mps: 1 }];
  world.reset(model);
  const events = [];
  for (let tick = 1; tick <= 250; tick++) {
    const frame = world.step({ target_tick: tick, ...(tick === 1 && { arrivals: [
      arrival("crossing", "south", "north", 84), arrival("medic", "west", "east", 67, { response_role: "ambulance" }),
    ] }), ...(tick === 8 && { emergency_signals: [call("medic")] }) });
    events.push(...frame.events);
  }
  const cross = events.find(row => row.type === "signal_pass" && row.agent_id === "crossing");
  const medic = events.find(row => row.type === "signal_pass" && row.agent_id === "medic");
  assert(cross && medic && cross.tick < medic.tick);
  const pedestrianClear = events.find(row => row.type === "despawn" && row.agent_id === "walker");
  assert(pedestrianClear && pedestrianClear.tick < medic.tick);
  assert.equal(medic.entry_source, "emergency_priority");
  assert.equal(medic.signal_state, "red");
  assert(!events.some(row => row.type === "vehicle_signal_violation" && row.agent_id === "medic"));
});

test("a responder stopped by red with a siren alone does not reserve the junction against a usable green", () => {
  const world = new CorridorWorld();
  const model = junctionScenario();
  model.emergency_response.signal_preemption = true;
  world.reset(model);
  let crossed = false;
  for (let tick = 1; tick <= 220; tick++) {
    const { events, observation } = world.step({ target_tick: tick,
      ...(tick === 1 && { arrivals: [arrival("medic", "west", "east", 67, { response_role: "ambulance" })],
        emergency_signals: [{ ...call("medic"), lights: false }] }),
      ...(tick === 10 && { arrivals: [arrival("crossing", "south", "north", 75)] }) });
    assert.equal(observation.emergency_junction_requests.length, 0);
    assert(!events.some(row => row.type === "signal_pass" && row.agent_id === "medic"));
    crossed ||= events.some(row => row.type === "signal_pass" && row.agent_id === "crossing");
  }
  assert(crossed);
});

function phasePriorityScenario() {
  const model = junctionScenario();
  model.emergency_response.signal_priority = [{ id: "intersection", signal_group_ids: ["west-light", "south-light", "walk-light"],
    yellow_ticks: 4, all_red_ticks: 3, recovery_all_red_ticks: 5 }];
  model.map.signal_groups.push({ id: "walk-light", movement_ids: [], stop_line_ids: [] });
  model.map.crosswalks = [{ id: "walk", path_m: [[2, -4, 0], [2, 4, 0]], signal_group_id: "walk-light", conflict_movement_ids: ["we"] }];
  model.signalIntervals = [
    { signal_group_id: "west-light", tick: 0, until_tick: 100, state: "red", source: "synthetic" },
    { signal_group_id: "west-light", tick: 100, until_tick: 160, state: "green", source: "synthetic" },
    { signal_group_id: "west-light", tick: 160, until_tick: 251, state: "red", source: "synthetic" },
    { signal_group_id: "south-light", tick: 0, until_tick: 100, state: "green", source: "synthetic" },
    { signal_group_id: "south-light", tick: 100, until_tick: 160, state: "red", source: "synthetic" },
    { signal_group_id: "south-light", tick: 160, until_tick: 251, state: "green", source: "synthetic" },
    { signal_group_id: "walk-light", tick: 0, until_tick: 100, state: "green", source: "synthetic" },
    { signal_group_id: "walk-light", tick: 100, until_tick: 251, state: "red", source: "synthetic" },
  ];
  return model;
}

test("the synchronous world changes displayed colors, clears committed traffic and walkers, and resumes the running plan", () => {
  const model = phasePriorityScenario();
  model.pedestrians = [{ id: "walker", crosswalk_id: "walk", tick: 1, speed_mps: 1 },
    { id: "red-walker", crosswalk_id: "walk", tick: 20, speed_mps: 1, red_entry_until_tick: 145 }];
  const world = new CorridorWorld();
  const initial = world.reset(model);
  assert.equal(initial.signals["south-light"].state, "green");
  assert.deepEqual(initial.emergency_signal_priority, []);
  const frames = [initial];
  const events = [];
  const audit = createCorridorFootprintAudit({ includeSameSection: true, sweptActor: actor => actor.id === "medic" });
  for (let tick = 1; tick <= 200; tick++) {
    const result = world.step({ target_tick: tick, ...(tick === 1 && { arrivals: [
      arrival("committed", "south", "north", 84), arrival("medic", "west", "east", 67, { response_role: "ambulance" }),
    ] }), ...(tick === 8 && { emergency_signals: [call("medic")] }), ...(tick === 20 && { arrivals: [
      arrival("waiting", "south", "north", 78, { red_entry: { movement_id: "sn", tick: 20, until_tick: 90 } }),
    ] }) });
    frames.push(result.observation);
    events.push(...result.events);
    audit.step(result.observation.agents);
  }

  const phases = events.filter(event => event.type === "emergency_signal_priority_phase");
  assert.deepEqual(phases.map(event => event.phase), ["yellow", "all_red", "granted", "release_yellow", "recovery_all_red", "inactive"]);
  const [yellow, allRed, grant, release, recovery, inactive] = phases;
  assert.equal(allRed.tick - yellow.tick, 4);
  assert.equal(recovery.tick - release.tick, 4);
  assert(inactive.tick - recovery.tick >= 5);
  const colors = (tick, ...ids) => ids.map(id => frames[tick].signals[id].state);
  const groups = model.emergency_response.signal_priority[0].signal_group_ids;
  assert.deepEqual(colors(yellow.tick, ...groups), ["red", "yellow", "red"]);
  assert.deepEqual(colors(allRed.tick, ...groups), ["red", "red", "red"]);
  assert.deepEqual(colors(grant.tick, ...groups), ["green", "red", "red"]);
  assert.deepEqual(colors(release.tick, ...groups), ["yellow", "red", "red"]);
  assert.deepEqual(colors(inactive.tick, ...groups), ["green", "red", "red"]);
  assert.equal(frames[inactive.tick].signals["west-light"].source, "synthetic");
  assert.deepEqual(frames[inactive.tick].emergency_signal_priority, []);

  const walkerClear = events.find(event => event.type === "despawn" && event.agent_id === "walker");
  const passes = events.filter(event => event.type === "signal_pass");
  assert.deepEqual(passes.map(event => event.agent_id), ["committed", "medic", "waiting"]);
  assert(passes[0].tick < yellow.tick && walkerClear.tick <= grant.tick && grant.tick < passes[1].tick);
  assert.equal(passes[1].signal_state, "green");
  assert.equal(passes[1].entry_source, "emergency_signal_preemption");
  assert(passes[2].tick > 160);
  const violations = events.filter(event => event.type === "vehicle_signal_violation" || event.type === "pedestrian_signal_violation");
  assert.deepEqual(violations.map(event => [event.type, event.agent_id, event.decision_tick]),
    [["pedestrian_signal_violation", "red-walker", inactive.tick]]);
  assert.equal(audit.result().overlapping_frames, 0);
  assert.equal(audit.result().swept_actors.overlapping_intervals, 0);
});

test("all red extends until the rear of a slow committed vehicle leaves the junction", () => {
  const world = new CorridorWorld();
  const model = junctionScenario();
  model.emergency_response.signal_priority = [{ id: "intersection", signal_group_ids: ["west-light", "south-light"],
    yellow_ticks: 1, all_red_ticks: 1, recovery_all_red_ticks: 1 }];
  world.reset(model);
  let allRedTick;
  let previous;
  for (let tick = 1; tick <= 200; tick++) {
    const result = world.step({ target_tick: tick, ...(tick === 1 && { arrivals: [
      arrival("slow", "south", "north", 85.9, { desired_mps: 1, entry_speed_mps: 1 }),
      arrival("medic", "west", "east", 67, { response_role: "ambulance" }),
    ] }), ...(tick === 6 && { emergency_signals: [call("medic")] }) });
    const phase = result.events.find(event => event.type === "emergency_signal_priority_phase");
    if (phase?.phase === "all_red") allRedTick = tick;
    if (phase?.phase === "granted") {
      const slow = previous.agents.find(agent => agent.id === "slow");
      assert(slow.position_m[1] - slow.length_m / 2 >= 4 - 1e-8);
      assert(tick - allRedTick > 100);
      return;
    }
    previous = result.observation;
  }
  assert.fail("expected emergency green after the slow vehicle clears");
});

test("conflicting responders each get a separate green with all-red clearance between them", () => {
  const model = phasePriorityScenario();
  for (const phase of model.signalIntervals) {
    if (phase.tick === 100) phase.tick = 30;
    if (phase.until_tick === 100) phase.until_tick = 30;
  }
  const world = new CorridorWorld();
  world.reset(model);
  const events = [];
  const audit = createCorridorFootprintAudit({ includeSameSection: true, sweptActor: () => true });
  for (let tick = 1; tick <= 200; tick++) {
    const frame = world.step({ target_tick: tick,
      ...(tick === 1 && { arrivals: [arrival("medic", "west", "east", 67, { response_role: "ambulance" })],
        emergency_signals: [call("medic")] }),
      ...(tick === 9 && { arrivals: [arrival("engine", "south", "north", 79, { response_role: "fire_engine" })],
        emergency_signals: [call("engine")] }) });
    const { signals, agents } = frame.observation;
    assert(!(signals["west-light"].state === "green" && signals["south-light"].state === "green"));
    events.push(...frame.events);
    audit.step(agents);
  }
  const phases = events.filter(row => row.type === "emergency_signal_priority_phase");
  const grants = phases.filter(row => row.phase === "granted");
  assert.deepEqual(grants.map(row => [row.agent_id, row.signal_group_id]), [["medic", "west-light"], ["engine", "south-light"]]);
  assert(phases.some(row => row.phase === "recovery_all_red" && grants[0].tick < row.tick && row.tick < grants[1].tick));
  const passes = events.filter(row => row.type === "signal_pass");
  assert.deepEqual(passes.map(row => [row.agent_id, row.signal_state, row.entry_source]),
    [["medic", "green", "emergency_signal_preemption"], ["engine", "green", "emergency_signal_preemption"]]);
  assert.equal(audit.result().overlapping_frames, 0);
  assert.equal(audit.result().swept_actors.overlapping_intervals, 0);
});

test("phase priority requires lights and refuses a signal driven by a synchronous caller", () => {
  const world = new CorridorWorld();
  const model = phasePriorityScenario();
  const external = structuredClone(model);
  external.manifest.closed_loop.external_signal_group_ids = ["south-light"];
  assert.throws(() => world.reset(external), /external signal group south-light/i);

  world.reset(model);
  let crossed = false;
  for (let tick = 1; tick < 100; tick++) {
    const result = world.step({ target_tick: tick, ...(tick === 1 && { arrivals: [
      arrival("medic", "west", "east", 67, { response_role: "ambulance" }), arrival("normal", "south", "north", 60),
    ], emergency_signals: [{ ...call("medic"), lights: false }] }) });
    assert.deepEqual(result.observation.emergency_signal_priority, []);
    assert.equal(result.observation.signals["south-light"].state, "green");
    crossed ||= result.events.some(event => event.type === "signal_pass" && event.agent_id === "normal");
  }
  assert(crossed);
});

function passageRun(mode, width) {
  const source = lane("road", [[0, 0, 0], [260, 0, 0]], [], width);
  const adjacent = lane("adjacent", [[0, width, 0], [260, width, 0]], [], width);
  const deck = lane("deck", [[0, 0, 8], [260, 0, 8]], [], width);
  const passage = { id: "rescue-section", mode, responder_lane_id: "road", source_s_m: [0, 250],
    ...(mode === "lane-line" && { adjacent_lane_id: "adjacent" }) };
  const world = new CorridorWorld();
  world.reset(scenario([source, adjacent, deck], { emergency_passages: [passage] }));
  const arrivals = [arrival("lead", "road", "road", 56), arrival("medic", "road", "road", 27, { response_role: "ambulance" }),
    arrival("deck", "deck", "deck", 56), ...(mode === "lane-line" ? [arrival("neighbor", "adjacent", "adjacent", 57)] : [])];
  const audit = createCorridorFootprintAudit({ includeSameSection: true, sweptActor: actor => actor.id === "medic" });
  let maxLead = 0, maxMedic = 0, maxNeighbor = 0, passed = false;
  for (let tick = 1; tick <= 220; tick++) {
    const { observation } = world.step({ target_tick: tick,
      ...(tick === 1 && { arrivals, emergency_signals: [call("medic")] }),
      ...(tick === 180 && { emergency_signals: [call("medic", false)] }) });
    const { agents } = observation;
    const [lead, medic, neighbor, upper] = ["lead", "medic", "neighbor", "deck"].map(id => agents.find(agent => agent.id === id));
    maxLead = Math.min(maxLead, lead?.lateral_offset_m ?? 0);
    maxMedic = Math.max(maxMedic, medic?.lateral_offset_m ?? 0);
    maxNeighbor = Math.max(maxNeighbor, neighbor?.lateral_offset_m ?? 0);
    passed ||= lead && medic && medic.s_m > lead.s_m + 4.5;
    assert.equal(upper?.lateral_offset_m, undefined);
    audit.step(agents);
    if (tick === 220) assert(agents.every(agent => !agent.lateral_offset_m));
  }
  return { maxLead, maxMedic, maxNeighbor, passed, ...audit.result() };
}

test("emergency traffic can pass in a wide single lane or on a protected lane line, and queues safely when too narrow", () => {
  const wide = passageRun("same-lane", 4.6);
  const narrow = passageRun("same-lane", 3.2);
  const line = passageRun("lane-line", 3.5);
  assert(wide.maxLead < 0 && wide.maxMedic > 0 && wide.passed);
  assert(narrow.maxLead < 0 && narrow.maxMedic === 0 && !narrow.passed);
  assert(line.maxLead < 0 && line.maxNeighbor > 0 && line.maxMedic > 1.5 && line.passed);
  for (const run of [wide, narrow, line]) {
    assert.equal(run.overlapping_frames, 0);
    assert.equal(run.swept_actors.overlapping_intervals, 0);
    assert.equal(run.swept_actors.inconclusive_intervals, 0);
  }
});
