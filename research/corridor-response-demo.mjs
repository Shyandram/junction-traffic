import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

export const sharedSection = { id: "ridge-neck", movement_ids: ["eastbound", "westbound"], max_convoy_vehicles: 2,
  clearance_ticks: 3, exit_clearance_m: 5, approach_distance_m: 19, control_source: "flagger" };
const incident = { id: "slope", kind: "landslide", lane_ids: ["east-out", "west-out"] };
const cones = { id: "cone-perimeter", kind: "obstruction", lane_ids: incident.lane_ids };
const holdTicks = 70;

export function createResponseScene() {
  const types = ["car", "motorcycle", "heavy_vehicle"];
  const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, successors, width_m: 3.5, allowed_types: types });
  const west = [0, 0, 8], east = [52, 0, 8];
  return {
    manifest: { schema_version: "0.1", scenario_id: "ridge-recovery", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 700,
      closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      lane("west-in", [[-60, -2.5, 8], [-7, -2.5, 8], west], ["east-out"]),
      lane("east-out", [east, [59, -2.5, 8], [112, -2.5, 8]]),
      lane("east-in", [[112, 2.5, 8], [59, 2.5, 8], east], ["west-out"]),
      lane("west-out", [west, [-7, 2.5, 8], [-60, 2.5, 8]]),
      lane("lower", [[-60, 0, 0], [112, 0, 0]]),
      lane("service-access", [[-15, -13, 8], [4, -13, 8]]),
    ], movements: [
      { id: "eastbound", incoming_lane_id: "west-in", outgoing_lane_id: "east-out", path_m: [west, east] },
      { id: "westbound", incoming_lane_id: "east-in", outgoing_lane_id: "west-out", path_m: [east, west] },
    ], signal_groups: [], stop_lines: [], single_lane_sections: [structuredClone(sharedSection)] },
    arrivals: [],
  };
}

function arrival(id, side, type, response_role) {
  const [start_lane_id, end_lane_id] = side === "west" ? ["west-in", "east-out"] : side === "east" ? ["east-in", "west-out"] : [side, side];
  return { id, type, start_lane_id, end_lane_id, desired_mps: 9, entry_speed_mps: 8,
    entry_front_s_m: side === "service-access" ? CAR_LENGTH_M : 46,
    ...(response_role !== undefined && { response_role, response_to: incident.id }) };
}

function run(secondary) {
  const scenario = createResponseScene();
  scenario.manifest.scenario_id = secondary ? "ridge-response-secondary" : "ridge-response-control";
  const world = new CorridorWorld();
  world.reset(scenario);
  const actions = [], exits = new Map(), dispatch = [], entries = [];
  let frame, reopening = null, blockage = null, clearance = null, requested = 0, removed = 0;
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const input = { target_tick: tick };
    if (tick === 1) {
      input.arrivals = [arrival("patrol", "service-access", "car", "police"), arrival("tow", "west", "heavy_vehicle", "tow_truck"),
        arrival("ordinary-ground", "lower", "car")];
      input.physics = { road_incidents: [incident, cones] };
    }
    if (tick === 11) input.arrivals = [arrival("ambulance", "east", "car", "ambulance")];
    if (tick === 23) input.arrivals = [arrival("follower", "west", "motorcycle"), arrival("fire", "east", "heavy_vehicle", "fire_engine")];
    if (tick === reopening) input.physics = { cleared_road_incidents: [incident.id, cones.id] };
    const tow = secondary && blockage === null && frame?.observation.agents.find(row => row.id === "tow" &&
      row.movement_id === "eastbound" && row.s_m > 20);
    if (tow) {
      blockage = tick;
      clearance = tick + holdTicks;
      input.physics = { contacts: [{ kind: "object", agent_ids: [tow.id, "workzone-debris"], position_m: tow.position_m,
        contact_time_ns: frame.observation.time_ns, relative_speed_mps: 4 }],
      disabled: [{ agent_id: tow.id, position_m: tow.position_m, yaw_rad: tow.yaw_rad }] };
    }
    if (tick === clearance) input.physics = { cleared: ["tow"] };
    frame = world.step(input);
    actions.push(input);
    requested += frame.boundary.requested.length;
    removed += frame.boundary.removed?.length ?? 0;
    for (const { id, tick: exit } of frame.boundary.exited) {
      exits.set(id, exit);
      if (id === "patrol") reopening = exit + 1;
    }
    for (const event of frame.events) {
      if (event.type === "spawn" && event.response_role !== undefined) dispatch.push(event);
      if (event.type === "single_lane_enter") entries.push(event);
    }
    const pending = Object.values(frame.observation.pending).reduce((sum, count) => sum + count, 0);
    if (requested !== pending + removed + exits.size + frame.observation.agents.length) throw new Error(`Unbalanced response demand at step ${tick}`);
  }
  if (requested !== exits.size + removed || reopening === null || secondary && (removed !== 1 ||
    entries.some(row => row.tick >= blockage && row.tick < clearance + sharedSection.clearance_ticks))) {
    throw new Error("The response experiment failed to recover");
  }
  return { scenario, actions, result: { reopening, blockage, clearance, entries, dispatch, exits: Object.fromEntries(exits), removed } };
}

export function compareResponse() {
  const control = run(false).result, secondary = run(true).result;
  return { step_ns: createResponseScene().manifest.step_ns, control, secondary };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, secondary: { type: "boolean" }, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = compareResponse(), null, 2));
    else {
      const { scenario, actions } = run(values.secondary === true);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareResponse(), values.secondary ? "secondary" : "control")),
      // blockage = tick when the tow blocks; clearance = blockage + holdTicks.
      units: { blockage: "tick", clearance: "tick" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
