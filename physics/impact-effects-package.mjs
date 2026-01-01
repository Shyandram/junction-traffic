// Replay packages for the physics effects of item 4, run through the core (read-only imports of research/):
//   --case pedestrian  a vehicle strikes a pedestrian on a crosswalk; the multi-segment impact model
//                      (physics/ragdoll.js) drives `physics.pedestrians` (moving → settled) and the vehicle's
//                      braking (`physics.moving` → `physics.disabled`), with the contact at the solved time.
//   --case fire        a disabled wreck burns; physics/smoke.js turns the fire into time-windowed
//                      `scenario.weather.volumes`, which the core's driver visibility and lidar attenuate through.
// Each package also gets `physics-sidecar.jsonl` beside the manifest: per-tick body segments of the struck
// pedestrian (the core accepts one rigid pose per pedestrian, so the limbs travel only to Studio) and the visual
// emitters (fire and smoke source). Studio appends it to the streamed replay.
//
// node physics/impact-effects-package.mjs --case pedestrian --front car|suv|van|truck --speed-kmh 40
//   [--facing side|front|back] [--export <dir>]
// node physics/impact-effects-package.mjs --case fire [--peak-mw 2] [--wind-mps 3] [--export <dir>]
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createDisabledVehicleDemoScene, demoArrival, DEMO_CLEAR_TICK, DEMO_CONTACT, DEMO_SETTLED }
  from "../research/corridor-disabled-vehicle-demo.mjs";
import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { collisionCounts } from "../research/corridor-overrun.mjs";
import { createRunnerWitness, runsOff, scheduleRedRunner } from "../research/corridor-pedestrian-runner.mjs";
import { CorridorWorld, corridorVehicleFootprint, corridorVehicleProfile } from "../research/corridor-world.mjs";
import { PedestrianImpact } from "./ragdoll.js";
import { heatRelease, smokeVolumes, visibilityFromExtinction, extinctionAt } from "./smoke.js";
import { resultJsonOption, writeResultJson } from "../research/result-json.mjs";

const FRONTS = ["car", "suv", "van", "truck"];
// C-PI2b ("off", the default `person_entry: "incident"`): R35's exogenous pedestrian entry. The vehicle enters at tick 1 at --speed-kmh and cruises (no walker on
// the crosswalk). In the step physics takes over (the first step whose start has the front within one step of the crosswalk), a pedestrian-incident arrival
// (`pedestrian_incident_arrivals`, boundary_external) places the walking person just ahead of the front, at the crosswalk on the vehicle's lane centre line, so
// that the impact model (physics/ragdoll.js) solves the first contact at mid-step. The same step carries the person's moving pose, the vehicle's physics motion
// and the computed contact: the vehicle strikes at its cruising speed (`impact_speed_kmh` = --speed-kmh, the speed just before first contact) at every
// speed and front, and the world counts one exogenous collision of the pair (C-PI3, C-PI3a). The world never produces the contact: the entry is the script's.
const INCIDENT_EDGE = "kerb";
// C-PI1 ("off", `person_entry: "runner"`, the one runner case of the package): the vehicle enters normally at tick 1 at --speed-kmh and the person is a red-light runner that steps off the kerb (y 5.5 m, 1.2 m/s)
// at tick RUNNER_TICK. The vehicle is placed so that, braking at its capability from the walker's first constraint (the next tick), its front reaches the
// walker when the walker's body overlaps the vehicle's side by RUNNER_OVERLAP_M; it cannot stop from there (exogenous onset, C-ON1 I-4) and strikes the
// person below its approach speed. A vehicle that stops before then cannot strike a runner from the kerb: the run throws (measured: a car below 24 km/h).
const RUNNER_TICK = 6, RUNNER_OVERLAP_M = 0.5, KERB_Y = 5.5, WALK_MPS = 1.2;
const FACINGS = ["side", "front", "back"];
const CROSS_X = 48, LANE_Y = 3.5, STEP_S = 0.1, CLEAR_TICK = 200;

