import assert from "node:assert/strict";
import test from "node:test";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { createFreewayExitScene } from "./corridor-freeway-exit-demo.mjs";
import { compileLaneChangeGeometry } from "./corridor-lane-change-geometry.mjs";
import { compileLaneChanges, finishLaneChange, laneChangePose } from "./corridor-lane-change.mjs";
import { compareMarkingCompliance } from "./corridor-marking-compliance-demo.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { createLaneNetwork } from "./road-map.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

function scene() {
  const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, successors, allowed_types: ["car"] });
  return {
    manifest: { schema_version: "0.1", scenario_id: "test-strategic", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 1000, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      lane("aux", [[0, 0, 0], [220, 0, 0], [260, 3.5, 0]], ["out"]),
      lane("main", [[-20, 3.5, 0], [260, 3.5, 0]], ["out"]),
      lane("out", [[260, 3.5, 0], [360, 3.5, 0]]),
    ], movements: [], signal_groups: [], stop_lines: [],
    merge_zones: [{ target_lane_id: "out", approach_lane_ids: ["aux", "main"], hold_distance_m: 45 }],
    lane_change_zones: [{ id: "dashed", source_lane_id: "aux", target_lane_id: "main",
      source_s_m: [20, 200], target_s_m: [40, 220], allowed_types: ["car"], source: "synthetic dashed marking" }] },
    arrivals: [{ id: "merge-car", type: "car", tick: 1, start_lane_id: "aux", end_lane_id: "out",
      entry_speed_mps: 10, desired_mps: 10 }],
  };
}

function run(scenario) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const frames = [];
  do frames.push(world.step()); while (!frames.at(-1).done);
  return { frames, events: frames.flatMap(frame => frame.events) };
}

const temporaryMarking = (overrides = {}) => ({ id: "work", zone_id: "dashed", tick: 0, until_tick: 500,
  source: "synthetic temporary construction marking", ...overrides });

test("a route policy can choose an early marked transfer but waits for construction markings to clear", () => {
  const model = scene();
  model.map.lane_change_restrictions = [temporaryMarking({ until_tick: 70 })];
  Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld(), replay = new CorridorWorld(), rules = new CorridorWorld();
  for (const instance of [world, replay, rules]) instance.reset(model);
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true });
  let started, baseline, restriction, completed = 0;
  for (let target_tick = 1; target_tick <= 440; target_tick++) {
    const input = { target_tick };
    const { frame, actions } = world.stepWithTrafficPolicy(input, ({ vehicles }) => {
      const vehicle = vehicles[0];
      if (!vehicle?.lane_change_options?.length) return [];
      assert.deepEqual(vehicle.route_lane_ids, ["aux", "out"]);
      assert.equal(vehicle.lane_change_options[0].target_lane_id, "main");
      return [{ agent_id: vehicle.agent_id, lane_change_zone_id: vehicle.lane_change_options[0].zone_id }];
    });
    assert.deepEqual(frame, replay.step(JSON.parse(JSON.stringify(actions))));
    const decision = frame.applied_actions["merge-car"]?.lane_change_request;
    if (decision?.reason === "temporary_marking") restriction ??= target_tick;
    started ??= frame.events.find(row => row.type === "lane_change_start");
    const control = rules.step(input);
    baseline ??= control.events.find(row => row.type === "lane_change_start");
    const finishing = frame.events.filter(row => row.type === "lane_change_end");
    completed += finishing.length;
    audit.step(frame.observation.agents, new Set(finishing.map(row => row.agent_id)));
  }
  assert(restriction < 70);
  assert(started.tick >= 70 && started.tick < baseline.tick);
  assert.equal(started.decision_source, "external_policy");
  assert.equal(completed, 1);
  assert.equal(audit.result().swept_lane_changes.overlapping_intervals, 0);
  assert.equal(audit.result().swept_lane_changes.inconclusive_intervals, 0);
});

test("repeated policy requests do not enter a persistently tight target gap", () => {
  const model = scene();
  Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  model.arrivals.push({ id: "target", type: "car", tick: 1, start_lane_id: "main", end_lane_id: "out",
    entry_front_s_m: 25, entry_speed_mps: 10, desired_mps: 10 });
  const world = new CorridorWorld();
  world.reset(model);
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true });
  let rejected = 0;
  for (let target_tick = 1; target_tick <= 400; target_tick++) {
    const { frame } = world.stepWithTrafficPolicy({ target_tick }, ({ vehicles }) => vehicles
      .filter(row => row.lane_change_options?.some(option => option.zone_id === "dashed"))
      .map(({ agent_id }) => ({ agent_id, lane_change_zone_id: "dashed" })));
    const decision = frame.applied_actions["merge-car"]?.lane_change_request;
    if (decision?.reason === "target_leader") rejected++;
    assert(!frame.events.some(row => row.type === "lane_change_start"));
    audit.step(frame.observation.agents);
  }
  assert(rejected > 0);
  assert.equal(audit.result().overlapping_frames, 0);
});

test("invalid lateral requests preserve the rule trajectory and cannot compete with a takeover", () => {
  const model = scene();
  Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld(), rules = new CorridorWorld();
  for (const instance of [world, rules]) instance.reset(model);
  const first = world.step({ target_tick: 1 });
  rules.step({ target_tick: 1 });
  const row = { agent_id: "merge-car", zone_id: "other" };
  const { position_m, yaw_rad } = first.observation.agents[0];
  assert.throws(() => world.step({ target_tick: 2, lane_change_requests: [row, row] }), /duplicate.*lane.change/i);
  assert.throws(() => world.step({ target_tick: 2, lane_change_requests: [row],
    physics: { disabled: [{ agent_id: row.agent_id, position_m, yaw_rad }] } }), /lane.change.*physics/i);
  const requested = world.step({ target_tick: 2, lane_change_requests: [row] });
  assert.deepEqual(requested.observation, rules.step({ target_tick: 2 }).observation);
  assert.deepEqual(requested.applied_actions[row.agent_id].lane_change_request,
    { zone_id: "other", status: "deferred", reason: "unavailable_zone" });

  const stranded = scene();
  stranded.map.lanes.find(lane => lane.id === "main").successors = [];
  delete stranded.map.merge_zones;
  Object.assign(stranded.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  world.reset(stranded);
  for (let target_tick = 1; target_tick < 50; target_tick++) world.step({ target_tick });
  const known = world.step({ target_tick: 50, lane_change_requests: [{ ...row, zone_id: "dashed" }] });
  assert.deepEqual(known.applied_actions[row.agent_id].lane_change_request,
    { zone_id: "dashed", status: "deferred", reason: "target_route_unavailable" });
  assert(!known.events.some(event => event.type === "lane_change_start"));
});

function requiredTransferScene() {
  const model = scene();
  model.map.lanes[0].successors = [];
  delete model.map.merge_zones;
  return model;
}

test("a boundary vehicle reaches an outlet by leaving its actual, disconnected entry lane", () => {
  const model = requiredTransferScene();
  const [{ tick, ...request }] = model.arrivals;
  model.arrivals = [];
  Object.assign(model.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld();
  world.reset(model);
  const entry = { ...request, entry_front_s_m: CAR_LENGTH_M };
  assert.deepEqual(world.planBoundaryArrival(entry), { initial_lane_ids: ["aux"],
    required_lane_change_zone_id: "dashed", after_lane_change_lane_ids: ["main", "out"] });
  assert.throws(() => world.step({ target_tick: 1, arrivals: [{ ...request, entry_front_s_m: 190 }] }), /transfer window/i);
  const admitted = world.step({ target_tick: tick, arrivals: [entry] });
  assert.deepEqual(admitted.boundary.entered, ["merge-car"]);
  assert.equal(admitted.observation.agents[0].lane_id, "aux");
  const frames = Array.from({ length: 500 }, (_, index) => world.step({ target_tick: index + 2 }));
  const events = frames.flatMap(frame => frame.events);
  assert.deepEqual(events.filter(event => event.type === "lane_change_end").map(event => event.target_lane_id), ["main"]);
  assert.deepEqual(frames.flatMap(frame => frame.boundary.exited).map(row => row.lane_id), ["out"]);
});

test("a required transfer holds before it loses the window and resumes after a temporary restriction", () => {
  const model = requiredTransferScene();
  model.map.lane_change_restrictions = [temporaryMarking({ until_tick: 380 })];
  const { frames, events } = run(model);
  const stopped = frames[349].observation.agents[0];
  assert.equal(stopped.lane_id, "aux");
  assert.equal(stopped.wait_reason, "required_lane_change");
  assert(stopped.s_m < 200 - 28);
  const transfer = events.find(event => event.type === "lane_change_end");
  assert(transfer.tick > 380);
  assert(events.some(event => event.type === "despawn" && event.reason === "route_completed" && event.tick > transfer.tick));
});

test("freeway traffic takes two marked transfers before reaching the right-hand ramp", () => {
  const { events } = run(createFreewayExitScene());
  assert.deepEqual(events.filter(row => row.type === "lane_change_end").map(row => [row.source_lane_id, row.target_lane_id]),
    [["inner", "middle"], ["middle", "outer"]]);
  assert(events.some(row => row.type === "lane_enter" && row.lane_id === "ramp"));
  assert(!events.some(row => row.type === "missed_exit"));
});

test("an inner-lane freeway driver uses a later safe gap before the ramp", () => {
  const { frames, events } = run(createFreewayExitScene("opening-gap"));
  const ego = events.filter(row => row.agent_id === "ego");
  const blocked = ego.find(row => row.type === "lane_change_blocked" && row.zone_id === "out-2");
  assert.equal(blocked.reason, "target_leader");
  assert.equal(blocked.blocker_id, "outer-traffic");
  assert(blocked.gap_m < blocked.required_gap_m);
  const started = ego.find(row => row.type === "lane_change_start" && row.zone_id === "out-2");
  assert(started.tick > blocked.tick);
  const finished = ego.filter(row => row.type === "lane_change_end");
  assert.deepEqual(finished.map(row => row.target_lane_id), ["middle", "outer"]);
  assert(finished[1].tick > started.tick);
  assert(!ego.some(row => row.type === "missed_exit"));
  assert(ego.some(row => row.type === "lane_enter" && row.lane_id === "ramp" && row.tick > finished[1].tick));
  assert(events.some(row => row.agent_id === "outer-traffic" && row.type === "lane_enter" && row.lane_id === "next"));
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true });
  for (const frame of frames) {
    const finishing = frame.events.filter(row => row.type === "lane_change_end").map(row => row.agent_id);
    audit.step(frame.observation.agents, new Set(finishing));
  }
  const changes = audit.result().swept_lane_changes;
  assert(changes.intervals_with_transfer > 0);
  assert.equal(changes.overlapping_intervals, 0);
  assert.equal(changes.inconclusive_intervals, 0);
});

