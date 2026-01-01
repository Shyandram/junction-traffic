import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const cases = ["baseline", "two-trains", "short-storage", "late-warning"];
const preemptionCases = ["preemption-off", "preemption-on"];
const noticeCases = ["short-simultaneous", "short-advance"];
const entryHoldCases = ["entry-hold-off", "entry-hold-on"];
const trains = [
  { id: "first-train", warning_tick: 15, enter_tick: 75, exit_tick: 110, reopen_tick: 130 },
  { id: "second-train", warning_tick: 105, enter_tick: 138, exit_tick: 155, reopen_tick: 165 },
];

export function createRailCrossingScene(schedule) {
  const lane = (id, from, until, z, successors = []) => ({ id, centerline_m: [[from, 0, z], [until, 0, z]],
    width_m: 3.5, allowed_types: ["car", "heavy_vehicle"], successors });
  return {
    manifest: { schema_version: "0.1", scenario_id: "rail-crossing", site_id: "synthetic-level-crossing", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 500, closed_loop: { model: "lane-following-v1" },
      source: { dataset: "synthetic", recording_id: "rail-crossing" } },
    arrivals: [], map: {
      topology_version: "connected-3d-v1", lanes: [lane("before", 0, 30, 0, ["after"]), lane("after", 40, 90, 0), lane("overpass", 0, 90, 8)],
      movements: [{ id: "across", incoming_lane_id: "before", outgoing_lane_id: "after", path_m: [[30, 0, 0], [40, 0, 0]] }],
      signal_groups: [], stop_lines: [], rail_crossings: [{ id: "rail", movement_ids: ["across"], exit_buffer_m: 1, trains: schedule }],
    },
  };
}

export function createRailCrossingDemo(variant) {
  if (preemptionCases.includes(variant)) return createRailPreemptionDemo(variant === "preemption-on");
  if (noticeCases.includes(variant)) return createRailNoticeDemo(variant);
  if (entryHoldCases.includes(variant)) return createRailEntryHoldDemo(variant === "entry-hold-on");
  requireValid(cases.includes(variant), `Expected one of ${[...cases, ...preemptionCases, ...noticeCases, ...entryHoldCases].join(", ")}`);
  const late = { id: "early-arrival", warning_tick: 11, enter_tick: 20, exit_tick: 26, reopen_tick: 30 };
  const scene = createRailCrossingScene(variant === "late-warning" ? [late] : variant === "two-trains" ? trains : []);
  scene.manifest.scenario_id = `rail-crossing-${variant}`;
  scene.manifest.source.recording_id = variant;
  scene.map.rail_crossings[0].approach_speed_mps = 15 / 3.6;
  scene.arrivals = [
    ["lead-car", 1, "car", "before", "after", 29],
    ["following-truck", 21, "heavy_vehicle", "before", "after", 23],
    ["bridge-car", 21, "car", "overpass", "overpass", 26],
  ].map(([id, tick, type, start_lane_id, end_lane_id, entry_front_s_m]) => ({
    id, tick, type, start_lane_id, end_lane_id, entry_front_s_m, entry_speed_mps: 4, desired_mps: 6,
  }));
  if (variant === "short-storage") scene.map.roadside_stops = [{ id: "exit-obstruction", lane_id: "after", type: "car", s_m: 11,
    lateral_offset_m: 0, kind: "obstruction", clear_tick: 100 }];
  return scene;
}

