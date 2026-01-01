import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { pickRow, resultJsonOption, writeResultJson } from "./result-json.mjs";

const STEP_NS = 100_000_000;
const DURATION = 300;
const HOST_ID = "sensor-car";
const PERIOD_TICKS = 2;
const RANGE_M = 50;
const HALF_FOV = 0.25;
const HALF_VERTICAL_FOV = 0.06;
const INTENSITY_THRESHOLD = 0.15;
const TOLERANCE = 1e-7;
const REFERENCE = { id: "side-reference", min_m: [126, 1.8, 6], max_m: [127, 11, 8] };
const FOG = { id: "tunnel-fog", min_m: [94, -12, 5], max_m: [115, 12, 9],
  tick: 0, until_tick: DURATION + 1, optical_extinction_per_m: 0.08 };
const AMBIENT_START = 30;
const AMBIENT_DURATION = 450;
const AMBIENT = { condition: "fog", visibility_m: 12, rain_mm_h: 6, grip_scale: 0.72,
  cloud_cover: 0.95, surface: "wet", time_of_day_h: 17.5 };

function lane(id, start, end, successors, road_class) {
  return { id, centerline_m: [start, end], successors, road_class, allowed_types: ["car"] };
}

function arrival(id, tick, start_lane_id, end_lane_id, entry_front_s_m) {
  return { id, type: "car", tick, start_lane_id, end_lane_id, entry_front_s_m, desired_mps: 8, entry_speed_mps: 8 };
}

export function createMountedSensorScenario({ fog = false } = {}) {
  const mounted = { mount: { agent_id: HOST_ID, position_m: [1, 0, 0.9] }, period_ticks: PERIOD_TICKS, range_m: RANGE_M };
  return {
    manifest: {
      schema_version: "0.1", scenario_id: `synthetic-mounted-sensor-${fog ? "fog" : "clear"}`, site_id: "synthetic-hill",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: DURATION,
      source: { dataset: "synthetic", release: "mounted-sensor-1", recording_id: "incline-deck-and-tunnel" },
      closed_loop: { model: "lane-following-v1" },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: [
        lane("approach", [0, 0, 0], [30, 0, 6], ["bridge"], "ramp"),
        lane("bridge", [30, 0, 6], [75, 0, 6], ["tunnel"], "bridge"),
        lane("tunnel", [75, 0, 6], [150, 0, 6], ["exit"], "tunnel"),
        lane("exit", [150, 0, 6], [180, 0, 3], [], "rural"),
        lane("lower-road", [0, 0, -4], [180, 0, -4], [], "rural"),
      ],
      movements: [], stop_lines: [], signal_groups: [],
    },
    arrivals: [
      arrival("far-car", 1, "bridge", "exit", 23),
      arrival("near-car", 1, "bridge", "exit", 9),
      arrival(HOST_ID, 6, "approach", "exit", 17),
      arrival("lower-car", 6, "lower-road", "lower-road", 30),
    ],
    weather: { volumes: fog ? [structuredClone(FOG)] : [] },
    range_sensors: {
      sensors: [
        { ...mounted, id: "onboard-lidar", type: "lidar", azimuths_rad: [0, 0.16], elevations_rad: [0],
          min_return_intensity: INTENSITY_THRESHOLD },
        { ...mounted, id: "onboard-radar", type: "radar", half_fov_rad: HALF_FOV, half_vertical_fov_rad: HALF_VERTICAL_FOV },
      ],
      obstacles: [structuredClone(REFERENCE)],
    },
  };
}

function ambientScenario(condition) {
  const scenario = createMountedSensorScenario();
  scenario.manifest.scenario_id = `synthetic-mounted-sensor-${condition}`;
  scenario.manifest.duration_ticks = AMBIENT_DURATION;
  scenario.manifest.source.release = "ambient-weather-1";
  const clear = { condition: "clear", time_of_day_h: AMBIENT.time_of_day_h };
  scenario.weather.ambient = condition === "clear" ? clear : [
    { tick: 0, until_tick: AMBIENT_START, ...clear }, { tick: AMBIENT_START, until_tick: AMBIENT_DURATION + 1, ...AMBIENT },
  ];
  if (condition === "sheltered-tunnel") scenario.weather.volumes.push({ id: "tunnel-shelter",
    min_m: [75, -12, 4], max_m: [150, 12, 10], tick: 0, until_tick: AMBIENT_DURATION + 1, shelter_from_ambient: true });
  return scenario;
}

function sensorCounts() {
  return { scheduled_samples: 0, available_samples: 0, unavailable_samples: 0,
    unavailable_before_spawn: 0, unavailable_after_departure: 0 };
}

function worldPoint({ position_m, basis_enu }, local) {
  return position_m.map((value, axis) => local.reduce((result, offset, index) => result + offset * basis_enu[index][axis], value));
}