test("when the outer queue uses the usable gaps, a freeway driver continues without waiting for the missed exit", () => {
  const { events, frames } = run(createFreewayExitScene("queued"));
  assert.deepEqual(events.filter(row => row.type === "lane_change_end").map(row => row.target_lane_id), ["middle"]);
  const missed = events.find(row => row.type === "missed_exit");
  assert.deepEqual([missed.requested_exit_lane_id, missed.continuation_lane_id], ["ramp", "next"]);
  assert(events.some(row => row.type === "lane_enter" && row.lane_id === "next"));
  assert(!events.some(row => row.type === "lane_enter" && row.lane_id === "ramp"));
  assert(frames.every(frame => frame.observation.agents.every(row => row.id !== "ego" || Math.hypot(...row.velocity_mps) > 20)));
});

test("a downstream ramp signal backs a queue onto the outer mainline and releases both exit and through traffic", () => {
  function observe(variant) {
    const scenario = createFreewayExitScene(variant);
    const { frames, events } = run(scenario);
    const green = scenario.signalIntervals.find(row => row.state === "green").tick;
    const stopped = id => frames.filter(frame => frame.observation.agents.some(row =>
      row.id === id && Math.hypot(...row.velocity_mps) < 0.1));
    return { scenario, frames, events, green, stopped };
  }

  const open = observe("ramp-open");
  const backed = observe("ramp-spillback");
  assert.deepEqual(backed.scenario.map, open.scenario.map);
  assert.deepEqual(backed.scenario.arrivals, open.scenario.arrivals);
  assert(backed.stopped("ego").some(frame => frame.observation.tick < backed.green));
  assert(backed.stopped("outer-through").some(frame => frame.observation.tick < backed.green));
  assert.equal(open.stopped("ego").length, 0);
  assert.equal(open.stopped("outer-through").length, 0);
  assert.equal(backed.stopped("middle-through").length, 0);
  assert(backed.frames.some(frame => {
    if (frame.observation.tick >= backed.green) return false;
    const lanes = new Set(frame.observation.agents.filter(row => row.id.startsWith("ramp-demand-") &&
      Math.hypot(...row.velocity_mps) < 0.1).map(row => row.lane_id));
    return ["ramp", "deceleration", "outer"].every(lane => lanes.has(lane));
  }));
  const completedAt = (run, id) => run.events.find(row => row.agent_id === id && row.type === "despawn" &&
    row.reason === "route_completed").tick;
  assert.equal(completedAt(backed, "middle-through"), completedAt(open, "middle-through"));
  for (const id of ["ego", "outer-through"]) {
    assert(completedAt(backed, id) > Math.max(backed.green, completedAt(open, id)));
  }
  for (const { events, frames, scenario } of [open, backed]) {
    assert.deepEqual(events.filter(row => row.agent_id === "ego" && row.type === "lane_change_end").map(row => row.target_lane_id),
      ["middle", "outer"]);
    assert(!events.some(row => row.type === "missed_exit" || row.type === "safety_brake"));
    assert.equal(events.filter(row => row.type === "despawn" && row.reason === "route_completed").length, scenario.arrivals.length);
    const audit = createCorridorFootprintAudit({ includeMovements: true });
    for (const frame of frames) audit.step(frame.observation.agents);
    assert.equal(audit.result().overlapping_frames, 0);
  }
});

test("a freeway arrival already past the last usable entry window retains its mainline lane", () => {
  const { frames, events } = run(createFreewayExitScene("late"));
  assert.equal(frames[0].observation.agents[0].lane_id, "inner");
  assert.equal(events.find(row => row.type === "missed_exit").reason, "no_entry_window");
  assert(!events.some(row => row.type === "lane_change_start"));
  assert(events.some(row => row.type === "lane_enter" && row.lane_id === "next"));
});

test("a freeway through driver waits for a safe gap before bypassing an exit queue", () => {
  const open = run(createFreewayExitScene("ramp-bypass"));
  const events = open.events.filter(row => row.agent_id === "outer-through");
  const change = events.find(row => row.type === "lane_change_end");
  const blocked = events.find(row => row.type === "lane_change_blocked");
  const started = events.find(row => row.type === "lane_change_start");
  assert.equal(blocked.reason, "target_leader");
  assert(blocked.gap_m < blocked.required_gap_m);
  assert(started.tick > blocked.tick && change.tick > started.tick);
  assert.equal(change.trigger, "stopped-queue");
  assert.equal(change.target_lane_id, "middle");
  assert.match(change.lead_vehicle_id, /^ramp-demand-/);
  assert(events.some(row => row.type === "despawn" && row.end_lane_id === "next"));
  assert(!open.events.some(row => row.agent_id.startsWith("ramp-demand-") && row.type === "lane_change_start"));
  assert(!open.events.some(row => row.type === "safety_brake"));
  const footprintAudit = createCorridorFootprintAudit({ includeMovements: true, trackLaneChanges: true });
  for (const { observation, events } of open.frames) {
    footprintAudit.step(observation.agents, new Set(events.filter(row => row.type === "lane_change_end").map(row => row.agent_id)));
  }
  const audit = footprintAudit.result();
  assert.equal(audit.overlapping_frames, 0);
  assert.equal(audit.swept_lane_changes.overlapping_intervals, 0);
  assert.equal(audit.swept_lane_changes.inconclusive_intervals, 0);
});

test("freeway queue bypass keeps the original lane if the safe window expires or no queue forms", () => {
  const blocked = createFreewayExitScene("ramp-bypass-blocked");
  const green = structuredClone(blocked);
  green.signalIntervals = [{ ...blocked.signalIntervals.at(-1), tick: 0 }];
  for (const model of [blocked, green]) {
    const { events } = run(model);
    const through = events.filter(row => row.agent_id === "outer-through");
    assert.equal(through.some(row => row.type === "lane_change_blocked" && row.reason === "target_leader"), model === blocked);
    assert(!through.some(row => row.type === "lane_change_start"));
    assert(through.some(row => row.type === "despawn" && row.end_lane_id === "outer-through"));
    assert.equal(events.filter(row => row.type === "despawn" && row.reason === "route_completed").length, model.arrivals.length);
  }
});

test("a freeway exit slows on the deceleration lane and reaches the ramp cap without slowing mainline traffic", () => {
  const scenario = createFreewayExitScene();
  const cap = 50 / 3.6;
  const { frames } = run(scenario);
  const ego = frames.flatMap(frame => frame.observation.agents.filter(row => row.id === "ego"));
  const speed = row => Math.hypot(...row.velocity_mps);
  const outer = ego.filter(row => row.lane_id === "outer");
  const decel = ego.filter(row => row.lane_id === "deceleration");
  const ramp = ego.filter(row => row.lane_id === "ramp");
  assert(outer.length && outer.every(row => Math.abs(speed(row) - 25) < 1e-8));
  assert(decel.length && speed(decel[0]) > 24.9 && speed(decel.at(-1)) <= cap + 0.2);
  assert(ramp.length && ramp.every(row => speed(row) <= cap + 1e-7));
  const through = run(createFreewayExitScene("queued")).frames.flatMap(frame => frame.observation.agents.filter(row => row.id === "ego"));
  assert(through.length && through.filter(row => !row.lane_change).every(row => Math.abs(speed(row) - 25) < 1e-8));
  scenario.map.lanes.find(row => row.id === "ramp").speed_limit_mps = 0;
  assert.throws(() => new CorridorWorld().reset(scenario), /speed limit/i);
});

