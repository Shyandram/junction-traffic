import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createShoulderReentryScenario } from "./corridor-shoulder-reentry.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const variants = ["normal", "shoulder", "bay", "no-refuge"];
const mainRoute = ["approach", "mainline", "outlet"];

function createReplay(variant) {
  if (!variants.includes(variant)) throw new Error(`Unknown pullover variant: ${variant}`);
  const { scenario, actions } = createShoulderReentryScenario("open");
  scenario.manifest.scenario_id = `emergency-pullover-${variant}`;
  const main = actions[0].arrivals[0];
  main.route_lane_ids = mainRoute;
  actions[33].arrivals = [{ ...main, id: "follower", entry_speed_mps: 12 }];
  if (variant === "shoulder") scenario.map.emergency_pullovers = [{ id: "right-shoulder", entry_lane_id: "approach",
    refuge_lane_id: "shoulder", stop_front_s_m: 40 }];
  if (variant === "bay") {
    const approach = scenario.map.lanes.find(row => row.id === "approach");
    approach.successors.push("bay");
    scenario.map.lanes.push({ id: "bay", road_class: "refuge", centerline_m: [[115, -5, 0], [141, -5, 0]],
      width_m: 3.2, allowed_types: ["car"], successors: [] });
    scenario.map.movements.push({ id: "pull-into-bay", incoming_lane_id: approach.id, outgoing_lane_id: "bay",
      path_m: [[70, 0, 0], [81, -0.6, 0], [103, -4.4, 0], [115, -5, 0]] });
    scenario.map.emergency_pullovers = [{ id: "tunnel-bay", entry_lane_id: approach.id,
      refuge_lane_id: "bay", stop_front_s_m: 20 }];
  }
  if (variant !== "normal") actions[19].vehicle_failures = [{ agent_id: main.id, max_speed_mps: 8 }];
  return { scenario, actions };
}

function measure(variant) {
  const { scenario, actions } = createReplay(variant);
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true, sweptActor: row => row.id === "recovering" });
  world.reset(scenario);
  let onset = null, stop = null, requested = 0, follower_wait_ticks = 0;
  const exits = {};
  for (const action of actions) {
    const frame = world.step(action);
    audit.step(frame.observation.agents);
    requested += frame.boundary.requested.length;
    for (const { id, tick } of frame.boundary.exited) exits[id] = tick;
    for (const event of frame.events) {
      if (event.type === "vehicle_failure") onset = event;
      if (event.type === "vehicle_failure_stop") stop = event;
    }
    if (frame.observation.agents.some(row => row.id === "follower" && row.wait_reason === "queue")) follower_wait_ticks++;
    const { agents, pending, tick } = frame.observation;
    if (requested !== Object.keys(exits).length + agents.length + pending.car) throw new Error(`Unbalanced emergency demand at step ${tick}`);
  }
  return { onset, stop, exits, follower_wait_ticks, sweep: audit.result().swept_actors };
}

export function compareEmergencyPullovers() {
  return Object.fromEntries(variants.map(variant => [variant, measure(variant)]));
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, variant: { type: "string" }, export: { type: "string" } } });
    if (values.export === undefined) {
      if (values.variant !== undefined) throw new Error("Use --variant with --export");
      console.log(JSON.stringify(report = compareEmergencyPullovers(), null, 2));
    } else {
      const { scenario, actions } = createReplay(values.variant ?? "shoulder");
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(action => JSON.stringify(action)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareEmergencyPullovers(), values.variant ?? "shoulder")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
