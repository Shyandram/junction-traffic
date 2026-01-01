import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createMountedSensorScenario } from "./corridor-mounted-sensor-experiment.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const modes = ["clear", "weather", "fault", "immediate"];
const host = "sensor-car";
const componentId = "radar-front";
const takeoverTick = 90;
const faultTick = 186;
const rainFrom = 20;
const rainUntil = 201;
const delays = { lidar: 2, radar: 5 };
const shelter = { min_m: [75, -20, 3], max_m: [150, 20, 11] };

function referenceDrive(behaviourLegacy) {
  const world = new CorridorWorld();
  const scenario = createMountedSensorScenario();
  if (behaviourLegacy !== undefined) scenario.manifest.closed_loop.behaviour_legacy = behaviourLegacy;
  world.reset(scenario);
  const poses = new Map();
  let frame;
  do {
    frame = world.step();
    const carrier = frame.observation.agents.find(row => row.id === host);
    if (carrier) poses.set(frame.observation.tick, carrier);
  } while (!frame.done);
  return poses;
}

/** `behaviourLegacy` is written into the manifest only when given (G27 1b Task 5); absent keeps the engine default. */
function buildReplay(mode, reference, behaviourLegacy) {
  requireValid(modes.includes(mode), `Unknown sensor continuity case: ${mode}`);
  const scenario = createMountedSensorScenario();
  const { manifest, range_sensors: { sensors } } = scenario;
  manifest.scenario_id = `synthetic-sensor-continuity-${mode}`;
  manifest.source = { dataset: "synthetic", release: "sensor-continuity-1", recording_id: mode };
  Object.assign(manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1",
    ...(behaviourLegacy !== undefined && { behaviour_legacy: behaviourLegacy }) });
  const duration = manifest.duration_ticks;
  if (mode !== "clear") {
    scenario.weather.ambient = [{ tick: rainFrom, until_tick: rainUntil, rain_mm_h: 25 }];
    scenario.weather.volumes = [{ id: "tunnel-shelter", ...shelter, tick: 0, until_tick: duration + 1, shelter_from_ambient: true },
      { id: "tunnel-fog-pocket", min_m: [85, -12, 4], max_m: [105, 12, 9], tick: 0, until_tick: duration + 1,
        optical_extinction_per_m: 0.12 }];
  }
  for (const sensor of sensors) sensor.latency_ticks = mode === "immediate" ? 0 : delays[sensor.type];
  const [lidar, radar] = sensors;
  lidar.min_return_intensity = 0.025;
  lidar.fog_backscatter = { range_bin_m: 2, backscatter_fraction: 0.7 };
  radar.mount = { ...radar.mount, component_id: componentId };
  radar.rain_clutter = { seed: 47, trials_per_scan: 12, reference_rain_mm_h: 25, probability_at_reference: 0.6 };
  scenario.driver_visibility = { observers: [{ id: "carrier-eye", agent_id: host,
    target_ids: ["near-car", "far-car", "lower-car"], eye_offset_m: [1, 0, 1.1], range_m: 55, half_fov_rad: 0.4,
    half_vertical_fov_rad: 0.22, min_transmission: 0.4, period_ticks: 2 }] };

  requireValid(reference.has(takeoverTick) && reference.has(faultTick), "Reference drive does not cover the component fault");
  const last = [...reference.keys()].at(-1);
  const actions = Array.from({ length: duration }, (_, index) => ({ target_tick: index + 1 }));
  for (let tick = takeoverTick; tick <= last; tick++) {
    const { position_m, yaw_rad, pitch_rad, velocity_mps } = reference.get(tick);
    const failed = (mode === "fault" || mode === "immediate") && tick >= faultTick;
    actions[tick - 1].physics = { moving: [{ agent_id: host, position_m, yaw_rad, pitch_rad, velocity_mps,
      damage: { disabled: false, components: [{ id: componentId, kind: "sensor", state: failed ? "failed" : "intact",
        remaining_function: failed ? 0 : 1 }] } }] };
  }
  actions[last].physics = { cleared: [host] };
  return { scenario, actions };
}

function rainPointInsideShelter(row, hit) {
  const { range_m: r, azimuth_rad: azimuth, elevation_rad: elevation } = hit;
  const local = [r * Math.cos(elevation) * Math.cos(azimuth), r * Math.cos(elevation) * Math.sin(azimuth), r * Math.sin(elevation)];
  return row.pose.position_m.every((origin, axis) => {
    const point = origin + local.reduce((sum, value, index) => sum + value * row.pose.basis_enu[index][axis], 0);
    return point >= shelter.min_m[axis] && point <= shelter.max_m[axis];
  });
}

