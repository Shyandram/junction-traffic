import assert from "node:assert/strict";
import test from "node:test";

import { compileCorridorCrossings } from "./corridor-crossings.mjs";
import { createRedPedestrianScenario } from "./corridor-red-pedestrian-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

test("walking caps defer curb entry, slow a route stage, and replay with the original signal protection", () => {
  const scenario = createRedPedestrianScenario("itinerary");
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld(), replay = new CorridorWorld(), rules = new CorridorWorld();
  for (const instance of [world, replay, rules]) instance.reset(scenario);
  let curbDecision, entered, exited, controlEntered, controlExited, slowed = 0;
  for (let target_tick = 1; target_tick <= 500; target_tick++) {
    const input = { target_tick };
    const { frame, actions } = world.stepWithTrafficPolicy(input, ({ pedestrians }) => pedestrians.flatMap(row => {
      assert.equal(row.nominal_speed_mps, 1.5);
      if (row.stage === "curb" && target_tick <= 355) return [{ agent_id: row.agent_id, max_speed_mps: 0 }];
      if (row.stage === "crossing") return [{ agent_id: row.agent_id, max_speed_mps: 0.75 }];
      return [];
    }));
    assert.deepEqual(frame, replay.step(JSON.parse(JSON.stringify(actions))));
    const applied = frame.applied_actions.patient;
    if (applied?.requested_speed_cap_mps === 0 && target_tick > 350) {
      curbDecision ??= target_tick;
      assert.equal(applied.speed_mps, 0);
    }
    if (applied?.requested_speed_cap_mps === 0.75) {
      assert(applied.speed_mps <= 0.75 + 1e-8);
      slowed++;
    }
    for (const event of frame.events) {
      if (event.type === "pedestrian_crosswalk_enter") entered ??= event.tick;
      if (event.type === "pedestrian_crosswalk_exit") exited ??= event.tick;
      assert.notEqual(event.type, "pedestrian_signal_violation");
    }
    for (const event of rules.step(input).events) {
      if (event.type === "pedestrian_crosswalk_enter") controlEntered ??= event.tick;
      if (event.type === "pedestrian_crosswalk_exit") controlExited ??= event.tick;
    }
  }
  assert.equal(curbDecision, 351);
  assert.equal(entered, 356);
  assert(entered > controlEntered && exited - entered > controlExited - controlEntered);
  assert(slowed > 0);
});

test("a walking pace control and physical takeover are mutually exclusive", () => {
  const scenario = createRedPedestrianScenario("itinerary");
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld();
  world.reset(scenario);
  let committed;
  for (let target_tick = 1; target_tick <= 201; target_tick++) committed = world.step({ target_tick });
  const { position_m, yaw_rad } = committed.observation.agents.find(row => row.id === "patient");
  const cap = { agent_id: "patient", max_speed_mps: 0 };
  const physics = { pedestrians: [{ agent_id: cap.agent_id, physics_state: "settled", position_m, yaw_rad }] };
  assert.throws(() => world.step({ target_tick: 202, pedestrian_speed_caps: [cap], physics }), /pedestrian.*physics takeover/i);
  assert.throws(() => world.step({ target_tick: 202, pedestrian_speed_caps: [{ ...cap, agent_id: "ground-car" }] }), /walking agent/i);
  const { frame } = world.stepWithTrafficPolicy({ target_tick: 202, physics }, ({ pedestrians }) => {
    assert.deepEqual(pedestrians, []);
    return [];
  });
  assert.equal(frame.observation.agents.find(row => row.id === "patient").physics_state, "settled");
});

function crossingMap() {
  return {
    movements: [{ id: "road-east" }, { id: "road-west" }, { id: "unrelated" }],
    signal_groups: [{ id: "walk" }],
    crosswalks: [{
      id: "north",
      signal_group_id: "walk",
      path_m: [[0, 0, 0], [2, 0, 0], [2, 2, 0]],
      conflict_movement_ids: ["road-east", "road-west"],
    }],
  };
}

function request(id, tick, direction = 1) {
  return { id, tick, direction, crosswalk_id: "north", speed_mps: 2 };
}

function frame(world, tick, state, vehicleMovements = [], paceById) {
  const events = [];
  const blocked = world.step({
    tick, dt: 1, signals: { walk: { state } }, vehicleMovements: new Set(vehicleMovements), events, paceById,
  });
  return { events, blocked: [...blocked], ...world.observe() };
}