test("clearing a temporary ramp restriction restores the posted limit without exceeding it", () => {
  const scenario = createFreewayExitScene();
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld();
  world.reset(scenario);
  const cap = 50 / 3.6, temporary = 30 / 3.6;
  const restriction = { id: "temporary", kind: "obstruction", lane_ids: ["ramp"], effect: "restricted", speed_limit_mps: temporary };
  const ramp = [];
  for (let target_tick = 1; target_tick <= 600; target_tick++) {
    const physics = target_tick === 1 ? { road_incidents: [restriction] } : target_tick === 400 ? { cleared_road_incidents: [restriction.id] } : undefined;
    const row = world.step({ target_tick, ...(physics && { physics }) }).observation.agents.find(agent => agent.lane_id === "ramp");
    if (row) ramp.push([target_tick, Math.hypot(...row.velocity_mps)]);
  }
  assert(ramp.some(([tick]) => tick < 400));
  assert(ramp.every(([tick, speed]) => speed <= (tick < 400 ? temporary : cap) + 1e-7));
  assert(ramp.some(([tick, speed]) => tick >= 400 && Math.abs(speed - cap) < 1e-7));
});

function motorcycleScene({ lead = true, follower = false, targetLead = false, crossing, restriction = false } = {}) {
  const scenario = scene();
  scenario.manifest.duration_ticks = 550;
  for (const lane of scenario.map.lanes) lane.allowed_types.push("motorcycle");
  const zone = scenario.map.lane_change_zones[0];
  Object.assign(zone, { allowed_types: ["motorcycle"], trigger: "slower-leader" });
  if (crossing !== undefined) zone.prohibited_crossing = { willingness_probability: crossing, seed: 37 };
  if (restriction) scenario.map.lane_change_restrictions = [temporaryMarking()];
  const request = (id, lane, station, speed, type = "car") => ({ id, start_lane_id: lane, end_lane_id: "out",
    entry_front_s_m: station, tick: 1, type, entry_speed_mps: speed, desired_mps: speed });
  scenario.arrivals = [request("rider", "aux", 32, 8, "motorcycle")];
  if (lead) scenario.arrivals.push(request("slower", "aux", 51, 5));
  if (follower) scenario.arrivals.push(request("fast-follower", "main", 42, 14));
  if (targetLead) scenario.arrivals.push(request("adjacent-slower", "main", 65, 4));
  return scenario;
}

test("a motorcycle changes lanes when it catches a slow leader and has a clear destination-preserving lane", () => {
  const { events, frames } = run(motorcycleScene());
  const transfers = events.filter(event => ["lane_change_start", "lane_change_end"].includes(event.type));
  assert.deepEqual(transfers.map(({ agent_id, type, trigger }) => [agent_id, type, trigger]),
    [["rider", "lane_change_start", "slower-leader"], ["rider", "lane_change_end", "slower-leader"]]);
  assert(events.some(event => event.agent_id === "rider" && event.type === "despawn" && event.reason === "route_completed"));
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true });
  for (const frame of frames) audit.step(frame.observation.agents);
  assert(audit.result().lane_changes.frames_with_active_or_finishing_transfer > 0);
  assert.equal(audit.result().lane_changes.overlapping_frames, 0);
});

test("motorcycle gap seeking requires a slower leader and a better target lane, with a rear-gap check", () => {
  const transfers = events => events.filter(event => event.type === "lane_change_start");
  assert.deepEqual(transfers(run(motorcycleScene({ lead: false })).events), []);
  assert(!run(motorcycleScene({ targetLead: true })).events.some(event => event.type === "lane_change_start" && event.source_s_m < 55));
  const { events } = run(motorcycleScene({ follower: true }));
  const blocked = events.find(event => event.type === "lane_change_blocked" && event.reason === "target_follower");
  assert.equal(blocked?.blocker_id, "fast-follower", JSON.stringify(events.filter(event => event.type.startsWith("lane_change"))));
  assert(transfers(events)[0].decision_tick > blocked.decision_tick);
});

test("MOBIL rejects a discretionary transfer when its incentive threshold exceeds the gain", () => {
  const scenario = motorcycleScene();
  assert(run(scenario).events.some(event => event.type === "lane_change_start"));
  scenario.map.lane_change_zones[0].mobil = { politeness: 0.3, threshold_mps2: 0.2, safe_deceleration_mps2: 3 };
  assert(run(scenario).events.some(event => event.type === "lane_change_start"));
  scenario.map.lane_change_zones[0].mobil.threshold_mps2 = 100;
  assert(!run(scenario).events.some(event => event.type === "lane_change_start"));
  scenario.map.lane_change_zones[0].mobil.politeness = -1;
  assert.throws(() => new CorridorWorld().reset(scenario), /invalid MOBIL/i);
});

test("crossing a prohibited marking is an opt-in rider trait and preserves temporary controls", () => {
  const transfers = events => events.filter(event => ["lane_change_start", "lane_change_end"].includes(event.type));
  assert.deepEqual(transfers(run(motorcycleScene({ crossing: 0 })).events), []);
  const permitted = transfers(run(motorcycleScene({ crossing: 1 })).events);
  assert.deepEqual(permitted.map(event => event.marking_crossing), ["prohibited", "prohibited"]);
  const restricted = run(motorcycleScene({ crossing: 1, restriction: true })).events;
  assert(restricted.some(event => event.type === "lane_change_blocked" && event.reason === "temporary_marking"));
  assert.deepEqual(transfers(restricted), []);
  const scenario = motorcycleScene({ crossing: 1.1 });
  assert.throws(() => new CorridorWorld().reset(scenario), /invalid prohibited crossing/i);
});

test("a car's solid-line willingness is separate from the actual center crossing and completion", () => {
  const scenario = motorcycleScene({ crossing: 1 });
  scenario.arrivals[0].type = "car";
  const [zone] = scenario.map.lane_change_zones;
  zone.allowed_types = ["car"];
  zone.prohibited_crossing.marking_fraction = 0.6;
  const { events, frames } = run(scenario);
  const rider = events.filter(event => event.agent_id === "rider");
  const decision = rider.find(event => event.type === "lane_marking_decision");
  const start = rider.find(event => event.type === "lane_change_start");
  const crossing = rider.find(event => event.type === "lane_marking_crossed");
  const end = rider.find(event => event.type === "lane_change_end");
  assert.equal(decision.decision, "attempt_crossing");
  assert.equal(decision.agent_type, "car");
  assert(decision.tick <= start.tick && start.tick < crossing.tick && crossing.tick < end.tick);
  assert.equal(crossing.marking_fraction, 0.6);
  assert(crossing.step_fraction > 0 && crossing.step_fraction <= 1);
  const y = step => frames[step - 1].observation.agents.find(row => row.id === "rider").position_m[1];
  assert(y(crossing.tick - 1) < 3.5 * 0.6 && y(crossing.tick) >= 3.5 * 0.6);
  assert.equal(rider.filter(event => event.type === "lane_marking_crossed").length, 1);
  zone.prohibited_crossing.willingness_probability = 0;
  const compliant = run(scenario).events.filter(event => event.agent_id === "rider");
  assert.deepEqual(compliant.filter(event => event.type === "lane_marking_decision").map(event => event.decision), ["respect_marking"]);
  assert(!compliant.some(event => event.type === "lane_marking_crossed" || event.type === "lane_change_start"));
  zone.prohibited_crossing.marking_fraction = null;
  assert.throws(() => new CorridorWorld().reset(scenario), /prohibited crossing fraction/i);
  delete zone.prohibited_crossing;
  const legal = run(scenario).events.filter(event => event.agent_id === "rider");
  assert(legal.some(event => event.type === "lane_change_end"));
  assert(!legal.some(event => event.type.startsWith("lane_marking_")));
});

// G27 1b Task 5 (D58, T3 re-expression, Ruling 1b-O). Under the wall one willing driver never crossed (6 crossings for 7 decisions);
// under the moving leader every blocked decision crosses later (7 for 7), so `crossings < decisions` no longer shows the separation of
// marked intent, constrained transfer and actual crossing. The "(g27-1b)" twin shows it directly, from the events: the blocks occur,
// every decision either crosses or has a recorded block, and at least one blocked decision crosses strictly after its decision tick.
// The original is pinned to "pre-g27" through the test-only switch around the synchronous demo run ("off" is the unset switch).
function marking(flag) {
  const saved = process.env.JUNCTION_BEHAVIOUR_LEGACY;
  if (flag === "pre-g27") process.env.JUNCTION_BEHAVIOUR_LEGACY = flag; else delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
  try { return compareMarkingCompliance().cases; } finally {
    if (saved === undefined) delete process.env.JUNCTION_BEHAVIOUR_LEGACY; else process.env.JUNCTION_BEHAVIOUR_LEGACY = saved;
  }
}

