import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { corridorImpactBody } from "./corridor-physics-body.mjs";
import { createRunnerWitness, runsOff, scheduleRedRunner } from "./corridor-pedestrian-runner.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { sweptImpactContact } from "./impact-contact.mjs";
import { ImpactWorld } from "./impact-world.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const driverId = "driver";
const personId = "person";
const clearTick = 170;
// C-PI1 ("off"): the person is a red-light runner that appears at tick 8, when the driver (entered normally at tick 1 at 8 m/s) is about 3 m short of its
// path and can no longer stop (corridor-pedestrian-runner.mjs). The delayed case keeps tick 20, after the driver has passed.
const RUNNER_TICK = 8;
const resistance = { restitution: 0.1, friction: 0.3, ground_drag_mps2: 2.5, yaw_damping_per_s: 4 };

function initialImpact(observation, manifest) {
  const driver = observation.agents.find(row => row.id === driverId);
  const person = observation.agents.find(row => row.id === personId);
  if (!driver || !person) return null;
  const car = corridorImpactBody(driver);
  const walker = { ...person, height_m: 1.7, mass_kg: 75 };
  if (!sweptImpactContact(car, walker, manifest.step_ns / 1e9)) return null;
  const world = new ImpactWorld();
  world.reset({ manifest, impact: { ...resistance, bodies: [car, walker] } });
  const frame = world.step();
  return frame.events.length ? { world, frame, originNs: observation.time_ns, personOrigin: person.position_m } : null;
}

function physicsAction(frame, originNs, settled) {
  const driver = frame.observation.agents.find(row => row.id === driverId);
  const person = frame.observation.agents.find(row => row.id === personId);
  const vehicle = { agent_id: driverId, position_m: driver.position_m, yaw_rad: driver.yaw_rad,
    ...(!settled && { velocity_mps: driver.velocity_mps, yaw_rate_rad_s: driver.yaw_rate_rad_s }) };
  return {
    [settled ? "disabled" : "moving"]: [vehicle],
    pedestrians: [{ agent_id: personId, physics_state: settled ? "settled" : "moving",
      position_m: person.position_m, velocity_mps: settled ? [0, 0, 0] : person.velocity_mps, yaw_rad: person.yaw_rad }],
    ...(frame.events.length && { contact_time_basis: "target-step",
      contacts: frame.events.map(({ type, tick, decision_tick, ...row }) => ({
        ...row, contact_time_ns: originNs + row.contact_time_ns,
      })) }),
  };
}

/** `behaviourLegacy` pins the behaviour switch (tests); otherwise the world follows it. */
function replay(delayed, { behaviourLegacy } = {}) {
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = delayed ? "planar-pedestrian-delayed" : "planar-pedestrian-impact";
  scenario.map.crosswalks = [{ id: "walk", path_m: [[48, 1.3, 0], [48, -5, 0]], conflict_movement_ids: [] }];
  scenario.pedestrians = [{ id: personId, tick: delayed ? 20 : 1, crosswalk_id: "walk", speed_mps: 1.1 }];
  if (behaviourLegacy !== undefined) scenario.manifest.closed_loop.behaviour_legacy = behaviourLegacy;
  const witness = runsOff(scenario) ? createRunnerWitness(driverId, personId) : null;
  scheduleRedRunner(scenario, { crosswalkId: "walk", personId, tick: delayed ? 20 : RUNNER_TICK });
  const world = new CorridorWorld();
  let observation = world.reset(scenario);
  const actions = [], exits = {}, incidents = [];
  let physical, originNs, personOrigin, contact = null, takeover, settled, personExit;
  let requested = 0, cleared = 0, personRequested = false;
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const action = { target_tick: tick };
    if (tick === 1) action.arrivals = [demoArrival(driverId, "ground", 39.25), demoArrival("deck", "deck")];
    if (tick === 30) action.arrivals = [demoArrival("follower", "ground")];
    if (tick === clearTick && contact) {
      if (!settled) throw new Error("Planar crash participants have not settled before clearance");
      // C-PI3 ("off"): the physics contact opened the pair's contact incident; the crash scene is cleared with it
      action.physics = { cleared: [driverId], cleared_pedestrians: [personId], ...(incidents.length && { cleared_road_incidents: [...incidents] }) };
    } else {
      let frame;
      if (physical) frame = physical.step();
      else if (!contact && tick > 1) {
        const start = initialImpact(observation, scenario.manifest);
        if (start) ({ world: physical, frame, originNs, personOrigin } = start);
      }
      if (frame) {
        const stopped = frame.observation.agents.every(actor =>
          Math.hypot(...actor.velocity_mps) <= 0.01 && Math.abs(actor.yaw_rate_rad_s) <= 0.01);
        action.physics = physicsAction(frame, originNs, stopped);
        if (stopped) physical = null;
      }
    }
    const step = world.step(action);
    witness?.observe(world, step);
    ({ observation } = step);
    actions.push(action);
    requested += step.boundary.requested.length;
    cleared += step.boundary.removed?.length ?? 0;
    for (const row of step.boundary.exited) exits[row.id] = row.tick;
    for (const event of step.events) {
      if (event.type === "vehicle_contact" && event.source === "external_physics") incidents.push(event.incident_id);
      if (event.type === "contact") contact ??= event;
      if (event.agent_id !== personId) continue;
      if (event.type === "pedestrian_requested") personRequested = true;
      if (event.type === "pedestrian_physics_motion" && event.takeover) takeover = event;
      if (event.type === "pedestrian_physics_settled") settled = event;
      if (event.type === "despawn") personExit = event;
    }
    const people = observation.agents.filter(row => row.type === "pedestrian");
    if (requested !== observation.agents.length - people.length + observation.pending.car + cleared + Object.keys(exits).length ||
        Number(personRequested) !== observation.pending.pedestrian + people.length + Number(Boolean(personExit))) {
      throw new Error(`Planar pedestrian impact demand did not balance at tick ${tick}`);
    }
  }
  return { scenario, actions, result: { contact, exits, person_exit: personExit,
    ...(takeover && { takeover, settled, displacement_m: Math.hypot(...settled.position_m.map((value, i) => value - personOrigin[i])) }) },
    ...(witness && { runner: witness.result() }) };
}

export function comparePlanarPedestrianImpact({ behaviourLegacy } = {}) {
  return { clear_tick: clearTick, delayed: replay(true, { behaviourLegacy }).result, impact: replay(false, { behaviourLegacy }).result };
}

/** One condition ("impact" or "delayed") with its scenario, actions and, in "off", the runner witness (C-PI1 twins). */
export function replayPlanarPedestrianImpact(condition, { behaviourLegacy } = {}) {
  if (!["impact", "delayed"].includes(condition)) throw new Error("Expected condition impact or delayed");
  return replay(condition === "delayed", { behaviourLegacy });
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, condition: { type: "string", default: "impact" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = comparePlanarPedestrianImpact(), null, 2));
    else {
      if (!["impact", "delayed"].includes(values.condition)) throw new Error("Expected --condition impact or delayed");
      const { scenario, actions } = replay(values.condition === "delayed");
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(comparePlanarPedestrianImpact(), values.condition)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
