import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { footprint, footprintsOverlap } from "./ankeng-connector-audit.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const STEP_NS = 100_000_000;
const DURATION_TICKS = 700;
const EGO = "merging-car";
const OTHER = "target-car";
const LANE_WIDTH_M = 3.5;
const TAPER_START_X_M = 315;
const SEAM_X_M = 360;
const MERGING_ENTRY_FRONT_M = CAR_LENGTH_M;
const MERGING_SPEED_MPS = 12;
const LEGAL_WINDOW_M = [15, 285];
const CONDITIONS = {
  early: { targetEntryFront: 55, targetSpeed: MERGING_SPEED_MPS },
  late: { targetEntryFront: MERGING_ENTRY_FRONT_M, targetSpeed: 13.9 },
  blocked: { targetEntryFront: MERGING_ENTRY_FRONT_M, targetSpeed: MERGING_SPEED_MPS },
};

function lane(id, centerline_m, successors = []) {
  return { id, centerline_m, successors, allowed_types: ["car"], road_class: "highway", width_m: LANE_WIDTH_M };
}

function arrival(id, start_lane_id, entry_front_s_m, entry_speed_mps) {
  return { id, type: "car", tick: 1, start_lane_id, end_lane_id: "outlet",
    entry_front_s_m, entry_speed_mps, desired_mps: entry_speed_mps };
}

function createScenario(condition, strategic) {
  const { targetEntryFront, targetSpeed } = CONDITIONS[condition];
  const map = {
    topology_version: "connected-3d-v1",
    lanes: [
      lane("approach", [[0, LANE_WIDTH_M, 0], [TAPER_START_X_M, LANE_WIDTH_M, 0], [SEAM_X_M, 0, 0]], ["outlet"]),
      lane("target", [[0, 0, 0], [SEAM_X_M, 0, 0]], ["outlet"]),
      lane("outlet", [[SEAM_X_M, 0, 0], [520, 0, 0]]),
    ],
    movements: [], stop_lines: [], signal_groups: [],
    merge_zones: [{ target_lane_id: "outlet", approach_lane_ids: ["approach", "target"], hold_distance_m: 42 }],
  };
  if (strategic) {
    map.lane_change_zones = [{
      id: "parallel-window", source_lane_id: "approach", target_lane_id: "target",
      source_s_m: [...LEGAL_WINDOW_M], target_s_m: [...LEGAL_WINDOW_M],
      allowed_types: ["car"], source: "synthetic dashed marking",
    }];
  }
  return {
    manifest: {
      schema_version: "0.1", scenario_id: `synthetic-lane-change-${condition}-${strategic ? "strategic" : "fixed"}`,
      site_id: "synthetic-lane-change", coordinate_frame: { axes: "ENU", origin: null },
      step_ns: STEP_NS, duration_ticks: DURATION_TICKS,
      source: { dataset: "synthetic", recording_id: condition },
      closed_loop: { model: "lane-following-v1" },
    },
    map,
    arrivals: [
      arrival(EGO, "approach", MERGING_ENTRY_FRONT_M, MERGING_SPEED_MPS),
      arrival(OTHER, "target", targetEntryFront, targetSpeed),
    ],
  };
}

function measure(condition, strategic) {
  const scenario = createScenario(condition, strategic);
  const world = new CorridorWorld();
  const trace = createHash("sha256");
  const laneChange = { intent: null, start: null, end: null, blocked: [] };
  let onset = null;
  let completed = 0;
  let safetyBrakes = 0;
  let auditedFrames = 0;
  let overlappingFrames = 0;
  let result;
  world.reset(scenario);
  do {
    result = world.step();
    trace.update(JSON.stringify(result));
    const merging = result.observation.agents.find(agent => agent.id === EGO);
    const target = result.observation.agents.find(agent => agent.id === OTHER);
    if (merging && merging.position_m[1] < LANE_WIDTH_M - 1e-7 && onset === null) onset = merging.position_m[0];
    if (merging && target) {
      auditedFrames++;
      if (footprintsOverlap(footprint(merging), footprint(target))) overlappingFrames++;
    }
    for (const event of result.events) {
      if (event.type === "despawn" && event.reason === "route_completed") completed++;
      if (isCannotStopEvent(event)) safetyBrakes++;
      if (event.agent_id !== EGO) continue;
      switch (event.type) {
        case "lane_change_intent":
          laneChange.intent ??= event;
          break;
        case "lane_change_start":
          laneChange.start ??= event;
          break;
        case "lane_change_end":
          laneChange.end ??= event;
          break;
        case "lane_change_blocked":
          laneChange.blocked.push(event);
          break;
      }
    }
  } while (!result.done);
  return {
    requested: scenario.arrivals.length, completed, safety_brakes: safetyBrakes,
    demand_sha256: createHash("sha256").update(JSON.stringify(scenario.arrivals)).digest("hex"),
    lateral_onset_x_m: onset, lane_change: laneChange,
    footprint_audit: { paired_frames_checked: auditedFrames, overlapping_frames: overlappingFrames },
    trace_sha256: trace.digest("hex"),
  };
}

