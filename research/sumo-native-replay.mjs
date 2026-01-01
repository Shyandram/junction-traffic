import { createHash } from "node:crypto";
import { open, rename } from "node:fs/promises";
import { join } from "node:path";
import { compileWeather } from "./corridor-weather.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { compileDriverVisibility } from "./driver-visibility.mjs";
import { compileRangeSensors } from "./range-sensors.mjs";
import { readJsonLines } from "./replay.mjs";
import { requireValid } from "./road-map.mjs";
import { sceneMessage } from "./world-stream.mjs";

const classShape = new Map(["car", "motorcycle"].map(type => [type, corridorVehicleFootprint(type)]));

export function sumoActorPose(row, vehicle, location) {
  requireValid(location, `Unknown SUMO lane: ${row[1]}`);
  const [sumo_id, , frontS, x, y, z, degrees, speed, slope = 0] = row;
  requireValid((row.length === 8 || row.length === 9) && [frontS, x, y, z, degrees, speed, slope].every(Number.isFinite) &&
    frontS >= 0 && speed >= 0 && Math.abs(slope) <= 90,
    `Invalid native SUMO position or speed: ${sumo_id}`);
  const { request: { id, type } } = vehicle;
  const { length_m, width_m } = classShape.get(type);
  const yaw_rad = (90 - degrees) * Math.PI / 180;
  const pitch_rad = slope * Math.PI / 180;
  const dx = Math.cos(yaw_rad) * Math.cos(pitch_rad), dy = Math.sin(yaw_rad) * Math.cos(pitch_rad), dz = Math.sin(pitch_rad);
  const { start_m, station_scale = 1, ...section } = location;
  return { id, type, valid: true, ...section, s_m: Math.max(0, start_m + frontS * station_scale - length_m / 2),
    position_m: [x - dx * length_m / 2, y - dy * length_m / 2, z - dz * length_m / 2],
    velocity_mps: [dx * speed, dy * speed, dz * speed], yaw_rad, ...(row.length === 9 && { pitch_rad }), length_m, width_m,
    sumo_front_position_m: [x, y, z], sumo_front_s_m: frontS, sumo_lane_id: row[1] };
}

export function compileNativeReplayEnvironment(scenario, stride, durationTicks) {
  const { weather, range_sensors, driver_visibility } = scenario;
  const environment = weather === undefined ? undefined : compileWeather(weather);
  const ranging = range_sensors === undefined ? undefined : compileRangeSensors(range_sensors);
  const vision = driver_visibility === undefined ? undefined : compileDriverVisibility(driver_visibility, range_sensors?.obstacles);
  function requireSampled({ id, phase_tick: phase = 0, period_ticks: period = 1 }) {
    // The final observation is always emitted, including when it falls between stride samples.
    if (phase >= durationTicks) return;
    requireValid(phase % stride === 0 && (period >= durationTicks - phase || period % stride === 0),
      `Sensor ${id} has observations outside the native sample stride; use --sample-stride 1 or align its phase and period`);
  }
  range_sensors?.sensors?.forEach(requireSampled);
  driver_visibility?.observers.forEach(observer => requireSampled({ id: observer.id, period_ticks: observer.period_ticks }));
  return observation => {
    if (environment) observation.weather = environment.at(observation.tick);
    if (ranging) observation.range_measurements = ranging.sample(observation, environment);
    if (vision) observation.driver_visibility = vision.sample(observation, environment);
  };
}

export async function writeLibsumoTraceReplay({ scenario, folder, stride, vehicles, locations, signalSnapshot, totals,
  observeEnvironment = compileNativeReplayEnvironment(scenario, stride, scenario.manifest.duration_ticks) }) {
  const { manifest, map, range_sensors } = scenario;
  const trace = join(folder, "native-steps.jsonl");
  const draft = join(folder, "replay.partial.jsonl");
  const file = await open(draft, "wx");
  const replayHash = createHash("sha256"), traceHash = createHash("sha256");
  async function write(row) {
    const line = JSON.stringify(row) + "\n";
    replayHash.update(line);
    await file.write(line);
  }
  const stepSeconds = manifest.step_ns / 1e9;
  const frames = { sampled: 0, agent_observations: 0 };
  const entered = new Set(), active = new Set();
  const events = [];
  let tick = 0, engine, collisionTicks = 0;
  try {
    await write(sceneMessage({ manifest: { ...manifest, closed_loop: { ...manifest.closed_loop, backend: "libsumo" },
      sumo_replay: { sample_stride_ticks: stride, pose_reference: "center estimated from front and heading" } }, map, range_sensors }));
    for await (const row of readJsonLines(trace)) {
      traceHash.update(JSON.stringify(row) + "\n");
      if (!engine) {
        requireValid(row.engine === "libsumo" && /SUMO 1\.28\.0(?:\s|$)/.test(row.version) && row.step_seconds === stepSeconds,
          "Unexpected libsumo version, time step or engine");
        engine = row;
        continue;
      }
      requireValid(row.tick === tick && Math.abs(row.time_s - tick * stepSeconds) < 1e-8, `Invalid libsumo clock at tick ${tick}`);
      const signals = signalSnapshot(row);
      for (const id of row.departed) {
        requireValid(vehicles.has(id) && !entered.has(id), `Invalid native departure: ${id}`);
        entered.add(id);
        active.add(id);
        events.push({ type: "spawn", tick, agent_id: vehicles.get(id).request.id });
      }
      for (const id of row.arrived) {
        requireValid(active.delete(id), `Invalid native arrival: ${id}`);
        events.push({ type: "despawn", tick, reason: "route_completed", agent_id: vehicles.get(id).request.id });
      }
      if (row.colliding.length) collisionTicks++;
      const done = tick === manifest.duration_ticks;
      const sampled = tick % stride === 0 || done;
      requireValid(sampled === Array.isArray(row.vehicles), `Unexpected SUMO sample at tick ${tick}`);
      if (sampled) {
        const ids = new Set(row.vehicles.map(sample => sample[0]));
        requireValid(ids.size === active.size && row.vehicles.length === active.size && [...active].every(id => ids.has(id)),
          `Sampled SUMO agents disagree with the lifecycle at tick ${tick}`);
        const agents = row.vehicles.map(sample => sumoActorPose(sample, vehicles.get(sample[0]), locations.get(sample[1])));
        const observation = { tick, time_ns: tick * manifest.step_ns, agents, signals };
        observeEnvironment(observation);
        await write({ type: "frame", observation, events, applied_actions: {}, done, end_reason: done ? "duration_reached" : null });
        events.length = 0;
        frames.sampled++;
        frames.agent_observations += agents.length;
      }
      tick++;
    }
    requireValid(engine && tick === manifest.duration_ticks + 1 && entered.size === totals.departed &&
      active.size === totals.active && entered.size - active.size === totals.arrived &&
      (collisionTicks === 0) === (totals.collisions === 0), "Native SUMO lifecycle does not reconcile with route and statistics output");
  } finally {
    await file.close();
  }
  await rename(draft, join(folder, "replay.jsonl"));
  return { engine, ticks: tick - 1, stride, ...frames, departed: entered.size, arrived: entered.size - active.size,
    active: active.size, collision_ticks: collisionTicks, native_trace_sha256: traceHash.digest("hex"), replay_sha256: replayHash.digest("hex") };
}
