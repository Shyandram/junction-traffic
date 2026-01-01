import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pickIn, resultJsonOption, writeResultJson } from "./result-json.mjs";

const CASES = new Map([["single", { capacity: 1 }], ["double", { capacity: 2 }],
  ["blocked-exit", { capacity: 2, blockedExit: true }], ["mirrored", { capacity: 2, mirrored: true }],
  ["wide-centered", { alignment: "centered" }], ["wide-centered-blocked", { alignment: "centered", blockedExit: true }],
  ["staggered", { alignment: "staggered" }], ["staggered-blocked", { alignment: "staggered", blockedExit: true }]]);
const PARALLEL_CASES = new Map([["parallel-two", { capacity: 1, parallel: true }],
  ["parallel-four", { capacity: 2, parallel: true }], ["parallel-blocked", { capacity: 2, parallel: true, blockedExit: true }],
  ["parallel-walk", { capacity: 2, parallel: true, pedestrianCrossing: true }]]);
const QUEUE_CASES = new Map([["queue-fixed", false], ["queue-adaptive", true]]);
const FIRST_RELEASE_TICK = 115;

/**
 * `durationTicks` (default 900) is the run length, longer when the delayed cycles need it to finish every trip.
 * `delayTicks` (default 0, the original scene) moves the exit green and its cycle later by that many ticks: the exit (ew) signal is red
 * until FIRST_RELEASE_TICK + delayTicks and the cycle is 200 + delayTicks long. G27 1b Ruling 1b-V: under leader-braking-v1 a rider
 * approaches a stopped vehicle earlier and more gently, so it reaches its slot centre later; the twin scenes give it the time.
 */
export function createWaitingAreaScenario(capacity = 2, { delayTicks = 0, durationTicks = 900 } = {}) {
  const lane = (id, points, successors = [], types = ["motorcycle"]) => ({ id, centerline_m: points,
    successors, allowed_types: types, width_m: types.includes("car") ? 3.4 : 1.4 });
  const movement = (id, incoming_lane_id, outgoing_lane_id, path_m, conflicts = []) => ({ id, incoming_lane_id, outgoing_lane_id,
    path_m, conflict_movement_ids: conflicts });
  const stop = (id, lane_id, line_m) => ({ id, lane_id, line_m });
  const group = (id, movement_ids, stop_line_ids) => ({ id, movement_ids, stop_line_ids });
  const map = { topology_version: "connected-3d-v1", lanes: [
    lane("approach", [[7, -42, 0], [7, -12, 0]], ["holding"]),
    lane("holding", [[7, 0, 0], [7, 8, 0]], ["out"]),
    lane("out", [[-14, 11, 0], [-32, 11, 0]]),
    lane("cross-in", [[-22, -4, 0], [-8, -4, 0]], ["cross-out"], ["car"]),
    lane("cross-out", [[16, -4, 0], [36, -4, 0]], [], ["car"]),
  ], movements: [
    movement("first", "approach", "holding", [[7, -12, 0], [7, 0, 0]], ["cross"]),
    movement("second", "holding", "out", [[7, 8, 0], [6.6, 9.5, 0], [5.5, 10.6, 0], [4, 11, 0], [-14, 11, 0]]),
    movement("cross", "cross-in", "cross-out", [[-8, -4, 0], [16, -4, 0]], ["first"]),
  ], stop_lines: [
    stop("first-line", "approach", [[6.3, -12, 0], [7.7, -12, 0]]),
    stop("second-line", "holding", [[6.3, 8, 0], [7.7, 8, 0]]),
    stop("cross-line", "cross-in", [[-8, -6, 0], [-8, -2, 0]]),
  ], signal_groups: [group("ns", ["first"], ["first-line"]), group("ew", ["second", "cross"], ["second-line", "cross-line"])],
  waiting_areas: [{ id: "box", capacity, allowed_types: ["motorcycle"], polygon_m: [[6.3, 0, 0], [7.7, 0, 0], [7.7, 8, 0], [6.3, 8, 0]],
    slot_centers_m: [[7, 6, 0], [7, 3, 0]], entry_movement_id: "first", exit_movement_id: "second",
    entry_signal_group_id: "ns", exit_signal_group_id: "ew" }] };
  const manifest = { schema_version: "0.1", scenario_id: `common-hook-${capacity}`, site_id: "synthetic", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: durationTicks, source: { dataset: "synthetic", recording_id: "waiting-area-capacity" },
    closed_loop: { model: "lane-following-v1" } };
  const arrivals = [1, 12, 25, 42].map((tick, index) => ({ id: `m${index}`, type: "motorcycle", tick, start_lane_id: "approach", end_lane_id: "out",
    entry_front_s_m: 24, entry_speed_mps: 3, desired_mps: 5 }));
  arrivals.push({ id: "crossing-car", type: "car", tick: 95, start_lane_id: "cross-in", end_lane_id: "cross-out", desired_mps: 6 });
  const signalIntervals = [];
  const cycle = 200 + delayTicks, release = FIRST_RELEASE_TICK + delayTicks;
  for (let tick = 0; tick < durationTicks; tick += cycle) {
    for (const [signal_group_id, parts] of [["ns", [[0, 80, "green"], [80, cycle, "red"]]],
      ["ew", [[0, release, "red"], [release, 181 + delayTicks, "green"], [181 + delayTicks, cycle, "red"]]]]) {
      for (const [from, to, state] of parts) signalIntervals.push({ signal_group_id, tick: tick + from, until_tick: tick + to, state, source: "synthetic" });
    }
  }
  return { manifest, map, arrivals, signalIntervals };
}

