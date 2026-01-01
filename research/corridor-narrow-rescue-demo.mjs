import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { createNarrowRoadDemo } from "./corridor-narrow-road-demo.mjs";
import { createPassingBayScene } from "./corridor-passing-bay-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const variants = ["inactive", "warned", "unaware", "late", "siren-only", "blocked"];

export function createNarrowRescueReplay(variant) {
  if (variant === "joint-rescue") return createJointRescueReplay();
  requireValid(variants.includes(variant), `Expected one of ${variants.join(", ")}`);
  const scenario = createNarrowRoadDemo("slope-uphill");
  Object.assign(scenario.manifest, { scenario_id: `narrow-rescue-${variant}`, source: { dataset: "synthetic", recording_id: variant } });
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const points = [...scenario.map.lanes.flatMap(lane => lane.centerline_m),
    ...scenario.map.movements.flatMap(movement => movement.path_m)];
  for (const point of points) point[2] = 8 + (point[2] - 8) / 4;
  scenario.map.single_lane_sections[0].response_priority_roles = ["ambulance"];
  scenario.emergency_response = { default_reaction_ticks: 2,
    driver_profiles: variant === "unaware" ? [{ agent_id: "far", vision: false, hearing: false }] : [] };
  const reopen_tick = variant === "blocked" ? 125 : null;
  if (reopen_tick !== null) scenario.closures = [{ lane_id: "west-out", tick: 0, until_tick: reopen_tick }];

  const arrivals = scenario.arrivals.map(({ tick, ...row }) => row.id === "near" ? { ...row, response_role: "ambulance" } : row);
  scenario.arrivals = [];
  const activation_tick = variant === "inactive" ? null : variant === "late" ? 50 : 1;
  return runRescue(variant, scenario, new Map([[1, arrivals]]), activation_tick, reopen_tick, 2, 2);
}

function createJointRescueReplay() {
  const scenario = createPassingBayScene("clear", 20);
  Object.assign(scenario.manifest, { scenario_id: "narrow-rescue-joint", duration_ticks: 1000,
    source: { dataset: "synthetic", recording_id: "joint-rescue" } });
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  for (const section of scenario.map.single_lane_sections) {
    Object.assign(section, { joint_control_id: "both-narrows", response_priority_roles: ["ambulance"] });
  }
  scenario.emergency_response = { auditory_range_m: 180, default_reaction_ticks: 2 };
  const [eastbound, westbound] = scenario.arrivals.map(({ tick, ...row }) => row);
  scenario.arrivals = [];
  const arrivals = new Map([
    [1, [{ ...westbound, id: "clearing" }]],
    [26, [{ ...eastbound, id: "near", response_role: "ambulance" }]],
    [43, [{ ...westbound, id: "far" }]],
  ]);
  return runRescue("joint-rescue", scenario, arrivals, 26, null, 6, 3);
}

function runRescue(variant, scenario, arrivalsByTick, activation_tick, reopen_tick, entryCount, exitCount) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const actions = [], events = [], exits = {};
  const audit = createCorridorFootprintAudit({ includeMovements: true, includeSameSection: true, sweptActor: () => true });
  let requested = 0;
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const arrivals = arrivalsByTick.get(tick);
    const input = { target_tick: tick, ...(arrivals && { arrivals }), ...(tick === activation_tick && {
      emergency_signals: [{ agent_id: "near", active: true, lights: variant !== "siren-only", siren: true }],
    }) };
    const frame = world.step(input);
    actions.push(input);
    events.push(...frame.events);
    audit.step(frame.observation.agents);
    for (const exit of frame.boundary.exited) exits[exit.id] = exit.tick;
    requested += frame.boundary.requested.length;
    const pending = Object.values(frame.observation.pending).reduce((sum, count) => sum + count, 0);
    requireValid(pending + frame.observation.agents.length + Object.keys(exits).length === requested,
      `Unbalanced narrow rescue demand at step ${tick}`);
  }
  const entries = events.filter(event => event.type === "single_lane_enter");
  const priority = events.find(event => event.type === "single_lane_response_priority" && event.agent_id === "near") ?? null;
  const ready_tick = events.find(event => event.type === "emergency_driver_ready" && event.agent_id === "far")?.tick ?? null;
  const footprints = audit.result();
  requireValid(entries.length === entryCount && Object.keys(exits).length === exitCount, `Unexpected narrow rescue result for ${variant}`);
  return { scenario, actions, result: { variant, activation_tick, ready_tick, reopen_tick, entries, exits, priority, footprints } };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, variant: { type: "string" }, export: { type: "string" } } });
    if (values.export === undefined) console.log(JSON.stringify(report = values.variant === undefined ?
      variants.map(variant => createNarrowRescueReplay(variant).result) : createNarrowRescueReplay(values.variant).result, null, 2));
    else {
      const { scenario, actions } = createNarrowRescueReplay(values.variant ?? "warned");
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(createNarrowRescueReplay(values.variant ?? "warned"), "result")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