test("a pedestrian follows connected sidewalk links to the chosen destination", () => {
  const map = { ...crossingMap(), pedestrian_network: {
    nodes: [{ id: "a", position_m: [0, 4, 0] }, { id: "b", position_m: [2, 4, 0] },
      { id: "c", position_m: [2, 6, 0] }, { id: "d", position_m: [2, 6, 0] }],
    links: [{ id: "ab", from_node_id: "a", to_node_id: "b" }, { id: "bc", from_node_id: "b", to_node_id: "c" }],
  } };
  const walk = { id: "walk-route", tick: 1, speed_mps: 1, origin_node_id: "a", destination_node_id: "c" };
  assert.throws(() => compileCorridorCrossings(map, [{ ...walk, destination_node_id: "d" }], 8), /no pedestrian route/i);
  const world = compileCorridorCrossings(map, [walk], 8).createWorld();
  const replay = Array.from({ length: 8 }, (_, index) => frame(world, index + 1, "red"));
  assert.deepEqual(replay[0].agents[0].position_m, [0, 4, 0]);
  assert.deepEqual(replay[2].agents[0].position_m, [2, 4, 0]);
  assert.equal(replay[3].agents[0].walk_link_id, "bc");
  assert(replay.every(step => step.blocked.length === 0));
  assert(replay.flatMap(step => step.events).some(row => row.type === "despawn" && row.reason === "route_completed"));
  const obstructed = compileCorridorCrossings(map, [walk], 8).createWorld(new Set(), route =>
    route.laneIds[0] === "ab" ? [{ actorId: "obstacle", start: 1.25, end: 2, clearTick: 5 }] : []);
  const held = Array.from({ length: 8 }, (_, index) => frame(obstructed, index + 1, "red"));
  assert.equal(held[3].agents[0].wait_reason, "roadside_stop");
  assert.deepEqual(held[4].agents[0].position_m, [2, 4, 0]);
  assert(held.flatMap(step => step.events).some(row => row.type === "despawn" && row.reason === "route_completed"));
});

test("one pedestrian itinerary waits for two controlled crossings and finishes with one lifecycle", () => {
  const map = { ...crossingMap(), crosswalks: [
    { id: "north", path_m: [[0, 0, 0], [2, 0, 0]], signal_group_id: "walk", conflict_movement_ids: ["road-east"] },
    { id: "south", path_m: [[6, 0, 0], [4, 0, 0]], conflict_movement_ids: ["unrelated"] },
  ], pedestrian_network: {
    nodes: [-2, 0, 2, 4, 6, 8].map((x, i) => ({ id: `p${i}`, position_m: [x, 0, 0] })),
    links: Array.from({ length: 5 }, (_, i) => ({ id: `link${i}`, from_node_id: `p${i}`, to_node_id: `p${i + 1}`,
      ...(i === 1 && { crosswalk_id: "north" }), ...(i === 3 && { crosswalk_id: "south" }) })),
  } };
  const trip = { id: "through-walk", tick: 1, speed_mps: 2, origin_node_id: "p0", destination_node_id: "p5" };
  const world = compileCorridorCrossings(map, [trip], 12).createWorld();
  const frames = Array.from({ length: 12 }, (_, index) => {
    const tick = index + 1;
    return frame(world, tick, tick <= 3 ? "red" : "green", tick === 4 ? ["road-east"] : []);
  });
  for (const tick of [2, 3, 4]) {
    assert.equal(frames[tick - 1].agents[0]?.wait_reason, "crosswalk_entry");
    assert.deepEqual(frames[tick - 1].agents[0].position_m, [0, 0, 0]);
  }
  assert.deepEqual(frames[3].blocked, ["road-east"]);
  assert.equal(frames[5].agents[0].walk_link_id, "link2");
  assert.deepEqual(frames[7].blocked, ["unrelated"]);
  const marked = frames.flatMap(({ events }, index) => events.map(event => [event.type, event.crosswalk_id, index + 1]));
  assert.deepEqual(marked, [["pedestrian_requested", undefined, 1], ["spawn", undefined, 1],
    ["pedestrian_crosswalk_enter", "north", 5], ["pedestrian_crosswalk_exit", "north", 6],
    ["pedestrian_crosswalk_enter", "south", 8], ["pedestrian_crosswalk_exit", "south", 9], ["despawn", undefined, 10]]);
  assert(frames.every(({ agents }) => agents.length <= 1 && agents.every(actor => actor.id === trip.id)));

  const takeover = compileCorridorCrossings(map, [trip], 12).createWorld();
  frame(takeover, 1, "red");
  frame(takeover, 2, "red");
  takeover.takeOver(new Set([trip.id]));
  assert.equal(frame(takeover, 3, "green").agents.length, 0);
  assert.throws(() => compileCorridorCrossings({ ...map, crosswalks: [map.crosswalks[1], { ...map.crosswalks[0],
    path_m: [[0, 0, 0], [3, 0, 0]] }] }, [trip], 12), /crosswalk endpoints/i);
});

