import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { footprint, footprintsOverlap } from "./ankeng-connector-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const STEP_NS = 100_000_000;
const DURATION_TICKS = 700;
const MERGING_ID = "merging-car";
const TARGET_ID = "target-car";
const TARGET_RADIUS_M = 150;
const LANE_WIDTH_M = 3.5;
const SOURCE_RADIUS_M = TARGET_RADIUS_M + LANE_WIDTH_M;
const ARC_STEPS = 45;
const ANGLE_STEP = 0.04;
const TAPER_START_M = 24;
const TAPER_LENGTH_M = 64;
const MERGING_SPEED_MPS = 12;
const MIN_ENTRY_FRONT_M = CAR_LENGTH_M;
const CONDITIONS = {
  early: { targetFront: 55, targetSpeed: MERGING_SPEED_MPS },
  late: { targetFront: MIN_ENTRY_FRONT_M, targetSpeed: 14 },
  blocked: { targetFront: MIN_ENTRY_FRONT_M, targetSpeed: MERGING_SPEED_MPS },
};

function arc(radius) {
  const points = [];
  const stations = [];
  for (let index = 0; index <= ARC_STEPS; index++) {
    const angle = index * ANGLE_STEP;
    const point = [radius * Math.sin(angle), TARGET_RADIUS_M - radius * Math.cos(angle), 0];
    const previous = points.at(-1);
    const length = previous ? Math.hypot(point[0] - previous[0], point[1] - previous[1]) : 0;
    points.push(point);
    stations.push((stations.at(-1) ?? 0) + length);
  }
  return { points, stations };
}

function lane(id, centerline_m, successors = []) {
  return { id, centerline_m, successors, allowed_types: ["car"], road_class: "highway", width_m: LANE_WIDTH_M };
}

function createGeometry() {
  const target = arc(TARGET_RADIUS_M);
  const source = arc(SOURCE_RADIUS_M);
  const outboundAngle = ARC_STEPS * ANGLE_STEP;
  const tangent = [Math.cos(outboundAngle), Math.sin(outboundAngle), 0];
  const extend = (origin, distance) => origin.map((value, axis) => value + tangent[axis] * distance);
  const taperStart = extend(source.points.at(-1), TAPER_START_M);
  const seam = extend(target.points.at(-1), TAPER_START_M + TAPER_LENGTH_M);
  // Pair matching angles using lengths measured on the actual sampled centerlines.
  const stationPairs = source.stations.slice(3, -1).map((station, index) => [station, target.stations[index + 3]]);
  const [sourceStart, targetStart] = stationPairs[0];
  const [sourceEnd, targetEnd] = stationPairs.at(-1);
  const zone = {
    id: "curved-dashed-window", source_lane_id: "approach", target_lane_id: "target",
    source_s_m: [sourceStart, sourceEnd], target_s_m: [targetStart, targetEnd], station_pairs_m: stationPairs,
    allowed_types: ["car"], source: "synthetic dashed marking",
  };
  return {
    zone,
    map: {
      topology_version: "connected-3d-v1",
      lanes: [
        lane("approach", [...source.points, taperStart, seam], ["outlet"]),
        lane("target", [...target.points, seam], ["outlet"]),
        lane("outlet", [seam, extend(seam, 160)]),
      ],
      movements: [], stop_lines: [], signal_groups: [],
      merge_zones: [{ target_lane_id: "outlet", approach_lane_ids: ["approach", "target"], hold_distance_m: 65 }],
    },
    summary: {
      source_radius_m: SOURCE_RADIUS_M, target_radius_m: TARGET_RADIUS_M,
      source_window_length_m: sourceEnd - sourceStart, target_window_length_m: targetEnd - targetStart,
      source_taper_start_s_m: source.stations.at(-1) + TAPER_START_M, station_pairs_m: stationPairs,
    },
  };
}

function arrival(id, start_lane_id, entry_front_s_m, entry_speed_mps) {
  return { id, type: "car", tick: 1, start_lane_id, end_lane_id: "outlet",
    entry_front_s_m, entry_speed_mps, desired_mps: entry_speed_mps };
}

