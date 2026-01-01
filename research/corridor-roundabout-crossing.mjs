import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const STEP_NS = 100_000_000;
const DURATION = 550;
const RADIUS = 16;
const EXIT_X = 22;
const BIKE_Y = 17;
const WALK_Y = 22;
const ROAD_WIDTH = 3.5;
const CYCLE_WIDTH = 2;
const WALK_WIDTH = 2;
// G27 1b (controller decision Q2, roundabout :17): the cycle approach starts 20 m further upstream and bike-1 is admitted at tick 50, 17 m before the crossing, from rest (it was admitted at tick 96,
// stopped at the end of a 10 m lane with the car 0.45 m before the crossing, so no braking at capability could yield). The car now meets the crossing-priority yield while it can still stop.
const CYCLE_START_X = -11;
const CASES = {
  "cycle-priority": { traffic_side: "right-hand", crossing_priority: "bicycle" },
  "motor-priority": { traffic_side: "right-hand", crossing_priority: "motor" },
  "left-cycle-priority": { traffic_side: "left-hand", crossing_priority: "bicycle" },
};

const point = (x, y) => [x, y, 0];
const circlePoint = degrees => point(...[Math.cos, Math.sin].map(trig =>
  Number((RADIUS * trig(degrees * Math.PI / 180)).toFixed(8))));
const arc = (from, to) => Array.from({ length: Math.ceil((to - from) / 5) + 1 }, (_, index) => circlePoint(Math.min(from + index * 5, to)));

function lane(id, centerline_m, successors, use = "road") {
  return { id, centerline_m, successors, width_m: use === "cycle" ? CYCLE_WIDTH : ROAD_WIDTH,
    speed_limit_mps: use === "cycle" ? 4 : 5.5, allowed_types: [use === "cycle" ? "bicycle" : "car"],
    ...(use === "ring" && { source_junction: "roundabout", source_lane_count: 1 }) };
}

function movement(id, incoming_lane_id, outgoing_lane_id, path_m) {
  return { id, incoming_lane_id, outgoing_lane_id, path_m };
}

function yieldAt(id, movement_id, priority, min_gap_s, priority_lookahead_m) {
  return { id, movement_id, priority_movement_ids: [priority], min_gap_s, priority_lookahead_m };
}

