import { parseArgs } from "node:util";

import { createFlashingDemoScenario } from "./corridor-flashing-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { PERMISSIVE_GREEN } from "./signal-timeline.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const cases = ["permissive", "protected", "priority-red"];

export function createPermissiveGreenDemo(variant) {
  requireValid(cases.includes(variant), "Expected permissive, protected, or priority-red");
  const scene = createFlashingDemoScenario("steady");
  const id = `synthetic-permissive-green-${variant}`;
  Object.assign(scene.manifest, { scenario_id: id, duration_ticks: 350, source: { dataset: "synthetic", recording_id: id } });
  scene.map.yield_rules[0].when_signal = PERMISSIVE_GREEN;
  scene.map.yield_rules[0].min_gap_s = 4.5;
  const minor = variant === "protected" ? "green" : PERMISSIVE_GREEN;
  const signal = (signal_group_id, state, tick, until_tick) => ({ signal_group_id, state, tick, until_tick, source: "synthetic controller" });
  scene.signalIntervals = [signal("minor-signal", minor, 0, 351), ...(variant === "priority-red" ?
    [signal("major-signal", "red", 0, 140), signal("major-signal", "green", 140, 351)] : [signal("major-signal", "green", 0, 351)])];
  scene.arrivals = [
    { id: "major", type: "motorcycle", tick: 1, start_lane_id: "west", end_lane_id: "east", entry_front_s_m: 25, entry_speed_mps: 8, desired_mps: 8 },
    { id: "minor", type: "car", tick: 1, start_lane_id: "south", end_lane_id: "north", entry_front_s_m: 39, entry_speed_mps: 6, desired_mps: 6 },
  ];
  return scene;
}

function measure(variant) {
  const world = new CorridorWorld();
  const scenario = createPermissiveGreenDemo(variant);
  world.reset(scenario);
  const passes = [];
  let yieldWaits = 0;
  let frame;
  do {
    frame = world.step();
    for (const event of frame.events) {
      if (event.type === "signal_pass") passes.push({ id: event.agent_id, tick: event.tick, state: event.signal_state ?? "green" });
      if (event.type === "yield_wait") yieldWaits++;
    }
  } while (!frame.done);
  return { variant, passes, yield_wait_events: yieldWaits };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, variant: { type: "string", default: "permissive" }, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = cases.map(measure), null, 2));
    else console.log(await writeCorridorPackage(createPermissiveGreenDemo(values.variant), values.export));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(values.variant)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
