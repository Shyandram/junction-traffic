import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createEgoBrakingReplay } from "./corridor-ego-braking-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const cases = ["baseline", "obstacle", "vehicle", "pedestrian"];
const actorIds = ["ego", "follower", "second-follower", "adjacent"];
const firstInputTick = 25;
const landingTick = 33;
const clearTick = 75;
const obstacleX = 198.5;
const hardBrake = 3;
const meaningfulBrake = 0.1;

function createReplay(condition) {
  requireValid(cases.includes(condition), `Expected condition: ${cases.join(", ")}`);
  const { scenario, actions } = createEgoBrakingReplay("baseline");
  scenario.manifest.scenario_id = `obstacle-braking-${condition}`;
  scenario.manifest.source.recording_id = scenario.manifest.scenario_id;
  if (condition === "baseline") return { scenario, actions };

  const id = "hazard";
  const landing = { agent_id: id, position_m: [obstacleX, 0, 0], yaw_rad: 0 };
  if (condition === "obstacle") {
    actions[landingTick - 1].physics = { objects: [{ id, position_m: landing.position_m, yaw_rad: landing.yaw_rad,
      kind: "obstruction", physics_state: "settled", length_m: 1.7, width_m: 0.5, height_m: 0.55 }] };
    actions[clearTick - 1].physics = { cleared_objects: [id] };
    return { scenario, actions };
  }

  if (condition === "vehicle") {
    scenario.map.lanes.push({ ...scenario.map.lanes[0], id: "incident", centerline_m: [[0, 8, 0], [400, 8, 0]] });
    actions[firstInputTick - 2].arrivals = [{ id, type: "car", start_lane_id: "incident", end_lane_id: "incident",
      entry_front_s_m: obstacleX + CAR_LENGTH_M / 2, entry_speed_mps: 0, desired_mps: 1 }];
  } else {
    scenario.map.crosswalks = [{ id: "incident-walk", path_m: [[obstacleX, 8, 0], [obstacleX, 10, 0]], conflict_movement_ids: [] }];
    scenario.pedestrians = [{ id, crosswalk_id: "incident-walk", tick: firstInputTick - 1, speed_mps: 1 }];
  }
  const stepS = scenario.manifest.step_ns / 1e9;
  const flightS = (landingTick - firstInputTick + 1) * stepS;
  for (let tick = firstInputTick; tick < landingTick; tick++) {
    const t = (tick - firstInputTick + 1) * stepS;
    const yVelocity = -8 / flightS;
    const flight = { ...landing,
      position_m: [obstacleX, 8 + yVelocity * t, 9.81 * t * (flightS - t) / 2],
      velocity_mps: [0, yVelocity, 9.81 * (flightS / 2 - t)] };
    actions[tick - 1].physics = condition === "vehicle" ? { moving: [flight] }
      : { pedestrians: [{ ...flight, physics_state: "moving" }] };
  }
  actions[landingTick - 1].physics = condition === "vehicle" ? { disabled: [landing] }
    : { pedestrians: [{ ...landing, physics_state: "settled", velocity_mps: [0, 0, 0],
      body_bounds_m: { min: [-0.85, -0.25, 0], max: [0.85, 0.25, 0.55] } }] };
  actions[clearTick - 1].physics = condition === "vehicle" ? { cleared: [id] } : { cleared_pedestrians: [id] };
  return { scenario, actions };
}

function measure({ scenario, actions }) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const audit = createCorridorFootprintAudit({ includeCrosswalks: true, includeSameSection: true,
    sweptActor: actor => actorIds.includes(actor.id) });
  const agents = Object.fromEntries(actorIds.map(id => [id, { first_brake_tick: null, first_hard_brake_tick: null,
    peak_deceleration_mps2: 0, minimum_speed_mps: null, exit_tick: null, safety_brake_ticks: 0 }]));
  let trafficContacts = 0;
  for (const action of actions) {
    const { observation, applied_actions: applied, boundary, events } = world.step(action);
    const objects = (observation.physics_objects ?? []).map(object => ({ ...object, lane_id: `object:${object.id}` }));
    audit.step([...observation.agents, ...objects]);
    for (const id of actorIds) {
      if (!applied[id]) continue;
      const { speed_mps: speed, acceleration_mps2: acceleration } = applied[id];
      const deceleration = -acceleration;
      const metric = agents[id];
      if (deceleration >= meaningfulBrake) metric.first_brake_tick ??= action.target_tick;
      if (deceleration >= hardBrake) metric.first_hard_brake_tick ??= action.target_tick;
      metric.peak_deceleration_mps2 = Math.max(metric.peak_deceleration_mps2, deceleration);
      metric.minimum_speed_mps = Math.min(metric.minimum_speed_mps ?? speed, speed);
    }
    for (const { id, tick } of boundary.exited) if (agents[id]) agents[id].exit_tick = tick;
    for (const event of events) {
      if (event.type === "contact" && event.agent_ids.some(id => actorIds.includes(id))) trafficContacts++;
      if (isCannotStopEvent(event) && agents[event.agent_id]) agents[event.agent_id].safety_brake_ticks++;
    }
  }
  const { swept_actors, overlapping_frames } = audit.result();
  return { step_ns: scenario.manifest.step_ns, agents, traffic_contacts: trafficContacts,
    footprint_audit: { ...swept_actors, overlapping_frames } };
}

export function compareObstacleBraking() {
  return { first_input_tick: firstInputTick, landing_tick: landingTick, clear_tick: clearTick,
    hard_brake_threshold_mps2: hardBrake, brake_threshold_mps2: meaningfulBrake,
    cases: Object.fromEntries(cases.map(condition => [condition, measure(createReplay(condition))])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, condition: { type: "string", default: "obstacle" } } });
    if (!values.export) console.log(JSON.stringify(report = compareObstacleBraking(), null, 2));
    else {
      const { scenario, actions } = createReplay(values.condition);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(action => JSON.stringify(action)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareObstacleBraking(), "cases", values.condition)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
