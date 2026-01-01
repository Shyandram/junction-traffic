import { createHash } from "node:crypto";

import { createMixedCorridor, createTunnelClosureScenario } from "./corridor-example.mjs";
import { createParkingSurgeScenario } from "./corridor-parking-experiment.mjs";
import { createCrosswalkWeatherScenario } from "./corridor-weather-experiment.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { isRecord, requireValid } from "./road-map.mjs";
import { offsetSiteRoad } from "./site-geometry.mjs";
import { createSiteTunnelShelter } from "./site-tunnel-weather.mjs";
import { frameMessage, initialFrame, sceneMessage } from "./world-stream.mjs";

export const GENERATOR_VERSION = "corridor-generator-v1";

function createSampler(family, seed, variant) {
  const identity = JSON.stringify([GENERATOR_VERSION, family, seed, variant]);
  return (slot, min, max) => {
    const digest = createHash("sha256").update(identity).update("\0").update(slot).digest();
    return min + Math.floor(digest.readUInt32BE(0) / 0x1_0000_0000 * (max - min + 1));
  };
}

function scaleCorridorGeometry(map, scale) {
  // A common scale preserves original grades and applies exactly the same transform at seams.
  const scalePath = points => points.map(point => point.map(coordinate => coordinate * scale));
  for (const lane of map.lanes) lane.centerline_m = scalePath(lane.centerline_m);
  for (const movement of map.movements) movement.path_m = scalePath(movement.path_m);
  for (const stop of map.stop_lines) stop.line_m = scalePath(stop.line_m);
}

function varyMixedCorridor(sample) {
  const scenario = createMixedCorridor();
  const geometry_scale = sample("geometry-scale-percent", 94, 110) / 100;
  scaleCorridorGeometry(scenario.map, geometry_scale);
  return { scenario, parameters: { geometry_scale } };
}

function shiftPhaseStart(intervals, group, states, delta) {
  const phases = intervals.filter(phase => phase.signal_group_id === group);
  for (let index = 1; index < phases.length; index++) {
    if (!states.includes(phases[index].state)) continue;
    phases[index].tick += delta;
    phases[index - 1].until_tick += delta;
  }
}

function varyCrosswalkWeather(sample) {
  const fog = sample("has-fog", 0, 1) === 1;
  const scenario = createCrosswalkWeatherScenario({ fog });
  const optical_extinction_per_m = fog ? sample("fog-extinction-per-kilometer", 65, 125) / 1000 : 0;
  if (fog) scenario.weather.volumes[0].optical_extinction_per_m = optical_extinction_per_m;

  const road_phase_shift_ticks = sample("road-phase-shift", -4, 4);
  const walk_phase_shift_ticks = sample("walk-phase-shift", -4, 4);
  shiftPhaseStart(scenario.signalIntervals, "town", ["yellow", "red"], road_phase_shift_ticks);
  shiftPhaseStart(scenario.signalIntervals, "walk", ["green"], walk_phase_shift_ticks);
  for (const pedestrian of scenario.pedestrians) {
    pedestrian.tick += sample(`pedestrian-arrival:${pedestrian.id}`, -5, 5);
    const speedScale = sample(`pedestrian-speed:${pedestrian.id}`, 95, 105) / 100;
    pedestrian.speed_mps = Math.round(pedestrian.speed_mps * speedScale * 1000) / 1000;
  }

  return {
    scenario,
    parameters: { fog, optical_extinction_per_m, road_phase_shift_ticks, walk_phase_shift_ticks },
  };
}

function varyTunnelClosure(sample) {
  const detour_available = sample("has-detour", 0, 1) === 1;
  const scenario = createTunnelClosureScenario(detour_available);
  const geometry_scale = sample("geometry-scale-percent", 94, 110) / 100;
  scaleCorridorGeometry(scenario.map, geometry_scale);
  const tick = sample("closure-start", 2860, 3340);
  const until_tick = tick + sample("closure-duration", 3330, 3870);
  for (const interval of scenario.closures) Object.assign(interval, { tick, until_tick });
  const { manifest } = scenario;
  Object.assign(manifest.closed_loop.experiment, { tick, until_tick });
  // A queue left by a full closure needs more clearing time when the road and demand both vary.
  const previousEnd = manifest.duration_ticks;
  manifest.duration_ticks += 3_000;
  for (const interval of scenario.signalIntervals) {
    if (interval.until_tick === previousEnd + 1) interval.until_tick = manifest.duration_ticks + 1;
  }
  return { scenario, parameters: { geometry_scale, detour_available, closure_tick: tick, reopen_tick: until_tick } };
}