test("a refuge reserves space before crossing and lets a departing walker pass an opposite capacity queue", () => {
  const map = { ...crossingMap(), crosswalks: [
    { id: "west", path_m: [[0, 0, 0], [2, 0, 0]], conflict_movement_ids: ["road-west"] },
    { id: "east", path_m: [[4, 0, 0], [6, 0, 0]], signal_group_id: "walk", conflict_movement_ids: ["road-east"] },
  ], pedestrian_network: {
    nodes: [0, 2, 4, 6].map((x, i) => ({ id: `p${i}`, position_m: [x, 0, 0] })),
    refuges: [{ id: "island", capacity: 1 }],
    links: Array.from({ length: 3 }, (_, i) => [
      { id: `f${i}`, from_node_id: `p${i}`, to_node_id: `p${i + 1}` },
      { id: `r${i}`, from_node_id: `p${i + 1}`, to_node_id: `p${i}` },
    ].map(link => ({ ...link, ...(i === 1 ? { refuge_id: "island" } : { crosswalk_id: i === 0 ? "west" : "east" }) }))).flat(),
  } };
  const requests = [
    { id: "a", tick: 1, origin_node_id: "p0", destination_node_id: "p3", speed_mps: 1 },
    { id: "b", tick: 2, origin_node_id: "p3", destination_node_id: "p0", speed_mps: 1 },
    { id: "c", tick: 3, origin_node_id: "p0", destination_node_id: "p3", speed_mps: 1 },
  ];
  const scenario = compileCorridorCrossings(map, requests, 38);
  const world = scenario.createWorld();
  assert.deepEqual(world.observe().refuge_occupancy, [{ refuge_id: "island", reserved: 0, capacity: 1,
    reserved_agent_ids: [], approaching_agent_ids: [], waiting_agent_ids: [] }]);
  const replay = Array.from({ length: 38 }, (_, index) => {
    const tick = index + 1;
    return frame(world, tick, tick < 9 ? "red" : "green");
  });
  const at = (tick, id) => replay[tick - 1].agents.find(row => row.id === id);
  assert.equal(at(4, "c")?.wait_reason, "refuge_full");
  assert.equal(at(8, "a")?.refuge_id, "island");
  assert.equal(at(8, "b")?.wait_reason, "refuge_full");
  assert.equal(at(8, "b")?.waiting_refuge_id, "island");
  assert.equal(at(8, "a")?.reserved_refuge_id, "island");
  assert.deepEqual(replay[7].blocked, []);
  const entries = replay.flatMap(({ events }, i) => events.filter(event => event.type === "pedestrian_crosswalk_enter")
    .map(event => [event.agent_id, event.crosswalk_id, i + 1]));
  assert.deepEqual(entries.filter(row => row[1] === "east").map(row => row[0]), ["a", "c", "b"]);
  assert(entries.find(row => row[0] === "c" && row[1] === "west")[2] >= 9);
  assert(replay.every(({ agents }) => agents.filter(row => row.refuge_id === "island").length <= 1));
  assert.deepEqual(new Set(replay.flatMap(({ events }) => events.filter(event => event.reason === "route_completed")
    .map(event => event.agent_id))), new Set(["a", "b", "c"]));

  const paused = scenario.createWorld();
  const paced = Array.from({ length: 38 }, (_, index) => {
    const tick = index + 1;
    const cap = tick >= 3 && tick <= 10 ? new Map([["a", { requested_speed_cap_mps: 0, distance_m: 0 }]]) : undefined;
    return frame(paused, tick, tick < 9 ? "red" : "green", [], cap);
  });
  assert.equal(paced[9].agents.find(row => row.id === "c")?.wait_reason, "refuge_full");
  assert.deepEqual(paced[9].refuge_occupancy, [{ refuge_id: "island", reserved: 1, capacity: 1,
    reserved_agent_ids: ["a"], approaching_agent_ids: ["a"], waiting_agent_ids: ["b", "c"] }]);
  assert.deepEqual(paced[9].agents.find(row => row.id === "a").velocity_mps, [0, 0, 0]);
  assert(paced[9].blocked.includes("road-west"));
  assert(paced.every(({ agents }) => agents.filter(row => row.refuge_id === "island").length <= 1));
  assert(paced.findIndex(step => step.events.some(event => event.agent_id === "c" && event.type === "pedestrian_crosswalk_enter")) >
    replay.findIndex(step => step.events.some(event => event.agent_id === "c" && event.type === "pedestrian_crosswalk_enter")));

  const takeover = scenario.createWorld();
  frame(takeover, 1, "red");
  frame(takeover, 2, "red");
  takeover.takeOver(new Set(["a"]));
  assert.equal(takeover.observe().refuge_occupancy[0].reserved, 0);
  const resumed = frame(takeover, 3, "green");
  assert(resumed.events.some(event => event.type === "pedestrian_crosswalk_enter" && event.agent_id === "b"));

  const legacyWorld = compileCorridorCrossings(map, [requests[0],
    { id: "direct", tick: 3, crosswalk_id: "east", direction: -1, speed_mps: 1 },
    { id: "later", tick: 5, crosswalk_id: "east", direction: -1, speed_mps: 1 }], 14).createWorld();
  frame(legacyWorld, 1, "red");
  frame(legacyWorld, 2, "red");
  const held = frame(legacyWorld, 3, "green");
  assert(!held.events.some(event => event.type === "spawn" && event.agent_id === "direct"));
  legacyWorld.takeOver(new Set(["a"]));
  assert(frame(legacyWorld, 4, "green").events.some(event => event.type === "spawn" && event.agent_id === "direct"));
  const later = Array.from({ length: 5 }, (_, i) => frame(legacyWorld, i + 5, "green"));
  assert(later.some(row => row.events.some(event => event.type === "spawn" && event.agent_id === "later")));

  const pedestrianGraph = map.pedestrian_network;
  const access = { ...map, pedestrian_network: { ...pedestrianGraph,
    nodes: [...pedestrianGraph.nodes, { id: "platform", position_m: [4, 1, 0] }],
    links: [...pedestrianGraph.links, { id: "access", from_node_id: "platform", to_node_id: "p2" }] } };
  const accessWorld = compileCorridorCrossings(access, [
    { id: "resident", tick: 1, origin_node_id: "p1", destination_node_id: "p2", speed_mps: 0.5 },
    { id: "arrival", tick: 1, origin_node_id: "platform", destination_node_id: "p3", speed_mps: 1 },
  ], 12).createWorld();
  const fromPlatform = Array.from({ length: 12 }, (_, i) => frame(accessWorld, i + 1, "green"));
  const outside = fromPlatform[1].agents.find(actor => actor.id === "arrival");
  assert.equal(outside.wait_reason, "refuge_full", JSON.stringify(fromPlatform.slice(0, 4)));
  assert.equal(outside.refuge_id, undefined);
  assert.equal(outside.waiting_refuge_id, "island");
  assert(fromPlatform.slice(5).flatMap(row => row.events).some(event =>
    event.type === "pedestrian_crosswalk_enter" && event.agent_id === "arrival"));
});

