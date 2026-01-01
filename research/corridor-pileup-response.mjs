import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { DEMO_CLEAR_TICK, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createPileupReplay } from "./corridor-pileup-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const conditions = ["clear-access", "blocked-access"];
const counts = [2, 5, 7];
const shoulderY = -3.5;
const yardY = -9;
const towingTicks = 55;
const crewAccessTicks = 20;
const obstructionTicks = 143;
const parkingSpeed = 0.01;
const brakeThreshold = 0.1;
const hardBrakeThreshold = 3;
const convoy = ["follower", "second-follower"];
const incidentId = "pileup-scene";

function responseArrival(id, role, front, type = "car") {
  return { ...demoArrival(id, "response-shoulder", front), type, response_role: role, response_to: incidentId };
}

function towPoses(frame, origins, progress, dt, attachTick) {
  return [...origins].map(([id, origin], index) => {
    const before = frame.agents.find(row => row.id === id);
    const position_m = [origin[0] + 8 * progress, origin[1] + (yardY - origin[1]) * progress, origin[2]];
    return { agent_id: id, position_m, yaw_rad: 0,
      velocity_mps: position_m.map((value, axis) => (value - before.position_m[axis]) / dt),
      ...(attachTick && (index === 0 ? { tow_vehicle_id: "tow" } : { damage: { disabled: false } })) };
  });
}

function overlapOutsidePileup(agents, wrecks) {
  const bodies = agents.map(row => ({ shape: footprint(row), z: row.position_m[2], top: row.position_m[2] + row.height_m,
    primary: wrecks.has(row.id) }));
  return bodies.some((a, index) => bodies.slice(index + 1).some(b => !(a.primary && b.primary) &&
    a.z < b.top && b.z < a.top && footprintsOverlap(a.shape, b.shape)));
}

