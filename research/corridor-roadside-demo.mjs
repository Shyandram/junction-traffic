import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const STEP_NS = 100_000_000;
const DURATION_TICKS = 730;
const SEAM_X_M = 140;
const OUTLET_X_M = 200;
const LANE_WIDTH_M = 3.5;
const STOP_X_M = 96;
const CLEAR_TICK = 340;
const STOP_ID = "roadside-car";
const DESTINATION = "east-outlet";
const LEGAL_WINDOW_M = [22, 101];
const CASES = ["curb-parking", "illegal-stop", "legal-avoidance"];

function lane(id, start, end, y, successors = []) {
  return { id, centerline_m: [[start, y, 0], [end, y, 0]], successors,
    allowed_types: ["car", "motorcycle"], road_class: "urban", width_m: LANE_WIDTH_M };
}

function arrival(id, tick, type, side, entryFront, speed) {
  return { id, tick, type, start_lane_id: `approach-${side}`, end_lane_id: `outlet-${side}`,
    destination_group_id: DESTINATION, entry_front_s_m: entryFront, desired_mps: speed, entry_speed_mps: speed };
}

export function createRoadsideDemoScenario(caseName = "legal-avoidance", { stress = false } = {}) {
  requireValid(CASES.includes(caseName), `Unknown roadside case. Expected ${CASES.join(", ")}`);
  const curb = caseName === "curb-parking";
  const map = {
    topology_version: "connected-3d-v1",
    lanes: [
      lane("approach-right", 0, SEAM_X_M, 0, ["outlet-right"]),
      lane("approach-left", 0, SEAM_X_M, LANE_WIDTH_M, ["outlet-left"]),
      lane("outlet-right", SEAM_X_M, OUTLET_X_M, 0),
      lane("outlet-left", SEAM_X_M, OUTLET_X_M, LANE_WIDTH_M),
    ],
    movements: [], stop_lines: [], signal_groups: [],
    destination_groups: [{ id: DESTINATION, lane_ids: ["outlet-right", "outlet-left"] }],
    roadside_stops: [{ id: STOP_ID, lane_id: "approach-right", type: "car", s_m: STOP_X_M,
      lateral_offset_m: curb ? -2.8 : 0, kind: curb ? "curb-parking" : "illegal-stop", clear_tick: stress ? 2500 : CLEAR_TICK }],
  };
  if (caseName === "legal-avoidance") {
    map.lane_change_zones = [{
      id: "marked-bypass", source_lane_id: "approach-right", target_lane_id: "approach-left",
      source_s_m: [...LEGAL_WINDOW_M], target_s_m: [...LEGAL_WINDOW_M], allowed_types: ["car"],
      source: "synthetic dashed marking", trigger: "roadside-stop",
    }];
  }
  const arrivals = [
    arrival("lead-car", 1, "car", "right", CAR_LENGTH_M, 8),
    arrival("adjacent-car", 1, "car", "left", 57, 8),
    arrival("following-car", 22, "car", "right", CAR_LENGTH_M, 8),
    arrival("through-motorcycle", 55, "motorcycle", "right", 3, 9),
  ];
  return {
    manifest: {
      schema_version: "0.1", scenario_id: `synthetic-roadside-${caseName}${stress ? "-stress" : ""}`, site_id: "synthetic-roadside",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: stress ? 12000 : DURATION_TICKS,
      source: { dataset: "synthetic", recording_id: caseName }, closed_loop: { model: "lane-following-v1" },
    },
    map,
    arrivals: stress ? Array.from({ length: 320 }, (_, index) => ({ ...arrivals[index % arrivals.length], id: `trip-${index}`, tick: index * 30 + 1 })) : arrivals,
  };
}

