import assert from "node:assert/strict";
import { nativeCore } from "../physics/native-core.js";
import test from "node:test";

import { createAllWayStopDemoScenario } from "./corridor-all-way-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

function junction({ four = false, extraNorthLane = false, major, turnWest = false, signalState } = {}) {
  const scenario = createAllWayStopDemoScenario(four ? "simultaneous" : "yield-right");
  const { map } = scenario;
  delete map.stop_controls;
  delete map.all_way_stops;
  const active = four ? ["north", "east", "south", "west"] : ["north", "west"];
  const approaches = active.map(key => ({ lane_ids: [`${key}:in`],
    ...(major && { road_priority: key === major ? "major" : "minor" }) }));
  if (extraNorthLane) {
    const north = map.lanes.find(lane => lane.id === "north:in");
    map.lanes.push({ ...north, id: "north:extra", successors: [], centerline_m: north.centerline_m.map(([x, y, z]) => [x - 3.5, y, z]) });
    approaches[0].lane_ids.push("north:extra");
  }
  if (turnWest) {
    const west = map.movements.find(row => row.id === "west:through");
    const exit = map.lanes.find(row => row.id === west.outgoing_lane_id);
    const endpoint = [1.75, 6, 0];
    west.path_m = [west.path_m[0], [0, -1.75, 0], endpoint];
    exit.centerline_m = [endpoint, [1.75, 24, 0]];
  }
  const movements = active.map(key => ({ movement_id: `${key}:through`, turn: key === "west" && turnWest ? "left" : "through" }));
  for (const movement of map.movements) {
    const key = movement.id.split(":")[0];
    if (!active.includes(key)) continue;
    movement.conflict_movement_ids = active.filter(other => other !== key &&
      ["north", "south"].includes(other) !== ["north", "south"].includes(key)).map(other => `${other}:through`);
  }
  map.stop_lines = map.stop_lines.filter(line => active.includes(line.lane_id.split(":")[0]));
  map.unsignalized_junctions = [{ id: "town", rule: "tw_article_102", approaches, movements }];
  if (signalState) {
    map.signal_groups = active.map(key => ({ id: key, movement_ids: [`${key}:through`], stop_line_ids: [`${key}:line`] }));
    scenario.signalIntervals = active.flatMap(key => signalState[key] ? [{ signal_group_id: key, state: signalState[key],
      tick: 0, until_tick: scenario.manifest.duration_ticks + 1, source: "test" }] : []);
  }
  return scenario;
}

function simulate(scenario, inspect) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const events = [];
  let step;
  do {
    step = world.step();
    inspect?.(step);
    events.push(...step.events);
  } while (!step.done);
  return events;
}

function queuedJunction({ blockedExit = false, signalState } = {}) {
  const scenario = junction({ major: "west", signalState });
  const { map } = scenario;
  scenario.manifest.duration_ticks = 1000;
  for (const interval of scenario.signalIntervals ?? []) interval.until_tick = 1001;
  map.unsignalized_junctions[0].congestion_alternation = { queue_distance_m: 24, max_queue_speed_mps: 1 };
  scenario.arrivals = Array.from({ length: 9 }, (_, index) => ["north", "west"].map(approach => ({
    id: `${approach}-${index}`, type: index % 3 === 2 ? "motorcycle" : "car", tick: 1 + 12 * index,
    start_lane_id: `${approach}:in`, end_lane_id: `${approach}:out`, entry_front_s_m: 18, entry_speed_mps: 6, desired_mps: 7,
  }))).flat();
  for (const lane of map.lanes) lane.allowed_types.push("motorcycle");
  if (blockedExit) map.roadside_stops = [{ id: "parked", lane_id: "north:out", type: "car", s_m: 3, lateral_offset_m: 0,
    kind: "illegal-stop", clear_tick: 310 }];
  return scenario;
}

test("marked main road takes precedence over lane count and does not stop for the side road", () => {
  const events = simulate(junction({ extraNorthLane: true, major: "west" }));
  assert.deepEqual(events.filter(row => row.type === "junction_pass").map(row => row.agent_id), ["d-west-1", "a-north-1"]);
  const stops = events.filter(row => row.type === "junction_stop");
  assert.deepEqual(stops.map(row => row.agent_id), ["a-north-1"]);
  assert.equal(stops[0].stop_line_id, "north:line");
});

test("on unmarked roads more inbound lanes take precedence over the right-hand approach", () => {
  const events = simulate(junction({ extraNorthLane: true }));
  assert.deepEqual(events.filter(row => row.type === "junction_pass").map(row => row.agent_id), ["a-north-1", "d-west-1"]);
  assert.deepEqual(events.filter(row => row.type === "junction_stop").map(row => row.agent_id), ["d-west-1"]);
});

