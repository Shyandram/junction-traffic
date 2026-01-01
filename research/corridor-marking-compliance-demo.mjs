import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";

const STEP_NS = 100_000_000;
const DURATION = 4900;
const CASES = ["compliant", "mixed", "willing", "work-zone"];

export function createMarkingComplianceScenario(name = "mixed") {
  requireValid(CASES.includes(name), `Unknown marking compliance case: ${name}`);
  const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, successors, width_m: 3.5, allowed_types: ["car", "motorcycle"] });
  const types = ["car", "motorcycle"];
  const willingness = name === "compliant" ? [0, 0] : name === "mixed" ? [0.35, 0.75] : [1, 1];
  const zones = types.map((type, index) => ({ id: `${type}-solid`, source_lane_id: "aux", target_lane_id: "main",
    source_s_m: [20, 188], target_s_m: [40, 208], source: "synthetic solid marking", allowed_types: [type],
    trigger: "slower-leader", prohibited_crossing: { seed: 51, willingness_probability: willingness[index], marking_fraction: 0.5 } }));
  const map = { topology_version: "connected-3d-v1", lanes: [lane("aux", [[0, 0, 0], [220, 0, 0], [260, 3.5, 0]], ["out"]),
    lane("main", [[-20, 3.5, 0], [260, 3.5, 0]], ["out"]), lane("out", [[260, 3.5, 0], [320, 3.5, 0]])],
    movements: [], signal_groups: [], stop_lines: [], merge_zones: [{ target_lane_id: "out", approach_lane_ids: ["aux", "main"], hold_distance_m: 45 }],
    lane_change_zones: zones };
  if (name === "work-zone") map.lane_change_restrictions = zones.map(({ id }) => ({ id: `work-${id}`, zone_id: id,
    tick: 0, until_tick: DURATION + 1, source: "synthetic work safety restriction" }));
  const arrival = (id, tick, type, lane, s, speed) => ({ id, tick, type, start_lane_id: lane, end_lane_id: "out",
    entry_front_s_m: s, entry_speed_mps: speed, desired_mps: speed });
  const arrivals = [];
  for (let i = 0; i < 7; i++) {
    const tick = 1 + i * 600;
    arrivals.push(arrival(`probe-${i}`, tick, types[i % types.length], "aux", 32, 8), arrival(`leader-${i}`, tick, "car", "aux", 51, 5));
    if (i === 2) arrivals.push(arrival("fast-follower", tick, "car", "main", 20, 14));
  }
  const manifest = { schema_version: "0.1", scenario_id: `marking-compliance-${name}`, site_id: "synthetic-marking-compliance",
    coordinate_frame: { axes: "ENU" }, step_ns: STEP_NS, duration_ticks: DURATION, source: { dataset: "synthetic", recording_id: name },
    closed_loop: { model: "lane-following-v1" } };
  return { manifest, map, arrivals };
}

function measure(scenario) {
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, trackLaneChanges: true });
  world.reset(scenario);
  const decisions = [], starts = [], crossings = [], blocks = [], finishes = [], completed = [];
  const byEvent = { lane_marking_decision: decisions, lane_change_start: starts, lane_marking_crossed: crossings,
    lane_change_blocked: blocks, lane_change_end: finishes, despawn: completed };
  let frame;
  do {
    frame = world.step();
    audit.step(frame.observation.agents, new Set(frame.events.filter(row => row.type === "lane_change_end").map(row => row.agent_id)));
    for (const event of frame.events) byEvent[event.type]?.push(event);
  } while (!frame.done);
  return { demand_sha256: createHash("sha256").update(JSON.stringify(scenario.arrivals)).digest("hex"),
    decisions, starts, crossings, blocks, finishes, completed_ids: completed.map(row => row.agent_id), footprint_audit: audit.result() };
}

export function compareMarkingCompliance() {
  return { step_ns: STEP_NS, cases: Object.fromEntries(CASES.map(name => [name, measure(createMarkingComplianceScenario(name))])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    requireValid(values.case === undefined || values.export !== undefined, "Use --case with --export");
    if (values.export === undefined) console.log(JSON.stringify(report = compareMarkingCompliance(), null, 2));
    else console.log(await writeCorridorPackage(createMarkingComplianceScenario(values.case), values.export));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareMarkingCompliance(), "cases", values.case ?? "mixed")) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
