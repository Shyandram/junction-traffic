import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";

import { compareWaitingAreas, createParallelWaitingAreaScenario as parallelFixture, createQueueWaitingAreaScenario as queueFixture,
  createStaggeredWaitingAreaScenario as staggeredFixture, createWaitingAreaScenario as waitingFixture } from "./corridor-waiting-area-demo.mjs";

function run(scenario) {
  const world = new CorridorWorld();
  const initial = world.reset(scenario);
  const steps = Array.from({ length: scenario.manifest.duration_ticks }, () => world.step());
  return { initial, steps, events: steps.flatMap(row => row.events) };
}

test("staggered slots steer on the holding lane, stop at their actual positions and clear on the second signal", () => {
  const scenario = staggeredFixture();
  scenario.closures = [{ lane_id: "out", tick: 100, until_tick: 140 }];
  const { steps, events } = run(scenario);
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, sweptActor: () => true });
  for (const step of steps) audit.step(step.observation.agents);
  assert.equal(audit.result().overlapping_frames, 0);
  assert.equal(audit.result().swept_actors.overlapping_intervals, 0);
  assert.equal(audit.result().swept_actors.inconclusive_intervals, 0);
  for (const [index, id] of ["m0", "m1"].entries()) {
    const observations = steps.flatMap(step => step.observation.agents.filter(agent => agent.id === id));
    const parked = observations.find(agent => agent.waiting_area_stage === "waiting");
    assert(Math.hypot(...parked.position_m.map((value, axis) => value - scenario.map.waiting_areas[0].slot_centers_m[index][axis])) < 1e-8);
    assert.equal(Math.hypot(...parked.velocity_mps), 0);
    const shifting = observations.filter(agent => agent.lateral_offset_m && agent.velocity_mps[0]);
    assert(shifting.length > 10);
    for (const agent of shifting) {
      assert.equal(agent.lane_id, "holding");
      assert(Math.abs(Math.atan2(agent.velocity_mps[1], agent.velocity_mps[0]) - agent.yaw_rad) < 1e-8);
      const room = Math.abs(agent.position_m[0] - 7) +
        Math.abs(Math.cos(agent.yaw_rad)) * agent.length_m / 2 + Math.abs(Math.sin(agent.yaw_rad)) * agent.width_m / 2;
      assert(room <= 1.2 + 1e-8);
    }
    assert(observations.every(agent => agent.lane_id === "holding" || !agent.lateral_offset_m));
    const release = events.find(event => event.agent_id === id && event.type === "box_release");
    assert(release.decision_tick >= 140);
    const atRelease = steps[release.tick - 1].observation.agents.find(agent => agent.id === id);
    assert(Math.abs(atRelease.position_m[0] - 7) < 1e-8);
    assert(!atRelease.lateral_offset_m);
  }
  assert.equal(events.filter(event => event.type === "despawn").length, 5);
});

test("centered and staggered positions preserve demand and exit timing at the same road width", () => {
  const { cases } = compareWaitingAreas();
  for (const [control, variant] of [["wide-centered", "staggered"], ["wide-centered-blocked", "staggered-blocked"]]) {
    const centered = cases[control], staggered = cases[variant];
    assert.equal(centered.demand_sha256, staggered.demand_sha256);
    assert.deepEqual(centered.exits, staggered.exits);
    assert.deepEqual(centered.lifecycle.filter(event => event.type === "box_release"),
      staggered.lifecycle.filter(event => event.type === "box_release"));
    assert.equal(staggered.footprint_audit.overlapping_frames, 0);
    assert.equal(staggered.footprint_audit.swept_actors.overlapping_intervals, 0);
  }
});

test("staggered slots reject paths whose footprint or heading cannot fit", () => {
  const tooNarrow = staggeredFixture();
  tooNarrow.map.lanes[1].width_m = 1.05;
  assert.throws(() => new CorridorWorld().reset(tooNarrow), /slot.*fit/i);
  const sharpShift = staggeredFixture();
  sharpShift.map.waiting_areas[0].slot_centers_m[0][1] = 6.85;
  assert.throws(() => new CorridorWorld().reset(sharpShift), /slot.*fit/i);
  const shortPolygon = staggeredFixture();
  for (const point of shortPolygon.map.waiting_areas[0].polygon_m) if (point[1] === 0) point[1] = 0.2;
  assert.throws(() => new CorridorWorld().reset(shortPolygon), /slot.*fit/i);
});

test("a physically interrupted staggered slot retains the displaced body and blocks a new claim", () => {
  const scenario = staggeredFixture();
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld();
  world.reset(scenario);
  let step;
  for (let target_tick = 1; target_tick < 70; target_tick++) step = world.step({ target_tick });
  const rider = step.observation.agents.find(agent => agent.id === "m0");
  assert.equal(rider.waiting_area_stage, "waiting");
  assert(Math.abs(rider.lateral_offset_m - 0.25) < 1e-8);
  step = world.step({ target_tick: 70, physics: { disabled: [{ agent_id: rider.id, position_m: rider.position_m, yaw_rad: rider.yaw_rad }] } });
  assert(step.events.some(row => row.type === "box_interrupted" && row.agent_id === rider.id));
  const disabled = step.observation.agents.find(agent => agent.id === rider.id);
  assert.equal(disabled.damage.disabled, true);
  assert.deepEqual(disabled.position_m, rider.position_m);
  assert.equal(step.observation.waiting_areas.box.slots[0].agent_id, null);
  const events = [];
  for (let target_tick = 71; target_tick <= 550; target_tick++) {
    step = world.step({ target_tick, ...(target_tick === 260 && { physics: { cleared: [rider.id] } }) });
    events.push(...step.events);
  }
  assert(events.some(row => row.type === "box_reserved" && row.slot === 0 && row.tick > 260));
  assert(!events.some(row => row.type === "box_reserved" && row.slot === 0 && row.tick <= 260));
});

