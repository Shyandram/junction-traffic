import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { buildPedestrianDemand, comparePedestrianPassages, pedestrianGeometry, pedestrianScenario } from "./amit-pedestrian-study.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createCrosswalkEncounterObserver } from "./crosswalk-encounter-observer.mjs";
import { createCrosswalkPassageObserver } from "./crosswalk-passage-observer.mjs";
import { requireValid } from "./road-map.mjs";

const [sourceDir, outputDir, paceFile] = process.argv.slice(2);
requireValid(sourceDir && outputDir, "Usage: node research/engine-field-sind-crosswalk.mjs DATA_DIRECTORY NEW_OUTPUT_DIRECTORY [A05_PACE_JSON]");
const pace = paceFile && JSON.parse(await readFile(paceFile, "utf8"));
requireValid(!paceFile || (pace?.study === "amit-a05-walking-pace-v1" && pace.model), "Expected a frozen A05 walking pace model");
const source = { dataset: "SinD v2.0 public sample", recording_id: "6_22_NR_1",
  revision: "930e4dea78d924c6e9a58ff8e378331f93bba8ec" };
const step_ns = 100_100_100;
const duration_ticks = 11598;
const coordinate_frame = { axes: "ENU", origin: null };
const recording = { manifest: { step_ns, duration_ticks, source, site_id: "sind-chongqing", coordinate_frame } };
const frames = Array.from({ length: duration_ticks + 1 }, () => []);
const recordedTicks = new Set();
const hashes = {
  "Ped_smoothed_tracks.csv": "c213bd13919217f2c20e03974485efb588be77188a11aab234c3865647d30207",
  "Veh_smoothed_tracks.csv": "86dbc3aa806f199872ba94a1e1abfbed067bedeaa0148f5b977d50927fa24989",
  "TrafficLight_06_22_NR1_add_plight.csv": "f3cd54a58e93c8349d37c2f8b2e7ce8936ad00d752164b250a8eea49a092f922",
  "NR_ll2.osm": "6c7c7d21bdac71b1f611f122fb74c85581bccc6fa66bd7ea11bb98ccaef6b961",
};
const files = new Map(await Promise.all(Object.entries(hashes).map(async ([name, sha256]) => {
  const bytes = await readFile(join(sourceDir, name));
  requireValid(createHash("sha256").update(bytes).digest("hex") === sha256, `Unexpected SinD sample file: ${name}`);
  return [name, bytes.toString("utf8")];
})));
const includedVehicles = new Set(["car", "motorcycle"]);
for (const [filename, pedestrians] of [["Ped_smoothed_tracks.csv", true], ["Veh_smoothed_tracks.csv", false]]) {
  const [header, ...rows] = files.get(filename).trim().split(/\r?\n/);
  const indices = Object.fromEntries(header.split(",").map((key, index) => [key, index]));
  for (const line of rows) {
    const cells = line.split(",");
    const cell = name => cells[indices[name]];
    const tick = Number(cell("frame_id"));
    const type = cell("agent_type");
    const x = Number(cell("x")), y = Number(cell("y")), recordedMs = Number(cell("timestamp_ms"));
    requireValid(frames[tick] && Number.isSafeInteger(tick) && Math.abs(recordedMs - tick * 100_000 / 999) < 0.001 &&
      Number.isFinite(x) && Number.isFinite(y), "Invalid SinD position or clock");
    recordedTicks.add(tick);
    if (!pedestrians && !includedVehicles.has(type)) continue;
    frames[tick].push({ id: `${pedestrians ? "p" : "v"}-${cell("track_id")}`, type, valid: true, position_m: [x, y, 0],
      ...(pedestrians ? { velocity_mps: [Number(cell("vx")), Number(cell("vy")), 0] } :
        { length_m: Number(cell("length")), width_m: Number(cell("width")), yaw_rad: Number(cell("yaw_rad")) }) });
  }
}
// Fit a rectangle to each pair of longitudinal and transverse zebra boundaries in NR_ll2.osm.
const crosswalks = {
  north: { path: [[-11.5, 30.14, 0], [11.5, 30.14, 0]], width: 5.9, longitudinal_ways: [-104142, -104177] },
  south: { path: [[-11, 5.16, 0], [13.2, 5.16, 0]], width: 5.95, longitudinal_ways: [-104141, -104198] },
  east: { path: [[13.2, 8.2, 0], [12.9, 27.18, 0]], width: 5.7, longitudinal_ways: [-104201, -104200] },
  west: { path: [[-11.2, 8.05, 0], [-11.5, 27.18, 0]], width: 5.5, longitudinal_ways: [-104202, -104140] },
};

