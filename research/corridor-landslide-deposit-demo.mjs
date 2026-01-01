import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { addFallingObjectFeed } from "./corridor-falling-object-demo.mjs";
import { compileLandslideDeposit } from "./corridor-landslide-deposit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRoadIncidentScene } from "./corridor-road-incident-demo.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const variants = ["baseline", "thin", "deep"];
const installTick = 15;
const excavationTick = 150;
const cleanupTick = 230;
const fallingObjectRemoval = 120;
const affectedLane = "ground";
const geometry = { id: "slide", from_s_m: 52, to_s_m: 72, depth_gradient: 0.08, shoulder_setback_m: 0.55,
  obstruction_depth_m: 0.12, minimum_center_clearance_m: 2.4, restricted_speed_mps: 4 };

function addArrival(action, id, start_lane_id, end_lane_id, entry_front_s_m) {
  (action.arrivals ??= []).push({ id, type: "car", start_lane_id, end_lane_id, entry_front_s_m, entry_speed_mps: 8, desired_mps: 8 });
}

export function createLandslideDepositReplay(variant = "deep", { fallingObject = false, behaviourLegacy } = {}) {
  requireValid(variants.includes(variant), `Unknown landslide deposit variant: ${variant}`);
  const scenario = createRoadIncidentScene(false);
  scenario.manifest.scenario_id = `landslide-deposit-${variant}${fallingObject ? "-falling-object" : ""}`;
  if (behaviourLegacy !== undefined) scenario.manifest.closed_loop.behaviour_legacy = behaviourLegacy; // tests pin both flag sets (G27 1b)
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  for (const [index, tick] of [1, 48].entries()) {
    addArrival(actions[tick - 1], `ground-${index}`, affectedLane, affectedLane, CAR_LENGTH_M);
    addArrival(actions[tick - 1], `deck-${index}`, "ramp", "exit", CAR_LENGTH_M);
  }
  addArrival(actions[0], "downstream", affectedLane, affectedLane, 104.5);

  const stages = [];
  const fallen = fallingObject ? addFallingObjectFeed(actions, scenario.manifest.step_ns, fallingObjectRemoval) : undefined;
  const replay = { scenario, actions, stages, ...(fallen && { fallen }) };
  if (variant === "baseline") return replay;
  const lane = scenario.map.lanes.find(row => row.id === affectedLane);
  const thin = compileLandslideDeposit(lane, { ...geometry, volume_m3: 5, grip_scale: 0.35 });
  const deep = variant === "deep" && compileLandslideDeposit(lane, { ...geometry, volume_m3: 16.2, grip_scale: 0.20 });
  stages.push({ tick: installTick, deposit: deep || thin });
  if (deep) stages.push({ tick: excavationTick, deposit: thin });
  for (const { tick, deposit: { road_incident, surface_patch } } of stages) {
    Object.assign(actions[tick - 1].physics ??= {}, { road_incidents: [road_incident], surface_patches: [surface_patch] });
  }
  Object.assign(actions[cleanupTick - 1].physics ??= {}, {
    cleared_road_incidents: [thin.road_incident.id], cleared_surface_patches: [thin.surface_patch.id],
  });
  return replay;
}