export function createPileupResponseReplay(vehicles, condition) {
  requireValid(conditions.includes(condition), `Expected ${conditions.join(" or ")}`);
  const { scenario, actions, actors, settled_tick } = createPileupReplay(vehicles, { wheelTelemetry: true });
  scenario.manifest.scenario_id = `pileup-response-${vehicles}-${condition}`;
  scenario.manifest.source = { dataset: "synthetic", recording_id: scenario.manifest.scenario_id };
  delete scenario.range_sensors;
  const wrecks = new Set(actors.map(row => row.id));
  const tail = actors.at(-1);
  const sceneX = tail.final_position_m[0];
  scenario.map.lanes.push({ id: "response-shoulder", centerline_m: [[0, shoulderY, 0], [180, shoulderY, 0]],
    successors: [], width_m: 3.2, allowed_types: ["car", "heavy_vehicle"] });
  scenario.emergency_response = { auditory_range_m: 40, visual_range_m: 30 };
  const originalClearance = actions[DEMO_CLEAR_TICK - 1];
  const detachedParts = originalClearance.physics.cleared_objects ?? [];
  delete originalClearance.physics;
  const start = actions.find(row => row.physics?.contacts?.length);
  const dispatch = actions[start.target_tick];
  const blockageId = "access-obstruction";
  dispatch.arrivals = [...(dispatch.arrivals ?? []), responseArrival("ambulance", "ambulance", sceneX - 55)];
  dispatch.emergency_signals = [{ agent_id: "ambulance", active: true, lights: true, siren: true }];
  dispatch.physics = { ...dispatch.physics, road_incidents: [{ id: incidentId, kind: "obstruction", effect: "reported", lane_ids: ["ground"] }] };
  const towDispatch = actions[dispatch.target_tick + 19];
  towDispatch.arrivals = [...(towDispatch.arrivals ?? []), responseArrival("tow", "tow_truck", sceneX - 75, "heavy_vehicle")];
  if (condition === "blocked-access") {
    dispatch.physics = { ...dispatch.physics, objects: [...(dispatch.physics?.objects ?? []), { id: blockageId, kind: "obstruction",
      position_m: [sceneX - 24, shoulderY, 0], yaw_rad: 0, length_m: 2, width_m: 2.5, height_m: 1, physics_state: "settled" }] };
    const repair = actions[dispatch.target_tick + obstructionTicks - 1];
    repair.physics = { ...repair.physics, cleared_objects: [...(repair.physics?.cleared_objects ?? []), blockageId] };
  }
  Object.assign(actions[vehicles].arrivals[0], { desired_mps: 12, entry_speed_mps: 12 });
  const follow = actions[vehicles + 18];
  follow.arrivals = [...(follow.arrivals ?? []), { ...demoArrival(convoy[1], "ground"), desired_mps: 12, entry_speed_mps: 12 }];

  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeSameSection: true, sweptActor: row => !wrecks.has(row.id) });
  const exits = {}, removed = [], first_contacts = [];
  const braking = Object.fromEntries(convoy.map(id => [id, { first_brake_tick: null, first_hard_brake_tick: null,
    peak_deceleration_mps2: 0, stopped_ticks: 0 }]));
  const participants = new Set([actors[0].id]);
  const step = scenario.manifest.step_ns / 1e9;
  let frame = world.reset(scenario), ambulance_scene_tick = null, tow_attach_tick = null, main_reopen_tick = null;
  let non_pileup_overlapping_frames = 0, requested = 0, origins;
  let towBraking = false;
  for (const input of actions) {
    const tick = input.target_tick;
    const tow = frame.agents.find(row => row.id === "tow");
    if (tow && tow_attach_tick === null) {
      towBraking ||= tow.position_m[0] >= sceneX + 3;
      if (towBraking && Math.hypot(...tow.velocity_mps) <= parkingSpeed && ambulance_scene_tick !== null &&
        tick >= ambulance_scene_tick + crewAccessTicks && tick > settled_tick) {
        tow_attach_tick = tick;
        origins = new Map([tail.id, tow.id].map(id => [id, frame.agents.find(row => row.id === id).position_m]));
      } else if (towBraking) input.speed_caps = [{ agent_id: tow.id, max_speed_mps: 0 }];
    }
    if (tow_attach_tick !== null) {
      const elapsed = tick - tow_attach_tick;
      if (elapsed <= towingTicks) {
        // Assumed site manoeuvre translated at a smooth start and stop, with both vehicle footprints retained.
        const t = elapsed / towingTicks;
        input.physics = { ...input.physics, moving: towPoses(frame, origins, t * t * (3 - 2 * t), step, elapsed === 0) };
      } else if (elapsed === towingTicks + 1) {
        input.physics = { ...input.physics, cleared: [...wrecks, "tow"], cleared_road_incidents: [incidentId],
          ...(detachedParts.length && { cleared_objects: detachedParts }) };
      }
    }
    const { observation, events, boundary, applied_actions } = world.step(input);
    frame = observation;
    const movingActors = [...frame.agents, ...(frame.physics_objects ?? [])];
    audit.step(movingActors.map(row => row.lane_id ? row : { ...row, lane_id: `instance:${row.id}` }));
    non_pileup_overlapping_frames += Number(overlapOutsidePileup(movingActors, wrecks));
    const ambulance = frame.agents.find(row => row.id === "ambulance");
    if (ambulance?.position_m[0] >= sceneX) ambulance_scene_tick ??= tick;
    const groundObstructed = movingActors.some(row => row.blocked_lane_ids?.includes("ground")) ||
      events.some(row => row.swept_blocked_lane_ids?.includes("ground"));
    if (tick > settled_tick && !groundObstructed) {
      main_reopen_tick ??= tick;
    }
    for (const { id } of boundary.removed ?? []) removed.push(id);
    for (const { id, tick: exit } of boundary.exited) exits[id] = exit;
    requested += boundary.requested.length;
    const pending = Object.values(frame.pending).reduce((sum, total) => sum + total, 0);
    requireValid(requested === pending + frame.agents.length + removed.length + Object.keys(exits).length,
      `Pileup response demand did not balance at tick ${tick}`);
    for (const row of events) {
      if (row.type !== "contact" || row.agent_ids.every(id => participants.has(id))) continue;
      first_contacts.push({ tick: row.tick, agent_ids: row.agent_ids, contact_time_ns: row.contact_time_ns });
      for (const id of row.agent_ids) participants.add(id);
    }
    for (const id of convoy) {
      const applied = applied_actions[id];
      if (!applied || tick < start.target_tick) continue;
      const metric = braking[id], deceleration = -applied.acceleration_mps2;
      if (deceleration >= brakeThreshold) metric.first_brake_tick ??= tick;
      if (deceleration >= hardBrakeThreshold) metric.first_hard_brake_tick ??= tick;
      metric.peak_deceleration_mps2 = Math.max(deceleration, metric.peak_deceleration_mps2);
      if (applied.speed_mps <= parkingSpeed && main_reopen_tick === null) metric.stopped_ticks++;
    }
  }
  requireValid(ambulance_scene_tick !== null && tow_attach_tick !== null && main_reopen_tick !== null &&
    requested === removed.length + Object.keys(exits).length && removed.length === vehicles + 1,
    `The pileup response was incomplete for ${vehicles} vehicles with ${condition}`);
  const demand_sha256 = createHash("sha256").update(JSON.stringify(actions.filter(row => row.arrivals).map(row => [row.target_tick, row.arrivals]))).digest("hex");
  return { scenario, actions, result: { vehicles, condition, demand_sha256, requested, first_contacts, first_contact_tick: start.target_tick,
    settled_tick, ambulance_scene_tick, tow_attach_tick, main_reopen_tick, braking, exits, removed, non_pileup_overlapping_frames,
    non_pileup_swept: audit.result().swept_actors } };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, vehicles: { type: "string" }, condition: { type: "string" }, export: { type: "string" } } });
    const selected = values.vehicles === undefined ? counts : [Number(values.vehicles)];
    const selectedConditions = values.condition === undefined ? conditions : [values.condition];
    if (values.export === undefined) console.log(JSON.stringify(report = selected.flatMap(vehicles => selectedConditions.map(condition =>
      createPileupResponseReplay(vehicles, condition).result)), null, 2));
    else {
      requireValid(selected.length === 1, "Choose --vehicles 2, 5 or 7 when exporting");
      const { scenario, actions } = createPileupResponseReplay(selected[0], values.condition ?? "blocked-access");
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(createPileupResponseReplay(selected[0], values.condition ?? "blocked-access"), "result")), exclude: ["vehicles"] });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
