import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { createLateralPulloverReplay } from "./corridor-lateral-pullover-demo.mjs";
import { predictObstacleTakeovers } from "./corridor-obstacle-handoff.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { corridorImpactBody } from "./corridor-physics-body.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { ImpactWorld } from "./impact-world.mjs";
import { requireValid } from "./road-map.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const variants = ["absent", "early", "late", "late-shifted", "moving-hit", "moving-clear"];
const clearTick = 240;
const downstreamMeasureX = 145;
const egoId = "ego";
const obstacle = { id: "late-crate", kind: "obstruction", physics_state: "settled", position_m: [139.9, 4.6, 0],
  yaw_rad: 0, length_m: 0.7, width_m: 0.7, height_m: 0.6 };

function setup(variant) {
  requireValid(variants.includes(variant), `Unknown late obstacle case: ${variant}`);
  const { scenario, actions } = createLateralPulloverReplay();
  scenario.manifest.scenario_id = `late-obstacle-${variant}`;
  const ego = actions[0].arrivals[0];
  ego.desired_mps = ego.entry_speed_mps = 14;
  if (variant.startsWith("moving-")) {
    const startY = variant === "moving-hit" ? 6 : 3;
    const velocity_mps = [-16, -8, 0];
    for (let tick = 158; tick <= 173; tick++) {
      const elapsed = (tick - 158) * scenario.manifest.step_ns / 1e9;
      const position_m = [141.4 + velocity_mps[0] * elapsed, startY + velocity_mps[1] * elapsed, 0];
      actions[tick - 1].physics = { objects: [{ ...obstacle, physics_state: "moving",
        mass_kg: 350, position_m, velocity_mps }] };
    }
    actions[173].physics = { objects: [{ ...actions[172].physics.objects[0],
      physics_state: "settled", velocity_mps: [0, 0, 0] }] };
  } else if (variant !== "absent") {
    const appeared = variant === "early" ? 145 : variant === "late" ? 159 : 161;
    const object = variant === "late-shifted" ? { ...obstacle, position_m: [141.5, 4.6, 0] } : obstacle;
    actions[appeared - 1].physics = { objects: [object] };
  }
  scenario.map.lanes.push({ id: "deck", road_class: "bridge", centerline_m: [[0, 3.5, 8], [175, 3.5, 8]],
    width_m: 3.5, successors: [], allowed_types: ["car"] });
  actions[159].arrivals = [
    { id: "follower", type: "car", start_lane_id: "middle", end_lane_id: "next", entry_front_s_m: 99.5, entry_speed_mps: 12, desired_mps: 14 },
    { id: "deck", type: "car", start_lane_id: "deck", end_lane_id: "deck", entry_front_s_m: CAR_LENGTH_M, entry_speed_mps: 12, desired_mps: 14 },
  ];
  return { scenario, actions };
}

function beginImpact(proposal, manifest, originNs) {
  requireValid(proposal.vehicle.lane_change, "Late obstacle must encounter an active lateral transfer");
  const solver = new ImpactWorld();
  solver.reset({ manifest, impact: { bodies: [corridorImpactBody(proposal.vehicle), proposal.obstacle], restitution: 0.05, friction: 0.3,
    ground_drag_mps2: 4, yaw_damping_per_s: 6 } });
  return { solver, originNs, movingObstacle: !proposal.obstacle.static };
}

const atRest = body => Math.hypot(...body.velocity_mps) <= 0.01 && Math.abs(body.yaw_rate_rad_s) <= 0.01;

function solverUpdate({ solver, originNs, movingObstacle }) {
  const frame = solver.step();
  const ego = frame.observation.agents.find(row => row.id === egoId);
  const object = movingObstacle ? frame.observation.agents.find(row => row.id === obstacle.id) : null;
  const rest = atRest(ego) && (!object || atRest(object));
  const pose = { agent_id: egoId, position_m: ego.position_m, yaw_rad: ego.yaw_rad };
  const physics = rest ? { disabled: [pose] } : { moving: [{ ...pose, velocity_mps: ego.velocity_mps, yaw_rate_rad_s: ego.yaw_rate_rad_s }] };
  if (object) physics.objects = [{ ...obstacle, position_m: object.position_m, yaw_rad: object.yaw_rad,
    mass_kg: object.mass_kg, physics_state: rest ? "settled" : "moving",
    velocity_mps: rest ? [0, 0, 0] : object.velocity_mps }];
  if (frame.events.length) {
    physics.contact_time_basis = "target-step";
    physics.contacts = frame.events.map(({ type, tick, decision_tick, ...event }) =>
      ({ ...event, contact_time_ns: originNs + event.contact_time_ns }));
  }
  return { physics, rest };
}

