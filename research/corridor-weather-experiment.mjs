import { createHash } from "node:crypto";

import { CorridorWorld } from "./corridor-world.mjs";

const STEP_NS = 100_000_000;
const CYCLE = 300;
const CYCLES = 6;
const DURATION = (CYCLES + 2) * CYCLE;

function lane(id, centerline_m, successors = [], road_class = "town") {
  return { id, centerline_m, successors, road_class, allowed_types: ["car", "motorcycle"] };
}

export function createCrosswalkWeatherScenario({ fog = false } = {}) {
  const map = {
    topology_version: "connected-3d-v1",
    lanes: [
      lane("west", [[-65, 0, 0], [-7, 0, 0]], ["east"]),
      lane("east", [[7, 0, 0], [90, 0, 0]]),
      lane("bridge", [[-65, 0, 6], [90, 0, 6]], [], "bridge"),
    ],
    movements: [{ id: "through", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-7, 0, 0], [7, 0, 0]] }],
    stop_lines: [{ id: "town-stop", lane_id: "west", line_m: [[-7, -2, 0], [-7, 2, 0]] }],
    signal_groups: [
      { id: "town", movement_ids: ["through"], stop_line_ids: ["town-stop"] },
      { id: "walk", movement_ids: [], stop_line_ids: [] },
    ],
    crosswalks: [{
      id: "town-crosswalk", signal_group_id: "walk", conflict_movement_ids: ["through"],
      path_m: [[0, -3.5, 0], [0, 3.5, 0]],
      polygon_m: [[-1, -3.5, 0], [1, -3.5, 0], [1, 3.5, 0], [-1, 3.5, 0]],
    }],
  };
  const arrivals = [];
  const pedestrians = [];
  const signalIntervals = [];
  for (let cycle = 0; cycle < DURATION / CYCLE; cycle++) {
    const start = cycle * CYCLE;
    const signal = (signal_group_id, state, from, to) => ({
      signal_group_id, state, tick: start + from, until_tick: start + to, source: "synthetic",
    });
    const cycleEnd = start + CYCLE === DURATION ? CYCLE + 1 : CYCLE;
    signalIntervals.push(
      signal("town", "green", 0, 120), signal("town", "yellow", 120, 135), signal("town", "red", 135, cycleEnd),
      signal("walk", "red", 0, 150), signal("walk", "green", 150, 235), signal("walk", "red", 235, cycleEnd),
    );
    if (cycle >= CYCLES) continue;
    arrivals.push(
      { id: `car-${cycle}`, type: "car", tick: start + 5, start_lane_id: "west", end_lane_id: "east", desired_mps: 9 },
      { id: `bridge-car-${cycle}`, type: "car", tick: start + 50, start_lane_id: "bridge", end_lane_id: "bridge", desired_mps: 13 },
      { id: `motorcycle-${cycle}`, type: "motorcycle", tick: start + 90, start_lane_id: "west", end_lane_id: "east", desired_mps: 10 },
    );
    pedestrians.push(
      { id: `northbound-${cycle}`, crosswalk_id: "town-crosswalk", tick: start + 140, speed_mps: 1.4 },
      { id: `southbound-${cycle}`, crosswalk_id: "town-crosswalk", tick: start + 170, speed_mps: 1.6, direction: -1 },
    );
  }

  return {
    manifest: {
      schema_version: "0.1", scenario_id: `synthetic-town-crosswalk-${fog ? "fog" : "clear"}`, site_id: "synthetic-town",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: DURATION,
      source: { dataset: "synthetic", release: "crosswalk-weather-1", recording_id: "crosswalk-pulses" },
      closed_loop: { model: "lane-following-v1" },
    },
    map, arrivals, pedestrians, signalIntervals,
    weather: { volumes: fog ? [{
      id: "ground-fog", min_m: [-6, -16, -0.5], max_m: [6, 22, 3],
      tick: 0, until_tick: DURATION + 1, optical_extinction_per_m: 0.1,
    }] : [] },
    range_sensors: {
      sensors: [
        { id: "crosswalk-lidar", type: "lidar", position_m: [0, -20, 1], yaw_rad: Math.PI / 2,
          period_ticks: 5, range_m: 50, azimuths_rad: [-0.08, 0, 0.08], min_return_intensity: 0.1 },
        { id: "crosswalk-radar", type: "radar", position_m: [0, -20, 1], yaw_rad: Math.PI / 2,
          period_ticks: 5, range_m: 50, half_fov_rad: Math.PI / 2 },
      ],
      obstacles: [
        { id: "near-marker", min_m: [-0.5, -15.5, 0], max_m: [-0.25, -15, 1.2] },
        { id: "reference-wall", min_m: [-4, 18, 0], max_m: [4, 20, 2] },
      ],
    },
  };
}

function measure(fog) {
  const world = new CorridorWorld();
  const trafficTrace = createHash("sha256");
  const measurementTrace = createHash("sha256");
  const counts = {
    pedestrians_requested: 0, pedestrians_completed: 0, vehicles_requested: 0, vehicles_completed: 0,
    lidar_samples: 0, lidar_returns: 0, radar_samples: 0, radar_detections: 0,
  };

  function sample({ range_measurements }) {
    measurementTrace.update(JSON.stringify(range_measurements));
    for (const measurement of range_measurements) {
      if (measurement.type === "lidar") {
        counts.lidar_samples++;
        counts.lidar_returns += measurement.points.length;
      } else {
        counts.radar_samples++;
        counts.radar_detections += measurement.detections.length;
      }
    }
  }

  sample(world.reset(createCrosswalkWeatherScenario({ fog })));
  let result;
  do {
    result = world.step();
    const { agents, pending, tick } = result.observation;
    sample(result.observation);
    trafficTrace.update(JSON.stringify({ agents, pending, events: result.events }));
    for (const event of result.events) {
      if (event.type === "pedestrian_requested") counts.pedestrians_requested++;
      if (event.type === "arrival_requested") counts.vehicles_requested++;
      if (event.type === "despawn") {
        if (event.agent_type === "pedestrian") counts.pedestrians_completed++;
        else counts.vehicles_completed++;
      }
    }
    const walking = agents.filter(agent => agent.type === "pedestrian").length;
    if (counts.pedestrians_requested !== counts.pedestrians_completed + walking + pending.pedestrian ||
        counts.vehicles_requested !== counts.vehicles_completed + agents.length - walking + pending.car + pending.motorcycle) {
      throw new Error(`Crosswalk demand conservation failed at tick ${tick}`);
    }
  } while (!result.done);

  return {
    condition: fog ? "fog" : "clear", ...counts,
    traffic_trace_sha256: trafficTrace.digest("hex"),
    measurement_trace_sha256: measurementTrace.digest("hex"),
  };
}

export function runCrosswalkWeatherExperiment() {
  return { experiment: "crosswalk-weather", duration_s: DURATION * STEP_NS / 1e9, runs: [measure(false), measure(true)] };
}