test("fixed car and motorcycle demand separates marked intent, constrained transfer and actual crossing (g27-1b)", () => {
  const cases = marking("off");
  const { compliant, mixed, willing, "work-zone": work } = cases;
  for (const result of Object.values(cases)) {
    assert.equal(result.demand_sha256, compliant.demand_sha256);
    assert.equal(result.decisions.length, 7);
    assert.equal(result.completed_ids.length, 15);
    assert.equal(result.footprint_audit.overlapping_frames, 0);
    assert.equal(result.footprint_audit.swept_lane_changes.overlapping_intervals, 0);
  }
  assert.equal(compliant.crossings.length, 0);
  assert.deepEqual([...new Set(mixed.crossings.map(row => row.agent_type))].sort(), ["car", "motorcycle"]);
  assert(willing.blocks.some(row => row.reason === "target_follower" && row.blocker_id === "fast-follower"));
  assert(willing.crossings.length <= willing.decisions.length);
  const crossedAt = new Map(willing.crossings.map(row => [row.agent_id, row.tick]));
  const blocked = new Set(willing.blocks.map(row => row.agent_id));
  for (const decision of willing.decisions) {
    assert(crossedAt.has(decision.agent_id) || blocked.has(decision.agent_id), `${decision.agent_id} neither crosses nor has a recorded block`);
  }
  assert(willing.decisions.some(decision => blocked.has(decision.agent_id) && crossedAt.get(decision.agent_id) > decision.tick),
    "a blocked decision crosses strictly later than its decision tick");
  assert(work.decisions.every(row => row.decision === "attempt_crossing"));
  assert(work.blocks.some(row => row.reason === "temporary_marking"));
  assert.equal(work.crossings.length, 0);
});

test("fixed car and motorcycle demand separates marked intent, constrained transfer and actual crossing", () => {
  const cases = marking("pre-g27");
  const { compliant, mixed, willing, "work-zone": work } = cases;
  for (const result of Object.values(cases)) {
    assert.equal(result.demand_sha256, compliant.demand_sha256);
    assert.equal(result.decisions.length, 7);
    assert.equal(result.completed_ids.length, 15);
    assert.equal(result.footprint_audit.overlapping_frames, 0);
    assert.equal(result.footprint_audit.swept_lane_changes.overlapping_intervals, 0);
  }
  assert.equal(compliant.crossings.length, 0);
  assert.deepEqual([...new Set(mixed.crossings.map(row => row.agent_type))].sort(), ["car", "motorcycle"]);
  assert(willing.crossings.length < willing.decisions.length);
  assert(willing.blocks.some(row => row.reason === "target_follower" && row.blocker_id === "fast-follower"));
  assert(work.decisions.every(row => row.decision === "attempt_crossing"));
  assert(work.blocks.some(row => row.reason === "temporary_marking"));
  assert.equal(work.crossings.length, 0);
});

test("a shared dashed interval can define distinct motorcycle and car behavior", () => {
  const model = motorcycleScene();
  const [bikeZone] = model.map.lane_change_zones;
  model.map.lane_change_zones.push({ ...bikeZone, id: "car-dashed", allowed_types: ["car"], trigger: undefined });
  const transfer = run(model).events.filter(event => event.type === "lane_change_start");
  assert.deepEqual(Object.fromEntries(transfer.map(event => [event.agent_id, event.zone_id])),
    { rider: "dashed", slower: "car-dashed" });
});

test("a closing-speed rule uses the motorcycle's actual speed rather than its desired speed", () => {
  const steady = motorcycleScene();
  steady.arrivals[0].tick = 10;
  steady.arrivals[0].entry_speed_mps = 5;
  assert(run(steady).events.some(event => event.type === "lane_change_start"));
  steady.map.lane_change_zones[0].minimum_closing_speed_mps = 4;
  assert.equal(run(steady).events.find(event => event.type === "lane_change_start"), undefined);
  const closing = motorcycleScene();
  closing.arrivals[0].tick = 10;
  closing.map.lane_change_zones[0].minimum_closing_speed_mps = 2;
  const start = run(closing).events.find(event => event.type === "lane_change_start");
  assert.equal(start?.source_closing_speed_mps, 3);
  closing.map.lane_change_zones[0].minimum_closing_speed_mps = -1;
  assert.throws(() => new CorridorWorld().reset(closing), /closing speed/i);
});

test("a motorcycle waits for a stationary target-lane obstruction to clear before reserving both lanes", () => {
  const model = motorcycleScene();
  model.arrivals[0].tick = 10;
  model.arrivals[0].entry_speed_mps = 5;
  Object.assign(model.arrivals[1], { entry_front_s_m: 43, entry_speed_mps: 1, desired_mps: 1 });
  model.map.lanes.forEach(lane => { lane.width_m = 3.5; });
  model.map.roadside_stops = [{ id: "parked-in-lane", lane_id: "main", s_m: 71, type: "car",
    lateral_offset_m: 0, kind: "obstruction", clear_tick: 20 }];
  const { events } = run(model);
  const blocked = events.find(event => event.type === "lane_change_blocked" && event.reason === "target_progress");
  assert.equal(blocked?.blocker_id, "parked-in-lane");
  const starts = events.filter(event => event.type === "lane_change_start");
  assert.deepEqual(starts.map(event => event.tick), [20]);
  assert.equal(events.filter(event => event.type === "lane_change_end").length, 1);
});

test("a clearance policy defers a committed transfer when a moving source queue leaves too little room", () => {
  const model = motorcycleScene();
  model.arrivals[0].tick = 10;
  const legacy = run(model);
  const start = legacy.events.find(event => event.type === "lane_change_start");
  assert(start);
  model.map.lane_change_zones[0].commitment_policy = "keep-clear-v1";
  const guarded = run(model);
  const wait = guarded.events.find(event => event.type === "lane_change_blocked" && event.reason === "source_clearance");
  assert.equal(wait?.tick, start.tick);
  assert(wait.gap_m > 0 && wait.required_gap_m > 20);
  assert(!guarded.frames[wait.tick - 1].observation.agents.find(agent => agent.id === "rider").lane_change);
});

test("a compact transfer completes with a bounded yaw in a gap that cannot clear the longer transfer", () => {
  const model = motorcycleScene();
  model.arrivals[0].tick = 10;
  model.arrivals[1].entry_front_s_m = 52.5;
  const zone = model.map.lane_change_zones[0];
  zone.commitment_policy = "keep-clear-v1";
  const full = run(model);
  const blocked = full.events.find(event => event.type === "lane_change_blocked" && event.reason === "source_clearance");
  assert(blocked);
  zone.commitment_policy = "compact-keep-clear-v1";
  const compact = run(model);
  const start = compact.events.find(event => event.type === "lane_change_start");
  const done = compact.events.find(event => event.type === "lane_change_end");
  assert.equal(start?.tick, blocked.tick);
  assert(start.transfer_distance_m >= 3.5 * 1.875 / Math.tan(Math.PI / 6));
  assert(start.transfer_distance_m < 20);
  assert(done?.tick > start.tick);
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true });
  for (const frame of compact.frames) {
    const rider = frame.observation.agents.find(agent => agent.id === "rider");
    if (rider?.lane_change) assert(Math.abs(rider.yaw_rad) <= Math.PI / 6 + 1e-9);
    audit.step(frame.observation.agents);
  }
  assert(audit.result().swept_lane_changes.intervals_with_transfer > 0);
  assert.equal(audit.result().swept_lane_changes.overlapping_intervals, 0);
});

test("a lateral speed envelope slows a compact transfer before its steepest segment", () => {
  const model = motorcycleScene();
  Object.assign(model.arrivals[0], { tick: 10, entry_speed_mps: 6, desired_mps: 8 });
  Object.assign(model.arrivals[1], { entry_front_s_m: 53, entry_speed_mps: 4, desired_mps: 4 });
  const zone = model.map.lane_change_zones[0];
  zone.commitment_policy = "compact-keep-clear-v1";
  function measure(runResult) {
    const start = runResult.events.find(event => event.type === "lane_change_start");
    const end = runResult.events.find(event => event.type === "lane_change_end");
    assert(start && end);
    const lateral = runResult.frames.flatMap(({ observation }) => observation.agents
      .filter(actor => actor.id === "rider" && actor.lane_change).map(actor => Math.abs(actor.velocity_mps[1])));
    return { maximum: Math.max(...lateral), duration: end.tick - start.tick };
  }
  const baseline = measure(run(model));
  zone.maximum_lateral_speed_mps = 1.8;
  const paced = measure(run(model));
  assert(baseline.maximum > 2.5 && paced.maximum <= 1.8 + 1e-9);
  assert(paced.duration > baseline.duration);
  zone.maximum_lateral_speed_mps = 0;
  assert.throws(() => new CorridorWorld().reset(model), /maximum lateral speed/i);
});

test("an infeasible entry under low grip leaves the motorcycle centered before the transfer", () => {
  const model = motorcycleScene();
  model.arrivals[0].tick = 10;
  model.arrivals[1].entry_front_s_m = 52.5;
  Object.assign(model.map.lane_change_zones[0], { commitment_policy: "compact-keep-clear-v1", maximum_lateral_speed_mps: 1.2 });
  // Grip falls after admission so the test exercises the transfer decision at speed.
  model.weather = { volumes: [{ id: "low-grip", min_m: [0, -5, -1], max_m: [220, 10, 3],
    tick: 11, until_tick: 551, grip_scale: 0.2 }] };
  const result = run(model);
  const warning = result.events.find(event => event.type === "lane_change_blocked" && event.reason === "lateral_speed_entry");
  assert(warning && warning.speed_mps > warning.max_entry_speed_mps);
  const atDecision = result.frames[warning.tick - 1].observation.agents.find(agent => agent.id === "rider");
  assert.equal(atDecision.lane_change, undefined);
  assert.equal(atDecision.position_m[1], 0);
});