function varyParkingSurge(sample) {
  const entry_gates = sample("entry-gates", 2, 3);
  const scenario = createParkingSurgeScenario({ entryGates: entry_gates });
  const release_tick = sample("parking-release", 12_200, 12_800);
  for (const arrival of scenario.arrivals) {
    if (arrival.parking) arrival.parking.release_tick = release_tick;
  }
  scenario.manifest.closed_loop.experiment.release_tick = release_tick;
  return { scenario, parameters: { entry_gates, release_tick } };
}

function varyMountainParkingSurge(sample) {
  const scenario = createMixedCorridor();
  const { map, manifest } = scenario;
  const geometry_scale = sample("geometry-scale-percent", 94, 110) / 100;
  const burst_first_base_tick = sample("burst-start", 1_100, 1_500);
  const burst_base_headway_ticks = sample("burst-headway", 17, 25);
  const parking_visits = sample("parking-visits", 24, 30);
  const entry_service_ticks = sample("entry-service-ticks", 90, 110);
  const release_tick = sample("parking-release", 6_100, 6_300);
  const mountain = map.lanes.find(lane => lane.id === "mountain");
  const split = mountain.centerline_m.at(-1);
  const merge = [1035, -11, 36];
  const entry = "mountain-parking-entry";
  const exit = "mountain-parking-exit";
  const through = "mountain-through";
  const outlet = "mountain-outlet";
  const facility = "mountain-parking";
  const accessLane = (id, centerline_m, successors, road_class, speed_limit_mps) => ({ id, centerline_m, successors,
    road_class, speed_limit_mps, width_m: 3.5, allowed_types: [...mountain.allowed_types] });

  mountain.successors = [through, entry];
  map.lanes.push(
    accessLane(through, [split, [970, 12, 35], merge], [outlet], "mountain", 14),
    accessLane(entry, [split, [929, 43, 32], [947, 49, 32]], [], "ramp", 6),
    accessLane(exit, [[956, 57, 32], [981, 61, 33], [1001, 43, 34], [1016, 8, 35], merge], [outlet], "ramp", 8),
    accessLane(outlet, [merge, [1140, -49, 41]], [], "mountain", 14),
  );
  scaleCorridorGeometry(map, geometry_scale);
  // Reserve the shared pavement until the split paths are safely separated.
  map.path_conflicts = [{ id: "mountain-parking-diverge", paths: [through, entry].map(lane_id =>
    [{ lane_id, start_s_m: 0, end_s_m: 13 * geometry_scale }]) }];
  map.merge_zones = [{ target_lane_id: outlet, approach_lane_ids: [through, exit],
    hold_distance_m: 20 * geometry_scale, outlet_clearance_m: 8 * geometry_scale }];

  scenario.arrivals = [];
  for (let index = 0; index < 32; index++) {
    scenario.arrivals.push(
      { id: `through-${index + 1}`, type: index % 3 === 0 ? "motorcycle" : "car", tick: 70 + index * 164,
        start_lane_id: "town", end_lane_id: outlet, desired_mps: 15 },
      { id: `lower-${index + 1}`, type: index % 2 === 0 ? "car" : "motorcycle", tick: 110 + index * 157,
        start_lane_id: "lower-road", end_lane_id: "lower-road", desired_mps: 12 },
    );
  }
  for (let index = 0; index < parking_visits; index++) {
    scenario.arrivals.push({ id: `visitor-${index + 1}`, type: index % 4 === 0 ? "motorcycle" : "car",
      tick: burst_first_base_tick + index * burst_base_headway_ticks, start_lane_id: "town", end_lane_id: entry, desired_mps: 13,
      parking: { facility_id: facility, dwell_ticks: sample(`parking-dwell:${index}`, 250, 350), release_tick,
        exit_end_lane_id: outlet } });
  }
  scenario.parking = { facilities: [{ id: facility, entry_lane_id: entry, exit_lane_id: exit,
    capacity: parking_visits, entry_gates: 1, entry_service_ticks, exit_gates: 2, exit_service_ticks: 45 }], initial_parked: [] };
  // Keep a full washout after the venue releases all visitors onto the single receiving lane.
  manifest.duration_ticks = 9_000;
  manifest.source.recording_id = "mountain-parking-burst";
  manifest.closed_loop.experiment = { facility_id: facility, burst_origin_lane_id: "town", entry_approach_lane_id: "mountain" };

  return { scenario, parameters: { geometry_scale, burst_first_base_tick, burst_base_headway_ticks, parking_visits,
    entry_service_ticks, release_tick } };
}

