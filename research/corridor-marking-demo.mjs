import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { importLanelet2 } from "./import-lanelet2.mjs";
import { importOpenDrive } from "./import-opendrive.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";

const marks = new Map([["broken", ["broken", "both"]], ["solid", ["solid", "none"]], ["one-way", ["solid broken", "increase"]]]);
const origin = { lat: 25, lon: 121, elevation_m: 12 };

export function markingDemoSource(name) {
  requireValid(marks.has(name), "Expected broken, solid or one-way marking case");
  const [type, permission] = marks.get(name);
  return `<OpenDRIVE>
    <header revMajor="1" revMinor="8"/>
    <road id="marked" length="180" junction="-1" rule="RHT">
      <planView><geometry s="0" x="0" y="0" hdg="0" length="180"><line/></geometry></planView>
      <lanes><laneSection s="0">
        <center><lane id="0" type="none"><roadMark sOffset="0" type="solid solid" color="yellow" laneChange="none"/></lane></center>
        <right>
          <lane id="-1" type="driving"><width sOffset="0" a="3.5" b="0" c="0" d="0"/>
            <roadMark sOffset="0" type="solid" color="white" laneChange="none"/>
            <roadMark sOffset="30" type="${type}" color="white" laneChange="${permission}"/>
            <roadMark sOffset="110" type="solid" color="white" laneChange="none"/>
          </lane>
          <lane id="-2" type="driving"><width sOffset="0" a="3.5" b="0" c="0" d="0"/></lane>
        </right>
      </laneSection></lanes>
    </road>
  </OpenDRIVE>`;
}

export function createOpenDriveMarkingScenario(name) {
  const { map } = importOpenDrive(markingDemoSource(name), { derive_lane_changes: true });
  const inlets = map.lanes.map(lane => lane.id);
  return markingScenario(map, name, "opendrive", inlets, inlets);
}

export function lanelet2MarkingDemoSource(name, { reverseBoundary = false } = {}) {
  requireValid(marks.has(name), "Expected broken, solid or one-way marking case");
  const stations = [0, 30, 110, 180];
  const offsets = [3.5, 0, -3.5];
  const nodeId = (index, axis) => 1 + index * offsets.length + axis;
  const wayId = (index, axis) => 100 + index * 10 + axis;
  const nodes = stations.flatMap((s, index) => offsets.map((offset, axis) =>
    `<node id="${nodeId(index, axis)}" lat="${origin.lat + offset / 110775}" lon="${origin.lon + s / 100950}"><tag k="ele" v="12"/></node>`));
  const subtype = { broken: "dashed", solid: "solid", "one-way": "solid_dashed" }[name];
  const ways = stations.slice(1).flatMap((_, index) => offsets.map((__, axis) => {
    const open = index === 1 && axis === 1;
    const endpoints = [nodeId(index, axis), nodeId(index + 1, axis)];
    if (open && reverseBoundary) endpoints.reverse();
    return `<way id="${wayId(index, axis)}">${endpoints.map(id => `<nd ref="${id}"/>`).join("")}` +
      `<tag k="type" v="line_thin"/><tag k="subtype" v="${open ? subtype : "solid"}"/></way>`;
  }));
  const relations = stations.slice(1).flatMap((_, index) => [0, 1].map(side =>
    `<relation id="${20 + index * 2 + side}"><member type="way" ref="${wayId(index, side)}" role="left"/>` +
      `<member type="way" ref="${wayId(index, side + 1)}" role="right"/>` +
      '<tag k="type" v="lanelet"/><tag k="subtype" v="road"/></relation>'));
  return `<osm version="0.6">\n${[...nodes, ...ways, ...relations].join("\n")}\n</osm>`;
}

export function createLanelet2MarkingScenario(name, options) {
  const { map } = importLanelet2(lanelet2MarkingDemoSource(name, options), { origin, derive_lane_changes: true });
  const label = options?.reverseBoundary ? `${name}-reversed` : name;
  return markingScenario(map, label, "lanelet2", ["20", "21"], ["24", "25"]);
}

