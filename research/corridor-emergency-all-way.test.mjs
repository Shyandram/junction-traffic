import assert from "node:assert/strict";
import test from "node:test";

import { createEmergencyDemoReplay } from "./corridor-emergency-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";

const CAR_HALF_M = corridorVehicleFootprint("car").length_m / 2;

function fixture(priority) {
  const replay = createEmergencyDemoReplay("all-way-ordinary");
  if (priority !== undefined) replay.scenario.emergency_response.unsignalized_all_way_stop_priority = priority;
  return replay;
}

function run({ scenario, actions }) {
  const audit = createCorridorFootprintAudit({ includeCrosswalks: true, includeMovements: true, includeSameSection: true,
    sweptActor: () => true });
  const world = new CorridorWorld();
  const events = [], frames = [world.reset(scenario)];
  for (const action of actions) {
    const step = world.step(action);
    events.push(...step.events);
    frames.push(step.observation);
    audit.step(step.observation.agents);
  }
  return { events, frames, passes: events.filter(event => event.type === "stop_sign_pass"), audit: audit.result() };
}

test("an enabled all-way STOP gives the active responder priority among eligible heads after bodies and walkers clear", () => {
  const ordinary = run(fixture());
  const priority = run(fixture(true));
  assert.deepEqual(ordinary.passes.map(row => row.agent_id), ["committed", "waiting", "medic"]);
  assert.deepEqual(priority.passes.map(row => row.agent_id), ["committed", "medic", "waiting"]);
  const [committed, medic, waiting] = priority.passes;
  assert.equal(medic.entry_source, "emergency_priority");
  assert.equal(medic.all_way_stop_id, "intersection-stop");
  assert.equal(committed.entry_source, undefined);
  assert.equal(waiting.entry_source, undefined);
  const stops = priority.events.filter(event => event.type === "stop_sign_full_stop");
  const medicStop = stops.find(row => row.agent_id === "medic");
  assert.equal(medicStop.stopped_ticks, 4);
  assert(stops.find(row => row.agent_id === "waiting").tick < medicStop.tick);
  assert(committed.tick < medicStop.tick && medicStop.tick < medic.tick);
  const clearance = priority.frames.find(({ agents }) => agents.some(actor => actor.id === "committed" &&
    actor.lane_id === "south:out" && actor.s_m >= actor.length_m / 2));
  assert(medicStop.tick < clearance.tick && clearance.tick < medic.tick);
  const walkerClear = priority.events.find(row => row.type === "despawn" && row.agent_id === "walker");
  assert(clearance.tick < walkerClear.tick && walkerClear.tick <= medic.tick);
  for (const result of [ordinary, priority]) {
    assert(result.frames.every(frame => Object.keys(frame.signals).length === 0));
    assert(!result.events.some(row => row.type === "signal_pass"));
    assert.equal(result.audit.overlapping_frames, 0);
    assert.equal(result.audit.swept_actors.overlapping_intervals, 0);
    assert.equal(result.audit.swept_actors.inconclusive_intervals, 0);
    assert.equal(result.events.filter(row => row.type === "despawn" && row.reason === "boundary_transfer").length, 3);
    assert(result.events.some(row => row.type === "despawn" && row.reason === "crosswalk_cleared"));
  }
});

test("with no walker present, the responder waits while the committed vehicle's tail remains in the junction", () => {
  const config = fixture(true);
  delete config.scenario.map.crosswalks;
  delete config.scenario.pedestrians;
  const { frames, passes } = run(config);
  assert.deepEqual(passes.map(row => row.agent_id), ["committed", "medic", "waiting"]);
  const clearance = frames.find(({ agents }) => agents.some(actor => actor.id === "committed" &&
    actor.lane_id === "south:out" && actor.s_m >= actor.length_m / 2));
  assert.equal(passes[1].tick, clearance.tick + 1);
});

test("both warnings must remain on and the all-way priority option must be explicitly enabled", () => {
  const baseline = run(fixture()).passes;
  assert.deepEqual(run(fixture(false)).passes, baseline);
  for (const missing of ["siren", "lights"]) {
    const config = fixture(true);
    config.actions[21].emergency_signals[0][missing] = false;
    assert.deepEqual(run(config).passes, baseline);
  }
  const canceled = fixture(true);
  canceled.actions[30].emergency_signals = [{ agent_id: "medic", active: false, lights: false, siren: false }];
  assert.deepEqual(run(canceled).passes, baseline);
});

test("eligible responders in the same group keep the usual completed-stop order", () => {
  const config = fixture(true);
  const earlier = config.actions[14];
  earlier.arrivals[0].response_role = "fire_engine";
  earlier.emergency_signals = [{ agent_id: "waiting", active: true, lights: true, siren: true }];
  const { passes } = run(config);
  assert.deepEqual(passes.map(row => row.agent_id), ["committed", "waiting", "medic"]);
  assert.deepEqual(passes.slice(1).map(row => row.entry_source), ["emergency_priority", "emergency_priority"]);
});

test("a responder without receiving space leaves the other STOP approach eligible", () => {
  const config = fixture(true);
  config.scenario.map.roadside_stops = [{ id: "blocked-exit", kind: "obstruction", type: "car", lane_id: "west:out",
    s_m: 4, lateral_offset_m: 0, clear_tick: 140 }];
  const { passes } = run(config);
  assert.deepEqual(passes.map(row => row.agent_id), ["committed", "waiting", "medic"]);
  assert(passes[1].tick < 140 && passes[2].tick >= 140);
});

test("an occupied geometric conflict leaves the responder waiting and another STOP approach eligible", () => {
  const config = fixture(true);
  const { map } = config.scenario;
  delete config.scenario.pedestrians;
  delete map.crosswalks;
  map.lanes.push({ id: "crossing-path", centerline_m: [[-4.75, -15, 0], [-4.75, 15, 0]],
    allowed_types: ["car"], successors: [] });
  map.path_conflicts = [{ id: "west-geometric-conflict", paths: [
    // From the centre of a car stopped at the west stop line (front at s = 44) through the junction.
    [{ lane_id: "west:in", start_s_m: 44 - CAR_HALF_M, end_s_m: 44 }, { movement_id: "west:through", start_s_m: 0, end_s_m: 6 }],
    [{ lane_id: "crossing-path", start_s_m: 8, end_s_m: 18 }],
  ] }];
  config.actions[25].arrivals = [{ id: "path-owner", type: "car", start_lane_id: "crossing-path", end_lane_id: "crossing-path",
    entry_front_s_m: 10 + CAR_HALF_M, desired_mps: 1, entry_speed_mps: 1 }]; // centre at s = 10 inside the 8–18 path
  const { frames, passes, audit } = run(config);
  const pathClear = frames.find(({ agents }) => agents.some(actor => actor.id === "path-owner" && actor.s_m >= 18));
  assert.deepEqual(passes.map(row => row.agent_id), ["committed", "waiting", "medic"]);
  assert(passes[1].tick < pathClear.tick && pathClear.tick < passes[2].tick);
  assert.equal(audit.overlapping_frames, 0);
  assert.equal(audit.swept_actors.overlapping_intervals, 0);
});

test("the all-way priority setting is a boolean", () => {
  const { scenario } = fixture("true");
  assert.throws(() => new CorridorWorld().reset(scenario), /unsignalized_all_way_stop_priority/);
});
