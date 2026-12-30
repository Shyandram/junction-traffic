import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";

function scene() {
  return {
    manifest: { schema_version: "0.1", scenario_id: "boundary", site_id: "test", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 120, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [{ id: "lane", allowed_types: ["car"], successors: [],
      centerline_m: [[0, 0, 0], [60, 0, 0]] }], movements: [], stop_lines: [], signal_groups: [] },
    arrivals: ["lead", "follow"].map((id, index) => ({ id, type: "car", tick: index + 1, start_lane_id: "lane",
      end_lane_id: "lane", desired_mps: 9, entry_front_s_m: 16, entry_speed_mps: 6 })),
  };
}

test("an unavailable receiving group does not block independent outlets and shared slots are charged once", () => {
  const model = scene();
  Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  model.arrivals = [];
  model.map.lanes = ["blocked", "first", "second"].map((id, index) => ({
    id, allowed_types: ["car"], successors: [], centerline_m: [[0, 5 * index, 0], [60, 5 * index, 0]],
  }));
  const world = new CorridorWorld();
  world.reset(model);
  const arrivals = model.map.lanes.map(({ id }) => ({ id, type: "car", start_lane_id: id, end_lane_id: id,
    entry_front_s_m: 59.8, entry_speed_mps: 3, desired_mps: 8 }));
  const receiving_groups = [{ id: "blocked-sumo-lane", agent_ids: ["blocked"], slots: 0 },
    { id: "shared-sumo-lane", agent_ids: ["first", "second"], slots: 1 }];
  assert.throws(() => world.step({ target_tick: 1, arrivals, receiving_groups, receiving_slots: 1 }), /receiving/i);
  assert.throws(() => world.step({ target_tick: 1, arrivals, receiving_groups: [
    receiving_groups[0], { ...receiving_groups[1], agent_ids: ["blocked", "first"] },
  ] }), /duplicate/i);
  assert.throws(() => world.step({ target_tick: 1, arrivals, receiving_groups: [
    { id: "unknown-sumo-lane", agent_ids: ["missing"], slots: 1 },
  ] }), /receiving.*missing/i);
  const seen = [];
  for (let target_tick = 1; target_tick <= 12; target_tick++) {
    const frame = world.step({ target_tick, ...(target_tick === 1 && { arrivals }), receiving_groups });
    const exited = frame.boundary.exited.map(row => row.id);
    assert(exited.length <= 1);
    seen.push(...exited);
    assert(frame.observation.agents.some(agent => agent.id === "blocked"));
  }
  assert.deepEqual(seen, ["first", "second"]);
  for (let target_tick = 13; target_tick <= 25; target_tick++) {
    const frame = world.step({ target_tick, receiving_groups: [{ ...receiving_groups[0], slots: 1 }] });
    seen.push(...frame.boundary.exited.map(row => row.id));
  }
  assert.deepEqual(seen, ["first", "second", "blocked"]);
});

test("a boundary arrival may say its body type, which plays no part in traffic", () => {
  const drive = variant => {
    const model = scene(), [{ tick, ...lead }] = model.arrivals;
    Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
    model.arrivals = [];
    const world = new CorridorWorld();
    world.reset(model);
    return Array.from({ length: 30 }, (_, i) => world.step({ target_tick: i + 1, ...(i === 0 && { arrivals: [{ ...lead, ...variant }] }) }).observation);
  };
  assert.deepEqual(drive({ variant: "car.suv" }), drive({}));
});

test("a synchronous speed cap applies bounded braking for one step and rejects invalid controls atomically", () => {
  const model = scene();
  Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld();
  world.reset(model);
  world.step({ target_tick: 1 });
  const cap = { agent_id: "lead", max_speed_mps: 0 };
  for (const speed_caps of [[{ ...cap, max_speed_mps: -1 }], [{ ...cap, agent_id: "missing" }], [cap, cap]]) {
    assert.throws(() => world.step({ target_tick: 2, speed_caps }), /speed cap/i);
  }
  assert.throws(() => world.step({ target_tick: 2, speed_caps: [cap], physics: {
    disabled: [{ agent_id: "lead", position_m: [13.75, 0, 0], yaw_rad: 0 }],
  } }), /speed cap conflicts/i);
  const stopped = world.step({ target_tick: 2, speed_caps: [cap] });
  const applied = stopped.applied_actions.lead;
  assert.equal(applied.requested_speed_cap_mps, 0);
  assert(applied.speed_mps > 5 && applied.speed_mps < 6 && applied.acceleration_mps2 < 0);
  const released = world.step({ target_tick: 3 });
  assert(released.applied_actions.lead.speed_mps > applied.speed_mps);
  assert.equal(released.applied_actions.lead.requested_speed_cap_mps, undefined);
});

