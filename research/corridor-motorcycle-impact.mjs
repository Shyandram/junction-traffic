import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { PhysicsWorld } from "../physics/world.js";
import { createDisabledVehicleDemoScene, DEMO_CLEAR_TICK, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { corridorPhysicsWorldFrame } from "./corridor-physics-world-frame.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const applyBothBrakesTick = 36;
const brake = { brake: 0.8, steer: 0 };
const radarId = "motorcycle-radar";
const radarComponent = "radar-front";

export function createMotorcycleImpactReplay(earlyBraking = false) {
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = earlyBraking ? "motorcycle-early-braking" : "motorcycle-side-impact";
  scenario.map.lanes.push({ id: "bike-approach", centerline_m: [[42, 40, 0], [42, -60, 0]],
    width_m: 3.5, allowed_types: ["motorcycle"], successors: [] });
  scenario.range_sensors.sensors.push({ id: radarId, type: "radar",
    mount: { agent_id: "bike", component_id: radarComponent, position_m: [0.8, 0, 0.65] },
    period_ticks: 1, range_m: 50 });
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  actions[0].arrivals = [
    { ...demoArrival("car", "ground", 32.25), desired_mps: 9, entry_speed_mps: 9, height_m: 1.5 },
    { ...demoArrival("bike", "bike-approach", 32.75), type: "motorcycle", desired_mps: 6, entry_speed_mps: 6, height_m: 1.4 },
    demoArrival("deck", "deck"),
  ];
  const traffic = new CorridorWorld();
  traffic.reset(scenario);
  const { observation } = traffic.step(actions[0]);
  const bodies = observation.agents.filter(row => row.id === "car" || row.id === "bike");
  const physical = PhysicsWorld.fromImpactScenario({ impact: { bodies, friction: 0.3 } }, { tyres: true });
  if (earlyBraking) physical.setControl("car", brake);
  const dt = scenario.manifest.step_ns / 1e9;
  for (const action of actions.slice(1, DEMO_CLEAR_TICK - 1)) {
    const result = physical.step(dt);
    const vehicles = physical.observation(), objects = physical.objects();
    if (action.target_tick === applyBothBrakesTick) for (const row of vehicles) physical.setControl(row.id, brake);
    const settled = action.target_tick > applyBothBrakesTick &&
      vehicles.every(row => row.speed_mps <= 0.01 && Math.abs(row.yaw_rate_rad_s) <= 0.01) &&
      objects.every(row => row.physics_state === "settled");
    action.physics = corridorPhysicsWorldFrame(result, vehicles, objects, observation.time_ns, { settled });
    if (settled) {
      actions[DEMO_CLEAR_TICK - 1].physics = { cleared: bodies.map(row => row.id),
        ...(objects.length && { cleared_objects: objects.map(row => row.id) }) };
      const bike = vehicles.find(row => row.id === "bike");
      return { scenario, actions, physical_bike_position_m: bike.position_m, physical_bike_bounds_m: bike.body_bounds_m };
    }
  }
  throw new Error("Motorcycle impact did not settle before clearance");
}

function measure({ scenario, actions, physical_bike_position_m, physical_bike_bounds_m }) {
  const world = new CorridorWorld();
  world.reset(scenario);
  let first_contact = null, contact_count = 0, radar_failure_tick = null, radar_component_tick = null, bike, car, deck_exit_tick;
  let radar_sample_before_failure = false;
  let requested = 0, exited = 0;
  const removed = [];
  for (const action of actions) {
    const { observation, events, boundary } = world.step(action);
    if (!bike) bike = observation.agents.find(row => row.id === "bike" && row.physics_state === "settled");
    if (!car) car = observation.agents.find(row => row.id === "car" && row.physics_state === "settled");
    const radar = observation.range_measurements.find(row => row.sensor_id === radarId);
    if (radar?.status === "mount_damaged") {
      if (radar.detections.length !== 0) throw new Error("A failed motorcycle radar returned detections");
      radar_failure_tick ??= observation.tick;
    } else if (radar?.pose && radar_failure_tick === null) {
      radar_sample_before_failure = true;
    }
    for (const event of events) {
      if (event.type === "contact") {
        contact_count++;
        first_contact ??= event;
      }
      if (event.type === "vehicle_component_state" && event.agent_id === "bike" && event.component_id === radarComponent &&
          event.state === "failed") radar_component_tick ??= event.tick;
    }
    removed.push(...(boundary.removed ?? []).map(row => row.id));
    deck_exit_tick ??= boundary.exited.find(row => row.id === "deck")?.tick;
    requested += boundary.requested.length;
    exited += boundary.exited.length;
    if (requested !== exited + removed.length + observation.agents.length +
        Object.values(observation.pending).reduce((sum, value) => sum + value, 0)) {
      throw new Error(`Motorcycle impact demand did not balance at tick ${observation.tick}`);
    }
  }
  return { contact_count, first_contact, bike, car, physical_bike_position_m, physical_bike_bounds_m,
    radar_sample_before_failure, radar_component_tick, radar_failure_tick, deck_exit_tick, removed };
}

export function compareMotorcycleImpact() {
  return { braking: measure(createMotorcycleImpactReplay(true)), impact: measure(createMotorcycleImpactReplay()) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, condition: { type: "string", default: "impact" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = compareMotorcycleImpact(), null, 2));
    else {
      if (!["impact", "braking"].includes(values.condition)) throw new Error("Expected --condition impact or braking");
      const { scenario, actions } = createMotorcycleImpactReplay(values.condition === "braking");
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareMotorcycleImpact(), values.condition)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