test("with equal inbound lane counts, straight beats a turn and otherwise the right approach wins", () => {
  const passIds = options => simulate(junction(options)).filter(row => row.type === "junction_pass").map(row => row.agent_id);
  assert.deepEqual(passIds({ turnWest: true }), ["a-north-1", "d-west-1"]);
  assert.deepEqual(passIds({}), ["d-west-1", "a-north-1"]);
});

test("all known dark signals use junction rules, while unknown and live signals retain their own permissions", () => {
  const dark = simulate(junction({ signalState: { north: "off", west: "off" } }));
  assert.deepEqual(dark.filter(row => row.type === "junction_pass").map(row => [row.agent_id, row.signal_state]),
    [["d-west-1", "off"], ["a-north-1", "off"]]);
  assert.equal(dark.filter(row => row.type === "signal_pass").length, 0);
  for (const other of [undefined, "green"]) {
    const mixed = simulate(junction({ signalState: { north: "off", west: other } }));
    assert.equal(mixed.filter(row => row.type === "junction_pass").length, 0);
    assert.deepEqual(mixed.filter(row => row.type === "signal_pass").map(row => row.agent_id), other ? ["d-west-1"] : []);
  }
});

test("a stopped four-way right-hand cycle clears in a deterministic order", () => {
  const scenario = junction({ four: true });
  const passes = input => simulate(input).filter(row => row.type === "junction_pass").map(row => [row.agent_id, row.tick, row.cycle_break]);
  const expected = passes(scenario);
  assert.equal(expected.length, 4);
  assert.deepEqual([expected[0][0], expected[0][2]], ["a-north-1", true]);
  assert.equal(expected.filter(row => row[2]).length, 1);
  for (const rows of [scenario.map.movements, scenario.map.unsignalized_junctions[0].approaches, scenario.arrivals]) rows.reverse();
  assert.deepEqual(passes(scenario), expected);
});

test("native junction queues keep moving blockers out of cycle releases and rotate independently", {
  skip: !nativeCore && "Set JUNCTION_NATIVE_CORE to the built addon",
}, () => {
  const rows = Float64Array.from([
    0, 1, 0, 1, 0, -1, 0, 1, 0, 2,
    0, 2, 0, 1, 0, -1, 1, 1, 2, 2,
    0, 3, 0, 0, 0, -1, 2, 1, 4, 0,
    1, 1, 0, 1, 0, -1, 3, 1, 4, 1,
    1, 2, 0, 1, 0, -1, 4, 1, 5, 1,
    2, 1, 0, 1, 1, 4, 5, 1, 6, 0,
    2, 2, 1, 1, 1, -1, 6, 1, 6, 0,
  ]);
  const output = new Float64Array(3);
  nativeCore.selectUnsignalizedReleases(rows, Float64Array.of(0, 0, 1), Float64Array.of(97, 98, 99, 100, 101, 102, 103),
    Float64Array.of(1, 2, 0, 2, 4, 3), output);
  assert.deepEqual([...output], [-1, 3, 6]);
});

test("a blocked main-road exit does not stop a feasible side-road movement from using the junction", () => {
  const scenario = junction({ major: "west" });
  scenario.map.stop_lines = [];
  scenario.map.roadside_stops = [{ id: "parked", lane_id: "west:out", type: "car", s_m: 3, lateral_offset_m: 0,
    kind: "illegal-stop", clear_tick: 130 }];
  const events = simulate(scenario);
  const passes = events.filter(row => row.type === "junction_pass");
  assert.deepEqual(passes.map(row => row.agent_id), ["a-north-1", "d-west-1"]);
  const clearance = events.find(row => row.type === "roadside_stop_cleared");
  assert(passes[0].tick < clearance.tick && passes[1].tick >= clearance.tick);
  assert.equal(events.find(row => row.type === "junction_stop").stop_line_id, undefined);
});

test("a restored green waits for the rear of a perpendicular vehicle committed under darkness", () => {
  const options = { signalState: { north: "off", west: "off" } };
  const [first] = simulate(junction(options)).filter(row => row.type === "junction_pass");
  const scenario = junction(options);
  for (const interval of scenario.signalIntervals) interval.until_tick = first.tick + 1;
  scenario.signalIntervals.push(...["north", "west"].map(id => ({ signal_group_id: id, state: id === "north" ? "green" : "red",
    tick: first.tick + 1, until_tick: 241, source: "test" })));
  const events = simulate(scenario);
  const westEnteredOutlet = events.find(row => row.type === "lane_enter" && row.lane_id === "west:out");
  const northPassed = events.find(row => row.type === "signal_pass" && row.agent_id === "a-north-1");
  assert(westEnteredOutlet.tick < northPassed.tick);
  assert.equal(events.filter(row => row.type === "junction_pass").length, 1);
});