function assessPedestrianTiming(input, flow, sourcePedestrianIds, options) {
  const selected = new Set(sourcePedestrianIds);
  const field = createCrosswalkEncounterObserver(options);
  const substituted = createCrosswalkEncounterObserver(options);
  const world = new CorridorWorld();
  let observation = world.reset(pedestrianScenario(recording, input, flow));
  for (const [tick, agents] of frames.entries()) {
    if (tick > 0) observation = world.step().observation;
    if (!recordedTicks.has(tick)) continue;
    const vehicles = agents.filter(agent => includedVehicles.has(agent.type));
    const clock = { tick, time_ns: tick * step_ns };
    requireValid(observation.tick === tick && observation.time_ns === clock.time_ns, "Expected the same SinD observation clock");
    field.observe({ ...clock, agents: [...vehicles, ...agents.filter(agent => selected.has(agent.id))] });
    substituted.observe({ ...clock, agents: [...vehicles, ...observation.agents] });
  }
  return { selected_pedestrians: selected.size, recorded_frames: recordedTicks.size,
    field: field.result().exposure, simulated_pedestrians_with_recorded_vehicles: substituted.result().exposure };
}

await mkdir(outputDir);
const reports = {};
for (const [id, { path, width, longitudinal_ways }] of Object.entries(crosswalks)) {
  const geometry = pedestrianGeometry(path, width, 0.4, 0.35);
  const peds = createCrosswalkPassageObserver(geometry);
  const options = { path_m: path, width_m: width };
  const mixed = createCrosswalkEncounterObserver(options);
  for (const [tick, agents] of frames.entries()) {
    const frame = { tick, time_ns: tick * step_ns, agents };
    peds.observe(frame);
    if (recordedTicks.has(tick)) mixed.observe(frame);
  }
  const measured = peds.result();
  const report = measured.pairs.length ? comparePedestrianPassages(recording, geometry, measured) : null;
  let substitution, entrySpeedComparison;
  if (report?.case.requests.length) {
    await writeFile(join(outputDir, `${id}-case.json`), JSON.stringify(report.case, null, 2) + "\n");
    const { sourcePedestrianIds } = buildPedestrianDemand(recording, geometry, measured);
    substitution = assessPedestrianTiming(report.case, report.flow, sourcePedestrianIds, options);
    if (pace) {
      const fitted = comparePedestrianPassages(recording, geometry, measured, { entry_speed_model: pace.model });
      requireValid(JSON.stringify(report.case.field_pairs) === JSON.stringify(fitted.case.field_pairs),
        `Walking pace variants have different field references for SinD ${id}`);
      await writeFile(join(outputDir, `${id}-entry-speed-case.json`), JSON.stringify(fitted.case, null, 2) + "\n");
      entrySpeedComparison = { striped: fitted.striped,
        open_loop_pedestrian_substitution: assessPedestrianTiming(fitted.case, fitted.flow, sourcePedestrianIds, options) };
    }
  }
  reports[id] = { longitudinal_ways, geometry, observed_passages: measured.overall, field_mixed: mixed.result().exposure,
    ...(report && { coverage: report.coverage, field: report.field, serialized: report.serialized, striped: report.striped }),
    ...(substitution && { open_loop_pedestrian_substitution: substitution }),
    ...(entrySpeedComparison && { entry_speed_comparison: entrySpeedComparison }) };
}
await writeFile(join(outputDir, "report.json"), JSON.stringify({ source, hashes, step_ns, duration_ticks,
  ...(pace && { entry_speed_model: pace.model }), crosswalks: reports }, null, 2) + "\n");
