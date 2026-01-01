import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { ImpactWorld } from "./impact-world.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const clearTick = 180;
const wheel = { id: "loose-wheel", type: "object", position_m: [51, 3.5, 0], velocity_mps: [3.8, -2.4, 0],
  yaw_rad: 0, length_m: 0.7, width_m: 0.25, height_m: 0.7, mass_kg: 18 };

function physicsRow({ id, position_m, velocity_mps, yaw_rad, length_m, width_m, height_m, mass_kg }) {
  return { id, kind: "detached_component", physics_state: Math.hypot(...velocity_mps) > 0 ? "moving" : "settled",
    position_m, velocity_mps, yaw_rad, length_m, width_m, height_m, mass_kg, source_agent_id: "damaged", source_component_id: "wheel-right" };
}

function replay(withWheel) {
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = withWheel ? "detached-wheel" : "detachment-control";
  scenario.range_sensors.sensors = [{ id: "ground-lidar", type: "lidar", position_m: [33, 0, 0.35],
    yaw_rad: 0, period_ticks: 1, range_m: 50, azimuths_rad: [0] }];
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  actions[0].arrivals = [demoArrival("damaged", "next", 50), demoArrival("following", "ground"), demoArrival("deck", "deck")];
  actions[1].physics = { disabled: [{ agent_id: "damaged", position_m: [48, 3.5, 0], yaw_rad: 0,
    damage: { disabled: true, components: [{ id: "wheel-right", kind: "wheel", state: "detached" }] } }] };
  actions[clearTick - 1].physics = { cleared: ["damaged"], ...(withWheel && { cleared_objects: [wheel.id] }) };
  if (withWheel) {
    const motion = new ImpactWorld();
    motion.reset({ manifest: scenario.manifest, impact: { bodies: [wheel], ground_drag_mps2: 1.5 } });
    actions[1].physics.objects = [physicsRow(wheel)];
    for (const action of actions.slice(2, clearTick - 1)) {
      const { observation } = motion.step();
      const row = physicsRow(observation.agents[0]);
      action.physics = { objects: [row] };
      if (row.physics_state === "settled") break;
    }
  }
  return { scenario, actions };
}

function measure(variant) {
  const { scenario, actions } = replay(variant);
  const world = new CorridorWorld();
  world.reset(scenario);
  const exits = {}, blocked = new Set();
  let requested = 0, removed = 0, stopped = null, waitTicks = 0, firstWheelEcho = null;
  for (const input of actions) {
    const { observation, boundary, events } = world.step(input);
    requested += boundary.requested.length;
    removed += boundary.removed?.length ?? 0;
    for (const { id, tick } of boundary.exited) exits[id] = tick;
    const object = observation.physics_objects?.[0];
    if (object?.physics_state === "settled" && stopped === null) stopped = observation.tick;
    for (const event of events) if (event.object_id === wheel.id) {
      for (const lane of event.swept_blocked_lane_ids ?? event.blocked_lane_ids ?? []) blocked.add(lane);
    }
    if (observation.agents.some(actor => actor.id === "following" && actor.wait_reason === "road_object")) waitTicks++;
    const echo = observation.range_measurements[0].points[0]?.range_m;
    if (object && firstWheelEcho === null && object.blocked_lane_ids.includes("ground") &&
      Math.abs(echo - (object.position_m[0] - object.length_m / 2 - 33)) < 1e-8) firstWheelEcho = observation.tick;
    if (requested !== observation.agents.length + observation.pending.car + removed + Object.keys(exits).length) {
      throw new Error(`Detached wheel changed vehicle demand accounting at tick ${observation.tick}`);
    }
  }
  return { exits, removed, stopped_tick: stopped, follower_wait_ticks: waitTicks,
    first_wheel_echo_tick: firstWheelEcho, blocked_lanes: [...blocked] };
}

export function compareDetachedWheel() {
  const baseline = measure(false), detached = measure(true);
  return { step_ns: 100_000_000, clear_tick: clearTick, baseline, detached };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = compareDetachedWheel(), null, 2));
    else {
      const { scenario, actions } = replay(true);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareDetachedWheel(), "detached")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