export function createRailPreemptionDemo(enabled) {
  const scene = createRailCrossingScene([
    trains[0], { ...trains[1], enter_tick: 148, exit_tick: 170, reopen_tick: 185 },
  ]);
  const variant = enabled ? "preemption-on" : "preemption-off";
  scene.manifest.scenario_id = `rail-crossing-${variant}`;
  scene.manifest.source.recording_id = variant;
  const after = scene.map.lanes.find(lane => lane.id === "after");
  after.centerline_m[1][0] = 46;
  after.successors = ["beyond"];
  const addLane = (id, centerline_m, successors = []) => scene.map.lanes.push({ ...after, id, centerline_m, successors });
  addLane("beyond", [[50, 0, 0], [90, 0, 0]]);
  addLane("cross-in", [[48, -35, 0], [48, -2, 0]], ["cross-out"]);
  addLane("cross-out", [[48, 2, 0], [48, 35, 0]]);
  scene.map.movements.push({ id: "junction-exit", incoming_lane_id: "after", outgoing_lane_id: "beyond",
    path_m: [[46, 0, 0], [50, 0, 0]], conflict_movement_ids: ["junction-cross"] },
  { id: "junction-cross", incoming_lane_id: "cross-in", outgoing_lane_id: "cross-out", path_m: [[48, -2, 0], [48, 2, 0]] });
  scene.map.stop_lines.push({ id: "exit-stop", lane_id: "after", line_m: [[46, -1.75, 0], [46, 1.75, 0]] },
    { id: "cross-stop", lane_id: "cross-in", line_m: [[46.25, -2, 0], [49.75, -2, 0]] });
  scene.map.signal_groups.push({ id: "exit-light", movement_ids: ["junction-exit"], stop_line_ids: ["exit-stop"] },
    { id: "cross-light", movement_ids: ["junction-cross"], stop_line_ids: ["cross-stop"] });
  scene.signalIntervals = [
    ["exit-light", "green", 0, 10], ["exit-light", "yellow", 10, 14], ["exit-light", "red", 14, 230], ["exit-light", "green", 230, 500],
    ["cross-light", "red", 0, 14], ["cross-light", "green", 14, 225], ["cross-light", "yellow", 225, 230], ["cross-light", "red", 230, 500],
  ].map(([signal_group_id, state, tick, until_tick]) => ({ signal_group_id, state, tick, until_tick, source: "synthetic" }));
  if (enabled) scene.map.rail_crossings[0].signal_preemption = { clearance_signal_group_id: "exit-light",
    hold_signal_group_ids: ["cross-light"], yellow_ticks: 5, transfer_all_red_ticks: 5, release_all_red_ticks: 5 };
  scene.arrivals = [
    ["clearing-truck", 1, "heavy_vehicle", "before", "beyond", 29],
    ["waiting-car", 21, "car", "before", "beyond", 24],
    ["cross-car", 40, "car", "cross-in", "cross-out", 20],
    ["bridge-car", 21, "car", "overpass", "overpass", 26],
  ].map(([id, tick, type, start_lane_id, end_lane_id, entry_front_s_m]) => ({
    id, tick, type, start_lane_id, end_lane_id, entry_front_s_m, entry_speed_mps: 4, desired_mps: 6,
  }));
  return scene;
}

export function createRailNoticeDemo(variant) {
  requireValid(noticeCases.includes(variant), `Expected one of ${noticeCases.join(", ")}`);
  const scene = createRailPreemptionDemo(true);
  scene.manifest.scenario_id = `rail-crossing-${variant}`;
  scene.manifest.source.recording_id = variant;
  scene.map.rail_crossings[0].trains = [{ id: "short-warning", warning_tick: 34, enter_tick: 46, exit_tick: 80, reopen_tick: 90,
    ...(variant === "short-advance" && { preemption_tick: 15 }) }];
  return scene;
}

export function createRailEntryHoldDemo(enabled) {
  const scene = createRailNoticeDemo("short-advance");
  const variant = enabled ? "entry-hold-on" : "entry-hold-off";
  scene.manifest.scenario_id = `rail-crossing-${variant}`;
  scene.manifest.source.recording_id = variant;
  const { map } = scene;
  const parallel = ([x, y, z]) => [x, y + 3.5, z];
  for (const lane of map.lanes.filter(row => ["before", "after", "beyond"].includes(row.id))) {
    map.lanes.push({ ...lane, id: `${lane.id}-alt`, centerline_m: lane.centerline_m.map(parallel),
      successors: lane.successors.map(id => `${id}-alt`) });
  }
  for (const move of map.movements.filter(row => row.id !== "junction-cross")) {
    map.movements.push({ ...move, id: `${move.id}-alt`, incoming_lane_id: `${move.incoming_lane_id}-alt`,
      outgoing_lane_id: `${move.outgoing_lane_id}-alt`, path_m: move.path_m.map(parallel) });
  }
  map.lanes.find(row => row.id === "cross-out").centerline_m[0][1] = 6;
  map.movements.find(row => row.id === "junction-cross").path_m[1][1] = 6;
  const exitStop = map.stop_lines.find(row => row.id === "exit-stop");
  map.stop_lines.push({ id: "exit-stop-alt", lane_id: "after-alt", line_m: exitStop.line_m.map(parallel) });
  const exitSignal = map.signal_groups.find(row => row.id === "exit-light");
  exitSignal.movement_ids.push("junction-exit-alt");
  exitSignal.stop_line_ids.push("exit-stop-alt");
  const crossing = map.rail_crossings[0];
  crossing.movement_ids.push("across-alt");
  if (enabled) crossing.signal_preemption.hold_entry_movement_ids = ["across-alt"];
  scene.arrivals.push({ id: "late-car", tick: 25, type: "car", start_lane_id: "before-alt", end_lane_id: "beyond-alt",
    entry_front_s_m: 29.8, entry_speed_mps: 0.6, desired_mps: 6 });
  return scene;
}

