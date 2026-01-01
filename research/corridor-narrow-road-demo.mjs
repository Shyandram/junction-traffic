import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createResponseScene } from "./corridor-response-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const variants = ["separated", "meeting", "slope-neutral", "slope-uphill", "slope-occupied"];

export function createNarrowRoadDemo(variant) {
  requireValid(variants.includes(variant), `Expected one of ${variants.join(", ")}`);
  const scene = createResponseScene();
  Object.assign(scene.manifest, { scenario_id: `narrow-road-${variant}`, site_id: "synthetic-uncontrolled-narrow-road",
    duration_ticks: 500, closed_loop: { model: "lane-following-v1" }, source: { dataset: "synthetic", recording_id: variant } });
  scene.map.lanes = scene.map.lanes.filter(row => row.id.endsWith("-in") || row.id.endsWith("-out"));
  Object.assign(scene.map.single_lane_sections[0], { control_source: "uncontrolled", yield_setback_m: 9, approach_distance_m: 25 });
  if (variant.startsWith("slope-")) {
    const incline = ([x, y, z]) => [x, y, z + 0.12 * Math.max(0, Math.min(52, x))];
    for (const lane of scene.map.lanes) lane.centerline_m = lane.centerline_m.map(incline);
    for (const movement of scene.map.movements) movement.path_m = movement.path_m.map(incline);
    if (variant !== "slope-neutral") scene.map.single_lane_sections[0].priority_rule = "uphill";
  }
  scene.arrivals = [
    { id: "far", tick: variant === "separated" ? 160 : variant === "slope-occupied" ? 52 : 1, type: "car", start_lane_id: "west-in", end_lane_id: "east-out",
      entry_front_s_m: 39, entry_speed_mps: 8, desired_mps: 9 },
    { id: "near", tick: 1, type: "car", start_lane_id: "east-in", end_lane_id: "west-out",
      entry_front_s_m: 49, entry_speed_mps: 8, desired_mps: 9 },
  ];
  return scene;
}

function measure(variant) {
  const world = new CorridorWorld();
  const model = createNarrowRoadDemo(variant);
  world.reset(model);
  const entries = [], completed = {};
  let farStoppedTicks = 0, overlapFrames = 0, frame;
  do {
    frame = world.step();
    const [a, b] = frame.observation.agents;
    if (a && b && footprintsOverlap(footprint(a), footprint(b))) overlapFrames++;
    if (frame.observation.agents.some(row => row.id === "far" && row.wait_reason === "single_lane_yield")) farStoppedTicks++;
    for (const event of frame.events) {
      if (event.type === "single_lane_enter") entries.push({ id: event.agent_id, tick: event.tick });
      if (event.type === "despawn" && event.reason === "route_completed") completed[event.agent_id] = event.tick;
    }
  } while (!frame.done);
  requireValid(Object.keys(completed).length === 2 && entries.length === 2 && overlapFrames === 0, `Unexpected narrow-road result for ${variant}`);
  const farRequest = model.arrivals[0].tick;
  return { variant, entries, completed, footprint_overlap_frames: overlapFrames, far_travel_time_s: (completed.far - farRequest) / 10,
    far_stopped_s: farStoppedTicks / 10, near_travel_time_s: (completed.near - model.arrivals[1].tick) / 10 };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, variant: { type: "string", default: "meeting" }, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = variants.map(measure), null, 2));
    else console.log(await writeCorridorPackage(createNarrowRoadDemo(values.variant), values.export));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(values.variant)),
      // completed[agent_id] = event.tick on route_completed: each agent's completion tick.
      units: { completed: "tick" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
