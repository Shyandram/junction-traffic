import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createDisabledVehicleDemoScene, demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRecoveryOperations } from "./corridor-recovery-operations.mjs";
import { createTowManeuver } from "./corridor-tow-dynamics.mjs";
import { createWinchPull } from "./corridor-winch-pull.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const winchTruck = "winch-truck", winchLoad = "winch-wreck", towTruck = "drawbar-truck", towLoad = "drawbar-wreck";
const anchorPark = [48, -16, 0];
const parkTick = 72;
const hitchToTruckCenter = 3.5;
const truckDimensions = { type: "heavy_vehicle", length_m: 7, width_m: 2.35, height_m: 3 };

function fixture() {
  const scenario = createDisabledVehicleDemoScene();
  Object.assign(scenario.manifest, { scenario_id: "parallel-winch-drawbar-recovery",
    source: { dataset: "synthetic", recording_id: "parallel-winch-drawbar-recovery" } });
  delete scenario.range_sensors;
  scenario.map.lanes = scenario.map.lanes.filter(lane => lane.id !== "slope").map(lane => ({
    ...lane, centerline_m: [lane.centerline_m[0], [220, ...lane.centerline_m[1].slice(1)]],
    ...(lane.id === "ground" && { allowed_types: ["car", "heavy_vehicle"] }),
  }));
  scenario.map.lanes.push(
    { id: "recovery-shoulder", centerline_m: [[0, -3.5, 0], [220, -3.5, 0]], successors: [],
      allowed_types: ["car", "heavy_vehicle"], width_m: 3.2 },
    { id: "anchor-access", centerline_m: [[48, -32, 0], [48, -20, 0]], successors: [],
      allowed_types: ["heavy_vehicle"], width_m: 3.2 },
  );
  const arrivals = new Map([
    [1, [
      { ...demoArrival(winchLoad, "ground", 50.25), entry_speed_mps: 0 },
      { ...demoArrival(winchTruck, "anchor-access", 11), ...truckDimensions,
        entry_speed_mps: 0, desired_mps: 0.01, response_role: "tow_truck", response_to: winchLoad },
      demoArrival("adjacent", "next", 18),
      demoArrival("elevated", "deck", 18),
    ]],
    [2, [{ ...demoArrival(towLoad, "ground", 132.25), entry_speed_mps: 0 }]],
    [3, [{ ...demoArrival(towTruck, "ground", 141.85), ...truckDimensions,
      entry_speed_mps: 0, desired_mps: 0.01, response_role: "tow_truck", response_to: towLoad }]],
    [4, [demoArrival("follower", "ground", 18)]],
  ]);
  return { scenario, arrivals };
}

function beginWinch({ load, truck }) {
  requireValid(Math.hypot(...truck.velocity_mps) === 0 && truck.blocked_lane_ids?.length === 0,
    "The winch truck must be stationary outside the mapped road");
  const limits = { distance_m: 8, mass_kg: 1500, slack_m: 0.6, drum_speed_mps: 0.8,
    static_coefficient: 0.36, sliding_coefficient: 0.27, winch_limit_n: 11000, cable_limit_n: 10000 };
  const weak = createWinchPull({ ...limits, anchor_limit_n: 5000 });
  const reinforced = createWinchPull({ ...limits, anchor_limit_n: 8500, slack_m: 0 });
  const reinforcementTime = 5.2;
  return elapsed => {
    const upgraded = elapsed >= reinforcementTime;
    const plan = upgraded ? reinforced : weak;
    const sample = plan.sample(upgraded ? elapsed - reinforcementTime : elapsed);
    return {
      load: { position_m: [load.position_m[0], load.position_m[1] - sample.distance_m, load.position_m[2]],
        yaw_rad: load.yaw_rad, velocity_mps: [0, -sample.speed_mps, 0] },
      truck: { position_m: truck.position_m, yaw_rad: truck.yaw_rad, velocity_mps: [0, 0, 0] },
      stopped: sample.phase === "stopped",
      diagnostics: { equipment: "winch", tension_limit_n: plan.tension_limit_n, ...sample },
    };
  };
}

function beginDrawbar({ load, truck }) {
  const hitch = truck.position_m[0] - hitchToTruckCenter;
  requireValid(Math.hypot(...truck.velocity_mps) <= 0.01 + 1e-8 && Math.abs(load.yaw_rad) <= 1e-8 && Math.abs(truck.yaw_rad) <= 1e-8 &&
    load.position_m[1] === truck.position_m[1] && load.position_m[2] === truck.position_m[2] &&
    hitch - load.position_m[0] > load.length_m / 2, "The drawbar truck must be aligned and clear of the wreck before coupling");
  const plan = createTowManeuver({
    hitch_origin_m: [hitch, ...truck.position_m.slice(1)], radius_m: 28, turn_rad: -1,
    tow_rear_offset_m: hitchToTruckCenter, load_hitch_offset_m: hitch - load.position_m[0],
    tow_mass_kg: 6500, load_mass_kg: 1500, grip: 0.12, braked_mass_fraction: 0.6,
    tow_rolling_coefficient: 0.012, load_rolling_coefficient: 0.03, max_speed_mps: 3.2,
    max_drive_force_n: 9000, max_brake_force_n: 6800,
  });
  return elapsed => {
    const { load, tow, ...sample } = plan.sample(elapsed);
    return { load, truck: { ...tow, ...(elapsed === 0 && { damage: { disabled: false } }) },
      stopped: elapsed >= plan.duration_s, diagnostics: { equipment: "drawbar", ...sample } };
  };
}