test("a waiting area can require a new destination green after stopping on an existing green", () => {
  const scenario = waitingFixture(1);
  scenario.arrivals = scenario.arrivals.slice(0, 1);
  const firstRed = scenario.signalIntervals.find(row => row.signal_group_id === "ew" && row.tick === 0);
  firstRed.tick = 100;
  scenario.signalIntervals.push({ ...firstRed, tick: 0, until_tick: 100, state: "green" });
  const control = run(scenario);
  const releaseTick = events => events.find(event => event.type === "box_release").decision_tick;
  assert(releaseTick(control.events) < 100);
  scenario.map.waiting_areas[0].require_new_exit_green = true;
  const strict = run(scenario);
  const stopped = strict.events.find(event => event.type === "box_enter").tick;
  assert(stopped < 100);
  for (const { observation } of strict.steps.slice(stopped, 99)) {
    const rider = observation.agents.find(agent => agent.id === "m0");
    assert.equal(observation.signals.ew.state, "green");
    assert.equal(rider.wait_reason, "waiting_area_next_green");
    assert.equal(Math.hypot(...rider.velocity_mps), 0);
  }
  assert(releaseTick(strict.events) >= 115);
  assert.equal(strict.events.filter(event => event.type === "box_release").length, 1);
});

test("a shared waiting area exposes independently occupied, globally numbered parallel positions", () => {
  const { steps, events } = run(parallelFixture());
  const frame = steps[113];
  const { capacity, slots } = frame.observation.waiting_areas.box;
  assert.equal(capacity, 4);
  assert.deepEqual(slots.map(row => [row.slot, row.channel_id]), [[0, "west"], [1, "west"], [2, "east"], [3, "east"]]);
  const west = slots.find(row => row.agent_id === "m0"), east = slots.find(row => row.agent_id === "m1");
  assert.deepEqual([west.slot, east.slot], [0, 2]);
  assert.equal(west.stage, "waiting");
  assert.equal(east.stage, "waiting");
  for (const [id, slot] of [["m0", west], ["m1", east]]) {
    const rider = frame.observation.agents.find(row => row.id === id);
    assert.equal(rider.waiting_area_channel_id, slot.channel_id);
    assert(Math.hypot(...rider.position_m.map((value, i) => value - slot.position_m[i])) < 1e-8);
    assert.equal(Math.hypot(...rider.velocity_mps), 0);
    assert.deepEqual(events.filter(row => row.agent_id === id && row.type.startsWith("box_")).map(row => row.channel_id),
      Array(4).fill(slot.channel_id));
  }
  assert.equal(events.filter(row => row.type === "despawn").length, 5);
});

test("a closure in one channel preserves release of its parallel neighbor", () => {
  const scenario = parallelFixture();
  scenario.closures = [{ lane_id: "out", tick: 100, until_tick: 152 }];
  const { steps, events } = run(scenario);
  const west = events.find(row => row.type === "box_release" && row.channel_id === "west");
  const east = events.find(row => row.type === "box_release" && row.channel_id === "east");
  assert(west.decision_tick >= 152);
  assert(east.decision_tick >= 115 && east.decision_tick < 152);
  const frame = steps[east.tick - 1];
  assert(frame.observation.agents.some(row => row.id === "m0" && row.wait_reason === "closure"));
  assert.equal(events.filter(row => row.type === "despawn").length, 5);
});

test("parallel channel ids and vehicle geometry are checked before the first step", () => {
  const duplicate = parallelFixture();
  duplicate.map.waiting_areas[0].channels[1].id = "west";
  assert.throws(() => new CorridorWorld().reset(duplicate), /duplicate waiting area channel/i);
  const misplaced = parallelFixture();
  misplaced.map.waiting_areas[0].channels[1].slot_centers_m[0][0] = 7;
  assert.throws(() => new CorridorWorld().reset(misplaced), /slot.*fit/i);
});

test("parallel channels reject downstream conflicts outside connector protection", () => {
  const scenario = parallelFixture(1);
  const outlet = scenario.map.lanes.find(row => row.id === "out-east");
  outlet.centerline_m = [[-14, 16, 0], [-19, 11, 0], [-24, 6, 0], [-32, 1, 0]];
  assert.throws(() => new CorridorWorld().reset(scenario), /unprotected paths.*out.*out-east/);
  outlet.centerline_m = [[-14, 16, 0], [-17, 14, 7], [-19, 11, 7], [-24, 6, 7], [-32, 1, 7]];
  const releases = run(scenario).events.filter(row => row.type === "box_release");
  assert.equal(releases[0].tick, releases[1].tick);

  const connector = parallelFixture(1);
  connector.map.movements.find(row => row.id === "second-east").path_m.push([-19, 11, 0], [-24, 6, 0]);
  connector.map.lanes.find(row => row.id === "out-east").centerline_m = [[-24, 6, 0], [-32, 1, 0]];
  assert.throws(() => new CorridorWorld().reset(connector), /unprotected paths.*out.*second-east/);
});

