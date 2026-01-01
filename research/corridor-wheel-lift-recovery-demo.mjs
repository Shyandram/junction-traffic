import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { G } from "../physics/weather.js";
import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { roadsideBody } from "./corridor-roadside-stops.mjs";
import { createTowManeuver } from "./corridor-tow-dynamics.mjs";
import { createWheelLift } from "./corridor-wheel-lift.mjs";
import { CorridorWorld, corridorVehicleProfile } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const conditions = ["stable", "delayed-ballast", "axle-reference", "axle-load", "axle-suspension"];
const wreckId = "wreck", towId = "lift-truck";
const approachTick = 3, hookupTick = 36, ballastTick = 75;
const wreckCenter = 48, parkedTruck = 54.7, truckRearOffset = 1.6, bodyCenterFromRear = 1.35;
const rearOrigin = [wreckCenter - bodyCenterFromRear, 0, 0];
const load = { mass_kg: 1800, wheelbase_m: 2.7, center_from_rear_m: 1.45, center_height_m: 0.6 };
const actuator = { target_height_m: 0.42, rating_n: 12000, power_w: 1800, speed_mps: 0.23, acceleration_mps2: 0.45, preload_time_s: 0.6 };
const targetPitch = Math.asin(actuator.target_height_m / load.wheelbase_m);
const hitchAhead = load.wheelbase_m * Math.cos(targetPitch);
const hitchX = rearOrigin[0] + hitchAhead;
const truck = { mass_kg: 3800, wheelbase_m: 3.6, center_from_rear_m: 1.7, overhang_m: parkedTruck - truckRearOffset - hitchX,
  rear_rating_n: 45000, steering_fraction: 0.2 };
const ballastMass = 650;
const balancedTruck = { ...truck, mass_kg: truck.mass_kg + ballastMass,
  center_from_rear_m: (truck.mass_kg * truck.center_from_rear_m + ballastMass * 3.15) / (truck.mass_kg + ballastMass) };
// The wreck's body bounds: the corridor car (library sizes; was the legacy 4.5 × 1.85 × 1.5 m car), 0.18 m ground clearance.
const wreckBody = corridorVehicleProfile("car");
export const WRECK_HULL = Object.freeze({ min: [-wreckBody.length / 2, -wreckBody.width / 2, 0.18], max: [wreckBody.length / 2, wreckBody.width / 2, wreckBody.height] });
const hull = WRECK_HULL;
const suspension = { pitch_hz: 1.7, truck_roll_hz: 1.4, load_roll_hz: 1.6, pitch_stiffness_nm_per_rad: 280_000,
  truck_roll_stiffness_nm_per_rad: 220_000, load_roll_stiffness_nm_per_rad: 95_000, truck_track_m: 1.95, load_track_m: 1.55 };

function fixture(condition) {
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = `wheel-lift-${condition}`;
  scenario.manifest.source = { dataset: "synthetic", recording_id: scenario.manifest.scenario_id };
  delete scenario.range_sensors;
  scenario.map.lanes = scenario.map.lanes.filter(row => row.id !== "slope").map(row => row.id === "ground" ?
    { ...row, allowed_types: ["car", "heavy_vehicle"] } : row);
  scenario.map.lanes.push({ id: "recovery-shoulder", centerline_m: [[0, -3.5, 0], [160, -3.5, 0]], width_m: 3.2,
    successors: [], allowed_types: ["car", "heavy_vehicle"] });
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  actions[0].arrivals = [
    { ...demoArrival(wreckId, "ground", 50.25), entry_speed_mps: 0 },
    { ...demoArrival(towId, "ground", 61.5), type: "heavy_vehicle", length_m: 6, width_m: 2.35, height_m: 3,
      entry_speed_mps: 0, desired_mps: 0.01, response_role: "tow_truck", response_to: wreckId },
    demoArrival("elevated", "deck", 18),
    demoArrival("adjacent", "next", 18),
  ];
  actions[approachTick - 1].arrivals = [demoArrival("follower", "ground", 18)];
  return { scenario, actions };
}

function approachPose(from, tick, dt) {
  const durationTicks = hookupTick - 1 - approachTick;
  const t = Math.min(1, (tick - approachTick) / durationTicks);
  const progress = t ** 3 * (10 + t * (-15 + 6 * t));
  const change = parkedTruck - from[0];
  const speed = change * 30 * t ** 2 * (1 - t) ** 2 / (durationTicks * dt);
  return { agent_id: towId, position_m: [from[0] + change * progress, 0, 0], yaw_rad: 0,
    velocity_mps: [speed, 0, 0], ...(tick === approachTick && { damage: { disabled: false } }) };
}