test("an approaching motorcycle can brake in its source lane and then commit to the paced transfer", () => {
  const model = motorcycleScene();
  model.arrivals[0].tick = 10;
  model.arrivals[1].entry_front_s_m = 54;
  const zone = model.map.lane_change_zones[0];
  Object.assign(zone, { commitment_policy: "compact-keep-clear-v1", maximum_lateral_speed_mps: 1.4 });
  const noPacing = run(model);
  const firstBlocked = noPacing.events.find(event => event.reason === "lateral_speed_entry");
  assert(firstBlocked);
  zone.pace_lateral_entry = true;
  const paced = run(model);
  const slowdown = paced.events.find(event => event.reason === "lateral_speed_entry");
  assert.equal(slowdown?.pacing, true);
  assert.equal(slowdown.tick, firstBlocked.tick);
  const located = (result, time) => result.frames[time - 1].observation.agents.find(agent => agent.id === "rider");
  const atPacing = located(paced, slowdown.tick);
  assert(!atPacing.lane_change && atPacing.position_m[1] === 0);
  assert(atPacing.velocity_mps[0] < located(noPacing, slowdown.tick).velocity_mps[0]);
  const start = paced.events.find(event => event.type === "lane_change_start");
  assert(start?.tick > slowdown.tick);
  assert(paced.events.some(event => event.type === "lane_change_end"));
});

test("anticipatory entry braking can start upstream of a narrow transfer window", () => {
  const model = motorcycleScene();
  model.arrivals[0].tick = 10;
  model.arrivals[1].entry_front_s_m = 56;
  const zone = model.map.lane_change_zones[0];
  Object.assign(zone, { source_s_m: [32.5, 57], target_s_m: [52.5, 77], commitment_policy: "compact-keep-clear-v1",
    maximum_lateral_speed_mps: 1.4, pace_lateral_entry: true });
  const { frames, events } = run(model);
  const preview = events.find(event => event.reason === "lateral_speed_entry" && event.source_s_m < zone.source_s_m[0]);
  assert(preview?.pacing);
  assert(preview.preview_source_s_m > zone.source_s_m[0]);
  const rider = frames[preview.tick - 1].observation.agents.find(agent => agent.id === "rider");
  assert.equal(rider.lane_change, undefined);
  assert(rider.velocity_mps[0] < preview.speed_mps);
});

test("a temporary marking blocks the reserved footprint ahead without closing the travel lane", () => {
  const model = scene();
  model.map.lane_change_restrictions = [temporaryMarking({ source_s_m: [100, 125] })];
  const world = new CorridorWorld();
  assert.deepEqual(world.reset(model).active_lane_change_restriction_ids, ["work"]);
  const { frames, events } = run(model);
  const blocked = events.find(event => event.type === "lane_change_blocked" && event.reason === "temporary_marking");
  assert(blocked?.source_s_m < 100);
  assert.deepEqual(blocked.restriction_ids, ["work"]);
  const start = events.find(event => event.type === "lane_change_start");
  assert(start.source_s_m > 125 && start.decision_tick < 500);
  assert.equal(events.filter(event => event.type === "lane_change_end").length, 1);
  assert(events.some(event => event.type === "despawn" && event.reason === "route_completed"));
  assert(frames.every(frame => frame.observation.closed_lane_ids.length === 0));
});

test("the restriction is effective on its start tick and releases only after the last overlapping rule ends", () => {
  const model = scene();
  const expected = run(model).events.find(event => event.type === "lane_change_start").decision_tick;
  model.map.lane_change_restrictions = [temporaryMarking({ id: "west-work", tick: expected, until_tick: expected + 18 }),
    temporaryMarking({ id: "east-work", tick: expected, until_tick: expected + 8 })];
  const { frames, events } = run(model);
  assert.deepEqual(events.filter(event => event.type === "lane_change_blocked").map(({ decision_tick, restriction_ids }) =>
    [decision_tick, restriction_ids]), [[expected, ["east-work", "west-work"]], [expected + 8, ["west-work"]]]);
  const start = events.find(event => event.type === "lane_change_start");
  assert.equal(start.decision_tick, expected + 18);
  const active = at => frames.find(frame => frame.observation.tick === at).observation.active_lane_change_restriction_ids;
  assert.deepEqual(active(expected - 1), []);
  assert.deepEqual(active(expected), ["east-work", "west-work"]);
  assert.deepEqual(active(expected + 8), ["west-work"]);
  assert.deepEqual(active(expected + 18), []);
  assert.deepEqual(events.filter(event => /^lane_change_restriction_/.test(event.type)).map(event => [event.type, event.restriction_id, event.tick]), [
    ["lane_change_restriction_activated", "east-work", expected], ["lane_change_restriction_activated", "west-work", expected],
    ["lane_change_restriction_released", "east-work", expected + 8], ["lane_change_restriction_released", "west-work", expected + 18],
  ]);
});

test("a marking activated during a lane change preserves the committed transfer and its trajectory", () => {
  const model = scene();
  const base = run(model);
  const transfers = events => events.filter(event => event.type === "lane_change_start" || event.type === "lane_change_end");
  const [start, end] = transfers(base.events);
  const activation = start.tick + 5;
  assert(activation < end.tick);
  model.map.lane_change_restrictions = [temporaryMarking({ tick: activation })];
  const monitored = run(model);
  assert.deepEqual(transfers(monitored.events), [start, end]);
  assert.deepEqual(monitored.frames.map(frame => frame.observation.agents), base.frames.map(frame => frame.observation.agents));
  const observation = monitored.frames[activation - 1].observation;
  assert(observation.agents[0].lane_change.progress > 0 && observation.agents[0].lane_change.progress < 1);
  assert.deepEqual(observation.active_lane_change_restriction_ids, ["work"]);
});

test("validates scheduled markings against their directed zone and station interval", () => {
  for (const overrides of [{ zone_id: "missing" }, { source_s_m: [10, 40] }, { source_s_m: [40, 30] },
    { tick: 5, until_tick: 5 }, { source: "" }]) {
    const model = scene();
    model.map.lane_change_restrictions = [temporaryMarking(overrides)];
    assert.throws(() => new CorridorWorld().reset(model), /lane-change restriction/i);
  }
  const model = scene();
  delete model.map.lane_change_zones;
  model.map.lane_change_restrictions = [temporaryMarking()];
  assert.throws(() => new CorridorWorld().reset(model), /lane-change restriction/i);
});

test("the work-zone comparison delays a transfer locally and preserves one already committed", async () => {
  const { compareWorkZoneMarkings } = await import("./corridor-work-zone-demo.mjs");
  const { cases } = compareWorkZoneMarkings();
  const baseline = cases.baseline, partial = cases["partial-marking"], active = cases["mid-transfer"];
  assert.deepEqual(Object.values(cases).map(row => row.completed), [2, 2, 2]);
  assert.deepEqual(baseline.transfers.map(row => row.agent_id), ["inner-car", "outer-car"]);
  assert(partial.blocked_by_marking.some(row => row.agent_id === "inner-car" && row.source_s_m < 15));
  assert(partial.transfers[0].start_s_m > 40);
  assert.deepEqual(partial.transfers[1], baseline.transfers[1]);
  assert.deepEqual(active.transfers, baseline.transfers.slice(0, 1));
  assert(active.blocked_by_marking.some(row => row.agent_id === "outer-car"));
});

function curveScene(sourceRadius = 153.5, targetRadius = 150) {
  const model = scene();
  const [source, target, outlet] = model.map.lanes;
  const chordLength = radius => 2 * radius * Math.sin(0.02);
  const rail = radius => Array.from({ length: 46 }, (_, i) => [radius * Math.cos(i * 0.04), radius * Math.sin(i * 0.04), 0]);
  const sourceDistance = chordLength(sourceRadius);
  const targetDistance = chordLength(targetRadius);
  source.centerline_m = rail(sourceRadius);
  target.centerline_m = rail(targetRadius);
  const extend = points => points.at(-1).map((value, i) => value + 5 * (value - points.at(-2)[i]));
  const exit = extend(target.centerline_m);
  source.centerline_m.push(extend(source.centerline_m), exit);
  target.centerline_m.push(exit);
  outlet.centerline_m = [exit, exit.map((value, i) => value + 2 * (value - rail(targetRadius).at(-1)[i]))];
  delete model.map.merge_zones;
  const stations = Array.from({ length: 33 }, (_, i) => [(i + 3) * sourceDistance, (i + 3) * targetDistance]);
  const zone = model.map.lane_change_zones[0];
  zone.source_s_m = [stations[0][0], stations.at(-1)[0]];
  zone.target_s_m = [stations[0][1], stations.at(-1)[1]];
  zone.station_pairs_m = stations;
  return model;
}

