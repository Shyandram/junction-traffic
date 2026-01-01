import assert from "node:assert/strict";
import test from "node:test";

import { compareLocalRoadIncidents, compareRoadIncidents, createRoadIncidentScene as roadIncidentScene } from "./corridor-road-incident-demo.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const failure = { id: "span-loss", kind: "bridge_failure", lane_ids: ["span"] };

const request = (id, start, end = start, front = CAR_LENGTH_M, speed = 8) =>
  ({ id, type: "car", start_lane_id: start, end_lane_id: end, desired_mps: 8, entry_front_s_m: front, entry_speed_mps: speed });

test("the occupied-span replay holds the exposed vehicle and resumes it after clearance", () => {
  const result = compareRoadIncidents().find(row => row.variant === "occupied");
  assert.equal(result.completed, 12);
  assert.equal(result.lower_delay_s, 0);
  assert.deepEqual(result.first_hold, { agent_id: "upper-0", tick: 66 });
  assert.equal(result.first_held_vehicle_resumed_tick, 140);
  assert(result.detoured > 0);
});

test("an incident closes only its declared deck before the target step, reroutes upstream and reopens on clearance", () => {
  const world = new CorridorWorld();
  world.reset(roadIncidentScene());
  world.step({ target_tick: 1, arrivals: [request("upper", "ramp", "exit"), request("lower", "ground")] });
  const closed = world.step({ target_tick: 2, physics: { road_incidents: [failure] } });
  assert.deepEqual(closed.observation.closed_lane_ids, ["span"]);
  assert.deepEqual(closed.observation.road_incidents, [failure]);
  assert(closed.events.some(row => row.type === "route_changed" && row.agent_id === "upper" && row.next_lane_id === "bypass"));
  assert(closed.events.some(row => row.type === "lane_closed" && row.lane_id === "span"));
  assert.equal(closed.applied_actions.lower.speed_mps, 8);
  const cleared = world.step({ target_tick: 3, physics: { cleared_road_incidents: [failure.id] } });
  assert.deepEqual(cleared.observation.closed_lane_ids, []);
  assert(cleared.events.some(row => row.type === "lane_reopened" && row.lane_id === "span"));
  assert(!cleared.observation.road_incidents);
});

// T2 (G27 1b Task 7C): the approach car (8 m/s, admitted 0.01 m before the ramp's end) cannot stop when the failure closes the span next tick. pre-g27
// clamps it at the closed gate; "off" brakes it at capability, one exogenous road_incident_overrun (a closure region: physical), and the C-58 exposure of
// the car follows on the next tick (Ruling 1b-AA). 7D adds the exposure collision of the stranded car (1b-AA), the exact new value of this twin.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`failure holds a vehicle already on its lane and bars late approach or boundary transfer before clearance${suffix}`, () => {
  const world = new CorridorWorld();
  const scene = roadIncidentScene(false);
  scene.manifest.closed_loop.behaviour_legacy = legacy;
  world.reset(scene);
  const start = world.step({ target_tick: 1, arrivals: [request("stranded", "span", "span", 40),
    request("approach", "ramp", "exit", 39.99)] });
  const closed = world.step({ target_tick: 2, physics: { road_incidents: [failure] } });
  const stranded = closed.observation.agents.find(row => row.id === "stranded");
  assert.equal(stranded.wait_reason, "road_failure");
  assert.deepEqual(stranded.position_m, start.observation.agents.find(row => row.id === "stranded").position_m);
  assert.deepEqual(stranded.velocity_mps, [0, 0, 0]);
  assert.deepEqual(closed.boundary.exited, []);
  assert(closed.events.some(row => row.type === "road_incident_exposure" && row.agent_id === "stranded" && row.incident_ids[0] === failure.id));
  assert.equal(closed.observation.agents.find(row => row.id === "approach").lane_id, "ramp");
  const held = world.step({ target_tick: 3, arrivals: [request("new", "span")] });
  assert.deepEqual(held.boundary.requested, [{ id: "new", status: "queued" }]);
  if (legacy === "pre-g27") assert(!held.events.some(row => row.type === "road_incident_exposure"));
  else {
    const overruns = closed.events.filter(row => row.type === "road_incident_overrun" || row.type === "closure_overrun");
    // 7D (Ruling 1b-AA): the stranded car's exposure is one exogenous collision with the incident body; the approach car's own overrun episode of the
    // same incident covers its exposure on the next tick, so it gets no second event
    assert.deepEqual(overruns.map(row => [row.agent_id, row.onset, row.counts_as_collision]), [["stranded", "exogenous", true], ["approach", "exogenous", true]]);
    assert.deepEqual(overruns.map(row => [row.type, row.other_id]), [["road_incident_overrun", failure.id], ["road_incident_overrun", failure.id]]);
    assert(!closed.events.some(row => row.type === "safety_brake"));
    assert.deepEqual(held.events.filter(row => row.type === "road_incident_exposure").map(row => row.agent_id), ["approach"],
      "the overrunning car is exposed to the incident once (C-58)");
    assert(!held.events.some(row => row.type === "road_incident_overrun" || row.type === "closure_overrun"), "one collision event per exposure");
  }
  const reopened = world.step({ target_tick: 4, physics: { cleared_road_incidents: [failure.id] } });
  assert(reopened.boundary.exited.some(row => row.id === "stranded"));
});

