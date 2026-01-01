import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

// Fixed, signal-controlled crossroads with an explicitly supplied sign and marked approach.
const cases = new Map([
  ["three-lanes", { inbound_marked_lanes: 3, sign: "none" }],
  ["two-lanes", { inbound_marked_lanes: 2, sign: "none" }],
  ["two-stage-sign", { inbound_marked_lanes: 2, sign: "two-stage" }],
  ["small-turn-sign", { inbound_marked_lanes: 3, sign: "small-turn" }],
]);
const generalMoped = "general-moped";
const turners = [
  { id: "legacy-49cc", type: "motorcycle", tick: 1, legal_class: generalMoped, engine_cc: 49 },
  { id: "new-125cc-4kw", type: "motorcycle", tick: 17, legal_class: generalMoped,
    engine_cc: 125, maximum_output_kw: 4, new_standard: true },
  { id: "ordinary-125cc-6kw", type: "motorcycle", tick: 31, legal_class: "ordinary-motorcycle",
    engine_cc: 125, maximum_output_kw: 6 },
  { id: "passenger-car", type: "car", tick: 47, legal_class: "passenger-car" },
];
const twoStageRoute = ["south-feeder", "left", "holding", "east"];
const smallTurnRoute = ["south-feeder", "inner", "east"];
const cycle = 330;
const phases = {
  "origin-round": [[0, 100, "green"], [100, 107, "yellow"]],
  "origin-right-arrow": [[115, 184, "green"], [184, 191, "yellow"]],
  "destination-round": [[205, 310, "green"], [310, 317, "yellow"]],
};

function turnRoute({ inbound_marked_lanes, sign }, legalClass) {
  const twoStage = legalClass === generalMoped && sign !== "small-turn" && (sign === "two-stage" || inbound_marked_lanes >= 3);
  return [...(twoStage ? twoStageRoute : smallTurnRoute)];
}