function addMountainParkingObservations(scenario, sample, scale) {
  const { map, manifest } = scenario;
  const { centerline_m: tunnel } = map.lanes.find(lane => lane.id === "tunnel");
  const [bridgeStart] = map.lanes.find(lane => lane.id === "bridge").centerline_m;
  const rain_mm_h = sample("sensor-rain", 24, 34);
  const optical_extinction_per_m = sample("sensor-fog-extinction", 55, 75) / 1000;
  const radar_seed = sample("sensor-radar-seed", 0, 2 ** 31 - 1);
  const mount_agent_id = "visitor-8";
  const until_tick = manifest.duration_ticks + 1;
  const shelter = createSiteTunnelShelter([{
    id: "generated-tunnel", right_edge_m: offsetSiteRoad(tunnel, -5.5, { preserveVertices: true }),
    left_edge_m: offsetSiteRoad(tunnel, 5.5, { preserveVertices: true }),
  }], 5.2, until_tick);
  const [x, y, z] = tunnel[1];
  scenario.weather = {
    ambient: { condition: "rain", rain_mm_h, visibility_m: 220, grip_scale: 0.78, surface: "wet" },
    volumes: [...shelter.volumes, { id: "generated-tunnel-fog", tick: 0, until_tick,
      min_m: [x - 45 * scale, y - 9, z - 6], max_m: [x + 45 * scale, y + 9, z + 8], optical_extinction_per_m }],
  };
  const mount = { agent_id: mount_agent_id, position_m: [1.05, 0, 0.85] };
  const rain = { seed: radar_seed, trials_per_scan: 12, reference_rain_mm_h: 25, probability_at_reference: 0.55 };
  scenario.range_sensors = { sensors: [
    { id: "visitor-lidar", type: "lidar", mount, period_ticks: 10, latency_ticks: 2, range_m: 65,
      azimuths_rad: [-0.08, 0, 0.08], elevations_rad: [-0.04, 0, 0.04], min_return_intensity: 0.03,
      fog_backscatter: { range_bin_m: 2, backscatter_fraction: 0.65 } },
    { id: "visitor-radar", type: "radar", mount, period_ticks: 10, latency_ticks: 3, range_m: 65,
      half_fov_rad: 0.35, half_vertical_fov_rad: 0.14, rain_clutter: rain,
      measurement_error: { seed: radar_seed, range_half_width_m: 0.2, radial_speed_half_width_mps: 0.12 } },
    { id: "bridge-radar", type: "radar", position_m: [bridgeStart[0] + 10, bridgeStart[1], bridgeStart[2] + 1],
      yaw_rad: 0, period_ticks: 20, latency_ticks: 1, range_m: 65, half_fov_rad: 0.18, half_vertical_fov_rad: 0.08, rain_clutter: rain },
  ] };
  scenario.driver_visibility = { observers: [{ id: "visitor-eye", agent_id: mount_agent_id,
    target_ids: ["visitor-7", "visitor-9"], eye_offset_m: [0.9, 0, 1.1], range_m: 65,
    half_fov_rad: 0.5, half_vertical_fov_rad: 0.23, min_transmission: 0.45, period_ticks: 10 }] };
  return { rain_mm_h, optical_extinction_per_m, radar_seed, mount_agent_id };
}

const builders = new Map([
  ["mixed-corridor", varyMixedCorridor],
  ["crosswalk-weather", varyCrosswalkWeather],
  ["tunnel-closure", varyTunnelClosure],
  ["parking-surge", varyParkingSurge],
  ["mountain-parking-surge", varyMountainParkingSurge],
]);

export const SCENARIO_FAMILIES = Object.freeze([...builders.keys()]);

function varyArrivals(scenario, sample) {
  const arrival_jitter_ticks = sample("arrival-jitter-ticks", 2, 6);
  const cruise_speed_scale = sample("cruise-speed-percent", 92, 108) / 100;
  const motorcycle_probability = sample("motorcycle-percent", 25, 45) / 100;
  const retainedTypes = new Set();
  let motorcycles = 0;
  for (const arrival of scenario.arrivals) {
    const { id, type, tick, desired_mps } = arrival;
    arrival.tick = Math.max(1, tick + sample(`vehicle-arrival:${id}`, -arrival_jitter_ticks, arrival_jitter_ticks));
    const speedScale = sample(`vehicle-speed:${id}`, 96, 104) / 100;
    arrival.desired_mps = Math.round(desired_mps * cruise_speed_scale * speedScale * 1000) / 1000;
    // Retaining one original request of each type preserves mixed flow even for short demand sequences.
    if (retainedTypes.has(type)) {
      const draw = sample(`vehicle-type:${id}`, 0, 9999) / 10000;
      arrival.type = draw < motorcycle_probability ? "motorcycle" : "car";
    } else {
      retainedTypes.add(type);
    }
    if (arrival.type === "motorcycle") motorcycles++;
  }
  scenario.arrivals.sort((a, b) => a.tick - b.tick);
  return {
    arrival_jitter_ticks, cruise_speed_scale, motorcycle_probability,
    cars: scenario.arrivals.length - motorcycles, motorcycles,
  };
}

