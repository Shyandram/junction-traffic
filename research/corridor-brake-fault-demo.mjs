import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { PhysicsWorld } from "../physics/world.js";
import { createEgoBrakingReplay } from "./corridor-ego-braking-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const brakeTick = 31;
const clearTick = 121;
const stopSpeed = 0.01;
const substep = 0.005;
const brakeCommand = { ax: -12, steer: 0 };
const frontFault = { id: "front-brake-limited", kind: "brake_limited", component_id: "brake-front",
  capacity: 0.3, start_s: 0.15 };

export function createBrakeFaultReplay(condition) {
  if (!["baseline", "brake-limited"].includes(condition)) throw new Error("Expected baseline or brake-limited");
  const { scenario, actions } = createEgoBrakingReplay("baseline");
  scenario.manifest.scenario_id = `physical-brake-${condition}`;
  scenario.manifest.source.recording_id = scenario.manifest.scenario_id;
  const traffic = new CorridorWorld();
  traffic.reset(scenario);
  let initial;
  for (const action of actions.slice(0, brakeTick - 1)) ({ observation: initial } = traffic.step(action));
  const ego = initial.agents.find(row => row.id === "ego");
  const dynamics = PhysicsWorld.fromImpactScenario({ impact: { bodies: [ego] } }, { tyres: true, substep });
  dynamics.setControl(ego.id, brakeCommand);
  if (condition === "brake-limited") dynamics.get(ego.id).addFault(frontFault);

  for (const action of actions.slice(brakeTick - 1, clearTick - 1)) {
    const { faults, time } = dynamics.step(scenario.manifest.step_ns / 1e9);
    const [{ id, position_m, yaw_rad, pitch_rad, roll_rad, velocity_mps, yaw_rate_rad_s, speed_mps, components }] = dynamics.observation();
    const stopped = speed_mps <= stopSpeed;
    const pose = { agent_id: id, position_m, yaw_rad, pitch_rad, roll_rad,
      damage: { disabled: stopped, ...(components && { components }) } };
    action.physics = stopped ? { disabled: [pose] } : { moving: [{ ...pose, velocity_mps, yaw_rate_rad_s }] };
    if (faults.length) {
      action.physics.contact_time_basis = "target-step";
      // PhysicsWorld adds a nanosecond to its fault-activation query at the end of each step.
      action.physics.vehicle_faults = faults.map(({ agent_id, fault_id, component_id, kind, source, sources, time_s, onset_s, detected_s }) => ({
        agent_id, fault_id, component_id, kind, source, ...(sources && { sources }),
        fault_time_ns: initial.time_ns + Math.round(time_s * 1e9), onset_ns: Math.round(onset_s * 1e9),
        ...(detected_s !== undefined && { detected_time_ns: initial.time_ns + Math.round(Math.min(detected_s, time) * 1e9) }),
      }));
    }
    if (stopped) {
      actions[clearTick - 1].physics = { cleared: [ego.id] };
      return { scenario, actions, startPosition: ego.position_m };
    }
  }
  throw new Error("Physical ego did not stop before the scheduled clearance");
}

function measure({ scenario, actions, startPosition }) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const follower = { first_slow_tick: null, minimum_speed_mps: Infinity, minimum_gap_m: Infinity, exit_tick: null };
  const faults = [];
  let stopping_distance_m, stop_tick, adjacent_exit_tick, component, contact_count = 0;
  let approachSpeed;
  for (const action of actions) {
    const { observation, events, boundary } = world.step(action);
    const ego = observation.agents.find(row => row.id === "ego");
    const rear = observation.agents.find(row => row.id === "follower");
    if (rear && observation.tick === brakeTick - 1) approachSpeed = rear.velocity_mps[0];
    if (rear && observation.tick >= brakeTick) {
      const speed = rear.velocity_mps[0];
      if (speed < approachSpeed - 0.01) follower.first_slow_tick ??= observation.tick;
      follower.minimum_speed_mps = Math.min(follower.minimum_speed_mps, speed);
      if (ego) follower.minimum_gap_m = Math.min(follower.minimum_gap_m,
        ego.position_m[0] - rear.position_m[0] - (ego.length_m + rear.length_m) / 2);
    }
    if (ego?.physics_state === "settled" && stop_tick === undefined) {
      stop_tick = observation.tick;
      stopping_distance_m = ego.position_m[0] - startPosition[0];
      component = ego.damage.components?.find(part => part.id === frontFault.component_id);
    }
    for (const exit of boundary.exited) {
      if (exit.id === "follower") follower.exit_tick = exit.tick;
      if (exit.id === "adjacent") adjacent_exit_tick = exit.tick;
    }
    for (const event of events) {
      if (event.type === "vehicle_fault") faults.push(event);
      if (event.type === "contact") contact_count++;
    }
  }
  return { stopping_distance_m, stop_tick, follower, adjacent_exit_tick, contact_count, faults, ...(component && { component }) };
}

export function compareBrakeFault() {
  const baseline = createBrakeFaultReplay("baseline");
  return { brake_tick: brakeTick, clear_tick: clearTick, step_ns: baseline.scenario.manifest.step_ns,
    physics_substep_s: substep, brake_command: brakeCommand, baseline: measure(baseline),
    limited: measure(createBrakeFaultReplay("brake-limited")) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption,
      condition: { type: "string", default: "brake-limited" }, export: { type: "string" },
    } });
    if (values.export === undefined) console.log(JSON.stringify(report = compareBrakeFault(), null, 2));
    else {
      const { scenario, actions } = createBrakeFaultReplay(values.condition);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actionsLog = join(values.export, "actions.jsonl");
      await writeFile(actionsLog, actions.map(action => JSON.stringify(action)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log: actionsLog }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareBrakeFault(), values.condition === "baseline" ? "baseline" : "limited")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