export function createJapanMopedTurnScenario(name = "three-lanes") {
  const settings = cases.get(name);
  requireValid(settings !== undefined, `Unknown Japan moped turn case: ${name}`);
  const three = settings.inbound_marked_lanes === 3;
  const leftX = -13;
  const throughX = -7.3;
  const innerX = three ? -2.1 : throughX;
  const throughLane = three ? "middle" : "inner";
  const holdingFrom = -12.5;
  const holdingTo = -9.25;
  const destinationY = 12;
  const vehicles = ["motorcycle", "car"];
  const lane = (id, start, end, successors, allowed_types = vehicles, width_m = 3.4) =>
    ({ id, centerline_m: [start, end], successors, allowed_types, width_m });
  const movement = (id, incoming_lane_id, outgoing_lane_id, path_m, conflict_movement_ids = []) =>
    ({ id, incoming_lane_id, outgoing_lane_id, path_m, conflict_movement_ids });
  const approachLine = (id, lane_id, x) => ({ id, lane_id, line_m: [[x - 1.7, -12, 0], [x + 1.7, -12, 0]] });

  const map = {
    topology_version: "connected-3d-v1",
    lanes: [
      lane("south-feeder", [leftX, -64, 0], [leftX, -48, 0], ["left", "inner"]),
      lane("left", [leftX, -39, 0], [leftX, -12, 0], ["holding"], ["motorcycle"]),
      lane("inner", [innerX, -39, 0], [innerX, -12, 0], three ? ["east"] : ["east", "north"]),
      lane("holding", [holdingFrom, destinationY, 0], [holdingTo, destinationY, 0], ["east"], ["motorcycle"], 1.4),
      lane("east", [14, destinationY, 0], [34, destinationY, 0], []),
      lane("north", [throughX, 26, 0], [throughX, 48, 0], []),
      lane("westbound-in", [30, -4, 0], [18, -4, 0], ["west"]),
      lane("west", [-21, -4, 0], [-42, -4, 0], []),
    ],
    movements: [
      movement("select-left", "south-feeder", "left", [[leftX, -48, 0], [leftX, -39, 0]]),
      movement("select-inner", "south-feeder", "inner", [[leftX, -48, 0], [innerX, -39, 0]]),
      movement("first", "left", "holding",
        [[leftX, -12, 0], [leftX, 11.3, 0], [-12.8, 11.8, 0], [holdingFrom, destinationY, 0]], ["west-through"]),
      movement("second", "holding", "east", [[holdingTo, destinationY, 0], [14, destinationY, 0]], ["north-through"]),
      movement("small-turn", "inner", "east",
        [[innerX, -12, 0], [innerX, 5, 0], [innerX + 0.7, 8, 0], [innerX + 2.5, 10.5, 0],
          [innerX + 5, destinationY, 0], [14, destinationY, 0]], ["north-through", "west-through", "second"]),
      movement("north-through", throughLane, "north", [[throughX, -12, 0], [throughX, 26, 0]], ["west-through"]),
      movement("west-through", "westbound-in", "west", [[18, -4, 0], [-21, -4, 0]]),
    ],
    stop_lines: [
      approachLine("left-line", "left", leftX),
      approachLine("inner-line", "inner", innerX),
      { id: "second-line", lane_id: "holding", line_m: [[holdingTo, destinationY - 0.7, 0], [holdingTo, destinationY + 0.7, 0]] },
      { id: "west-line", lane_id: "westbound-in", line_m: [[18, -5.7, 0], [18, -2.3, 0]] },
    ],
    signal_groups: [
      { id: "origin-round", movement_ids: ["first", "north-through"], stop_line_ids: ["left-line", `${throughLane}-line`] },
      { id: "origin-right-arrow", movement_ids: ["small-turn"], stop_line_ids: ["inner-line"] },
      { id: "destination-round", movement_ids: ["second", "west-through"], stop_line_ids: ["second-line", "west-line"] },
    ],
    waiting_areas: [{ id: "box", allowed_types: ["motorcycle"], capacity: 1, require_new_exit_green: true,
      polygon_m: [[holdingFrom, 11.3, 0], [holdingTo, 11.3, 0], [holdingTo, 12.7, 0], [holdingFrom, 12.7, 0]],
      slot_centers_m: [[-10.9, destinationY, 0]], entry_movement_id: "first", exit_movement_id: "second",
      entry_signal_group_id: "origin-round", exit_signal_group_id: "destination-round" }],
    crosswalks: [{ id: "east-walk", path_m: [[8, 8, 0], [8, 16, 0]], conflict_movement_ids: ["second", "small-turn"] }],
  };
  if (three) {
    map.lanes.push(lane("middle", [throughX, -39, 0], [throughX, -12, 0], ["north"]));
    map.stop_lines.push(approachLine("middle-line", "middle", throughX));
  }
  const manifest = {
    schema_version: "0.1", scenario_id: `synthetic-japan-moped-${name}`, site_id: "synthetic",
    coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: cycle * 5,
    source: { dataset: "synthetic", recording_id: name }, closed_loop: { model: "lane-following-v1" },
    generation: { version: 1, family: "japan-moped-turn", parameters: {
      ...settings, traffic_control: "fixed-signals", right_arrow_group: "origin-right-arrow",
      vehicle_classes: turners.map(({ type, tick, ...classification }) => classification),
    } },
  };
  const arrivals = turners.map(({ id, type, tick, legal_class }) => ({
    id, type, tick, start_lane_id: "south-feeder", end_lane_id: "east",
    entry_front_s_m: 14, entry_speed_mps: 6, desired_mps: 6, route_lane_ids: turnRoute(settings, legal_class),
  }));
  arrivals.push(
    { id: "late-through", type: "car", tick: 89, start_lane_id: throughLane, end_lane_id: "north",
      entry_front_s_m: 23, entry_speed_mps: 6, desired_mps: 6 },
    { id: "westbound", type: "car", tick: 152, start_lane_id: "westbound-in", end_lane_id: "west",
      entry_front_s_m: 8, entry_speed_mps: 4, desired_mps: 6 },
  );
  const pedestrians = [{ id: "walker", crosswalk_id: "east-walk", tick: 205, speed_mps: 1.6 }];
  const signalIntervals = [];
  for (let start = 0; start < manifest.duration_ticks; start += cycle) {
    for (const [signal_group_id, active] of Object.entries(phases)) {
      const [green, yellow] = active;
      const intervals = [...(green[0] > 0 ? [[0, green[0], "red"]] : []), green, yellow, [yellow[1], cycle, "red"]];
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
  const { inbound_marked_lanes, sign, vehicle_classes } = scenario.manifest.generation.parameters;
  const turns = Object.fromEntries(vehicle_classes.map(({ id, ...classification }) => [id, classification]));
  // A lane's identifier can change when the middle lane is removed. The competing trip still goes south to north.
  const demand = scenario.arrivals.map(({ route_lane_ids, start_lane_id, ...row }) => ({
    ...row, origin: row.id === "late-through" ? "south-through" : start_lane_id,
  }));
  let observation = world.reset(scenario);
  audit.step(observation.agents);
  const exits = new Map();
  let requested = 0, arrow_hold_ticks = 0;
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const prior = observation;
    const result = world.step();
    observation = result.observation;
    for (const event of result.events) {
      const { type, agent_id, movement_id, signal_group_id } = event;
      if (type === "arrival_requested" || type === "pedestrian_requested") requested++;
      if (type === "despawn") exits.set(agent_id, event.tick);
      const turn = turns[agent_id];
      if (!turn) continue;
      if (type === "box_enter") turn.stop_tick = event.tick;
      if (type === "box_release" || type === "signal_pass" && movement_id === "small-turn") {
        Object.assign(turn, { method: type === "box_release" ? "two-stage" : "small-turn",
          turn_tick: event.tick, signal_group_id, signal_state: prior.signals[signal_group_id].state });
      }
    }
    if (observation.signals["origin-right-arrow"].state === "green" && observation.signals["destination-round"].state === "red" &&
      observation.agents.some(row => row.id === "legacy-49cc" && row.waiting_area_stage === "waiting")) arrow_hold_ticks++;
    const pending = Object.values(observation.pending).reduce((sum, count) => sum + count, 0);
    requireValid(requested === pending + observation.agents.length + exits.size, `Unbalanced Japan moped demand at tick ${tick}`);
    audit.step(observation.agents);
  }
  requireValid(requested === demand.length + scenario.pedestrians.length && exits.size === requested &&
    Object.values(turns).every(row => row.method), "All Japan moped trips must finish");
  for (const [id, turn] of Object.entries(turns)) turn.exit_tick = exits.get(id);
  return { inbound_marked_lanes, sign, demand_sha256: createHash("sha256").update(JSON.stringify({ demand, pedestrians: scenario.pedestrians })).digest("hex"),
    requested, completed: exits.size, arrow_hold_ticks, turns, footprint_audit: audit.result() };
}

export function compareJapanMopedTurns() {
  return { study: "synthetic-japan-general-moped-turn-v1", step_ns: 100_000_000,
    cases: Object.fromEntries([...cases.keys()].map(name => [name, measure(createJapanMopedTurnScenario(name))])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    requireValid(values.export !== undefined || values.case === undefined, "Use --case with --export");
    if (values.export !== undefined) console.log(await writeCorridorPackage(createJapanMopedTurnScenario(values.case), values.export));
    else console.log(JSON.stringify(report = compareJapanMopedTurns(), null, 2));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareJapanMopedTurns(), "cases", values.case ?? "three-lanes")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
