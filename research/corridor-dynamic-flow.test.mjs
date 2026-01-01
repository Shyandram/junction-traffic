import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";

function scenario(externalFlow = true) {
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "dynamic-boundary", site_id: "test",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 200,
      closed_loop: { model: "lane-following-v1", external_flow: externalFlow },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: [["first", 0], ["second", 10]].map(([id, y]) => ({
        id, centerline_m: [[0, y, 0], [13, y, 0]], successors: [], allowed_types: ["car", "motorcycle"],
      })),
      movements: [], stop_lines: [], signal_groups: [],
    },
    arrivals: [],
  };
}

function arrival(id, lane = "first") {
  return { id, type: "car", start_lane_id: lane, end_lane_id: lane, desired_mps: 5 };
}

test("rerouting after a closure preserves the approach history of a restricted turn", () => {
  const scene = scenario(false);
  const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, successors, allowed_types: ["car"] });
  scene.map.lanes = [
    lane("approach", [[0, 0, 0], [20, 0, 0]], ["via"]),
    lane("via", [[20, 0, 0], [100, 0, 0]], ["restricted", "usual", "detour"]),
    lane("restricted", [[100, 0, 0], [110, -5, 0], [120, 0, 0]], ["out"]),
    lane("usual", [[100, 0, 0], [120, 0, 0]], ["out"]),
    lane("detour", [[100, 0, 0], [110, 5, 0], [120, 0, 0]], ["out"]),
    lane("out", [[120, 0, 0], [150, 0, 0]]),
  ];
  scene.map.route_restrictions = [{ id: "via-ban", kind: "no", lane_groups: [["approach"], ["via"], ["restricted"]] }];
  scene.closures = [{ lane_id: "usual", tick: 50, until_tick: 180 }];
  scene.arrivals = [{ ...arrival("driver", "approach"), tick: 1, end_lane_id: "out", desired_mps: 12, entry_speed_mps: 12 }];
  const world = new CorridorWorld();
  world.reset(scene);
  const events = Array.from({ length: 150 }, () => world.step().events).flat();
  const reroute = events.find(event => event.type === "route_changed");
  assert.equal(reroute.from_lane_id, "via");
  assert.equal(reroute.previous_next_lane_id, "usual");
  assert.equal(reroute.next_lane_id, "detour");
});

test("a synchronized step accounts for requested, queued, later entered and exited vehicles", () => {
  const world = new CorridorWorld();
  const scene = scenario();
  scene.manifest.closed_loop.boundary_exchange = "synchronous-v1";
  world.reset(scene);
  const one = { ...arrival("one"), entry_front_s_m: 5, entry_speed_mps: 3,
    length_m: 4.8, width_m: 1.9, route_lane_ids: ["first"] };
  const two = { ...one, id: "two" };
  assert.throws(() => world.step(), /target_tick/i);
  assert.throws(() => world.step({ target_tick: 2, arrivals: [one] }), /target_tick/i);
  assert.throws(() => world.step({ target_tick: 1, arrivals: [one, { ...two, route_lane_ids: ["first", "second"] }] }), /route/i);
  const first = world.step({ target_tick: 1, arrivals: [one, two], receiving_slots: 0 });
  assert.equal(first.observation.tick, 1);
  assert.equal(first.observation.agents[0].length_m, 4.8);
  assert.equal(first.observation.agents[0].width_m, 1.9);
  assert.equal(first.observation.agents[0].s_m, 2.6);
  assert.deepEqual(first.boundary, { requested: [{ id: "one", status: "entered" }, { id: "two", status: "queued" }],
    entered: ["one"], exited: [] });
  assert.throws(() => world.step({ target_tick: 2, arrivals: [one] }), /duplicate/i);
  const entered = [], exited = [];
  for (let tick = 2; tick <= 200; tick++) {
    const frame = world.step({ target_tick: tick, receiving_slots: tick < 60 ? 0 : 1 });
    entered.push(...frame.boundary.entered);
    exited.push(...frame.boundary.exited);
    if (tick < 60) assert.deepEqual(frame.boundary.exited, []);
  }
  assert.deepEqual(entered, ["two"]);
  assert.deepEqual(exited.map(exit => [exit.id, exit.lane_id, exit.s_m]), [["one", "first", 13], ["two", "first", 13]]);
  assert(exited.every(exit => exit.speed_mps >= 0 && exit.tick >= 60));
});

