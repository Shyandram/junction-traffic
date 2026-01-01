import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createWinchPull } from "./corridor-winch-pull.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const conditions = ["firm-anchor", "reinforced-anchor"];
const towId = "winch-truck", loadId = "wreck";
const anchorApproachTick = 2, anchorParkTick = 72, attachTick = 73, reinforcementTick = 125;
const pullOrigin = [48, 0, 0];
const anchorY = -16;
const firmCapacity = 8500, lowCapacity = 5000;
const limits = { distance_m: 8, mass_kg: 1500, slack_m: 0.6, drum_speed_mps: 0.8,
  static_coefficient: 0.36, sliding_coefficient: 0.27, winch_limit_n: 11000, cable_limit_n: 10000 };

function fixture(condition) {
  const scenario = createDisabledVehicleDemoScene();
  scenario.manifest.scenario_id = `winch-recovery-${condition}`;
  scenario.manifest.source = { dataset: "synthetic", recording_id: scenario.manifest.scenario_id };
  delete scenario.range_sensors;
  scenario.map.lanes = scenario.map.lanes.filter(row => row.id !== "slope");
  scenario.map.lanes.push(
    { id: "recovery-shoulder", centerline_m: [[0, -3.5, 0], [160, -3.5, 0]], width_m: 3.2, successors: [], allowed_types: ["car"] },
    { id: "anchor-access", centerline_m: [[48, -32, 0], [48, -20, 0]], width_m: 3.2, successors: [], allowed_types: ["heavy_vehicle"] },
  );
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  actions[0].arrivals = [
    { ...demoArrival(loadId, "ground", 50.25), entry_speed_mps: 0 },
    { ...demoArrival(towId, "anchor-access", 11), type: "heavy_vehicle", length_m: 7, width_m: 2.35, height_m: 3,
      entry_speed_mps: 0, desired_mps: 0.01, response_role: "tow_truck", response_to: loadId },
    demoArrival("elevated", "deck", 18),
    demoArrival("adjacent", "next", 18),
  ];
  actions[1].arrivals = [demoArrival("follower", "ground", 18)];
  return { scenario, actions };
}

function anchorPose(origin, tick, step) {
  const t = Math.min(1, (tick - anchorApproachTick) / (anchorParkTick - anchorApproachTick));
  const distance = anchorY - origin[1];
  // A shared low-speed staging move puts the truck past the mapped access road before loading the line.
  const progress = t ** 3 * (10 + t * (-15 + 6 * t));
  const speed = distance * 30 * t ** 2 * (1 - t) ** 2 / ((anchorParkTick - anchorApproachTick) * step);
  return { agent_id: towId, position_m: [origin[0], origin[1] + distance * progress, origin[2]], yaw_rad: Math.PI / 2,
    velocity_mps: [0, speed, 0], ...(tick === anchorApproachTick && { damage: { disabled: false } }) };
}

function pairLanes({ observation, events }) {
  const rows = observation.agents.filter(actor => actor.id === loadId || actor.id === towId);
  const sweeps = events.filter(event => event.type === "vehicle_physics_motion" && rows.some(actor => actor.id === event.agent_id));
  requireValid(rows.length === 2 && sweeps.length === 2 && sweeps.every(event => Array.isArray(event.swept_blocked_lane_ids)),
    "The winch recovery must report both full swept footprints");
  return new Set([...rows.flatMap(row => row.blocked_lane_ids), ...sweeps.flatMap(row => row.swept_blocked_lane_ids)]);
}