test("an eligible pedestrian holds new traffic while already committed cars clear", () => {
  const scenario = compileCorridorCrossings(crossingMap(), [request("walk-1", 1)], 5);
  assert.deepEqual([...scenario.movementIds], ["road-east", "road-west"]);
  assert.deepEqual([...scenario.signalIds], ["walk"]);
  const world = scenario.createWorld();
  assert.deepEqual(world.observe(), { agents: [], pending: 0 });
  const red = frame(world, 1, "red", ["road-east"]);
  assert.deepEqual(red.events, [{
    type: "pedestrian_requested", agent_id: "walk-1", agent_type: "pedestrian", crosswalk_id: "north",
  }]);
  assert.equal(red.pending, 1);
  assert.deepEqual(red.blocked, []);

  const waiting = frame(world, 2, "green", ["road-east"]);
  assert.deepEqual(waiting.agents, []);
  assert.deepEqual(waiting.blocked, ["road-east", "road-west"]);
  assert.deepEqual(waiting.events, []);

  const entered = frame(world, 3, "green", ["unrelated"]);
  assert.equal(entered.pending, 0);
  assert.deepEqual(entered.blocked, waiting.blocked);
  assert.deepEqual(entered.events, [{
    type: "spawn", agent_id: "walk-1", agent_type: "pedestrian", crosswalk_id: "north",
  }]);
  assert.deepEqual(entered.agents[0], {
    id: "walk-1", source_track_id: "walk-1", type: "pedestrian", valid: true,
    length_m: 0.5, width_m: 0.5, position_m: [0, 0, 0], yaw_rad: 0,
    velocity_mps: [2, 0, 0], crosswalk_id: "north",
  });
});