// The driver brakes from the moment of contact (emergency braking on dry asphalt: 7 m/s² for a car, 5.5 m/s² for
// a laden heavy vehicle). Without braking the vehicle catches the thrown body again, and run-over is outside the
// model.
function pedestrianCase({ front = "car", speed_kmh = 40, facing = "side", brake_delay_s = 0, brake_mps2, behaviourLegacy, person_entry = "incident" } = {}) {
  if (!FRONTS.includes(front) || !FACINGS.includes(facing) || !(speed_kmh >= 5 && speed_kmh <= 90) || !["incident", "runner"].includes(person_entry)) {
    throw new Error(`Expected --front ${FRONTS.join("|")}, --facing ${FACINGS.join("|")}, --speed-kmh 5–90`);
  }
  const speed = speed_kmh / 3.6;
  const type = front === "truck" ? "heavy_vehicle" : "car";
  brake_mps2 ??= front === "truck" ? 5.5 : 7;
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = `pedestrian-impact-${front}-${speed_kmh}kmh-${facing}`;
  scenario.manifest.duration_ticks = 260;
  for (const lane of scenario.map.lanes) lane.allowed_types = ["car", "heavy_vehicle"];
  scenario.map.crosswalks = [{ id: "walk", path_m: [[CROSS_X, 5.5, 0], [CROSS_X, -5, 0]], conflict_movement_ids: [] }];
  scenario.pedestrians = [{ id: "person", crosswalk_id: "walk", tick: 1, speed_mps: 1.2 }];
  if (behaviourLegacy !== undefined) scenario.manifest.closed_loop.behaviour_legacy = behaviourLegacy;
  const off = runsOff(scenario), incident = off && person_entry === "incident", witness = off && !incident ? createRunnerWitness("striking", "person") : null;
  if (incident) scenario.pedestrians = [];
  else scheduleRedRunner(scenario, { crosswalkId: "walk", personId: "person", tick: RUNNER_TICK });
  scenario.range_sensors.sensors = [{ id: "kerb-lidar", type: "lidar", position_m: [CROSS_X + 14, -4.5, 0.6], yaw_rad: Math.PI * 0.82,
    period_ticks: 1, range_m: 40, azimuths_rad: [-0.12, -0.06, 0, 0.06, 0.12] }];
  // The struck pedestrian reaches the lane centre about 1.75 s after appearing; the vehicle front should arrive
  // 1.65 s after the first tick (contact slightly before the person is centred in the lane). At high speed that
  // start would lie before the lane begins, so the vehicle enters a few ticks later, closer in.
  const LEAD_S = 1.65, minFront = corridorVehicleFootprint(type).length_m;
  const delayTicks = off ? 0 : Math.max(0, Math.ceil((LEAD_S - (CROSS_X - 0.3 - minFront) / speed) / STEP_S - 1e-9));
  let entry = CROSS_X - speed * (LEAD_S - delayTicks * STEP_S) - 0.3;
  if (incident) entry = Math.max(minFront, CROSS_X - 0.25 - speed * LEAD_S);
  else if (off) {
    // seconds from the walker's appearance to the planned contact, and the vehicle's travel by then (free for one step, then capability braking)
    const { width, braking } = corridorVehicleProfile(type);
    const contactS = (KERB_Y - (LANE_Y + width / 2 + 0.25 - RUNNER_OVERLAP_M)) / WALK_MPS, brakingS = contactS - STEP_S;
    if (speed <= braking * brakingS) throw new Error(`At ${speed_kmh} km/h the ${type} stops for a red-light runner from the kerb: no impact without a model collision`);
    const travel = speed * contactS - braking * brakingS ** 2 / 2;
    // the walker's first step starts from the pose after RUNNER_TICK - 2 steps of free driving
    entry = CROSS_X - 0.25 - travel - speed * (RUNNER_TICK - 2) * STEP_S;
    if (entry < minFront) throw new Error(`At ${speed_kmh} km/h the ${type} would enter before the lane start`);
  }
  const world = new CorridorWorld();
  let previous = { observation: world.reset(scenario) };
  const actions = [], sidecar = [], incidents = [], events = [];
  let impact = null, impactTick = null, originNs = 0, settledReported = false, carStopped = false, carRow = null, contactReported = false, impactSpeed = speed;
  const summary = { front, speed_kmh, facing, contact_tick: null, contact_time_s: null };
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const input = { target_tick: tick };
    if (tick === 1) input.arrivals = [demoArrival("following", "ground")];
    if (tick === 1 + delayTicks) (input.arrivals ??= []).unshift({ ...demoArrival("striking", "next", entry), type, desired_mps: speed, entry_speed_mps: speed });
    const agents = previous.observation.agents;
    const car = agents.find(row => row.id === "striking"), person = agents.find(row => row.id === "person");
    if (incident && !impact && car && car.position_m[0] + car.length_m / 2 >= CROSS_X - 0.25 - speed * STEP_S) {
      // C-PI2b: the person enters walking (WALK_MPS across the lane) at the crosswalk, just ahead of the cruising front, placed so the computed contact is at mid-step
      const frontX = car.position_m[0] + car.length_m / 2, cruise = Math.hypot(...car.velocity_mps.slice(0, 2)), y = car.position_m[1];
      const solve = x => new PedestrianImpact({ vehicle: { type: front, width_m: car.width_m, position_m: [frontX, y], heading_rad: car.yaw_rad, speed_mps: cruise,
        brake_mps2, brake_delay_s }, pedestrian: { position_m: [x, y], velocity_mps: [0, -WALK_MPS], facing } });
      // the first contact the model computes (`contactTime`, a bumper or body part, after the closing approach) at mid-step: one probe, then the shift it measures
      const probe = solve(frontX + 1);
      probe.stepTo(1);
      // the entered pose as the arrival row carries it (4 decimals): the impact the script reports is solved from exactly that pose
      const x = +(frontX + 1 - (probe.contactTime - STEP_S / 2) * cruise).toFixed(4);
      impact = solve(x);
      const check = solve(x);
      check.stepTo(STEP_S);
      if (probe.miss || check.miss || !(check.contactTime > 0 && check.contactTime < STEP_S)) {
        throw new Error(`The ${front} at ${speed_kmh} km/h does not reach the entered person in its step`);
      }
      impactTick = tick;
      originNs = previous.observation.time_ns;
      carRow = { length: car.length_m, y, yaw: car.yaw_rad };
      impactSpeed = cruise;
      input.pedestrian_incident_arrivals = [{ id: "person", source_edge_id: INCIDENT_EDGE, position_m: [x, y, 0], yaw_rad: -Math.PI / 2 }];
      Object.assign(summary, { entry_tick: tick, entry_position_m: [x, y, 0], impact_speed_kmh: +(check.vehicleAt(check.contactTime).speed * 3.6).toFixed(6) });
    }
    if (!incident && !impact && car && person && person.position_m[1] < 5.2) {
      const frontX = car.position_m[0] + car.length_m / 2;
      const candidate = new PedestrianImpact({ vehicle: { type: front, width_m: car.width_m, position_m: [frontX, car.position_m[1]],
        heading_rad: car.yaw_rad, speed_mps: Math.hypot(...car.velocity_mps.slice(0, 2)), brake_mps2, brake_delay_s },
        pedestrian: { position_m: person.position_m.slice(0, 2), velocity_mps: person.velocity_mps.slice(0, 2), facing } });
      // Take over once the front can reach the body within this step; the contact itself is reported in the
      // step that contains it, which may be the next one.
      if (!candidate.miss && candidate.time < STEP_S) {
        impact = candidate;
        impactTick = tick;
        originNs = previous.observation.time_ns;
        carRow = { length: car.length_m, y: car.position_m[1], yaw: car.yaw_rad };
        if (off) impactSpeed = Math.hypot(...car.velocity_mps.slice(0, 2));
      }
    }
    if (impact) {
      const elapsed = (tick - impactTick + 1) * STEP_S;
      const pose = impact.stepTo(elapsed);
      input.physics = {};
      if (!contactReported && impact.contactTime !== null) {
        contactReported = true;
        const first = impact.contacts.find(contact => contact.surface !== "ground");
        summary.contact_tick = tick;
        summary.contact_time_s = +(originNs / 1e9 + impact.contactTime).toFixed(4);
        input.physics.contact_time_basis = "target-step";
        input.physics.contacts = [{ kind: "pedestrian", agent_ids: ["striking", "person"], position_m: first.position_m,
          contact_time_ns: originNs + Math.round(impact.contactTime * 1e9), relative_speed_mps: +impactSpeed.toFixed(3) }];
      }
      if (!settledReported) {
        const { physics_state, position_m, velocity_mps, yaw_rad, pitch_rad, roll_rad, body_bounds_m, segments } = pose;
        input.physics.pedestrians = [{ agent_id: "person", physics_state, position_m, velocity_mps, yaw_rad, pitch_rad, roll_rad, body_bounds_m }];
        sidecar.push({ type: "physics_poses", tick, time_ns: originNs + Math.round(elapsed * 1e9),
          agents: [{ agent_id: "person", model: "pedestrian-4-segment", physics_state, segments }] });
        settledReported = physics_state === "settled";
        if (settledReported) Object.assign(summary, impact.summary(), { settled_tick: tick });
      }
      // The vehicle brakes under physics control and is reported disabled once it stops.
      const vehicle = impact.vehicleAt(elapsed);
      const centre = [vehicle.x - Math.cos(carRow.yaw) * carRow.length / 2, vehicle.y - Math.sin(carRow.yaw) * carRow.length / 2, 0];
      const row = { agent_id: "striking", position_m: centre.map(v => +v.toFixed(4)), yaw_rad: carRow.yaw };
      if (vehicle.speed > 0) input.physics.moving = [{ ...row, velocity_mps: [vehicle.speed * Math.cos(carRow.yaw), vehicle.speed * Math.sin(carRow.yaw), 0].map(v => +v.toFixed(4)) }];
      else if (!carStopped) { input.physics.disabled = [row]; carStopped = true; }
      if (!Object.keys(input.physics).length) delete input.physics;
    }
    if (off && !incident && tick === CLEAR_TICK && !impact) break; // the vehicle stopped short of the runner (reported below)
    // C-PI3 ("off"): the physics contact opened the pair's contact incident; the crash scene is cleared with it
    if (tick === CLEAR_TICK) input.physics = { cleared: ["striking"], cleared_pedestrians: ["person"], ...(incidents.length && { cleared_road_incidents: [...incidents] }) };
    previous = world.step(input);
    for (const event of previous.events) if (event.type === "vehicle_contact" && event.source === "external_physics") incidents.push(event.incident_id);
    if (incident) events.push(...previous.events);
    witness?.observe(world, previous);
    actions.push(input);
  }
  if (!summary.contact_tick) throw new Error("The vehicle did not reach the pedestrian");
  if (incident) {
    // the counted collision needs the vehicle still under the world in the contact step (C-PI3 pairs a corridor vehicle and a person)
    if (summary.contact_tick !== summary.entry_tick) throw new Error(`The ${front} at ${speed_kmh} km/h reports the contact after the entry step`);
    summary.collisions = collisionCounts(events);
  }
  return { scenario, actions, sidecar, summary, ...(witness && { runner: witness.result() }) };
}

