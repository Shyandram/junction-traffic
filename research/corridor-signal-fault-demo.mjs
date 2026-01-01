import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createTaiwanJunctionDemoScenario } from "./corridor-taiwan-junction-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const cases = {
  normal: [], dark: [["major-signal", "dark"]], "stuck-red": [["major-signal", "stuck_red"]],
  "stuck-green": [["major-signal", "stuck_green"]], "all-dark": [["major-signal", "dark"], ["minor-signal", "dark"]],
};
const recoveryCases = ["unmanaged-recovery", "cutoff-recovery", "flash-recovery"];
const start = 180;
const end = 450;

export function createSignalFaultScenario(name, behaviourLegacy) {
  const recovery = recoveryCases.includes(name);
  requireValid(Object.hasOwn(cases, name) || recovery, `Expected --case ${[...Object.keys(cases), ...recoveryCases].join(" | ")}`);
  const scenario = createTaiwanJunctionDemoScenario("steady");
  delete scenario.map.yield_rules;
  scenario.manifest.scenario_id = `synthetic-signal-fault-${name}`;
  if (behaviourLegacy !== undefined) scenario.manifest.closed_loop.behaviour_legacy = behaviourLegacy; // tests pin both flag sets (G27 1b)
  scenario.manifest.source.recording_id = name;
  const faults = recovery ? cases["stuck-green"] : cases[name];
  if (faults.length) scenario.signalFaults = faults.map(([signal_group_id, kind]) => ({
    id: `${signal_group_id}:${kind}`, signal_group_id, kind, tick: start, until_tick: end,
  }));
  if (recovery) scenario.arrivals.push({ ...scenario.arrivals[4], id: "major-at-recovery", tick: 446 });
  if (name === "cutoff-recovery" || name === "flash-recovery") {
    const flash = name === "flash-recovery";
    scenario.map.signal_fail_safes = [{ id: "town-cabinet", detection_ticks: 20, recovery_all_red_ticks: 30,
      fallback_displays: { "major-signal": flash ? "flashing_yellow" : "off", "minor-signal": flash ? "flashing_red" : "off" } }];
  }
  return scenario;
}

function measure(scenario) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true });
  const seconds = tick => tick * scenario.manifest.step_ns / 1e9;
  const passes = [], lifecycle = [];
  let completed = 0, conflicting_wait_steps = 0;
  let previous = world.reset(scenario);
  let frame;
  do {
    frame = world.step();
    audit.step(frame.observation.agents);
    conflicting_wait_steps += frame.observation.agents.filter(row => row.wait_reason === "conflict").length;
    for (const event of frame.events) {
      if (event.type === "signal_pass" || event.type === "junction_pass") passes.push({ agent_id: event.agent_id,
        type: event.type, time_s: seconds(event.tick), displayed_state: previous.signals[event.signal_group_id].state,
        commanded_state: event.commanded_signal_state ?? previous.signals[event.signal_group_id].state });
      if (event.type === "signal_fault_started" || event.type === "signal_fault_cleared" || event.type === "signal_fail_safe_phase") lifecycle.push(event);
      if (event.type === "despawn" && event.reason === "route_completed") completed++;
    }
    previous = frame.observation;
  } while (!frame.done);
  return { completed, passes, lifecycle, conflicting_wait_steps, footprints: audit.result() };
}

export function compareSignalFaults({ recovery = false, behaviourLegacy } = {}) {
  const scenarios = (recovery ? recoveryCases : Object.keys(cases)).map(name => createSignalFaultScenario(name, behaviourLegacy));
  const demand = JSON.stringify(scenarios[0].arrivals);
  requireValid(scenarios.every(item => JSON.stringify(item.arrivals) === demand), "Signal fault cases require identical demand");
  return { study: recovery ? "synthetic-signal-fail-safe-v1" : "synthetic-signal-faults-v1", fault_window_s: [18, 45], requested: scenarios[0].arrivals.length,
    demand_sha256: createHash("sha256").update(demand).digest("hex"),
    cases: Object.fromEntries(scenarios.map(item => [item.manifest.source.recording_id, measure(item)])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" }, "compare-recovery": { type: "boolean" } } });
    requireValid(values.case === undefined || values.export !== undefined, "Use --case with --export");
    requireValid(!values["compare-recovery"] || values.export === undefined, "Use --compare-recovery without an export");
    if (values.export === undefined) console.log(JSON.stringify(report = compareSignalFaults({ recovery: values["compare-recovery"] }), null, 2));
    else console.log(await writeCorridorPackage(createSignalFaultScenario(values.case ?? "stuck-green"), values.export));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : (c => pick(compareSignalFaults({ recovery: c.endsWith("-recovery") }), "cases", c))(values.case ?? "stuck-green")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
