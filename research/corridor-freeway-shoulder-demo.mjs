import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { pick, pickRow, resultJsonOption, writeResultJson } from "./result-json.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const variants = ["open", "mainline", "shoulder", "overhang", "refuge"];
const clearTick = 240;

function createReplay(variant) {
  if (!variants.includes(variant)) throw new Error("Expected freeway case open, mainline, shoulder, overhang or refuge");
  const lane = (id, y, width_m, start = 0, end = 300) => ({
    id, centerline_m: [[start, y, 0], [end, y, 0]], road_class: id === "inside" || id === "outside" ? "freeway" : id,
    width_m, successors: [], allowed_types: ["car", "heavy_vehicle"],
  });
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: `freeway-${variant}`, site_id: "synthetic-freeway",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 650,
      closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [
      lane("inside", 3.6, 3.6), lane("outside", 0, 3.6), lane("shoulder", -3.2, 2.8), lane("refuge", -6.6, 3.4, 40, 120),
    ], movements: [], signal_groups: [], stop_lines: [] },
    arrivals: [],
  };
  const actions = Array.from({ length: scenario.manifest.duration_ticks }, (_, index) => ({ target_tick: index + 1 }));
  const arrival = (id, laneId, speed, front = CAR_LENGTH_M) => ({ id, type: "car", start_lane_id: laneId, end_lane_id: laneId,
    desired_mps: speed, entry_speed_mps: speed, entry_front_s_m: front });
  actions[1].arrivals = ["outside", "inside"].map(id => arrival(id, id, 22));
  actions[39].arrivals = [{ ...arrival("tow", "shoulder", 11, corridorVehicleFootprint("heavy_vehicle").length_m), type: "heavy_vehicle",
    response_role: "tow_truck", response_to: "stalled" }];
  if (variant !== "open") {
    const laneId = variant === "mainline" ? "outside" : variant === "refuge" ? "refuge" : "shoulder";
    const y = { mainline: 0, shoulder: -3.2, overhang: -2.45, refuge: -6.6 }[variant];
    actions[0].arrivals = [{ ...arrival("stalled", laneId, 5, laneId === "refuge" ? 42.25 : 82.25), entry_speed_mps: 0 }];
    actions[1].physics = { disabled: [{ agent_id: "stalled", position_m: [80, y, 0], yaw_rad: 0 }] };
    actions[clearTick - 1].physics = { cleared: ["stalled"] };
  }
  return { scenario, actions };
}

function measure(variant) {
  const { scenario, actions } = createReplay(variant);
  const world = new CorridorWorld();
  world.reset(scenario);
  const exits = {};
  let blocked_lane_ids = [], requested = 0, removed = 0;
  for (const input of actions) {
    const { boundary, events, observation } = world.step(input);
    requested += boundary.requested.length;
    removed += boundary.removed?.length ?? 0;
    for (const { id, tick } of boundary.exited) exits[id] = tick;
    for (const event of events) if (event.type === "vehicle_disabled") blocked_lane_ids = event.blocked_lane_ids;
    if (requested !== observation.pending.car + observation.pending.heavy_vehicle + observation.agents.length +
      Object.keys(exits).length + removed) throw new Error(`Unbalanced freeway demand at step ${observation.tick}`);
  }
  if (Object.keys(exits).length + removed !== requested) throw new Error("The freeway scenario did not recover");
  return { variant, blocked_lane_ids, exits, removed };
}

export function compareFreewayShoulders() {
  return { step_ns: createReplay("open").scenario.manifest.step_ns, clear_tick: clearTick, runs: variants.map(measure) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, variant: { type: "string", default: "overhang" }, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = compareFreewayShoulders(), null, 2));
    else {
      const { scenario, actions } = createReplay(values.variant);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pickRow(pick(compareFreewayShoulders(), "runs"), "variant", values.variant)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
