import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { PhysicsWorld } from "../physics/world.js";
import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";

// Clearance for this fixture (tick, 0.1 s). It was set to 36 s when the torn-off wheel of the sourced 1275 kg sedan
// (sub-project 2) was recorded rolling until about 31.4 s; with the braking striker the wheel stops at about 11.4 s, and
// the 36 s clearance is kept (docs/vehicle-deformation-validation.md).
export const STRUCTURAL_CLEAR_TICK = 360;
import { writeCorridorPackage } from "./corridor-package.mjs";
import { corridorPhysicsWorldFrame } from "./corridor-physics-world-frame.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const sourceCar = "side-car";
const wheelComponent = "wheel-front-left";
const wheelId = `${sourceCar}:${wheelComponent}`;
const truck = { length_m: 8.5, width_m: 2.45, height_m: 3.4 };
// The parked car stands broadside across the free wheel's path where the wheel is at this time (s). The path is traced
// once without the parked car (wheelTarget), so the placement follows the physics presets instead of fixed coordinates
// (the old literals sat on the path of the 1500 kg legacy car's wheel).
const TARGET_TIME_S = 7.9;

function parkedApproach({ center: targetCenter, yaw: targetYaw }) {
  const dx = Math.cos(targetYaw), dy = Math.sin(targetYaw);
  const [x, y, z] = targetCenter;
  return [-25, 25].map(s => [x + s * dx, y + s * dy, z]);
}

function sideImpactScene(detach, target) {
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = detach ? "structural-side-detached" : "structural-side-retained";
  scenario.map.lanes.push(
    { id: "side-approach", centerline_m: [[36.734, 50, 0], [36.734, -160, 0]], width_m: 3.5, allowed_types: ["heavy_vehicle"], successors: [] },
    ...(target ? [{ id: "parking-side", centerline_m: parkedApproach(target), width_m: 3.5, allowed_types: ["car"], successors: [] }] : []),
  );
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  actions[0].arrivals = [
    demoArrival(sourceCar, "ground", 37.25),
    { ...demoArrival("striker", "side-approach", 48.05), type: "heavy_vehicle", desired_mps: 14, entry_speed_mps: 14, ...truck },
    ...(target ? [{ ...demoArrival("parked", "parking-side", 27.25), entry_speed_mps: 0 }] : []),
    demoArrival("deck", "deck"),
  ];
  const traffic = new CorridorWorld();
  traffic.reset(scenario);
  const { observation } = traffic.step(actions[0]);
  const bodies = observation.agents.filter(row => row.id !== "deck").map(row => ({ ...row,
    type: row.type === "heavy_vehicle" ? "truck" : row.type, height_m: row.height_m ?? 1.5 }));
  const impact = PhysicsWorld.fromImpactScenario({ impact: { bodies, friction: 0.3 } }, { tyres: true, detach });
  return { scenario, actions, observation, bodies, impact };
}

// The striker's driver brakes once the truck has hit something, as the pile-up followers do (corridor-pileup-demo.mjs).
// Without it the undamaged striker coasted on, and the scene settled only when the struck car dragged it to rest.
const STRIKER_BRAKING = { brake: 0.7, steer: 0 };
function stepScene(impact, dt) {
  const result = impact.step(dt);
  if (result.events.some(event => event.agent_ids?.includes("striker"))) impact.setControl("striker", STRIKER_BRAKING);
  return result;
}

// Where the torn-off wheel is at TARGET_TIME_S without the parked car, and the broadside yaw across its heading.
export function wheelTarget() {
  const { scenario, impact } = sideImpactScene(true, null);
  const dt = scenario.manifest.step_ns / 1e9;
  for (let t = dt; t <= TARGET_TIME_S + 1e-9; t += dt) stepScene(impact, dt);
  const wheel = impact.objects().find(row => row.id === wheelId);
  if (!wheel) throw new Error("The side impact did not tear off the wheel");
  const [vx, vy] = wheel.velocity_mps;
  return { center: [wheel.position_m[0], wheel.position_m[1], 0], yaw: Math.atan2(vy, vx) + Math.PI / 2 };
}

