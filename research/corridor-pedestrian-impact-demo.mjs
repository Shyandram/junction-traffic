import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRunnerWitness, runsOff, scheduleRedRunner } from "./corridor-pedestrian-runner.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const impactTick = 9, flightTicks = 8, driverStopTick = 23, clearTick = 170;
const stepS = 0.1;
const fallen = { min: [-0.85, -0.25, 0], max: [0.85, 0.25, 0.55] };
// C-PI1 ("off"): the person is a red-light runner that appears at tick 4, after the incident car has entered normally at 10 m/s; the car cannot stop
// for it and, without the scripted takeover, the world's own sweep finds the contact in step 9 (impactTick): the known-collision state the script takes
// over from (tick 4 is the latest runner start with the contact in that step). The script then drives the car on from its observed speed (8 m/s: it
// has braked since the runner appeared) instead of 10 m/s; the car stops clear of the crosswalk, as in the original.
const RUNNER_TICK = 4;

/** `behaviourLegacy` pins the behaviour switch (tests); `takeover: false` leaves out the scripted impact (the known-collision check). */
function measure(onRoad, { behaviourLegacy, takeover = true } = {}) {
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = onRoad ? "pedestrian-impact-carriageway" : "pedestrian-impact-roadside";
  scenario.map.crosswalks = [{ id: "walk", path_m: [[48, 5, 0], [48, -5, 0]], conflict_movement_ids: [] }];
  scenario.pedestrians = [{ id: "person", crosswalk_id: "walk", tick: 1, speed_mps: 1 },
    { id: "following-walker", crosswalk_id: "walk", tick: 40, speed_mps: 1 }];
  if (behaviourLegacy !== undefined) scenario.manifest.closed_loop.behaviour_legacy = behaviourLegacy;
  const off = runsOff(scenario), witness = off ? createRunnerWitness("incident-car", "person") : null;
  scheduleRedRunner(scenario, { crosswalkId: "walk", personId: "person", tick: RUNNER_TICK });
  scenario.range_sensors.sensors = [{ id: "ground-lidar", type: "lidar", position_m: [35, 0, 0.30], yaw_rad: 0,
    period_ticks: 1, range_m: 45, azimuths_rad: [0] }];
  const world = new CorridorWorld();
  world.reset(scenario);
  const actions = [], exits = {}, walkExits = {}, landedLanes = new Set(), incidents = [];
  let previous, startPerson, originDriver, requested = 0, pedestrians = 0, removed = 0, carWait = 0, walkerWait = 0, impactSpeed = 10;
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const input = { target_tick: tick };
    if (tick === 1) input.arrivals = [{ ...demoArrival("incident-car", "next", 41.25), desired_mps: 10, entry_speed_mps: 10 },
      demoArrival("following-car", "ground"), demoArrival("deck", "deck")];
    if (!takeover) {
      // the known-collision check: no scripted physics
    } else if (tick === impactTick) {
      startPerson = previous.observation.agents.find(row => row.id === "person").position_m;
      const driver = previous.observation.agents.find(row => row.id === "incident-car");
      originDriver = driver.position_m;
      if (off) impactSpeed = Math.hypot(...driver.velocity_mps);
      input.physics = { contact_time_basis: "target-step", contacts: [{ kind: "pedestrian", agent_ids: ["incident-car", "person"],
        position_m: [startPerson[0], startPerson[1], 0.7], contact_time_ns: previous.observation.time_ns + 60_000_000, relative_speed_mps: impactSpeed }] };
    }
    if (takeover && tick >= impactTick && tick < impactTick + flightTicks) {
      const elapsed = (tick - impactTick + 1) * stepS;
      const duration = flightTicks * stepS, gravity = 9.81;
      const yVelocity = ((onRoad ? 0 : 6.7) - startPerson[1]) / duration;
      const airborne = tick !== impactTick + flightTicks - 1;
      input.physics ??= {};
      input.physics.pedestrians = [{ agent_id: "person", physics_state: airborne ? "moving" : "settled",
        position_m: [48, startPerson[1] + yVelocity * elapsed, airborne ? gravity * elapsed * (duration - elapsed) / 2 : 0],
        velocity_mps: airborne ? [0, yVelocity, gravity * (duration / 2 - elapsed)] : [0, 0, 0], yaw_rad: 0,
        ...(!airborne && { body_bounds_m: fallen }) }];
    }
    if (takeover && tick >= impactTick && tick <= driverStopTick) {
      input.physics ??= {};
      const duration = (driverStopTick - impactTick + 1) * stepS;
      const elapsed = (tick - impactTick + 1) * stepS;
      const x = originDriver[0] + impactSpeed * elapsed * (1 - elapsed / (2 * duration));
      const row = { agent_id: "incident-car", position_m: [x, 3.5, 0], yaw_rad: 0 };
      if (tick === driverStopTick) input.physics.disabled = [row];
      else input.physics.moving = [{ ...row, velocity_mps: [impactSpeed * (1 - elapsed / duration), 0, 0] }];
    }
    // C-PI3 ("off"): the physics contact opened the pair's contact incident; the crash scene is cleared with it
    if (takeover && tick === clearTick) input.physics = { cleared: ["incident-car"], cleared_pedestrians: ["person"], ...(incidents.length && { cleared_road_incidents: [...incidents] }) };
    const frame = world.step(input);
    witness?.observe(world, frame);
    actions.push(input);
    previous = frame;
    const { observation, events, boundary } = frame;
    requested += boundary.requested.length;
    removed += boundary.removed?.length ?? 0;
    for (const { id, tick: exit } of boundary.exited) exits[id] = exit;
    for (const event of events) {
      if (event.type === "vehicle_contact" && event.source === "external_physics") incidents.push(event.incident_id);
      if (event.type === "pedestrian_requested") pedestrians++;
      if (event.type === "despawn" && event.agent_type === "pedestrian") walkExits[event.agent_id] = { tick: event.tick, reason: event.reason };
      if (event.type === "pedestrian_physics_settled") for (const id of event.blocked_lane_ids) landedLanes.add(id);
    }
    const walking = observation.agents.filter(actor => actor.type === "pedestrian");
    if (walking.some(actor => actor.id === "following-walker" && actor.wait_reason === "roadside_stop")) walkerWait++;
    if (observation.agents.some(actor => actor.id === "following-car" && actor.wait_reason === "pedestrian_crossing")) carWait++;
    if (requested !== observation.pending.car + observation.agents.length - walking.length + removed + Object.keys(exits).length ||
      pedestrians !== observation.pending.pedestrian + walking.length + Object.keys(walkExits).length) {
      throw new Error(`Pedestrian impact scenario did not conserve demand at step ${tick}`);
    }
  }
  return { scenario, actions, result: { exits, walker_exits: walkExits, car_wait_ticks: carWait, walker_wait_ticks: walkerWait,
    landed_lanes: [...landedLanes] }, ...(witness && { runner: witness.result() }) };
}

export function comparePedestrianImpact({ behaviourLegacy } = {}) {
  return { step_ns: stepS * 1e9, contact_tick: impactTick, clear_tick: clearTick,
    roadside: measure(false, { behaviourLegacy }).result, carriageway: measure(true, { behaviourLegacy }).result };
}

/** One landing case with its scenario, actions and, in "off", the runner witness (C-PI1 twins); `takeover: false` runs it without the scripted impact. */
export function measurePedestrianImpact(onRoad, options) {
  return measure(onRoad, options);
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = comparePedestrianImpact(), null, 2));
    else {
      const { scenario, actions } = measure(true);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(measure(true), "result")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