export function createStaggeredWaitingAreaScenario(staggered = true, options) {
  const scenario = createWaitingAreaScenario(2, options);
  const box = scenario.map.waiting_areas[0];
  scenario.map.lanes.find(lane => lane.id === "holding").width_m = 2.4;
  box.polygon_m = [[5.8, 0, 0], [8.2, 0, 0], [8.2, 8, 0], [5.8, 8, 0]];
  if (staggered) box.slot_centers_m = [[6.75, 6, 0], [7.3, 3, 0]];
  return scenario;
}

export function createParallelWaitingAreaScenario(capacity = 2, options) {
  const scenario = createWaitingAreaScenario(capacity, options);
  const { map } = scenario;
  const [approach, holding, out] = map.lanes;
  const [first, second] = map.movements;
  map.lanes.push({ ...approach, id: "approach-east", centerline_m: [[10, -42, 0], [10, -12, 0]], successors: ["holding-east"] },
    { ...holding, id: "holding-east", centerline_m: [[10, 0, 0], [10, 8, 0]], successors: ["out-east"] },
    { ...out, id: "out-east", centerline_m: [[-14, 16, 0], [-32, 16, 0]] });
  map.movements.push({ ...first, id: "first-east", incoming_lane_id: "approach-east", outgoing_lane_id: "holding-east",
    path_m: [[10, -12, 0], [10, 0, 0]] },
  { ...second, id: "second-east", incoming_lane_id: "holding-east", outgoing_lane_id: "out-east",
    path_m: [[10, 8, 0], [10, 13, 0], [9.5, 14.5, 0], [8.5, 15.5, 0], [7, 16, 0], [-14, 16, 0]] });
  map.stop_lines.push({ id: "first-line-east", lane_id: "approach-east", line_m: [[9.3, -12, 0], [10.7, -12, 0]] },
    { id: "second-line-east", lane_id: "holding-east", line_m: [[9.3, 8, 0], [10.7, 8, 0]] });
  for (const [signal, movement, line] of [["ns", "first-east", "first-line-east"], ["ew", "second-east", "second-line-east"]]) {
    const group = map.signal_groups.find(row => row.id === signal);
    group.movement_ids.push(movement);
    group.stop_line_ids.push(line);
  }
  const { slot_centers_m, capacity: channelCapacity, entry_movement_id, exit_movement_id, ...box } = map.waiting_areas[0];
  map.waiting_areas[0] = { ...box, polygon_m: [[6.3, 0, 0], [10.7, 0, 0], [10.7, 8, 0], [6.3, 8, 0]], channels: [
    { id: "west", entry_movement_id, exit_movement_id, slot_centers_m, capacity: channelCapacity },
    { id: "east", entry_movement_id: "first-east", exit_movement_id: "second-east", slot_centers_m: [[10, 6, 0], [10, 3, 0]], capacity: channelCapacity },
  ] };
  for (const arrival of [scenario.arrivals[1], scenario.arrivals[3]]) {
    Object.assign(arrival, { start_lane_id: "approach-east", end_lane_id: "out-east" });
  }
  return scenario;
}

