import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { footprint, footprintsOverlap } from "./ankeng-connector-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const STEP_NS = 100_000_000;
const DURATION_TICKS = 600;
const SEAM_X_M = 315;
const OUTLET_X_M = 460;
const LANE_WIDTH_M = 3.5;
const OUTLETS = ["outlet-left", "outlet-right"];
const GROUP = "outlet";
const LEFT_ID = "left-car";
const RIGHT_ID = "right-car";
const LEGAL_WINDOW_M = [15, 285];

function lane(id, start, end, y, successors = []) {
  return { id, centerline_m: [[start, y, 0], [end, y, 0]], successors,
    allowed_types: ["car"], road_class: "highway", width_m: LANE_WIDTH_M };
}

function createScenario(strategic, preferredClosed) {
  const map = {
    topology_version: "connected-3d-v1",
    lanes: [
      lane("approach-left", 0, SEAM_X_M, LANE_WIDTH_M, [OUTLETS[0]]),
      lane("approach-right", 0, SEAM_X_M, 0, [OUTLETS[1]]),
      lane(OUTLETS[0], SEAM_X_M, OUTLET_X_M, LANE_WIDTH_M),
      lane(OUTLETS[1], SEAM_X_M, OUTLET_X_M, 0),
    ],
    movements: [], stop_lines: [], signal_groups: [],
    destination_groups: [{ id: GROUP, lane_ids: [...OUTLETS] }],
  };
  if (strategic) {
    map.lane_change_zones = [{
      id: "dashed-transfer", source_lane_id: "approach-left", target_lane_id: "approach-right",
      source_s_m: [...LEGAL_WINDOW_M], target_s_m: [...LEGAL_WINDOW_M],
      allowed_types: ["car"], source: "synthetic dashed marking",
    }];
  }
  return {
    manifest: {
      schema_version: "0.1",
      scenario_id: `synthetic-destination-group-${preferredClosed ? "closed" : "open"}-${strategic ? "strategic" : "fixed"}`,
      site_id: "synthetic-destination-group", coordinate_frame: { axes: "ENU", origin: null },
      step_ns: STEP_NS, duration_ticks: DURATION_TICKS,
      source: { dataset: "synthetic", recording_id: "parallel-outlets" },
      closed_loop: { model: "lane-following-v1" },
    },
    map,
    closures: preferredClosed ? [{ lane_id: OUTLETS[0], tick: 0, until_tick: DURATION_TICKS + 1 }] : [],
    arrivals: [
      { id: LEFT_ID, tick: 1, type: "car", start_lane_id: "approach-left", end_lane_id: OUTLETS[0],
        destination_group_id: GROUP, entry_front_s_m: CAR_LENGTH_M, desired_mps: 12, entry_speed_mps: 12 },
      { id: RIGHT_ID, tick: 1, type: "car", start_lane_id: "approach-right", end_lane_id: OUTLETS[1],
        destination_group_id: GROUP, entry_front_s_m: 55, desired_mps: 12, entry_speed_mps: 12 },
    ],
  };
}

function measure(strategic, preferredClosed) {
  const scenario = createScenario(strategic, preferredClosed);
  const world = new CorridorWorld();
  const trace = createHash("sha256");
  const spawned = [];
  const completed = [];
  let handoff = null;
  let pairedFrames = 0;
  let overlappingFrames = 0;
  let result;
  world.reset(scenario);
  do {
    result = world.step();
    trace.update(JSON.stringify(result));
    const left = result.observation.agents.find(agent => agent.id === LEFT_ID);
    const right = result.observation.agents.find(agent => agent.id === RIGHT_ID);
    if (left && right) {
      pairedFrames++;
      if (footprintsOverlap(footprint(left), footprint(right))) overlappingFrames++;
    }
    for (const event of result.events) {
      if (event.type === "spawn") spawned.push(event.agent_id);
      if (event.type === "despawn" && event.reason === "route_completed") completed.push(event);
      if (event.type === "lane_change_end" && event.agent_id === LEFT_ID && left) {
        const { destination_group_id, preferred_end_lane_id, assigned_end_lane_id } = left;
        handoff = { tick: event.tick, source_s_m: event.source_s_m,
          destination: { destination_group_id, preferred_end_lane_id, assigned_end_lane_id } };
      }
    }
  } while (!result.done);
  const completedIds = new Set(completed.map(event => event.agent_id));
  const completionsByLane = Object.fromEntries(OUTLETS.map(outlet => [outlet, completed
    .filter(event => event.end_lane_id === outlet && event.destination_group_id === GROUP)
    .map(event => event.agent_id).sort()]));
  return {
    demand_sha256: createHash("sha256").update(JSON.stringify(scenario.arrivals)).digest("hex"),
    spawned_ids: spawned.sort(), completed_ids: completed.map(event => event.agent_id).sort(),
    completions_by_lane: completionsByLane,
    completion_counts: Object.fromEntries(OUTLETS.map(outlet => [outlet, completionsByLane[outlet].length])),
    unfinished_ids: scenario.arrivals.map(request => request.id).filter(id => !completedIds.has(id)),
    handoff,
    footprint_audit: { paired_frames_checked: pairedFrames, overlapping_frames: overlappingFrames },
    trace_sha256: trace.digest("hex"),
  };
}

export function runDestinationGroupDemo() {
  return {
    experiment: "synthetic-destination-group",
    step_ms: STEP_NS / 1e6, legal_window_x_m: [...LEGAL_WINDOW_M], terminal_cross_section_x_m: OUTLET_X_M,
    cases: {
      open: { fixed: measure(false, false), strategic: measure(true, false) },
      preferred_closed: { fixed: measure(false, true), strategic: measure(true, true) },
    },
  };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, fixed: { type: "boolean" }, "close-preferred": { type: "boolean" } } });
    requireValid(values.export !== undefined || (!values.fixed && !values["close-preferred"]),
      "Usage: node research/corridor-destination-group-demo.mjs [--export NEW_DIRECTORY [--fixed] [--close-preferred]]");
    const output = values.export === undefined ? JSON.stringify(report = runDestinationGroupDemo(), null, 2) :
      await writeCorridorPackage(createScenario(!values.fixed, values["close-preferred"] === true), values.export);
    process.stdout.write(`${output}\n`);
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(!values.fixed, values["close-preferred"] === true)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
