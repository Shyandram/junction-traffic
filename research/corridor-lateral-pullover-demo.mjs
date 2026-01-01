import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { createFreewayExitScene } from "./corridor-freeway-exit-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";

const variants = ["available", "closed", "marking", "late", "occupied", "backup-before", "backup-during"];
const debrisVariants = ["debris", "debris-sweep", "debris-elevated", "debris-no-backup", "debris-transfer"];

export function createLateralPulloverReplay(variant = "available", { markingUntil, clearDebrisAt } = {}) {
  const withDebris = debrisVariants.includes(variant);
  requireValid(variants.includes(variant) || withDebris, `Unknown lateral pullover case: ${variant}`);
  const scenario = createFreewayExitScene(variant === "late" ? "late" : "clear");
  const [{ tick, missed_exit_end_lane_id, ...arrival }] = scenario.arrivals;
  arrival.end_lane_id = "next";
  scenario.arrivals = [];
  scenario.manifest.scenario_id = `lateral-pullover-${variant}`;
  scenario.manifest.duration_ticks = 1100;
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  scenario.map.emergency_pullovers = [{ id: "edge-refuge", entry_lane_id: "outer", refuge_lane_id: "deceleration", stop_front_s_m: 90 }];
  if (variant === "closed") scenario.closures = [{ lane_id: "outer", tick: 150, until_tick: 1101 }];
  if (variant === "marking") scenario.map.lane_change_restrictions = [{ id: "works", zone_id: "out-2", tick: 150,
    until_tick: markingUntil ?? 1101, source: "synthetic work zone" }];
  if (variant === "occupied") scenario.map.roadside_stops = [300, 360, 415, 450].map((s_m, index) => ({
    id: `blocked-${index}`, lane_id: "outer", s_m, lateral_offset_m: 0, kind: "obstruction", type: "car",
  }));
  if (variant.startsWith("backup-") || withDebris) {
    const closureTick = variant === "backup-before" ? 12 : 50;
    scenario.map.lanes.find(lane => lane.id === "outer").successors.push("backup");
    scenario.map.lanes.push({ id: "backup", centerline_m: [[655, -9, 0], [790, -9, 0]], width_m: 3.5,
      road_class: "refuge", allowed_types: ["car"], successors: [] });
    scenario.map.movements.push({ id: "outer-backup", incoming_lane_id: "outer", outgoing_lane_id: "backup",
      path_m: [[600, 0, 0], [620, -6, 0], [655, -9, 0]] });
    scenario.map.emergency_pullovers.push({ id: "backup-refuge", entry_lane_id: "outer", refuge_lane_id: "backup", stop_front_s_m: 90 });
    scenario.closures = [{ lane_id: "deceleration", tick: closureTick, until_tick: 1101 }, { lane_id: "backup", tick: 0, until_tick: closureTick }];
    if (withDebris) scenario.closures = [{ lane_id: "backup", tick: 0, until_tick: variant === "debris-no-backup" ? 1101 : 50 }];
  }
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  actions[tick - 1].arrivals = [arrival];
  actions[9].vehicle_failures = [{ agent_id: arrival.id, max_speed_mps: 8 }];
  if (withDebris) addDebris(actions, variant, clearDebrisAt);
  return { scenario, actions };
}

function addDebris(actions, variant, clearTick) {
  const blocksTransfer = variant === "debris-transfer";
  const crosses = variant === "debris-sweep";
  const height = variant === "debris-elevated" ? 6 : 0;
  const first = blocksTransfer ? 28 : crosses || height > 0 ? 100 : 47;
  const x = blocksTransfer ? 103 : 715;
  const y = blocksTransfer ? 3.5 : -3.5;
  const shape = { id: "debris", kind: "debris", yaw_rad: 0, length_m: 0.7, width_m: 0.7, height_m: 0.5 };
  function put(tick, lateral, speed) {
    actions[tick - 1].physics = { objects: [{ ...shape, physics_state: speed === 0 ? "settled" : "moving",
      position_m: [x, lateral, height], velocity_mps: [0, speed, 0] }] };
  }
  put(first, y - 3, crosses ? 60 : 10);
  if (crosses) put(first + 1, y + 3, 0);
  else {
    put(first + 1, y - 2, 10);
    put(first + 2, y - 1, 10);
    put(first + 3, y, 0);
  }
  if (blocksTransfer) clearTick ??= 100;
  if (clearTick !== undefined) {
    requireValid(Number.isSafeInteger(clearTick) && clearTick > first + 3 && clearTick <= actions.length,
      "Expected debris clearance after settling and within the replay");
    actions[clearTick - 1].physics = { cleared_objects: [shape.id] };
  }
}

export function measureLateralPullover(variant, settings) {
  const { scenario, actions } = createLateralPulloverReplay(variant, settings);
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true });
  world.reset(scenario);
  const events = [], debrisEvents = [];
  let actor, atClosure, pausedTransfer;
  for (const action of actions) {
    const frame = world.step(action);
    actor = frame.observation.agents.find(row => row.id === "ego");
    requireValid(actor && frame.boundary.exited.length === 0 && frame.observation.pending.car === 0,
      `Lateral pullover must retain one original vehicle at tick ${action.target_tick}`);
    const relevant = frame.events.filter(row => row.agent_id === actor.id);
    if (actor.lane_change && Math.hypot(...actor.velocity_mps) <= 1e-8) {
      pausedTransfer ??= { tick: action.target_tick, ...actor.lane_change };
    }
    debrisEvents.push(...frame.events.filter(row => row.object_id === "debris"));
    if (frame.events.some(row => row.type === "lane_closed" && row.lane_id === "deceleration")) atClosure = actor;
    events.push(...relevant);
    const objects = (frame.observation.physics_objects ?? []).map(row => ({ ...row, lane_id: `object:${row.id}` }));
    audit.step([...frame.observation.agents, ...objects], new Set(relevant.filter(row => row.type === "lane_change_end").map(row => row.agent_id)));
  }
  return { events, debrisEvents, actor, atClosure, pausedTransfer, sweep: audit.result().swept_lane_changes };
}

export function compareLateralPullovers() {
  return Object.fromEntries([...variants, ...debrisVariants].map(variant => {
    const { events, pausedTransfer, sweep } = measureLateralPullover(variant);
    const replanned = events.find(row => row.type === "vehicle_failure_replanned");
    return [variant, { decision: events.find(row => row.type === "vehicle_failure"), stop: events.find(row => row.type === "vehicle_failure_stop"),
      ...(replanned && { replanned }),
      ...(pausedTransfer && { paused_transfer: pausedTransfer }),
      completed_transfers: events.filter(row => row.type === "lane_change_end"),
      blocked: events.filter(row => row.type === "lane_change_blocked"), sweep }];
  }));
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { variant: { type: "string" }, export: { type: "string" } } });
    requireValid(values.export || values.variant === undefined, "Use --variant with --export");
    if (values.export === undefined) console.log(JSON.stringify(compareLateralPullovers(), null, 2));
    else {
      const { scenario, actions } = createLateralPulloverReplay(values.variant);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