function bodyAtRear({ position_m, yaw_rad, velocity_mps, yaw_rate_rad_s = 0 }, pitch_rad, pitchRate = 0) {
  const c = Math.cos(yaw_rad), s = Math.sin(yaw_rad);
  const dx = bodyCenterFromRear * Math.cos(pitch_rad), dz = bodyCenterFromRear * Math.sin(pitch_rad);
  const [x, y, z] = position_m, [vx, vy, vz] = velocity_mps;
  return { agent_id: wreckId, position_m: [x + dx * c, y + dx * s, z + dz], yaw_rad, pitch_rad, yaw_rate_rad_s,
    velocity_mps: [vx - dx * s * yaw_rate_rad_s - dz * c * pitchRate, vy + dx * c * yaw_rate_rad_s - dz * s * pitchRate, vz + dx * pitchRate] };
}

function bothSweeps({ observation, events }) {
  const pair = observation.agents.filter(row => [wreckId, towId].includes(row.id));
  const updates = events.filter(event => event.type === "vehicle_physics_motion" && pair.some(row => row.id === event.agent_id));
  requireValid(pair.length === 2 && pair.find(row => row.id === wreckId)?.tow_vehicle_id === towId &&
    updates.length === 2 && updates.every(row => Array.isArray(row.swept_blocked_lane_ids)), "Wheel lift must retain the coupled swept footprints");
  return new Set([...pair.flatMap(row => row.blocked_lane_ids), ...updates.flatMap(row => row.swept_blocked_lane_ids)]);
}

function auditPose(actor) {
  const { body, base, top } = roadsideBody(actor);
  return { ...actor, position_m: [body.x, body.y, base], height_m: top - base,
    length_m: 2 * body.halfLength, width_m: 2 * body.halfWidth, lane_id: actor.lane_id ?? `instance:${actor.id}` };
}