test("bounds compact yaw relative to the source tangent on unequal curved stations", () => {
  const model = curveScene(153.5, 150);
  const row = model.map.lane_change_zones[0];
  for (let i = 1; i < row.station_pairs_m.length - 1; i++) {
    row.station_pairs_m[i][1] += 0.12 * Math.sin(i * Math.PI / 3);
  }
  const geometry = compileLaneChangeGeometry(row, compileRoutes(model.map), [], true);
  assert(geometry.compactRun > 11);
  const zone = { ...geometry, id: row.id, to: row.target_lane_id };
  for (const [origin] of row.station_pairs_m.slice(0, -4)) {
    const change = { zone, origin, distance: geometry.compactRun, route: geometry.target.route, sourceOffset: 0 };
    for (let i = 0; i <= 40; i++) {
      const position = origin + geometry.compactRun * i / 40;
      const sourcePose = poseAt(geometry.source.route, position, 6);
      const transfer = laneChangePose({ laneChange: change, route: geometry.source.route, position, speed: 6 }, sourcePose);
      const yawDelta = transfer.yaw_rad - sourcePose.yaw_rad;
      assert(Math.abs(Math.atan2(Math.sin(yawDelta), Math.cos(yawDelta))) <= Math.PI / 6 + 1e-9);
    }
  }
});

test("remaps unequal arc lengths on a curve while retaining continuous shared poses", () => {
  const model = curveScene();
  const result = run(model);
  const start = result.events.find(event => event.type === "lane_change_start");
  const finish = result.events.find(event => event.type === "lane_change_end");
  assert(start && finish);
  const trace = result.frames.slice(start.tick - 2, finish.tick + 1).map(frame => frame.observation.agents[0]);
  assert(trace.some(row => row.lane_change?.progress > 0.45 && row.lane_change.progress < 0.55 &&
    Math.hypot(...row.position_m) > 151 && Math.hypot(...row.position_m) < 152.5));
  for (let i = 1; i < trace.length; i++) {
    const a = trace[i - 1].position_m;
    const b = trace[i].position_m;
    assert(Math.hypot(...b.map((value, j) => value - a[j])) < 1.1);
  }
  const landed = result.frames[finish.tick - 1].observation.agents[0];
  assert.equal(landed.lane_id, "main");
  assert(Math.abs(landed.s_m - finish.source_s_m * 150 / 153.5) < 1e-6);
  assert.equal(result.events.filter(event => event.type === "despawn").length, 1);
  assert.deepEqual(run(model), result);
});

test("rejects folded lane-change correspondences", () => {
  const model = curveScene();
  model.map.lane_change_zones[0].station_pairs_m[5][1] = model.map.lane_change_zones[0].station_pairs_m[4][1] - 1;
  assert.throws(() => new CorridorWorld().reset(model), /station pairs/);
});

test("an outer target uses the local mapped chainage and keeps motion within cruise", () => {
  const model = curveScene(150, 153.5);
  const zone = model.map.lane_change_zones[0];
  for (let i = 1; i < zone.station_pairs_m.length - 1; i++) {
    zone.station_pairs_m[i][1] += 0.12 * Math.sin(i * Math.PI / 3);
  }
  const { frames, events } = run(model);
  const finish = events.find(event => event.type === "lane_change_end");
  assert(finish);
  const landed = frames[finish.tick - 1].observation.agents[0];
  const after = zone.station_pairs_m.findIndex(pair => pair[0] > finish.source_s_m);
  const [from, to] = zone.station_pairs_m.slice(after - 1, after + 1);
  const share = (finish.source_s_m - from[0]) / (to[0] - from[0]);
  const expectedStation = (1 - share) * from[1] + share * to[1];
  assert.equal(landed.lane_id, "main");
  assert(Math.abs(landed.s_m - expectedStation) <= 1e-6);
  assert(Math.hypot(...landed.velocity_mps) <= model.arrivals[0].desired_mps + 1e-8);
});

test("rejects a target approach that crosses its own transfer interval before joining it", () => {
  const model = scene();
  model.map.lanes[1].centerline_m = [[100, 16, 0], [100, -15, 0], [-20, -15, 0], [-20, 3.5, 0], [260, 3.5, 0]];
  model.map.lane_change_zones[0].target_s_m = [209.5, 389.5];
  assert.throws(() => new CorridorWorld().reset(model), /crosses lane-change interval/);
});

test("moves onto the parallel continuation with a smooth pose and preserves trip identity", () => {
  const model = scene();
  const result = run(model);
  const changes = result.events.filter(event => /^lane_change_(intent|start|end)$/.test(event.type));
  assert.deepEqual(changes.map(event => event.type), ["lane_change_intent", "lane_change_start", "lane_change_end"]);
  const samples = result.frames.slice(changes[1].tick - 1, changes[2].tick).map(frame => frame.observation.agents[0]);
  assert(samples.some(row => row.position_m[1] > 0 && row.position_m[1] < 3.5 && row.velocity_mps[1] > 0));
  assert(samples.every(row => row.id === "merge-car" && row.position_m[0] > 20 && row.position_m[0] < 200));
  assert.equal(samples.at(-1).lane_id, "main");
  assert.equal(samples.at(-1).position_m[1], 3.5);
  assert(Math.abs(samples.at(-1).s_m - samples.at(-1).position_m[0] - 20) < 1e-8);
  assert.equal(result.events.filter(event => event.type === "spawn").length, 1);
  assert.equal(result.events.filter(event => event.type === "despawn").length, 1);
  assert.deepEqual(run(model), result);
});

test("may switch terminal lanes while preserving the same destination cross-section", () => {
  const model = scene();
  const [aux, main, outlet] = model.map.lanes;
  aux.centerline_m.pop();
  main.centerline_m[1][0] = 220;
  outlet.centerline_m = [[220, 0, 0], [360, 0, 0]];
  main.successors = ["out-right"];
  model.map.lanes.push({ ...outlet, id: "out-right", centerline_m: [[220, 3.5, 0], [360, 3.5, 0]] });
  delete model.map.merge_zones;
  model.map.destination_groups = [{ id: "exit-section", lane_ids: ["out", "out-right"] }];
  model.arrivals[0].destination_group_id = "exit-section";
  const armed = run(model);
  assert.equal(armed.frames[0].observation.agents[0].assigned_end_lane_id, "out");
  const change = armed.events.find(event => event.type === "lane_change_end");
  assert(change);
  const shifted = armed.frames[change.tick - 1].observation.agents[0];
  assert.equal(shifted.destination_group_id, "exit-section");
  assert.equal(shifted.preferred_end_lane_id, "out");
  assert.equal(shifted.assigned_end_lane_id, "out-right");
  assert.deepEqual(armed.events.filter(event => event.type === "despawn").map(event =>
    [event.agent_id, event.destination_group_id, event.end_lane_id]), [["merge-car", "exit-section", "out-right"]]);

  const unrelated = '["exit-section","out",[]]';
  aux.successors.push(unrelated);
  model.map.lanes.push({ ...outlet, id: unrelated, centerline_m: [[220, 0, 0], [225, -4, 0], [360, -4, 0]] });
  model.arrivals.push({ id: "unrelated", type: "car", tick: 150, start_lane_id: "aux", end_lane_id: unrelated,
    entry_speed_mps: 10, desired_mps: 10 });
  const mixed = run(model);
  assert(mixed.events.some(event => event.agent_id === "unrelated" && event.type === "lane_enter" && event.lane_id === unrelated));
  assert(!mixed.events.some(event => event.agent_id === "unrelated" && event.type === "lane_change_start"));

  model.arrivals.pop();
  delete model.arrivals[0].destination_group_id;
  const fixed = run(model);
  assert(!fixed.events.some(event => event.type === "lane_change_start"));
  assert(fixed.events.some(event => event.type === "lane_enter" && event.lane_id === "out"));
});

test("uses the new route length when the target chainage starts far upstream", () => {
  const model = scene();
  model.map.lanes[1].centerline_m[0][0] = -500;
  model.map.lane_change_zones[0].target_s_m = [520, 700];
  const { frames, events } = run(model);
  const finish = events.find(event => event.type === "lane_change_end");
  const exit = events.find(event => event.type === "despawn");
  assert(finish && exit && finish.tick < exit.tick);
  const last = frames[exit.tick - 2].observation.agents[0];
  assert.equal(last.lane_id, "out");
  assert(last.position_m[0] >= 359);
});

test("refuses a short target gap and preserves its fallback if the legal window closes", () => {
  const model = scene();
  model.arrivals.push({ ...model.arrivals[0], id: "rear", start_lane_id: "main", entry_front_s_m: 22 });
  const result = run(model);
  assert(result.events.some(event => event.type === "lane_change_blocked" && event.reason === "target_follower"));
  assert(!result.events.some(event => event.type === "lane_change_start"));
  assert.equal(result.events.filter(event => event.type === "despawn").length, 2);
  const audit = createCorridorFootprintAudit();
  for (const { observation } of result.frames) {
    const local = observation.agents.filter(row => row.position_m[0] <= 200);
    audit.step(local);
  }
  assert.equal(audit.result().unique_vehicle_pairs, 0);
});

