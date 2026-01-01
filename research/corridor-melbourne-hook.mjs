import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createWaitingAreaScenario } from "./corridor-waiting-area-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const modes = ["signed", "unsigned", "no-bicycle-hook"];
const hookRoute = ["south-feeder", "approach", "holding", "out"];
const directRoute = ["south-feeder", "inner", "out"];
const turns = [
  { id: "car-turn", type: "car", tick: 1 },
  { id: "motorcycle-turn", type: "motorcycle", tick: 25 },
  { id: "bicycle-hook-choice", type: "bicycle", tick: 48 },
  { id: "bicycle-direct-choice", type: "bicycle", tick: 70 },
];
const targetGreen = 115;
const cycle = 240;

export function createMelbourneHookScenario(mode = "signed") {
  requireValid(modes.includes(mode), `Unknown Melbourne hook turn case: ${mode}`);
  const signed = mode === "signed";
  const vehicleTypes = ["car", "motorcycle", "bicycle"];
  const { map, manifest } = createWaitingAreaScenario(1);
  const [approach, holding, out] = map.lanes;
  const [, second, cross] = map.movements;
  const [box] = map.waiting_areas;
  for (const line of [...map.lanes.map(row => row.centerline_m), ...map.movements.map(row => row.path_m),
    ...map.stop_lines.map(row => row.line_m)]) {
    for (const point of line) point[0] = -point[0];
  }
  const hookTypes = signed ? vehicleTypes : ["bicycle"];
  for (const lane of [approach, holding]) {
    lane.allowed_types = hookTypes;
    lane.width_m = 3.4;
  }
  out.allowed_types = vehicleTypes;
  out.width_m = 3.4;
  box.allowed_types = hookTypes;
  box.require_new_exit_green = true;
  box.polygon_m = [[-8.7, 0, 0], [-5.3, 0, 0], [-5.3, 8, 0], [-8.7, 8, 0]];
  box.slot_centers_m = [[-7, 5, 0]];
  second.conflict_movement_ids = ["north-through"];
  for (const [line, y] of [[map.stop_lines[0], -12], [map.stop_lines[1], 8]]) {
    line.line_m = [[-8.7, y, 0], [-5.3, y, 0]];
  }

  const lane = (id, start, end, successors) => ({ id, centerline_m: [start, end], successors, allowed_types: vehicleTypes, width_m: 3.4 });
  const movement = (id, incoming_lane_id, outgoing_lane_id, path_m, conflict_movement_ids = []) => (
    { id, incoming_lane_id, outgoing_lane_id, path_m, conflict_movement_ids }
  );
  map.lanes.push(
    lane("south-feeder", [-7, -75, 0], [-7, -50, 0], ["approach", "inner"]),
    lane("inner", [-3, -42, 0], [-3, -12, 0], signed ? ["north-exit"] : ["north-exit", "out"]),
    lane("north-exit", [-3, 26, 0], [-3, 47, 0], []),
  );
  map.movements.push(
    movement("to-left", "south-feeder", "approach", [[-7, -50, 0], [-7, -42, 0]]),
    movement("to-inner", "south-feeder", "inner", [[-7, -50, 0], [-3, -42, 0]]),
    movement("north-through", "inner", "north-exit", [[-3, -12, 0], [-3, 26, 0]], ["cross"]),
  );
  map.stop_lines.push({ id: "inner-line", lane_id: "inner", line_m: [[-4.7, -12, 0], [-1.3, -12, 0]] });
  map.signal_groups[0].movement_ids.push("north-through");
  map.signal_groups[0].stop_line_ids.push("inner-line");
  if (!signed) {
    map.movements.push(movement("direct-right", "inner", "out",
      [[-3, -12, 0], [-3, 4, 0], [-2.4, 7, 0], [-0.5, 9.5, 0], [2, 11, 0], [14, 11, 0]], ["north-through", "cross", "second"]));
    map.signal_groups[0].movement_ids.push("direct-right");
  }
  if (mode === "no-bicycle-hook") {
    map.route_restrictions = [{ id: "no-bicycle-hook", kind: "no", lane_groups: [["approach"], ["holding"], ["out"]] }];
  }
  const crossing = { id: "east-walk", path_m: [[8, 7, 0], [8, 15, 0]], conflict_movement_ids: ["second"] };
  if (!signed) crossing.conflict_movement_ids.push("direct-right");
  map.crosswalks = [crossing];
  const pedestrians = [{ id: "walker", crosswalk_id: crossing.id, tick: 136, speed_mps: 1.6 }];
  const arrivals = turns.map(row => ({
    ...row, start_lane_id: hookRoute[0], end_lane_id: "out", entry_front_s_m: 23, entry_speed_mps: 6, desired_mps: 8,
    route_lane_ids: [...(signed || mode === "unsigned" && row.id === "bicycle-hook-choice" ? hookRoute : directRoute)],
  }));
  arrivals.push(
    { id: "late-through", type: "car", tick: 75, start_lane_id: "inner", end_lane_id: "north-exit", entry_front_s_m: 26,
      entry_speed_mps: 6, desired_mps: 6 },
    { id: "westbound", type: "car", tick: 102, start_lane_id: cross.incoming_lane_id, end_lane_id: cross.outgoing_lane_id,
      entry_front_s_m: 10, entry_speed_mps: 4, desired_mps: 6 },
  );
  Object.assign(manifest, { scenario_id: `synthetic-melbourne-hook-${mode}`, duration_ticks: cycle * 5,
    source: { dataset: "synthetic", recording_id: `melbourne-hook-${mode}` } });
  const signalIntervals = [];
  for (let start = 0; start < manifest.duration_ticks; start += cycle) {
    for (const [signal_group_id, intervals] of [
      ["ns", [[0, 92, "green"], [92, 102, "yellow"], [102, cycle, "red"]]],
      ["ew", [[0, targetGreen, "red"], [targetGreen, 204, "green"], [204, 214, "yellow"], [214, cycle, "red"]]],
    ]) {
      for (const [tick, until_tick, state] of intervals) {
        signalIntervals.push({ signal_group_id, tick: start + tick, until_tick: start + until_tick, state, source: "synthetic" });
      }
    }
  }
  return { manifest, map, arrivals, pedestrians, signalIntervals };
}