test("a terminal route needs enough space for the entire vehicle to clear its slot before leaving", () => {
  const scenario = waitingFixture(1);
  const out = scenario.map.lanes.find(row => row.id === "out");
  const second = scenario.map.movements.find(row => row.id === "second");
  second.path_m = [[7, 8, 0], [7, 8.25, 0]];
  out.centerline_m = [[7, 8.25, 0], [7, 9.5, 0]];
  assert.throws(() => new CorridorWorld().reset(scenario), /waiting area route/);
  out.centerline_m[1][1] = 10.5;
  const { events } = run(scenario);
  const cleared = events.find(row => row.agent_id === "m0" && row.type === "box_clear");
  assert(cleared.tick <= events.find(row => row.agent_id === "m0" && row.type === "despawn").tick);
});

test("shared origin and destination support an explicit channel and skip one that does not fit the driver", () => {
  const scenario = parallelFixture();
  const { map } = scenario;
  const lane = (id, points, successors) => ({ id, centerline_m: points, successors, width_m: 1.4, allowed_types: ["motorcycle"] });
  map.lanes.push(lane("feeder", [[8.5, -53, 0], [8.5, -44, 0]], ["approach", "approach-east"]),
    lane("sink", [[-36, 13.5, 0], [-55, 13.5, 0]], []));
  for (const row of map.lanes.filter(l => l.id === "out" || l.id === "out-east")) row.successors = ["sink"];
  for (const [incoming_lane_id, outgoing_lane_id] of [["feeder", "approach"], ["feeder", "approach-east"], ["out", "sink"], ["out-east", "sink"]]) {
    const start = map.lanes.find(row => row.id === incoming_lane_id).centerline_m.at(-1);
    const end = map.lanes.find(row => row.id === outgoing_lane_id).centerline_m[0];
    map.movements.push({ id: `${incoming_lane_id}-${outgoing_lane_id}`, incoming_lane_id, outgoing_lane_id, path_m: [start, end] });
  }
  scenario.arrivals = [{ id: "shared", tick: 1, type: "motorcycle", start_lane_id: "feeder", end_lane_id: "sink", desired_mps: 5 }];
  const entered = scene => run(scene).events.find(row => row.type === "box_enter")?.channel_id;
  assert.equal(entered(scenario), "west");
  const explicit = structuredClone(scenario);
  explicit.arrivals[0].route_lane_ids = ["feeder", "approach-east", "holding-east", "out-east", "sink"];
  assert.equal(entered(explicit), "east");
  // A standstill gap that makes rider + gap 0.1 m longer than the 3 m slot spacing (1.2 m with the 1.9 m rider).
  const gap = 3.1 - corridorVehicleFootprint("motorcycle").length_m;
  Object.assign(scenario.manifest.closed_loop, { driver_profiles: { seed: 42, vehicle_types: { motorcycle: { standstill_gap_m: [gap, gap] } } } });
  map.waiting_areas[0].channels[1].capacity = 1;
  assert.equal(entered(scenario), "east");
});

test("riders pick the less occupied waiting row on the common approach and keep their choice after the split", () => {
  const baseline = run(queueFixture(false)).events;
  const adaptive = run(queueFixture(true)).events;
  const choices = adaptive.filter(row => row.type === "waiting_area_channel_choice");
  const entries = events => events.filter(row => row.type === "box_enter");
  assert.equal(entries(baseline)[0].channel_id, "west");
  assert.equal(entries(baseline).length, 4);
  assert.deepEqual(choices.map(row => [row.agent_id, row.channel_id]), [["r0", "west"], ["r1", "east"], ["r2", "west"], ["r3", "east"]]);
  for (const row of choices) {
    const entrance = entries(adaptive).find(event => event.agent_id === row.agent_id);
    assert.equal(entrance.channel_id, row.channel_id);
    assert(entrance.tick > row.tick);
  }
  assert(adaptive.filter(row => row.type === "despawn").at(-1).tick < baseline.filter(row => row.type === "despawn").at(-1).tick);
});

test("queue-based approach selection respects explicitly assigned routes and diagnoses a missing fork", () => {
  const scene = queueFixture(true);
  scene.arrivals[1].route_lane_ids = ["feeder", "approach", "holding", "out", "sink"];
  const { events } = run(scene);
  assert.equal(events.find(row => row.type === "box_enter" && row.agent_id === "r1").channel_id, "west");
  assert.equal(events.some(row => row.type === "waiting_area_channel_choice" && row.agent_id === "r1"), false);
  scene.map.waiting_areas[0].queue_choice_lane_id = "approach";
  assert.throws(() => new CorridorWorld().reset(scene), /waiting area.*queue.*fork/i);
});