export function createStructuralSideImpactReplay(detach = true, target = wheelTarget()) {
  const { scenario, actions, observation, bodies, impact } = sideImpactScene(detach, target);
  const originalMass = impact.get(sourceCar).spec.mass;
  const dt = scenario.manifest.step_ns / 1e9;
  let split;
  for (const action of actions.slice(1, STRUCTURAL_CLEAR_TICK - 1)) {
    const result = stepScene(impact, dt);
    const vehicles = impact.observation(), objects = impact.objects();
    const separation = result.detached.find(event => event.object_id === wheelId);
    if (separation) {
      split = { before: originalMass, remaining: impact.get(sourceCar).spec.mass, wheel: separation.mass_kg };
    }
    const settled = vehicles.every(row => row.speed_mps <= 0.01 && Math.abs(row.yaw_rate_rad_s) <= 0.01) &&
      objects.every(row => row.physics_state === "settled");
    action.physics = corridorPhysicsWorldFrame(result, vehicles, objects, observation.time_ns, { settled });
    if (settled) {
      actions[STRUCTURAL_CLEAR_TICK - 1].physics = { cleared: bodies.map(row => row.id),
        ...(objects.length && { cleared_objects: objects.map(row => row.id) }) };
      return { scenario, actions, ...(split && { mass_split_kg: split }) };
    }
  }
  throw new Error("The structural side-impact fixture did not settle before clearance");
}

function measure({ scenario, actions, mass_split_kg }) {
  const world = new CorridorWorld();
  world.reset(scenario);
  let wheel_spawn = null, secondary_contact = null, wheel_state, tyre_fault, cleared_wheel, deck_exit_tick;
  const affected = new Set();
  for (const action of actions) {
    const { observation, boundary, events } = world.step(action);
    for (const event of events) {
      if (event.type === "contact" && event.agent_ids.includes(wheelId) && event.agent_ids.includes("parked")) secondary_contact ??= event;
      if (event.type === "vehicle_component_state" && event.agent_id === sourceCar && event.component_id === wheelComponent &&
          event.state === "detached") wheel_state ??= event;
      if (event.type === "vehicle_fault" && event.agent_id === sourceCar && event.component_id === wheelComponent) tyre_fault ??= event;
      if (event.object_id !== wheelId) continue;
      if (event.type === "physics_object_spawned") wheel_spawn = { ...event,
        mass_kg: observation.physics_objects.find(row => row.id === wheelId).mass_kg };
      if (event.type === "physics_object_cleared") cleared_wheel = wheelId;
      for (const lane of event.swept_blocked_lane_ids ?? event.blocked_lane_ids ?? []) affected.add(lane);
    }
    const deck = boundary.exited.find(row => row.id === "deck");
    if (deck) deck_exit_tick = deck.tick;
  }
  return { wheel_spawn, secondary_contact, ...(wheel_state && { wheel_state }), ...(tyre_fault && { tyre_fault }),
    ...(cleared_wheel && { cleared_wheel }), deck_exit_tick, affected_lanes: [...affected], ...(mass_split_kg && { mass_split_kg }) };
}

export function compareStructuralSideImpact() {
  const target = wheelTarget();
  return { baseline: measure(createStructuralSideImpactReplay(false, target)), detached: measure(createStructuralSideImpactReplay(true, target)) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, condition: { type: "string", default: "detached" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = compareStructuralSideImpact(), null, 2));
    else {
      if (!["detached", "retained"].includes(values.condition)) throw new Error("Expected --condition detached or retained");
      const { scenario, actions } = createStructuralSideImpactReplay(values.condition === "detached");
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(createStructuralSideImpactReplay(values.condition === "detached"))) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