export function createQueueWaitingAreaScenario(adaptive) {
  const scenario = createParallelWaitingAreaScenario(1);
  const { map } = scenario;
  const lane = (id, points, successors) => ({ id, centerline_m: points, successors, width_m: 1.4, allowed_types: ["motorcycle"] });
  map.lanes.push(lane("feeder", [[8.5, -66, 0], [8.5, -44, 0]], ["approach", "approach-east"]),
    lane("sink", [[-38, 13.5, 0], [-65, 13.5, 0]], []));
  for (const row of map.lanes.filter(l => l.id === "out" || l.id === "out-east")) row.successors = ["sink"];
  for (const [incoming_lane_id, outgoing_lane_id] of [["feeder", "approach"], ["feeder", "approach-east"], ["out", "sink"], ["out-east", "sink"]]) {
    const start = map.lanes.find(row => row.id === incoming_lane_id).centerline_m.at(-1);
    const end = map.lanes.find(row => row.id === outgoing_lane_id).centerline_m[0];
    map.movements.push({ id: `${incoming_lane_id}-${outgoing_lane_id}`, incoming_lane_id, outgoing_lane_id, path_m: [start, end] });
  }
  map.path_conflicts = [{ id: "sink-merge", paths: ["out", "out-east"].map(id => [
    { lane_id: id, start_s_m: 14, end_s_m: 18 }, { movement_id: `${id}-sink`, start_s_m: 0, end_s_m: 6.5 },
  ]) }];
  if (adaptive) map.waiting_areas[0].queue_choice_lane_id = "feeder";
  scenario.arrivals = [1, 14, 27, 40].map((tick, index) => ({ id: `r${index}`, tick, type: "motorcycle", start_lane_id: "feeder",
    end_lane_id: "sink", entry_front_s_m: 9, entry_speed_mps: 5, desired_mps: 8 }));
  return scenario;
}

function scenarioFor(name, { delayTicks = 0, durationTicks = 900, behaviourLegacy } = {}) {
  const settings = CASES.get(name) ?? PARALLEL_CASES.get(name);
  requireValid(settings || QUEUE_CASES.has(name), `Unknown waiting area case: ${name}`);
  const options = { delayTicks, durationTicks };
  const scenario = QUEUE_CASES.has(name) ? createQueueWaitingAreaScenario(QUEUE_CASES.get(name)) :
    settings.alignment ? createStaggeredWaitingAreaScenario(settings.alignment === "staggered", options) :
    settings.parallel ? createParallelWaitingAreaScenario(settings.capacity, options) : createWaitingAreaScenario(settings.capacity, options);
  scenario.manifest.scenario_id = `common-hook-${name}`;
  if (behaviourLegacy !== undefined) scenario.manifest.closed_loop.behaviour_legacy = behaviourLegacy;
  if (settings?.blockedExit) scenario.closures = [{ lane_id: "out", tick: 100 + delayTicks, until_tick: 152 + delayTicks }];
  if (settings?.pedestrianCrossing) {
    scenario.map.crosswalks = [{ id: "east-walk", path_m: [[0, 13, 0], [0, 19, 0]], conflict_movement_ids: ["second-east"] }];
    scenario.pedestrians = [{ id: "walker", crosswalk_id: "east-walk", tick: 105 + delayTicks, speed_mps: 1.5 }];
  }
  if (settings?.mirrored) {
    const { map } = scenario;
    const box = map.waiting_areas[0];
    for (const polyline of [...map.lanes.map(lane => lane.centerline_m), ...map.movements.map(row => row.path_m),
      ...map.stop_lines.map(row => row.line_m), box.polygon_m, box.slot_centers_m]) {
      for (const point of polyline) point[0] = -point[0];
    }
  }
  return scenario;
}