function measure(scenario) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, includeCrosswalks: true, sweptActor: () => true });
  const initial = world.reset(scenario);
  audit.step(initial.agents);
  const demand = scenario.arrivals.map(({ route_lane_ids, ...request }) => request);
  const lifecycle = new Map(turns.map(row => [row.id, {}]));
  const exits = new Map();
  const firstTurnWait = { conflict: 0, pedestrian_crossing: 0 };
  let requested = 0, previous = initial, lateThroughPass;
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const { observation, events } = world.step();
    for (const event of events) {
      const { type, agent_id, movement_id, decision_tick } = event;
      if (type === "arrival_requested" || type === "pedestrian_requested") requested++;
      if (type === "despawn") exits.set(agent_id, event.tick);
      if (type === "signal_pass" && agent_id === "late-through") lateThroughPass = event.tick;
      const turn = lifecycle.get(agent_id);
      if (turn && type === "box_enter") turn.stop_tick = event.tick;
      if (turn && (type === "box_release" || type === "signal_pass" && movement_id === "direct-right")) {
        turn.path = type === "box_release" ? "hook" : "direct";
        turn.turn_tick = event.tick;
        turn.turn_signal = previous.signals[event.signal_group_id].state;
        turn.turn_decision_tick = decision_tick;
      }
    }
    const first = observation.agents.find(agent => agent.id === turns[0].id);
    if (first?.waiting_area_stage === "waiting" && previous.signals.ew.state === "green" && Object.hasOwn(firstTurnWait, first.wait_reason)) {
      firstTurnWait[first.wait_reason]++;
    }
    const pending = Object.values(observation.pending).reduce((sum, count) => sum + count, 0);
    requireValid(requested === pending + observation.agents.length + exits.size, `Unbalanced Melbourne hook demand at tick ${tick}`);
    audit.step(observation.agents);
    previous = observation;
  }
  requireValid(requested === demand.length + scenario.pedestrians.length && exits.size === requested &&
    [...lifecycle.values()].every(row => row.path !== undefined), "All Melbourne hook trips must finish");
  return {
    demand_sha256: createHash("sha256").update(JSON.stringify({ vehicles: demand, pedestrians: scenario.pedestrians })).digest("hex"),
    requested, completed: exits.size, first_destination_green_tick: targetGreen, first_turn_wait_after_green: firstTurnWait,
    late_through_pass_tick: lateThroughPass, late_through_exit_tick: exits.get("late-through"),
    pedestrian_exit_tick: exits.get("walker"),
    turns: turns.map(({ id, type }) => ({ id, type, ...lifecycle.get(id), exit_tick: exits.get(id) })),
    footprint_audit: audit.result(),
  };
}

export function compareMelbourneHookTurns() {
  return { study: "synthetic-melbourne-signed-hook-v1", step_ns: 100_000_000,
    cases: Object.fromEntries(modes.map(mode => [mode, measure(createMelbourneHookScenario(mode))])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    requireValid(values.export !== undefined || values.case === undefined, "Use --case with --export");
    if (values.export !== undefined) console.log(await writeCorridorPackage(createMelbourneHookScenario(values.case), values.export));
    else console.log(JSON.stringify(report = compareMelbourneHookTurns(), null, 2));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareMelbourneHookTurns(), "cases", values.case ?? "signed")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