function createScenario(geometry, condition, strategic) {
  const { targetFront, targetSpeed } = CONDITIONS[condition];
  return {
    manifest: {
      schema_version: "0.1", scenario_id: `synthetic-curved-lane-change-${condition}-${strategic ? "strategic" : "fixed"}`,
      site_id: "synthetic-curved-lane-change", coordinate_frame: { axes: "ENU", origin: null },
      step_ns: STEP_NS, duration_ticks: DURATION_TICKS,
      source: { dataset: "synthetic", recording_id: condition },
      closed_loop: { model: "lane-following-v1" },
    },
    map: strategic ? { ...geometry.map, lane_change_zones: [geometry.zone] } : geometry.map,
    arrivals: [
      arrival(MERGING_ID, "approach", MIN_ENTRY_FRONT_M, MERGING_SPEED_MPS),
      arrival(TARGET_ID, "target", targetFront, targetSpeed),
    ],
  };
}

function measure(scenario) {
  const world = new CorridorWorld();
  const trace = createHash("sha256");
  const spawned = [];
  const completed = [];
  let previous;
  let intent = null;
  let firstBlocked = null;
  let start = null;
  let handoff = null;
  let outletEntry = null;
  let auditedFrames = 0;
  let overlappingFrames = 0;
  let result;
  world.reset(scenario);
  do {
    result = world.step();
    trace.update(JSON.stringify(result));
    const merging = result.observation.agents.find(agent => agent.id === MERGING_ID);
    const target = result.observation.agents.find(agent => agent.id === TARGET_ID);
    if (merging && target) {
      auditedFrames++;
      if (footprintsOverlap(footprint(merging), footprint(target))) overlappingFrames++;
    }
    for (const event of result.events) {
      if (event.type === "spawn") spawned.push(event.agent_id);
      if (event.type === "despawn" && event.reason === "route_completed") completed.push(event.agent_id);
      if (event.agent_id !== MERGING_ID) continue;
      switch (event.type) {
        case "lane_change_intent":
          intent ??= event;
          break;
        case "lane_change_blocked":
          firstBlocked ??= event;
          break;
        case "lane_change_start":
          start ??= event;
          break;
        case "lane_change_end":
          handoff ??= {
            ...event, target_s_m: merging?.s_m ?? null, observed_lane_id: merging?.lane_id ?? null,
            mapped_target_s_m: event.source_s_m * TARGET_RADIUS_M / SOURCE_RADIUS_M,
            center_step_m: merging && previous ? Math.hypot(...merging.position_m.map((coordinate, axis) =>
              coordinate - previous.position_m[axis])) : null,
          };
          break;
        case "lane_enter":
          if (event.lane_id === "outlet") outletEntry ??= event;
          break;
      }
    }
    previous = merging;
  } while (!result.done);
  return {
    demand_sha256: createHash("sha256").update(JSON.stringify(scenario.arrivals)).digest("hex"),
    spawned_ids: spawned.sort(), completed_ids: completed.sort(),
    intent, first_blocked: firstBlocked, start, handoff, outlet_entry: outletEntry,
    footprint_audit: { paired_frames_checked: auditedFrames, overlapping_frames: overlappingFrames },
    trace_sha256: trace.digest("hex"),
  };
}

/** One case's scenario (`condition`: early, late or blocked; `strategic`: with the curved lane-change zone), as the demo runs it. */
export function curvedLaneChangeScenario(condition, strategic) {
  return createScenario(createGeometry(), condition, strategic);
}

export function runCurvedLaneChangeDemo() {
  const geometry = createGeometry();
  return {
    experiment: "synthetic-curved-strategic-lane-change", step_ms: STEP_NS / 1e6,
    geometry: geometry.summary, merging_entry_speed_mps: MERGING_SPEED_MPS,
    cases: Object.fromEntries(Object.entries(CONDITIONS).map(([condition, { targetFront, targetSpeed }]) =>
      [condition, {
        target_entry_front_m: targetFront, target_entry_speed_mps: targetSpeed,
        fixed: measure(createScenario(geometry, condition, false)),
        strategic: measure(createScenario(geometry, condition, true)),
      }])),
  };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, case: { type: "string" }, fixed: { type: "boolean" } } });
    const condition = values.case ?? "early";
    requireValid(Object.hasOwn(CONDITIONS, condition) && (values.export !== undefined || (values.case === undefined && !values.fixed)),
      "Usage: node research/corridor-curved-lane-change-demo.mjs [--export NEW_DIRECTORY [--case early|late|blocked] [--fixed]]");
    const output = values.export === undefined ? JSON.stringify(report = runCurvedLaneChangeDemo(), null, 2) :
      await writeCorridorPackage(createScenario(createGeometry(), condition, !values.fixed), values.export);
    process.stdout.write(`${output}\n`);
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(createScenario(createGeometry(), condition, !values.fixed))) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