test("an admitted walker continues on red and protects the step in which they clear", () => {
  const world = compileCorridorCrossings(crossingMap(), [request("walk-1", 1)], 4).createWorld();
  frame(world, 1, "green");
  const moving = frame(world, 2, "red");
  assert.deepEqual(moving.agents[0].position_m, [2, 0, 0]);
  assert.deepEqual(moving.agents[0].velocity_mps, [0, 2, 0]);
  assert.equal(moving.agents[0].yaw_rad, Math.PI / 2);
  assert.deepEqual(moving.blocked, ["road-east", "road-west"]);

  const leaving = frame(world, 3, "red");
  assert.deepEqual(leaving.agents, []);
  assert.deepEqual(leaving.blocked, moving.blocked);
  assert.deepEqual(leaving.events, [{
    type: "despawn", agent_id: "walk-1", agent_type: "pedestrian", crosswalk_id: "north",
    reason: "crosswalk_cleared",
  }]);
  assert.deepEqual(frame(world, 4, "red").blocked, []);
});

test("an unsignalized crossing releases both directions in request order", () => {
  const map = crossingMap();
  map.crosswalks[0].signal_group_id = null;
  const compiled = compileCorridorCrossings(map, [request("first", 1, -1), request("second", 1)], 6);
  assert.deepEqual([...compiled.signalIds], []);

  function run() {
    const world = compiled.createWorld();
    return Array.from({ length: 6 }, (_, tick) => frame(world, tick + 1, "unknown"));
  }
  const steps = run();
  assert.deepEqual(steps, run());
  assert.equal(steps[0].pending, 1);
  assert.equal(steps[0].agents[0].id, "first");
  assert.deepEqual(steps[0].agents[0].position_m, [2, 2, 0]);
  assert.deepEqual(steps[0].agents[0].velocity_mps, [0, -2, 0]);
  assert.deepEqual(steps[2].events.map(event => event.type), ["despawn"]);
  assert.equal(steps[3].agents[0].id, "second");
  assert.equal(steps[3].pending, 0);
});

test("a pending walker with an unknown indication leaves conflicting traffic eligible", () => {
  const world = compileCorridorCrossings(crossingMap(), [request("walk-1", 1)], 3).createWorld();
  const unknown = frame(world, 1, "unknown");
  assert.equal(unknown.pending, 1);
  assert.deepEqual(unknown.blocked, []);
});

test("only the designated pedestrian can start on red, even behind compliant walkers", () => {
  const schedule = [request("first", 1), { ...request("runner", 2), red_entry_until_tick: 5 }, request("last", 2, -1)];
  const world = compileCorridorCrossings(columnMap(2), schedule, 9).createWorld();
  assert.deepEqual(frame(world, 1, "red").blocked, []);
  assert.deepEqual(frame(world, 2, "unknown").blocked, []);
  const busy = frame(world, 3, "red", ["road-east"]);
  assert.equal(busy.pending, 3);
  assert.deepEqual(busy.agents, []);
  const admitted = frame(world, 4, "red");
  assert.equal(admitted.pending, 2);
  assert.deepEqual(admitted.agents.map(row => row.id), ["runner"]);
  assert.deepEqual(admitted.events.find(row => row.type === "pedestrian_signal_violation"), {
    type: "pedestrian_signal_violation", agent_id: "runner", agent_type: "pedestrian", crosswalk_id: "north",
    signal_group_id: "walk", signal_state: "red",
  });
  assert.equal(frame(world, 5, "red").pending, 2);
  assert.deepEqual(frame(world, 6, "green").events.filter(row => row.type === "spawn").map(row => row.agent_id), ["first", "last"]);
});

test("a red entry window expires while a committed driver clears", () => {
  const world = compileCorridorCrossings(crossingMap(), [{ ...request("runner", 1), red_entry_until_tick: 3 }], 5).createWorld();
  for (const tick of [1, 2]) assert.equal(frame(world, tick, "red", ["road-east"]).pending, 1);
  assert.deepEqual(frame(world, 3, "red").blocked, []);
  const admitted = frame(world, 4, "green");
  assert.equal(admitted.pending, 0);
  assert(!admitted.events.some(row => row.type === "pedestrian_signal_violation"));
  assert.throws(() => compileCorridorCrossings(crossingMap(), [{ ...request("invalid", 2), red_entry_until_tick: 2 }], 5), /red entry/i);
});

test("red curb departure and actual conflict entry are separate events", () => {
  const map = columnMap(1);
  map.crosswalks[0].conflict_bands = [{ movement_id: "road-east", start_s_m: 2, end_s_m: 4 },
    { movement_id: "road-west", start_s_m: 6, end_s_m: 7 }];
  const world = compileCorridorCrossings(map, [{ ...request("runner", 1), speed_mps: 1, red_entry_until_tick: 2 }], 10).createWorld();
  const records = Array.from({ length: 10 }, (_, i) => frame(world, i + 1, i < 3 ? "red" : "green", i < 3 ? ["road-east"] : []));
  assert.equal(records[0].events.find(row => row.type === "pedestrian_signal_violation")?.signal_state, "red");
  assert.deepEqual(records[2].agents[0].position_m, [1.75, 0, 0]);
  assert.deepEqual(records.flatMap(row => row.events).filter(row => row.type === "pedestrian_conflict_entry"), [{
    type: "pedestrian_conflict_entry", agent_id: "runner", agent_type: "pedestrian", crosswalk_id: "north",
    signal_group_id: "walk", signal_state: "green", movement_ids: ["road-east"],
  }]);
  assert.deepEqual(records[3].blocked, ["road-east"]);
});