test("synchronized ingress preserves a motorcycle's measured offset only inside a mapped filtering window", () => {
  const world = new CorridorWorld();
  const scene = scenario();
  scene.manifest.closed_loop.boundary_exchange = "synchronous-v1";
  scene.map.lanes[0].filtering = { width_m: 4.2, side: "left", start_s_m: 2, end_s_m: 12, return_margin_m: 2 };
  world.reset(scene);
  const rider = { ...arrival("rider"), type: "motorcycle", entry_front_s_m: 7, entry_speed_mps: 3, entry_lateral_offset_m: 1 };
  assert.throws(() => world.step({ target_tick: 1, arrivals: [{ ...rider, entry_lateral_offset_m: -1 }] }), /offset/i);
  const first = world.step({ target_tick: 1, arrivals: [rider] });
  // Front at s = 7; the centre x is compared to 1e-9 m since the half length is not a binary fraction.
  const [x, ...yz] = first.observation.agents[0].position_m;
  assert(Math.abs(x - (7 - corridorVehicleFootprint("motorcycle").length_m / 2)) < 1e-9);
  assert.deepEqual(yz, [1, 0]);
  const next = world.step({ target_tick: 2 });
  assert(Math.abs(next.observation.agents[0].lateral_offset_m - 0.92) < 1e-12);
});

test("both demand paths admit a surveyed lateral gap and retain the queue for overlapping riders", () => {
  const car = { ...arrival("car"), entry_front_s_m: 8, entry_speed_mps: 0 };
  const rider = { ...arrival("rider"), type: "motorcycle", entry_front_s_m: 7, entry_speed_mps: 4.8, entry_lateral_offset_m: 1.55 };
  const sameSide = { ...rider, id: "same-side" };
  for (const boundary of [false, true]) {
    const scene = scenario(boundary);
    scene.map.lanes[0].filtering = { width_m: 4.2, side: "left", start_s_m: 2, end_s_m: 12, return_margin_m: 2 };
    if (boundary) scene.manifest.closed_loop.boundary_exchange = "synchronous-v1";
    else scene.arrivals = [car, rider, sameSide].map((input, index) => ({ ...input, tick: index + 1 }));
    const world = new CorridorWorld();
    world.reset(scene);
    const step = (tick, input) => world.step(boundary ? { target_tick: tick, ...(input && { arrivals: [input] }) } : undefined);
    step(1, car);
    const alongside = step(2, rider);
    const admitted = alongside.observation.agents.find(actor => actor.id === rider.id);
    assert.equal(admitted?.lateral_offset_m, 1.55);
    assert.equal(admitted.velocity_mps[0], 4);
    assert.equal(alongside.events.find(event => event.type === "spawn" && event.agent_id === rider.id).request_tick, 2);
    const waiting = step(3, sameSide);
    assert.equal(waiting.observation.pending.motorcycle, 1);
    assert.equal(waiting.observation.agents.some(actor => actor.id === sameSide.id), false);
    const completed = [];
    for (let tick = 4; tick <= 200; tick++) {
      const active = step(tick);
      for (const event of active.events) if (event.type === "despawn") completed.push(event.agent_id);
      const { agents } = active.observation;
      for (const [index, a] of agents.entries()) for (const b of agents.slice(index + 1)) {
        assert(Math.abs(a.position_m[0] - b.position_m[0]) >= (a.length_m + b.length_m) / 2 - 1e-8 ||
          Math.abs(a.position_m[1] - b.position_m[1]) >= (a.width_m + b.width_m) / 2 - 1e-8);
      }
    }
    assert.deepEqual(completed.sort(), ["car", "rider", "same-side"]);
  }
  const narrow = scenario(false);
  narrow.map.lanes[0].width_m = 3.2;
  narrow.map.lanes[0].filtering = { width_m: 4.2, side: "left", start_s_m: 2, end_s_m: 12, return_margin_m: 2 };
  narrow.arrivals = [{ ...rider, tick: 1 }];
  assert.throws(() => new CorridorWorld().reset(narrow), /filtering window/);
});

test("a synchronized signal applies at its target tick and incomplete batches leave the step untouched", () => {
  const world = new CorridorWorld();
  const scene = scenario();
  scene.manifest.closed_loop.boundary_exchange = "synchronous-v1";
  scene.manifest.closed_loop.external_signal_group_ids = ["main"];
  scene.map.lanes[0].successors = ["second"];
  scene.map.movements = [{ id: "cross", incoming_lane_id: "first", outgoing_lane_id: "second", path_m: [[13, 0, 0], [0, 10, 0]] }];
  scene.map.stop_lines = [{ id: "line", lane_id: "first", line_m: [[13, -2, 0], [13, 2, 0]] }];
  scene.map.signal_groups = [{ id: "main", movement_ids: ["cross"], stop_line_ids: ["line"] }];
  const initial = world.reset(scene);
  assert.equal(initial.signals.main.state, "unknown");
  const car = { ...arrival("approach"), end_lane_id: "second", entry_front_s_m: 13, entry_speed_mps: 4 };
  for (const signals of [undefined, { wrong: "red" }, { main: "g" }, { main: "flashing_red" }]) {
    assert.throws(() => world.step({ target_tick: 1, arrivals: [car], signals }), /signal/i);
  }
  const first = world.step({ target_tick: 1, arrivals: [car], signals: { main: "red" } });
  assert.equal(first.observation.signals.main.state, "red");
  assert.equal(first.observation.agents[0].velocity_mps[0], 0);
  const change = world.step({ target_tick: 2, signals: { main: "green" } });
  assert.equal(change.observation.signals.main.source, "external");
  assert.equal(change.observation.signals.main.state, "green");
  assert(!change.events.some(event => event.type === "signal_pass"));
  const released = world.step({ target_tick: 3, signals: { main: "green" } });
  assert(released.events.some(event => event.type === "signal_pass"));
});

