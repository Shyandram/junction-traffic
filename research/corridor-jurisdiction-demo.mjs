import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createAllWayStopDemoScenario } from "./corridor-all-way-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const cases = {
  taiwan: { rule: "tw_article_102", traffic_side: "right-hand" },
  japan: { rule: "jp_article_36_equal", traffic_side: "left-hand" },
  singapore: { rule: "sg_rule_11_uncontrolled", traffic_side: "left-hand" },
  "four-way-stop": { rule: "all-way-stop", traffic_side: "right-hand" },
};

const pulses = [
  { id: "two_simultaneous", approach_ticks: { north: 1, west: 1 } },
  { id: "two_staggered", approach_ticks: { north: 1, west: 3 } },
  { id: "four_simultaneous", approach_ticks: { north: 1, east: 1, south: 1, west: 1 } },
];

const approachOf = id => id.split(":")[0];
const northSouth = id => ["north", "south"].includes(approachOf(id));
const demandHash = arrivals => createHash("sha256").update(JSON.stringify(arrivals)).digest("hex");

function switchTravelSide(id, line) {
  return line.map(([x, y, z]) => northSouth(id) ? [-x, y, z] : [x, -y, z]);
}

export function createJurisdictionJunctionScenario(caseName) {
  requireValid(Object.hasOwn(cases, caseName), `Unknown junction case. Expected ${Object.keys(cases).join(", ")}`);
  const { rule, traffic_side: trafficSide } = cases[caseName];
  const scenario = createAllWayStopDemoScenario("simultaneous");
  const { manifest, map, arrivals } = scenario;
  const pulseTicks = manifest.duration_ticks;
  scenario.arrivals = pulses.flatMap(({ approach_ticks: timings }, index) => arrivals.flatMap(arrival => {
    const tick = timings[approachOf(arrival.start_lane_id)];
    return tick === undefined ? [] : [{ ...arrival, id: `${arrival.id}-pulse-${index + 1}`, tick: index * pulseTicks + tick }];
  }));
  Object.assign(manifest, { scenario_id: `synthetic-jurisdiction-junction-${caseName}`, site_id: "synthetic-jurisdiction-junction",
    duration_ticks: pulseTicks * pulses.length, source: { dataset: "synthetic", recording_id: caseName } });

  for (const movement of map.movements) {
    movement.conflict_movement_ids = map.movements.filter(other => northSouth(other.id) !== northSouth(movement.id)).map(other => other.id);
  }
  if (trafficSide === "left-hand") {
    for (const lane of map.lanes) lane.centerline_m = switchTravelSide(lane.id, lane.centerline_m);
    for (const movement of map.movements) movement.path_m = switchTravelSide(movement.id, movement.path_m);
  }
  if (caseName === "four-way-stop") {
    map.all_way_stops[0].id = rule;
  } else {
    // The lane endpoint is the model's waiting position for an unmarked approach.
    map.stop_lines = [];
    delete map.stop_controls;
    delete map.all_way_stops;
    map.unsignalized_junctions = [{ id: rule, rule, priority_lookahead_m: 35, min_gap_s: 3,
      approaches: map.movements.map(({ incoming_lane_id }) => ({ lane_ids: [incoming_lane_id] })),
      movements: map.movements.map(({ id }) => ({ movement_id: id, turn: "through" })) }];
  }
  return scenario;
}

function measure(caseName, scenario) {
  const { manifest, arrivals } = scenario;
  const pulseTicks = manifest.duration_ticks / pulses.length;
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true, includeSameSection: true, sweptActor: () => true });
  const actors = new Map(arrivals.map(({ id, tick, start_lane_id }) => [id, {
    id, approach: approachOf(start_lane_id), request_tick: tick, spawn_tick: null, stop_tick: null, stop_line_id: null,
    entry_tick: null, movement_tick: null, exit_tick: null, cycle_release: false, yield_waits: [], wait_ticks: {},
  }]));
  audit.step(world.reset(scenario).agents);
  let frame;
  do {
    frame = world.step();
    audit.step(frame.observation.agents);
    for (const agent of frame.observation.agents) {
      if (!agent.wait_reason) continue;
      const waits = actors.get(agent.id).wait_ticks;
      waits[agent.wait_reason] = (waits[agent.wait_reason] ?? 0) + 1;
    }
    for (const event of frame.events) {
      const actor = actors.get(event.agent_id);
      if (!actor) continue;
      switch (event.type) {
        case "spawn": actor.spawn_tick = event.tick; break;
        case "junction_stop":
        case "stop_sign_full_stop":
          actor.stop_tick ??= event.tick;
          actor.stop_line_id = event.stop_line_id ?? null;
          break;
        case "junction_pass":
        case "stop_sign_pass":
          actor.entry_tick = event.tick;
          actor.cycle_release = event.cycle_break === true;
          break;
        case "movement_enter": actor.movement_tick = event.tick; break;
        case "despawn": if (event.reason === "route_completed") actor.exit_tick = event.tick; break;
        case "yield_wait": actor.yield_waits.push({ tick: event.tick, rule_id: event.rule_id, priority_reason: event.priority_reason,
          priority_agent_id: event.priority_agent_id, priority_movement_id: event.priority_movement_id,
          predicted_arrival_s: event.predicted_arrival_s }); break;
      }
    }
  } while (!frame.done);

  const rows = [...actors.values()];
  const byPulse = Map.groupBy(rows, ({ request_tick }) => Math.floor((request_tick - 1) / pulseTicks));
  return { ...cases[caseName], demand_sha256: demandHash(arrivals), requested: rows.length,
    completed: rows.filter(actor => actor.exit_tick !== null).length, footprint_audit: audit.result(),
    pulses: Object.fromEntries(pulses.map(({ id }, index) => {
      const actors = byPulse.get(index);
      const entries = actors.filter(actor => actor.entry_tick !== null)
        .sort((a, b) => a.entry_tick - b.entry_tick || a.id.localeCompare(b.id));
      return [id, { entry_order: entries.map(actor => actor.approach),
        cycle_releases: entries.filter(actor => actor.cycle_release).map(({ id, entry_tick }) => ({ agent_id: id, entry_tick })), actors }];
    })) };
}

export function compareJurisdictionJunctions() {
  const scenarios = Object.keys(cases).map(name => [name, createJurisdictionJunctionScenario(name)]);
  const { step_ns: stepNs, duration_ticks: durationTicks } = scenarios[0][1].manifest;
  const results = scenarios.map(([name, scenario]) => [name, measure(name, scenario)]);
  const hash = results[0][1].demand_sha256;
  requireValid(results.every(([, row]) => row.demand_sha256 === hash), "Expected identical demand for each junction case");
  return { experiment: "synthetic-jurisdiction-junction", step_ms: stepNs / 1e6, duration_s: durationTicks * stepNs / 1e9,
    demand_sha256: hash,
    cases: Object.fromEntries(results) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    if (values.export !== undefined) {
      requireValid(values.case !== undefined, "Specify --case with --export");
      console.log(await writeCorridorPackage(createJurisdictionJunctionScenario(values.case), values.export));
    } else {
      const result = values.case === undefined ? compareJurisdictionJunctions() :
        measure(values.case, createJurisdictionJunctionScenario(values.case));
      console.log(JSON.stringify(report = result, null, 2));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(values.case, createJurisdictionJunctionScenario(values.case))) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