test("places the front on the boundary with the measured speed, but a queued entrant starts stopped", () => {
  const world = new CorridorWorld();
  world.reset(scene());
  const first = world.step().observation.agents[0];
  assert.equal(first.position_m[0] + first.length_m / 2, 16);
  assert.equal(first.velocity_mps[0], 6);
  const queued = world.step().observation;
  assert.equal(queued.pending.car, 1);
  let result;
  do result = world.step(); while (!result.done && !result.events.some(event => event.agent_id === "follow" && event.type === "spawn"));
  const [leader, follower] = result.observation.agents;
  assert.equal(follower.position_m[0] + follower.length_m / 2, 16);
  assert.equal(follower.velocity_mps[0], 0);
  assert(leader.position_m[0] - leader.length_m / 2 >= 16 + 1.7 - 1e-8);
});

test("rejects boundary positions outside the first lane and speeds outside the request range", () => {
  for (const parameters of [{ entry_front_s_m: 4 }, { entry_front_s_m: 61 },
    { entry_speed_mps: 10 }, { entry_speed_mps: -1 }, { entry_speed_mps: "6" }]) {
    const scenario = scene();
    Object.assign(scenario.arrivals[0], parameters);
    assert.throws(() => new CorridorWorld().reset(scenario), /entry (front|speed)/i);
  }
});

function throughScene() {
  const model = scene();
  model.map.lanes = [
    { id: "lane", allowed_types: ["car"], successors: ["out"], centerline_m: [[0, 0, 0], [35, 0, 0]] },
    { id: "out", allowed_types: ["car"], successors: [], centerline_m: [[75, 0, 0], [120, 0, 0]] },
  ];
  model.map.movements = [{ id: "through", incoming_lane_id: "lane", outgoing_lane_id: "out", path_m: [[35, 0, 0], [75, 0, 0]],
    allow_concurrent_followers: true }];
  model.map.stop_lines = [{ id: "stop", lane_id: "lane", line_m: [[35, -2, 0], [35, 2, 0]] }];
  model.map.signal_groups = [{ id: "phase", movement_ids: ["through"], stop_line_ids: ["stop"] }];
  model.signalIntervals = [{ signal_group_id: "phase", state: "green", tick: 0, until_tick: 121, source: "test" }];
  for (const request of model.arrivals) request.end_lane_id = "out";
  return model;
}

test("route-conditioned speed decisions resolve to replayable inputs under the same red-light and following rules", () => {
  const model = throughScene();
  Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  model.signalIntervals[0].state = "red";
  const world = new CorridorWorld(), replay = new CorridorWorld(), baseline = new CorridorWorld();
  for (const instance of [world, replay, baseline]) instance.reset(model);
  let stopped = false, acted = false;
  for (let target_tick = 1; target_tick <= 120; target_tick++) {
    const input = { target_tick };
    const { frame, actions, rejected } = world.stepWithSpeedPolicy(input, context => {
      assert.equal(context.observation.tick, target_tick - 1);
      assert.equal(context.target_tick, target_tick);
      const lead = context.vehicles.find(row => row.agent_id === "lead");
      if (!lead) return [];
      assert.deepEqual(lead.route_lane_ids, ["lane", "out"]);
      assert.equal(lead.destination_lane_id, "out");
      assert.equal(lead.next_movement_id, "through");
      assert.equal(lead.next_signal_group_id, "phase");
      assert.equal(context.observation.signals.phase.state, "red");
      assert(lead.distance_to_movement_m >= -1e-6);
      lead.route_lane_ids.length = 0;
      return [{ agent_id: "lead", max_speed_mps: 99 }];
    });
    assert.deepEqual(input, { target_tick });
    assert.deepEqual(rejected, []);
    assert.deepEqual(frame, replay.step(JSON.parse(JSON.stringify(actions))));
    const control = baseline.step(input);
    assert.deepEqual(frame.observation, control.observation);
    assert.deepEqual(frame.events, control.events);
    acted ||= frame.applied_actions.lead?.requested_speed_cap_mps === 99;
    stopped ||= frame.observation.agents.some(row => row.id === "lead" && row.wait_reason === "signal" && row.velocity_mps[0] === 0);
    assert(frame.observation.agents.every(row => row.position_m[0] + row.length_m / 2 <= 35 + 1e-6));
  }
  assert(acted && stopped);
});