test("the paired junction comparison uses identical demand and finishes every trip through a restored signal", async () => {
  const { compareTaiwanJunction } = await import("./corridor-taiwan-junction-demo.mjs");
  const report = compareTaiwanJunction();
  const { steady, outage } = report.cases;
  assert.equal(steady.requested, 6);
  assert.equal(outage.requested, steady.requested);
  assert.equal(steady.completed, steady.requested);
  assert.equal(outage.completed, outage.requested);
  assert.equal(steady.footprint_audit.overlapping_frames, 0);
  assert.equal(outage.footprint_audit.overlapping_frames, 0);
  assert.deepEqual(outage.first_outage_passes.map(event => event.agent_id), ["major-priority", "minor-competing", "minor-later"]);
  assert.equal(outage.junction_stops, 2);
});

test("queued conflicting approaches take turns after a full stop, rotating only on actual crossing", t => {
  const batches = nativeCore && t.mock.method(nativeCore, "advanceCenteredRoadBatch");
  const scenario = queuedJunction();
  const waits = new Set();
  const events = simulate(scenario, ({ observation }) => {
    for (const agent of observation.agents) if (agent.wait_reason === "junction_alternation") waits.add(agent.id);
  });
  const passes = events.filter(event => event.type === "junction_pass");
  const alternating = passes.filter(event => event.control_mode === "congestion_alternation");
  assert.equal(passes.length, 18);
  assert(alternating.length >= 8, JSON.stringify(passes));
  assert(waits.size > 0);
  assert(alternating.slice(1, 8).every((event, index) => event.movement_id !== alternating[index].movement_id));
  const stopTimes = new Map(events.filter(event => event.type === "junction_stop").map(event => [event.agent_id, event.tick]));
  assert(alternating.every(event => stopTimes.get(event.agent_id) < event.tick));
  assert(alternating.some(event => event.movement_id === "west:through"));
  for (const rows of [scenario.map.movements, scenario.map.unsignalized_junctions[0].approaches, scenario.arrivals]) rows.reverse();
  assert.deepEqual(simulate(scenario).filter(event => event.type === "junction_pass"), passes);
  if (batches) assert(batches.mock.callCount() > 0, "the unsignalized junction should use the native road batch");
});

test("an outlet blockage skips that approach and it re-enters rotation after clearance", () => {
  const events = simulate(queuedJunction({ blockedExit: true }));
  const passes = events.filter(event => event.type === "junction_pass");
  const beforeClearance = passes.filter(event => event.tick < 310);
  assert(beforeClearance.length >= 4);
  assert(beforeClearance.every(event => event.movement_id === "west:through"));
  assert.equal(passes.find(event => event.tick >= 310)?.movement_id, "north:through");
  assert.equal(passes.find(event => event.tick >= 310)?.control_mode, "congestion_alternation");
  assert.equal(passes.length, 18);
});

test("single vehicles on either approach keep ordinary road priority with alternation configured", () => {
  const scenario = junction({ major: "west" });
  scenario.map.unsignalized_junctions[0].congestion_alternation = {};
  const events = simulate(scenario);
  const passes = events.filter(event => event.type === "junction_pass");
  assert.deepEqual(passes.map(event => event.agent_id), ["d-west-1", "a-north-1"]);
  assert(passes.every(event => event.control_mode === undefined));
  assert.deepEqual(events.filter(event => event.type === "junction_stop").map(event => event.agent_id), ["a-north-1"]);
});

test("congestion alternation only accepts a queue count of at least two and a window within the lookahead", () => {
  const scenario = queuedJunction();
  const group = scenario.map.unsignalized_junctions[0];
  for (const thresholds of [{ min_queued_vehicles_per_approach: 1 }, { queue_distance_m: 50 }]) {
    group.congestion_alternation = thresholds;
    assert.throws(() => new CorridorWorld().reset(scenario), /congestion alternation thresholds/);
  }
});

test("the twenty-minute T-junction benchmark exposes both starvation and its throughput tradeoff", async () => {
  const { compareJunctionCongestion } = await import("./corridor-junction-congestion-demo.mjs");
  const report = compareJunctionCongestion();
  const { fixed, alternating } = report.cases;
  assert.equal(report.duration_s, 1200);
  assert.equal(fixed.by_approach.north.passed_during_demand, 0);
  assert(alternating.by_approach.north.passed_during_demand >= 20);
  assert(alternating.by_approach.west.passed_during_demand < fixed.by_approach.west.passed_during_demand);
  for (const result of [fixed, alternating]) {
    assert.equal(result.completed, 296);
    assert.equal(result.footprint_audit.overlapping_frames, 0);
  }
});
