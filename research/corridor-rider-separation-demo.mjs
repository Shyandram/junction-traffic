import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const separationTick = 2;
const personClearTick = 150;
const motorcycleClearTick = 180;
const gravity = 9.81, startZ = 0.45, verticalSpeed = 3;
const flightS = (verticalSpeed + Math.sqrt(verticalSpeed ** 2 + 2 * gravity * startZ)) / gravity;
const fallen = { min: [-0.8, -0.25, 0], max: [0.8, 0.25, 0.55] };

function fixture(roadside) {
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = roadside ? "rider-separation-roadside" : "rider-separation-ground";
  scenario.map.lanes.find(row => row.id === "next").allowed_types.push("motorcycle");
  scenario.range_sensors.sensors = [{ id: "road-lidar", type: "lidar", position_m: [23, 0, 0.2], yaw_rad: 0,
    period_ticks: 1, range_m: 30, azimuths_rad: [0] }];
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  actions[0].arrivals = [
    { ...demoArrival("bike", "next", 35.95), type: "motorcycle" },
    demoArrival("follower", "ground"), demoArrival("deck", "deck"),
  ];
  const targetY = roadside ? -3.5 : 0;
  const vy = (targetY - 3.5) / flightS;
  const dt = scenario.manifest.step_ns / 1e9;
  for (let i = separationTick - 1; i < actions.length; i++) {
    const elapsed = (i + 1 - separationTick) * dt;
    const airborne = elapsed < flightS;
    actions[i].physics = { pedestrians: [{
      agent_id: "rider", physics_state: airborne ? "moving" : "settled",
      position_m: [35, airborne ? 3.5 + vy * elapsed : targetY, airborne ? startZ + verticalSpeed * elapsed - gravity * elapsed ** 2 / 2 : 0],
      yaw_rad: airborne ? -Math.PI / 2 : 0, velocity_mps: airborne ? [0, vy, verticalSpeed - gravity * elapsed] : [0, 0, 0],
      ...(i + 1 === separationTick && { source_vehicle_id: "bike" }),
      ...(!airborne && { body_bounds_m: fallen }),
    }] };
    if (!airborne) break;
  }
  actions[separationTick - 1].physics.disabled = [{ agent_id: "bike", position_m: [35, 3.5, 0], yaw_rad: 0 }];
  actions[personClearTick - 1].physics = { cleared_pedestrians: ["rider"] };
  actions[motorcycleClearTick - 1].physics = { cleared: ["bike"] };
  return { scenario, actions };
}

function measure(replay) {
  const { scenario, actions } = replay;
  const world = new CorridorWorld();
  world.reset(scenario);
  const exits = {};
  let separated, onGround, riderCleared, bikeCleared, follower_wait_ticks = 0, requested = 0, removed = 0;
  for (const action of actions) {
    const { observation, events, boundary } = world.step(action);
    requested += boundary.requested.length;
    removed += boundary.removed?.length ?? 0;
    for (const row of boundary.exited) exits[row.id] = row.tick;
    for (const event of events) {
      if (event.type === "rider_separated") separated = event;
      if (event.type === "pedestrian_physics_settled") onGround = event;
      if (event.type === "pedestrian_physics_cleared") riderCleared = event.tick;
      if (event.type === "vehicle_cleared") bikeCleared = event.tick;
    }
    if (observation.agents.some(row => row.id === "follower" && row.wait_reason === "pedestrian_crossing")) follower_wait_ticks++;
    const vehicles = observation.agents.filter(row => row.type !== "pedestrian");
    if (requested !== vehicles.length + observation.pending.car + observation.pending.motorcycle + removed + Object.keys(exits).length) {
      throw new Error(`Rider separation changed vehicle demand at tick ${observation.tick}`);
    }
  }
  return { separated, settled: onGround, rider_clear_tick: riderCleared, bike_clear_tick: bikeCleared, exits, follower_wait_ticks };
}

export function compareRiderSeparation() {
  return { roadside: measure(fixture(true)), carriageway: measure(fixture(false)) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, condition: { type: "string", default: "carriageway" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = compareRiderSeparation(), null, 2));
    else {
      if (!["carriageway", "roadside"].includes(values.condition)) throw new Error("Expected --condition carriageway or roadside");
      const { scenario, actions } = fixture(values.condition === "roadside");
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareRiderSeparation(), values.condition)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
