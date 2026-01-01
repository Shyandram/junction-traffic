import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { nativeCore } from "../physics/native-core.js";
import { screenAnkengOutletClearances } from "./ankeng-heavy-model.mjs";
import { ARTICULATED_TYPE, compileArticulatedPath } from "./articulated-merge-geometry.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { loadCorridorScenario } from "./corridor-world.mjs";
import { loadFreewayVdStudy } from "./freeway-vd-input.mjs";
import { createLaneNetwork, requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { measureWindow, station } from "./vd-conditional-trial.mjs";
import { summarizeVdMergeDiagnostics } from "./vd-merge-metrics.mjs";

const WARMUP = 4;
const STATIONS = ["merge-section", "downstream"];
const CONNECTOR = "ankeng-before-3";
const FINAL = "ankeng-after-drop-2";
const LINKED_POLICIES = new Map([
  ["extended", { shortTargets: [] }],
  ["short-connector", { shortTargets: [CONNECTOR] }],
  ["short-final", { shortTargets: [FINAL] }],
  ["short-both", { shortTargets: [CONNECTOR, FINAL] }],
  ["ready-connector", { shortTargets: [CONNECTOR, FINAL], readyTargets: [CONNECTOR], approach: "stop_safe" }],
  ["ready-final", { shortTargets: [CONNECTOR, FINAL], readyTargets: [FINAL], approach: "stop_safe" }],
  ["ready-both", { shortTargets: [CONNECTOR, FINAL], readyTargets: [CONNECTOR, FINAL], approach: "stop_safe" }],
  ["receiving-both", { shortTargets: [CONNECTOR, FINAL], readyTargets: [CONNECTOR, FINAL], approach: "receiving_space" }],
  ["receiving-connector", { shortTargets: [CONNECTOR, FINAL], readyTargets: [CONNECTOR, FINAL],
    approach: "stop_safe", requireSpaceAt: CONNECTOR }],
  ["receiving-final", { shortTargets: [CONNECTOR, FINAL], readyTargets: [CONNECTOR, FINAL],
    approach: "stop_safe", requireSpaceAt: FINAL }],
]);
const sha = value => createHash("sha256").update(value).digest("hex");

function extendHolds(map, screen) {
  const zones = new Map(screen.zones.map(row => [row.target_lane_id, row]));
  return { ...map, merge_zones: map.merge_zones.map(zone => {
    const cases = zones.get(zone.target_lane_id)?.cases;
    requireValid(cases?.length > 0, `Missing screening data at ${zone.target_lane_id}`);
    if (!cases.some(row => row.configured_hold_shortfall_m > 0)) return zone;
    const holds = {};
    for (const row of cases) {
      holds[row.approach] ??= {};
      const byType = holds[row.approach];
      byType[row.waiting_type] = Math.max(byType[row.waiting_type] ?? row.configured_hold_m, row.articulated_hold_m);
    }
    return { ...zone, hold_distance_m: Math.max(zone.hold_distance_m, ...Object.values(holds).flatMap(Object.values)),
      approach_hold_by_type_m: holds };
  }) };
}

export function configureAnkengLinkedTrial(map, screen, name) {
  const policy = LINKED_POLICIES.get(name);
  requireValid(policy, `Unknown linked-merge trial ${name}`);
  const extended = extendHolds(map, screen);
  if (!policy.shortTargets.length) return extended;
  const geometry = new Map(screen.zones.map(zone => [zone.target_lane_id, zone]));
  const rigid = new Map(screenAnkengOutletClearances(extended).zones.map(zone => [zone.target_lane_id, zone]));
  return { ...extended, merge_zones: extended.merge_zones.map(zone => {
    const target = zone.target_lane_id;
    if (!policy.shortTargets.includes(target)) return zone;
    const values = geometry.get(target)?.cases.map(row => row.articulated_outlet_clearance_m);
    requireValid(values?.length && values.every(Number.isFinite) && rigid.has(target), `Incomplete outlet screening at ${target}`);
    const clearance = Math.max(rigid.get(target).screened_m, ...values);
    requireValid(clearance > 0 && clearance <= zone.outlet_clearance_m, `Invalid linked outlet clearance at ${target}`);
    return { ...zone, outlet_clearance_m: clearance,
      ...(policy.readyTargets?.includes(target) && { mode: "predictive_zipper", zipper_turn_policy: "prefer_ready_rival",
        zipper_approach_policy: policy.requireSpaceAt === target ? "receiving_space" : policy.approach,
        zipper_pacing: "steady_approach" }) };
  }) };
}

export function createGeometryAudit(scenario, drawbar) {
  const map = scenario.map;
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const network = createLaneNetwork(map);
  const routeFor = compileRoutes(map);
  const shapes = new Map();
  const routes = new Map();
  const seams = map.merge_zones.map(zone => lanes.get(zone.target_lane_id).centerline_m[0]);
  const near = ({ position_m: [x, y] }) => seams.some(([sx, sy]) => (x - sx) ** 2 + (y - sy) ** 2 <= 70 ** 2);
  for (const arrival of scenario.arrivals) {
    if (arrival.type !== ARTICULATED_TYPE) continue;
    const { start_lane_id: start, end_lane_id: end } = arrival;
    const key = JSON.stringify([start, end]);
    if (!shapes.has(key)) {
      const ids = network.findRoute(start, end, ARTICULATED_TYPE);
      requireValid(ids?.length > 0, `Missing articulated route ${start} -> ${end}`);
      const route = routeFor(ids);
      shapes.set(key, { pose: compileArticulatedPath(route, drawbar),
        offsets: new Map(route.parts.map(({ offset, segment }) => [segment.location.lane_id, offset])) });
    }
    routes.set(arrival.id, shapes.get(key));
  }
  const audit = createCorridorFootprintAudit({ includeSameSection: true, captureWitnesses: true, sweptActor: near });
  return {
    step({ agents }) {
      audit.step(agents.filter(near).flatMap(agent => {
        if (agent.type !== ARTICULATED_TYPE) return [agent];
        const shape = routes.get(agent.id);
        const offset = shape?.offsets.get(agent.lane_id);
        requireValid(offset !== undefined, `Unexpected reroute of ${agent.id} at ${agent.lane_id}`);
        return shape.pose(offset + agent.s_m).map(body => ({ ...agent, ...body,
          id: `${agent.id}:${body.body}`, body_owner_id: agent.id }));
      }));
    },
    result: () => ({ drawbar_m: drawbar, ...audit.result() }),
  };
}

function score(bins, field, window) {
  const series = bins.flatMap(bin => {
    const index = window.start_minute_index + bin.minute_index;
    const observed = field.bins[index];
    requireValid(observed, `Missing field minute ${index}`);
    return bin.detectors.filter(row => STATIONS.includes(row.id)).map(row => ({
      label_utc: observed.label_utc, station: row.id, simulated: station(row.lanes),
      field: station(observed.detectors.find(detector => detector.id === row.id).lanes),
    }));
  });
  const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const scores = Object.fromEntries(STATIONS.map(id => [id, Object.fromEntries(["volume", "speed_kph"].map(metric => {
    const pairs = series.filter(row => row.station === id && Number.isFinite(row.field[metric]) && Number.isFinite(row.simulated[metric]));
    return [metric, { pairs: pairs.length, observed_mean: mean(pairs.map(row => row.field[metric])),
      simulated_mean: mean(pairs.map(row => row.simulated[metric])),
      mae: mean(pairs.map(row => Math.abs(row.field[metric] - row.simulated[metric]))) }];
  }))]));
  return { scores, series };
}

async function main() {
  const { positionals, values: { linked } } = parseArgs({ allowPositionals: true, options: { linked: { type: "string" } } });
  const [manifest, fieldDirectory, screening] = positionals;
  requireValid(positionals.length === 3 && nativeCore,
    "Usage: activate Junction C++, then run ankeng-articulated-replay.mjs MANIFEST FIELD_DIR SCREENING_JSON [--linked POLICY]");
  const [scenario, { field }, screen] = await Promise.all([loadCorridorScenario(manifest),
    loadFreewayVdStudy(join(fieldDirectory, "study.json"), join(fieldDirectory, "VD.xml"), fieldDirectory),
    readFile(screening, "utf8").then(JSON.parse)]);
  const rawMap = await readFile(join(dirname(manifest), scenario.manifest.map));
  requireValid(screen.map_sha256 === sha(rawMap) && JSON.stringify(JSON.parse(rawMap)) === JSON.stringify(scenario.map),
    "Screening must be for the archived scene map");
  const { window, detector_bindings: detectorBindings } = scenario.manifest.generation;
  requireValid(field.bins[window.start_minute_index]?.label_utc === window.first_label_utc,
    "Archived scenario and field minute do not match");
  const routes = [...new Map(scenario.arrivals.map(row => [row.start_lane_id, row])).values()];
  const trials = {};
  const variants = linked === undefined ? [["original", scenario.map], ["extended", extendHolds(scenario.map, screen)]] :
    [[linked, configureAnkengLinkedTrial(scenario.map, screen, linked)]];
  for (const [name, map] of variants) {
    const current = { ...scenario, map };
    const audits = screen.drawbar_m.map(drawbar => createGeometryAudit(current, drawbar));
    const sharedLane = { observed_frames: 0, active_vehicle_frames: 0, stopped_vehicle_frames: 0, peak_active: 0 };
    const dt = scenario.manifest.step_ns / 1e9;
    const result = measureWindow({ map, detectorBindings, outcomeIds: STATIONS, routes }, current, WARMUP, {
      auditSafetyBrakes: true, auditPathConflicts: true, auditFlowStages: linked !== undefined,
      observeFrame: observation => {
        for (const audit of audits) audit.step(observation);
        if (linked === undefined || observation.tick * dt < WARMUP * 60) return;
        const occupants = observation.agents.filter(agent => agent.lane_id === CONNECTOR);
        sharedLane.observed_frames++;
        sharedLane.active_vehicle_frames += occupants.length;
        sharedLane.peak_active = Math.max(sharedLane.peak_active, occupants.length);
        sharedLane.stopped_vehicle_frames += occupants.filter(agent => Math.hypot(...agent.velocity_mps) <= 0.2).length;
      },
    });
    trials[name] = { merge_zones: map.merge_zones, ...score(result.bins, field, window), demand: result.demand,
      footprint_audits: audits.map(audit => audit.result()),
      ...(linked !== undefined && { shared_lane: sharedLane, merge_diagnostics: Object.fromEntries(
        [...result.merges].map(([target, merge]) => [target, summarizeVdMergeDiagnostics([merge], dt)])) }) };
  }
  if (linked === undefined) {
    requireValid(trials.original.demand.demand_sha256 === trials.extended.demand.demand_sha256, "Replay demand changed");
  }
  console.log(JSON.stringify({ engine: "junction-cpp", window, warmup_minutes: WARMUP, map_sha256: screen.map_sha256, trials }, null, 2));
}

if (import.meta.main) await main();