test("a missing or invalid prediction uses rule control and explicit inputs keep ownership", () => {
  const model = scene();
  Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld(), control = new CorridorWorld();
  for (const instance of [world, control]) {
    instance.reset(model);
    instance.step({ target_tick: 1 });
  }
  const input = { target_tick: 2 };
  assert.throws(() => world.stepWithSpeedPolicy(input, () => [
    { agent_id: "follow", max_speed_mps: 0 },
  ]), /eligible/i);
  const result = world.stepWithSpeedPolicy(input, () => [{ agent_id: "lead", max_speed_mps: NaN }]);
  assert.deepEqual(result.rejected, [{ agent_id: "lead", reason: "invalid_speed_cap" }]);
  assert.deepEqual(result.actions, input);
  assert.deepEqual(result.frame, control.step(input));
  const explicit = { target_tick: 3, speed_caps: [{ agent_id: "lead", max_speed_mps: 0 }] };
  const held = world.stepWithSpeedPolicy(explicit, ({ vehicles }) => {
    assert(!vehicles.some(row => row.agent_id === "lead"));
    return [];
  });
  assert.deepEqual(held.frame, control.step(explicit));
  const slowed = world.stepWithSpeedPolicy({ target_tick: 4 }, ({ vehicles }) => vehicles
    .filter(row => row.agent_id === "lead" && row.destination_lane_id === "lane")
    .map(({ agent_id }) => ({ agent_id, max_speed_mps: 0 })));
  assert.equal(slowed.frame.applied_actions.lead.requested_speed_cap_mps, 0);
  assert(slowed.frame.applied_actions.lead.speed_mps < control.step({ target_tick: 4 }).applied_actions.lead.speed_mps);
  const actor = slowed.frame.observation.agents.find(row => row.id === "lead");
  const transfer = { target_tick: 5, physics: {
    disabled: [{ agent_id: actor.id, position_m: actor.position_m, yaw_rad: actor.yaw_rad }],
  } };
  const taken = world.stepWithSpeedPolicy(transfer, ({ vehicles }) => {
    assert(!vehicles.some(row => row.agent_id === "lead"));
    return [];
  });
  assert.equal(taken.frame.observation.agents.find(row => row.id === "lead").physics_state, "settled");
});

test("a continuous through movement accepts a follower before the leader leaves, with body spacing", () => {
  const world = new CorridorWorld();
  world.reset(throughScene());
  let result;
  let bothSeen = false;
  do {
    result = world.step();
    const onConnector = result.observation.agents.filter(agent => agent.movement_id === "through");
    if (onConnector.length === 2) {
      bothSeen = true;
      assert(onConnector[0].s_m - onConnector[1].s_m >= 4.5 + 1.7 - 1e-8);
    }
  } while (!result.done);
  assert.equal(bothSeen, true);
});

test("a continuing stream cannot be enabled on a pedestrian conflict movement", () => {
  const model = throughScene();
  model.map.crosswalks = [{ id: "crosswalk", conflict_movement_ids: ["through"], path_m: [[45, -3, 0], [45, 3, 0]] }];
  assert.throws(() => new CorridorWorld().reset(model), /concurrent followers.*pedestrian/i);
});

test("a crossing band drains committed followers and gives the waiting pedestrian the next turn", () => {
  const model = throughScene();
  model.manifest.duration_ticks = 500;
  model.signalIntervals[0].until_tick = 501;
  model.arrivals.push(...Array.from({ length: 12 }, (_, index) => ({ ...model.arrivals[0], id: `extra-${index}`, tick: 3 + index })));
  model.map.crosswalks = [{ id: "crosswalk", conflict_movement_ids: ["through"], path_m: [[45, -3, 0], [45, 3, 0]],
    conflict_bands: [{ movement_id: "through", start_s_m: 1.5, end_s_m: 4.5 }] }];
  model.pedestrians = [{ id: "walker", crosswalk_id: "crosswalk", tick: 75, speed_mps: 1.2 }];
  const world = new CorridorWorld();
  world.reset(model);
  let simultaneousFollowers = false;
  let delayedWalker = false;
  let walkClearTick;
  let lastVehiclePass;
  let step;
  do {
    step = world.step();
    const through = step.observation.agents.filter(agent => agent.movement_id === "through");
    if (through.length > 1) simultaneousFollowers = true;
    const walker = step.observation.agents.find(agent => agent.id === "walker");
    if (walker?.velocity_mps[1] === 0 && walker.position_m[1] > -3) delayedWalker = true;
    if (walker && walker.position_m[1] > -1.75 && walker.position_m[1] < 1.75) assert.equal(through.length, 0);
    for (const event of step.events) {
      if (event.type === "signal_pass") lastVehiclePass = event.tick;
      if (event.agent_id === "walker" && event.type === "despawn") walkClearTick = event.tick;
    }
  } while (!step.done);
  assert(simultaneousFollowers && delayedWalker && walkClearTick < lastVehiclePass);
});

test("localized concurrent followers reject a connector that folds back onto itself", () => {
  const model = throughScene();
  model.map.lanes[1].centerline_m = [[35, 1, 0], [35, 9, 0], [120, 9, 0]];
  model.map.movements[0].path_m = [[35, 0, 0], [55, 0, 0], [55, 1, 0], [35, 1, 0]];
  model.map.crosswalks = [{ id: "crosswalk", conflict_movement_ids: ["through"], path_m: [[45, -3, 0], [45, 3, 0]],
    conflict_bands: [{ movement_id: "through", start_s_m: 1.5, end_s_m: 4.5 }] }];
  assert.throws(() => new CorridorWorld().reset(model), /concurrent followers.*straight/i);
});
