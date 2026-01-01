import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRedPedestrianScenario } from "./corridor-red-pedestrian-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const cases = ["baseline", "attentive", "distracted", "occluded", "delayed"];
const driverId = "ground-car";
const runnerId = "runner";

export function createDriverResponseScenario({ condition = "attentive", attentionGaps,
  reaction = condition === "delayed" ? 11 : 4, period = 3 } = {}) {
  requireValid(cases.includes(condition), `Unknown driver response condition: ${condition}`);
  const scenario = createRedPedestrianScenario("early-red");
  scenario.manifest.scenario_id = `driver-response-${condition}`;
  scenario.manifest.source.recording_id = condition;
  scenario.arrivals[0].entry_front_s_m = 28;
  scenario.arrivals[1].tick = 190;
  scenario.arrivals[1].entry_front_s_m = 25;
  scenario.signalIntervals = scenario.signalIntervals.filter(row => row.signal_group_id === "walk");
  scenario.signalIntervals.push({ signal_group_id: "town", state: "green", tick: 0, until_tick: 601, source: "synthetic" });
  scenario.driver_visibility = { observers: [{ id: "driver-eyes", agent_id: driverId, target_ids: [runnerId],
    eye_offset_m: [0.3, 0, 1.2], range_m: 65, half_fov_rad: Math.PI / 3, period_ticks: period }] };
  if (condition === "occluded") scenario.driver_visibility.obstacles = [{ id: "roadside-screen",
    min_m: [-7, -3.6, 0], max_m: [-4.5, -1.05, 2.7] }];
  if (condition !== "baseline") scenario.driver_response = { profiles: [{ agent_id: driverId, observer_id: "driver-eyes",
    target_ids: [runnerId], reaction_ticks: reaction, max_speed_mps: 4, hold_ticks: 19,
    attention_gaps: attentionGaps ?? (condition === "distracted" ? [{ tick: 201, until_tick: 208 }] : []) }] };
  return scenario;
}

function measure(scenario) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeCrosswalks: true });
  const result = { first_visible_tick: null, first_notice_tick: null, first_response_tick: null, first_driver_brake_tick: null,
    first_follower_brake_tick: null, first_crossing_wait_tick: null, completed_vehicles: 0 };
  world.reset(scenario);
  let frame;
  do {
    frame = world.step();
    const { observation, applied_actions, events } = frame;
    const { tick, agents, driver_visibility } = observation;
    audit.step(agents);
    if (driver_visibility.some(row => row.targets.some(target => target.status === "visible"))) result.first_visible_tick ??= tick;
    if (applied_actions[driverId]?.driver_response_speed_cap_mps !== undefined) result.first_response_tick ??= tick;
    if (applied_actions[driverId]?.acceleration_mps2 < -1e-8) result.first_driver_brake_tick ??= tick;
    if (applied_actions["follower-car"]?.acceleration_mps2 < -1e-8) result.first_follower_brake_tick ??= tick;
    if (agents.some(agent => agent.id === driverId && agent.wait_reason === "pedestrian_crossing")) result.first_crossing_wait_tick ??= tick;
    for (const event of events) {
      if (event.type === "driver_hazard_noticed") result.first_notice_tick ??= event.decision_tick;
      if (event.type === "despawn" && event.agent_type === "car") result.completed_vehicles++;
    }
  } while (!frame.done);
  return { ...result, overlapping_frames: audit.result().overlapping_frames };
}

export function compareDriverResponse() {
  return { study: "synthetic-driver-response-v1", step_ns: 100_000_000,
    cases: Object.fromEntries(cases.map(condition => [condition, measure(createDriverResponseScenario({ condition }))])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, condition: { type: "string" }, export: { type: "string" } } });
    requireValid(values.condition === undefined || values.export !== undefined, "Use --condition with --export");
    if (values.export === undefined) console.log(JSON.stringify(report = compareDriverResponse(), null, 2));
    else console.log(JSON.stringify({ manifest: await writeCorridorPackage(
      createDriverResponseScenario({ condition: values.condition }), values.export) }));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareDriverResponse(), "cases", values.condition ?? "attentive")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