// G27 1b Task 5 (D58, T3 re-expression, Rulings 1b-N and 1b-Q). The pre-g27 original keeps the wall-rule sequence (a blocked start at
// tick 3, a later start at tick 20). Under "off" the car follows the leader closer and faster (6.56 m/s against 5.70 m/s at tick 20),
// and in this scene the optional transfer never starts: the car completes its route aux -> out (diag B, despawn tick 275 in both
// flags). Two twins: this one asserts the completion on valid lanes with no overlap; the next one, in a scene where the leader opens
// the gap inside the zone (desired 20 m/s instead of 8), asserts the original's lane-change semantics.
function arterialMerge(behaviourLegacy, { fastLeader = false } = {}) {
  const model = scene();
  model.manifest.closed_loop.behaviour_legacy = behaviourLegacy;
  const [zone] = model.map.lane_change_zones;
  // The zone stays inside the straight aligned part of aux (it runs straight to s = 220); the variant only changes the leader.
  zone.source_s_m[1] = 212;
  zone.target_s_m[1] = 232;
  model.arrivals.unshift({ ...model.arrivals[0], id: "leader", end_lane_id: "aux",
    tick: 1, entry_front_s_m: 181, entry_speed_mps: 4, desired_mps: fastLeader ? 20 : 8 });
  Object.assign(model.arrivals[1], { tick: 2, entry_front_s_m: 174, entry_speed_mps: 4, desired_mps: 10 });
  return model;
}

test("keeps intent without reserving both lanes until the source queue leaves room: the route completes (g27-1b)", () => {
  const model = arterialMerge("off");
  model.map.lane_change_zones[0].commitment_policy = "progress-v1";
  const trial = run(model);
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true });
  const lanes = new Set();
  for (const { observation, events } of trial.frames) {
    const finishing = new Set((events ?? []).filter(event => event.type === "lane_change_end").map(event => event.agent_id));
    audit.step(observation.agents, finishing);
    for (const agent of observation.agents) if (agent.id === "merge-car" && agent.lane_id !== undefined) lanes.add(agent.lane_id);
  }
  const events = trial.events;
  // The route is completed on valid lanes, with the optional transfer or without it.
  assert(events.some(event => event.type === "despawn" && event.agent_id === "merge-car"), "merge-car completes its route");
  assert([...lanes].every(lane => ["aux", "main", "out"].includes(lane)), `lanes ${[...lanes]}`);
  assert(lanes.has("out"), "merge-car reaches the destination lane");
  const result = audit.result();
  assert.equal(result.overlapping_frames, 0);
  assert.equal(result.swept_lane_changes.overlapping_intervals, 0);
});

test("keeps intent without reserving both lanes until the source queue leaves room: a fast leader opens the gap (g27-1b)", () => {
  const model = arterialMerge("off", { fastLeader: true });
  const baseline = run(model);
  model.map.lane_change_zones[0].commitment_policy = "progress-v1";
  const trial = run(model);
  const began = events => events.find(event => event.type === "lane_change_start" && event.agent_id === "merge-car");
  const first = began(baseline.events);
  const later = began(trial.events);
  const blocked = trial.events.find(event => event.type === "lane_change_blocked" && event.reason === "source_progress");
  assert(first && blocked && later, JSON.stringify({ first, blocked, later }));
  assert.equal(blocked.tick, first.tick);
  assert(later.tick > first.tick);
  assert(trial.frames.slice(blocked.tick - 1, later.tick - 1).every(frame =>
    !frame.observation.agents.find(agent => agent.id === "merge-car")?.lane_change));
  assert(trial.events.some(event => event.type === "lane_change_end" && event.agent_id === "merge-car"));
});

test("keeps intent without reserving both lanes until the source queue leaves room", () => {
  const model = scene();
  model.manifest.closed_loop.behaviour_legacy = "pre-g27";
  const [zone] = model.map.lane_change_zones;
  zone.source_s_m[1] = 212;
  zone.target_s_m[1] = 232;
  model.arrivals.unshift({ ...model.arrivals[0], id: "leader", end_lane_id: "aux",
    tick: 1, entry_front_s_m: 181, entry_speed_mps: 4, desired_mps: 8 });
  Object.assign(model.arrivals[1], { tick: 2, entry_front_s_m: 174, entry_speed_mps: 4, desired_mps: 10 });
  const legacy = run(model);
  zone.commitment_policy = "progress-v1";
  const trial = run(model);
  const began = events => events.find(event => event.type === "lane_change_start" && event.agent_id === "merge-car");
  const first = began(legacy.events);
  const later = began(trial.events);
  const blocked = trial.events.find(event => event.type === "lane_change_blocked" && event.reason === "source_progress");
  assert(first && blocked && later, JSON.stringify({ first, blocked, later }));
  assert.equal(blocked.tick, first.tick);
  assert(later.tick > first.tick);
  assert(trial.frames.slice(blocked.tick - 1, later.tick - 1).every(frame =>
    !frame.observation.agents.find(agent => agent.id === "merge-car")?.lane_change));
  assert(trial.events.some(event => event.type === "lane_change_end" && event.agent_id === "merge-car"));
});

test("allows a stationary car to initiate when both lanes have room for progress", () => {
  const model = scene();
  model.map.lane_change_zones[0].commitment_policy = "progress-v1";
  Object.assign(model.arrivals[0], { entry_front_s_m: 170.25, entry_speed_mps: 0 });
  const { events } = run(model);
  const start = events.find(event => event.type === "lane_change_start");
  assert.equal(start?.tick, 2);
  assert(events.some(event => event.type === "lane_change_end"));
});

test("a compact car transfer clears a short queue gap without reserving space it cannot traverse", () => {
  const model = scene();
  model.map.lanes.forEach(lane => { lane.width_m = 3.5; });
  Object.assign(model.arrivals[0], { entry_front_s_m: 170.25, entry_speed_mps: 3, desired_mps: 8 });
  model.map.roadside_stops = [{ id: "queue-tail", type: "car", lane_id: "aux", s_m: 190,
    lateral_offset_m: 0, kind: "obstruction" }];
  const [zone] = model.map.lane_change_zones;
  zone.commitment_policy = "keep-clear-v1";
  const normal = run(model);
  assert(normal.events.some(event => event.reason === "source_clearance"));
  assert(!normal.events.some(event => event.type === "lane_change_start"));
  Object.assign(zone, { commitment_policy: "compact-keep-clear-v1", maximum_lateral_speed_mps: 1.5 });
  const compact = run(model);
  const start = compact.events.find(event => event.type === "lane_change_start");
  assert(start && start.transfer_distance_m < 20);
  assert(compact.events.some(event => event.type === "lane_change_end"));
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true });
  for (const { observation } of compact.frames) {
    const car = observation.agents.find(agent => agent.id === "merge-car");
    if (car?.lane_change) assert(Math.abs(car.velocity_mps[1]) <= 1.5 + 1e-7);
    audit.step(observation.agents);
  }
  assert.equal(audit.result().swept_lane_changes.overlapping_intervals, 0);
  assert.equal(audit.result().swept_lane_changes.inconclusive_intervals, 0);
  model.map.roadside_stops[0].s_m = 179;
  assert(!run(model).events.some(event => event.type === "lane_change_start"));
});

test("requires forward room even when a stationary target gap passes the original check", () => {
  const model = scene();
  Object.assign(model.arrivals[0], { entry_front_s_m: 170.25, entry_speed_mps: 0 });
  model.arrivals.push({ ...model.arrivals[0], id: "target-leader", start_lane_id: "main", entry_front_s_m: 197.25 });
  const legacy = run(model);
  model.map.lane_change_zones[0].commitment_policy = "progress-v1";
  const guarded = run(model);
  assert(legacy.events.some(event => event.type === "lane_change_start" && event.tick === 2));
  const blocked = guarded.events.find(event => event.type === "lane_change_blocked" && event.reason === "target_progress");
  assert.equal(blocked?.tick, 2);
  assert(blocked.gap_m > 0 && blocked.gap_m < blocked.required_gap_m);
  assert(!guarded.frames[1].observation.agents.find(agent => agent.id === "merge-car").lane_change);
});

test("rejects unequal chainage and shoulders with uncertain markings", () => {
  const model = scene();
  const zone = model.map.lane_change_zones[0];
  zone.target_s_m[1]++;
  assert.throws(() => new CorridorWorld().reset(model), /aligned/);
  zone.target_s_m[1]--;
  delete zone.source;
  assert.throws(() => new CorridorWorld().reset(model), /provenance/);
});

test("brakes for a blocked target exit while still changing lanes", () => {
  const model = scene();
  const [aux, main] = model.map.lanes;
  main.centerline_m[1][0] = 205;
  main.successors = ["blocked-exit"];
  model.map.lanes.push({ ...main, id: "blocked-exit", centerline_m: [[205, 3.5, 0], [260, 3.5, 0]], successors: ["out"] });
  model.map.merge_zones[0].approach_lane_ids = [aux.id, "blocked-exit"];
  Object.assign(model.arrivals[0], { entry_front_s_m: 137, entry_speed_mps: 18, desired_mps: 18 });
  model.closures = [{ lane_id: "blocked-exit", tick: 0, until_tick: 150 }];

  const { frames, events } = run(model);
  const start = events.find(event => event.type === "lane_change_start");
  const finish = events.find(event => event.type === "lane_change_end");
  assert(start && finish && finish.tick < 150);
  assert(frames.slice(start.tick, finish.tick - 1).some(row => row.applied_actions["merge-car"].acceleration_mps2 < 0));
  assert(!events.some(event => event.type === "safety_brake"));
  assert(events.find(event => event.type === "lane_enter" && event.lane_id === "blocked-exit").decision_tick >= 150);
});