function columnMap(columns) {
  const map = crossingMap();
  Object.assign(map.crosswalks[0], { path_m: [[0, 0, 0], [8, 0, 0]],
    pedestrian_flow: { width_m: 2.4, columns, following_gap_m: 0.2 } });
  return map;
}

test("marked side-by-side crossing columns serve opposite directions and stop admitting on red", () => {
  const map = columnMap(2);
  const world = compileCorridorCrossings(map, [request("east", 1), request("west", 1, -1), request("red-wait", 2)], 7).createWorld();
  const first = frame(world, 1, "green");
  assert.deepEqual(first.agents.map(agent => agent.id), ["east", "west"]);
  assert.deepEqual(first.agents.map(agent => agent.position_m[1]), [-0.6, 0.6]);
  assert.deepEqual(first.blocked, ["road-east", "road-west"]);
  const second = frame(world, 2, "red");
  assert.deepEqual(second.agents.map(agent => agent.position_m[0]), [2, 6]);
  assert.equal(second.pending, 1);
  for (const tick of [3, 4, 5]) {
    const red = frame(world, tick, "red");
    assert.equal(red.pending, 1);
    assert.deepEqual(red.blocked, first.blocked);
  }
  assert.deepEqual(frame(world, 6, "red").blocked, []);
  assert.equal(frame(world, 7, "green").agents[0].id, "red-wait");
});

test("faster walkers follow in a column with bounded spacing and the opposite direction waits", () => {
  const map = columnMap(1);
  const schedule = [{ ...request("slow", 1), speed_mps: 1 }, { ...request("fast", 2), speed_mps: 3 }, request("reverse", 3, -1)];
  const world = compileCorridorCrossings(map, schedule, 20).createWorld();
  let fastSharedColumn = false;
  let reverseStarted = false;
  for (let tick = 1; tick <= 20; tick++) {
    const result = frame(world, tick, "green");
    const [leader, follower] = result.agents;
    if (follower) {
      fastSharedColumn = true;
      assert.equal(leader.id, "slow");
      assert.equal(follower.id, "fast");
      assert(leader.position_m[0] - follower.position_m[0] >= 0.7 - 1e-8);
      assert(follower.velocity_mps[0] <= 3);
    }
    reverseStarted ||= result.events.some(event => event.type === "spawn" && event.agent_id === "reverse");
  }
  assert(fastSharedColumn);
  assert(reverseStarted);
});

test("invalid crossing geometry, references and requests fail before a world can run", () => {
  const badPath = crossingMap();
  badPath.crosswalks[0].path_m[1] = [0, 0, 0];
  assert.throws(() => compileCorridorCrossings(badPath, [], 5), /path.*north/i);
  const sparsePath = crossingMap();
  delete sparsePath.crosswalks[0].path_m[1];
  assert.throws(() => compileCorridorCrossings(sparsePath, [], 5), /path.*north/i);
  const badMovement = crossingMap();
  badMovement.crosswalks[0].conflict_movement_ids = ["missing"];
  assert.throws(() => compileCorridorCrossings(badMovement, [], 5), /movement.*missing/i);
  const badSignal = crossingMap();
  badSignal.crosswalks[0].signal_group_id = "missing";
  assert.throws(() => compileCorridorCrossings(badSignal, [], 5), /signal.*missing/i);
  const narrow = columnMap(5);
  assert.throws(() => compileCorridorCrossings(narrow, [], 5), /pedestrian flow.*north/i);
  const sloped = columnMap(2);
  sloped.crosswalks[0].path_m[1][2] = 1;
  assert.throws(() => compileCorridorCrossings(sloped, [], 5), /level path/i);
  assert.throws(() => compileCorridorCrossings(crossingMap(), [request("x", 1), request("x", 2)], 5), /duplicate/i);
  assert.throws(() => compileCorridorCrossings(crossingMap(), [request("x", 6)], 5), /tick/i);
  assert.throws(() => compileCorridorCrossings(crossingMap(), [request("x", 1, 0)], 5), /direction/i);
  assert.throws(() => compileCorridorCrossings(crossingMap(), [{ ...request("x", 1), speed_mps: Infinity }], 5), /speed/i);
  assert.throws(() => compileCorridorCrossings(crossingMap(), [{ ...request("x", 1), crosswalk_id: "missing" }], 5),
    /crosswalk.*missing/i);
  assert.deepEqual(compileCorridorCrossings({ movements: [], signal_groups: [] }, undefined, 1).createWorld().observe(),
    { agents: [], pending: 0 });
});