export function createRoundaboutCrossingScenario(name) {
  requireValid(Object.hasOwn(CASES, name), `Expected a roundabout case from ${Object.keys(CASES).join(", ")}`);
  const { traffic_side: trafficSide, crossing_priority: priority } = CASES[name];
  const approachEnd = point(-2, -19);
  const receivingStart = point(EXIT_X, 5), receivingEnd = point(EXIT_X, 14), receivingRelease = point(EXIT_X, 27);
  const bicycleEnd = point(19, BIKE_Y), bicycleRelease = point(26, BIKE_Y);
  const ringIn = arc(20, 270);
  const ringLength = ringIn.slice(1).reduce((sum, [x, y], index) =>
    sum + Math.hypot(x - ringIn[index][0], y - ringIn[index][1]), 0);
  const map = {
    topology_version: "connected-3d-v1",
    lanes: [
      lane("approach", [point(-54, -20), point(-12, -20), approachEnd], ["ring-to-exit"]),
      lane("ring-to-merge", ringIn, ["ring-to-exit"], "ring"),
      lane("ring-to-exit", arc(285, 360), ["ring-to-merge", "receiving"], "ring"),
      lane("receiving", [receivingStart, receivingEnd], ["road-out"]),
      lane("road-out", [receivingRelease, point(EXIT_X, 58)], []),
      lane("cycle-in", [point(CYCLE_START_X, BIKE_Y), bicycleEnd], ["cycle-out"], "cycle"),
      lane("cycle-out", [bicycleRelease, point(43, BIKE_Y)], [], "cycle"),
    ],
    movements: [
      movement("enter-ring", "approach", "ring-to-exit", [approachEnd, point(1, -18.6), point(3.5, -17.2), circlePoint(285)]),
      movement("continue-ring", "ring-to-merge", "ring-to-exit", arc(270, 285)),
      movement("close-ring", "ring-to-exit", "ring-to-merge", arc(0, 20)),
      movement("exit-ring", "ring-to-exit", "receiving", [circlePoint(360), point(16.3, 1.6), point(17.9, 3.5),
        point(20.4, 4), receivingStart]),
      movement("motor-cross", "receiving", "road-out", [receivingEnd, receivingRelease]),
      movement("cycle-cross", "cycle-in", "cycle-out", [bicycleEnd, bicycleRelease]),
    ],
    stop_lines: [], signal_groups: [],
    crosswalks: [{ id: "exit-crosswalk", path_m: [point(17, WALK_Y), point(27, WALK_Y)], conflict_movement_ids: ["motor-cross"] }],
    yield_rules: [
      { ...yieldAt("ring-priority", "enter-ring", "continue-ring", 3, 24), priority_lookahead_mode: "roundabout" },
      priority === "bicycle" ? yieldAt("crossing-priority", "motor-cross", "cycle-cross", 2.5, 14) :
        yieldAt("crossing-priority", "cycle-cross", "motor-cross", 2.5, 14),
    ],
  };
  if (trafficSide === "left-hand") {
    const mirror = line => line.map(([x, y, z]) => [-x, y, z]);
    for (const row of map.lanes) row.centerline_m = mirror(row.centerline_m);
    for (const row of map.movements) row.path_m = mirror(row.path_m);
    for (const row of map.crosswalks) row.path_m = mirror(row.path_m);
  }
  const car = (id, tick, start_lane_id, entry_front_s_m, entry_speed_mps = 5.5) => ({ id,
    type: "car", tick, start_lane_id, end_lane_id: "road-out", entry_front_s_m, entry_speed_mps, desired_mps: 5.5 });
  const bike = (id, tick) => ({ id, type: "bicycle", tick, start_lane_id: "cycle-in", end_lane_id: "cycle-out",
    entry_front_s_m: 4, entry_speed_mps: 4, desired_mps: 4 });
  return {
    manifest: { schema_version: "0.1", scenario_id: `synthetic-roundabout-crossing-${name}`, site_id: "synthetic-roundabout-crossing",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: DURATION,
      source: { dataset: "synthetic", recording_id: name }, closed_loop: { model: "lane-following-v1" } },
    map,
    arrivals: [car("circulating-1", 1, "ring-to-merge", ringLength - 10), car("entering-1", 1, "approach", 51.8, 0),
      car("entering-2", 10, "approach", 38), car("entering-3", 20, "approach", 28),
      { ...bike("bike-1", 50), entry_front_s_m: 12, entry_speed_mps: 0 },
      { ...bike("bike-2", 210), entry_front_s_m: 10 + 9 - CYCLE_START_X, entry_speed_mps: 0 }],
    pedestrians: [{ id: "walker-1", tick: 138, crosswalk_id: "exit-crosswalk", speed_mps: 1.4 }],
  };
}

function conflictOccupancies(side) {
  const x = side === "left-hand" ? -EXIT_X : EXIT_X;
  const area = (y, width) => footprint({ position_m: [x, y], yaw_rad: 0, length_m: ROAD_WIDTH, width_m: width });
  const zones = [
    { id: "motor_cycle", area: area(BIKE_Y, CYCLE_WIDTH), types: ["car", "bicycle"], visits: [] },
    { id: "motor_walk", area: area(WALK_Y, WALK_WIDTH), types: ["car", "pedestrian"], visits: [] },
  ];
  const active = new Map();
  function step(tick, agents) {
    for (const zone of zones) {
      for (const agent of agents) {
        if (!zone.types.includes(agent.type) || !footprintsOverlap(footprint(agent), zone.area)) continue;
        const key = `${zone.id}:${agent.id}`;
        let entry = active.get(key);
        if (entry?.last_tick !== tick - 1) {
          entry = { id: agent.id, type: agent.type, first_tick: tick, last_tick: tick };
          zone.visits.push(entry);
          active.set(key, entry);
        }
        entry.last_tick = tick;
      }
    }
  }
  return { step, result() {
    return Object.fromEntries(zones.map(({ id, types: [first, second], visits }) => {
      visits.sort((a, b) => a.first_tick - b.first_tick || a.id.localeCompare(b.id));
      const motor = visits.filter(row => row.type === first), crossing = visits.filter(row => row.type === second);
      const gaps = motor.flatMap(a => crossing.map(b => Math.max(a.first_tick - b.last_tick, b.first_tick - a.last_tick)));
      return [id, { minimum_separation_ticks: gaps.length ? Math.min(...gaps) : null, visits }];
    }));
  } };
}

