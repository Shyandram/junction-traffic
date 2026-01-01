import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createDisabledVehicleDemoScene, DEMO_CLEAR_TICK, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { corridorImpactBody } from "./corridor-physics-body.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { ImpactWorld } from "./impact-world.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const chain = ["chain-a", "chain-b", "chain-c"];

function fixture() {
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = "moving-crash";
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  // Admission releases at most one vehicle from each entrance per traffic step.
  actions[0].arrivals = [demoArrival("next", "next"), demoArrival("deck", "deck")];
  for (const [index, id] of chain.entries()) {
    actions[2 - index].arrivals ??= [];
    actions[2 - index].arrivals.push({
      ...demoArrival(id, "ground", [30, 49, 56.5][index]), entry_speed_mps: index === 0 ? 10 : 0, desired_mps: 10,
    });
  }
  actions[3].arrivals = [demoArrival("follower", "ground")];
  return { scenario, actions };
}

export function createMovingCrashReplay() {
  const { scenario, actions } = fixture();
  const traffic = new CorridorWorld();
  traffic.reset(scenario);
  traffic.step(actions[0]);
  traffic.step(actions[1]);
  const { observation } = traffic.step(actions[2]);
  const bodies = observation.agents.filter(row => chain.includes(row.id)).map(corridorImpactBody);
  if (bodies.length !== chain.length) throw new Error("All crash participants must enter before transferring ownership");
  const impact = new ImpactWorld();
  impact.reset({ manifest: scenario.manifest, impact: { bodies, restitution: 0.8, ground_drag_mps2: 1.5 } });
  for (const action of actions.slice(3, DEMO_CLEAR_TICK - 1)) {
    const frame = impact.step();
    const actors = frame.observation.agents;
    const settled = actors.every(row => row.velocity_mps.every(speed => speed === 0) && row.yaw_rate_rad_s === 0);
    const physics = {};
    if (frame.events.length) {
      physics.contact_time_basis = "target-step";
      physics.contacts = frame.events.map(({ type, tick, decision_tick, ...contact }) => ({
        ...contact, contact_time_ns: contact.contact_time_ns + observation.time_ns,
      }));
    }
    const poses = actors.map(({ id, position_m, yaw_rad, velocity_mps, yaw_rate_rad_s }) => ({
      agent_id: id, position_m, yaw_rad, ...(!settled && { velocity_mps, yaw_rate_rad_s }),
    }));
    physics[settled ? "disabled" : "moving"] = poses;
    action.physics = physics;
    if (settled) {
      actions[DEMO_CLEAR_TICK - 1].physics = { cleared: chain };
      return { scenario, actions };
    }
  }
  throw new Error("The crash fixture did not stop before its scheduled clearance");
}

export function measureCrashTraffic(scenario, actions) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const exits = Object.create(null), contacts = [], sustained = [], removed = [], sweptLanes = new Set();
  let requested = 0, settledTick = null, followerWaitTicks = 0;
  for (const input of actions) {
    const { boundary, observation, events } = world.step(input);
    requested += boundary.requested.length;
    for (const row of boundary.exited) exits[row.id] = row.tick;
    for (const row of boundary.removed ?? []) removed.push(row.id);
    for (const event of events) {
      if (event.type === "contact") contacts.push(event);
      if (event.type === "contact_sustained") sustained.push(event);
      if (event.type === "vehicle_disabled") settledTick = observation.tick;
      if (event.type === "vehicle_physics_motion") for (const lane of event.swept_blocked_lane_ids) sweptLanes.add(lane);
    }
    if (observation.agents.some(row => row.id === "follower" && row.wait_reason === "disabled_vehicle")) followerWaitTicks++;
    if (requested !== observation.pending.car + observation.agents.length + Object.keys(exits).length + removed.length) {
      throw new Error(`Demand did not balance at crash replay tick ${observation.tick}`);
    }
  }
  return { exits, contacts, ...(sustained.length > 0 && { sustained_contacts: sustained }),
    settled_tick: settledTick, removed, swept_lanes: [...sweptLanes], follower_wait_ticks: followerWaitTicks };
}

export function compareMovingCrash() {
  const { scenario, actions } = createMovingCrashReplay();
  return { step_ns: scenario.manifest.step_ns, clear_tick: DEMO_CLEAR_TICK, baseline: measureCrashTraffic(scenario, fixture().actions),
    crash: measureCrashTraffic(scenario, actions) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = compareMovingCrash(), null, 2));
    else {
      const { scenario, actions } = createMovingCrashReplay();
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareMovingCrash(), "crash")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