// The fire has been burning `age_s` when the scenario starts (vehicle fires take minutes to reach their peak; a
// 50 s scenario is a window into a developing fire, not its ignition).
function fireCase({ peak_mw = 2, growth_s = 120, age_s = 75, wind_mps = 3 } = {}) {
  if (!(peak_mw > 0 && peak_mw <= 10 && growth_s > 0 && wind_mps >= 0.5 && wind_mps <= 15)) {
    throw new Error("Expected --peak-mw 0–10, --growth-s > 0, --wind-mps 0.5–15");
  }
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = `vehicle-fire-${peak_mw}mw-wind${wind_mps}`;
  const duration = scenario.manifest.duration_ticks;
  const fire = { id: "wreck-smoke", source_m: [DEMO_SETTLED.position_m[0], DEMO_SETTLED.position_m[1], 0], start_tick: 2, age_s,
    end_tick: CLEAR_TICK, peak_mw, growth_s, soot_yield: 0.08 };
  // Wind from the east: the smoke drifts west over the approaching traffic.
  const wind = { speed_mps: wind_mps, to_rad: Math.PI };
  const PLUME_LENGTH_M = 60;
  const volumes = smokeVolumes(fire, wind, { step_ns: scenario.manifest.step_ns, until_tick: duration + 1, length_m: PLUME_LENGTH_M });
  // A faint clear-air ambient (20 km) enables the core's sight-distance speed adaptation inside the smoke.
  scenario.weather = { volumes, ambient: { visibility_m: 20000, wind_mps, wind_from_rad: 0 } };
  scenario.driver_visibility = { observers: [{ id: "next-driver", agent_id: "next", target_ids: ["wreck"],
    eye_offset_m: [0.3, 0, 1.2], range_m: 80, half_fov_rad: Math.PI / 3 }] };
  scenario.range_sensors.sensors[0].min_return_intensity = 0.05;
  const log = Array.from({ length: duration }, (_, index) => ({ target_tick: index + 1 }));
  log[0].arrivals = [demoArrival("wreck", "ground", 50), ...["ground", "next", "deck", "slope"].map(id => demoArrival(id, id))];
  log[1].physics = { disabled: [DEMO_SETTLED], contacts: [DEMO_CONTACT] };
  log[DEMO_CLEAR_TICK - 1].physics = { cleared: ["wreck"] };
  const world = new CorridorWorld();
  world.reset(scenario);
  const statuses = {}, lidar = { returns: 0, scans: 0 };
  for (const input of log) {
    const { observation } = world.step(input);
    for (const target of observation.driver_visibility?.[0]?.targets ?? []) statuses[target.status] = (statuses[target.status] ?? 0) + 1;
    for (const scan of observation.range_measurements ?? []) { lidar.scans++; lidar.returns += scan.points?.length ? 1 : 0; }
  }
  const stepS = scenario.manifest.step_ns / 1e9;
  // Densest smoke at a driver's eye height 10 m downwind of the wreck over the scenario.
  const eyeK = Math.max(0, ...Array.from({ length: duration }, (_, tick) =>
    extinctionAt(volumes, [fire.source_m[0] - 10, fire.source_m[1], 1.2], tick + 1)));
  const sidecar = [{ type: "physics_effects", effects: [{ kind: "vehicle_fire", id: fire.id, agent_id: "wreck", position_m: fire.source_m,
    start_ns: fire.start_tick * scenario.manifest.step_ns, end_ns: fire.end_tick * scenario.manifest.step_ns, peak_mw, growth_s, age_s,
    length_m: PLUME_LENGTH_M, wind: { speed_mps: wind_mps, to_rad: wind.to_rad }, heat_release_mw: Array.from({ length: Math.ceil(duration / 25) + 1 }, (_, k) => {
      const burning = (k * 25 - fire.start_tick) * stepS;
      const heat = burning < 0 || k * 25 >= fire.end_tick ? 0 : heatRelease(burning + age_s, { peak_mw, growth_s });
      return [k * 25, +heat.toFixed(3)];
    }) }] }];
  const peakK = Math.max(...volumes.map(volume => volume.optical_extinction_per_m));
  return { scenario, actions: log, sidecar, summary: { peak_mw, growth_s, wind_mps, volumes: volumes.length,
    peak_extinction_per_m: peakK, eye_height_extinction_10m_downwind_per_m: +eyeK.toFixed(4),
    sign_visibility_m_10m_downwind: eyeK > 0 ? +visibilityFromExtinction(eyeK).toFixed(2) : null,
    driver_target_statuses: statuses, lidar } };
}