function measure(name, scenario) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true, includeCrosswalks: true, includeSameSection: true,
    captureWitnesses: true, sweptActor: () => true });
  const occupancy = conflictOccupancies(CASES[name].traffic_side);
  const queue = { receiving_peak_stopped: 0, receiving_wait_ticks: {}, ring_wait_ticks: {}, ring_waiting_ids: [],
    ring_and_receiving_wait_frames: 0 };
  const ringWaiters = new Set();
  const yields = [];
  const types = new Map(scenario.arrivals.map(({ id, type }) => [id, type]));
  for (const { id } of scenario.pedestrians) types.set(id, "pedestrian");
  const completed = { car: 0, bicycle: 0, pedestrian: 0 };
  const trips = new Map([...scenario.arrivals, ...scenario.pedestrians].map(({ id, tick }) => [id,
    { id, type: types.get(id), request_tick: tick, spawn_tick: null, completion_tick: null }]));
  audit.step(world.reset(scenario).agents);
  let frame;
  do {
    frame = world.step();
    const { agents, tick } = frame.observation;
    audit.step(agents);
    occupancy.step(tick, agents);
    const stopped = agents.filter(agent => Math.hypot(...agent.velocity_mps) <= 0.1);
    const onReceiving = stopped.filter(agent => agent.lane_id === "receiving");
    queue.receiving_peak_stopped = Math.max(queue.receiving_peak_stopped, onReceiving.length);
    for (const agent of onReceiving) {
      if (agent.wait_reason) queue.receiving_wait_ticks[agent.wait_reason] = (queue.receiving_wait_ticks[agent.wait_reason] ?? 0) + 1;
    }
    const queuedOnRing = stopped.filter(agent => agent.lane_id === "ring-to-exit" && agent.wait_reason);
    if (queuedOnRing.length && onReceiving.some(agent => agent.wait_reason)) queue.ring_and_receiving_wait_frames++;
    for (const agent of queuedOnRing) {
      ringWaiters.add(agent.id);
      queue.ring_wait_ticks[agent.wait_reason] = (queue.ring_wait_ticks[agent.wait_reason] ?? 0) + 1;
    }
    for (const event of frame.events) {
      const trip = trips.get(event.agent_id);
      if (event.type === "spawn") trip.spawn_tick = event.tick;
      if (event.type === "yield_wait") yields.push(event);
      if (event.type !== "despawn" || !["route_completed", "crosswalk_cleared"].includes(event.reason)) continue;
      completed[trip.type]++;
      trip.completion_tick = event.tick;
    }
  } while (!frame.done);
  queue.ring_waiting_ids = [...ringWaiters].sort();
  const clearance = occupancy.result();
  return { ...CASES[name], demand_sha256: demandHash(scenario), completed, trips: [...trips.values()], queue, yields, clearance,
    crossing_order: clearance.motor_cycle.visits.map(({ id, type, first_tick }) => ({ id, type, first_tick })),
    footprint_audit: audit.result() };
}

const demandHash = ({ arrivals, pedestrians }) => createHash("sha256").update(JSON.stringify({ arrivals, pedestrians })).digest("hex");

export function compareRoundaboutCrossings() {
  const cases = Object.fromEntries(Object.keys(CASES).map(name => [name, measure(name, createRoundaboutCrossingScenario(name))]));
  const demand_sha256 = cases["cycle-priority"].demand_sha256;
  requireValid(Object.values(cases).every(row => row.demand_sha256 === demand_sha256), "Expected identical roundabout demand");
  return { experiment: "synthetic-roundabout-crossing", step_ms: STEP_NS / 1e6, duration_ticks: DURATION, demand_sha256, cases };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    if (values.export !== undefined) {
      requireValid(values.case !== undefined, "Specify --case with --export");
      console.log(await writeCorridorPackage(createRoundaboutCrossingScenario(values.case), values.export));
    } else {
      const result = values.case === undefined ? compareRoundaboutCrossings() : measure(values.case, createRoundaboutCrossingScenario(values.case));
      console.log(JSON.stringify(report = result, null, 2));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(values.case, createRoundaboutCrossingScenario(values.case))),
      // completed[trip.type]++ in measure: completions per agent type.
      units: { completed: "count" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
