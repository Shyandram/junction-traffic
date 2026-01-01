import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createPileupResponseReplay } from "./corridor-pileup-response.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const counts = [2, 5, 7];
const conditions = ["protected", "crew-exposed", "tow-exposed"];
const workLane = "work-zone-lane";
const workLaneY = -9.5;
const stagingY = workLaneY - 3.2;
const crewTravelTicks = 18;
const crewWorkTicks = 20;
const probeIds = ["crew-probe", "tow-probe"];
const probeSpeed = 12;
const hardBrakeThreshold = 3;

function addProbe(action, id, front) {
  action.arrivals = [...(action.arrivals ?? []), { ...demoArrival(id, workLane, front), desired_mps: probeSpeed,
    entry_speed_mps: probeSpeed }];
}

function crewPose(from, destinationY, elapsed, dt) {
  const progress = Math.min(elapsed, crewTravelTicks, 2 * crewTravelTicks + crewWorkTicks - elapsed) / crewTravelTicks;
  const [x, y, z] = from;
  const position_m = [x, stagingY + (destinationY - stagingY) * progress, z];
  const velocity = (position_m[1] - y) / dt;
  return { agent_id: "crew", position_m, yaw_rad: velocity < 0 ? -Math.PI / 2 : Math.PI / 2,
    velocity_mps: [0, velocity, 0], physics_state: velocity === 0 && elapsed > 0 ? "settled" : "moving" };
}

function towRoute(actions, attachTick, removalTick, endpointY, dt) {
  let previous = new Map(actions[attachTick - 1].physics.moving.map(row => [row.agent_id, row.position_m]));
  const origins = previous;
  for (const input of actions.slice(attachTick, removalTick - 1)) {
    const elapsed = (input.target_tick - attachTick) / (removalTick - attachTick - 1);
    const progress = elapsed * elapsed * (3 - 2 * elapsed);
    input.physics.moving = input.physics.moving.map(row => {
      const [x, , z] = row.position_m;
      const originY = origins.get(row.agent_id)[1];
      const position_m = [x, originY + (endpointY - originY) * progress, z];
      const velocity_mps = position_m.map((value, axis) => (value - previous.get(row.agent_id)[axis]) / dt);
      return { ...row, position_m, velocity_mps };
    });
    previous = new Map(input.physics.moving.map(row => [row.agent_id, row.position_m]));
  }
}

function recordOccupancy(record, ids, { observation, events }) {
  const occupying = row => row.blocked_lane_ids?.includes(workLane);
  const onLane = new Set(observation.agents.filter(row => ids.has(row.id) && occupying(row)).map(row => row.id));
  for (const row of events) if (ids.has(row.agent_id) && row.swept_blocked_lane_ids?.includes(workLane)) onLane.add(row.agent_id);
  if (!onLane.size) return;
  const tick = observation.tick;
  const occupancy = record.occupancy ??= { first_tick: tick, last_tick: tick, ticks: 0, actor_ids: [] };
  occupancy.last_tick = tick;
  occupancy.ticks++;
  occupancy.actor_ids = [...new Set([...occupancy.actor_ids, ...onLane])].sort();
}