test("next-tick arrivals enter after due static demand and keep road queue accounting", () => {
  const world = new CorridorWorld();
  const scene = scenario();
  scene.arrivals.push({ ...arrival("scheduled"), tick: 1 });
  world.reset(scene);
  const result = world.step({ arrivals: [arrival("queued"), { ...arrival("parallel", "second"), tick: 1 }] });
  assert.deepEqual(result.events.filter(event => event.type === "arrival_requested").map(event => event.agent_id),
    ["scheduled", "queued", "parallel"]);
  assert.deepEqual(result.observation.agents.map(agent => agent.id), ["scheduled", "parallel"]);
  assert.equal(result.observation.pending.car, 1);
  assert(result.events.every(event => event.tick === 1));
});

test("a closed outlet holds fronts exactly at the terminal and grants at most one transfer per slot", () => {
  const world = new CorridorWorld();
  world.reset(scenario());
  world.step({ arrivals: [arrival("one"), arrival("two", "second")], receiving_slots: 0 });
  let result;
  for (let tick = 2; tick <= 100; tick++) {
    result = world.step({ receiving_slots: 0 });
    assert(!result.events.some(event => event.type === "despawn"));
  }
  assert.equal(result.observation.agents.length, 2);
  for (const agent of result.observation.agents) {
    assert(Math.abs(agent.position_m[0] + agent.length_m / 2 - 13) < 1e-7);
    assert.equal(agent.velocity_mps[0], 0);
    assert.equal(agent.wait_reason, "boundary_queue");
  }

  const first = world.step({ receiving_slots: 1 });
  const [transfer] = first.events.filter(event => event.type === "despawn");
  assert.equal(transfer.reason, "boundary_transfer");
  assert.deepEqual(transfer.position_m, [13, 0, 0]);
  assert.equal(transfer.agent_id, "one");
  assert.equal(first.observation.agents.length, 1);
  assert(!world.step({ receiving_slots: 0 }).events.some(event => event.type === "despawn"));
  const second = world.step({ receiving_slots: 1 });
  assert.deepEqual(second.events.filter(event => event.type === "despawn").map(event => event.agent_id), ["two"]);
  assert.deepEqual(second.observation.agents, []);
  assert.equal(second.observation.pending.car, 0);
});

test("rejects invalid requests atomically and reserves scheduled, pedestrian and used IDs", () => {
  const world = new CorridorWorld();
  const scene = scenario();
  scene.arrivals.push({ ...arrival("future"), tick: 40 });
  scene.map.crosswalks = [{ id: "path", path_m: [[0, 20, 0], [2, 20, 0]], conflict_movement_ids: [] }];
  scene.pedestrians = [{ id: "walker", crosswalk_id: "path", tick: 2, speed_mps: 1 }];
  world.reset(scene);
  const good = arrival("available");
  assert.throws(() => world.step({ arrivals: [good], receiving_slots: -1 }), /receiving slots/i);
  assert.throws(() => world.step({ arrivals: [good, arrival("bad", "invalid")] }), /Unknown route start/);
  assert.throws(() => world.step({ arrivals: [good, good] }), /duplicate.*ID/i);
  assert.throws(() => world.step({ arrivals: [{ ...good, tick: 2 }] }), /next tick/i);
  for (const id of ["future", "walker"]) assert.throws(() => world.step({ arrivals: [arrival(id)] }), /duplicate.*ID/i);
  const first = world.step({ arrivals: [good] });
  assert.equal(first.observation.tick, 1);
  assert.deepEqual(first.observation.agents.map(agent => agent.id), [good.id]);
  let result;
  do result = world.step({ receiving_slots: 1 });
  while (!result.events.some(event => event.agent_id === good.id && event.type === "despawn"));
  assert.throws(() => world.step({ arrivals: [good] }), /duplicate.*ID/i);
  assert.equal(world.step().observation.tick, result.observation.tick + 1);
});

test("legacy scenarios keep center-based completion and reject external flow actions", () => {
  function run(externalFlow) {
    const world = new CorridorWorld();
    const scene = scenario(externalFlow);
    scene.arrivals.push({ ...arrival("legacy"), tick: 1 });
    world.reset(scene);
    if (!externalFlow) assert.throws(() => world.step({ receiving_slots: 0 }), /requires empty actions/);
    const trace = [];
    do trace.push(world.step()); while (!trace.at(-1).done);
    return trace;
  }
  const trace = run(false);
  assert.deepEqual(trace, run(true));
  assert(trace.some(result => result.events.some(event => event.type === "despawn" && event.reason === "route_completed")));
});