test("invalid closure commands are atomic and one cleared incident cannot lift a different closure", () => {
  const world = new CorridorWorld();
  const scenario = roadIncidentScene();
  scenario.closures = [{ lane_id: "span", tick: 2, until_tick: 5 }];
  world.reset(scenario);
  const arrival = request("car", "ramp", "exit");
  assert.throws(() => world.step({ target_tick: 1, arrivals: [arrival], physics: {
    road_incidents: [failure, { ...failure, id: "bad", lane_ids: ["absent"] }],
  } }), /road incident/i);
  const replacement = { ...failure, id: "debris", kind: "obstruction" };
  const entered = world.step({ target_tick: 1, arrivals: [arrival], physics: { road_incidents: [failure, replacement] } });
  assert.deepEqual(entered.boundary.entered, ["car"]);
  assert.deepEqual(entered.observation.closed_lane_ids, ["span"]);
  for (const [tick, id] of [[2, failure.id], [3, replacement.id]]) {
    const frame = world.step({ target_tick: tick, physics: { cleared_road_incidents: [id] } });
    assert.deepEqual(frame.observation.closed_lane_ids, ["span"]);
    assert(!frame.events.some(row => row.type === "lane_reopened"));
  }
  world.step({ target_tick: 4 });
  const reopened = world.step({ target_tick: 5 });
  assert(reopened.events.some(row => row.type === "lane_reopened" && row.lane_id === "span"));
});

test("a bounded closure holds overlapping bodies and leaves downstream traffic on the same lane mobile", () => {
  const world = new CorridorWorld();
  world.reset(roadIncidentScene(false));
  world.step({ target_tick: 1, arrivals: [request("downstream", "span", "exit", 36), request("lower", "ground")] });
  world.step({ target_tick: 2, arrivals: [request("exposed", "span", "exit", 22)] });
  const before = world.step({ target_tick: 3, arrivals: [request("upstream", "span", "exit", 6)] });
  const slide = { id: "rockfall", kind: "rockfall", lane_ids: ["span"], lane_ranges: [{ lane_id: "span", from_s_m: 18, to_s_m: 27 }] };
  const second = { ...slide, id: "other-debris" };
  const closed = world.step({ target_tick: 4, physics: { road_incidents: [slide, second] } });
  assert.deepEqual(closed.observation.closed_lane_ids, []);
  const exposed = closed.observation.agents.find(row => row.id === "exposed");
  assert.deepEqual(exposed.position_m, before.observation.agents.find(row => row.id === "exposed").position_m);
  assert.deepEqual(exposed.road_incident_ids, ["rockfall", "other-debris"]);
  assert.equal(closed.applied_actions.exposed.reason, "road_failure_hold");
  assert.equal(closed.applied_actions.downstream.speed_mps, 8);
  assert.equal(closed.applied_actions.lower.speed_mps, 8);
  assert.deepEqual(closed.events.find(row => row.type === "road_incident_applied").lane_ranges, slide.lane_ranges);
  const blocked = world.step({ target_tick: 5, arrivals: [request("new-in-gap", "span", "exit", 26)],
    physics: { cleared_road_incidents: [slide.id] } });
  assert.deepEqual(blocked.boundary.requested, [{ id: "new-in-gap", status: "queued" }]);
  assert.deepEqual(blocked.observation.agents.find(row => row.id === "exposed").road_incident_ids, ["other-debris"]);
  for (let tick = 6; tick <= 62; tick++) {
    const { observation } = world.step({ target_tick: tick });
    const approach = observation.agents.find(row => row.id === "upstream");
    assert(approach.s_m + approach.length_m / 2 < 18);
  }
  const released = world.step({ target_tick: 63, physics: { cleared_road_incidents: [second.id] } });
  assert(released.applied_actions.exposed.speed_mps > 0);
  assert.deepEqual(released.events.find(row => row.type === "road_incident_cleared").lane_ranges, slide.lane_ranges);
});

