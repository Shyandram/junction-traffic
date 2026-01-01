import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { RolloverBody } from "../physics/rollover.js";

import { createDisabledVehicleDemoScene, DEMO_CLEAR_TICK, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { corridorImpactBody, corridorPhysicsMass } from "./corridor-physics-body.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { sweptImpactContact } from "./impact-contact.mjs";
import { ImpactWorld } from "./impact-world.mjs";
import { actorBody, basisFor, firstSurface } from "./range-sensors.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const conditions = ["contained", "rollover", "impact"];
const visibilityCases = ["clear", "occluded", "fog"];
const departingId = "departing";
const leadId = "west-lead";
const followerId = "west-follow";
const reactionTicks = 4;
const hardBrakeMps2 = 3;
const driverResponses = {
  reference: { reaction_delay_ticks: reactionTicks, attention_unavailable_through_tick: 0 },
  delayed: { reaction_delay_ticks: 12, attention_unavailable_through_tick: 0 },
  "attention-gap": { reaction_delay_ticks: reactionTicks, attention_unavailable_through_tick: 18 },
};
const warningSpeedMps = 4;
const warningHoldTicks = 25;
const takeOverX = 45;
const westY = 8;
const lidarYaw = Math.PI;
const [lidarDirection] = basisFor(lidarYaw, 0, 0);
const medianY = westY / 2;
const departureSpeed = 10;
const medianApproachS = 0.8;
const rolloverTakeoverTick = 17;
export const ROLLOVER_MASS_KG = corridorPhysicsMass("car"); // the physics car preset (was the legacy 1500 kg)
const rolloverMassKg = ROLLOVER_MASS_KG;

function lane(id, x1, x2, y, z) {
  return { id, centerline_m: [[x1, y, z], [x2, y, z]], width_m: 3.5, allowed_types: ["car"], successors: [] };
}

function prescribedPose(condition, elapsed) {
  if (condition === "impact") {
    const t = Math.min(elapsed, 1.6);
    return { position: [takeOverX + departureSpeed * t, 5 * t, 0], roll: 0, done: elapsed >= 1.6 };
  }
  const t = Math.min(elapsed, medianApproachS);
  const x = takeOverX + departureSpeed * t, y = 5 * t;
  return { position: [x, y, 0], roll: 0, done: elapsed >= medianApproachS };
}

function startRollover(departing) {
  const height = departing.height_m ?? 1.5;
  const [x, y, z] = departing.position_m;
  const body = new RolloverBody({ mass_kg: rolloverMassKg, length_m: departing.length_m, width_m: departing.width_m, height_m: height,
    center_m: [x, y, z + height / 2], velocity_mps: departing.velocity_mps, yaw_rad: departing.yaw_rad, friction: 0.12 });
  body.applyImpulse([0, 0, 0], [0, rolloverMassKg * 5, 0]);
  return { body, sill: [0, -departing.width_m / 2, -height / 2] };
}

function solveOpposingContact(previous, target, manifest) {
  const lead = previous.agents.find(actor => actor.id === leadId);
  if (!lead) return null;
  const departing = previous.agents.find(actor => actor.id === departingId);
  const dt = manifest.step_ns / 1e9;
  const first = { ...corridorImpactBody(departing),
    velocity_mps: target.map((value, i) => (value - departing.position_m[i]) / dt) };
  const second = corridorImpactBody(lead);
  if (!sweptImpactContact(first, second, dt)) return null;
  const world = new ImpactWorld();
  world.reset({ manifest, impact: { bodies: [first, second], restitution: 0.15, friction: 0.25,
    ground_drag_mps2: 2.5, yaw_damping_per_s: 3 } });
  const frame = world.step();
  return frame.events.length ? { world, frame, originNs: previous.time_ns } : null;
}

function solvedFrame(frame, originNs) {
  const { agents } = frame.observation;
  const settled = agents.every(row => Math.hypot(...row.velocity_mps) <= 0.01 && Math.abs(row.yaw_rate_rad_s) <= 0.01);
  const physics = { [settled ? "disabled" : "moving"]: agents.map(row => ({
    agent_id: row.id, position_m: row.position_m, yaw_rad: row.yaw_rad,
    ...(!settled && { velocity_mps: row.velocity_mps, yaw_rate_rad_s: row.yaw_rate_rad_s }),
  })) };
  if (frame.events.length) {
    physics.contact_time_basis = "target-step";
    physics.contacts = frame.events.map(({ type, tick, decision_tick, ...contact }) =>
      ({ ...contact, contact_time_ns: originNs + contact.contact_time_ns }));
  }
  return { physics, settled };
}

function configureVisibility(scenario, name) {
  scenario.manifest.scenario_id += `-${name}`;
  scenario.range_sensors.sensors[0].min_return_intensity = 0.05;
  scenario.driver_visibility = { observers: [{ id: "west-eyes", agent_id: followerId, target_ids: [departingId],
    eye_offset_m: [0.3, 0, 1.2], range_m: 120, half_fov_rad: Math.PI / 3 }] };
  if (name === "occluded") scenario.range_sensors.obstacles = [{ id: "median-screen", min_m: [66, 2, 0], max_m: [78, 7, 2.7] }];
  if (name === "fog") scenario.weather = { volumes: [{ id: "median-fog", min_m: [0, -2, 0], max_m: [160, 11, 4],
    tick: 0, until_tick: scenario.manifest.duration_ticks + 1, optical_extinction_per_m: 0.8 }] };
  return { first_visible_tick: null, first_speed_cap_tick: null, first_brake_tick: null,
    first_obstruction_wait_tick: null, first_lidar_return_tick: null, target_status_counts: {} };
}

function replay(condition, visibilityCase, driverResponseName) {
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = `median-${condition}`;
  scenario.map.lanes = [lane("east", 0, 160, 0, 0), lane("west", 160, 0, westY, 0), lane("deck", 0, 160, westY, 8)];
  const lidarPosition = [115, visibilityCase === undefined ? westY : westY - 0.3, 0.5];
  scenario.range_sensors.sensors = [{ id: "west-lidar", type: "lidar", position_m: lidarPosition, yaw_rad: lidarYaw,
    period_ticks: 1, range_m: 75, azimuths_rad: [0] }];
  const visibility = visibilityCase === undefined ? null : configureVisibility(scenario, visibilityCase);
  const response = driverResponses[driverResponseName];
  const driver = response ? { driver_response: { ...response }, first_noticed_tick: null,
    peak_deceleration_mps2: 0, first_hard_brake_tick: null } : null;
  if (driver) scenario.manifest.scenario_id += `-${driverResponseName}`;
  const world = new CorridorWorld();
  let observation = world.reset(scenario);
  const actions = [], contacts = [], exits = {}, removed = [];
  let solver, originNs, stopped = false, requested = 0, opposingWaitTicks = 0;
  let rollover, rolloverPose;
  const rolloverDiagnostics = condition === "rollover" ? { takeover_tick: rolloverTakeoverTick, trip_tick: null, airborne_ticks: 0,
    first_landing_tick: null, ground_impulse_ns: 0, maximum_penetration_m: 0, settled_tick: null } : null;
  let firstOpposingExposureTick = null, departingRest, rolloverRollRad = 0;
  const dt = scenario.manifest.step_ns / 1e9;
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const action = { target_tick: tick };
    if (tick === 1) action.arrivals = [{ ...demoArrival(departingId, "east", takeOverX + CAR_LENGTH_M / 2),
      entry_speed_mps: departureSpeed, desired_mps: departureSpeed },
    { ...demoArrival(leadId, "west", 160 - 90 + CAR_LENGTH_M / 2), entry_speed_mps: 18, desired_mps: 18 }, demoArrival("deck", "deck")];
    if (tick === 2) action.arrivals = [demoArrival(followerId, "west"), demoArrival("east-follow", "east")];
    const warningTick = driver ? driver.first_noticed_tick : visibility?.first_visible_tick;
    if (warningTick != null) {
      const sinceReaction = observation.tick - warningTick - (response?.reaction_delay_ticks ?? reactionTicks);
      if (sinceReaction >= 0 && sinceReaction < warningHoldTicks && observation.agents.some(actor => actor.id === followerId)) {
        action.speed_caps = [{ agent_id: followerId, max_speed_mps: warningSpeedMps }];
        visibility.first_speed_cap_tick ??= tick;
      }
    }
    if (tick === DEMO_CLEAR_TICK) {
      if (!stopped) throw new Error("Median incident vehicles have not settled before clearance");
      action.physics = { cleared: contacts.length ? [departingId, leadId] : [departingId] };
    } else if (rolloverDiagnostics && !stopped && tick >= rolloverTakeoverTick) {
      rollover ??= startRollover(observation.agents.find(actor => actor.id === departingId));
      if (rolloverDiagnostics.trip_tick === null && rolloverPose?.center_m[1] >= medianY) {
        // A prescribed lateral/vertical impulse at the inner sill represents hitting the raised median edge.
        // All subsequent pose, momentum, ground impacts and rest are solved from that input.
        rollover.body.applyImpulse(rollover.sill, [0, -rolloverMassKg, rolloverMassKg * 1.6]);
        rollover.body.setGroundFriction(0.45);
        rolloverDiagnostics.trip_tick = tick;
      }
      rolloverPose = rollover.body.step(dt);
      const { position_m, yaw_rad, pitch_rad, roll_rad, velocity_mps, yaw_rate_rad_s, settled,
        ground_contact_count, ground_impulse_ns, maximum_penetration_m } = rolloverPose;
      if (!ground_contact_count && rolloverDiagnostics.trip_tick !== null) rolloverDiagnostics.airborne_ticks++;
      if (ground_contact_count && rolloverDiagnostics.airborne_ticks) rolloverDiagnostics.first_landing_tick ??= tick;
      rolloverDiagnostics.ground_impulse_ns += ground_impulse_ns;
      rolloverDiagnostics.maximum_penetration_m = Math.max(rolloverDiagnostics.maximum_penetration_m, maximum_penetration_m);
      if (settled) rolloverDiagnostics.settled_tick = tick;
      stopped = settled;
      const pose = { agent_id: departingId, position_m, yaw_rad, pitch_rad, roll_rad };
      action.physics = settled ? { disabled: [pose] } : { moving: [{ ...pose, velocity_mps, yaw_rate_rad_s }] };
    } else if (!rolloverDiagnostics && !stopped && tick > 1) {
      const elapsed = (tick - 1) * dt;
      const desired = prescribedPose(condition, elapsed);
      let frame;
      if (solver) frame = solver.step();
      else if (condition === "impact") {
        const initial = solveOpposingContact(observation, desired.position, scenario.manifest);
        if (initial) ({ world: solver, frame, originNs } = initial);
      }
      if (frame) {
        const solved = solvedFrame(frame, originNs);
        action.physics = solved.physics;
        stopped = solved.settled;
      } else {
        const previous = observation.agents.find(actor => actor.id === departingId);
        const pose = { agent_id: departingId, position_m: desired.position, yaw_rad: 0, roll_rad: desired.roll,
          ...(!desired.done && { velocity_mps: desired.position.map((value, i) => (value - previous.position_m[i]) / dt) }) };
        action.physics = { [desired.done ? "disabled" : "moving"]: [pose] };
        stopped = desired.done;
      }
    }
    const step = world.step(action);
    ({ observation } = step);
    actions.push(action);
    requested += step.boundary.requested.length;
    for (const event of step.boundary.exited) exits[event.id] = event.tick;
    for (const event of step.boundary.removed ?? []) removed.push(event.id);
    for (const event of step.events) {
      if (event.type === "contact") contacts.push(event);
      if (event.agent_id !== departingId) continue;
      if ((event.swept_blocked_lane_ids ?? event.blocked_lane_ids)?.includes("west")) firstOpposingExposureTick ??= tick;
    }
    const departing = observation.agents.find(actor => actor.id === departingId);
    if (departing?.physics_state === "settled") departingRest ??= departing;
    if (departing) rolloverRollRad = Math.max(rolloverRollRad, Math.abs(departing.roll_rad ?? 0));
    if (observation.agents.some(actor => actor.id === followerId && actor.wait_reason === "disabled_vehicle")) {
      opposingWaitTicks++;
      if (visibility) visibility.first_obstruction_wait_tick ??= tick;
    }
    if (visibility) {
      const target = observation.driver_visibility[0].targets[0];
      if (target) {
        visibility.target_status_counts[target.status] = (visibility.target_status_counts[target.status] ?? 0) + 1;
        if (target.status === "visible") {
          visibility.first_visible_tick ??= tick;
          if (driver && tick > response.attention_unavailable_through_tick) driver.first_noticed_tick ??= tick;
        }
      }
      const deceleration = -(step.applied_actions[followerId]?.acceleration_mps2 ?? 0);
      if (deceleration > 1e-8) visibility.first_brake_tick ??= tick;
      if (driver) {
        driver.peak_deceleration_mps2 = Math.max(driver.peak_deceleration_mps2, deceleration);
        if (deceleration >= hardBrakeMps2) driver.first_hard_brake_tick ??= tick;
      }
      const scan = observation.range_measurements.find(row => row.sensor_id === "west-lidar");
      if (departing?.valid && scan?.points.length && visibility.first_lidar_return_tick === null) {
        const expectedRange = firstSurface(actorBody(departing), lidarPosition, lidarDirection);
        if (Math.abs(expectedRange - scan.points[0].range_m) < 1e-7) visibility.first_lidar_return_tick = tick;
      }
    }
    if (requested !== observation.pending.car + observation.agents.length + Object.keys(exits).length + removed.length) {
      throw new Error(`Median intrusion request accounting failed at tick ${tick}`);
    }
  }
  return { scenario, actions, result: { first_opposing_exposure_tick: firstOpposingExposureTick, rollover_roll_rad: rolloverRollRad,
    departing_final_lanes: departingRest.blocked_lane_ids, departing_final_position_m: departingRest.position_m,
    exits, removed, contacts, west_follower_wait_ticks: opposingWaitTicks,
    ...(rolloverDiagnostics && { rollover_diagnostics: rolloverDiagnostics }), ...visibility, ...driver } };
}

