import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createAllWayStopDemoScenario } from "./corridor-all-way-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const caseNames = ["fixed", "alternating"];
const lastRequestTick = 4_800;
const durationTicks = 12_000;
const inlets = [
  { id: "west", priority: "major", exit: "west:out", headway: 48, first: 1 },
  { id: "east", priority: "major", exit: "east:out", headway: 48, first: 24 },
  { id: "north", priority: "minor", exit: "west:out", headway: 50, first: 5 },
];

export function createJunctionCongestionScenario(name) {
  requireValid(caseNames.includes(name), "Expected fixed or alternating junction case");
  const { map, manifest } = createAllWayStopDemoScenario("simultaneous");
  delete map.stop_controls;
  delete map.all_way_stops;
  const removedLanes = new Set(["south:in", "south:out", "north:out"]);
  map.lanes = map.lanes.filter(lane => !removedLanes.has(lane.id));
  map.stop_lines = map.stop_lines.filter(line => !removedLanes.has(line.lane_id));
  map.movements = map.movements.filter(movement => !removedLanes.has(movement.incoming_lane_id));
  const turn = map.movements.find(movement => movement.id === "north:through");
  const exit = map.lanes.find(lane => lane.id === "west:out");
  Object.assign(turn, { id: "north:left", outgoing_lane_id: exit.id,
    path_m: [turn.path_m[0], [-1.75, 0, 0], [0, -1.75, 0], exit.centerline_m[0]],
    conflict_movement_ids: ["west:through", "east:through"] });
  const northLane = map.lanes.find(lane => lane.id === "north:in");
  northLane.successors = [exit.id];
  for (const lane of map.lanes) lane.allowed_types.push("motorcycle");
  for (const [id, axis, start] of [["west:in", 0, -180], ["east:in", 0, 180], ["north:in", 1, 180]]) {
    map.lanes.find(lane => lane.id === id).centerline_m[0][axis] = start;
  }
  map.unsignalized_junctions = [{ id: "town-t", rule: "tw_article_102",
    approaches: inlets.map(({ id, priority }) => ({ lane_ids: [`${id}:in`], road_priority: priority })),
    movements: map.movements.map(movement => ({ movement_id: movement.id, turn: movement === turn ? "left" : "through" })),
    ...(name === "alternating" && { congestion_alternation: {} }) }];
  const arrivals = [];
  for (const { id, exit: end, headway, first } of inlets) {
    for (let tick = first, index = 0; tick <= lastRequestTick; tick += headway, index++) {
      arrivals.push({ id: `${id}-${index}`, type: index % 4 === 2 ? "motorcycle" : "car", tick,
        start_lane_id: `${id}:in`, end_lane_id: end, entry_front_s_m: 5, entry_speed_mps: 7, desired_mps: 8 });
    }
  }
  arrivals.sort((a, b) => a.tick - b.tick);
  return { manifest: { ...manifest, scenario_id: `synthetic-queued-t-junction-${name}`, site_id: "synthetic-queued-t-junction",
    duration_ticks: durationTicks, source: { dataset: "synthetic", recording_id: name } }, map, arrivals };
}

function measure(scenario) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true });
  const inSeconds = ticks => Number((ticks * scenario.manifest.step_ns / 1e9).toFixed(3));
  const approaches = new Map(inlets.map(({ id }) => [`${id}:in`, { id, requested: 0, passedDuringDemand: 0,
    completed: 0, fullStops: 0, alternatingPasses: 0, firstPass: null, timesToPass: [] }]));
  const requests = new Map(scenario.arrivals.map(row => {
    const approach = approaches.get(row.start_lane_id);
    approach.requested++;
    return [row.id, { tick: row.tick, approach }];
  }));
  let completed = 0;
  world.reset(scenario);
  let result;
  do {
    result = world.step();
    audit.step(result.observation.agents);
    for (const event of result.events) {
      const request = requests.get(event.agent_id);
      if (!request) continue;
      const { approach } = request;
      if (event.type === "junction_pass") {
        approach.firstPass ??= event.tick;
        approach.timesToPass.push(event.tick - request.tick);
        if (event.tick <= lastRequestTick) approach.passedDuringDemand++;
        if (event.control_mode === "congestion_alternation") approach.alternatingPasses++;
      } else if (event.type === "junction_stop") approach.fullStops++;
      else if (event.type === "despawn" && event.reason === "route_completed") {
        completed++;
        approach.completed++;
      }
    }
  } while (!result.done);
  const byApproach = Object.fromEntries([...approaches.values()].map(row => {
    const passed = row.timesToPass.length;
    const sorted = row.timesToPass.sort((a, b) => a - b);
    return [row.id, { requested: row.requested, passed_during_demand: row.passedDuringDemand,
      waiting_to_pass_at_demand_end: row.requested - row.passedDuringDemand, passed, completed: row.completed,
      full_stop_events: row.fullStops, alternating_passes: row.alternatingPasses,
      first_pass_s: passed ? inSeconds(row.firstPass) : null,
      p95_request_to_pass_s: passed ? inSeconds(sorted[Math.ceil(passed * 0.95) - 1]) : null }];
  }));
  return { requested: requests.size, completed, by_approach: byApproach, footprint_audit: audit.result() };
}

export function compareJunctionCongestion() {
  const rows = caseNames.map(createJunctionCongestionScenario);
  const demand = JSON.stringify(rows[0].arrivals);
  requireValid(rows.every(row => JSON.stringify(row.arrivals) === demand), "Expected identical junction congestion demand");
  const dt = rows[0].manifest.step_ns / 1e9;
  return { experiment: "synthetic-queued-t-junction", duration_s: durationTicks * dt, demand_until_s: lastRequestTick * dt,
    demand_sha256: createHash("sha256").update(demand).digest("hex"),
    cases: Object.fromEntries(caseNames.map((name, index) => [name, measure(rows[index])])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    if (values.export !== undefined) {
      console.log(await writeCorridorPackage(createJunctionCongestionScenario(values.case ?? "alternating"), values.export));
    } else {
      report = values.case ? measure(createJunctionCongestionScenario(values.case)) : compareJunctionCongestion();
      console.log(JSON.stringify(report, null, 2));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(createJunctionCongestionScenario(values.case ?? "alternating"))) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
