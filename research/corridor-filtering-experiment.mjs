import { createHash } from "node:crypto";

import { CorridorWorld } from "./corridor-world.mjs";
import { createFilteringObserver } from "./filtering-observer.mjs";

const STEP_NS = 100_000_000;
const DURATION = 1100;
const WIDTH = 4.5;
const START = 9;
const END = 77;

export function createFilteringScenario({ enabled = true } = {}) {
  const stage = [[0, 0, 0], [120, 0, 0]];
  const map = {
    topology_version: "connected-3d-v1",
    lanes: [
      { id: "street", centerline_m: stage, left_boundary_m: [[0, WIDTH / 2, 0], [120, WIDTH / 2, 0]],
        right_boundary_m: [[0, -WIDTH / 2, 0], [120, -WIDTH / 2, 0]], allowed_types: ["car", "motorcycle"],
        successors: ["exit"], road_class: "town",
        ...(enabled ? { filtering: { width_m: WIDTH, side: "right", start_s_m: START, end_s_m: END } } : {}) },
      { id: "exit", centerline_m: [[126, 0, 0], [150, 0, 0]], allowed_types: ["car", "motorcycle"], successors: [] },
    ],
    movements: [{ id: "through", incoming_lane_id: "street", outgoing_lane_id: "exit", path_m: [[120, 0, 0], [126, 0, 0]] }],
    signal_groups: [{ id: "street-signal", stop_line_ids: ["street-stop"], movement_ids: ["through"] }],
    stop_lines: [{ id: "street-stop", lane_id: "street", line_m: [[120, -WIDTH / 2, 0], [120, WIDTH / 2, 0]] }],
  };
  return {
    manifest: {
      schema_version: "0.1", scenario_id: enabled ? "synthetic-slow-vehicle-filtering" : "synthetic-slow-vehicle-following",
      site_id: "synthetic-street", coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: DURATION,
      source: { dataset: "synthetic", release: "straight-filtering-1", recording_id: "slow-car" },
      closed_loop: { model: "lane-following-v1" },
    },
    map,
    signalIntervals: [{ signal_group_id: "street-signal", source: "synthetic", state: "green", tick: 0, until_tick: DURATION + 1 }],
    arrivals: [
      { id: "slow-car", type: "car", tick: 1, start_lane_id: "street", end_lane_id: "exit", desired_mps: 1.7 },
      { id: "motorcycle-1", type: "motorcycle", tick: 64, start_lane_id: "street", end_lane_id: "exit", desired_mps: 6 },
      { id: "motorcycle-2", type: "motorcycle", tick: 100, start_lane_id: "street", end_lane_id: "exit", desired_mps: 6 },
    ],
  };
}

function measure(enabled) {
  const scenario = createFilteringScenario({ enabled });
  const world = new CorridorWorld();
  const observer = createFilteringObserver({ width_m: WIDTH, centerline_m: [[START, 0, 0], [END, 0, 0]] });
  const requestTicks = new Map(scenario.arrivals.map(request => [request.id, request.tick]));
  const trace = createHash("sha256");
  observer.observe(world.reset(scenario));
  let policy_passes = 0;
  let completed = 0;
  let motorcycleTrips = 0;
  let motorcycleTicks = 0;
  let peak_lateral_offset_m = 0;
  let result;
  do {
    result = world.step();
    observer.observe(result.observation);
    trace.update(JSON.stringify(result));
    for (const agent of result.observation.agents) {
      peak_lateral_offset_m = Math.max(peak_lateral_offset_m, Math.abs(agent.lateral_offset_m ?? 0));
    }
    for (const event of result.events) {
      if (event.type === "filter_pass") policy_passes++;
      if (event.type === "despawn") {
        completed++;
        if (event.agent_type === "motorcycle") {
          motorcycleTrips++;
          motorcycleTicks += event.tick - requestTicks.get(event.agent_id);
        }
      }
    }
  } while (!result.done);
  return {
    enabled, policy_passes, completed, peak_lateral_offset_m,
    motorcycle_travel_mean_s: motorcycleTrips ? motorcycleTicks * STEP_NS / (motorcycleTrips * 1e9) : null,
    measurement: observer.result(), trace_sha256: trace.digest("hex"),
  };
}

export function runFilteringExperiment() {
  return { experiment: "synthetic-slow-vehicle-filtering", duration_s: DURATION * STEP_NS / 1e9,
    requested: createFilteringScenario().arrivals.length, runs: [measure(false), measure(true)] };
}
