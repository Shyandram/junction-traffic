import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

export const DEMO_CLEAR_TICK = 240;
export const DEMO_SETTLED = { agent_id: "wreck", position_m: [48, 1.75, 0], yaw_rad: Math.PI / 2,
  damage: { disabled: true, front: 0.7, severity: "severe", max_delta_v_mps: 8 } };
export const DEMO_CONTACT = { agent_ids: ["wreck", "barrier"], position_m: [48, 0.75, 0], kind: "object",
  contact_time_ns: 100_000_000, relative_speed_mps: 8, normal_xy: [1, 0] };

export function createDisabledVehicleDemoScene() {
  return {
    manifest: { schema_version: "0.1", scenario_id: "disabled-vehicle", site_id: "synthetic-layered-road", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 500, closed_loop: { model: "lane-following-v1", external_flow: true,
        boundary_exchange: "synchronous-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      ["ground", 0, 0, 0], ["next", 3.5, 0, 0], ["deck", 0, 8, 8], ["slope", 1.75, 12, 0],
    ].map(([id, y, startZ, endZ]) => ({ id, centerline_m: [[0, y, startZ], [160, y, endZ]],
      width_m: 3.5, successors: [], allowed_types: ["car"] })), movements: [], stop_lines: [], signal_groups: [] },
    arrivals: [],
    range_sensors: { sensors: [{ id: "wreck-lidar", type: "lidar", position_m: [31, 1.75, 1], yaw_rad: 0,
      period_ticks: 1, range_m: 30, azimuths_rad: [0] }] },
  };
}

export function demoArrival(id, lane, front = CAR_LENGTH_M) {
  return { id, type: "car", start_lane_id: lane, end_lane_id: lane, desired_mps: 8, entry_speed_mps: 8, entry_front_s_m: front };
}

function inputs(duration, withWreck) {
  const log = Array.from({ length: duration }, (_, index) => ({ target_tick: index + 1 }));
  log[0].arrivals = [demoArrival("wreck", "ground", 50), ...["ground", "next", "deck", "slope"].map(id => demoArrival(id, id))];
  if (withWreck) {
    log[1].physics = { disabled: [DEMO_SETTLED], contacts: [DEMO_CONTACT] };
    log[DEMO_CLEAR_TICK - 1].physics = { cleared: ["wreck"] };
  }
  return log;
}

function measure(scenario, log) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const exits = new Map(), waits = new Map();
  let blocked_lane_ids = [];
  let requested = 0, removed = 0;
  for (const actions of log) {
    const { boundary, observation, events } = world.step(actions);
    requested += boundary.requested.length;
    removed += boundary.removed?.length ?? 0;
    for (const row of boundary.exited) exits.set(row.id, row.tick);
    for (const actor of observation.agents) {
      if (actor.wait_reason === "disabled_vehicle") waits.set(actor.id, (waits.get(actor.id) ?? 0) + 1);
    }
    const disabled = events.find(row => row.type === "vehicle_disabled");
    if (disabled) blocked_lane_ids = disabled.blocked_lane_ids;
    if (requested !== observation.pending.car + observation.agents.length + exits.size + removed) {
      throw new Error(`Disabled vehicle demand did not balance at tick ${observation.tick}`);
    }
  }
  return { exits: Object.fromEntries(exits), wait_ticks: Object.fromEntries(waits), blocked_lane_ids, removed };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, export: { type: "string" } } });
    const scenario = createDisabledVehicleDemoScene();
    const log = inputs(scenario.manifest.duration_ticks, true);
    if (values.export === undefined) console.log(JSON.stringify(report = { clear_tick: DEMO_CLEAR_TICK,
      baseline: measure(scenario, inputs(log.length, false)), obstruction: measure(scenario, log) }, null, 2));
    else {
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, log.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(scenario, log)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