function count(rows) {
  return { samples: rows.length,
    available_empty: rows.filter(row => !row.status && (row.points ?? row.detections).length === 0).length,
    mount_unavailable: rows.filter(row => row.status === "mount_unavailable").length,
    mount_damaged: rows.filter(row => row.status === "mount_damaged").length };
}
const hardRadar = row => row?.detections.filter(hit => hit.return_kind === "hard_target") ?? [];
const hardLidar = row => row?.points.filter(hit => hit.return_kind !== "fog_backscatter") ?? [];
const sensorKey = row => `${row.sensor_id}:${row.tick}`;

function expectedSchedule(scenario) {
  const due = new Set();
  for (const sensor of scenario.range_sensors.sensors) {
    const { id: sensor_id, period_ticks: period, latency_ticks: latency, phase_tick: phase = 0 } = sensor;
    for (let tick = phase; tick + latency <= scenario.manifest.duration_ticks; tick += period) due.add(sensorKey({ sensor_id, tick }));
  }
  return due;
}

function auditSchedule(rows, expected) {
  const keys = new Set(rows.map(sensorKey));
  return { duplicate: rows.length - keys.size,
    missing: [...expected].filter(key => !keys.has(key)).length,
    unexpected: [...keys].filter(key => !expected.has(key)).length };
}

function measure({ scenario, actions }, mode) {
  const world = new CorridorWorld();
  const truth = createHash("sha256"), sensorTrace = createHash("sha256"), lidar = [], radar = [];
  const visibility = { far_occluded_by_near: 0, near_attenuated: 0, lower_outside_view: 0 };
  let invalidClockRows = 0, requested = 0, exited = 0, removed = 0, componentTick = null;
  function sample({ tick, time_ns, agents, pending, range_measurements, driver_visibility }) {
    const states = agents.map(({ id, type, position_m, velocity_mps, yaw_rad, pitch_rad, roll_rad, length_m, width_m, height_m, physics_state }) =>
      [id, type, position_m, velocity_mps, yaw_rad, pitch_rad, roll_rad, length_m, width_m, height_m, physics_state]);
    truth.update(JSON.stringify({ tick, states, pending }) + "\n");
    sensorTrace.update(JSON.stringify(range_measurements) + "\n");
    const [observer] = driver_visibility;
    const far = observer?.targets?.find(row => row.target_id === "far-car");
    const near = observer?.targets?.find(row => row.target_id === "near-car");
    const lower = observer?.targets?.find(row => row.target_id === "lower-car");
    if (far?.status === "occluded" && far.blocker_ids.includes("near-car")) visibility.far_occluded_by_near++;
    if (near?.status === "attenuated") visibility.near_attenuated++;
    if (lower?.status === "outside_view") visibility.lower_outside_view++;
    for (const row of range_measurements) {
      (row.type === "lidar" ? lidar : radar).push(row);
      const delay = mode === "immediate" ? 0 : delays[row.type];
      if (row.tick + delay !== tick || row.available_tick !== tick || row.available_time_ns !== time_ns ||
          row.time_ns !== row.tick * scenario.manifest.step_ns) invalidClockRows++;
    }
  }
  sample(world.reset(scenario));
  for (const action of actions) {
    const { observation, events } = world.step(action);
    for (const event of events) {
      if (event.type === "arrival_requested") requested++;
      if (event.type === "despawn") {
        if (event.reason === "disabled_vehicle_cleared") removed++;
        else exited++;
      }
      if (event.type === "vehicle_component_state" && event.agent_id === host && event.component_id === componentId &&
          event.state === "failed") componentTick ??= observation.tick;
    }
    const pending = Object.values(observation.pending).reduce((sum, value) => sum + value, 0);
    requireValid(requested === observation.agents.length + pending + exited + removed,
      `Sensor comparison demand does not balance at tick ${observation.tick}`);
    sample(observation);
  }
  requireValid(requested === exited + removed, "Sensor comparison did not finish all trips");
  const clutter = radar.flatMap(row => row.detections.filter(hit => hit.return_kind === "rain_clutter").map(hit => ({ row, hit })));
  return { lidar, radar, invalidClockRows, componentTick, expected: expectedSchedule(scenario), summary: { requested, exited, removed, visibility,
    traffic_sha256: truth.digest("hex"), sensor_sha256: sensorTrace.digest("hex"),
    lidar: { ...count(lidar), hard_returns: lidar.reduce((sum, row) => sum + hardLidar(row).length, 0),
      fog_backscatter: lidar.reduce((sum, row) => sum + row.points.filter(hit => hit.return_kind === "fog_backscatter").length, 0) },
    radar: { ...count(radar), hard_returns: radar.reduce((sum, row) => sum + hardRadar(row).length, 0), rain_clutter: clutter.length,
      sheltered_clutter: clutter.filter(({ row, hit }) => rainPointInsideShelter(row, hit)).length,
      clutter_outside_rain_window: clutter.filter(({ row }) => row.tick < rainFrom || row.tick >= rainUntil).length } } };
}

