import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { nativeCore } from "../physics/native-core.js";
import { loadA05Crosswalk } from "./amit-a05-crosswalk.mjs";
import { readVehicleDemand } from "./amit-crosswalk-traffic.mjs";
import { buildPedestrianDemand, observeRecordedPedestrians } from "./amit-pedestrian-study.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { measureA05Crossing } from "./engine-field-a05-live.mjs";
import { requireValid } from "./road-map.mjs";

const hash = content => createHash("sha256").update(content).digest("hex");
const readJson = path => readFile(path, "utf8").then(JSON.parse);

function collect(crosswalk, step, valid, movements) {
  const vehicles = [];
  const byMovement = new Map();
  const walkers = new Map();
  const observer = measureA05Crossing(crosswalk, step, valid, (tick, motors, people) => {
    if (motors.length) vehicles.push(tick);
    const present = new Set(motors.map(({ id }) => movements.get(id.replace(/^sumo:/, ""))));
    for (const movement of present) {
      requireValid(movement, "A05 vehicle occupancy has no field movement");
      if (!byMovement.has(movement)) byMovement.set(movement, []);
      byMovement.get(movement).push(tick);
    }
    for (const { id } of people) {
      if (!walkers.has(id)) walkers.set(id, []);
      walkers.get(id).push(tick);
    }
  });
  return { observe: observer.observe, metrics: observer.result, trace: () => ({
    vehicles, walkers: Object.fromEntries(walkers), vehicle_frames_by_movement: Object.fromEntries(byMovement),
  }) };
}

async function main() {
  const [sourceManifest, amitPrefix, liveDirectory, reportPath] = process.argv.slice(2);
  requireValid(process.argv.length === 6 && nativeCore,
    "Activate Junction C++, then use a05-occupancy.mjs SOURCE_MANIFEST AMIT_PREFIX LIVE_DIR LIVE_REPORT");
  const liveManifest = join(liveDirectory, "core/manifest.json");
  const [source, live, saved, actions, manifest, { recording, geometry, labels, stations }] = await Promise.all([
    loadCorridorScenario(sourceManifest), loadCorridorScenario(liveManifest), readJson(reportPath),
    readFile(join(liveDirectory, "actions.jsonl"), "utf8"), readFile(liveManifest),
    loadA05Crosswalk(amitPrefix),
  ]);
  const step = source.manifest.step_ns / 1e9;
  const demandHash = hash(JSON.stringify([source.arrivals, source.pedestrians]));
  requireValid(demandHash === saved.demand_sha256 && hash(actions) === saved.transfer.actions_sha256 &&
    [source, live, recording].every(run => run.manifest.source.recording_id === saved.recording_id) &&
    step === live.manifest.step_ns / 1e9, "Archived A05 source or action log does not match");
  const [traffic, observed] = await Promise.all([readVehicleDemand(recording, geometry, stations),
    observeRecordedPedestrians(recording, geometry, labels)]);
  const people = buildPedestrianDemand(recording, geometry, observed);
  requireValid(traffic.vehicles.length === source.arrivals.length && traffic.vehicles.every((v, i) =>
    v.tick === source.arrivals[i].tick && v.type === source.arrivals[i].type && source.arrivals[i].id === `vehicle-${i + 1}`) &&
    JSON.stringify(people.case.requests) === JSON.stringify(source.pedestrians) &&
    JSON.stringify(live.pedestrians) === JSON.stringify(source.pedestrians), "Archived requests do not match the field");
  const ids = new Map([...traffic.vehicles.map(({ source_id }, i) => [source_id, source.arrivals[i].id]),
    ...people.sourcePedestrianIds.map((id, i) => [id, people.case.requests[i].id])]);
  const movements = new Map(traffic.vehicles.map(({ movement }, i) => [source.arrivals[i].id, movement]));
  const valid = new Set();
  const field = collect(source.map.crosswalks[0], step, valid, movements);
  for await (const frame of recording.frames()) {
    if (!frame.agents.length) continue;
    valid.add(frame.tick);
    field.observe({ ...frame, agents: frame.agents.flatMap(agent => ids.has(agent.id) ? [{ ...agent, id: ids.get(agent.id) }] : []) });
  }

  const hybrid = collect(live.map.crosswalks[0], step, valid, movements);
  const world = new CorridorWorld();
  world.reset(live);
  const traceHash = createHash("sha256");
  const ledger = actions.trimEnd().split("\n");
  requireValid(ledger.length === live.manifest.duration_ticks, "Incomplete A05 action ledger");
  for (const action of ledger) {
    const frame = world.step(JSON.parse(action));
    traceHash.update(JSON.stringify(frame));
    hybrid.observe(frame.observation);
  }
  const verifiedHash = traceHash.digest("hex");
  requireValid(verifiedHash === saved.transfer.junction_trace_sha256 &&
    JSON.stringify(field.metrics()) === JSON.stringify(saved.field) &&
    JSON.stringify(hybrid.metrics()) === JSON.stringify(saved.hybrid), "A05 replay did not reproduce the archived observations");
  console.log(JSON.stringify({ recording_id: saved.recording_id, step_s: step, observed_ticks: [...valid],
    demand_sha256: demandHash, source_manifest_sha256: hash(manifest), actions_sha256: saved.transfer.actions_sha256,
    junction_trace_sha256: verifiedHash, vehicle_movement_by_id: Object.fromEntries(movements),
    field: field.trace(), hybrid: hybrid.trace() }, null, 2));
}

if (import.meta.main) await main();
