import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { DEMO_CLEAR_TICK, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createPileupReplay } from "./corridor-pileup-demo.mjs";
import { comparePlanarSweeps, compilePlanarSweep, footprintsOverlap } from "./planar-footprints.mjs";
import { roadsideBody } from "./corridor-roadside-stops.mjs";
import { createTowManeuver } from "./corridor-tow-dynamics.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { corridorPhysicsMass } from "./corridor-physics-body.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const counts = [2, 5, 7];
const grips = { dry: 0.65, "low-grip": 0.12 };
const roadLength = 220;
const crewSeparationTicks = 190;
const truck = { length_m: 7, width_m: 2.35, height_m: 3, mass_kg: 6500 };
const towRearOffset = truck.length_m / 2;
const plannedHitchGap = 2.6;
// The towed load is the corridor car: its half length and the physics car preset's mass (were the legacy 2.25 m and 1500 kg).
export const NOMINAL_CAR_HALF_LENGTH_M = corridorVehicleFootprint("car").length_m / 2;
const nominalCarHalfLength = NOMINAL_CAR_HALF_LENGTH_M;
export const TOW_LIMITS = Object.freeze({ radius_m: 28, turn_rad: -1, tow_rear_offset_m: towRearOffset, tow_mass_kg: truck.mass_kg, load_mass_kg: corridorPhysicsMass("car"),
  braked_mass_fraction: 0.6, tow_rolling_coefficient: 0.012, load_rolling_coefficient: 0.03, max_speed_mps: 3.2,
  max_drive_force_n: 9000, max_brake_force_n: 6800 });
const limits = TOW_LIMITS;

function sceneFor({ scenario, actions, actors, settled_tick }, condition) {
  scenario.manifest.scenario_id = `tow-dynamics-${actors.length}-${condition}`;
  scenario.manifest.source = { dataset: "synthetic", recording_id: scenario.manifest.scenario_id };
  delete scenario.range_sensors;
  scenario.map.lanes = scenario.map.lanes.filter(row => row.id !== "slope").map(row => ({
    ...row, centerline_m: [row.centerline_m[0], [roadLength, ...row.centerline_m[1].slice(1)]],
    ...(row.id === "ground" && { allowed_types: ["car", "heavy_vehicle"] }),
  }));
  scenario.map.lanes.push({ id: "recovery-shoulder", centerline_m: [[0, -3.5, 0], [roadLength, -3.5, 0]],
    successors: [], width_m: 3.2, allowed_types: ["car", "heavy_vehicle"] });
  const oldClearance = actions[DEMO_CLEAR_TICK - 1];
  const parts = oldClearance.physics.cleared_objects;
  if (parts?.length) oldClearance.physics = { cleared_objects: parts };
  else delete oldClearance.physics;

  const stages = actors.map((actor, index) => ({ load_id: actor.id, tow_id: `tow-${index}`,
    dispatch_tick: settled_tick + 20 + index * crewSeparationTicks, attach_tick: settled_tick + 21 + index * crewSeparationTicks,
    entry_front_s_m: actor.final_position_m[0] + nominalCarHalfLength + plannedHitchGap + truck.length_m,
    main_clear_tick: null, road_clear_tick: null, last_road_sweep_tick: null, clear_tick: null, stop_tick: null,
    all_lanes: new Set(), max_hitch_error_m: 0, inherited_envelope_contact_intervals: 0 }));
  scenario.manifest.duration_ticks = stages.at(-1).dispatch_tick + crewSeparationTicks + 300;
  while (actions.length < scenario.manifest.duration_ticks) actions.push({ target_tick: actions.length + 1 });
  for (const phase of stages) {
    const action = actions[phase.dispatch_tick - 1];
    const { length_m, width_m, height_m } = truck;
    (action.arrivals ??= []).push({ ...demoArrival(phase.tow_id, "ground", phase.entry_front_s_m), type: "heavy_vehicle",
      length_m, width_m, height_m, entry_speed_mps: 0, desired_mps: 0.01, response_role: "tow_truck", response_to: phase.load_id });
  }
  return { scenario, actions, stages };
}