export function createWinchRecoveryReplay(condition = "firm-anchor") {
  requireValid(conditions.includes(condition), `Unknown winch recovery condition: ${condition}`);
  const { scenario, actions } = fixture(condition);
  const step = scenario.manifest.step_ns / 1e9;
  const reinforced = condition === "reinforced-anchor";
  const initial = createWinchPull({ ...limits, anchor_limit_n: reinforced ? lowCapacity : firmCapacity });
  const restored = reinforced && createWinchPull({ ...limits, anchor_limit_n: firmCapacity, slack_m: 0 });
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeSameSection: true, sweptActor: actor => [loadId, towId].includes(actor.id) });
  const trace = [], removed = [], exits = {};
  const summary = { main_clear_tick: null, road_clear_tick: null, stop_tick: null, clear_tick: null, breakaway_tick: null,
    stalled_ticks: 0, max_tension_n: 0, max_speed_mps: 0, line_work_j: 0 };
  const occupiedLanes = new Set();
  let observation = world.reset(scenario), anchorStart, parkedAnchor, canClear = false, requested = 0;
  for (const input of actions) {
    const tick = input.target_tick;
    let sample, law;
    if (tick === anchorApproachTick) {
      anchorStart = observation.agents.find(actor => actor.id === towId)?.position_m;
      requireValid(anchorStart !== undefined, "The winch truck did not enter at its staging point");
      input.physics = { disabled: [{ agent_id: loadId, position_m: [...pullOrigin], yaw_rad: 0,
        damage: { disabled: true, severity: "severe" } }], moving: [anchorPose(anchorStart, tick, step)] };
    } else if (tick <= anchorParkTick && tick > anchorApproachTick) {
      input.physics = { moving: [anchorPose(anchorStart, tick, step)] };
    } else if (tick >= attachTick && summary.clear_tick === null) {
      if (tick === attachTick) {
        const anchor = observation.agents.find(actor => actor.id === towId);
        requireValid(anchor && anchor.blocked_lane_ids.length === 0 && Math.hypot(...anchor.velocity_mps) === 0,
          "The anchor must be stationary off the mapped road before winching");
        parkedAnchor = { agent_id: towId, position_m: anchor.position_m, yaw_rad: anchor.yaw_rad, velocity_mps: [0, 0, 0] };
      }
      if (canClear) input.physics = { cleared: [loadId, towId] };
      else {
        const upgraded = reinforced && tick >= reinforcementTick;
        law = upgraded ? restored : initial;
        sample = law.sample((tick - (upgraded ? reinforcementTick : attachTick)) * step);
        input.physics = { moving: [parkedAnchor, { agent_id: loadId, position_m: [pullOrigin[0], -sample.distance_m, 0],
          yaw_rad: 0, velocity_mps: [0, sample.speed_mps === 0 ? 0 : -sample.speed_mps, 0],
          ...(tick === attachTick && { tow_vehicle_id: towId }) }] };
      }
    }
    const frame = world.step(input);
    ({ observation } = frame);
    audit.step(observation.agents.map(row => row.lane_id ? row : { ...row, lane_id: `instance:${row.id}` }));
    requested += frame.boundary.requested.length;
    for (const { id } of frame.boundary.removed ?? []) removed.push(id);
    for (const { id, tick: exit } of frame.boundary.exited) exits[id] = exit;
    const pending = Object.values(observation.pending).reduce((sum, count) => sum + count, 0);
    requireValid(requested === pending + observation.agents.length + removed.length + Object.keys(exits).length,
      `Winch recovery changed demand at tick ${tick}`);
    if (sample) {
      const load = observation.agents.find(actor => actor.id === loadId);
      requireValid(load?.tow_vehicle_id === towId && load.damage.disabled, "Winch load must preserve its original disabled identity");
      const lanes = pairLanes(frame);
      for (const lane of lanes) occupiedLanes.add(lane);
      trace.push({ tick, tension_limit_n: law.tension_limit_n, breakaway_force_n: law.breakaway_force_n, ...sample,
        occupied_lane_ids: [...lanes].sort() });
      if (!lanes.has("ground")) summary.main_clear_tick ??= tick;
      if (lanes.size === 0) summary.road_clear_tick ??= tick;
      if (sample.phase === "stopped") summary.stop_tick ??= tick;
      if (sample.phase === "stalled") summary.stalled_ticks++;
      if (sample.phase === "pulling") summary.breakaway_tick ??= tick;
      summary.max_tension_n = Math.max(summary.max_tension_n, sample.tension_n);
      summary.max_speed_mps = Math.max(summary.max_speed_mps, sample.speed_mps);
      summary.line_work_j = sample.line_work_j;
      canClear = sample.phase === "stopped" && lanes.size === 0;
    } else if (input.physics?.cleared) {
      requireValid(frame.events.some(event => event.type === "vehicle_tow_released" && event.agent_id === loadId && event.reason === "cleared"),
        "Winch load was not released after clearance");
      summary.clear_tick = tick;
    }
  }
  requireValid(summary.clear_tick !== null && requested === removed.length + Object.keys(exits).length,
    "Winch recovery did not clear the original demand");
  const demand_sha256 = createHash("sha256").update(JSON.stringify(actions.filter(row => row.arrivals).map(row => [row.target_tick, row.arrivals]))).digest("hex");
  return { scenario, actions, trace, result: { ...summary, demand_sha256, requested, exits, removed,
    wreck_lanes: [...occupiedLanes].sort(), audit: audit.result() } };
}

export function compareWinchRecovery() {
  return { attach_tick: attachTick, reinforcement_tick: reinforcementTick,
    firm: createWinchRecoveryReplay("firm-anchor").result, reinforced: createWinchRecoveryReplay("reinforced-anchor").result };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, condition: { type: "string" }, export: { type: "string" } } });
    requireValid(values.export !== undefined || values.condition === undefined, "--condition requires --export");
    if (values.export === undefined) console.log(JSON.stringify(report = compareWinchRecovery(), null, 2));
    else {
      const { scenario, actions, trace } = createWinchRecoveryReplay(values.condition);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      const force_log = join(values.export, "winch-forces.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      await writeFile(force_log, trace.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log, force_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(createWinchRecoveryReplay(values.condition), "result")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