// Only match center-directed radar returns during the level portion of the route.
function auditRadar(measurement, agents, { lower_layer: lower, aligned_targets: aligned }) {
  const hostLane = agents.get(HOST_ID)?.lane_id;
  if (hostLane !== "bridge" && hostLane !== "tunnel") return;
  const { pose: { position_m: origin }, detections } = measurement;
  function candidate(id) {
    const actor = agents.get(id);
    if (!actor || (id !== "lower-car" && actor.lane_id !== "bridge" && actor.lane_id !== "tunnel")) return null;
    const [x, y, z] = actor.position_m.map((value, axis) => value - origin[axis]);
    const up = z + (actor.height_m ?? 1.5) / 2; // the body centre (1.5 m is the range sensors' height when none is given)
    const range = Math.hypot(x, y, up);
    if (range > RANGE_M || x <= 0 || Math.abs(y) > TOLERANCE) return null;
    const elevation = Math.atan2(up, Math.hypot(x, y));
    const visible = detections.some(row => Math.abs(row.range_m - range) <= TOLERANCE &&
      Math.abs(row.elevation_rad - elevation) <= TOLERANCE);
    return { range, elevation, visible };
  }
  const lowerActor = candidate("lower-car");
  if (lowerActor && Math.abs(lowerActor.elevation) > HALF_VERTICAL_FOV) {
    lower.opportunities++;
    lower.detections += Number(lowerActor.visible);
  }
  const near = candidate("near-car");
  const far = candidate("far-car");
  if (near && far && near.range < far.range && Math.abs(near.elevation) < HALF_VERTICAL_FOV &&
      Math.abs(far.elevation) < HALF_VERTICAL_FOV) {
    aligned.opportunities++;
    aligned.near_visible += Number(near.visible);
    aligned.far_visible += Number(far.visible);
  }
}

function runCase(scenario, condition) {
  const world = new CorridorWorld();
  const trafficTrace = createHash("sha256");
  const lidarTrace = createHash("sha256");
  const radarTrace = createHash("sha256");
  const lidar = { ...sensorCounts(), returns: 0 };
  const radar = { ...sensorCounts(), detections: 0,
    lower_layer: { opportunities: 0, detections: 0 },
    aligned_targets: { opportunities: 0, near_visible: 0, far_visible: 0 } };
  const hostPose = { lane_samples: { approach: 0, bridge: 0, tunnel: 0, exit: 0 }, peak_forward_up: 0 };
  const hostSpeeds = new Map();
  const tunnelLidar = { scans: 0, returns: 0 };
  const wallHits = new Map();
  let requested = 0;
  let completed = 0;
  let seenHost = false;
  let hostStart;
  let hostEnd;

  function sample(observation, events) {
    const { agents, range_measurements: measurements, weather, ...state } = observation;
    trafficTrace.update(JSON.stringify({ ...state, agents, events }) + "\n");
    const byId = new Map(agents.map(agent => [agent.id, agent]));
    const host = byId.get(HOST_ID);
    seenHost ||= host !== undefined;
    if (host) {
      hostStart ??= observation.time_ns;
      if (!hostSpeeds.has(host.lane_id)) hostSpeeds.set(host.lane_id, { sum: 0, samples: 0 });
      const speed = hostSpeeds.get(host.lane_id);
      speed.sum += Math.hypot(...host.velocity_mps);
      speed.samples++;
    } else if (seenHost) hostEnd ??= observation.time_ns;
    for (const measurement of measurements) {
      const isLidar = measurement.type === "lidar";
      const counts = isLidar ? lidar : radar;
      (isLidar ? lidarTrace : radarTrace).update(JSON.stringify(measurement) + "\n");
      counts.scheduled_samples++;
      if (measurement.status === "mount_unavailable") {
        counts.unavailable_samples++;
        if (seenHost) counts.unavailable_after_departure++;
        else counts.unavailable_before_spawn++;
        continue;
      }
      counts.available_samples++;
      if (isLidar) {
        lidar.returns += measurement.points.length;
        hostPose.lane_samples[host.lane_id]++;
        hostPose.peak_forward_up = Math.max(hostPose.peak_forward_up, measurement.pose.basis_enu[0][2]);
        if (host.lane_id !== "tunnel") continue;
        tunnelLidar.scans++;
        tunnelLidar.returns += measurement.points.length;
        for (const point of measurement.points) {
          const contact = worldPoint(measurement.pose, point.position_m);
          if (Math.abs(contact[0] - REFERENCE.min_m[0]) <= TOLERANCE &&
              contact.slice(1).every((value, index) =>
                value >= REFERENCE.min_m[index + 1] - TOLERANCE && value <= REFERENCE.max_m[index + 1] + TOLERANCE)) {
            wallHits.set(measurement.tick, { origin: measurement.pose.position_m, contact, ...point });
          }
        }
      } else {
        radar.detections += measurement.detections.length;
        auditRadar(measurement, byId, radar);
      }
    }
    for (const event of events) {
      if (event.type === "arrival_requested") requested++;
      if (event.type === "despawn") completed++;
    }
  }

  sample(world.reset(scenario), []);
  let result;
  do {
    result = world.step();
    sample(result.observation, result.events);
  } while (!result.done);
  return { wallHits, stats: {
    condition, vehicles_requested: requested, vehicles_completed: completed,
    lidar: { ...lidar, trace_sha256: lidarTrace.digest("hex") },
    radar: { ...radar, trace_sha256: radarTrace.digest("hex") },
    host_pose: hostPose, traffic_trace_sha256: trafficTrace.digest("hex"),
  }, host_mean_speed_mps: Object.fromEntries([...hostSpeeds].map(([lane, { sum, samples }]) => [lane, sum / samples])),
  host_travel_time_s: hostEnd === undefined ? null : (hostEnd - hostStart) / 1e9,
  tunnel_lidar: { ...tunnelLidar, wall_returns: wallHits.size } };
}

