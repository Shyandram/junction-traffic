import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createFallingObject } from "../physics/falling-object.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRoadIncidentScene } from "./corridor-road-incident-demo.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const releaseTick = 20;
const clearTick = 155;
const objectId = "falling-debris";
const object = { id: objectId, mass_kg: 700, length_m: 2.1, width_m: 1.2, height_m: 1.4,
  position_m: [62, -4.15, 4], along_speed_mps: 3.5 };
const surface = { reference_m: [62, 0, 0.05], azimuth_rad: Math.PI / 2, grade: -0.12,
  static_friction: 1, kinetic_friction: 0.9 };

export function addFallingObjectFeed(actions, stepNs, removalTick = clearTick) {
  requireValid(Number.isSafeInteger(removalTick) && removalTick > releaseTick && removalTick <= actions.length,
    "Invalid falling object removal tick");
  const fall = createFallingObject(object, surface);
  const impact = fall.ground_impact;
  const contactNs = releaseTick * stepNs + Math.round(impact.time_s * 1e9);
  const contactTick = Math.ceil(contactNs / stepNs);
  requireValid(contactTick < removalTick, "Falling object removal precedes contact");
  for (let tick = releaseTick; tick < removalTick; tick++) {
    const sample = fall.sample((tick - releaseTick) * stepNs / 1e9);
    const physics = actions[tick - 1].physics ??= {};
    (physics.objects ??= []).push(sample);
    if (tick === contactTick) {
      requireValid(physics.contact_time_basis === undefined || physics.contact_time_basis === "target-step",
        "Falling object requires target-step contact timing");
      physics.contact_time_basis = "target-step";
      const { position_m, closing_speed_mps, normal_impulse_ns, dissipated_energy_j, incoming_velocity_mps } = impact;
      (physics.contacts ??= []).push({ kind: "object", agent_ids: [objectId, "ground-support"], contact_time_ns: contactNs, position_m,
        relative_speed_mps: Math.hypot(...incoming_velocity_mps), closing_speed_mps, normal_impulse_ns, dissipated_energy_j });
    }
    if (sample.physics_state === "settled") break;
  }
  ((actions[removalTick - 1].physics ??= {}).cleared_objects ??= []).push(objectId);
  return { id: objectId, impact, release_tick: releaseTick, removal_tick: removalTick };
}

export function createFallingObjectReplay(variant = "fall") {
  requireValid(["baseline", "fall"].includes(variant), `Unknown falling object variant: ${variant}`);
  const scenario = createRoadIncidentScene(false);
  scenario.manifest.scenario_id = `falling-object-${variant}`;
  scenario.manifest.duration_ticks = 400;
  const { step_ns, duration_ticks } = scenario.manifest;
  const actions = Array.from({ length: duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  for (const [index, tick] of [1, 45].entries()) {
    actions[tick - 1].arrivals = [["upper", "ramp", "exit"], ["ground", "ground", "ground"]].map(([prefix, start_lane_id, end_lane_id]) =>
      ({ id: `${prefix}-${index}`, type: "car", start_lane_id, end_lane_id, entry_front_s_m: CAR_LENGTH_M, entry_speed_mps: 7, desired_mps: 7 }));
  }
  if (variant === "baseline") return { scenario, actions, ground_impact: null };

  return { scenario, actions, ground_impact: addFallingObjectFeed(actions, step_ns).impact };
}

function measure(variant) {
  const { scenario, actions, ground_impact } = createFallingObjectReplay(variant);
  const world = new CorridorWorld();
  world.reset(scenario);
  const groundLane = scenario.map.lanes.find(({ id }) => id === "ground");
  const audit = createCorridorFootprintAudit({ includeSameSection: true, sweptActor: actor => actor.id === objectId });
  const summary = { ground_exits: {}, upper_exits: {}, ground_impact, contact: null, airborne_over_road_ticks: 0,
    first_block_tick: null, settle_tick: null, first_wait_tick: null, resume_tick: null };
  const blocked = new Set(), swept = new Set();
  let requested = 0, completed = 0, firstWaitingId;
  for (const action of actions) {
    const { observation, boundary, events, applied_actions } = world.step(action);
    const { tick, agents, pending } = observation;
    const [rock] = observation.physics_objects ?? [];
    audit.step(rock ? [...agents, { ...rock, lane_id: `object:${rock.id}` }] : agents);
    requested += boundary.requested.length;
    for (const { id, tick: exitTick } of boundary.exited) {
      const exits = id.startsWith("ground-") ? summary.ground_exits : summary.upper_exits;
      exits[id] = exitTick;
      completed++;
    }
    requireValid(requested === agents.length + pending.car + completed,
      `Falling object changed vehicle demand accounting at tick ${tick}`);
    if (rock) {
      if (rock.blocked_lane_ids.includes(groundLane.id)) summary.first_block_tick ??= tick;
      if (rock.physics_state === "settled") summary.settle_tick ??= tick;
      if (rock.blocked_lane_ids.length === 0 && tick < releaseTick + ground_impact.time_s * 1e9 / scenario.manifest.step_ns &&
          Math.abs(rock.position_m[1] - groundLane.centerline_m[0][1]) < (rock.width_m + groundLane.width_m) / 2) {
        summary.airborne_over_road_ticks++;
      }
      for (const lane of rock.blocked_lane_ids) blocked.add(lane);
    }
    for (const event of events) {
      if (event.type === "contact" && event.agent_ids.includes(objectId)) summary.contact = event;
      if (event.object_id === objectId) for (const lane of event.swept_blocked_lane_ids ?? []) swept.add(lane);
    }
    if (summary.first_wait_tick === null) {
      const waiting = agents.find(actor => actor.wait_reason === "road_object");
      if (waiting) {
        summary.first_wait_tick = tick;
        firstWaitingId = waiting.id;
      }
    }
    if (firstWaitingId && tick >= clearTick && applied_actions[firstWaitingId]?.speed_mps > 0) summary.resume_tick ??= tick;
  }
  requireValid(requested === completed, "Falling object experiment did not complete every trip");
  return { ...summary, blocked_lanes: [...blocked].sort(), swept_blocked_lanes: [...swept].sort(), audit: audit.result() };
}

export function compareFallingObject() {
  return { step_ns: createRoadIncidentScene(false).manifest.step_ns, release_tick: releaseTick, clear_tick: clearTick,
    baseline: measure("baseline"), fall: measure("fall") };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" }, variant: { type: "string" } } });
    requireValid(values.export !== undefined || values.variant === undefined, "--variant requires --export");
    if (values.export === undefined) console.log(JSON.stringify(report = compareFallingObject(), null, 2));
    else {
      const { scenario, actions } = createFallingObjectReplay(values.variant);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(action => JSON.stringify(action)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareFallingObject(), values.variant ?? "fall")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