export function compareMedianIntrusion() {
  return Object.fromEntries(conditions.map(condition => [condition, replay(condition).result]));
}

export function compareMedianVisibility() {
  return { step_ns: 100_000_000, reaction_delay_ticks: reactionTicks, speed_cap_mps: warningSpeedMps,
    cases: Object.fromEntries(visibilityCases.map(name => [name, replay("rollover", name).result])) };
}

export function compareMedianDriverResponse() {
  return { step_ns: 100_000_000, hard_brake_threshold_mps2: hardBrakeMps2, speed_cap_mps: warningSpeedMps,
    cases: Object.fromEntries(Object.keys(driverResponses).map(name => [name, replay("rollover", "clear", name).result])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, condition: { type: "string" },
      visibility: { type: "string" }, "compare-visibility": { type: "boolean" },
      "driver-response": { type: "string" }, "compare-driver-response": { type: "boolean" } } });
    const driverResponse = values["driver-response"];
    const compareDrivers = values["compare-driver-response"];
    if (compareDrivers || driverResponse !== undefined) {
      requireValid(values.condition === undefined && values.visibility === undefined && !values["compare-visibility"],
        "Run the driver response study separately from the condition or visibility comparisons");
      requireValid(compareDrivers ? values.export === undefined && driverResponse === undefined
        : values.export !== undefined && Object.hasOwn(driverResponses, driverResponse),
        "Use --compare-driver-response or --driver-response reference, delayed or attention-gap with --export");
    }
    if (values.visibility !== undefined && (!visibilityCases.includes(values.visibility) || values.export === undefined ||
      values.condition !== undefined || values["compare-visibility"])) {
      throw new Error("Use --visibility clear, occluded or fog with --export and without --condition or --compare-visibility");
    }
    if (values["compare-visibility"] && (values.export !== undefined || values.condition !== undefined)) {
      throw new Error("Run --compare-visibility separately");
    }
    if (values.export === undefined) {
      report = compareDrivers ? compareMedianDriverResponse() :
        values["compare-visibility"] ? compareMedianVisibility() : compareMedianIntrusion();
      console.log(JSON.stringify(report, null, 2));
    } else {
      const visibility = driverResponse === undefined ? values.visibility : "clear";
      const condition = visibility === undefined ? values.condition ?? "impact" : "rollover";
      if (!conditions.includes(condition)) throw new Error("Expected --condition contained, rollover or impact");
      const { scenario, actions } = replay(condition, visibility, driverResponse);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : driverResponse !== undefined ? pick(compareMedianDriverResponse(), "cases", driverResponse) : values.visibility !== undefined ? pick(compareMedianVisibility(), "cases", values.visibility) : pick(compareMedianIntrusion(), values.condition ?? "impact")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
