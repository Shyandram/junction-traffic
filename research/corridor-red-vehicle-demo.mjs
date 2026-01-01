import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createTaiwanJunctionDemoScenario } from "./corridor-taiwan-junction-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const cases = ["compliant", "early-red"];
const redStart = 200;
const windowEnd = 260;

export function createRedVehicleScenario(name) {
  requireValid(cases.includes(name), "Expected --case compliant or early-red");
  const { map, manifest } = createTaiwanJunctionDemoScenario("steady");
  delete map.yield_rules;
  const phase = (signal_group_id, state, tick, until_tick) => ({ signal_group_id, state, tick, until_tick, source: "synthetic" });
  return {
    manifest: { ...manifest, scenario_id: `red-vehicle-${name}`, duration_ticks: 600,
      source: { dataset: "synthetic", recording_id: name } },
    map,
    arrivals: [
      { id: "motorcycle", type: "motorcycle", tick: 190, start_lane_id: "west", end_lane_id: "east",
        entry_front_s_m: 46, entry_speed_mps: 4, desired_mps: 5,
        ...(name === "early-red" && { red_entry: { movement_id: "west-to-east", tick: redStart, until_tick: windowEnd } }) },
      { id: "side-leading", type: "car", tick: 190, start_lane_id: "south", end_lane_id: "north",
        entry_front_s_m: 40, entry_speed_mps: 5, desired_mps: 5 },
      { id: "side-following", type: "car", tick: 216, start_lane_id: "south", end_lane_id: "north",
        entry_front_s_m: 30, entry_speed_mps: 5, desired_mps: 5 },
    ],
    signalIntervals: [phase("major-signal", "green", 0, 175), phase("major-signal", "yellow", 175, redStart),
      phase("major-signal", "red", redStart, 350), phase("major-signal", "green", 350, 601),
      phase("minor-signal", "red", 0, 202), phase("minor-signal", "green", 202, 320), phase("minor-signal", "red", 320, 601)],
  };
}

function measure(scenario) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true });
  const seconds = tick => tick * scenario.manifest.step_ns / 1e9;
  const passes = [], violations = [], conflictWait = {};
  let completed = 0;
  world.reset(scenario);
  let frame;
  do {
    frame = world.step();
    audit.step(frame.observation.agents);
    for (const { id, wait_reason: reason } of frame.observation.agents) {
      if (reason === "conflict") conflictWait[id] = (conflictWait[id] ?? 0) + 1;
    }
    for (const event of frame.events) {
      if (event.type === "signal_pass") passes.push({ agent_id: event.agent_id, time_s: seconds(event.tick), signal_state: event.signal_state ?? "green" });
      if (event.type === "vehicle_signal_violation") violations.push(event);
      if (event.type === "despawn" && event.reason === "route_completed") completed++;
    }
  } while (!frame.done);
  return { completed, passes, violations, conflict_wait_s: Object.fromEntries(Object.entries(conflictWait).map(([id, ticks]) => [id, seconds(ticks)])),
    footprints: audit.result() };
}

export function compareRedVehicleEntry() {
  return { study: "synthetic-vehicle-red-entry-v1", red_entry_window_ticks: [redStart, windowEnd], requested: 3,
    cases: Object.fromEntries(cases.map(name => [name, measure(createRedVehicleScenario(name))])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    requireValid(values.case === undefined || values.export !== undefined, "Use --case with --export");
    if (values.export === undefined) console.log(JSON.stringify(report = compareRedVehicleEntry(), null, 2));
    else console.log(await writeCorridorPackage(createRedVehicleScenario(values.case ?? "early-red"), values.export));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareRedVehicleEntry(), "cases", values.case ?? "early-red")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