function stagingPose(origin, tick, step) {
  const duration = (parkTick - 2) * step;
  const t = (tick - 2) * step / duration;
  const distance = anchorPark[1] - origin[1];
  const progress = t ** 3 * (10 + t * (-15 + 6 * t));
  return { agent_id: winchTruck, position_m: [origin[0], origin[1] + distance * progress, origin[2]], yaw_rad: Math.PI / 2,
    velocity_mps: [0, distance * 30 * t ** 2 * (1 - t) ** 2 / duration, 0],
    ...(tick === 2 && { damage: { disabled: false } }) };
}

export function createParallelRecoveryReplay() {
  const { scenario, arrivals } = fixture();
  const step = scenario.manifest.step_ns / 1e9;
  const recovery = createRecoveryOperations([
    { id: "drawbar", load_id: towLoad, truck_id: towTruck, start_tick: parkTick + 1,
      workspace: { min_m: [119, -26, -1], max_m: [170, 6, 5] }, begin: beginDrawbar },
    { id: "winch", load_id: winchLoad, truck_id: winchTruck, start_tick: parkTick + 1,
      workspace: { min_m: [42, -21, -1], max_m: [55, 4, 4] }, begin: beginWinch },
  ], step);
  const world = new CorridorWorld();
  const equipment = new Set([winchTruck, winchLoad, towTruck, towLoad]);
  const audit = createCorridorFootprintAudit({ includeSameSection: true, sweptActor: actor => equipment.has(actor.id) });
  const trace = [], actions = [], exits = {}, removed = [];
  let observation = world.reset(scenario), startPose, requested = 0, simultaneous_ticks = 0, stalled_while_towing_ticks = 0;
  let main_clear_tick = null;
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const input = { target_tick: tick };
    if (arrivals.has(tick)) input.arrivals = arrivals.get(tick);
    if (tick === 2) {
      startPose = observation.agents.find(actor => actor.id === winchTruck).position_m;
    }
    if (tick === 2 || tick === 3) input.physics = { disabled: [{
      agent_id: tick === 2 ? winchLoad : towLoad, position_m: [tick === 2 ? 48 : 130, 0, 0],
      yaw_rad: 0, damage: { disabled: true, severity: "severe" },
    }] };
    if (tick >= 2 && tick <= parkTick) input.physics = { ...input.physics, moving: [stagingPose(startPose, tick, step)] };
    const { action, frame, reports } = recovery.step(world, input, observation);
    actions.push(action);
    trace.push(...reports);
    ({ observation } = frame);
    audit.step(observation.agents.map(actor => actor.lane_id ? actor : { ...actor, lane_id: `instance:${actor.id}` }));
    requested += frame.boundary.requested.length;
    for (const row of frame.boundary.exited) exits[row.id] = row.tick;
    for (const row of frame.boundary.removed ?? []) removed.push(row.id);
    const pending = Object.values(observation.pending).reduce((sum, count) => sum + count, 0);
    requireValid(requested === observation.agents.length + pending + removed.length + Object.keys(exits).length,
      `Recovery demand is unbalanced at tick ${tick}`);
    const winch = reports.find(report => report.equipment === "winch");
    const tow = reports.find(report => report.equipment === "drawbar");
    if (winch && tow) {
      simultaneous_ticks++;
      if (winch.phase === "stalled" && tow.speed_mps > 0) stalled_while_towing_ticks++;
    }
    if (tick > parkTick && main_clear_tick === null &&
        !observation.agents.some(actor => equipment.has(actor.id) && actor.blocked_lane_ids?.includes("ground")) &&
        !frame.events.some(event => equipment.has(event.agent_id) && event.swept_blocked_lane_ids?.includes("ground"))) main_clear_tick = tick;
  }
  const operations = recovery.observe();
  requireValid(operations.every(operation => operation.state === "cleared") && main_clear_tick !== null &&
    requested === removed.length + Object.keys(exits).length, "Parallel recovery left unfinished demand");
  return { scenario, actions, trace, result: { requested, operations, simultaneous_ticks, stalled_while_towing_ticks,
    main_clear_tick, exits, removed, sweep: audit.result().swept_actors } };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" } } });
    const { scenario, actions, trace, result } = createParallelRecoveryReplay();
    if (!values.export) console.log(JSON.stringify(report = result, null, 2));
    else {
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      const force_log = join(values.export, "parallel-recovery-forces.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      await writeFile(force_log, trace.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log, force_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : result) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
