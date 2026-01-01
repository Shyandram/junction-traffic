import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createAllWayStopDemoScenario } from "./corridor-all-way-demo.mjs";
import { createFlashingDemoScenario } from "./corridor-flashing-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pickIn, resultJsonOption, writeResultJson } from "./result-json.mjs";

const CASES = ["signed-compliant", "signed-mixed", "signed-rolling", "flashing-compliant", "flashing-mixed"];
const ALL_WAY_CASES = ["all-way-compliant", "all-way-mixed", "all-way-rolling"];
const MINOR = "south-to-north";
const STEP_NS = 100_000_000;
const DURATION = 1250;

function stopCompliance(name, allWay = false) {
  const rates = name.endsWith("compliant") ? { car: 0, motorcycle: 0 } : name.endsWith("rolling") ? { car: 1, motorcycle: 1 } :
    { car: 0.35, motorcycle: 0.75 };
  return { seed: 42, approach_m: 10, max_roll_speed_mps: 1.5, rolling_willingness_by_type: rates, ...(allWay && { allow_all_way: true }) };
}

function allWayScenario(name) {
  const scenario = createAllWayStopDemoScenario();
  const { manifest, map } = scenario;
  manifest.scenario_id = `stop-compliance-${name}`;
  manifest.duration_ticks = 500;
  manifest.source.recording_id = name;
  manifest.closed_loop.stop_compliance = stopCompliance(name, true);
  for (const lane of map.lanes) lane.allowed_types.push("motorcycle");
  scenario.arrivals = scenario.arrivals.map((row, index) => ({ ...row, entry_front_s_m: 34,
    type: index % 2 === 0 ? "car" : "motorcycle" }));
  scenario.arrivals.push({ ...scenario.arrivals[3], id: "solo-west", tick: 155 },
    { ...scenario.arrivals[0], id: "walk-conflict-north", tick: 245 });
  map.crosswalks = [{ id: "north-walk", path_m: [[-3.2, 4.5, 0], [-0.3, 4.5, 0]], conflict_movement_ids: ["north:through"] }];
  scenario.pedestrians = [{ id: "walker", crosswalk_id: "north-walk", tick: 240, speed_mps: 0.8 }];
  return scenario;
}

export function createStopComplianceScenario(name) {
  if (ALL_WAY_CASES.includes(name)) return allWayScenario(name);
  requireValid(CASES.includes(name), `Unknown STOP compliance case: ${name}`);
  const { map } = createFlashingDemoScenario();
  const flashing = name.startsWith("flashing-");
  const manifest = { schema_version: "0.1", scenario_id: `stop-compliance-${name}`, site_id: "synthetic-stop-compliance",
    coordinate_frame: { axes: "ENU" }, step_ns: STEP_NS, duration_ticks: DURATION, source: { dataset: "synthetic", recording_id: name },
    closed_loop: { model: "lane-following-v1", stop_compliance: stopCompliance(name) } };
  let signalIntervals;
  if (flashing) {
    signalIntervals = [["major-signal", "flashing_yellow"], ["minor-signal", "flashing_red"]].map(([signal_group_id, state]) =>
      ({ signal_group_id, state, tick: 0, until_tick: DURATION + 1, source: "synthetic" }));
  } else {
    map.signal_groups = [];
    map.stop_lines = map.stop_lines.filter(line => line.id === "minor-line");
    map.stop_controls = [{ id: "minor-stop", movement_id: MINOR, stop_line_id: "minor-line", min_stop_s: 0.6 }];
  }
  map.crosswalks = [{ id: "minor-walk", path_m: [[-2, -2.5, 0], [2, -2.5, 0]], conflict_movement_ids: [MINOR] }];
  const arrivals = [{ id: "priority-car", type: "car", tick: 1, start_lane_id: "west", end_lane_id: "east",
    entry_front_s_m: 45, entry_speed_mps: 5, desired_mps: 8 }];
  for (let index = 0; index < 12; index++) arrivals.push({ id: `minor-${index}`, type: index % 2 ? "motorcycle" : "car",
    tick: 1 + index * 80, start_lane_id: "south", end_lane_id: "north", entry_front_s_m: 37, entry_speed_mps: 5, desired_mps: 8 });
  const pedestrians = [{ id: "walker", crosswalk_id: "minor-walk", tick: 233, speed_mps: 1 }];
  return { manifest, map, arrivals, pedestrians, ...(signalIntervals && { signalIntervals }) };
}

function simulate(scenario) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, includeCrosswalks: true, sweptActor: () => true });
  const decisions = [], violations = [], blocks = [], passes = [], fullStops = [], completed = [];
  let frame;
  do {
    frame = world.step();
    audit.step(frame.observation.agents);
    for (const event of frame.events) {
      if (event.type === "stop_sign_compliance_decision") decisions.push(event);
      if (event.type === "stop_sign_violation") violations.push(event);
      if (event.type === "stop_sign_roll_blocked") blocks.push(event);
      if (event.type === "stop_sign_pass") passes.push(event);
      if (event.type === "stop_sign_full_stop") fullStops.push(event);
      if (event.type === "despawn") completed.push(event.agent_id);
    }
  } while (!frame.done);
  return { demand_sha256: createHash("sha256").update(JSON.stringify([scenario.arrivals, scenario.pedestrians])).digest("hex"),
    decisions, violations, blocks, passes, full_stops: fullStops, completed, footprint_audit: audit.result() };
}

export function compareStopCompliance() {
  const measure = names => Object.fromEntries(names.map(name => [name, simulate(createStopComplianceScenario(name))]));
  return { step_ns: STEP_NS, cases: measure(CASES), all_way_cases: measure(ALL_WAY_CASES) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    requireValid(values.case === undefined || values.export !== undefined, "Use --case with --export");
    if (values.export === undefined) console.log(JSON.stringify(report = compareStopCompliance(), null, 2));
    else console.log(await writeCorridorPackage(createStopComplianceScenario(values.case ?? "signed-mixed"), values.export));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pickIn(compareStopCompliance(), ["cases", "all_way_cases"], values.case ?? "signed-mixed")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