export function createWheelLiftRecoveryReplay(condition = "stable") {
  requireValid(conditions.includes(condition), `Unknown wheel-lift condition: ${condition}`);
  const { scenario, actions } = fixture(condition);
  const dt = scenario.manifest.step_ns / 1e9;
  const ready = createWheelLift({ load, truck: balancedTruck, actuator });
  const unbalanced = createWheelLift({ load, truck, actuator });
  requireValid(ready.blocked_reason === null && unbalanced.blocked_reason === "steering-load", "Invalid steering contrast in wheel-lift fixture");
  const liftStart = condition === "delayed-ballast" ? ballastTick : hookupTick;
  const transient = condition === "axle-suspension";
  const axleModel = condition === "axle-load" || transient;
  const grip = condition.startsWith("axle-") ? 0.12 : 0.65;
  const towArc = createTowManeuver({ hitch_origin_m: [hitchX, 0, 0], radius_m: 28, turn_rad: -1,
    tow_rear_offset_m: parkedTruck - hitchX, load_hitch_offset_m: hitchAhead, tow_mass_kg: balancedTruck.mass_kg, load_mass_kg: load.mass_kg,
    grip, braked_mass_fraction: 0.6, tow_rolling_coefficient: 0.012, load_rolling_coefficient: 0.03,
    max_speed_mps: 2.5, max_drive_force_n: 6500, max_brake_force_n: 7000,
    ...(axleModel && { wheel_lift: { truck: { ...balancedTruck, center_height_m: 1.2 }, load, actuator,
      ...(transient && { suspension }) } }) });
  const trayRear = { position_m: rearOrigin, yaw_rad: 0, velocity_mps: [0, 0, 0] };
  const parked = { agent_id: towId, position_m: [parkedTruck, 0, 0], yaw_rad: 0, velocity_mps: [0, 0, 0] };
  const projectedFront = (truck.mass_kg * G * truck.center_from_rear_m - truck.overhang_m * unbalanced.required_force_n) / truck.wheelbase_m;
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeSameSection: true, sweptActor: actor => [wreckId, towId].includes(actor.id) });
  const trace = [], removed = [], exits = {}, recoveryLanes = new Set();
  const result = { held_ticks: 0, first_unblocked_tick: null, raised_tick: null, tow_tick: null, main_clear_tick: null, road_clear_tick: null,
    stop_tick: null, clear_tick: null, peak_height_m: 0, peak_pitch_rad: 0, peak_power_w: 0,
    actual_minimum_steering_fraction: 1, maximum_joint_error_m: 0,
    unloaded_steering_fraction: truck.center_from_rear_m / truck.wheelbase_m,
    projected_loaded_steering_fraction: projectedFront / (truck.mass_kg * G + unbalanced.required_force_n),
    ...(axleModel && { tow_minimum_steering_fraction: 1, tow_peak_rear_axle_n: 0 }),
    ...(transient && { tow_peak_pitch_rad: 0, tow_peak_left_right_delta_n: 0, tow_minimum_wheel_load_n: Infinity }) };
  let observation = world.reset(scenario), towFrom, clearNext = false, requested = 0;

  for (const input of actions) {
    const tick = input.target_tick;
    let lift, towing;
    if (tick === 2) input.physics = { disabled: [{ agent_id: wreckId, position_m: [wreckCenter, 0, 0], yaw_rad: 0, body_bounds_m: hull,
      damage: { disabled: true, severity: "severe" } }] };
    if (tick === approachTick) {
      towFrom = observation.agents.find(row => row.id === towId)?.position_m;
      requireValid(towFrom !== undefined, "Wheel-lift truck was absent from its staging lane");
    }
    if (tick >= approachTick && tick < hookupTick) {
      input.physics = { moving: [approachPose(towFrom, tick, dt)] };
    } else if (tick >= hookupTick && result.clear_tick === null) {
      if (tick === hookupTick) {
        const parkedActor = observation.agents.find(actor => actor.id === towId);
        requireValid(parkedActor && Math.abs(parkedActor.position_m[0] - parkedTruck) < 1e-8 &&
          Math.hypot(...parkedActor.velocity_mps) === 0, "Wheel-lift support must be stationary before coupling");
      }
      if (clearNext) input.physics = { cleared: [wreckId, towId] };
      else if (result.raised_tick !== null) {
        result.tow_tick ??= tick;
        towing = towArc.sample((tick - result.tow_tick) * dt);
        if (towing.axles) {
          const { truck_front_n: front, truck_rear_n: rear } = towing.axles;
          result.tow_minimum_steering_fraction = Math.min(result.tow_minimum_steering_fraction, front / (front + rear));
          result.tow_peak_rear_axle_n = Math.max(result.tow_peak_rear_axle_n, rear);
          trace.push({ tick, phase: "towing", acceleration_mps2: towing.acceleration_mps2, speed_mps: towing.speed_mps,
            drive_force_n: towing.drive_force_n, brake_force_n: towing.brake_force_n, rolling_force_n: towing.rolling_force_n,
            ...towing.axles });
        }
        if (transient) {
          const { wheel_loads, truck_pitch_rad } = towing.axles;
          const { truck_front_left_n, truck_front_right_n, truck_rear_left_n, truck_rear_right_n, load_rear_left_n, load_rear_right_n } = wheel_loads;
          result.tow_peak_pitch_rad = Math.max(result.tow_peak_pitch_rad, Math.abs(truck_pitch_rad));
          result.tow_peak_left_right_delta_n = Math.max(result.tow_peak_left_right_delta_n, Math.abs(truck_front_left_n - truck_front_right_n),
            Math.abs(truck_rear_left_n - truck_rear_right_n), Math.abs(load_rear_left_n - load_rear_right_n));
          result.tow_minimum_wheel_load_n = Math.min(result.tow_minimum_wheel_load_n, ...Object.values(wheel_loads));
        }
        input.physics = { moving: [bodyAtRear(towing.load, targetPitch), { ...towing.tow, agent_id: towId }] };
        if (transient) {
          input.physics.moving[0].roll_rad = towing.axles.load_roll_rad;
          input.physics.moving[1].roll_rad = towing.axles.truck_roll_rad;
        }
      } else {
        const law = tick < liftStart ? unbalanced : ready;
        lift = law.sample(Math.max(0, tick - liftStart) * dt);
        const pitchRate = lift.lift_speed_mps / (load.wheelbase_m * Math.cos(lift.pitch_rad));
        input.physics = { moving: [{ ...bodyAtRear(trayRear, lift.pitch_rad, pitchRate),
          ...(tick === hookupTick && { tow_vehicle_id: towId }) }, parked] };
        trace.push({ tick, support_capacity_n: law.support_capacity_n, blocked_reason: law.blocked_reason, ...lift });
      }
    }

    const frame = world.step(input);
    ({ observation } = frame);
    audit.step(observation.agents.map(auditPose));
    requested += frame.boundary.requested.length;
    for (const { id } of frame.boundary.removed ?? []) removed.push(id);
    for (const { id, tick: exit } of frame.boundary.exited) exits[id] = exit;
    const pending = Object.values(observation.pending).reduce((sum, count) => sum + count, 0);
    requireValid(requested === observation.agents.length + pending + removed.length + Object.keys(exits).length,
      `Wheel-lift recovery changed demand at tick ${tick}`);
    if (lift || towing) {
      const lanes = bothSweeps(frame);
      for (const lane of lanes) recoveryLanes.add(lane);
      if (!lanes.has("ground")) result.main_clear_tick ??= tick;
      if (lanes.size === 0) result.road_clear_tick ??= tick;
      if (lift) {
        if (lift.phase === "blocked") result.held_ticks++;
        else result.first_unblocked_tick ??= tick;
        if (lift.phase === "raised") result.raised_tick = tick;
        requireValid(lanes.has("ground"), "Lifting a disabled vehicle must retain its ground-road occupancy");
        result.peak_height_m = Math.max(result.peak_height_m, lift.lift_height_m);
        result.peak_pitch_rad = Math.max(result.peak_pitch_rad, lift.pitch_rad);
        result.peak_power_w = Math.max(result.peak_power_w, lift.power_w);
        result.actual_minimum_steering_fraction = Math.min(result.actual_minimum_steering_fraction,
          lift.truck_front_n / (lift.truck_front_n + lift.truck_rear_n));
      } else {
        const loadActor = observation.agents.find(row => row.id === wreckId);
        const towActor = observation.agents.find(row => row.id === towId);
        const along = (load.wheelbase_m - bodyCenterFromRear) * Math.cos(loadActor.pitch_rad);
        const delta = [0, 1].map(axis => {
          const component = axis === 0 ? Math.cos : Math.sin;
          return loadActor.position_m[axis] + along * component(loadActor.yaw_rad) - towActor.position_m[axis] +
            (parkedTruck - hitchX) * component(towActor.yaw_rad);
        });
        result.maximum_joint_error_m = Math.max(result.maximum_joint_error_m, Math.hypot(...delta));
        if (towing.distance_m === towArc.length_m && towing.speed_mps === 0) {
          result.stop_tick ??= tick;
          clearNext = lanes.size === 0;
        }
      }
    } else if (input.physics?.cleared) {
      requireValid(frame.events.some(row => row.type === "vehicle_tow_released" && row.agent_id === wreckId && row.reason === "cleared"),
        "Wheel lift lost the original tow relationship during clearance");
      result.clear_tick = tick;
    }
  }
  requireValid(result.clear_tick !== null && requested === removed.length + Object.keys(exits).length, "Wheel lift left unfinished demand");
  const demand_sha256 = createHash("sha256").update(JSON.stringify(actions.filter(row => row.arrivals).map(row => [row.target_tick, row.arrivals]))).digest("hex");
  return { scenario, actions, trace, result: { ...result, demand_sha256, requested, exits, removed, recovery_lanes: [...recoveryLanes].sort(),
    required_force_n: ready.required_force_n, stable_capacity_n: ready.support_capacity_n, unbalanced_capacity_n: unbalanced.support_capacity_n,
    audit: audit.result() } };
}

export function compareWheelLiftRecovery() {
  return { hookup_tick: hookupTick, ballast_tick: ballastTick,
    stable: createWheelLiftRecoveryReplay("stable").result, delayed: createWheelLiftRecoveryReplay("delayed-ballast").result };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, condition: { type: "string" }, export: { type: "string" }, "compare-axles": { type: "boolean" } } });
    requireValid(!values["compare-axles"] || values.export === undefined && values.condition === undefined,
      "--compare-axles compares the two predefined conditions");
    if (values["compare-axles"]) console.log(JSON.stringify({
      reference: createWheelLiftRecoveryReplay("axle-reference").result, resolved: createWheelLiftRecoveryReplay("axle-load").result,
    }, null, 2));
    else if (values.export === undefined) console.log(JSON.stringify(report = values.condition === undefined ?
      compareWheelLiftRecovery() : createWheelLiftRecoveryReplay(values.condition).result, null, 2));
    else {
      const { scenario, actions, trace } = createWheelLiftRecoveryReplay(values.condition);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      const force_log = join(values.export, "wheel-lift-forces.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      await writeFile(force_log, trace.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log, force_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(createWheelLiftRecoveryReplay(values.condition), "result")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
