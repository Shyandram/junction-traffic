import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const variants = ["clear", "blocked"];

export function createPassingBayScene(variant = "clear", bayLength = 55) {
  requireValid(variants.includes(variant), "Expected a clear or blocked passing bay");
  const point = (x, y = 0) => [x, y, 0];
  const west = -52, east = bayLength + 52;
  const approach = (x, direction, side) => [point(x + direction * 52, side * 2.5), point(x + direction * 8, side * 2.5), point(x)];
  const bay = side => [point(0), point(8, side * 2.5), point(bayLength - 8, side * 2.5), point(bayLength)];
  const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, successors, width_m: 3.5, road_class: "rural",
    allowed_types: ["car", "heavy_vehicle", "articulated_vehicle"] });
  const lanes = [lane("west-in", approach(west, -1, -1), ["bay-east"]), lane("west-out", approach(west, -1, 1).reverse()),
    lane("bay-east", bay(-1), ["east-out"]), lane("bay-west", bay(1).reverse(), ["west-out"]),
    lane("east-in", approach(east, 1, 1), ["bay-west"]), lane("east-out", approach(east, 1, -1).reverse())];
  const movement = (id, incoming_lane_id, outgoing_lane_id, from, to) => ({ id, incoming_lane_id, outgoing_lane_id,
    path_m: [point(from), point(to)] });
  const movements = [movement("west-east", "west-in", "bay-east", west, 0), movement("west-west", "bay-west", "west-out", 0, west),
    movement("east-east", "bay-east", "east-out", bayLength, east), movement("east-west", "east-in", "bay-west", east, bayLength)];
  const single_lane_sections = ["west", "east"].map(id => ({ id, movement_ids: [`${id}-east`, `${id}-west`],
    control_source: "uncontrolled", yield_setback_m: 11, exit_clearance_m: 9, approach_distance_m: 22, clearance_ticks: 2 }));
  const roadside_stops = variant === "blocked" ? [{ id: "bay-obstruction", lane_id: "bay-east", type: "car",
    s_m: 12, lateral_offset_m: 0, kind: "obstruction", clear_tick: 240 }] : [];
  return { manifest: { schema_version: "0.1", scenario_id: `passing-bay-${variant}`, site_id: "synthetic-narrow-road",
    coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: 650, closed_loop: { model: "lane-following-v1" },
    source: { dataset: "synthetic", recording_id: variant } },
  map: { topology_version: "connected-3d-v1", lanes, movements, single_lane_sections, roadside_stops, stop_lines: [], signal_groups: [] },
  arrivals: [["eastbound", "west-in", "east-out"], ["westbound", "east-in", "west-out"]].map(([id, start_lane_id, end_lane_id]) => ({
    id, type: "car", tick: 1, start_lane_id, end_lane_id, entry_front_s_m: 32, desired_mps: 7, entry_speed_mps: 7,
  })) };
}

function measure(variant) {
  const world = new CorridorWorld();
  world.reset(createPassingBayScene(variant));
  const entries = [], exits = {};
  let pairedBayTicks = 0, overlapTicks = 0, frame;
  do {
    frame = world.step();
    const drivers = frame.observation.agents.filter(row => row.id === "eastbound" || row.id === "westbound");
    const [a, b] = drivers;
    if (a && b) {
      if (a.lane_id === "bay-east" && b.lane_id === "bay-west" || a.lane_id === "bay-west" && b.lane_id === "bay-east") pairedBayTicks++;
      if (footprintsOverlap(footprint(a), footprint(b))) overlapTicks++;
    }
    for (const event of frame.events) {
      if (event.type === "single_lane_enter") entries.push({ id: event.agent_id, section_id: event.section_id, tick: event.tick });
      if (event.type === "despawn" && event.reason === "route_completed") exits[event.agent_id] = event.tick;
    }
  } while (!frame.done);
  requireValid(Object.keys(exits).length === 2 && entries.length === 4 && overlapTicks === 0, `Invalid passing bay result for ${variant}`);
  return { variant, entries, exits, paired_bay_ticks: pairedBayTicks, footprint_overlap_ticks: overlapTicks };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, variant: { type: "string", default: "clear" }, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = variants.map(measure), null, 2));
    else console.log(await writeCorridorPackage(createPassingBayScene(values.variant), values.export));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(values.variant)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
