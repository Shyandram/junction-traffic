import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createFlashingDemoScenario } from "./corridor-flashing-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const cases = ["steady", "outage"];
const stressCycles = 12;

export function createTaiwanJunctionDemoScenario(name, { stress = false } = {}) {
  requireValid(cases.includes(name), "Expected steady or outage junction case");
  const scenario = createFlashingDemoScenario(name === "steady" ? "steady" : "flashing");
  const { map, manifest, arrivals } = scenario;
  const cycleTicks = manifest.duration_ticks;
  const count = stress ? stressCycles : 1;
  const [west, south] = map.movements;
  west.conflict_movement_ids = [south.id];
  map.unsignalized_junctions = [{ id: "town-crossing", rule: "tw_article_102",
    approaches: [{ lane_ids: ["west"], road_priority: "major" }, { lane_ids: ["south"], road_priority: "minor" }],
    movements: [{ movement_id: west.id, turn: "through" }, { movement_id: south.id, turn: "through" }],
    priority_lookahead_m: 45, min_gap_s: 3 }];
  manifest.scenario_id = `synthetic-taiwan-junction-${name}${stress ? "-stress" : ""}`;
  manifest.site_id = "synthetic-taiwan-junction";
  manifest.source.recording_id = name;
  manifest.duration_ticks = cycleTicks * count;
  scenario.arrivals = Array.from({ length: count }, (_, index) => arrivals.map(row => ({ ...row,
    id: index === 0 ? row.id : `${row.id}:${index + 1}`, tick: row.tick + index * cycleTicks }))).flat();
  const phases = scenario.signalIntervals;
  scenario.signalIntervals = Array.from({ length: count }, (_, index) => phases.map(row => ({ ...row,
    tick: row.tick + index * cycleTicks,
    until_tick: (index === count - 1 ? row.until_tick : Math.min(row.until_tick, cycleTicks)) + index * cycleTicks,
    state: row.state === "flashing_red" || row.state === "flashing_yellow" ? "off" : row.state,
  }))).flat();
  return scenario;
}

function measure(scenario, stress) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true });
  const requests = new Map(scenario.arrivals.map(row => [row.id, row]));
  const stats = Object.fromEntries(scenario.map.unsignalized_junctions[0].approaches.map(({ lane_ids: [lane] }) => [lane,
    { requested: 0, completed: 0, travelTicks: 0, waitTicks: 0 }]));
  for (const request of requests.values()) stats[request.start_lane_id].requested++;
  const firstOutagePasses = [];
  const firstCycle = scenario.manifest.duration_ticks / (stress ? stressCycles : 1);
  const seconds = ticks => Number((ticks * scenario.manifest.step_ns / 1e9).toFixed(3));
  let completed = 0, junctionPasses = 0, junctionStops = 0;
  world.reset(scenario);
  let frame;
  do {
    frame = world.step();
    audit.step(frame.observation.agents);
    for (const agent of frame.observation.agents) if (agent.wait_reason) stats[requests.get(agent.id).start_lane_id].waitTicks++;
    for (const event of frame.events) {
      if (event.type === "junction_pass") {
        junctionPasses++;
        if (event.tick <= firstCycle) firstOutagePasses.push({ agent_id: event.agent_id, time_s: seconds(event.tick) });
      } else if (event.type === "junction_stop") junctionStops++;
      else if (event.type === "despawn" && event.reason === "route_completed") {
        completed++;
        const request = requests.get(event.agent_id), approach = stats[request.start_lane_id];
        approach.completed++;
        approach.travelTicks += event.tick - request.tick;
      }
    }
  } while (!frame.done);
  return { requested: requests.size, completed, junction_passes: junctionPasses, junction_stops: junctionStops,
    first_outage_passes: firstOutagePasses, by_approach: Object.fromEntries(Object.entries(stats)
      .map(([lane, { requested, completed, travelTicks, waitTicks }]) => [lane, { requested, completed,
        mean_request_to_exit_s: completed ? seconds(travelTicks / completed) : null, stopped_wait_vehicle_s: seconds(waitTicks) }])),
    footprint_audit: audit.result() };
}

export function compareTaiwanJunction({ stress = false } = {}) {
  const rows = cases.map(name => createTaiwanJunctionDemoScenario(name, { stress }));
  const demand = JSON.stringify(rows[0].arrivals);
  requireValid(rows.every(row => JSON.stringify(row.arrivals) === demand), "Expected identical demand for every junction case");
  return { experiment: "synthetic-taiwan-junction", duration_s: rows[0].manifest.duration_ticks * rows[0].manifest.step_ns / 1e9,
    demand_sha256: createHash("sha256").update(demand).digest("hex"),
    cases: Object.fromEntries(cases.map((name, index) => [name, measure(rows[index], stress)])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, stress: { type: "boolean" }, export: { type: "string" } } });
    const { stress = false } = values;
    if (values.export !== undefined) {
      console.log(await writeCorridorPackage(createTaiwanJunctionDemoScenario(values.case ?? "outage", { stress }), values.export));
    } else {
      report = values.case === undefined ? compareTaiwanJunction({ stress }) :
        measure(createTaiwanJunctionDemoScenario(values.case, { stress }), stress);
      console.log(JSON.stringify(report, null, 2));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(createTaiwanJunctionDemoScenario(values.case ?? "outage", { stress }), stress)) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
