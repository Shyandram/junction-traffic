import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { SYNCHRONOUS_BOUNDARY } from "./corridor-boundary.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { readJson } from "./scene-input.mjs";
import { indexSignals, intervalAt } from "./signal-timeline.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const fixture = new URL("./fixtures/place-a05/", import.meta.url);

function run(scenario, actions) {
  const world = new CorridorWorld();
  const departures = new Map();
  const crossings = [];
  let requested = 0;
  let entered = 0;
  let last;
  world.reset(scenario);
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    last = world.step(actions?.[tick - 1]);
    if (last.boundary) {
      requested += last.boundary.requested.length;
      entered += last.boundary.entered.length;
      for (const { id } of last.boundary.exited) departures.set(id, tick);
    }
    for (const { type, agent_id, movement_id } of last.events) {
      if (!last.boundary) {
        if (type === "arrival_requested") requested++;
        if (type === "spawn") entered++;
        if (type === "despawn") departures.set(agent_id, tick);
      }
      if (type === "signal_pass") crossings.push([agent_id, movement_id, tick]);
    }
    const pending = Object.values(last.observation.pending).reduce((total, count) => total + count, 0);
    requireValid(requested === entered + pending && entered === departures.size + last.observation.agents.length,
      `A05 boundary demand conservation failed at tick ${tick}`);
  }
  return { requested, entered, departures, crossings, steps: last.observation.tick };
}

async function compare(output) {
  const { area } = selectSite("25.006206,121.312167", 150);
  const [snapshot, sourceRecord] = await Promise.all([readFile(new URL("osm.json", fixture)), readJson(new URL("sources.json", fixture))]);
  const baseline = createApproximateSiteScenario(planSiteScenario(snapshot, area, { sourceRecord }), { seed: 42, trips: 12 });
  const boundary = structuredClone(baseline);
  boundary.manifest.scenario_id += "-boundary";
  const external_signal_group_ids = baseline.map.signal_groups.map(({ id }) => id);
  Object.assign(boundary.manifest.closed_loop, { external_flow: true, boundary_exchange: SYNCHRONOUS_BOUNDARY, external_signal_group_ids });
  boundary.arrivals = [];
  const signalGroups = indexSignals(baseline.signalIntervals, external_signal_group_ids);
  const arrivalsByTick = Map.groupBy(baseline.arrivals, request => request.tick);
  const log = Array.from({ length: baseline.manifest.duration_ticks }, (_, index) => {
    const target_tick = index + 1;
    const signals = Object.fromEntries([...signalGroups].map(([id, rows]) => [id, intervalAt(rows, target_tick)?.state ?? "unknown"]));
    const arrivals = arrivalsByTick.get(target_tick)?.map(request => ({ ...request,
      entry_front_s_m: request.entry_front_s_m ?? corridorVehicleFootprint(request.type).length_m }));
    return { target_tick, signals, ...(arrivals && { arrivals }) };
  });
  const control = run(baseline);
  const candidate = run(boundary, log);
  requireValid(candidate.departures.size === control.departures.size && candidate.departures.size === baseline.arrivals.length,
    "Expected all A05 benchmark trips to finish");
  const signal_passages_identical = JSON.stringify(candidate.crossings) === JSON.stringify(control.crossings);
  requireValid(signal_passages_identical, "Expected identical A05 signal passage timing");
  const max_exit_shift_s = Math.max(...[...control.departures].map(([id, tick]) => Math.abs(tick - candidate.departures.get(id)))) *
    baseline.manifest.step_ns / 1e9;
  const result = { experiment: "a05-synchronous-boundary", steps: candidate.steps, lanes: boundary.map.lanes.length,
    external_signals: external_signal_group_ids.length, requested: candidate.requested, entered: candidate.entered,
    exited: candidate.departures.size, signal_passages: candidate.crossings.length, signal_passages_identical, max_exit_shift_s };
  if (output !== undefined) {
    result.manifest = await writeCorridorPackage(boundary, output);
    result.actions_log = join(output, "actions.jsonl");
    await writeFile(result.actions_log, log.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
  }
  return result;
}

try {
  const { values } = parseArgs({ options: { export: { type: "string" }, ...resultJsonOption } });
  const result = await compare(values.export);
  console.log(JSON.stringify(result, null, 2));
  // The package is the boundary run this comparison measured (its file paths are not metrics).
  await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: () => result,
    units: { steps: "tick", lanes: "count", external_signals: "count", requested: "count", entered: "count", exited: "count",
      signal_passages: "count" } });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
