import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { nativeCore } from "../physics/native-core.js";
import { screenAnkengOutletClearances } from "./ankeng-heavy-model.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { ADAPTIVE_QUEUED_ENTRY, corridorVehicleFootprint, loadCorridorScenario } from "./corridor-world.mjs";
import { loadFreewayVdStudy } from "./freeway-vd-input.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";
import { MEASURED_VD_CLASSES } from "./vd-boundary-demand.mjs";
import { completeVdInputWindows, createConditionalVdScenario, measureWindow, station } from "./vd-conditional-trial.mjs";
import { summarizeVdMergeDiagnostics } from "./vd-merge-metrics.mjs";

const FINAL_DROP = "ankeng-after-drop-2";
const UPSTREAM_MERGES = { confluence: "ankeng-ramp-connector-1", connector: "ankeng-before-3" };
const ENTRY = "merge-section";
const OUTLET = "downstream";
const STOP_AHEAD_M = 0.5;
const RUN_IN_M = 20;
const WARMUP = 4;
const CRUISE_MPS = 14;
const STATIONS = [ENTRY, OUTLET];
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const mean = values => values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
const laneMeasurement = ({ volume, speed_kph }) => ({ volume, speed_kph });

function detectorStation(lane, binding) {
  const { direction_xy: [dx, dy], line_m: [[x, y]] } = binding;
  const side = p => (p[0] - x) * dx + (p[1] - y) * dy;
  let distance = 0;
  let station;
  for (let i = 1; i < lane.centerline_m.length; i++) {
    const from = lane.centerline_m[i - 1], to = lane.centerline_m[i];
    const length = Math.hypot(...to.map((value, j) => value - from[j]));
    const a = side(from), b = side(to);
    if (a < 0 && b >= 0) {
      requireValid(station === undefined, `Repeated detector crossing on ${lane.id}`);
      station = distance + (-a / (b - a)) * length;
    }
    distance += length;
  }
  requireValid(Number.isFinite(station), `No directed detector crossing on ${lane.id}`);
  return station;
}

function clipSource(lane, binding, route) {
  const removed = detectorStation(lane, binding) - RUN_IN_M - STOP_AHEAD_M;
  requireValid(Number.isFinite(removed) && removed > 0, `Missing room before detector on ${lane.id}`);
  const start = poseAt(route, removed, 1).position_m;
  const span = route.parts[0].segment.spans.findIndex(row => row.end > removed);
  requireValid(span >= 0, `No valid clipping segment on ${lane.id}`);
  return { length_removed_m: removed, centerline_m: [start, ...lane.centerline_m.slice(span + 1)] };
}

function cutModel(scene) {
  const detectorBindings = scene.manifest.generation.detector_bindings.filter(row => STATIONS.includes(row.id));
  const bindings = new Map(detectorBindings.find(row => row.id === ENTRY).lanes.map(row => [row.lane_id, row]));
  const modelRoutes = compileRoutes(scene.map);
  const lanes = scene.map.lanes.filter(row => !row.id.startsWith("ankeng-ramp-"));
  const shifts = new Map();
  const clipped = lanes.map(lane => {
    if (!bindings.has(lane.id)) return lane;
    const { length_removed_m, centerline_m } = clipSource(lane, bindings.get(lane.id), modelRoutes([lane.id]));
    shifts.set(lane.id, length_removed_m);
    return { ...lane, centerline_m };
  });
  const map = { ...scene.map, lanes: clipped, merge_zones: scene.map.merge_zones.filter(zone => zone.target_lane_id === FINAL_DROP) };
  delete map.destination_groups;
  const clippedRoute = compileRoutes(map);
  map.path_conflicts = map.path_conflicts?.map(zone => ({ ...zone, paths: zone.paths.map(path => path.map(section => {
    const shift = shifts.get(section.lane_id) ?? 0;
    requireValid(section.start_s_m >= shift, `Cut bisects an existing path conflict on ${section.lane_id}`);
    return { ...section, start_s_m: section.start_s_m - shift, end_s_m: Math.min(section.end_s_m - shift, clippedRoute([section.lane_id]).length) };
  })) }));
  const routes = [...bindings.values()].map(({ id, lane_id }) => ({ detector_id: ENTRY, lane_id: id, start_lane_id: lane_id,
    end_lane_id: `ankeng-tunnel-${Math.min(Number(id), 2)}` }));
  return { map, routes, detectorBindings, source: scene.manifest.generation.mapping,
    vehicle_classes: MEASURED_VD_CLASSES, entry_front_s_m: RUN_IN_M };
}