test("a blocked slot with no booked riders still diverts a rider at the common fork", () => {
  const scene = queueFixture(true);
  scene.arrivals = scene.arrivals.slice(0, 1);
  scene.map.roadside_stops = [{ id: "stopped-bike", type: "motorcycle", kind: "obstruction", lane_id: "holding",
    s_m: 6, lateral_offset_m: 0, clear_tick: 150 }];
  const { events } = run(scene);
  const choice = events.find(row => row.type === "waiting_area_channel_choice");
  assert.equal(choice.channel_id, "east");
  assert.deepEqual(choice.candidates.find(row => row.channel_id === "west"),
    { channel_id: "west", queued_vehicles: 0, capacity: 1, closed: false, obstructed: true });
  assert.equal(events.find(row => row.type === "box_enter").channel_id, "east");
});

test("ordinary closure rerouting remains possible before the fork without repeating the queue choice", () => {
  const scene = queueFixture(true);
  scene.arrivals = scene.arrivals.slice(0, 1);
  scene.closures = [{ lane_id: "holding", tick: 8, until_tick: 140 }];
  const { events } = run(scene);
  const choices = events.filter(row => row.type === "waiting_area_channel_choice");
  assert.deepEqual(choices.map(row => row.channel_id), ["west"]);
  const detour = events.find(row => row.type === "route_changed");
  assert.equal(detour.from_lane_id, "feeder");
  assert.equal(detour.next_lane_id, "approach-east");
  assert.equal(detour.reason, "closure");
  assert.equal(events.find(row => row.type === "box_enter").channel_id, "east");
});