export function buildCase(name, options) {
  if (name === "pedestrian") return pedestrianCase(options);
  if (name === "fire") return fireCase(options);
  throw new Error("Expected --case pedestrian|fire");
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { case: { type: "string", default: "pedestrian" }, front: { type: "string" },
      "speed-kmh": { type: "string" }, facing: { type: "string" }, "peak-mw": { type: "string" }, "wind-mps": { type: "string" },
      "growth-s": { type: "string" }, export: { type: "string" }, ...resultJsonOption } });
    const number = key => (values[key] === undefined ? undefined : Number(values[key]));
    const built = buildCase(values.case, { front: values.front, speed_kmh: number("speed-kmh"), facing: values.facing,
      peak_mw: number("peak-mw"), wind_mps: number("wind-mps"), growth_s: number("growth-s") });
    if (values.export === undefined) console.log(JSON.stringify(built.summary, null, 2));
    else {
      const manifest = await writeCorridorPackage(built.scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, built.actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      const sidecar = join(values.export, "physics-sidecar.jsonl");
      await writeFile(sidecar, built.sidecar.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log, sidecar, summary: built.summary }));
    }
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: () => built.summary,
      exclude: ["speed_kmh", "peak_mw", "wind_mps", "growth_s"], units: { sign_visibility_m_10m_downwind: "m", model: "count", exogenous: "count", total: "count" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