function applyMergePolicy(map, target, policy) {
  requireValid(["following", "short-outlet", "stop-safe", "steady"].includes(policy), "Unknown merge policy");
  const index = map.merge_zones.findIndex(row => row.target_lane_id === target);
  requireValid(index >= 0, `Expected merge zone at ${target}`);
  const zone = { ...map.merge_zones[index] };
  map.merge_zones[index] = zone;
  if (policy === "following") {
    zone.mode = "approach_following";
    return { policy, target_lane_id: target };
  }
  const screening = screenAnkengOutletClearances({ ...map, merge_zones: [zone] });
  zone.outlet_clearance_m = screening.zones[0].screened_m;
  if (policy === "stop-safe" || policy === "steady") {
    zone.mode = "predictive_zipper";
    zone.zipper_turn_policy = "prefer_ready_rival";
    zone.zipper_approach_policy = "stop_safe";
    if (policy === "steady") zone.zipper_pacing = "steady_approach";
  }
  return { policy, screening };
}

function metrics(rows) {
  return Object.fromEntries(["volume", "speed_kph"].map(key => {
    const pairs = rows.filter(row => row.field[key] !== null && row.simulated[key] !== null);
    return [key, { pairs: pairs.length, observed_mean: mean(pairs.map(row => row.field[key])),
      simulated_mean: mean(pairs.map(row => row.simulated[key])),
      mae: mean(pairs.map(row => Math.abs(row.field[key] - row.simulated[key]))) }];
  }));
}

const BODY_METRES = Object.fromEntries(Object.entries({ S: "car", M: "motorcycle", L: "heavy_vehicle", T: "articulated_vehicle" })
  .map(([code, type]) => [code, corridorVehicleFootprint(type).length_m]));
const INLETS = ["mainline-inlet", "ramp-ws", "ramp-es"];

function inScopeLaneMetres(scene, sources, destination) {
  const byId = new Map(scene.map.lanes.map(lane => [lane.id, lane]));
  const bindings = new Map(scene.manifest.generation.detector_bindings.map(row => [row.id, row.lanes]));
  const starts = sources.flatMap(id => bindings.get(id));
  const stops = new Map(bindings.get(destination).map(binding => [binding.lane_id, binding]));
  const sections = new Map();
  const route = compileRoutes(scene.map);
  function traverse(id, start = 0) {
    const lane = byId.get(id);
    const end = stops.has(id) ? detectorStation(lane, stops.get(id)) : route([id]).length;
    requireValid(end > start, `Invalid conservation segment on ${id}`);
    const existing = sections.get(id);
    sections.set(id, { from: Math.min(start, existing?.from ?? start), end });
    if (stops.has(id) || existing) return;
    requireValid(lane.successors.length > 0, `Conservation path missed ${destination}`);
    for (const next of lane.successors) traverse(next);
  }
  for (const binding of starts) traverse(binding.lane_id, detectorStation(byId.get(binding.lane_id), binding));
  return [...sections.values()].reduce((total, row) => total + row.end - row.from, 0);
}