test("a localized crossing band lets walkers approach a committed vehicle and frees the band after their rear clears", () => {
  const map = columnMap(1);
  map.crosswalks[0].conflict_bands = [
    { movement_id: "road-east", start_s_m: 2, end_s_m: 4 },
    { movement_id: "road-west", start_s_m: 6, end_s_m: 7 },
  ];
  const walker = { ...request("east", 1), speed_mps: 1 };
  const world = compileCorridorCrossings(map, [walker], 11).createWorld();
  const started = frame(world, 1, "green", ["road-east"]);
  assert.deepEqual(started.agents[0].position_m, [0, 0, 0]);
  assert.deepEqual(started.blocked, []);
  assert.deepEqual(frame(world, 2, "green", ["road-east"]).agents[0].position_m, [1, 0, 0]);
  const held = frame(world, 3, "red", ["road-east"]);
  assert.deepEqual(held.agents[0].position_m, [1.75, 0, 0]);
  assert.deepEqual(frame(world, 4, "red", ["road-east"]).agents[0].velocity_mps, [0, 0, 0]);
  assert.deepEqual(frame(world, 5, "red").blocked, ["road-east"]);
  assert.deepEqual(frame(world, 6, "red").blocked, ["road-east"]);
  assert.deepEqual(frame(world, 7, "red").blocked, ["road-east"]);
  assert.deepEqual(frame(world, 8, "red").blocked, []);
  assert.deepEqual(frame(world, 9, "red").blocked, ["road-west"]);
  assert.deepEqual(frame(world, 10, "red").blocked, ["road-west"]);
  assert.deepEqual(frame(world, 11, "red").blocked, []);
});

test("band stations mirror for reverse walkers and preserve full-road conflicts without a band", () => {
  const map = columnMap(1);
  map.crosswalks[0].conflict_bands = [{ movement_id: "road-east", start_s_m: 6, end_s_m: 8 }];
  const walker = { ...request("reverse", 1, -1), speed_mps: 1 };
  const world = compileCorridorCrossings(map, [walker], 4).createWorld();
  assert.deepEqual(frame(world, 1, "green", ["road-east"]).agents, []);
  assert.deepEqual(frame(world, 2, "green", ["road-west"]).agents, []);
  const entered = frame(world, 3, "green");
  assert.deepEqual(entered.agents[0].position_m, [8, 0, 0]);
  assert.deepEqual([...entered.blocked].sort(), ["road-east", "road-west"]);
  map.crosswalks[0].conflict_bands[0].end_s_m = 8.1;
  assert.throws(() => compileCorridorCrossings(map, [], 4), /conflict band.*north/i);
});

test("an approaching pedestrian holds new entrants before the physical conflict in either direction", () => {
  const map = columnMap(1);
  map.crosswalks[0].conflict_bands = [
    { movement_id: "road-east", start_s_m: 2, end_s_m: 6, yield_approach_m: 1 },
    { movement_id: "road-west", start_s_m: 7, end_s_m: 8 },
  ];
  for (const direction of [1, -1]) {
    const walker = { ...request("walk", 1, direction), speed_mps: 1 };
    const world = compileCorridorCrossings(map, [walker], 10).createWorld();
    const start = frame(world, 1, "green");
    assert.equal(start.blocked.includes("road-east"), false);
    const approaching = frame(world, 2, "green", ["road-east"]);
    assert.deepEqual(approaching.agents[0].position_m, [direction === 1 ? 1 : 7, 0, 0]);
    assert(approaching.blocked.includes("road-east"));
    const held = frame(world, 3, "green", ["road-east"]);
    assert.deepEqual(held.agents[0].position_m, [direction === 1 ? 1.75 : 6.25, 0, 0]);
    const clear = frame(world, 4, "green");
    assert.deepEqual(clear.agents[0].position_m, [direction === 1 ? 2.75 : 5.25, 0, 0]);
    for (let tick = 5; tick <= 8; tick++) assert(frame(world, tick, "green").blocked.includes("road-east"));
    assert(!frame(world, 9, "green").blocked.includes("road-east"));
  }
  map.crosswalks[0].conflict_bands[0].yield_approach_m = -1;
  assert.throws(() => compileCorridorCrossings(map, [], 10), /conflict band.*north/i);
});