function measure(variant) {
  const world = new CorridorWorld();
  const scene = createRailCrossingDemo(variant);
  const breakdown = { crossing_wait_vehicle_ticks: 0, storage_wait_vehicle_ticks: 0 };
  const entries = [], trainConflicts = [], exits = {};
  const preemptionPhases = [];
  let truckClearTick = null;
  let preSignalWaitTicks = 0;
  world.reset(scene);
  let frame;
  do {
    frame = world.step();
    for (const { id, wait_reason, position_m, length_m } of frame.observation.agents) {
      if (wait_reason === "rail_crossing") breakdown.crossing_wait_vehicle_ticks++;
      if (wait_reason === "downstream_queue") breakdown.storage_wait_vehicle_ticks++;
      if (wait_reason === "rail_pre_signal") preSignalWaitTicks++;
      if (id === "clearing-truck" && position_m[0] - length_m / 2 >= 40) truckClearTick ??= frame.observation.tick;
    }
    for (const event of frame.events) {
      if (event.type === "rail_crossing_enter") entries.push({ id: event.agent_id, tick: event.tick });
      if (event.type === "rail_crossing_train_conflict") trainConflicts.push(event);
      if (event.type === "rail_signal_preemption_phase") preemptionPhases.push({ tick: event.tick, phase: event.phase });
      if (event.type === "despawn" && event.reason === "route_completed") exits[event.agent_id] = event.tick;
    }
  } while (!frame.done);
  const entryHold = entryHoldCases.includes(variant);
  requireValid(Object.keys(exits).length === scene.arrivals.length && entries.length === (entryHold ? 3 : 2), `Incomplete ${variant} road trips`);
  return { variant, exits, entries, train_conflicts: trainConflicts, ...breakdown,
    ...((entryHold || preemptionCases.includes(variant) || noticeCases.includes(variant)) &&
      { truck_track_clear_tick: truckClearTick, preemption_phases: preemptionPhases }),
    ...(entryHold && { pre_signal_wait_vehicle_ticks: preSignalWaitTicks }) };
}

export function compareRailCrossings() {
  const results = cases.map(measure);
  const [control] = results;
  return results.map(run => ({ ...run, truck_delay_s: (run.exits["following-truck"] - control.exits["following-truck"]) / 10,
    overpass_delay_s: (run.exits["bridge-car"] - control.exits["bridge-car"]) / 10 }));
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, variant: { type: "string", default: "two-trains" },
      "compare-preemption": { type: "boolean" }, "compare-notice": { type: "boolean" }, "compare-entry-hold": { type: "boolean" } } });
    const matches = Object.entries({ "compare-preemption": preemptionCases, "compare-notice": noticeCases,
      "compare-entry-hold": entryHoldCases }).filter(([flag]) => values[flag]);
    requireValid(matches.length + Number(values.export !== undefined) <= 1,
      "Choose one comparison or export a single variant");
    const comparison = matches[0]?.[1];
    if (values.export !== undefined) console.log(await writeCorridorPackage(createRailCrossingDemo(values.variant), values.export));
    else console.log(JSON.stringify(report = comparison ? comparison.map(measure) : compareRailCrossings(), null, 2));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(values.variant)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
