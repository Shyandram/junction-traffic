import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { createLanelet2MarkingScenario, measureMarkingScenario } from "./corridor-marking-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const cases = ["baseline", "partial-marking", "mid-transfer"];
const provenance = "synthetic temporary construction marking";

export function createWorkZoneMarkingScenario(name) {
  requireValid(cases.includes(name), "Expected baseline, partial-marking or mid-transfer construction case");
  const scenario = createLanelet2MarkingScenario("broken");
  scenario.manifest.scenario_id = `synthetic-work-zone-marking-${name}`;
  scenario.manifest.site_id = "synthetic-work-zone";
  scenario.manifest.source.recording_id = name;
  const { lane_change_zones: zones } = scenario.map;
  if (name === "partial-marking") {
    scenario.map.lane_change_restrictions = [{ id: "partial-work", zone_id: zones.find(zone => zone.source_lane_id === "22").id,
      source_s_m: [15, 40], tick: 0, until_tick: 210, source: provenance }];
  } else if (name === "mid-transfer") {
    scenario.map.lane_change_restrictions = zones.map(({ id, source_lane_id: lane }) => ({ id: `work-from-${lane}`, zone_id: id,
      tick: 60, until_tick: 500, source: provenance }));
  }
  return scenario;
}

function measure(scenario) {
  const blocked = [], changes = [];
  const route = measureMarkingScenario(scenario, event => {
    if (event.type === "lane_change_blocked" && event.reason === "temporary_marking") blocked.push(event);
    if (event.type.startsWith("lane_change_restriction_")) changes.push(event);
  });
  return { ...route, restrictions: scenario.map.lane_change_restrictions ?? [], blocked_by_marking: blocked, restriction_changes: changes };
}

export function compareWorkZoneMarkings() {
  const scenarios = cases.map(createWorkZoneMarkingScenario);
  const demand = JSON.stringify(scenarios[0].arrivals);
  requireValid(scenarios.every(scenario => JSON.stringify(scenario.arrivals) === demand), "Expected identical construction comparison demand");
  return { comparison: "synthetic-work-zone-markings", demand_sha256: createHash("sha256").update(demand).digest("hex"),
    cases: Object.fromEntries(cases.map((name, index) => [name, measure(scenarios[index])])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    if (values.export !== undefined) {
      console.log(await writeCorridorPackage(createWorkZoneMarkingScenario(values.case ?? "mid-transfer"), values.export));
    } else console.log(JSON.stringify(report = values.case ? measure(createWorkZoneMarkingScenario(values.case)) : compareWorkZoneMarkings(), null, 2));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measure(createWorkZoneMarkingScenario(values.case ?? "mid-transfer"))) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