function compareWeather(clear, wet) {
  const lidar = new Map(wet.lidar.map(row => [row.tick, hardLidar(row)]));
  const radar = new Map(wet.radar.map(row => [row.tick, hardRadar(row)]));
  let attenuated = 0, unchanged = 0;
  for (const row of clear.lidar) for (const hit of hardLidar(row)) {
    if (lidar.get(row.tick)?.some(wetHit => wetHit.beam_index === hit.beam_index && Math.abs(wetHit.range_m - hit.range_m) < 1e-8 &&
      wetHit.intensity < hit.intensity - 1e-8)) attenuated++;
  }
  for (const row of clear.radar) {
    const hits = hardRadar(row);
    if (hits.length && JSON.stringify(hits) === JSON.stringify(radar.get(row.tick))) unchanged += hits.length;
  }
  return { matching_hard_lidar_returns_attenuated: attenuated, hard_radar_returns_unchanged: unchanged };
}

export function compareSensorContinuity({ behaviourLegacy } = {}) {
  const reference = referenceDrive(behaviourLegacy);
  const results = Object.fromEntries(modes.map(mode => [mode, measure(buildReplay(mode, reference, behaviourLegacy), mode)]));
  const { clear, weather, fault, immediate } = results;
  const original = new Map([...immediate.lidar, ...immediate.radar].map(row => [sensorKey(row), row]));
  function captured({ available_tick, available_time_ns, ...record }) { return JSON.stringify(record); }
  const delayed = [...fault.lidar, ...fault.radar];
  const contentMismatches = delayed.filter(row => !original.has(sensorKey(row)) || captured(row) !== captured(original.get(sensorKey(row)))).length;
  const delayedSchedule = auditSchedule(delayed, fault.expected);
  const immediateSchedule = auditSchedule([...immediate.lidar, ...immediate.radar], immediate.expected);
  const damaged = fault.radar.filter(row => row.status === "mount_damaged");
  const inFlight = fault.radar.filter(row => !row.status && row.tick < faultTick && row.available_tick >= faultTick);
  return { study: "sensor-continuity-v1", cases: Object.fromEntries(modes.map(mode => [mode, results[mode].summary])),
    weather: compareWeather(clear, weather),
    delivery: { compared_rows: delayed.length, content_mismatches: contentMismatches,
      invalid_clock_rows: Object.values(results).reduce((sum, row) => sum + row.invalidClockRows, 0),
      duplicate_deliveries: delayedSchedule.duplicate, missing_deliveries: delayedSchedule.missing,
      unexpected_deliveries: delayedSchedule.unexpected, invalid_immediate_capture_schedule: Object.values(immediateSchedule).reduce((sum, n) => sum + n, 0),
      captures_not_yet_delivered_at_end: immediate.expected.size - fault.expected.size },
    fault: { injected_tick: faultTick, component_event_tick: fault.componentTick,
      first_damaged_capture_tick: damaged[0]?.tick, first_damaged_available_tick: damaged[0]?.available_tick,
      healthy_radar_deliveries_after_fault: inFlight.length, in_flight_hard_radar_returns: inFlight.reduce((sum, row) => sum + hardRadar(row).length, 0),
      damaged_samples_with_returns: damaged.filter(row => row.detections.length).length,
      lidar_returns_after_fault: fault.lidar.filter(row => row.tick >= faultTick).reduce((sum, row) => sum + row.points.length, 0) } };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" }, "behaviour-legacy": { type: "string" } } });
    const behaviourLegacy = values["behaviour-legacy"];
    requireValid(values.export !== undefined || values.case === undefined, "Use --case with --export");
    if (!values.export) console.log(JSON.stringify(report = compareSensorContinuity({ behaviourLegacy }), null, 2));
    else {
      const { scenario, actions } = buildReplay(values.case ?? "fault", referenceDrive(behaviourLegacy), behaviourLegacy);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(action => JSON.stringify(action)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareSensorContinuity({ behaviourLegacy }), "cases", values.case ?? "fault")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