test("rejects an at-grade road across the transfer but allows a vertically separated deck", () => {
  const model = scene();
  const crossing = { id: "other", centerline_m: [[100, -30, 0], [100, 30, 0]], successors: [], allowed_types: ["car"] };
  model.map.lanes.push(crossing);
  assert.throws(() => new CorridorWorld().reset(model), /crosses lane-change interval/);
  crossing.centerline_m.forEach(point => { point[2] = 6; });
  assert(run(model).events.some(event => event.type === "lane_change_end"));
});

test("opposite permissions do not immediately return a car across the same boundary", () => {
  const model = scene();
  const outward = model.map.lane_change_zones[0];
  model.map.lane_change_zones.push({ ...outward, id: "return", source_lane_id: "main", target_lane_id: "aux",
    source_s_m: outward.target_s_m, target_s_m: outward.source_s_m });
  assert.deepEqual(run(model).events.filter(event => event.type === "lane_change_start").map(event => event.zone_id), ["dashed"]);
});

test("uses the first reachable window regardless of input order", () => {
  const model = scene();
  const [early] = model.map.lane_change_zones;
  model.map.lane_change_zones.unshift({ ...early, id: "later", source_s_m: [110, 200], target_s_m: [130, 220] });
  early.source_s_m = [20, 110];
  early.target_s_m = [40, 130];
  assert.equal(run(model).events.find(event => event.type === "lane_change_start").zone_id, early.id);
});

test("simultaneous lane changes cannot claim the same target space", () => {
  const model = scene();
  const outer = { ...model.map.lanes[0], id: "outer", centerline_m: [[0, 7, 0], [220, 7, 0], [260, 3.5, 0]] };
  model.map.lanes.push(outer);
  model.map.merge_zones[0].approach_lane_ids.push(outer.id);
  model.map.lane_change_zones.push({ ...model.map.lane_change_zones[0], id: "other-side", source_lane_id: outer.id });
  model.arrivals.push({ ...model.arrivals[0], id: "outer-car", start_lane_id: outer.id });
  const { events } = run(model);
  const start = events.find(event => event.type === "lane_change_start");
  assert.equal(start.agent_id, "merge-car");
  assert(events.some(event => event.type === "lane_change_blocked" && event.agent_id === "outer-car" &&
    event.blocker_id === "merge-car" && event.tick === start.tick));
  assert.equal(events.filter(event => event.type === "lane_change_start").length, 1);
});

test("flow migration explicitly rejects a world with lane-change reservations", () => {
  const model = scene();
  model.manifest.closed_loop.external_flow = true;
  model.arrivals = [];
  const world = new CorridorWorld();
  world.reset(model);
  assert.throws(() => world.checkpointExactFlow(), /does not support exact flow checkpoints/);
});

function roadsidePlanner(trigger = "roadside-stop", gapPolicy) {
  const { map } = scene();
  map.lane_change_zones[0].trigger = trigger;
  if (gapPolicy !== undefined) map.lane_change_zones[0].gap_policy = gapPolicy;
  const buildRoute = compileRoutes(map);
  const { plan } = compileLaneChanges(map, buildRoute, createLaneNetwork(map), new Map(), { legacy: true });
  const route = buildRoute(["aux", "out"]);
  const agent = { id: "avoiding", type: "car", route, destination: "out", position: 120, speed: 8, cruise: 8,
    profile: { length: 4.5, width: 1.85, braking: 4, gap: 1.7 } };
  const target = buildRoute(["main", "out"]).parts[0].segment;
  return {
    step(sourceRows, targetRows = [], actor = agent) {
      const events = [];
      const occupied = new Map([[route.parts[0].segment, sourceRows], [target, targetRows]]);
      const next = plan(actor, { dt: 0.1, tick: 100, occupied, traffic: { closed: new Set() } },
        { gripAt: () => 1, controlRoom: () => Infinity, progressRoom: () => Infinity }, events);
      return { next, events };
    },
  };
}

test("relative braking accepts a moving gap and rejects a stopped leader or faster follower", () => {
  const source = [{ id: "obstruction", from: 170, until: 174.5, roadside_stop: true }];
  const leader = { id: "leader", from: 156, until: 160.5, speed_mps: 8, braking_mps2: 4, gap_m: 1.7 };
  const follower = { ...leader, id: "follower", from: 119, until: 123.5 };
  const legacy = roadsidePlanner();
  const relative = roadsidePlanner("roadside-stop", "relative-braking-v1");
  assert.equal(legacy.step(source, [leader, follower]).events.at(-1).reason, "target_leader");
  assert(relative.step(source, [leader, follower]).next.laneChange);
  assert.equal(relative.step(source, [{ ...leader, speed_mps: 0 }, follower]).events.at(-1).reason, "target_leader");
  assert.equal(relative.step(source, [leader, { ...follower, speed_mps: 14 }]).events.at(-1).reason, "target_follower");
  const closing = relative.step(source, [{ ...leader, from: 149, until: 153.5, speed_mps: 5, braking_mps2: 1 }]).events.at(-1);
  assert.equal(closing.reason, "target_leader");
  assert(Math.abs(closing.required_gap_m - (1.7 + 37 / 6)) < 1e-9);
  assert.throws(() => roadsidePlanner("roadside-stop", "unknown"), /lane-change gap policy/);
});

test("relative braking completes a compact transfer within a moving platoon", () => {
  const model = scene();
  model.map.lanes.forEach(lane => { lane.width_m = 3.5; });
  const [zone] = model.map.lane_change_zones;
  zone.commitment_policy = "compact-keep-clear-v1";
  const [ego] = model.arrivals;
  Object.assign(ego, { entry_front_s_m: 122.25, entry_speed_mps: 12, desired_mps: 12 });
  model.arrivals.push({ ...ego, id: "front", start_lane_id: "main", entry_front_s_m: 174 },
    { ...ego, id: "rear", start_lane_id: "main", entry_front_s_m: 110 });
  const absolute = run(model);
  assert(absolute.events.some(event => event.tick === 2 && event.reason === "target_leader"));
  zone.gap_policy = "relative-braking-v1";
  const relative = run(model);
  assert(relative.events.some(event => event.tick === 2 && event.type === "lane_change_start"));
  assert(relative.events.some(event => event.type === "lane_change_end" && event.agent_id === ego.id));
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true });
  for (const { observation } of relative.frames) audit.step(observation.agents);
  assert.equal(audit.result().swept_lane_changes.overlapping_intervals, 0);
  assert.equal(audit.result().swept_lane_changes.inconclusive_intervals, 0);
});

test("roadside-stop lane change requires a marked physical obstruction ahead in the permitted zone", () => {
  const planner = roadsidePlanner();
  const { next, events } = planner.step([
    { id: "behind", from: 90, until: 94.5, roadside_stop: true },
    { id: "ordinary-leader", from: 160, until: 164.5 },
    { id: "past-zone", from: 205, until: 209.5, roadside_stop: true },
  ]);
  assert.equal(next.laneChange, undefined);
  assert.equal(next.laneChangeIntent, undefined);
  assert.deepEqual(events, []);
  assert.throws(() => roadsidePlanner("unknown"), /lane-change trigger/);
});

test("roadside-stop lane change identifies the nearest obstruction while waiting for a target follower", () => {
  const planner = roadsidePlanner();
  const source = [{ id: "far", from: 185, until: 189.5, roadside_stop: true },
    { id: "parked", from: 160, until: 164.5, roadside_stop: true }];
  const follower = { id: "following", from: 131, until: 135.5, speed_mps: 8, braking_mps2: 4, gap_m: 1.7 };
  const waiting = planner.step(source, [follower]);
  assert.equal(waiting.next.laneChange, undefined);
  assert.deepEqual(waiting.events.map(event => event.type), ["lane_change_intent", "lane_change_blocked"]);
  assert(waiting.events.every(event => event.trigger === "roadside-stop" && event.obstruction_id === "parked"));
  assert.equal(waiting.events[1].blocker_id, "following");
  assert.equal(waiting.events[1].reason, "target_follower");
  assert.deepEqual(planner.step(source, [follower], waiting.next).events, []);
  const released = planner.step(source, [], waiting.next);
  assert.equal(released.events[0].type, "lane_change_start");
  assert.equal(released.events[0].obstruction_id, "parked");
  const endEvents = [];
  finishLaneChange({ ...released.next, position: 150 }, 110, endEvents);
  assert.equal(endEvents[0].type, "lane_change_end");
  assert.equal(endEvents[0].obstruction_id, "parked");
  assert.equal(endEvents[0].trigger, "roadside-stop");
  assert.equal(planner.step([], [], waiting.next).next.laneChangeIntent, undefined);
});

test("roadside-stop lane change reserves the full transfer distance and gap before the stopped vehicle", () => {
  const { next, events } = roadsidePlanner().step([{ id: "parked", from: 152, until: 156.5, roadside_stop: true }]);
  assert.equal(next.laneChange, undefined);
  const blocked = events.find(event => event.type === "lane_change_blocked");
  assert.equal(blocked?.reason, "source_obstruction");
  assert.equal(blocked.obstruction_id, "parked");
  assert(blocked.gap_m < blocked.required_gap_m);
});