export function runLaneChangeDemo() {
  return {
    experiment: "synthetic-strategic-lane-change",
    legal_window_x_m: [...LEGAL_WINDOW_M],
    taper_start_x_m: TAPER_START_X_M,
    terminal_seam_x_m: SEAM_X_M,
    step_ms: STEP_NS / 1e6,
    merging_entry_speed_mps: MERGING_SPEED_MPS,
    cases: Object.fromEntries(Object.entries(CONDITIONS).map(([condition, { targetEntryFront, targetSpeed }]) =>
      [condition, {
        target_entry_lead_m: targetEntryFront - MERGING_ENTRY_FRONT_M,
        target_entry_speed_mps: targetSpeed,
        fixed: measure(condition, false),
        strategic: measure(condition, true),
      }])),
  };
}

function policyCase(condition, usePolicy, actions) {
  const scenario = createScenario(condition, true);
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  if (condition === "early") scenario.map.lane_change_restrictions = [{ id: "work", zone_id: "parallel-window",
    tick: 0, until_tick: 75, source: "synthetic construction marking" }];
  const world = new CorridorWorld();
  world.reset(scenario);
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true });
  const summary = { start_tick: null, end_tick: null, completed: 0, safety_brakes: 0, deferred_by_reason: {} };
  for (let target_tick = 1; target_tick <= DURATION_TICKS; target_tick++) {
    const input = { target_tick };
    const result = usePolicy ? world.stepWithTrafficPolicy(input, ({ vehicles }) => {
      const option = vehicles.find(row => row.agent_id === EGO)?.lane_change_options?.[0];
      return option ? [{ agent_id: EGO, lane_change_zone_id: option.zone_id }] : [];
    }) : { frame: world.step(input), actions: input };
    actions?.push(result.actions);
    const { frame } = result;
    const decision = frame.applied_actions[EGO]?.lane_change_request;
    if (decision?.reason) summary.deferred_by_reason[decision.reason] = (summary.deferred_by_reason[decision.reason] ?? 0) + 1;
    const finishing = new Set();
    for (const row of frame.events) {
      if (row.type === "lane_change_start" && row.agent_id === EGO) summary.start_tick = row.tick;
      if (row.type === "lane_change_end") {
        finishing.add(row.agent_id);
        if (row.agent_id === EGO) summary.end_tick = row.tick;
      }
      if (row.type === "despawn" && row.reason === "boundary_transfer") summary.completed++;
      if (isCannotStopEvent(row)) summary.safety_brakes++;
    }
    audit.step(frame.observation.agents, finishing);
  }
  return { scenario, summary: { ...summary, swept: audit.result().swept_lane_changes } };
}

export function runLaneChangePolicyDemo() {
  return Object.fromEntries(Object.keys(CONDITIONS).map(condition => [condition,
    { rules: policyCase(condition, false).summary, policy: policyCase(condition, true).summary }]));
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, case: { type: "string" },
      fixed: { type: "boolean" }, policy: { type: "boolean" } } });
    const condition = values.case ?? "early";
    requireValid(!(values.policy && values.fixed) && Object.hasOwn(CONDITIONS, condition) &&
      (values.export !== undefined || (values.case === undefined && !values.fixed)),
    "Usage: node research/corridor-lane-change-demo.mjs [--policy] [--export NEW_DIRECTORY [--case early|late|blocked] [--fixed]]");
    let output;
    if (values.export === undefined) output = JSON.stringify(report = values.policy ? runLaneChangePolicyDemo() : runLaneChangeDemo(), null, 2);
    else if (values.policy) {
      const actions = [];
      const { scenario } = policyCase(condition, true, actions);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      output = JSON.stringify({ manifest, actions_log });
    } else output = await writeCorridorPackage(createScenario(condition, !values.fixed), values.export);
    process.stdout.write(`${output}\n`);
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : values.policy ? policyCase(condition, true).summary : measure(condition, !values.fixed)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