function markingScenario(map, name, format, inlets, outlets) {
  map.destination_groups = [{ id: "continuation", lane_ids: outlets }];
  const arrivals = inlets.map((lane, i) => ({ id: i === 0 ? "inner-car" : "outer-car", type: "car", tick: [1, 280][i],
    start_lane_id: lane, end_lane_id: outlets[i], destination_group_id: "continuation", entry_front_s_m: 5, entry_speed_mps: 8, desired_mps: 8 }));
  return { manifest: { schema_version: "0.1", scenario_id: `synthetic-${format}-marking-${name}`, site_id: "synthetic-marked-road",
    coordinate_frame: map.coordinate_frame ?? { axes: "ENU", origin: null }, step_ns: 100_000_000, duration_ticks: 580,
    source: { dataset: "synthetic", recording_id: name }, closed_loop: { model: "lane-following-v1" } }, map, arrivals };
}

export function measureMarkingScenario(scenario, onEvent) {
  const world = new CorridorWorld();
  const starts = new Map(), transfers = [];
  let completed = 0, step;
  world.reset(scenario);
  do {
    step = world.step();
    for (const event of step.events) {
      onEvent?.(event);
      if (event.type === "lane_change_start") starts.set(event.agent_id, event);
      if (event.type === "lane_change_end") {
        const start = starts.get(event.agent_id);
        transfers.push({ agent_id: event.agent_id, source_lane_id: event.source_lane_id, target_lane_id: event.target_lane_id,
          zone_id: event.zone_id, start_s_m: start.source_s_m, end_s_m: event.source_s_m, tick_interval: [start.tick, event.tick] });
      }
      if (event.type === "despawn" && event.reason === "route_completed") completed++;
    }
  } while (!step.done);
  return { completed, lane_change_zones: scenario.map.lane_change_zones, transfers };
}

export function compareOpenDriveMarkings() {
  return compareMarkings("opendrive");
}

export function compareMarkings(format, options) {
  requireValid(format === "opendrive" || format === "lanelet2", "Expected opendrive or lanelet2 marking format");
  const build = format === "lanelet2" ? createLanelet2MarkingScenario : createOpenDriveMarkingScenario;
  const scenarios = [...marks.keys()].map(name => build(name, options));
  const demand = JSON.stringify(scenarios[0].arrivals);
  requireValid(scenarios.every(row => JSON.stringify(row.arrivals) === demand), "Expected identical marking comparison demand");
  return { comparison: `synthetic-${format}-markings`, demand_sha256: createHash("sha256").update(demand).digest("hex"),
    cases: Object.fromEntries([...marks.keys()].map((name, index) => [name, measureMarkingScenario(scenarios[index])])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" }, source: { type: "boolean" },
      format: { type: "string", default: "opendrive" }, "reverse-boundary": { type: "boolean" } } });
    requireValid(!(values.source && values.export !== undefined), "Choose source XML or a corridor export");
    requireValid(values.format === "opendrive" || values.format === "lanelet2", "Expected opendrive or lanelet2 marking format");
    requireValid(!values["reverse-boundary"] || values.format === "lanelet2", "--reverse-boundary is specific to Lanelet2");
    const options = { reverseBoundary: values["reverse-boundary"] };
    const lanelet = values.format === "lanelet2";
    const build = lanelet ? createLanelet2MarkingScenario : createOpenDriveMarkingScenario;
    const source = lanelet ? lanelet2MarkingDemoSource : markingDemoSource;
    if (values.source) console.log(source(values.case ?? "one-way", options));
    else if (values.export !== undefined) {
      console.log(await writeCorridorPackage(build(values.case ?? "one-way", options), values.export));
    } else console.log(JSON.stringify(report = values.case ? measureMarkingScenario(build(values.case, options)) : compareMarkings(values.format, options), null, 2));
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : measureMarkingScenario(build(values.case ?? "one-way", options))) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