test("moving pedestrian preview expires during a pause and preserves an occupied band", () => {
  const map = columnMap(1);
  map.crosswalks[0].conflict_bands = [{ movement_id: "road-east", start_s_m: 3, end_s_m: 5, yield_preview_s: 4 }];
  for (const direction of [1, -1]) {
    const world = compileCorridorCrossings(map, [{ ...request("walk", 1, direction), speed_mps: 1 }], 10).createWorld();
    const paused = () => new Map([["walk", { requested_speed_cap_mps: 0, distance_m: 0 }]]);
    frame(world, 1, "green");
    const approaching = frame(world, 2, "green");
    assert(!approaching.blocked.includes("road-east"));
    const window = world.approachForecast(1).get("road-east")[0];
    assert(window.begins > 0 && window.begins < window.clears);
    frame(world, 3, "green", [], paused());
    assert(!world.approachForecast(1).has("road-east"));
    frame(world, 4, "green");
    const occupying = frame(world, 5, "green");
    assert(occupying.blocked.includes("road-east"));
    const held = frame(world, 6, "green", [], paused());
    assert(held.blocked.includes("road-east"));
    assert(!world.approachForecast(1).has("road-east"));
  }
  map.crosswalks[0].conflict_bands[0].yield_preview_s = -1;
  assert.throws(() => compileCorridorCrossings(map, [], 10), /invalid conflict band/i);
});

test("a roadside stop arrests an admitted pedestrian at the body clearance and then clears", () => {
  const directions = [];
  const world = compileCorridorCrossings(crossingMap(), [request("walker", 1)], 6).createWorld(new Set(), (route, body) => {
    assert.deepEqual(body, { halfWidth: 0.25, height: 1.5 });
    const start = route.parts[0].segment.spans[0].start;
    directions.push(start);
    return [{ start: 1.5, end: 2.5, clearTick: 5, actorId: "parked" }];
  });
  assert.deepEqual(directions, [[0, 0, 0], [2, 2, 0]]);
  assert.deepEqual(frame(world, 1, "green").agents[0].position_m, [0, 0, 0]);
  const reached = frame(world, 2, "red");
  assert.deepEqual(reached.agents[0].position_m, [1.25, 0, 0]);
  assert.deepEqual(reached.agents[0].velocity_mps, [1.25, 0, 0]);
  for (const tick of [3, 4]) {
    const waiting = frame(world, tick, "red");
    assert.deepEqual(waiting.agents[0].position_m, [1.25, 0, 0]);
    assert.deepEqual(waiting.agents[0].velocity_mps, [0, 0, 0]);
    assert.equal(waiting.agents[0].wait_reason, "roadside_stop");
    assert.deepEqual(waiting.blocked, ["road-east", "road-west"]);
  }
  const clearing = frame(world, 5, "red");
  assert.deepEqual(clearing.agents[0].position_m, [2, 1.25, 0]);
  assert.deepEqual(clearing.agents[0].velocity_mps, [0, 2, 0]);
  assert.equal(clearing.agents[0].wait_reason, undefined);
  assert.equal(frame(world, 6, "red").events[0].type, "despawn");
});

test("a blocked crossing entrance holds its wait queue without claiming motor movements", () => {
  const map = columnMap(1);
  const world = compileCorridorCrossings(map, [request("walker", 1, -1)], 4).createWorld(new Set(), (route) =>
    route.parts[0].segment.spans[0].start[0] === 8 ? [{ start: 0, end: 0.8, clearTick: 3, actorId: "parked" }] :
      [{ start: 7.2, end: 8, clearTick: 3, actorId: "parked" }]);
  for (const tick of [1, 2]) {
    const waiting = frame(world, tick, "green");
    assert.equal(waiting.pending, 1);
    assert.deepEqual(waiting.agents, []);
    assert.deepEqual(waiting.blocked, []);
  }
  const admitted = frame(world, 3, "green");
  assert.equal(admitted.pending, 0);
  assert.deepEqual(admitted.agents[0].position_m, [8, 0, 0]);
  assert.deepEqual(admitted.blocked, ["road-east", "road-west"]);
});

test("a clear crossing column remains usable when another entrance is physically blocked", () => {
  const map = columnMap(2);
  const world = compileCorridorCrossings(map, [request("walker", 1)], 4).createWorld(new Set(), route =>
    route.parts[0].segment.spans[0].start[1] < 0 ? [{ start: 0, end: 8, actorId: "parked" }] : []);
  assert.deepEqual(frame(world, 1, "green").agents[0].position_m, [0, 0.6, 0]);
  assert.deepEqual(frame(world, 2, "green").agents[0].position_m, [2, 0.6, 0]);
});