function measure(scenario, firstRelease = FIRST_RELEASE_TICK) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, includeCrosswalks: true, sweptActor: () => true });
  world.reset(scenario);
  const lifecycle = [], choices = [], exits = {}, pedestrianExits = {};
  let frame, requested = 0, reservedPeak = 0, stoppedPeak = 0, blockedFrames = 0, capacityWaitVehicleTicks = 0;
  do {
    frame = world.step();
    const { observation, events } = frame;
    for (const row of events) {
      if (row.type === "arrival_requested" || row.type === "pedestrian_requested") requested++;
      if (row.type === "despawn") (row.agent_type === "pedestrian" ? pedestrianExits : exits)[row.agent_id] = row.tick;
      if (row.type.startsWith("box_")) lifecycle.push(row);
      if (row.type === "waiting_area_channel_choice") choices.push(row);
    }
    const { slots } = observation.waiting_areas.box;
    reservedPeak = Math.max(reservedPeak, slots.filter(row => row.agent_id !== null).length);
    stoppedPeak = Math.max(stoppedPeak, slots.filter(row => row.stage === "waiting").length);
    if (slots[0].agent_id && observation.agents.find(row => row.id === slots[0].agent_id)?.wait_reason === "closure") blockedFrames++;
    capacityWaitVehicleTicks += observation.agents.filter(row => row.wait_reason === "waiting_area_full").length;
    const pending = Object.values(observation.pending).reduce((sum, count) => sum + count, 0);
    requireValid(requested === pending + observation.agents.length + Object.keys(exits).length + Object.keys(pedestrianExits).length,
      `Unbalanced waiting area demand at tick ${observation.tick}`);
    audit.step(observation.agents);
  } while (!frame.done);
  requireValid(Object.keys(exits).length === scenario.arrivals.length && Object.keys(pedestrianExits).length === (scenario.pedestrians?.length ?? 0),
    "All waiting area trips must finish");
  return { demand_sha256: createHash("sha256").update(JSON.stringify(scenario.arrivals)).digest("hex"),
    first_wave_stopped: lifecycle.filter(row => row.type === "box_enter" && row.tick <= firstRelease).map(row => row.agent_id),
    reserved_peak: reservedPeak, stopped_peak: stoppedPeak, blocked_frames: blockedFrames,
    capacity_wait_vehicle_seconds: capacityWaitVehicleTicks * scenario.manifest.step_ns / 1e9,
    lifecycle, exits, ...(choices.length && { choices }), ...(scenario.pedestrians && { pedestrian_exits: pedestrianExits }), footprint_audit: audit.result() };
}

/** `delayTicks` and `behaviourLegacy` (both default to the original scenes) are for the G27 1b twins; see createWaitingAreaScenario. */
export function compareWaitingAreas({ delayTicks = 0, durationTicks = 900, behaviourLegacy } = {}) {
  const options = { delayTicks, durationTicks, behaviourLegacy };
  const run = name => measure(scenarioFor(name, options), FIRST_RELEASE_TICK + delayTicks);
  return { study: "synthetic-corridor-waiting-area-v1", step_ns: 100_000_000,
    cases: Object.fromEntries([...CASES.keys()].map(name => [name, run(name)])),
    parallel_cases: Object.fromEntries([...PARALLEL_CASES.keys()].map(name => [name, run(name)])),
    queue_cases: Object.fromEntries([...QUEUE_CASES.keys()].map(name => [name, run(name)])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    requireValid(values.export || values.case === undefined, "Use --case with --export");
    if (values.export) console.log(await writeCorridorPackage(scenarioFor(values.case ?? "double"), values.export));
    else console.log(JSON.stringify(report = compareWaitingAreas(), null, 2));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pickIn(compareWaitingAreas(), ["cases", "parallel_cases", "queue_cases"], values.case ?? "double")),
      // A queue-choice candidate's capacity is its waiting area's slot count (corridor-waiting-queue-choice.mjs).
      units: { capacity: "count" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