/** Generate an independent finite corridor scenario suitable for the standard closed-loop world. */
export function generateCorridorScenario(settings) {
  requireValid(isRecord(settings), "Expected scenario generation settings");
  const { family, seed: seedValue, variant: variantValue = 0, rainFogSensors = false } = settings;
  requireValid(builders.has(family), "Unknown scenario family");
  requireValid(Number.isSafeInteger(seedValue) && seedValue >= 0, "Seed must be a nonnegative safe integer");
  requireValid(Number.isSafeInteger(variantValue) && variantValue >= 0, "Variant must be a nonnegative safe integer");
  requireValid(typeof rainFogSensors === "boolean" && (!rainFogSensors || family === "mountain-parking-surge"),
    "Rain and fog sensors require the mountain parking family");
  const seed = Math.max(0, seedValue);
  const variant = Math.max(0, variantValue);
  const sample = createSampler(family, seed, variant);
  const { scenario, parameters } = builders.get(family)(sample);
  Object.assign(parameters, varyArrivals(scenario, sample));
  if (rainFogSensors) parameters.rain_fog_sensors = addMountainParkingObservations(scenario, sample, parameters.geometry_scale);
  const lastRequestTick = Math.max(scenario.arrivals.at(-1).tick, scenario.pedestrians?.at(-1)?.tick ?? 0);
  parameters.warm_down_ticks = scenario.manifest.duration_ticks - lastRequestTick;
  scenario.manifest.scenario_id = `${GENERATOR_VERSION}-${family}-${seed}-${variant}${rainFogSensors ? "-rain-fog" : ""}`;
  scenario.manifest.generation = { version: GENERATOR_VERSION, family, seed, variant, parameters };
  return scenario;
}

function checkDemandEvents(expected, counts) {
  return {
    missing: [...expected].filter(id => !counts.has(id)).sort(),
    unexpected: [...counts.keys()].filter(id => !expected.has(id)).sort(),
    duplicate: [...counts.keys()].filter(id => counts.get(id) > 1).sort(),
  };
}

/** Replay a portable generated scenario and verify every demand request spawned and finished exactly once. */
export function auditGeneratedCorridor(scenario) {
  const world = new CorridorWorld();
  const initial = world.reset(scenario);
  const expected = new Set([...scenario.arrivals, ...(scenario.pedestrians ?? [])].map(request => request.id));
  const spawnEvents = new Map();
  const completionEvents = new Map();
  const scenarioHash = createHash("sha256").update(JSON.stringify(scenario)).digest("hex");
  const replayHash = createHash("sha256");
  const record = message => replayHash.update(JSON.stringify(message) + "\n");
  record(sceneMessage(scenario));
  record(initialFrame(initial));
  let result;
  do {
    result = world.step();
    if (result.scene_update) record(result.scene_update);
    record(frameMessage(result));
    for (const event of result.events) {
      const counts = event.type === "spawn" ? spawnEvents : event.type === "despawn" ? completionEvents : null;
      if (counts) counts.set(event.agent_id, (counts.get(event.agent_id) ?? 0) + 1);
    }
  } while (!result.done);
  const spawns = checkDemandEvents(expected, spawnEvents);
  const completions = checkDemandEvents(expected, completionEvents);
  const { observation, end_reason } = result;
  const remaining_agent_ids = observation.agents.map(agent => agent.id).sort();
  const demandComplete = [spawns, completions].every(checks => Object.values(checks).every(ids => ids.length === 0));
  const drained = remaining_agent_ids.length === 0 && Object.values(observation.pending).every(count => count === 0);
  const reachedDuration = observation.tick === scenario.manifest.duration_ticks && end_reason === "duration_reached";
  return {
    status: demandComplete && drained && reachedDuration ? "accepted" : "rejected",
    final_tick: observation.tick, end_reason, expected_agents: expected.size,
    spawned_agents: spawnEvents.size, completed_agents: completionEvents.size,
    missing_spawn_ids: spawns.missing, missing_completion_ids: completions.missing,
    unexpected_spawn_ids: spawns.unexpected, unexpected_completion_ids: completions.unexpected,
    duplicate_spawn_ids: spawns.duplicate, duplicate_completion_ids: completions.duplicate,
    remaining_agent_ids, pending: observation.pending,
    scenario_sha256: scenarioHash, replay_sha256: replayHash.digest("hex"),
  };
}