test("a bounded speed cap protects the affected interval until the rear clears it", () => {
  const world = new CorridorWorld();
  const scenario = roadIncidentScene(false);
  scenario.map.lanes.find(row => row.id === "span").speed_limit_mps = 6;
  world.reset(scenario);
  const interval = { lane_id: "span", from_s_m: 12, to_s_m: 20 };
  const report = { id: "damage", kind: "surface_failure", lane_ids: ["span"], lane_ranges: [interval],
    effect: "restricted", speed_limit_mps: 2 };
  const overlap = { ...report, id: "shoulder-debris", speed_limit_mps: 3,
    lane_ranges: [{ lane_id: "span", from_s_m: 18, to_s_m: 28 }] };
  world.step({ target_tick: 1, arrivals: [request("upper", "ramp", "exit", 25), request("lower", "ground")],
    physics: { road_incidents: [report, overlap] } });
  let limited = 0, spedUp = false, returnedToPosted = false;
  for (let tick = 2; tick <= 350; tick++) {
    const { observation } = world.step({ target_tick: tick });
    const actor = observation.agents.find(row => row.id === "upper");
    if (actor?.lane_id !== "span") continue;
    const front = actor.s_m + actor.length_m / 2, rear = actor.s_m - actor.length_m / 2;
    assert(actor.velocity_mps[0] <= 6 + 1e-8);
    if (front > interval.from_s_m && rear < interval.to_s_m) {
      assert(actor.velocity_mps[0] <= 2 + 1e-8);
      limited++;
    }
    if (rear > interval.to_s_m && rear < 28) {
      assert(actor.velocity_mps[0] <= 3 + 1e-8);
      spedUp ||= actor.velocity_mps[0] > 2.5;
    }
    if (rear > 28 && actor.velocity_mps[0] > 4) returnedToPosted = true;
  }
  assert(limited > 40 && spedUp && returnedToPosted);
});

test("the local rockfall comparison isolates delay of traffic already downstream", () => {
  const { baseline, local, whole } = compareLocalRoadIncidents();
  assert.deepEqual(baseline.lower_exits, local.lower_exits);
  assert.deepEqual(local.lower_exits, whole.lower_exits);
  assert.equal(local.downstream_exit_tick, baseline.downstream_exit_tick);
  assert(whole.downstream_exit_tick > local.downstream_exit_tick);
  assert.deepEqual(local.held_vehicle_ids, ["exposed"]);
  assert(whole.held_vehicle_ids.includes("downstream"));
});

test("invalid chainage is rejected atomically and a full explicit range closes the lane", () => {
  const world = new CorridorWorld();
  world.reset(roadIncidentScene());
  const range = { lane_id: "span", from_s_m: 0, to_s_m: 40 };
  for (const lane_ranges of [[], [range, range], [{ ...range, lane_id: "ground" }], [{ ...range, to_s_m: 40.01 }],
    [{ ...range, from_s_m: 30, to_s_m: 20 }]]) {
    assert.throws(() => world.step({ target_tick: 1, physics: { road_incidents: [{ ...failure, lane_ranges }] } }), /road incident.*range/i);
  }
  const frame = world.step({ target_tick: 1, physics: { road_incidents: [{ ...failure, lane_ranges: [range] }] } });
  assert.deepEqual(frame.observation.closed_lane_ids, ["span"]);
});