function compareWallReturns(clear, fog) {
  const result = { clear_samples: clear.size, fog_samples: fog.size, expected_suppressed: 0, expected_attenuated_retained: 0,
    unexpected_detections_or_misses: 0, max_retained_intensity_error: 0 };
  for (const [tick, { origin, contact, range_m: range }] of clear) {
    // This side wall and beam stay inside the fog box in Y and Z; only its east faces clip the ray.
    const xOverlap = Math.max(0, Math.min(contact[0], FOG.max_m[0]) - Math.max(origin[0], FOG.min_m[0]));
    const fogPath = range * xOverlap / (contact[0] - origin[0]);
    const expected = Math.exp(-2 * FOG.optical_extinction_per_m * fogPath);
    const hit = fog.get(tick);
    if (expected < INTENSITY_THRESHOLD) {
      result.expected_suppressed++;
      result.unexpected_detections_or_misses += Number(hit !== undefined);
      continue;
    }
    if (fogPath > 0) result.expected_attenuated_retained++;
    if (!hit || Math.abs(range - hit.range_m) > TOLERANCE) {
      result.unexpected_detections_or_misses++;
      continue;
    }
    result.max_retained_intensity_error = Math.max(result.max_retained_intensity_error, Math.abs(hit.intensity - expected));
  }
  for (const tick of fog.keys()) if (!clear.has(tick)) result.unexpected_detections_or_misses++;
  return result;
}

export function runMountedSensorExperiment() {
  const clear = runCase(createMountedSensorScenario(), "clear");
  const fog = runCase(createMountedSensorScenario({ fog: true }), "fog");
  return {
    experiment: "mounted-sensor-weather", duration_s: DURATION * STEP_NS / 1e9,
    setup: { lidar_threshold: INTENSITY_THRESHOLD, fog_extinction_per_m: FOG.optical_extinction_per_m,
      radar_half_vertical_fov_rad: HALF_VERTICAL_FOV, bridge_lower_road_separation_m: 10 },
    runs: [clear.stats, fog.stats], reference_wall: compareWallReturns(clear.wallHits, fog.wallHits),
  };
}

export function runAmbientWeatherExperiment() {
  const runs = ["clear", "ambient-fog", "sheltered-tunnel"].map(condition => {
    const { stats, host_mean_speed_mps, host_travel_time_s, tunnel_lidar } = runCase(ambientScenario(condition), condition);
    return { ...stats, host_mean_speed_mps, host_travel_time_s, tunnel_lidar };
  });
  return { experiment: "ambient-weather-tunnel", duration_s: AMBIENT_DURATION * STEP_NS / 1e9,
    weather_start_s: AMBIENT_START * STEP_NS / 1e9, ambient: { ...AMBIENT }, runs };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { "export-fog": { type: "string" }, "compare-ambient": { type: "boolean" },
      "export-ambient-shelter": { type: "string" }, ...resultJsonOption } });
    const resultPath = values["result-json"];
    delete values["result-json"];
    if (Object.keys(values).length > 1) throw new Error("Choose one mounted sensor experiment or export option.");
    if (values["export-fog"] !== undefined) {
      console.log(await writeCorridorPackage(createMountedSensorScenario({ fog: true }), values["export-fog"]));
    } else if (values["export-ambient-shelter"] !== undefined) {
      console.log(await writeCorridorPackage(ambientScenario("sheltered-tunnel"), values["export-ambient-shelter"]));
    } else console.log(JSON.stringify(report = values["compare-ambient"] ? runAmbientWeatherExperiment() : runMountedSensorExperiment(), null, 2));
    await writeResultJson(resultPath, { script: import.meta.url, parameters: values, report: () => (
      values["export-fog"] !== undefined ? pickRow(runMountedSensorExperiment().runs, "condition", "fog")
        : values["export-ambient-shelter"] !== undefined ? pickRow(runAmbientWeatherExperiment().runs, "condition", "sheltered-tunnel") : report),
      // host_pose.lane_samples counts host samples per lane (hostPose.lane_samples[lane]++).
      units: { lane_samples: "count" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