function scoreFieldBudget(field, scene) {
  const segments = [];
  const available = inScopeLaneMetres(scene, INLETS, ENTRY);
  const classes = Object.keys(BODY_METRES);
  const zero = () => Object.fromEntries(classes.map(code => [code, 0]));
  let running;
  for (const bin of field.bins) {
    const counts = Object.fromEntries(bin.detectors.map(row => [row.id, station(row.lanes).volume]));
    if (![...INLETS, ...STATIONS].every(id => Number.isInteger(counts[id]))) {
      running = undefined;
      continue;
    }
    running ??= { first_utc: bin.label_utc, minutes: 0, upstream_and_ramps: 0, merge: 0, outlet: 0,
      intermediate_storage_change_upper: 0, intermediate_storage_change_lower: 0,
      outlet_storage_change_upper: 0, outlet_storage_change_lower: 0, upstream_classes: zero(), merge_classes: zero(),
      minimum_initial_by_class: zero() };
    if (!running.minutes) segments.push(running);
    running.minutes++;
    running.last_utc = bin.label_utc;
    running.upstream_and_ramps += INLETS.reduce((sum, id) => sum + counts[id], 0);
    for (const row of bin.detectors) {
      const group = row.id === ENTRY ? running.merge_classes : INLETS.includes(row.id) ? running.upstream_classes : null;
      if (!group) continue;
      for (const lane of row.lanes) for (const code of classes) group[code] += lane.volume_by_class[code] ?? 0;
    }
    for (const code of classes) {
      running.minimum_initial_by_class[code] = Math.max(running.minimum_initial_by_class[code],
        running.merge_classes[code] - running.upstream_classes[code]);
    }
    running.minimum_initial_body_metres = classes.reduce((sum, code) =>
      sum + running.minimum_initial_by_class[code] * BODY_METRES[code], 0);
    running.merge += counts[ENTRY];
    running.outlet += counts[OUTLET];
    const balance = running.upstream_and_ramps - running.merge;
    const after = running.merge - running.outlet;
    running.intermediate_storage_change_upper = Math.max(running.intermediate_storage_change_upper, balance);
    running.intermediate_storage_change_lower = Math.min(running.intermediate_storage_change_lower, balance);
    running.outlet_storage_change_upper = Math.max(running.outlet_storage_change_upper, after);
    running.outlet_storage_change_lower = Math.min(running.outlet_storage_change_lower, after);
  }
  return { modeled_lane_metres_between_inlets_and_merge: available, body_metres_by_code: BODY_METRES, segments };
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { export: { type: "string" },
    window: { type: "string", default: "0" }, sumo: { type: "string" }, headway: { type: "string" },
    adaptive: { type: "boolean" }, "small-body-lane-1": { type: "boolean" }, "full-entry": { type: "boolean" },
    "final-merge": { type: "string" }, "upstream-outlet": { type: "string" } } });
  const [referenceManifest, fieldDirectory] = positionals;
  requireValid(positionals.length === 2 && /^\d+$/.test(values.window),
    "Usage: node engine-field-ankeng-cut.mjs FULL_SCENE_MANIFEST FIELD_DIR [--window INDEX] [--export DIR | --sumo REPORT] [--headway SECONDS] [--adaptive] [--final-merge following|short-outlet|stop-safe|steady] [--small-body-lane-1 | --full-entry [--upstream-outlet confluence|connector|both]]");
  const fullEntry = values["full-entry"] === true;
  requireValid(!fullEntry || !(values["small-body-lane-1"] || values.headway || values.sumo || values.export),
    "Full entry comparison supports only changes to admission and merge controls");
  const upstreamOutlet = values["upstream-outlet"];
  requireValid(upstreamOutlet === undefined || fullEntry &&
    (upstreamOutlet === "both" || Object.hasOwn(UPSTREAM_MERGES, upstreamOutlet)),
  "An upstream outlet comparison requires full entry and confluence, connector, or both");
  const [full, { field }] = await Promise.all([loadCorridorScenario(referenceManifest),
    loadFreewayVdStudy(join(fieldDirectory, "study.json"), join(fieldDirectory, "VD.xml"), fieldDirectory)]);
  const fixed = full.manifest.generation;
  const model = fullEntry ? { map: full.map, detectorBindings: fixed.detector_bindings, outcomeIds: STATIONS,
    routes: [...new Map(full.arrivals.map(row => [row.start_lane_id, {
      detector_id: row.vd_origin.detector_id, lane_id: row.vd_origin.lane_id, start_lane_id: row.start_lane_id,
      end_lane_id: row.end_lane_id,
    }])).values()] } : cutModel(full);
  const finalMerge = values["final-merge"] && applyMergePolicy(model.map, FINAL_DROP, values["final-merge"]);
  const upstreamMerge = upstreamOutlet && (upstreamOutlet === "both" ?
    Object.values(UPSTREAM_MERGES) : [UPSTREAM_MERGES[upstreamOutlet]]).map(target =>
    applyMergePolicy(model.map, target, "short-outlet"));
  if (values.adaptive) model.admission = ADAPTIVE_QUEUED_ENTRY;
  if (values.headway !== undefined) {
    const seconds = Number(values.headway);
    requireValid(Number.isFinite(seconds) && seconds > 0, "Expected a positive headway");
    model.following = "leader-braking-v1";
    model.leader_headway_s = seconds;
  }
  const windows = fullEntry ? [fixed.window] : completeVdInputWindows(field, model.routes, WARMUP + 1);
  const window = windows[Number(values.window)];
  requireValid(window && window.first_label_utc === field.bins[window.start_minute_index]?.label_utc &&
    window.start_minute_index + window.minutes <= field.minutes, "Invalid field and scene window alignment");
  const scenario = fullEntry ? { ...full, manifest: { ...full.manifest, closed_loop: { ...full.manifest.closed_loop,
    ...(values.adaptive && { admission: ADAPTIVE_QUEUED_ENTRY }) } } } :
    createConditionalVdScenario(model, field, window, CRUISE_MPS, "field-cut");
  if (!fullEntry) scenario.manifest.generation.experiment = "ankeng-merge-section-boundary-v1";
  if (values["small-body-lane-1"]) {
    for (const request of scenario.arrivals) if (request.vd_origin.lane_id === "1" && ["heavy_vehicle", "articulated_vehicle"].includes(request.type)) {
      request.type = "car";
      request.vd_origin.car_proxy = true;
    }
    scenario.manifest.generation.heavy_labeled_lane_1_as_small_class_sensitivity = true;
  }
  const fieldLanesAt = (index, id) => field.bins[index].detectors.find(row => row.id === id).lanes;
  const fieldAt = (index, id) => station(fieldLanesAt(index, id));
  if (values.export) {
    console.log(await writeCorridorPackage(scenario, values.export));
    return;
  }
  let series, accounting, engine, mergeDiagnostics, laneSeries;
  if (values.sumo) {
    const report = JSON.parse(await readFile(values.sumo, "utf8"));
    requireValid(sha(`${JSON.stringify(scenario.arrivals, null, 2)}\n`) === report.source_demand_sha256 &&
      sha(`${JSON.stringify(scenario.map, null, 2)}\n`) === report.source_map_sha256 &&
      report.warmup_minutes === WARMUP && report.scenario_id === scenario.manifest.scenario_id &&
      JSON.stringify(report.window) === JSON.stringify(window), "SUMO input or warmup differs from Junction");
    series = report.series.map(row => ({ ...row, field: fieldAt(row.minute_index, row.detector_id) }));
    accounting = report.accounting;
    engine = report.sumo_version;
  } else {
    const result = measureWindow(model, scenario, WARMUP, { auditDrop: true, auditVehicleClasses: true, auditFlowStages: true,
      auditAdmission: true, auditQueue: fullEntry, auditWarmup: true, auditPathConflicts: true, auditSafetyBrakes: true, captureFootprintWitnesses: true });
    laneSeries = [];
    series = result.bins.flatMap(bin => bin.detectors.map(row => {
      const minute_index = window.start_minute_index + bin.minute_index;
      const label_utc = field.bins[minute_index].label_utc;
      // Boundary requests are injected at the inlet lines. Only downstream crossings are scored.
      if (STATIONS.includes(row.id)) {
        const fieldLanes = new Map(fieldLanesAt(minute_index, row.id).map(lane => [lane.id, lane]));
        for (const lane of row.lanes) {
          const observed = fieldLanes.get(lane.id);
          requireValid(observed, `Missing field binding at ${row.id} lane ${lane.id}`);
          laneSeries.push({ minute_index, label_utc, detector_id: row.id, lane_id: lane.id, simulated_lane_id: lane.lane_id,
            simulated: laneMeasurement(lane), field: laneMeasurement(observed) });
        }
      }
      return { minute_index, detector_id: row.id, label_utc, simulated: station(row.lanes), field: fieldAt(minute_index, row.id) };
    }));
    accounting = result.demand;
    mergeDiagnostics = Object.fromEntries([...result.merges].map(([id, merge]) =>
      [id, summarizeVdMergeDiagnostics([merge], scenario.manifest.step_ns / 1e9)]));
    engine = nativeCore ? "junction-cpp" : "junction-js";
  }
  const laneScores = laneSeries && Object.fromEntries(Object.entries(Object.groupBy(laneSeries, row => row.detector_id))
    .map(([id, rows]) => [id, Object.fromEntries(Object.entries(Object.groupBy(rows, row => row.lane_id))
      .map(([lane, minutes]) => [lane, metrics(minutes)]))]));
  console.log(JSON.stringify({ engine, scope: fullEntry ? "full three-inlet source package" : "measured 32K+190 inflow, fixed lane paths", junction_policy: scenario.manifest.closed_loop, windows, window, warmup_minutes: WARMUP,
    boundary_sha256: sha(JSON.stringify(scenario.arrivals)), field_count_budget: scoreFieldBudget(field, full),
    scores: Object.fromEntries(STATIONS.map(id => [id, metrics(series.filter(row => row.detector_id === id))])), accounting,
    final_merge: finalMerge, upstream_merges: upstreamMerge, merge_diagnostics: mergeDiagnostics, lane_scores: laneScores, lane_series: laneSeries, series }, null, 2));
}

if (import.meta.main) await main();
