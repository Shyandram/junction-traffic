import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createQueueWaitingAreaScenario } from "./corridor-waiting-area-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

export function createWaitingTransferScenario(transfer) {
  const scenario = createQueueWaitingAreaScenario(false);
  const [box] = scenario.map.waiting_areas;
  box.polygon_m = [[5.9, 0, 0], [11.1, 0, 0], [11.1, 8, 0], [5.9, 8, 0]];
  box.channels[0].slot_centers_m = [[7, 3, 0]];
  box.channels[1].slot_centers_m = [[10, 6, 0]];
  if (transfer) box.in_box_transfer = { from_channel_id: "west", to_channel_id: "east" };
  scenario.arrivals = [{ ...scenario.arrivals[0], id: "rider",
    route_lane_ids: ["feeder", "approach", "holding", "out", "sink"] }];
  scenario.closures = [{ lane_id: "out", tick: 95, until_tick: 453 }];
  scenario.manifest.scenario_id = `synthetic-waiting-${transfer ? "transfer" : "fixed-row"}`;
  scenario.manifest.source = { dataset: "synthetic", recording_id: scenario.manifest.scenario_id };
  return scenario;
}

function measure(scenario) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, sweptActor: () => true });
  const events = [];
  let max_transfer_speed_mps = 0, last_lane_id;
  const initial = world.reset(scenario);
  audit.step(initial.agents);
  for (let index = 0; index < scenario.manifest.duration_ticks; index++) {
    const { observation, events: found } = world.step();
    for (const event of found) if (event.agent_id === "rider" && (event.type.startsWith("box_") || event.type === "despawn")) events.push(event);
    const rider = observation.agents.find(row => row.id === "rider");
    last_lane_id = rider?.lane_id ?? last_lane_id;
    if (rider?.waiting_area_transfer) max_transfer_speed_mps = Math.max(max_transfer_speed_mps, Math.hypot(...rider.velocity_mps));
    audit.step(observation.agents);
  }
  requireValid(events.filter(row => row.type === "despawn").length === 1 && last_lane_id === "sink", "The rider must reach the original destination");
  return { demand_sha256: createHash("sha256").update(JSON.stringify(scenario.arrivals)).digest("hex"),
    events, last_lane_id, max_transfer_speed_mps, footprint_audit: audit.result() };
}

export function compareWaitingTransfers() {
  return { study: "synthetic-in-box-transfer-v1", step_ns: 100_000_000,
    cases: { "fixed-row": measure(createWaitingTransferScenario(false)), transfer: measure(createWaitingTransferScenario(true)) } };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    requireValid(values.export !== undefined || values.case === undefined, "Use --case with --export");
    if (values.export === undefined) console.log(JSON.stringify(report = compareWaitingTransfers(), null, 2));
    else {
      const selected = values.case ?? "transfer";
      requireValid(["fixed-row", "transfer"].includes(selected), "Choose fixed-row or transfer");
      console.log(await writeCorridorPackage(createWaitingTransferScenario(selected === "transfer"), values.export));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareWaitingTransfers(), "cases", values.case ?? "transfer")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