function run(variant, options) {
  const { scenario, actions, stages, fallen } = createLandslideDepositReplay(variant, options);
  const world = new CorridorWorld();
  world.reset(scenario);
  const audit = createCorridorFootprintAudit({ includeSameSection: true, sweptActor: () => true });
  const summary = { stages, exits: {}, first_hold_tick: null, first_entry_tick: null,
    restricted_passages: 0, restricted_peak_mps: null, incident_events: [], patch_events: [] };
  const falling_object = fallen && { contact_tick: null, first_block_tick: null, settled_tick: null, removed_tick: null,
    first_wait_tick: null, first_post_removal_acceleration: null, blocked_lanes: [] };
  const blocked = new Set();
  const restrictedVehicles = new Set();
  let requested = 0;
  for (const action of actions) {
    const { boundary, observation, events, applied_actions } = world.step(action);
    const { agents, pending, tick } = observation;
    const object = fallen && observation.physics_objects?.find(row => row.id === fallen.id);
    audit.step(object ? [...agents, { ...object, lane_id: `object:${object.id}` }] : agents);
    requested += boundary.requested.length;
    for (const { id, tick: exit } of boundary.exited) summary.exits[id] = exit;
    requireValid(requested === Object.values(pending).reduce((sum, count) => sum + count, 0) + agents.length + Object.keys(summary.exits).length,
      `Landslide replay did not conserve demand at tick ${tick}`);

    const restricted = observation.road_incidents?.[0]?.effect === "restricted";
    for (const actor of agents.filter(row => row.id.startsWith("ground-"))) {
      const front = actor.s_m + actor.length_m / 2;
      const rear = actor.s_m - actor.length_m / 2;
      if (actor.wait_reason === "road_incident") summary.first_hold_tick ??= tick;
      if (front > geometry.from_s_m + 1e-8) summary.first_entry_tick ??= tick;
      if (restricted && front > geometry.from_s_m + 1e-8 && rear < geometry.to_s_m - 1e-8) {
        restrictedVehicles.add(actor.id);
        summary.restricted_peak_mps = Math.max(summary.restricted_peak_mps ?? 0, Math.hypot(...actor.velocity_mps));
      }
    }
    for (const event of events) {
      if (event.type === "road_incident_applied") summary.incident_events.push([tick, event.effect]);
      if (event.type === "road_incident_cleared") summary.incident_events.push([tick, "cleared"]);
      if (event.type === "surface_patch_applied") summary.patch_events.push([tick, event.updated ? "updated" : "applied"]);
      if (event.type === "surface_patch_cleared") summary.patch_events.push([tick, "cleared"]);
      if (fallen && event.type === "contact" && event.agent_ids.includes(fallen.id)) falling_object.contact_tick = tick;
      if (fallen && event.type === "physics_object_cleared" && event.object_id === fallen.id) falling_object.removed_tick = tick;
    }
    if (falling_object) {
      if (object?.blocked_lane_ids.includes(affectedLane)) falling_object.first_block_tick ??= tick;
      if (object?.physics_state === "settled") falling_object.settled_tick ??= tick;
      for (const lane of object?.blocked_lane_ids ?? []) blocked.add(lane);
      if (agents.some(row => row.wait_reason === "road_object")) falling_object.first_wait_tick ??= tick;
      const acceleration = applied_actions["ground-0"]?.acceleration_mps2;
      if (falling_object.removed_tick !== null && acceleration > 1e-8) {
        falling_object.first_post_removal_acceleration ??= { tick, mps2: acceleration };
      }
    }
  }
  requireValid(requested === Object.keys(summary.exits).length, "All landslide replay trips must exit by the configured duration");
  if (falling_object) falling_object.blocked_lanes = [...blocked].sort();
  return { ...summary, restricted_passages: restrictedVehicles.size, audit: audit.result(), ...(falling_object && { falling_object }) };
}

export function compareLandslideDeposits(options = {}) {
  return { step_ns: createRoadIncidentScene(false).manifest.step_ns, install_tick: installTick, excavation_tick: excavationTick, cleanup_tick: cleanupTick,
    ...Object.fromEntries(variants.map(variant => [variant, run(variant, options)])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, variant: { type: "string" }, "falling-object": { type: "boolean" } } });
    const options = { fallingObject: values["falling-object"] };
    requireValid(values.export !== undefined || values.variant === undefined, "--variant requires --export");
    if (values.export === undefined) console.log(JSON.stringify(report = compareLandslideDeposits(options), null, 2));
    else {
      const { scenario, actions } = createLandslideDepositReplay(values.variant, options);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(action => JSON.stringify(action)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareLandslideDeposits(options), values.variant ?? "deep")),
      // incident_events / patch_events hold [tick, label] pairs; the number is the tick.
      units: { incident_events: "tick", patch_events: "tick" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
