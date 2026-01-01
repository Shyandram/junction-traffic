import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { corridorVehicleSpacing, CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";
import { requireValid } from "./road-map.mjs";

const CAR_LENGTH_M = corridorVehicleFootprint("car").length_m; // the corridor car, rear at s = 0 when the front is here

const variants = ["shared", "separate"];
const step = 100_000_000;

export function createBicycleDemo(variant) {
  requireValid(variants.includes(variant), "Expected a shared or separate bicycle route");
  const lane = (id, y, width_m, allowed_types) => ({ id, centerline_m: [[0, y, 0], [100, y, 0]], width_m, allowed_types, successors: [] });
  const cycleRoute = variant === "shared" ? "road" : "cycleway";
  return {
    manifest: { schema_version: "0.1", scenario_id: `bicycle-${variant}`, site_id: "synthetic-bicycle-corridor",
      coordinate_frame: { axes: "ENU" }, step_ns: step, duration_ticks: 450, closed_loop: { model: "lane-following-v1" },
      source: { dataset: "synthetic", recording_id: variant } },
    map: { topology_version: "connected-3d-v1", lanes: [lane("road", 0, 3.5, ["car", "bicycle"]), lane("cycleway", 4, 2, ["bicycle"])],
      movements: [], stop_lines: [], signal_groups: [] },
    arrivals: [
      { id: "bike", type: "bicycle", tick: 1, start_lane_id: cycleRoute, end_lane_id: cycleRoute,
        entry_front_s_m: 21, entry_speed_mps: 4, desired_mps: 4 },
      { id: "car", type: "car", tick: 16, start_lane_id: "road", end_lane_id: "road",
        entry_front_s_m: CAR_LENGTH_M, entry_speed_mps: 9, desired_mps: 10 },
    ],
  };
}

function measure(variant) {
  const world = new CorridorWorld();
  world.reset(createBicycleDemo(variant));
  const exits = {}, minGap = corridorVehicleSpacing("car").gap_m;
  let closest = Infinity, followTicks = 0, frame;
  do {
    frame = world.step();
    const bike = frame.observation.agents.find(row => row.id === "bike");
    const car = frame.observation.agents.find(row => row.id === "car");
    if (bike && car && bike.lane_id === car.lane_id) {
      closest = Math.min(closest, bike.s_m - car.s_m - (bike.length_m + car.length_m) / 2);
      if (car.velocity_mps[0] < 9) followTicks++;
    }
    for (const { type, reason, agent_id, tick } of frame.events) {
      if (type === "despawn" && reason === "route_completed") exits[agent_id] = tick;
    }
  } while (!frame.done);
  requireValid(Object.keys(exits).length === 2 && (variant === "shared" ? Number.isFinite(closest) && closest >= minGap - 1e-8 : closest === Infinity),
    `Trip completion or following clearance failed for ${variant}`);
  return { variant, exit_ticks: exits, exit_s: Object.fromEntries(Object.entries(exits).map(([id, tick]) => [id, tick * step / 1e9])),
    min_shared_gap_m: Number.isFinite(closest) ? closest : null, car_below_approach_speed_shared_ticks: followTicks };
}

export function compareBicycleRoutes() {
  const shared = measure("shared"), separate = measure("separate");
  return { shared, separate, shared_car_delay_s: (shared.exit_ticks.car - separate.exit_ticks.car) * step / 1e9 };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { export: { type: "string" }, variant: { type: "string", default: "shared" }, ...resultJsonOption } });
    let report;
    if (values.export === undefined) console.log(JSON.stringify(report = compareBicycleRoutes(), null, 2));
    else console.log(await writeCorridorPackage(createBicycleDemo(values.variant), values.export));
    // An export is one variant, so its result is that variant's measurement.
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: () => report ?? measure(values.variant) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