function measure(caseName, stress) {
  const scenario = createRoadsideDemoScenario(caseName, { stress });
  const world = new CorridorWorld();
  const trace = createHash("sha256");
  const spawned = new Set();
  const completions = {};
  const waiting = { agent_ticks: 0, frames: 0, by_agent: {} };
  const avoidance = [];
  const avoidanceBlocked = [];
  const footprintAudit = { paired_frames_checked: 0, overlapping_frames: 0,
    overlapping_pair_frames: 0, stopped_actor_pair_frames_checked: 0, stopped_actor_overlapping_pair_frames: 0 };
  let clearedTick = null;
  let safetyBrakes = 0;
  let step;
  trace.update(`${JSON.stringify(world.reset(scenario))}\n`);
  do {
    step = world.step();
    trace.update(`${JSON.stringify(step)}\n`);
    const { agents } = step.observation;
    // This counter follows the direct wait reason. Followers may also be delayed in the queue.
    const stoppedWaiters = agents.filter(agent => agent.wait_reason === "roadside_stop");
    if (stoppedWaiters.length) {
      waiting.frames++;
      waiting.agent_ticks += stoppedWaiters.length;
      for (const { id } of stoppedWaiters) waiting.by_agent[id] = (waiting.by_agent[id] ?? 0) + 1;
    }
    if (agents.length > 1) {
      footprintAudit.paired_frames_checked++;
      const bodies = agents.map(footprint);
      let overlaps = 0;
      for (let i = 0; i < bodies.length; i++) {
        for (let j = i + 1; j < bodies.length; j++) {
          const includesStop = bodies[i].id === STOP_ID || bodies[j].id === STOP_ID;
          if (includesStop) footprintAudit.stopped_actor_pair_frames_checked++;
          if (!footprintsOverlap(bodies[i], bodies[j])) continue;
          overlaps++;
          if (includesStop) footprintAudit.stopped_actor_overlapping_pair_frames++;
        }
      }
      footprintAudit.overlapping_pair_frames += overlaps;
      if (overlaps) footprintAudit.overlapping_frames++;
    }
    for (const event of step.events) {
      if (event.type === "spawn") spawned.add(event.agent_id);
      if (event.type === "despawn" && event.reason === "route_completed") {
        const { tick, end_lane_id, destination_group_id } = event;
        completions[event.agent_id] = { tick, end_lane_id, destination_group_id };
      }
      if (event.type === "lane_change_end") avoidance.push(event);
      if (event.type === "lane_change_blocked") avoidanceBlocked.push(event);
      if (isCannotStopEvent(event)) safetyBrakes++;
      if (event.type === "roadside_stop_cleared" && event.agent_id === STOP_ID) clearedTick = event.tick;
    }
  } while (!step.done);
  return {
    demand_sha256: createHash("sha256").update(JSON.stringify(scenario.arrivals)).digest("hex"),
    trace_sha256: trace.digest("hex"), requested: scenario.arrivals.length, spawned_ids: [...spawned].sort(),
    completed: Object.keys(completions).length, completions,
    unfinished_ids: scenario.arrivals.map(request => request.id).filter(id => !Object.hasOwn(completions, id)),
    cleared_tick: clearedTick, roadside_wait: waiting, avoidance, avoidance_blocked: avoidanceBlocked,
    safety_brakes: safetyBrakes, footprint_audit: footprintAudit,
  };
}

export function runRoadsideDemo(caseName, { stress = false } = {}) {
  return {
    experiment: "synthetic-roadside-parking-and-avoidance", step_ms: STEP_NS / 1e6,
    obstruction_center_x_m: STOP_X_M, obstruction_clear_tick: stress ? 2500 : CLEAR_TICK,
    duration_ticks: stress ? 12000 : DURATION_TICKS,
    legal_window_x_m: [...LEGAL_WINDOW_M], terminal_cross_section_x_m: OUTLET_X_M,
    cases: Object.fromEntries((caseName === undefined ? CASES : [caseName]).map(name => [name, measure(name, stress)])),
  };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, case: { type: "string" }, stress: { type: "boolean" } } });
    const options = { stress: values.stress };
    const result = values.export === undefined ? JSON.stringify(runRoadsideDemo(values.case, options), null, 2) :
      await writeCorridorPackage(createRoadsideDemoScenario(values.case, options), values.export);
    process.stdout.write(`${result}\n`);
    // An export is one case: its result is that case's measurement, without the case in the metric names.
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: () => (values.export === undefined
      ? runRoadsideDemo(values.case, options) : pick(runRoadsideDemo(values.case, options), "cases", values.case)),
      // roadside_wait.by_agent[id] + 1 for each frame the agent waits stopped: a tally of frames.
      units: { by_agent: "count" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