test("an evolving slope event can be reported, slow only the affected lane, then close and release it", () => {
  const world = new CorridorWorld();
  world.reset(roadIncidentScene());
  const slope = { id: "slope-1", kind: "slope_movement", lane_ids: ["span"], effect: "reported",
    measurements: { slope_displacement_m: 0.04, remaining_width_m: 3.5 } };
  const arrivals = [request("upper", "ramp", "exit", 25), request("below", "ground")];
  world.step({ target_tick: 1, arrivals });
  const report = world.step({ target_tick: 2, physics: { road_incidents: [slope] } });
  assert.deepEqual(report.observation.road_incidents, [slope]);
  assert.equal(report.applied_actions.upper.speed_mps, 8);
  const restriction = { ...slope, effect: "restricted", speed_limit_mps: 2 };
  const limited = world.step({ target_tick: 3, physics: { road_incidents: [restriction] } });
  assert.deepEqual(limited.observation.closed_lane_ids, []);
  assert.equal(limited.applied_actions.below.speed_mps, 8);
  assert(!limited.events.some(row => row.type === "route_changed"));
  let reached = false;
  for (let tick = 4; tick < 130; tick++) {
    const frame = world.step({ target_tick: tick });
    const upper = frame.observation.agents.find(row => row.id === "upper");
    if (upper.lane_id === "span") {
      assert(upper.velocity_mps[0] <= 2 + 1e-8);
      reached = true;
    }
  }
  assert(reached);
  const closed = world.step({ target_tick: 130, physics: { road_incidents: [{ ...slope, effect: "closed" }] } });
  assert.deepEqual(closed.observation.closed_lane_ids, ["span"]);
  assert.equal(closed.observation.agents.find(row => row.id === "upper").wait_reason, "road_failure");
  assert.equal(closed.applied_actions.below.speed_mps, 8);
  const released = world.step({ target_tick: 131, physics: { road_incidents: [restriction] } });
  assert.deepEqual(released.observation.closed_lane_ids, []);
  assert(released.applied_actions.upper.speed_mps > 0);
});

// G27 1b Task 5 (D58, Ruling 1b-V). The held variant closes the span and its bypass from tick 36 and reopens at tick 140; `peak_waiting === 6` needs all six
// upper vehicles at rest in the queue before then. Under leader-braking-v1 a vehicle approaches the stopped queue earlier and more gently, so the last
// ones settle later: under "pre-g27" the queue was complete at tick 132, under "off" only 4 of 6 were waiting at tick 137 (diag C2). The "(g27-1b)" twin moves
// ONLY the scene time windows: the reopening to tick 200 and the clearance to 245 (60 ticks later, about 3 times the 2 x 11-tick lag measured for the
// waiting-area riders), and the run to 900 ticks so that the slower discharge of the queue (5.1 s per vehicle, diag discharge) finishes. Every assertion is kept; the
// event ticks it lists are the moved deadlines.
function gradedLandslide(behaviourLegacy, windows, reopenTick, clearTick) {
  const [open, restricted, detour, held] = compareRoadIncidents({ behaviourLegacy, windows });
  assert([open, restricted, detour, held].every(row => row.completed === 12 && row.lower_delay_s === 0));
  assert.equal(open.upper_mean_delay_s, 0);
  assert.equal(detour.detoured, 6);
  assert.equal(held.detoured, 0);
  assert.equal(held.peak_waiting, 6);
  assert(detour.upper_mean_delay_s < restricted.upper_mean_delay_s && restricted.upper_mean_delay_s < held.upper_mean_delay_s);
  assert.deepEqual(held.events.map(row => [row.tick, row.effect ?? row.type]), [
    [10, "reported"], [20, "restricted"], [36, "closed"], [reopenTick, "restricted"], [clearTick, "road_incident_cleared"],
  ]);
}
test("the graded landslide replay preserves lower-road journeys and distinguishes queuing from a usable detour", () =>
  gradedLandslide("pre-g27", undefined, 140, 185));
test("the graded landslide replay preserves lower-road journeys and distinguishes queuing from a usable detour (g27-1b)", () =>
  gradedLandslide("off", { durationTicks: 900, heldReopenTick: 200, heldClearTick: 245 }, 200, 245));