function createResponseExposureReplay(vehicles, condition, base = createPileupResponseReplay(vehicles, "clear-access")) {
  requireValid(conditions.includes(condition), `Expected ${conditions.join(", ")}`);
  const { scenario, actions } = structuredClone(base);
  const source = base.result;
  scenario.manifest.scenario_id = `response-exposure-${vehicles}-${condition}`;
  scenario.manifest.source = { dataset: "synthetic", recording_id: scenario.manifest.scenario_id };
  const dt = scenario.manifest.step_ns / 1e9;
  const attachmentTick = source.tow_attach_tick;
  const removalTick = actions.find(row => row.physics?.cleared?.includes("tow")).target_tick;
  const loadId = `car-${vehicles - 1}`;
  const sceneX = actions[attachmentTick - 1].physics.moving.find(row => row.agent_id === loadId).position_m[0];
  const laneStart = sceneX - 61;
  const crewX = sceneX - 20;
  const crewStart = source.ambulance_scene_tick;
  const crewClear = crewStart + 2 * crewTravelTicks + crewWorkTicks + 2;
  scenario.map.lanes.push({ id: workLane, centerline_m: [[laneStart, workLaneY, 0], [sceneX + 34, workLaneY, 0]],
    width_m: 3.2, successors: [], allowed_types: ["car"] });
  scenario.map.crosswalks = [{ id: "crew-staging", path_m: [[crewX, stagingY, 0], [crewX + 3, stagingY, 0]], conflict_movement_ids: [] }];
  scenario.pedestrians = [{ id: "crew", tick: crewStart, crosswalk_id: "crew-staging", speed_mps: 1.5 }];
  addProbe(actions[crewStart + 1], probeIds[0], crewX - 35 - laneStart);
  addProbe(actions[attachmentTick + 3], probeIds[1], sceneX - 45 - laneStart);
  towRoute(actions, attachmentTick, removalTick, condition === "tow-exposed" ? workLaneY - 5 : -6.5, dt);

  const world = new CorridorWorld();
  const audited = new Set(["crew", "tow", ...probeIds]);
  const crewIds = new Set(["crew"]), towIds = new Set(["tow", loadId]);
  const audit = createCorridorFootprintAudit({ sweptActor: row => audited.has(row.id), captureWitnesses: true });
  const wrecks = new Set(Array.from({ length: vehicles }, (_, index) => `car-${index}`));
  const participants = new Set(["car-0"]);
  const primary_contacts = [], secondary_contacts = [], removed = [], exits = {};
  const crew = { occupancy: null, takeover_tick: null, clear_tick: null, completed: 0 }, tow = { occupancy: null, clear_tick: null };
  const braking = Object.fromEntries(probeIds.map(id => [id, { first_hard_brake_tick: null, last_hard_brake_tick: null, hard_brake_ticks: 0,
    peak_deceleration_mps2: 0, minimum_speed_mps: probeSpeed, stopped_ticks: 0, safety_brake_ticks: 0 }]));
  let frame = world.reset(scenario), requested = 0, crewRequested = 0, tow_attachment;
  for (const input of actions) {
    const tick = input.target_tick;
    if (tick > crewStart && tick < crewClear) {
      const member = frame.agents.find(row => row.id === "crew");
      requireValid(member, `Crew member was missing at tick ${tick}`);
      const targetY = workLaneY - (condition === "crew-exposed" ? 0.6 : 2.35);
      input.physics = { ...input.physics, pedestrians: [crewPose(member.position_m, targetY, tick - crewStart - 1, dt)] };
    } else if (tick === crewClear) input.physics = { ...input.physics, cleared_pedestrians: ["crew"] };
    const result = world.step(input);
    const { observation, events, applied_actions, boundary } = result;
    frame = observation;
    audit.step([...frame.agents, ...(frame.physics_objects ?? [])].map(row => row.lane_id ? row : { ...row, lane_id: `instance:${row.id}` }));
    recordOccupancy(crew, crewIds, result);
    if (tick >= attachmentTick) recordOccupancy(tow, towIds, result);
    for (const { id, tick: exitTick } of boundary.exited) exits[id] = exitTick;
    for (const { id } of boundary.removed ?? []) removed.push(id);
    requested += boundary.requested.length;
    const pendingVehicles = Object.entries(frame.pending).filter(([type]) => type !== "pedestrian").reduce((sum, [, count]) => sum + count, 0);
    const vehicleCount = frame.agents.filter(row => row.type !== "pedestrian").length;
    requireValid(requested === pendingVehicles + vehicleCount + removed.length + Object.keys(exits).length,
      `Response exposure demand did not balance at tick ${tick}`);

    for (const event of events) {
      if (event.agent_id === "crew") {
        if (event.type === "pedestrian_requested") crewRequested++;
        if (event.type === "pedestrian_physics_motion" && event.takeover) crew.takeover_tick = tick;
        if (event.type === "pedestrian_physics_cleared") { crew.clear_tick = tick; crew.completed++; }
      }
      if (event.type === "vehicle_tow_attached") tow_attachment = { tick, load_id: event.agent_id, tow_vehicle_id: event.tow_vehicle_id };
      if (event.type === "vehicle_tow_released") tow.clear_tick = tick;
      if (isCannotStopEvent(event) && Object.hasOwn(braking, event.agent_id)) braking[event.agent_id].safety_brake_ticks++;
      if (event.type !== "contact") continue;
      const contact = { tick, agent_ids: event.agent_ids, contact_time_ns: event.contact_time_ns };
      if (!event.agent_ids.every(id => wrecks.has(id))) secondary_contacts.push(contact);
      else if (!event.agent_ids.every(id => participants.has(id))) {
        primary_contacts.push(contact);
        for (const id of event.agent_ids) participants.add(id);
      }
    }
    const pedestrianCount = frame.agents.length - vehicleCount;
    requireValid(crewRequested === (frame.pending.pedestrian ?? 0) + pedestrianCount + crew.completed,
      `Response exposure crew demand did not balance at tick ${tick}`);
    for (const id of probeIds) {
      const applied = applied_actions[id];
      if (!applied) continue;
      const data = braking[id], deceleration = -applied.acceleration_mps2;
      data.minimum_speed_mps = Math.min(data.minimum_speed_mps, applied.speed_mps);
      data.peak_deceleration_mps2 = Math.max(data.peak_deceleration_mps2, deceleration);
      if (deceleration >= hardBrakeThreshold - 1e-8) {
        data.first_hard_brake_tick ??= tick;
        data.last_hard_brake_tick = tick;
        data.hard_brake_ticks++;
      }
      if (applied.speed_mps <= 0.01) data.stopped_ticks++;
    }
  }
  requireValid(tow_attachment?.tick === attachmentTick && tow.clear_tick === removalTick && crew.completed === 1 &&
    requested === removed.length + Object.keys(exits).length && probeIds.every(id => exits[id] !== undefined),
    `The response exposure case did not recover for ${vehicles} vehicles with ${condition}`);
  const demand_sha256 = createHash("sha256").update(JSON.stringify([scenario.pedestrians,
    actions.filter(row => row.arrivals).map(row => [row.target_tick, row.arrivals])])).digest("hex");
  return { scenario, actions, result: { demand_sha256, requested, primary_contacts, secondary_contacts, tow_attachment, crew, tow, braking,
    exits, removed, response_sweeps: audit.result().swept_actors } };
}

export function compareResponseExposure(vehicles) {
  const base = createPileupResponseReplay(vehicles, "clear-access");
  return { vehicles, step_ns: base.scenario.manifest.step_ns, hard_brake_threshold_mps2: hardBrakeThreshold,
    ...Object.fromEntries(conditions.map(condition => [condition, createResponseExposureReplay(vehicles, condition, base).result])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, vehicles: { type: "string" }, condition: { type: "string" }, export: { type: "string" } } });
    const selected = values.vehicles === undefined ? counts : [Number(values.vehicles)];
    if (values.export === undefined) {
      requireValid(values.condition === undefined, "Use --condition with --export");
      console.log(JSON.stringify(report = selected.map(compareResponseExposure), null, 2));
    } else {
      requireValid(selected.length === 1 && values.condition !== undefined, "Choose --vehicles 2, 5 or 7 and --condition when exporting");
      const { scenario, actions } = createResponseExposureReplay(selected[0], values.condition);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareResponseExposure(selected[0]), values.condition)), exclude: ["vehicles"] });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