function beginManeuver(phase, observation, grip) {
  const tow = observation.agents.find(actor => actor.id === phase.tow_id);
  const load = observation.agents.find(actor => actor.id === phase.load_id);
  requireValid(tow && load?.physics_state === "settled" && Math.hypot(...tow.velocity_mps) <= 0.01 + 1e-9 &&
    [tow, load].every(actor => Math.abs(actor.yaw_rad) < 1e-8) &&
    [1, 2].every(axis => Math.abs(tow.position_m[axis] - load.position_m[axis]) < 1e-8),
  `Recovery pair ${phase.load_id} and ${phase.tow_id} could not couple at the staging point`);
  const hitch_origin_m = [tow.position_m[0] - towRearOffset, ...tow.position_m.slice(1)];
  phase.loadHitch = hitch_origin_m[0] - load.position_m[0];
  phase.loadTilt = { pitch_rad: load.pitch_rad ?? 0, roll_rad: load.roll_rad ?? 0 };
  requireValid(phase.loadHitch > load.length_m / 2, "The drawbar must connect in front of the load");
  return createTowManeuver({ ...limits, hitch_origin_m, grip, load_hitch_offset_m: phase.loadHitch });
}

function auditPose(actor) {
  const { body, base, top } = roadsideBody(actor);
  return { ...actor, position_m: [body.x, body.y, base], height_m: top - base,
    length_m: 2 * body.halfLength, width_m: 2 * body.halfWidth, lane_id: actor.lane_id ?? `instance:${actor.id}` };
}

function checkSeparation(phase, previous, observation, wrecks) {
  const priorLoad = previous.agents.find(actor => actor.id === phase.load_id);
  const currentLoad = observation.agents.find(actor => actor.id === phase.load_id);
  const loadSweep = compilePlanarSweep(auditPose(priorLoad), auditPose(currentLoad));
  const loadBefore = roadsideBody(priorLoad), loadAfter = roadsideBody(currentLoad);
  const extentX = body => body.halfLength * Math.abs(body.ux) + body.halfWidth * Math.abs(body.uy);
  const rearX = body => body.x - extentX(body);
  let inherited = false;
  for (const actor of previous.agents) {
    if (actor.id === phase.load_id || !wrecks.has(actor.id)) continue;
    const { body, base, top } = roadsideBody(actor);
    const pose = auditPose(actor);
    const test = comparePlanarSweeps(loadSweep, compilePlanarSweep(pose, pose));
    if (test.status === "clear") continue;
    const alreadyTouching = body.x < loadBefore.body.x && base < loadBefore.top && top > loadBefore.base &&
      footprintsOverlap(body, loadBefore.body);
    requireValid(test.status === "overlap" && alreadyTouching && rearX(loadAfter.body) >= rearX(loadBefore.body) - 1e-8,
      `Tow ${phase.tow_id} introduces an unresolved sweep against ${actor.id}`);
    inherited = true;
  }
  if (inherited) phase.inherited_envelope_contact_intervals++;
}

function recordMotion(phase, sample, { observation, events }) {
  const { load_id, tow_id } = phase;
  const load = observation.agents.find(actor => actor.id === load_id);
  const tow = observation.agents.find(actor => actor.id === tow_id);
  const motionRows = events.filter(row => row.type === "vehicle_physics_motion" && [load_id, tow_id].includes(row.agent_id));
  requireValid(tow && load?.tow_vehicle_id === tow_id && motionRows.length === 2 &&
    motionRows.every(row => Array.isArray(row.swept_blocked_lane_ids)), "The moving recovery pair must retain both swept footprints");
  const swept = motionRows.flatMap(row => row.swept_blocked_lane_ids);
  const occupied = new Set([...swept, ...load.blocked_lane_ids, ...tow.blocked_lane_ids]);
  for (const laneId of occupied) phase.all_lanes.add(laneId);
  const tick = observation.tick;
  if (!occupied.has("ground")) phase.main_clear_tick ??= tick;
  if (swept.length > 0) phase.last_road_sweep_tick = tick;
  if (occupied.size === 0) phase.road_clear_tick ??= tick;
  if (sample.distance_m > 0 && sample.speed_mps === 0) phase.stop_tick ??= tick;
  const [x, y] = tow.position_m;
  const hx = x - towRearOffset * Math.cos(tow.yaw_rad), hy = y - towRearOffset * Math.sin(tow.yaw_rad);
  const loadDirection = [Math.cos(load.yaw_rad), Math.sin(load.yaw_rad)];
  const expectedHitch = loadDirection.map((direction, axis) => load.position_m[axis] + phase.loadHitch * direction);
  phase.max_hitch_error_m = Math.max(phase.max_hitch_error_m, Math.hypot(hx - expectedHitch[0], hy - expectedHitch[1]));
  return occupied.size === 0 && phase.stop_tick !== null;
}