function replay(variant) {
  const { scenario, actions } = setup(variant);
  const world = new CorridorWorld();
  let observation = world.reset(scenario);
  const clearPathAudit = ["early", "absent", "moving-clear"].includes(variant) ? createCorridorFootprintAudit({ includeMovements: true,
    sweptActor: actor => actor.id === egoId }) : null;
  let impact;
  let requested = 0;
  const result = { clear_tick: variant === "absent" ? null : clearTick, exits: {}, removed: [], contacts: [],
    follower_wait_ticks: 0, paused_transfer_tick: null, first_transfer_end_tick: null, rest_tick: null,
    follower_past_obstacle_tick: null, takeover_swept_lanes: [], blocked_at_rest: [], stopped_at_refuge: false, safety_brakes: 0 };
  for (const action of actions) {
    const tick = action.target_tick;
    if (!impact) {
      const proposals = predictObstacleTakeovers(observation, action, scenario.manifest.step_ns);
      requireValid(proposals.every(row => row.vehicle.id === egoId), "Late obstacle comparison requires a single vehicle takeover");
      const [proposal] = proposals;
      if (proposal) {
        impact = beginImpact(proposal, scenario.manifest, observation.time_ns);
        result.full_braking_contact_s = proposal.full_braking_contact_s;
        result.takeover_progress = proposal.vehicle.lane_change.progress;
        result.takeover_tick = tick;
        if (proposal.braking_overlap_window_s) result.braking_overlap_window_s = proposal.braking_overlap_window_s;
      }
    }
    if (impact && result.rest_tick === null) {
      const { physics, rest } = solverUpdate(impact);
      action.physics = { ...action.physics, ...physics };
      if (tick === result.takeover_tick) {
        requireValid(physics.contacts?.length, "Late-obstacle takeover step must deliver the solved contact");
        if (impact.movingObstacle) result.object_velocity_after_contact_mps = physics.objects[0].velocity_mps;
      }
      if (rest) result.rest_tick = tick;
    }
    if (variant !== "absent" && tick === clearTick) {
      requireValid(!impact || result.rest_tick !== null && result.rest_tick < tick, "Collision vehicle did not settle before clearance");
      action.physics = { cleared_objects: [obstacle.id], ...(impact && { cleared: [egoId] }) };
    }
    const frame = world.step(action);
    observation = frame.observation;
    if (clearPathAudit) {
      const objects = (observation.physics_objects ?? []).map(row => ({ ...row, lane_id: `object:${row.id}` }));
      clearPathAudit.step([...observation.agents, ...objects]);
    }
    const ego = observation.agents.find(row => row.id === egoId);
    if (ego?.lane_change && Math.hypot(...ego.velocity_mps) <= 1e-8) result.paused_transfer_tick ??= tick;
    if (ego?.vehicle_failure?.state === "awaiting_recovery" && ego.lane_id === "deceleration") result.stopped_at_refuge = true;
    if (tick === result.rest_tick) result.blocked_at_rest = ego.blocked_lane_ids;
    const follower = observation.agents.find(row => row.id === "follower");
    if (follower?.position_m[0] >= downstreamMeasureX) result.follower_past_obstacle_tick ??= tick;
    if (["road_object", "disabled_vehicle", "queue"].includes(follower?.wait_reason)) result.follower_wait_ticks++;
    for (const event of frame.events) {
      if (event.type === "contact") result.contacts.push(event);
      if (isCannotStopEvent(event) && event.agent_id === egoId) result.safety_brakes++;
      if (event.type === "lane_change_end" && event.agent_id === egoId) result.first_transfer_end_tick ??= tick;
      if (event.type === "vehicle_physics_motion" && event.takeover) result.takeover_swept_lanes = event.swept_blocked_lane_ids;
    }
    requested += frame.boundary.requested.length;
    result.removed.push(...(frame.boundary.removed ?? []).map(row => row.id));
    for (const { id, tick: exit } of frame.boundary.exited) result.exits[id] = exit;
    requireValid(requested === observation.agents.length + observation.pending.car + result.removed.length + Object.keys(result.exits).length,
      `Late obstacle demand accounting failed at tick ${tick}`);
  }
  requireValid(!(variant.startsWith("late") || variant === "moving-hit") || impact, "Late obstacle did not trigger a computed takeover");
  if (clearPathAudit) result.sweep = clearPathAudit.result().swept_actors;
  return { scenario, actions, result };
}

export function compareLateObstacleImpact() {
  return Object.fromEntries(variants.map(variant => [variant, replay(variant).result]));
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { variant: { type: "string" }, export: { type: "string" } } });
    requireValid(values.export || values.variant === undefined, "Use --variant with --export");
    if (values.export === undefined) console.log(JSON.stringify(compareLateObstacleImpact(), null, 2));
    else {
      const { scenario, actions } = replay(values.variant ?? "late");
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(action => JSON.stringify(action)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