test("the fixed and adaptive fork cases preserve demand and swept separation", () => {
  const { queue_cases: cases } = compareWaitingAreas();
  const fixed = cases["queue-fixed"], adaptive = cases["queue-adaptive"];
  assert.equal(fixed.demand_sha256, adaptive.demand_sha256);
  assert(adaptive.capacity_wait_vehicle_seconds < fixed.capacity_wait_vehicle_seconds);
  for (const result of [fixed, adaptive]) {
    assert.equal(result.footprint_audit.overlapping_frames, 0);
    assert.equal(result.footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(result.footprint_audit.swept_actors.inconclusive_intervals, 0);
  }
});

test("queue-selected routes cannot occupy a shared portion of the diverging connectors together", () => {
  const scene = queueFixture(true);
  scene.arrivals = scene.arrivals.slice(0, 2);
  for (const id of ["approach", "approach-east"]) {
    const lane = scene.map.lanes.find(row => row.id === id);
    lane.centerline_m[0][1] = -26;
    const link = scene.map.movements.find(row => row.id === `feeder-${id}`);
    link.path_m = [[8.5, -44, 0], [8.5, -33, 0], lane.centerline_m[0]];
    if (id === "approach") link.speed_limit_mps = 0.6;
  }
  const audit = createCorridorFootprintAudit({ includeMovements: true, includeSameSection: true, sweptActor: () => true });
  const { steps, events } = run(scene);
  for (const step of steps) audit.step(step.observation.agents);
  const result = audit.result();
  assert.deepEqual(events.filter(row => row.type === "waiting_area_channel_choice").map(row => row.channel_id), ["west", "east"]);
  assert.equal(events.filter(row => row.type === "despawn").length, 2);
  assert.equal(result.overlapping_frames, 0);
  assert.equal(result.swept_actors.overlapping_intervals, 0);
  assert.equal(result.swept_actors.inconclusive_intervals, 0);
});

// G27 1b Task 5 (D58, Ruling 1b-V). Under leader-braking-v1 a rider approaches a stopped vehicle earlier and more gently (about 1.4 m/s2 on average,
// from tick 80 in the waiting-area scene) and so reaches its slot centre later: diag I measured the second rider's slot entry at tick 118
// under "off" against 107 under "pre-g27", 11 ticks, and it missed the 115-tick exit window. The "(g27-1b)" twins move ONLY the scene time
// windows, all by WAIT_DELAY_TICKS = 40: the exit green, its cycle and the blocked-exit closure and pedestrian of the compared cases. The 40 ticks
// are 3.6 times the measured 11-tick lag, a margin for the riders behind (each follows a rider that arrived later). Every assertion is kept, with
// the deadlines (115, 152) moved by the same 40 ticks.
// The run is 1200 ticks (900 originally): with the exit cycle 240 ticks long instead of 200, the last rider of the single-slot case finishes in the fourth cycle.
const WAIT_DELAY_TICKS = 40, WAIT_DURATION_TICKS = 1200;
const WAIT_FIRST_RELEASE = 115, WAIT_CLOSURE_END = 152;

function parallelCapacity(behaviourLegacy, delayTicks, durationTicks) {
  const { parallel_cases: cases } = compareWaitingAreas({ behaviourLegacy, delayTicks, durationTicks });
  assert.equal(new Set(Object.values(cases).map(row => row.demand_sha256)).size, 1);
  assert(cases["parallel-four"].stopped_peak > cases["parallel-two"].stopped_peak);
  for (const [name, result] of Object.entries(cases)) {
    assert.equal(result.lifecycle.find(row => row.type === "box_reserved" && row.channel_id === "east").slot, 2);
    assert.equal(result.footprint_audit.overlapping_frames, 0, name);
    assert.equal(result.footprint_audit.swept_actors.overlapping_intervals, 0, name);
    assert.equal(result.footprint_audit.swept_actors.inconclusive_intervals, 0, name);
  }
}
test("parallel capacity changes preserve demand, channel slot ids and swept separation", () => parallelCapacity("pre-g27", 0, 900));
test("parallel capacity changes preserve demand, channel slot ids and swept separation (g27-1b)", () => parallelCapacity("off", WAIT_DELAY_TICKS, WAIT_DURATION_TICKS));

test("close parallel paths serialize connectors while distinct paths release together", () => {
  const comparison = compareWaitingAreas();
  const normal = comparison.parallel_cases["parallel-four"].lifecycle.filter(row => row.type === "box_release");
  assert.equal(normal[0].tick, normal[1].tick);
  const scenario = parallelFixture();
  const { map } = scenario;
  const east = map.waiting_areas[0].channels[1];
  const rail = ["approach-east", "holding-east"].map(id => map.lanes.find(row => row.id === id).centerline_m);
  const first = map.movements.find(row => row.id === east.entry_movement_id).path_m;
  const second = map.movements.find(row => row.id === east.exit_movement_id).path_m;
  const stops = map.stop_lines.filter(row => row.id.endsWith("-east")).map(row => row.line_m);
  for (const point of [...rail.flat(), ...first, ...second.slice(0, 2), ...east.slot_centers_m, ...stops.flat()]) point[0] -= 1.45;
  const { events } = run(scenario);
  const close = events.filter(row => row.type === "box_release");
  assert(close[1].tick > close[0].tick);
  assert.equal(events.filter(row => row.type === "despawn").length, 5);
});

// Ruling 1b-AO: when two riders whose exit connectors conflict are both eligible for release, the 1b-AG comparator (earliest request tick, then lower id) decides; the result must not depend on
// the input order. Near connectors release in sequence, far connectors together (the test above), and every event, wait reason and pose of the swapped run equals the original run.
// Review I-2: the two first riders (one per channel) request on the same tick, so the request tick ties and the id decides; the ids are also swapped between the channels, so a
// comparator that follows the processing order, or an inverted one, releases the wrong rider in one of the four runs.
test("close connectors release in a fixed order that does not depend on the input order (1b-AO)", () => {
  const close = (reverse, swapIds) => {
    const scenario = parallelFixture();
    const { map } = scenario;
    const east = map.waiting_areas[0].channels[1];
    const rail = ["approach-east", "holding-east"].map(id => map.lanes.find(row => row.id === id).centerline_m);
    const first = map.movements.find(row => row.id === east.entry_movement_id).path_m;
    const second = map.movements.find(row => row.id === east.exit_movement_id).path_m;
    const stops = map.stop_lines.filter(row => row.id.endsWith("-east")).map(row => row.line_m);
    for (const point of [...rail.flat(), ...first, ...second.slice(0, 2), ...east.slot_centers_m, ...stops.flat()]) point[0] -= 1.45;
    // the east rider requests on tick 1 like the west rider; it starts further back (s 18, not 24), so the two do not meet at the box entry
    Object.assign(scenario.arrivals[1], { tick: 1, entry_front_s_m: 18 });
    scenario.manifest.closed_loop.behaviour_legacy = "off"; // ruling 1b-AO is an "off" rule (pre-g27 has no comparator), so the test pins the mode
    if (swapIds) [scenario.arrivals[0].id, scenario.arrivals[1].id] = [scenario.arrivals[1].id, scenario.arrivals[0].id];
    if (reverse) scenario.arrivals.reverse();
    const { steps, events } = run(scenario);
    return { events, steps, poses: steps.map(step => step.observation.agents.map(agent => [agent.id, agent.position_m, agent.wait_reason]).sort(([a], [b]) => a < b ? -1 : Number(a > b))) };
  };
  // the requests and spawns of one tick are listed in input order, so those rows are compared per tick as a set (sorted); every other row keeps its exact order (review P M-d)
  const unordered = new Set(["arrival_requested", "spawn"]);
  const byTick = events => [events.filter(row => unordered.has(row.type)).map(row => JSON.stringify(row)).sort().sort((x, y) => JSON.parse(x).tick - JSON.parse(y).tick),
    events.filter(row => !unordered.has(row.type)).map(row => JSON.stringify(row))];
  for (const swapIds of [false, true]) {
    const base = close(false, swapIds), swapped = close(true, swapIds);
    assert.deepEqual(byTick(swapped.events), byTick(base.events));
    assert.deepEqual(JSON.parse(JSON.stringify(swapped.poses)), JSON.parse(JSON.stringify(base.poses)));
    const releases = base.events.filter(row => row.type === "box_release");
    const [winner, loser] = releases.filter(row => row.agent_id === "m0" || row.agent_id === "m1");
    // both wait in their slots for the exit signal, stopped; when the exit turns green, only the lower id moves off (both eligible on the same tick, same request tick)
    const rider = (step, id) => step.observation.agents.find(agent => agent.id === id);
    const moving = step => ["m0", "m1"].filter(id => rider(step, id) && Math.hypot(...rider(step, id).velocity_mps) > 0);
    const parked = base.steps.findIndex(step => ["m0", "m1"].every(id => rider(step, id)?.wait_reason === "signal"));
    const start = base.steps.findIndex((step, index) => index > parked && moving(step).length);
    assert.ok(parked >= 0 && start > parked);
    for (const id of ["m0", "m1"]) {
      const before = rider(base.steps[start - 1], id);
      assert.ok(Math.hypot(...before.velocity_mps) === 0 && before.position_m[1] >= 0 && before.position_m[1] <= 8, `${id} waits in the box`);
    }
    assert.deepEqual(moving(base.steps[start]), ["m0"], "the lower id moves off first");
    assert.deepEqual([winner.agent_id, winner.channel_id, loser.agent_id], ["m0", swapIds ? "east" : "west", "m1"], "the lower id releases first");
    assert(loser.tick > winner.tick);
    assert.equal(base.events.filter(row => /_overrun$/.test(row.type)).length, 0);
  }
});

test("a physically occupied parallel slot blocks its channel after the traffic claim is released", () => {
  const scenario = parallelFixture();
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld();
  world.reset(scenario);
  let current;
  for (let target_tick = 1; target_tick < 70; target_tick++) current = world.step({ target_tick });
  const west = current.observation.agents.find(row => row.id === "m0");
  assert.equal(west.waiting_area_stage, "waiting");
  current = world.step({ target_tick: 70, physics: { disabled: [{ agent_id: west.id, position_m: west.position_m, yaw_rad: west.yaw_rad }] } });
  assert(current.events.some(row => row.type === "box_interrupted" && row.agent_id === "m0" && row.channel_id === "west"));
  assert.equal(current.observation.waiting_areas.box.slots[0].agent_id, null);
  const releases = [];
  // The east rider is released when its front reaches the exit line (s = 8 on holding-east): tick 123 with the 1.9 m
  // motorcycle, 124 with 1.8 m (same centre trajectory, the front is 0.05 m further back).
  const half = corridorVehicleFootprint("motorcycle").length_m / 2;
  let eastAtLine;
  for (let target_tick = 71; target_tick <= 420; target_tick++) {
    current = world.step({ target_tick, ...(target_tick === 249 && { physics: { cleared: [west.id] } }) });
    releases.push(...current.events.filter(row => row.type === "box_release"));
    const east = current.observation.agents.find(row => row.id === "m1" && row.lane_id === "holding-east");
    if (east && east.s_m + half >= 8 - 1e-9) eastAtLine ??= target_tick;
  }
  assert.equal(releases.find(row => row.channel_id === "east").tick, eastAtLine);
  assert(releases.find(row => row.channel_id === "west").tick > 249);
});

test("a pedestrian crossing delays only the conflicting channel at the second stage", () => {
  const { parallel_cases: cases } = compareWaitingAreas();
  const open = cases["parallel-four"], occupied = cases["parallel-walk"];
  const firstRelease = (row, channel) => row.lifecycle.find(event => event.type === "box_release" && event.channel_id === channel).tick;
  assert.equal(firstRelease(open, "west"), firstRelease(occupied, "west"));
  assert(firstRelease(occupied, "east") > firstRelease(open, "east"));
  assert(firstRelease(occupied, "east") > occupied.pedestrian_exits.walker);
  assert.equal(occupied.footprint_audit.overlapping_frames, 0);
  assert.equal(occupied.footprint_audit.swept_actors.overlapping_intervals, 0);
  assert.equal(occupied.footprint_audit.swept_actors.inconclusive_intervals, 0);
});

function sharedCorridor(behaviourLegacy, delayTicks, durationTicks) {
  const scenario = waitingFixture(2, { delayTicks, durationTicks });
  scenario.manifest.closed_loop.behaviour_legacy = behaviourLegacy;
  const { steps, events } = run(scenario);
  const firstCycle = events.filter(event => event.type === "box_enter" && event.tick <= WAIT_FIRST_RELEASE + delayTicks);
  assert.deepEqual(firstCycle.map(row => [row.agent_id, row.slot]), [["m0", 0], ["m1", 1]]);
  assert.equal(events.filter(row => row.type === "despawn").length, 5);
  for (const id of ["m0", "m1", "m2", "m3"]) {
    const lifecycle = events.filter(row => row.agent_id === id && row.type.startsWith("box_"));
    assert.deepEqual(lifecycle.map(row => row.type), ["box_reserved", "box_enter", "box_release", "box_clear"]);
    const [reserved, entered, released, cleared] = lifecycle;
    assert(reserved.tick < entered.tick && entered.tick < released.tick && released.tick < cleared.tick);
    assert.equal(Math.hypot(...steps[entered.tick - 1].observation.agents.find(row => row.id === id).velocity_mps), 0);
    assert.equal(steps[reserved.decision_tick - 1].observation.signals.ns.state, "green");
    assert.equal(steps[released.decision_tick - 1].observation.signals.ew.state, "green");
  }
}
test("both signals and the independently numbered positions constrain the same riders in the shared corridor", () => sharedCorridor("pre-g27", 0, 900));
test("both signals and the independently numbered positions constrain the same riders in the shared corridor (g27-1b)", () => sharedCorridor("off", WAIT_DELAY_TICKS, WAIT_DURATION_TICKS));

test("taking away one numbered position reduces first-window admission with fixed demand", () => {
  const { events, steps } = run(waitingFixture(1));
  assert.deepEqual(events.filter(row => row.type === "box_enter" && row.tick <= 115).map(row => row.slot), [0]);
  assert(steps.some(frame => frame.observation.agents.some(row => row.wait_reason === "waiting_area_full")));
  assert.equal(events.filter(row => row.type === "box_clear").length, 4);
  assert.equal(events.filter(row => row.type === "despawn").length, 5);
});

function matchedCapacity(behaviourLegacy, delayTicks, durationTicks) {
  const { cases } = compareWaitingAreas({ behaviourLegacy, delayTicks, durationTicks });
  assert.equal(new Set(Object.values(cases).map(row => row.demand_sha256)).size, 1);
  assert.equal(cases.single.stopped_peak, 1);
  assert.equal(cases.double.stopped_peak, 2);
  assert.equal(cases["blocked-exit"].stopped_peak, 2);
  const released = cases["blocked-exit"].lifecycle.filter(row => row.type === "box_release");
  assert(released[0].decision_tick >= WAIT_CLOSURE_END + delayTicks);
  assert(cases["blocked-exit"].blocked_frames > 0);
  assert.deepEqual(cases.mirrored, cases.double);
  for (const result of Object.values(cases)) {
    assert.equal(Object.keys(result.exits).length, 5);
    assert.equal(result.footprint_audit.overlapping_frames, 0);
    assert.equal(result.footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(result.footprint_audit.swept_actors.inconclusive_intervals, 0);
  }
}
test("matched capacity, blocked exit and mirrored cases preserve all trips and swept footprint separation", () => matchedCapacity("pre-g27", 0, 900));
test("matched capacity, blocked exit and mirrored cases preserve all trips and swept footprint separation (g27-1b)", () => matchedCapacity("off", WAIT_DELAY_TICKS, WAIT_DURATION_TICKS));

test("an early exit green does not skip the stop in the numbered position", () => {
  const scenario = waitingFixture(1);
  scenario.signalIntervals.find(row => row.signal_group_id === "ew" && row.tick === 0).state = "green";
  scenario.arrivals = scenario.arrivals.slice(0, 1);
  const { steps, events } = run(scenario);
  const entered = events.find(row => row.type === "box_enter"), released = events.find(row => row.type === "box_release");
  assert(entered.tick < released.tick && released.tick < 115);
  assert.equal(Math.hypot(...steps[entered.tick - 1].observation.agents[0].velocity_mps), 0);
});

test("an accident in a holding slot releases the traffic claim but keeps real road occupancy until removal", () => {
  const scenario = waitingFixture(1);
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld();
  world.reset(scenario);
  let current;
  for (let target_tick = 1; target_tick < 70; target_tick++) current = world.step({ target_tick });
  const stopped = current.observation.agents.find(row => row.id === "m0");
  assert.equal(stopped.waiting_area_stage, "waiting");
  current = world.step({ target_tick: 70, physics: { disabled: [{ agent_id: stopped.id, position_m: stopped.position_m,
    yaw_rad: stopped.yaw_rad }] } });
  assert(current.events.some(row => row.type === "box_interrupted" && row.agent_id === "m0"));
  assert.deepEqual(current.observation.waiting_areas.box.slots.map(row => row.agent_id), [null]);
  assert.throws(() => world.step({ target_tick: 71, physics: { returned: [{ agent_id: "m0", lane_id: "holding", s_m: 6 }] } }),
    /cannot start inside waiting area/);
  let sawBlocked = false, secondReservation;
  for (let target_tick = 71; target_tick <= 300; target_tick++) {
    current = world.step({ target_tick, ...(target_tick === 249 && { physics: { cleared: ["m0"] } }) });
    if (target_tick < 249) {
      assert(!current.events.some(row => row.type === "box_reserved"));
      sawBlocked ||= current.observation.agents.some(row => row.wait_reason === "waiting_area_blocked");
    }
    secondReservation ??= current.events.find(row => row.type === "box_reserved");
  }
  assert(sawBlocked);
  assert.equal(secondReservation.agent_id, "m1");
  assert(secondReservation.tick >= 249);
});

test("invalid capacity, overlapping position geometry and admission directly into the box are diagnosed", () => {
  assert.throws(() => new CorridorWorld().reset(waitingFixture(3)), /waiting area capacity/);
  const malformed = waitingFixture();
  malformed.map.waiting_areas[0].slot_centers_m[1][1] = 5.5;
  assert.throws(() => new CorridorWorld().reset(malformed), /slot order and vehicle clearance/);
  const direct = waitingFixture();
  Object.assign(direct.arrivals[0], { start_lane_id: "holding", entry_front_s_m: 2 });
  assert.throws(() => new CorridorWorld().reset(direct), /waiting area route/);
  const refuge = waitingFixture();
  refuge.map.emergency_pullovers = [{ id: "invalid-refuge", entry_lane_id: "approach", refuge_lane_id: "holding", stop_front_s_m: 7 }];
  assert.throws(() => new CorridorWorld().reset(refuge), /waiting area.*refuge/i);
});

test("second-stage yield from a held position emits the actual blocking movement and preserves the stop", () => {
  const scenario = waitingFixture();
  scenario.map.yield_rules = [{ id: "box-yield", movement_id: "second", priority_movement_ids: ["cross"], min_gap_s: 20,
    priority_lookahead_m: 30 }];
  const { events } = run(scenario);
  const waiting = events.find(row => row.type === "yield_wait" && row.agent_id === "m0" && row.rule_id === "box-yield");
  assert.equal(waiting.priority_agent_id, "crossing-car");
  assert.equal(waiting.movement_id, "second");
  assert(events.find(row => row.type === "box_release" && row.agent_id === "m0").tick > waiting.tick);
});

test("through paths cannot intersect occupied holding geometry at the same elevation", () => {
  const scenario = waitingFixture();
  scenario.map.crosswalks = [{ id: "through-box", path_m: [[5, 4, 0], [9, 4, 0]], conflict_movement_ids: [] }];
  assert.throws(() => new CorridorWorld().reset(scenario), /waiting area.*through-box/i);
  scenario.map.crosswalks[0].path_m = [[5, 4, 6], [9, 4, 6]];
  assert.doesNotThrow(() => new CorridorWorld().reset(scenario));
  const crossing = waitingFixture();
  for (const points of [crossing.map.lanes.find(row => row.id === "cross-in").centerline_m,
    crossing.map.lanes.find(row => row.id === "cross-out").centerline_m, crossing.map.movements.find(row => row.id === "cross").path_m,
    crossing.map.stop_lines.find(row => row.id === "cross-line").line_m]) {
    for (const point of points) point[1] += 8;
  }
  assert.throws(() => new CorridorWorld().reset(crossing), /waiting area.*cross/i);
});

test("consecutive boxes require space for the assigned body to clear before reserving another", () => {
  function successive(additionalRoom) {
    const scenario = waitingFixture(1);
    const { map } = scenario;
    const points = (a, b) => [[7, a, 0], [7, b, 0]];
    const crossSection = y => [[6.3, y, 0], [7.7, y, 0]];
    const origin = 10 + additionalRoom;
    const out = map.lanes.find(row => row.id === "out");
    Object.assign(out, { centerline_m: points(8.3, origin - 1), successors: ["holding2"] });
    map.movements.find(row => row.id === "second").path_m = points(8, 8.3);
    map.lanes.push({ ...out, id: "holding2", centerline_m: points(origin, origin + 8), successors: ["end2"] },
      { ...out, id: "end2", centerline_m: points(origin + 9, origin + 29), successors: [] });
    for (const [id, incoming_lane_id, outgoing_lane_id, a, b] of [["third", "out", "holding2", origin - 1, origin],
      ["fourth", "holding2", "end2", origin + 8, origin + 9]]) {
      map.movements.push({ id, incoming_lane_id, outgoing_lane_id, path_m: points(a, b) });
      map.stop_lines.push({ id: `${id}-line`, lane_id: incoming_lane_id, line_m: crossSection(a) });
      map.signal_groups.push({ id: `${id}-signal`, movement_ids: [id], stop_line_ids: [`${id}-line`] });
      scenario.signalIntervals.push({ signal_group_id: `${id}-signal`, tick: 0, until_tick: 901, state: "green", source: "synthetic" });
    }
    map.waiting_areas.push({ ...map.waiting_areas[0], id: "box2", entry_movement_id: "third", exit_movement_id: "fourth",
      entry_signal_group_id: "third-signal", exit_signal_group_id: "fourth-signal", slot_centers_m: [[7, origin + 6, 0]],
      polygon_m: [...crossSection(origin), ...crossSection(origin + 8).reverse()] });
    scenario.arrivals = [{ ...scenario.arrivals[0], end_lane_id: "end2" }];
    return scenario;
  }
  assert.throws(() => new CorridorWorld().reset(successive(0)), /waiting area route/);
  const { events } = run(successive(2));
  assert.deepEqual(events.filter(row => row.type === "box_reserved").map(row => row.waiting_area_id), ["box", "box2"]);
  assert.deepEqual(events.filter(row => row.type === "box_clear").map(row => row.waiting_area_id), ["box", "box2"]);
  assert.equal(events.filter(row => row.type === "despawn").length, 1);
});

test("the standard CLI replays numbered reservations with identical bytes", async t => {
  const directory = await mkdtemp(join(process.cwd(), ".junction-waiting-area-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const written = spawnSync(process.execPath, ["research/corridor-waiting-area-demo.mjs", "--case", "parallel-blocked",
    "--export", join(directory, "blocked")], { encoding: "utf8" });
  assert.equal(written.status, 0, written.stderr);
  const replay = () => spawnSync(process.execPath, ["research/corridor-cli.mjs", written.stdout.trim()], { maxBuffer: 12 * 1024 * 1024 });
  const first = replay(), second = replay();
  assert.equal(first.status, 0, first.stderr?.toString());
  assert.equal(second.status, 0, second.stderr?.toString());
  assert.deepEqual(first.stdout, second.stdout);
  const frames = first.stdout.toString().trim().split("\n").map(line => JSON.parse(line));
  assert(frames.some(row => new Set(row.observation?.waiting_areas.box.slots.filter(slot => slot.stage === "waiting")
    .map(slot => slot.channel_id)).size === 2));
  assert.equal(frames.at(-1).done, true);
});