export function createTowDynamicsReplay(vehicles, condition = "dry") {
  requireValid(Object.hasOwn(grips, condition), `Unknown tow dynamics condition: ${condition}`);
  const { scenario, actions, stages } = sceneFor(createPileupReplay(vehicles, { wheelTelemetry: true }), condition);
  const wrecks = new Set(stages.map(row => row.load_id));
  const audit = createCorridorFootprintAudit({ sweptActor: actor => !wrecks.has(actor.id), captureWitnesses: true });
  const dt = scenario.manifest.step_ns / 1e9;
  const world = new CorridorWorld();
  let observation = world.reset(scenario);
  let stageIndex = 0, motion, canClear = false, requested = 0, main_clear_tick = null;
  const exits = {}, removed = [], contacts = [];
  for (const action of actions) {
    const tick = action.target_tick;
    const phase = stages[stageIndex];
    if (phase?.attach_tick === tick) {
      motion = beginManeuver(phase, observation, grips[condition]);
      phase.duration_s = motion.duration_s;
      requireValid(motion.duration_s < (crewSeparationTicks - 3) * dt, "The recovery must reach the yard before the next crew's scheduled start");
    }
    let sample;
    if (motion && canClear) {
      action.physics = { ...action.physics, cleared: [phase.load_id, phase.tow_id] };
    } else if (motion) {
      const elapsed = (tick - phase.attach_tick) * dt;
      sample = motion.sample(elapsed);
      const attaching = tick === phase.attach_tick;
      action.physics = { ...action.physics, moving: [
        { ...sample.load, ...phase.loadTilt, agent_id: phase.load_id, ...(attaching && { tow_vehicle_id: phase.tow_id }) },
        { ...sample.tow, agent_id: phase.tow_id, ...(attaching && { damage: { disabled: false } }) },
      ] };
    }
    const previous = observation;
    const frame = world.step(action);
    ({ observation } = frame);
    audit.step([...observation.agents, ...(observation.physics_objects ?? [])].map(auditPose));
    const { events, boundary } = frame;
    for (const event of events) if (event.type === "contact") contacts.push(event);
    for (const { id, tick: exitTick } of boundary.exited) exits[id] = exitTick;
    for (const { id } of boundary.removed ?? []) removed.push(id);
    requested += boundary.requested.length;
    const pending = Object.values(observation.pending).reduce((sum, count) => sum + count, 0);
    requireValid(requested === pending + observation.agents.length + removed.length + Object.keys(exits).length,
      `Tow dynamics demand did not balance at tick ${tick}`);
    if (sample) {
      checkSeparation(phase, previous, observation, wrecks);
      canClear = recordMotion(phase, sample, frame);
    } else if (motion && canClear) {
      requireValid(events.some(event => event.type === "vehicle_tow_released" && event.agent_id === phase.load_id && event.reason === "cleared"),
        "Recovery did not release the original vehicle ID");
      phase.clear_tick = tick;
      stageIndex++;
      motion = undefined;
      canClear = false;
    }
    if (tick >= stages.at(-1).attach_tick && main_clear_tick === null &&
        ![...observation.agents, ...(observation.physics_objects ?? [])].some(actor => actor.blocked_lane_ids?.includes("ground")) &&
        !events.some(event => event.swept_blocked_lane_ids?.includes("ground"))) main_clear_tick = tick;
  }
  requireValid(stageIndex === stages.length && main_clear_tick !== null && requested === removed.length + Object.keys(exits).length,
    `The tow dynamics case did not clear every trip for ${vehicles} vehicles with ${condition}`);
  const demand_sha256 = createHash("sha256").update(JSON.stringify(actions.filter(row => row.arrivals).map(row => [row.target_tick, row.arrivals]))).digest("hex");
  const tows = stages.map(({ all_lanes, loadHitch, loadTilt, ...phase }) =>
    ({ ...phase, hitch_reference_m: loadHitch, blocked_lanes: [...all_lanes].sort() }));
  return { scenario, actions, result: { requested, demand_sha256, contacts, main_clear_tick, tows, removed, exits, sweep: audit.result().swept_actors } };
}

export function compareTowDynamics(vehicles) {
  return { vehicles, step_ns: 100_000_000,
    dry: createTowDynamicsReplay(vehicles, "dry").result, low_grip: createTowDynamicsReplay(vehicles, "low-grip").result };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, vehicles: { type: "string" }, condition: { type: "string" }, export: { type: "string" } } });
    const selected = values.vehicles === undefined ? counts : [Number(values.vehicles)];
    if (values.export === undefined) {
      requireValid(values.condition === undefined, "Use --condition with --export");
      console.log(JSON.stringify(report = selected.map(compareTowDynamics), null, 2));
    } else {
      requireValid(selected.length === 1, "Choose --vehicles 2, 5 or 7 when exporting");
      const { scenario, actions } = createTowDynamicsReplay(selected[0], values.condition);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareTowDynamics(selected[0]), { dry: "dry", "low-grip": "low_grip" }[values.condition ?? "dry"])), exclude: ["vehicles"] });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
