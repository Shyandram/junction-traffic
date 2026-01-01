import { createHash } from "node:crypto";
import { alignAnkengDetectorEntry } from "./ankeng-detector-entry.mjs";
import { createAnkengConnectorAudit } from "./ankeng-connector-audit.mjs";
import { createAnkengDropFoe } from "./ankeng-drop-foes.mjs";
import { createAnkengDropFootprintAudit, screenAnkengDropHold } from "./ankeng-drop-hold.mjs";
import { createAnkengHeavyModel, screenAnkengClassHolds, screenAnkengOutletClearances } from "./ankeng-heavy-model.mjs";
import { compareLaneDistributions } from "./ankeng-lane-distribution-metrics.mjs";
import { probeAnkengLaneChangeZone } from "./ankeng-lane-change-survey.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { COMPACT_KEEP_CLEAR_COMMITMENT, KEEP_CLEAR_COMMITMENT, PROGRESS_COMMITMENT, RELATIVE_BRAKING_GAP } from "./corridor-lane-change.mjs";
import { LEADER_BRAKING } from "./corridor-leader-braking.mjs";
import { ADAPTIVE_QUEUED_ENTRY, CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { compareVdSeries } from "./freeway-vd-study.mjs";
import { createLaneNetwork, isId, requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { createSimVdObserver } from "./sim-vd.mjs";
import { buildVdBoundaryDemand, MEASURED_VD_CLASSES } from "./vd-boundary-demand.mjs";
import { summarizeVdFlowStages } from "./vd-flow-stages.mjs";
import { createVdLaneTransferAudit } from "./vd-lane-transfer-audit.mjs";
import { summarizeVdMergeDiagnostics } from "./vd-merge-metrics.mjs";
import { createVdQueueBottleneckAudit } from "./vd-queue-bottleneck.mjs";
import { summarizeStationFlowBudget } from "./vd-station-flow-budget.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const STEP_NS = 100_000_000;
const TICKS_PER_MINUTE = 60e9 / STEP_NS;
const ANKENG_WARMUP_MINUTES = { "warmup-4": 4, "warmup-15": 15 };
const ANKENG_CAPACITY_WARMUP_MINUTES = { "capacity-warmup-4": 4, "capacity-warmup-15": 15 };
const FINAL_DROP_LANE = "ankeng-after-drop-2";
const ANKENG_CAPACITY_VARIANTS = {
  "exclusive-8": { merge_mode: "exclusive", min_cruise_mps: 8 },
  "exclusive-14": { merge_mode: "exclusive", min_cruise_mps: 14 },
  "approach-following-8": { merge_mode: "approach_following", min_cruise_mps: 8 },
  "approach-following-14": { merge_mode: "approach_following", min_cruise_mps: 14 },
};
const ANKENG_FOLLOWING_VARIANTS = {
  "exclusive-14": ANKENG_CAPACITY_VARIANTS["exclusive-14"],
  "moving-leader-14": { ...ANKENG_CAPACITY_VARIANTS["exclusive-14"], following: LEADER_BRAKING },
};
const ANKENG_ADMISSION_VARIANTS = {
  "exclusive-14": ANKENG_CAPACITY_VARIANTS["exclusive-14"],
  "adaptive-entry-14": { ...ANKENG_CAPACITY_VARIANTS["exclusive-14"], admission: ADAPTIVE_QUEUED_ENTRY },
};
const ANKENG_ZIPPER_VARIANTS = {
  "exclusive-14": ANKENG_CAPACITY_VARIANTS["exclusive-14"],
  "predictive-zipper-14": { merge_mode: "predictive_zipper", min_cruise_mps: 14,
    merge_target_lane_id: FINAL_DROP_LANE },
};

export function completeVdInputWindows(observed, routes, minimum) {
  requireValid(Number.isSafeInteger(minimum) && minimum > 0, "Expected a positive minimum VD window length");
  const windows = [];
  let start = null;
  for (let minute = 0; minute <= observed.bins.length; minute++) {
    const bin = observed.bins[minute];
    const complete = bin && routes.every(route => {
      const lane = bin.detectors.find(row => row.id === route.detector_id)?.lanes.find(row => row.id === route.lane_id);
      return Number.isSafeInteger(lane?.volume) && lane.volume >= 0 && lane.status === "observed";
    });
    if (complete) {
      if (start === null) start = minute;
    } else if (start !== null) {
      const minutes = minute - start;
      if (minutes >= minimum) windows.push({ start_minute_index: start, minutes, first_label_utc: observed.bins[start].label_utc });
      start = null;
    }
  }
  return windows;
}

export function createConditionalVdScenario(model, observed, window, floor, role) {
  requireValid(Number.isFinite(floor) && floor > 0 && isId(role), "Invalid VD conditional scenario policy");
  const { vehicle_classes, entry_front_s_m, destination_group_id, lane_change_trial, es_alignment, leader_headway_s, arrival_timing } = model;
  const { arrivals, coverage } = buildVdBoundaryDemand(observed, model.routes, { ...window, step_ns: STEP_NS, vehicle_classes, arrival_timing });
  requireValid(coverage.missing_minutes.length === 0, "Conditional VD replay requires contiguous measured inlet coverage");
  const measuredClasses = vehicle_classes === MEASURED_VD_CLASSES;
  requireValid(arrivals.every(({ type }) => type === "car" || (measuredClasses && (type === "heavy_vehicle" || type === "articulated_vehicle"))),
    "Observed vehicle class is incompatible with the restricted freeway model");
  for (const row of arrivals) {
    row.desired_mps = Math.max(row.entry_speed_mps, floor);
    if (entry_front_s_m !== undefined) row.entry_front_s_m = entry_front_s_m;
    if (destination_group_id !== undefined) row.destination_group_id = destination_group_id;
  }
  const date = observed.start_at.slice(0, 10);
  return { map: model.map, arrivals, manifest: { schema_version: "0.1",
    scenario_id: `ankeng-vd-${role}-${date}-${window.start_minute_index}`, site_id: "ankeng-n3-southbound",
    coordinate_frame: model.map.coordinate_frame, step_ns: STEP_NS, duration_ticks: window.minutes * TICKS_PER_MINUTE,
    source: { dataset: "freeway-bureau-vd-v2", recording_id: date },
    closed_loop: { model: "lane-following-v1", ...(model.following ? { following: model.following } : {}),
      ...(leader_headway_s === undefined ? {} : { leader_headway_s }),
      ...(model.admission ? { admission: model.admission } : {}) },
    generation: { experiment: "conditional-vd-ankeng", window, min_cruise_mps: floor, mapping: model.source,
      merge_mode: model.map.merge_zones[0].mode ?? "exclusive",
      ...(measuredClasses ? { vehicle_classes } : {}), ...(entry_front_s_m === undefined ? {} : { entry_front_s_m }),
      ...(lane_change_trial ? { lane_change_trial } : {}),
      ...(es_alignment ? { es_alignment } : {}),
      ...(arrival_timing && { arrival_timing }),
      detector_bindings: model.detectorBindings } } };
}

export function station(lanes) {
  if (!lanes || lanes.some(row => row.volume === null)) return { volume: null, speed_kph: null };
  const volume = lanes.reduce((sum, row) => sum + row.volume, 0);
  const completeSpeeds = lanes.every(row => !row.volume || row.speed_kph !== null);
  return { volume, speed_kph: volume && completeSpeeds ? lanes.reduce((sum, row) => sum + row.volume * (row.speed_kph ?? 0), 0) / volume : null };
}

function stationFlowStages(bin, inletIds, admitted) {
  const count = id => station(bin.detectors.find(row => row.id === id)?.lanes).volume;
  const incoming = inletIds.map(count);
  return { inlet: admitted ?? (incoming.every(Number.isSafeInteger) ? incoming.reduce((sum, n) => sum + n, 0) : null),
    merge: count("merge-section"), outlet: count("downstream") };
}

function errorSummary(series, key) {
  const paired = series.filter(row => row.field[key] !== null && row.simulated[key] !== null);
  const errors = paired.map(row => row.simulated[key] - row.field[key]);
  return { paired_minutes: errors.length,
    field_mean: paired.length ? paired.reduce((total, row) => total + row.field[key], 0) / paired.length : null,
    simulated_mean: paired.length ? paired.reduce((total, row) => total + row.simulated[key], 0) / paired.length : null,
    mae: errors.length ? errors.reduce((total, error) => total + Math.abs(error), 0) / errors.length : null,
    bias: errors.length ? errors.reduce((total, error) => total + error, 0) / errors.length : null };
}

function createVdClassAccounting(arrivals) {
  const classes = new Map();
  const byTrip = new Map();
  for (const { id, type, vd_origin: { vehicle_class } } of arrivals) {
    if (!classes.has(vehicle_class)) classes.set(vehicle_class, { simulated_type: type, requests: 0, completed: 0, on_road_at_end: 0 });
    const counts = classes.get(vehicle_class);
    counts.requests++;
    byTrip.set(id, counts);
  }
  return {
    complete: id => { byTrip.get(id).completed++; },
    result(agents) {
      for (const { id } of agents) byTrip.get(id).on_road_at_end++;
      return Object.fromEntries([...classes].map(([key, counts]) => [key, { ...counts,
        queued_at_end: counts.requests - counts.completed - counts.on_road_at_end }]));
    },
  };
}

function hashMeasuredDemand(arrivals) {
  const measured = arrivals.map(({ type, vd_origin: { car_proxy, ...vd_origin }, ...arrival }) => ({ ...arrival, vd_origin }));
  return createHash("sha256").update(JSON.stringify(measured)).digest("hex");
}

function arrivalTimingAudit(arrivals) {
  const fixed = arrivals.map(({ tick, ...row }) => row).sort((a, b) => a.id < b.id ? -1 : Number(a.id > b.id));
  const ws = new Set(arrivals.filter(row => row.start_lane_id === "ankeng-ramp-ws-0").map(row => row.tick));
  const es = new Set(arrivals.filter(row => row.start_lane_id === "ankeng-ramp-es-1").map(row => row.tick));
  return { demand_without_request_tick_sha256: createHash("sha256").update(JSON.stringify(fixed)).digest("hex"),
    simultaneous_ws_es_outer_request_ticks: ws.intersection(es).size };
}

export function measureWindow(model, scenario, skip, { auditDrop, auditVehicleClasses, auditAdmission, auditLaneChanges,
  auditPathConflicts, auditTransferChain, auditFlowStages, auditQueue, auditArrivalTiming, auditSafetyBrakes, captureFootprintWitnesses,
  auditWarmup, observeFrame }) {
  const world = new CorridorWorld();
  const detector = createSimVdObserver(scenario, model.detectorBindings);
  const connectorAudit = model.outcomeIds ? createAnkengConnectorAudit(scenario.map) : null;
  const dropAudit = auditDrop ? createAnkengDropFootprintAudit(scenario.map) : null;
  const classAccounting = auditVehicleClasses ? createVdClassAccounting(scenario.arrivals) : null;
  const corridorAudit = auditVehicleClasses || auditAdmission || auditLaneChanges ?
    createCorridorFootprintAudit({ trackLaneChanges: auditLaneChanges, captureWitnesses: captureFootprintWitnesses }) : null;
  const laneChanges = auditLaneChanges ? createVdLaneTransferAudit(STEP_NS) : null;
  const completedByOutlet = laneChanges ? new Map(model.map.destination_groups[0].lane_ids.map(lane => [lane, 0])) : null;
  const completedIds = laneChanges ? new Set() : null;
  const flowCompleted = auditFlowStages ? new Set() : null;
  const queueAudit = auditQueue ? createVdQueueBottleneckAudit(scenario.arrivals, STEP_NS) : null;
  const entry = auditAdmission ? { admitted: 0, delayed: 0, delayed_rolling: 0, wait_ticks: 0 } : null;
  const merges = new Map(model.map.merge_zones.map(({ target_lane_id, approach_lane_ids }) => [target_lane_id, {
    approaches: new Set(approach_lane_ids), byStartLane: new Map(), crossings: [], wait_vehicle_ticks: { merge_queue: 0, merge_yield: 0 },
  }]));
  const byApproach = new Map();
  for (const merge of merges.values()) {
    for (const lane of merge.approaches) {
      if (!byApproach.has(lane)) byApproach.set(lane, []);
      byApproach.get(lane).push(merge);
    }
  }
  const network = createLaneNetwork(model.map);
  for (const { start_lane_id, end_lane_id } of model.routes) {
    const route = network.findRoute(start_lane_id, end_lane_id, "car");
    for (const [target, merge] of merges) {
      const index = route?.indexOf(target) ?? -1;
      if (index > 0) merge.byStartLane.set(start_lane_id, route[index - 1]);
    }
  }
  const startByTrip = new Map(scenario.arrivals.map(row => [row.id, row.start_lane_id]));
  const sourceByTrip = new Map(scenario.arrivals.map(row => [row.id, row.vd_origin.detector_id]));
  const requests = new Map();
  for (const source of sourceByTrip.values()) requests.set(source, (requests.get(source) ?? 0) + 1);
  const destinationRequests = new Map();
  for (const { end_lane_id } of scenario.arrivals) destinationRequests.set(end_lane_id, (destinationRequests.get(end_lane_id) ?? 0) + 1);
  const completions = new Map([...requests.keys()].map(id => [id, 0]));
  detector.step(world.reset(scenario));
  let result;
  let completed = 0;
  const scoringStartTick = skip * TICKS_PER_MINUTE;
  const boundaryMinutes = auditWarmup ? Array.from({ length: scenario.manifest.duration_ticks / TICKS_PER_MINUTE },
    () => ({ requested: 0, admitted: 0 })) : null;
  let at_scoring_start;
  let pathConflictBrakeSteps = 0;
  let pathConflictWaitTicks = 0;
  const safetyBrakes = auditSafetyBrakes ? new Map() : null;
  const chainFinishes = auditTransferChain ? new Map((scenario.map.lane_change_zones ?? []).map(zone => [zone.id, 0])) : null;
  const transfersByVehicle = auditTransferChain ? new Map() : null;
  let zipperPacingSteps = scenario.map.merge_zones.some(zone => zone.mode === "predictive_zipper") ? 0 : null;
  do {
    result = world.step();
    observeFrame?.(result.observation);
    queueAudit?.step(result);
    detector.step(result.observation);
    connectorAudit?.step(result.observation.agents);
    dropAudit?.step(result.observation.agents);
    const finishing = laneChanges && result.events.filter(event => event.type === "lane_change_end").map(event => event.agent_id);
    corridorAudit?.step(result.observation.agents, finishing?.length ? new Set(finishing) : undefined);
    laneChanges?.step(result);
    for (const event of result.events) {
      const boundaryMinute = boundaryMinutes?.[Math.floor(event.tick / TICKS_PER_MINUTE)];
      if (boundaryMinute && event.type === "arrival_requested") boundaryMinute.requested++;
      if (boundaryMinute && event.type === "spawn") boundaryMinute.admitted++;
      if (entry && event.type === "spawn") {
        entry.admitted++;
        const wait = event.tick - event.request_tick;
        if (wait > 0) {
          entry.delayed++;
          entry.wait_ticks += wait;
          const agent = result.observation.agents.find(row => row.id === event.agent_id);
          if (agent.velocity_mps.some(value => value !== 0)) entry.delayed_rolling++;
        }
      }
      if (zipperPacingSteps !== null && event.type === "zipper_pace" && event.decision_tick >= skip * TICKS_PER_MINUTE) {
        zipperPacingSteps++;
      }
      if (auditPathConflicts && isCannotStopEvent(event) && event.reason === "path_conflict") pathConflictBrakeSteps++;
      if (safetyBrakes && isCannotStopEvent(event)) {
        const location = event.lane_id ?? event.movement_id ?? `${event.from_lane_id}->${event.to_lane_id}`;
        const key = JSON.stringify([location, event.reason]);
        if (!safetyBrakes.has(key)) safetyBrakes.set(key, { location, reason: event.reason, events: 0, max_removed_travel_m: 0 });
        const row = safetyBrakes.get(key);
        row.events++;
        // an overrun ("off") removes no travel: the vehicle brakes at capability and advances physically
        row.max_removed_travel_m = Math.max(row.max_removed_travel_m, event.type === "safety_brake" ? event.planned_travel_m - event.allowed_travel_m : 0);
      }
      if (chainFinishes && event.type === "lane_change_end") {
        chainFinishes.set(event.zone_id, chainFinishes.get(event.zone_id) + 1);
        transfersByVehicle.set(event.agent_id, (transfersByVehicle.get(event.agent_id) ?? 0) + 1);
      }
      if (event.type !== "despawn" || event.reason !== "route_completed") continue;
      flowCompleted?.add(event.agent_id);
      const source = sourceByTrip.get(event.agent_id);
      requireValid(completions.has(source), "Missing source for completed VD trip");
      completions.set(source, completions.get(source) + 1);
      classAccounting?.complete(event.agent_id);
      if (laneChanges) {
        requireValid(completedByOutlet.has(event.end_lane_id) && event.destination_group_id === model.destination_group_id &&
          !completedIds.has(event.agent_id), `Invalid or duplicate grouped completion for ${event.agent_id}`);
        completedIds.add(event.agent_id);
        completedByOutlet.set(event.end_lane_id, completedByOutlet.get(event.end_lane_id) + 1);
      }
      completed++;
    }
    if (auditWarmup && result.observation.tick === scoringStartTick - 1) {
      at_scoring_start = { completed, on_road: result.observation.agents.length, pending_by_type: result.observation.pending };
    }
    if (result.observation.tick >= skip * TICKS_PER_MINUTE && !result.done) {
      for (const { id, lane_id, wait_reason } of result.observation.agents) {
        if (auditPathConflicts && wait_reason === "path_conflict") pathConflictWaitTicks++;
        if (wait_reason !== "merge_queue" && wait_reason !== "merge_yield") continue;
        for (const merge of byApproach.get(lane_id) ?? []) {
          if (merge.byStartLane.get(startByTrip.get(id)) === lane_id) merge.wait_vehicle_ticks[wait_reason]++;
        }
      }
      for (const event of result.events) {
        if (event.type !== "lane_enter") continue;
        const merge = merges.get(event.lane_id);
        if (!merge) continue;
        const approach_lane_id = merge.byStartLane.get(startByTrip.get(event.agent_id));
        requireValid(merge.approaches.has(approach_lane_id), "Missing approach for VD merge crossing");
        merge.crossings.push({ tick: event.tick, approach_lane_id });
      }
    }
  } while (!result.done);
  const queued = Object.values(result.observation.pending).reduce((sum, count) => sum + count, 0);
  const running = result.observation.agents.length;
  requireValid(scenario.arrivals.length === queued + running + completed, "Conditional VD traffic accounting mismatch");
  const footprints = corridorAudit?.result();
  let transferFootprints;
  if (laneChanges) {
    ({ lane_changes: transferFootprints } = footprints);
    delete footprints.lane_changes;
  }
  const boundary = scenario.arrivals.map(({ desired_mps, ...arrival }) => arrival);
  const sharedDemand = auditWarmup && scenario.arrivals
    .filter(row => row.tick >= scoringStartTick - ANKENG_WARMUP_MINUTES["warmup-4"] * TICKS_PER_MINUTE)
    .map(row => ({ ...row, tick: row.tick - scoringStartTick }));
  return { bins: detector.result().slice(skip), merges, boundaryMinutes,
    demand: { requests: scenario.arrivals.length, demand_sha256: createHash("sha256").update(JSON.stringify(scenario.arrivals)).digest("hex"),
      boundary_sha256: createHash("sha256").update(JSON.stringify(boundary)).digest("hex"),
      requests_by_detector: Object.fromEntries(requests), completed_by_detector: Object.fromEntries(completions),
      requests_by_destination_lane: Object.fromEntries(destinationRequests),
      completed, queued_at_end: queued,
      ...(auditWarmup && { at_scoring_start, shared_demand_requests: sharedDemand.length,
        shared_demand_sha256: createHash("sha256").update(JSON.stringify(sharedDemand)).digest("hex") }),
      on_road_at_end: running, heavy_car_proxies: scenario.arrivals.filter(row => row.vd_origin.car_proxy).length,
      ...(classAccounting ? { measured_demand_sha256: hashMeasuredDemand(scenario.arrivals),
        vehicle_class_accounting: classAccounting.result(result.observation.agents) } : {}),
      ...(zipperPacingSteps === null ? {} : { zipper_pacing_steps: zipperPacingSteps }),
      ...(auditPathConflicts ? { path_conflict_brake_steps: pathConflictBrakeSteps,
        path_conflict_scored_wait_vehicle_seconds: pathConflictWaitTicks * STEP_NS / 1e9 } : {}),
      ...(safetyBrakes ? { safety_brakes_by_location: [...safetyBrakes.values()] } : {}),
      ...(chainFinishes ? { transfer_chain: { completed_by_zone: Object.fromEntries(chainFinishes),
        vehicles_with_multiple_transfers: [...transfersByVehicle.values()].filter(count => count > 1).length } } : {}),
      ...(entry ? { admission: { ...entry, mean_delay_s_for_delayed: entry.delayed ?
        entry.wait_ticks * STEP_NS / 1e9 / entry.delayed : null } } : {}),
      ...(flowCompleted && { flow_stages: summarizeVdFlowStages(scenario.arrivals, detector.passages(),
        result.observation.agents.map(agent => agent.id), flowCompleted) }),
      ...(queueAudit && { queue_bottleneck: queueAudit.result() }),
      ...(auditArrivalTiming && arrivalTimingAudit(scenario.arrivals)),
      ...(connectorAudit ? { connector_footprints: connectorAudit.result() } : {}),
      ...(dropAudit ? { drop_footprints: dropAudit.result() } : {}),
      ...(footprints ? { corridor_footprints: footprints } : {}),
      ...(laneChanges ? { lane_changes: laneChanges.result(), lane_change_footprints: transferFootprints,
        completed_by_outlet: Object.fromEntries(completedByOutlet) } : {}) } };
}

function measure(model, observed, windows, floor, warmup, role, measurementOptions = {}) {
  const series = new Map((model.outcomeIds ?? ["downstream"]).map(id => [id, []]));
  const simulated = [];
  const observedBins = [];
  const accounting = [];
  const merge = [];
  const flowRows = measurementOptions.auditWarmup ? [] : null;
  const inletIds = flowRows && [...new Set(model.routes.map(row => row.detector_id))];
  for (const window of windows) {
    const scenario = measurementOptions.scenarioForWindow?.(window) ?? createConditionalVdScenario(model, observed, window, floor, role);
    const measured = measureWindow(model, scenario, warmup, measurementOptions);
    accounting.push({ ...window, ...measured.demand });
    merge.push(measured.merges);
    for (const bin of measured.bins) {
      const minute_index = window.start_minute_index + bin.minute_index;
      const field = observed.bins[minute_index];
      observedBins.push(field);
      simulated.push({ ...bin, minute_index, label_utc: field.label_utc });
      if (flowRows) {
        const boundary = measured.boundaryMinutes[bin.minute_index];
        flowRows.push({
          minute_index, label_utc: field.label_utc, field: stationFlowStages(field, inletIds),
          // Admission gives a common basis even when a variant starts beyond the inlet lines.
          simulated: stationFlowStages(bin, [], boundary.admitted), ...boundary,
          virtual_inlet: stationFlowStages(bin, inletIds).inlet,
        });
      }
      for (const [id, rows] of series) {
        rows.push({ minute_index, label_utc: field.label_utc,
          field: station(field.detectors.find(detector => detector.id === id)?.lanes),
          simulated: station(bin.detectors.find(detector => detector.id === id)?.lanes) });
      }
    }
  }
  const byLane = compareVdSeries({ ...observed, bins: observedBins }, simulated).detectors;
  const outcomes = Object.fromEntries([...series].map(([id, minutes]) => [id, { minutes,
    summary: { volume: errorSummary(minutes, "volume"), speed_kph: errorSummary(minutes, "speed_kph") },
    by_lane: byLane.find(row => row.id === id)?.lanes ?? [] }]));
  const downstream = outcomes.downstream;
  const mergeResults = Object.fromEntries(model.map.merge_zones.map(({ target_lane_id }) => [target_lane_id,
    summarizeVdMergeDiagnostics(merge.map(window => window.get(target_lane_id)), STEP_NS / 1e9)]));
  return { min_cruise_mps: floor, summary: downstream.summary, accounting, downstream_minutes: downstream.minutes,
    ...(flowRows && { station_flow_rows: flowRows }),
    ...(measurementOptions.auditLaneChanges ? { simulated_bins: simulated } : {}),
    downstream_by_lane: downstream.by_lane, ...(model.outcomeIds ? { outcomes, modeled_merges: mergeResults } : {}),
    modeled_merge: mergeResults[model.map.merge_zones[0].target_lane_id] };
}

function rampStudyCoverage(model, holdout, warmup) {
  requireValid(model.outcomeIds?.includes("merge-section") && model.outcomeIds.includes("downstream") &&
    new Set(model.routes.map(row => row.detector_id)).size === 3, "Expected an Ankeng model with three measured inlet stations");
  const bindingSites = { "mainline-inlet": model.geometry.upstream, "merge-section": model.geometry.inlet,
    downstream: model.geometry.outlet, ...Object.fromEntries(model.geometry.ramps.approaches.map(row =>
      [row.detector_id, { id: row.field_detector_id, link_id: row.link_id }])) };
  for (const [id, site] of Object.entries(bindingSites)) {
    const observed = holdout.detectors.find(row => row.id === id);
    requireValid(observed?.field_detector_id === site.id && observed.field_link_id === site.link_id,
      `Observed detector does not match the Ankeng model: ${id}`);
  }
  const observedWindows = completeVdInputWindows(holdout, model.routes, 1);
  return { expected_minutes: holdout.minutes, complete_inlet_windows: observedWindows,
    evaluated_windows: observedWindows.filter(window => window.minutes > warmup) };
}

export function evaluateAnkengRampStudy(model, holdout) {
  const warmup = 4;
  const floor = 8;
  const coverage = rampStudyCoverage(model, holdout, warmup);
  const windows = coverage.evaluated_windows;
  return { study: "ankeng-conditional-three-inlet-v1", holdout_start_at: holdout.start_at, warmup_minutes: warmup,
    geometry: model.geometry, speed_policy: "fixed-from-2025-03-17-downstream-baseline", min_cruise_mps: floor,
    coverage,
    status: windows.length ? "evaluated" : "insufficient_contiguous_input",
    ...(windows.length ? measure(model, holdout, windows, floor, warmup, "three-inlet-holdout") : {}) };
}

export function runConditionalVdStudy(model, training, holdout, { candidates = [8, 12, 16], warmup = 2 } = {}) {
  requireValid(training.start_at.slice(0, 10) !== holdout.start_at.slice(0, 10), "Conditional validation requires a different local date");
  const sites = series => JSON.stringify(series.detectors.map(({ id, field_detector_id, field_link_id, lanes }) => ({
    id, field_detector_id, field_link_id, lanes,
  })));
  requireValid(sites(training) === sites(holdout) && training.timestamp_at === holdout.timestamp_at, "Calibration and validation detector scopes differ");
  for (const [id, site] of [["merge-section", model.geometry.inlet], ["downstream", model.geometry.outlet]]) {
    const row = training.detectors.find(detector => detector.id === id);
    requireValid(row?.field_detector_id === site.id && row.field_link_id === site.link_id, `Expected the model's observed detector and link for ${id}`);
    const held = holdout.detectors.find(detector => detector.id === id).field;
    requireValid(["position_lat", "position_lon", "road_direction", "lane_count"].every(key => held[key] === row.field[key]),
      `Detector location or coverage changed between training and holdout for ${id}`);
  }
  requireValid(Array.isArray(candidates) && candidates.length > 0 && [...candidates].every(value => Number.isFinite(value) && value > 0) &&
    new Set(candidates).size === candidates.length, "Invalid conditional VD speed candidates");
  requireValid(Number.isSafeInteger(warmup) && warmup >= 0, "Invalid conditional VD warmup");
  const trainingWindows = completeVdInputWindows(training, model.routes, warmup + 1);
  const holdoutWindows = completeVdInputWindows(holdout, model.routes, warmup + 1);
  requireValid(trainingWindows.length && holdoutWindows.length, "No eligible contiguous VD inlet windows");
  const evaluated = candidates.map(candidate => measure(model, training, trainingWindows, candidate, warmup, "training"));
  const score = (row, metric) => row.summary[metric].mae ?? Infinity;
  evaluated.sort((a, b) => score(a, "volume") - score(b, "volume") || score(a, "speed_kph") - score(b, "speed_kph") || a.min_cruise_mps - b.min_cruise_mps);
  requireValid(evaluated[0].summary.volume.paired_minutes > 0, "No paired downstream training volume");
  const selected = evaluated[0].min_cruise_mps;
  return { study: "ankeng-conditional-vd-geometry-v1", geometry: model.geometry, warmup_minutes: warmup,
    training_start_at: training.start_at, holdout_start_at: holdout.start_at, selected_min_cruise_mps: selected,
    training_candidates: evaluated.map(({ min_cruise_mps, summary }) => ({ min_cruise_mps, summary })), training: evaluated[0],
    holdout: measure(model, holdout, holdoutWindows, selected, warmup, "holdout") };
}

export function withAnkengApproachFollowing(model) {
  return { ...model, map: { ...model.map, merge_zones: model.map.merge_zones.map(zone => ({ ...zone, mode: "approach_following" })) } };
}

function capacityVariantModel(model, { merge_mode, merge_target_lane_id, hold_distance_m, following, admission, map, vehicle_classes, entry_front_s_m,
  destination_group_id, lane_change_trial, es_alignment, leader_headway_s, arrival_timing }) {
  if (map) return { ...model, map, vehicle_classes, entry_front_s_m, destination_group_id, lane_change_trial, es_alignment,
    ...(arrival_timing && { arrival_timing }),
    ...(following ? { following, leader_headway_s } : {}) };
  if (merge_target_lane_id) {
    const change = hold_distance_m === undefined ? { mode: merge_mode } : { hold_distance_m };
    const merge_zones = model.map.merge_zones.map(zone => zone.target_lane_id === merge_target_lane_id ? { ...zone, ...change } : zone);
    return { ...model, map: { ...model.map, merge_zones } };
  }
  const candidate = merge_mode === "approach_following" ? withAnkengApproachFollowing(model) : model;
  if (following) return { ...candidate, following };
  return admission ? { ...candidate, admission } : candidate;
}

export function createAnkengCapacityScenario(model, evaluation, variant, windowIndex) {
  const variants = Object.hasOwn(ANKENG_CAPACITY_VARIANTS, variant) ? ANKENG_CAPACITY_VARIANTS : ANKENG_FOLLOWING_VARIANTS;
  return createAnkengStudyScenario(model, evaluation, variants, variant, windowIndex, "capacity");
}

function requireFinalDropBaseline(model) {
  requireValid(model.following === undefined && model.map.merge_zones.every(zone => (zone.mode ?? "exclusive") === "exclusive") &&
    model.map.merge_zones.some(zone => zone.target_lane_id === FINAL_DROP_LANE),
  "Expected an Ankeng lane-drop baseline with exclusive merge zones and legacy following");
  requireValid(model.admission === undefined, "Expected an Ankeng lane-drop baseline with legacy admission");
}

export function createAnkengZipperScenario(model, evaluation, variant, windowIndex) {
  requireFinalDropBaseline(model);
  return createAnkengStudyScenario(model, evaluation, ANKENG_ZIPPER_VARIANTS, variant, windowIndex, "zipper");
}

export function createAnkengAdmissionScenario(model, evaluation, variant, windowIndex) {
  requireFinalDropBaseline(model);
  return createAnkengStudyScenario(model, evaluation, ANKENG_ADMISSION_VARIANTS, variant, windowIndex, "admission");
}

function dropHoldPolicies({ baseline_hold_m, recommended_hold_m }) {
  requireValid(recommended_hold_m !== null, "No geometrically clear Ankeng drop hold at or below the baseline");
  const baseline = { ...ANKENG_CAPACITY_VARIANTS["exclusive-14"], merge_target_lane_id: FINAL_DROP_LANE };
  return {
    "exclusive-14": { ...baseline, hold_distance_m: baseline_hold_m },
    "geometry-hold-14": { ...baseline, hold_distance_m: recommended_hold_m },
  };
}

export function createAnkengDropHoldScenario(model, evaluation, variant, windowIndex) {
  requireFinalDropBaseline(model);
  const policies = dropHoldPolicies(screenAnkengDropHold(model.map));
  return createAnkengStudyScenario(model, evaluation, policies, variant, windowIndex, "drop hold");
}

function vehicleClassStudy(model) {
  requireFinalDropBaseline(model);
  const { map, diagnostics } = createAnkengHeavyModel(model);
  const controlMap = { ...map, lanes: map.lanes.map(lane => ({ ...lane, allowed_types: ["car"] })) };
  const entry_front_s_m = Math.max(...Object.values(diagnostics.footprint_models).map(shape => shape.length_m));
  const common = { ...ANKENG_CAPACITY_VARIANTS["exclusive-14"], entry_front_s_m };
  const policies = {
    "exclusive-14": { ...common, map: controlMap, vehicle_classes: "legacy" },
    "heavy-classes-14": { ...common, map, vehicle_classes: MEASURED_VD_CLASSES },
  };
  return { policies, diagnostics, entry_front_s_m };
}

export function createAnkengVehicleClassScenario(model, evaluation, variant, windowIndex) {
  const { policies } = vehicleClassStudy(model);
  return createAnkengStudyScenario(model, evaluation, policies, variant, windowIndex, "vehicle classes");
}

function esAlignmentStudy(model) {
  const { policies: classPolicies, entry_front_s_m } = vehicleClassStudy(model);
  const native = classPolicies["heavy-classes-14"];
  const { map, diagnostics } = createAnkengHeavyModel(model, { alignEs: true });
  requireValid(JSON.stringify(native.map.merge_zones) === JSON.stringify(map.merge_zones),
    "Ankeng ES alignment must preserve all merge protections for a paired study");
  return { entry_front_s_m, diagnostics, policies: {
    "legacy-es-14": { ...native, es_alignment: "legacy" },
    "aligned-es-14": { ...native, map, es_alignment: "shared-axis-v1" },
  } };
}

export function createAnkengEsAlignmentScenario(model, evaluation, variant, windowIndex) {
  const { policies } = esAlignmentStudy(model);
  return createAnkengStudyScenario(model, evaluation, policies, variant, windowIndex, "ES alignment");
}

function pathConflictStudy(model) {
  const { diagnostics, entry_front_s_m, policies } = esAlignmentStudy(model);
  const base = policies["aligned-es-14"];
  const { zone, diagnostics: screening } = createAnkengDropFoe(base.map);
  return { diagnostics, entry_front_s_m, path_conflict_geometry: { zone, ...screening }, policies: {
    "aligned-es-14": base,
    "cross-path-foes-14": { ...base, map: { ...base.map, path_conflicts: [zone] } },
  } };
}

export function createAnkengPathConflictScenario(model, evaluation, variant, windowIndex) {
  const { policies } = pathConflictStudy(model);
  return createAnkengStudyScenario(model, evaluation, policies, variant, windowIndex, "path conflict");
}

function protectedHeadwayPolicies(model) {
  const { policies } = pathConflictStudy(model);
  const base = policies["cross-path-foes-14"];
  return {
    "protected-legacy-14": base,
    "protected-headway-1s-14": { ...base, following: LEADER_BRAKING, leader_headway_s: 1 },
    "protected-headway-0.5s-14": { ...base, following: LEADER_BRAKING, leader_headway_s: 0.5 },
  };
}

export function createAnkengProtectedHeadwayScenario(model, evaluation, variant, windowIndex) {
  return createAnkengStudyScenario(model, evaluation, protectedHeadwayPolicies(model), variant, windowIndex, "protected headway");
}

function classHoldStudy(model) {
  const { policies } = pathConflictStudy(model);
  const base = policies["cross-path-foes-14"];
  const screened = screenAnkengClassHolds(base.map);
  const final = screened.map((zone, index) => zone.target_lane_id === FINAL_DROP_LANE ? zone : base.map.merge_zones[index]);
  return { screened, policies: {
    "protected-fixed-hold-14": base,
    "protected-drop-class-hold-14": { ...base, map: { ...base.map, merge_zones: final } },
    "protected-all-class-holds-14": { ...base, map: { ...base.map, merge_zones: screened } },
  } };
}

export function createAnkengClassHoldScenario(model, evaluation, variant, windowIndex) {
  const { policies } = classHoldStudy(model);
  return createAnkengStudyScenario(model, evaluation, policies, variant, windowIndex, "class hold");
}

function protectedMergeReleasePolicies(model) {
  const { policies } = classHoldStudy(model);
  const base = policies["protected-drop-class-hold-14"];
  const finalMode = mode => ({ ...base, merge_mode: mode, merge_target_lane_id: FINAL_DROP_LANE,
    map: { ...base.map, merge_zones: base.map.merge_zones.map(zone =>
      zone.target_lane_id === FINAL_DROP_LANE ? { ...zone, mode } : zone) } });
  return {
    "protected-exclusive-14": { ...base, merge_target_lane_id: FINAL_DROP_LANE },
    "protected-following-14": finalMode("approach_following"),
    "protected-zipper-14": finalMode("predictive_zipper"),
  };
}

export function createAnkengProtectedMergeReleaseScenario(model, evaluation, variant, windowIndex) {
  return createAnkengStudyScenario(model, evaluation, protectedMergeReleasePolicies(model), variant, windowIndex, "protected merge release");
}

function outletClearanceStudy(model) {
  const base = protectedMergeReleasePolicies(model)["protected-exclusive-14"];
  const screening = screenAnkengOutletClearances(base.map);
  const screened = new Map(screening.zones.map(row => [row.target_lane_id, row.screened_m]));
  const withClearance = all => ({ ...base, map: { ...base.map, merge_zones: base.map.merge_zones.map(zone =>
    all || zone.target_lane_id === FINAL_DROP_LANE ? { ...zone, outlet_clearance_m: screened.get(zone.target_lane_id) } : zone) } });
  return { screening, policies: { "protected-exclusive-14": base,
    "protected-short-final-outlet-14": withClearance(false), "protected-short-all-outlets-14": withClearance(true) } };
}

export function createAnkengOutletClearanceScenario(model, evaluation, variant, windowIndex) {
  return createAnkengStudyScenario(model, evaluation, outletClearanceStudy(model).policies, variant, windowIndex, "outlet clearance");
}

function stopSafeZipperPolicies(model) {
  const base = outletClearanceStudy(model).policies["protected-short-final-outlet-14"];
  const predictive = stopSafe => ({ ...base, merge_mode: "predictive_zipper",
    map: { ...base.map, merge_zones: base.map.merge_zones.map(zone => zone.target_lane_id === FINAL_DROP_LANE ?
      { ...zone, mode: "predictive_zipper", zipper_turn_policy: "prefer_ready_rival",
        ...(stopSafe && { zipper_approach_policy: "stop_safe" }) } : zone) } });
  return { "protected-short-final-outlet-14": base, "short-ready-rival-14": predictive(false), "short-stop-safe-14": predictive(true) };
}

export function createAnkengStopSafeZipperScenario(model, evaluation, variant, windowIndex) {
  return createAnkengStudyScenario(model, evaluation, stopSafeZipperPolicies(model), variant, windowIndex, "stop-safe zipper");
}

function corridorStopSafePolicies(model) {
  const base = stopSafeZipperPolicies(model)["short-stop-safe-14"];
  const confluence = base.map.merge_zones.find(zone => zone.approach_lane_ids.includes("ankeng-ramp-ws-0"));
  const connector = base.map.merge_zones.find(zone => zone.target_lane_id === "ankeng-before-3");
  requireValid(confluence && connector && confluence !== connector, "Expected distinct Ankeng upstream merge zones");
  const withUpstream = (...selected) => ({ ...base, map: { ...base.map,
    merge_zones: base.map.merge_zones.map(zone => selected.includes(zone) ?
      { ...zone, mode: "predictive_zipper", zipper_turn_policy: "prefer_ready_rival", zipper_approach_policy: "stop_safe" } : zone) } });
  return { "short-stop-safe-14": base, "stop-safe-ramp-confluence-14": withUpstream(confluence),
    "stop-safe-mainline-connector-14": withUpstream(connector), "stop-safe-all-merges-14": withUpstream(confluence, connector) };
}

export function createAnkengCorridorStopSafeScenario(model, evaluation, variant, windowIndex) {
  return createAnkengStudyScenario(model, evaluation, corridorStopSafePolicies(model), variant, windowIndex, "corridor stop-safe zipper");
}

function capacityTransferStudy(model) {
  const { policies } = outletClearanceStudy(model);
  const original = policies["protected-exclusive-14"];
  const shorter = policies["protected-short-final-outlet-14"];
  const destination_group_id = "ankeng-southbound-exit";
  const downstream = model.detectorBindings.find(row => row.id === "downstream");
  const destination_groups = [{ id: destination_group_id, lane_ids: downstream.lanes.map(lane => lane.lane_id) }];
  const { zone, diagnostics } = probeAnkengLaneChangeZone(original.map, model.detectorBindings, "upstream", { stations: [550, 700] });
  const final = original.map.merge_zones.find(row => row.target_lane_id === FINAL_DROP_LANE);
  const buildRoute = compileRoutes(original.map);
  const clearance = buildRoute([zone.source_lane_id]).length - final.hold_distance_m - zone.source_s_m[1];
  const { length_m, width_m } = corridorVehicleFootprint("car");
  requireValid(final.approach_lane_ids.includes(zone.source_lane_id) && clearance > Math.hypot(length_m, width_m) &&
    diagnostics.compiler.passed && !diagnostics.detector_intersections.length && !diagnostics.merge_guard_intersections.length,
  "Ankeng transfer must finish upstream of the screened merge and detector lines");
  const laneChange = { ...zone, commitment_policy: COMPACT_KEEP_CLEAR_COMMITMENT, maximum_lateral_speed_mps: 1.5 };
  const policy = (base, transfer) => ({ ...base, destination_group_id,
    map: { ...base.map, destination_groups, ...(transfer && { lane_change_zones: [laneChange] }) },
    ...(transfer && { lane_change_trial: { marking_permission: "hypothetical-unverified", zone_ids: [zone.id],
      commitment_policy: COMPACT_KEEP_CLEAR_COMMITMENT } }) });
  return { candidate: { zone: laneChange, diagnostics, distance_to_first_protection_line_m: clearance },
    policies: { "capacity-fixed-14": policy(original, false), "capacity-short-14": policy(shorter, false),
      "capacity-transfer-14": policy(original, true), "capacity-short-transfer-14": policy(shorter, true) } };
}

export function createAnkengCapacityTransferScenario(model, evaluation, variant, windowIndex) {
  return createAnkengStudyScenario(model, evaluation, capacityTransferStudy(model).policies, variant, windowIndex, "capacity and transfer");
}

function upstreamLaneDistributionStudy(model) {
  const baseline = capacityTransferStudy(model).policies["capacity-fixed-14"];
  const marking_permission = "hypothetical-unverified";
  // Give through traffic two inward transfer opportunities before the auxiliary lane joins it.
  // Reserve later, separate sections for the three-stage inward path from the auxiliary lane.
  const windows = [[2, 1, 40, 145], [1, 0, 190, 320], [3, 2, 35, 115], [2, 1, 454, 525], [1, 0, 540, 680]];
  const surveys = windows.map(([fromIndex, toIndex, start, end]) => {
    const { zone, diagnostics } = probeAnkengLaneChangeZone(baseline.map, model.detectorBindings, "upstream",
      { fromIndex, toIndex, stations: [start, end] });
    requireValid(diagnostics.compiler.passed && diagnostics.detector_intersections.length === 0 &&
      diagnostics.merge_guard_intersections.length === 0, `Ankeng upstream transfer failed geometry screening: ${zone.id}`);
    return { zone: { ...zone, commitment_policy: COMPACT_KEEP_CLEAR_COMMITMENT, maximum_lateral_speed_mps: 1.5 },
      diagnostics };
  });
  const zones = surveys.map(({ zone }) => zone);
  const withZones = lane_change_zones => ({ ...baseline, map: { ...baseline.map, lane_change_zones },
    lane_change_trial: { marking_permission, zone_ids: lane_change_zones.map(zone => zone.id) } });
  return { marking_permission,
    candidates: Object.fromEntries(surveys.map(({ zone, diagnostics }) => [zone.id, diagnostics])),
    policies: { "capacity-fixed-14": baseline, "upstream-mainline-14": withZones(zones.slice(0, 2)),
      "upstream-mainline-and-ramp-14": withZones(zones) } };
}

export function createAnkengUpstreamLaneDistributionScenario(model, evaluation, variant, windowIndex) {
  return createAnkengStudyScenario(model, evaluation, upstreamLaneDistributionStudy(model).policies, variant, windowIndex,
    "upstream lane distribution");
}

function rampConfluenceReleasePolicies(model) {
  const base = protectedMergeReleasePolicies(model)["protected-exclusive-14"];
  const matches = base.map.merge_zones.filter(zone => zone.approach_lane_ids.includes("ankeng-ramp-ws-0") &&
    zone.approach_lane_ids.some(lane => lane.startsWith("ankeng-ramp-es-")));
  requireValid(matches.length === 1, "Expected one WS/ES Ankeng ramp confluence");
  const [confluence] = matches;
  const merge_target_lane_id = confluence.target_lane_id;
  const merge_zones = base.map.merge_zones.map(zone => zone === confluence ?
    { ...zone, mode: "predictive_zipper", zipper_turn_policy: "prefer_ready_rival" } : zone);
  return {
    "ramp-confluence-exclusive-14": { ...base, merge_target_lane_id },
    "ramp-confluence-ready-rival-14": { ...base, merge_target_lane_id, merge_mode: "predictive_zipper", map: { ...base.map, merge_zones } },
  };
}

export function createAnkengRampConfluenceReleaseScenario(model, evaluation, variant, windowIndex) {
  return createAnkengStudyScenario(model, evaluation, rampConfluenceReleasePolicies(model), variant, windowIndex, "ramp confluence release");
}

function rampArrivalTimingPolicies(model) {
  const base = protectedMergeReleasePolicies(model)["protected-exclusive-14"];
  const stratified = seed => ({ ...base, arrival_timing: { seed, detector_ids: ["ramp-ws", "ramp-es"] } });
  return { "ramp-even-14": base, "ramp-stratified-42-14": stratified(42), "ramp-stratified-137-14": stratified(137) };
}

export function createAnkengRampArrivalTimingScenario(model, evaluation, variant, windowIndex) {
  return createAnkengStudyScenario(model, evaluation, rampArrivalTimingPolicies(model), variant, windowIndex, "ramp arrival timing");
}

function protectedZipperTurnPolicies(model) {
  const base = protectedMergeReleasePolicies(model)["protected-zipper-14"];
  const merge_zones = base.map.merge_zones.map(zone => zone.target_lane_id === FINAL_DROP_LANE
    ? { ...zone, zipper_turn_policy: "prefer_ready_rival" } : zone);
  return { "protected-zipper-14": base,
    "protected-ready-rival-14": { ...base, map: { ...base.map, merge_zones } } };
}

export function createAnkengProtectedZipperTurnScenario(model, evaluation, variant, windowIndex) {
  return createAnkengStudyScenario(model, evaluation, protectedZipperTurnPolicies(model), variant, windowIndex, "protected zipper turns");
}

function protectedZipperPacingPolicies(model) {
  const base = protectedZipperTurnPolicies(model)["protected-ready-rival-14"];
  const merge_zones = base.map.merge_zones.map(zone => zone.target_lane_id === FINAL_DROP_LANE ?
    { ...zone, zipper_pacing: "steady_approach" } : zone);
  return { "protected-ready-rival-14": base, "protected-steady-approach-14": { ...base, map: { ...base.map, merge_zones } } };
}

export function createAnkengProtectedZipperPacingScenario(model, evaluation, variant, windowIndex) {
  return createAnkengStudyScenario(model, evaluation, protectedZipperPacingPolicies(model), variant, windowIndex, "protected zipper pacing");
}

function transferChainStudy(model) {
  const { policies, path_conflict_geometry } = pathConflictStudy(model);
  const protectedPolicy = policies["cross-path-foes-14"];
  const destination_group_id = "ankeng-southbound-exit";
  const outlet = model.detectorBindings.find(row => row.id === "downstream");
  const map = { ...protectedPolicy.map, destination_groups: [{ id: destination_group_id, lane_ids: outlet.lanes.map(lane => lane.lane_id) }] };
  const marking_permission = "hypothetical-unverified";
  const base = { ...protectedPolicy, map, destination_group_id, lane_change_trial: { marking_permission } };
  const configurations = [
    ["downstream", { fromIndex: 2, toIndex: 1, stations: [35, 170] }],
    ["downstream", { fromIndex: 1, toIndex: 0, stations: [195, 365] }],
    ["upstream", { fromIndex: 3, toIndex: 2, stations: [40, 180] }],
    ["upstream", { fromIndex: 2, toIndex: 1, stations: [550, 720] }],
  ];
  const surveys = configurations.map(([placement, options]) => probeAnkengLaneChangeZone(map, model.detectorBindings, placement, options));
  for (const { zone, diagnostics } of surveys) {
    requireValid(diagnostics.compiler.passed && !diagnostics.detector_intersections.length &&
      !diagnostics.merge_guard_intersections.length, `Ankeng transfer ${zone.id} failed the geometry or detector check: ${diagnostics.compiler.blocker ?? "occupied station"}`);
  }
  const [outer, inner] = surveys.slice(2).map(row => row.zone);
  requireValid(inner.source_s_m[0] > outer.target_s_m[1], "Ankeng upstream transfers must have separate station windows");
  const zones = surveys.map(({ zone }) => zone);
  const withZones = lane_change_zones => ({ ...base, map: { ...map, lane_change_zones },
    lane_change_trial: { marking_permission, zone_ids: lane_change_zones.map(zone => zone.id) } });
  return { marking_permission, path_conflict_geometry, candidates: Object.fromEntries(surveys.map(({ zone, diagnostics }) => [zone.id, diagnostics])),
    policies: { "protected-fixed-14": base, "protected-postdrop-14": withZones(zones.slice(0, 2)),
      "protected-full-chain-14": withZones(zones) } };
}

export function createAnkengTransferChainScenario(model, evaluation, variant, windowIndex) {
  const { policies } = transferChainStudy(model);
  return createAnkengStudyScenario(model, evaluation, policies, variant, windowIndex, "inward transfer chain");
}

function laneDistributionStudy(model) {
  requireValid(model.map.lane_change_zones === undefined && model.map.destination_groups === undefined,
    "Ankeng lane distribution expects a baseline without lane-change zones or outlet groups");
  const { policies: classPolicies, diagnostics, entry_front_s_m } = vehicleClassStudy(model);
  const native = classPolicies["heavy-classes-14"];
  const destination_group_id = "ankeng-southbound-exit";
  const terminal = model.detectorBindings.find(detector => detector.id === "downstream");
  const map = { ...native.map, destination_groups: [{ id: destination_group_id, lane_ids: terminal.lanes.map(lane => lane.lane_id) }] };
  const assumption = { marking_permission: "hypothetical-unverified", segment: null };
  const base = { ...native, map, destination_group_id, lane_change_trial: assumption };
  const policies = { "fixed-lanes-14": base };
  const candidates = {};
  for (const placement of ["upstream", "downstream"]) {
    const { zone, diagnostics: survey } = probeAnkengLaneChangeZone(map, model.detectorBindings, placement);
    requireValid(survey.compiler.passed && !survey.detector_intersections.length && !survey.merge_guard_intersections.length,
      `Ankeng ${placement} transfer geometry failed the field checks`);
    candidates[placement] = survey;
    policies[`${placement}-2to1-14`] = { ...base, map: { ...map, lane_change_zones: [zone] },
      lane_change_trial: { ...assumption, segment: placement } };
  }
  return { policies, candidates, diagnostics, entry_front_s_m };
}

export function createAnkengLaneDistributionScenario(model, evaluation, variant, windowIndex) {
  const { policies } = laneDistributionStudy(model);
  return createAnkengStudyScenario(model, evaluation, policies, variant, windowIndex, "lane distribution");
}

function laneChangeCommitmentStudy(model) {
  const { policies, ...study } = laneDistributionStudy(model);
  const upstream = policies["upstream-2to1-14"];
  const [zone] = upstream.map.lane_change_zones;
  return { ...study, policies: {
    "upstream-legacy-14": { ...upstream, lane_change_trial: { ...upstream.lane_change_trial, commitment_policy: "legacy" } },
    "upstream-progress-14": { ...upstream, lane_change_trial: { ...upstream.lane_change_trial, commitment_policy: PROGRESS_COMMITMENT },
      map: { ...upstream.map, lane_change_zones: [{ ...zone, commitment_policy: PROGRESS_COMMITMENT }] } },
  } };
}

export function createAnkengLaneChangeCommitmentScenario(model, evaluation, variant, windowIndex) {
  const { policies } = laneChangeCommitmentStudy(model);
  return createAnkengStudyScenario(model, evaluation, policies, variant, windowIndex, "lane change commitment");
}

function ankengQueueTransferStudy(model) {
  const base = classHoldStudy(model).policies["protected-drop-class-hold-14"];
  const destination_group_id = "ankeng-southbound-exit";
  const downstream = model.detectorBindings.find(row => row.id === "downstream");
  const map = { ...base.map, destination_groups: [{ id: destination_group_id, lane_ids: downstream.lanes.map(row => row.lane_id) }] };
  const { zone, diagnostics } = probeAnkengLaneChangeZone(map, model.detectorBindings, "upstream");
  requireValid(diagnostics.compiler.passed && !diagnostics.detector_intersections.length && !diagnostics.merge_guard_intersections.length,
    "Ankeng queued transfer geometry did not pass the field checks");
  const assumption = { marking_permission: "hypothetical-unverified", segment: "upstream" };
  const withPolicy = (commitment_policy, options) => ({ ...base, destination_group_id,
    map: { ...map, lane_change_zones: [{ ...zone, ...options }] }, lane_change_trial: { ...assumption, commitment_policy } });
  return { candidate: { zone, diagnostics }, policies: {
    "protected-queue-legacy-14": withPolicy("legacy"),
    "protected-queue-keep-clear-14": withPolicy(KEEP_CLEAR_COMMITMENT, { commitment_policy: KEEP_CLEAR_COMMITMENT }),
    "protected-queue-compact-14": withPolicy(COMPACT_KEEP_CLEAR_COMMITMENT, {
      commitment_policy: COMPACT_KEEP_CLEAR_COMMITMENT, maximum_lateral_speed_mps: 1.5,
    }),
  } };
}

export function createAnkengQueueTransferScenario(model, evaluation, variant, windowIndex) {
  return createAnkengStudyScenario(model, evaluation, ankengQueueTransferStudy(model).policies, variant, windowIndex, "queue transfer");
}

function ankengWarmupWindow(evaluation, window, warmup) {
  const trim = ANKENG_WARMUP_MINUTES["warmup-15"] - warmup;
  const start_minute_index = window.start_minute_index + trim;
  return { start_minute_index, minutes: window.minutes - trim, first_label_utc: evaluation.bins[start_minute_index].label_utc };
}

function ankengWarmupModel(model) {
  const policy = ankengQueueTransferStudy(model).policies["protected-queue-compact-14"];
  return capacityVariantModel(model, policy);
}

function createWarmupWindowScenario(model, evaluation, fullWindow, variant, warmup = ANKENG_WARMUP_MINUTES[variant]) {
  const window = ankengWarmupWindow(evaluation, fullWindow, warmup);
  const scenario = createConditionalVdScenario(model, evaluation, fullWindow, 14, variant);
  const trimTicks = (window.start_minute_index - fullWindow.start_minute_index) * TICKS_PER_MINUTE;
  const sharedStartTick = (ANKENG_WARMUP_MINUTES["warmup-15"] - ANKENG_WARMUP_MINUTES["warmup-4"]) * TICKS_PER_MINUTE;
  // Schedule each measured arrival once on the full window's timeline, then rebase the common suffix.
  // Both variants place a request on the exact trim boundary one tick later, so the short run can admit it.
  const arrivals = scenario.arrivals.filter(row => row.tick >= trimTicks).map(row => ({
    ...row, tick: row.tick - trimTicks + Number(row.tick === sharedStartTick),
  }));
  const { manifest } = scenario;
  manifest.scenario_id = `ankeng-vd-${variant}-${evaluation.start_at.slice(0, 10)}-${window.start_minute_index}`;
  manifest.duration_ticks = window.minutes * TICKS_PER_MINUTE;
  manifest.generation.window = window;
  manifest.generation.scoring_start_minute_index = window.start_minute_index + warmup;
  if (model.detector_entry) manifest.generation.detector_entry = model.detector_entry;
  return { ...scenario, arrivals };
}

export function createAnkengWarmupScenario(model, evaluation, variant, windowIndex) {
  requireValid(Object.hasOwn(ANKENG_WARMUP_MINUTES, variant), "Unknown Ankeng warmup variant");
  const coverage = rampStudyCoverage(model, evaluation, ANKENG_WARMUP_MINUTES["warmup-15"]);
  const window = coverage.evaluated_windows[windowIndex];
  requireValid(Number.isSafeInteger(windowIndex) && windowIndex >= 0 && window, "Requested Ankeng warmup window does not exist");
  return createWarmupWindowScenario(ankengWarmupModel(model), evaluation, window, variant);
}

export function compareAnkengWarmup(model, evaluation) {
  const candidate = ankengWarmupModel(model);
  return compareAnkengInitialization(model, evaluation, "ankeng-observed-warmup-v1",
    Object.entries(ANKENG_WARMUP_MINUTES).map(([name, warmup]) => ({ name, warmup, candidate })));
}

function ankengFixedCapacityModel(model) {
  return capacityVariantModel(model, capacityTransferStudy(model).policies["capacity-fixed-14"]);
}

export function createAnkengCapacityWarmupScenario(model, evaluation, variant, windowIndex) {
  requireValid(Object.hasOwn(ANKENG_CAPACITY_WARMUP_MINUTES, variant), "Unknown Ankeng fixed-capacity warmup variant");
  const window = rampStudyCoverage(model, evaluation, ANKENG_WARMUP_MINUTES["warmup-15"]).evaluated_windows[windowIndex];
  requireValid(Number.isSafeInteger(windowIndex) && windowIndex >= 0 && window, "Requested fixed-capacity warmup window does not exist");
  return createWarmupWindowScenario(ankengFixedCapacityModel(model), evaluation, window, variant, ANKENG_CAPACITY_WARMUP_MINUTES[variant]);
}

export function compareAnkengCapacityWarmup(model, evaluation) {
  const candidate = ankengFixedCapacityModel(model);
  return compareAnkengInitialization(model, evaluation, "ankeng-fixed-capacity-warmup-v1",
    Object.entries(ANKENG_CAPACITY_WARMUP_MINUTES).map(([name, warmup]) => ({ name, warmup, candidate })));
}

function detectorEntryModel(model, variant) {
  requireValid(variant === "original-entry" || variant === "detector-entry", "Unknown Ankeng detector entry variant");
  const candidate = ankengWarmupModel(model);
  return variant === "detector-entry" ? alignAnkengDetectorEntry(candidate) : candidate;
}

export function createAnkengDetectorEntryScenario(model, evaluation, variant, windowIndex) {
  const warmup = ANKENG_WARMUP_MINUTES["warmup-15"];
  const window = rampStudyCoverage(model, evaluation, warmup).evaluated_windows[windowIndex];
  requireValid(Number.isSafeInteger(windowIndex) && windowIndex >= 0 && window, "Requested detector entry window does not exist");
  return createWarmupWindowScenario(detectorEntryModel(model, variant), evaluation, window, variant, warmup);
}

export function compareAnkengDetectorEntry(model, evaluation) {
  const warmup = ANKENG_WARMUP_MINUTES["warmup-15"];
  return compareAnkengInitialization(model, evaluation, "ankeng-detector-entry-v1",
    ["original-entry", "detector-entry"].map(name => ({ name, warmup, candidate: detectorEntryModel(model, name) })),
    { auditVehicleClasses: true });
}

function compareAnkengInitialization(model, evaluation, study, conditions, measurementOptions = {}) {
  const coverage = rampStudyCoverage(model, evaluation, ANKENG_WARMUP_MINUTES["warmup-15"]);
  const metadata = { study, evaluation_start_at: evaluation.start_at, coverage };
  if (!coverage.evaluated_windows.length) return { ...metadata, status: "insufficient_contiguous_input" };
  const variants = Object.fromEntries(conditions.map(({ name, warmup, candidate }) => {
    const scenarios = new Map(coverage.evaluated_windows.map(window => {
      const scenario = createWarmupWindowScenario(candidate, evaluation, window, name, warmup);
      return [scenario.manifest.generation.window, scenario];
    }));
    return [name, { warmup_minutes: warmup, ...(candidate.detector_entry && { detector_entry: candidate.detector_entry }),
      ...measure(candidate, evaluation, [...scenarios.keys()], 14, warmup, name,
        { ...measurementOptions, auditWarmup: true, scenarioForWindow: window => scenarios.get(window) }) }];
  }));
  const [baseline, extended] = Object.values(variants);
  requireValid(baseline.accounting.every((row, index) => row.shared_demand_sha256 === extended.accounting[index].shared_demand_sha256),
    "Warmup variants did not receive identical demand over their common timeline");
  const common_sample_scores = Object.fromEntries(model.outcomeIds.map(id => [id, commonScores(Object.fromEntries(
    Object.entries(variants).map(([name, row]) => [name, row.outcomes[id].minutes])))]));
  const individuallyCovered = Object.values(variants).map(row =>
    new Set(summarizeStationFlowBudget(row.station_flow_rows).minutes.filter(minute => minute.paired).map(minute => minute.minute_index)));
  const sharedFlowMinutes = individuallyCovered.reduce((shared, covered) => shared.intersection(covered));
  for (const row of Object.values(variants)) {
    row.station_flow_budget = {
      simulated_inlet_basis: "admission_event_proxy_for_field_inlet",
      ...summarizeStationFlowBudget(row.station_flow_rows, sharedFlowMinutes),
    };
    delete row.station_flow_rows;
  }
  return { ...metadata, status: "evaluated", variants, common_sample_scores };
}

function createAnkengStudyScenario(model, evaluation, variants, variant, windowIndex, study) {
  requireValid(Object.hasOwn(variants, variant), `Unknown Ankeng ${study} variant`);
  requireValid(Number.isSafeInteger(windowIndex) && windowIndex >= 0, `Invalid ${study} evaluation window index`);
  const policy = variants[variant];
  const { evaluated_windows } = rampStudyCoverage(model, evaluation, 4);
  const window = evaluated_windows[windowIndex];
  requireValid(window, `Requested ${study} evaluation window does not exist`);
  return createConditionalVdScenario(capacityVariantModel(model, policy), evaluation, window, policy.min_cruise_mps, variant);
}

export function commonScores(seriesByVariant) {
  const entries = Object.entries(seriesByVariant);
  const reference = entries[0][1];
  for (const [, alternative] of entries.slice(1)) {
    requireValid(reference.length === alternative.length && reference.every((row, index) => row.minute_index === alternative[index].minute_index &&
      row.label_utc === alternative[index].label_utc && row.field.volume === alternative[index].field.volume &&
      row.field.speed_kph === alternative[index].field.speed_kph), "Merge policies were not measured over the same minutes");
  }
  return Object.fromEntries(["volume", "speed_kph"].map(key => {
    const indexes = reference.flatMap((row, index) => row.field[key] !== null &&
      entries.every(([, series]) => series[index].simulated[key] !== null) ? [index] : []);
    return [key, Object.fromEntries(entries.map(([name, series]) => [name, errorSummary(indexes.map(index => series[index]), key)]))];
  }));
}

export function compareAnkengRampCapacity(model, evaluation) {
  return compareCapacityVariants(model, evaluation, ANKENG_CAPACITY_VARIANTS, "ankeng-three-inlet-capacity-comparison-v1");
}

export function compareAnkengFollowing(model, evaluation) {
  const report = compareCapacityVariants(model, evaluation, ANKENG_FOLLOWING_VARIANTS, "ankeng-leader-braking-comparison-v1");
  requireMatchedDemand(report, "moving-leader-14", "Following variants received different demand or desired speed");
  return report;
}

export function compareAnkengAdmission(model, evaluation) {
  requireFinalDropBaseline(model);
  const report = compareCapacityVariants(model, evaluation, ANKENG_ADMISSION_VARIANTS,
    "ankeng-queued-admission-comparison-v1", { auditDrop: true, auditAdmission: true });
  requireMatchedDemand(report, "adaptive-entry-14", "Admission variants received different demand or desired speed");
  return report;
}

export function compareAnkengZipper(model, evaluation) {
  requireFinalDropBaseline(model);
  const report = compareCapacityVariants(model, evaluation, ANKENG_ZIPPER_VARIANTS, "ankeng-predictive-zipper-comparison-v1");
  requireMatchedDemand(report, "predictive-zipper-14", "Zipper variants received different demand or desired speed");
  return report;
}

export function compareAnkengDropHold(model, evaluation) {
  requireFinalDropBaseline(model);
  const drop_hold_geometry = screenAnkengDropHold(model.map);
  const report = compareCapacityVariants(model, evaluation, dropHoldPolicies(drop_hold_geometry),
    "ankeng-geometry-drop-hold-comparison-v1", { auditDrop: true });
  requireMatchedDemand(report, "geometry-hold-14", "Drop hold variants received different demand or desired speed");
  return { ...report, drop_hold_geometry };
}

export function compareAnkengVehicleClasses(model, evaluation) {
  const { policies, diagnostics, entry_front_s_m } = vehicleClassStudy(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-measured-vehicle-class-comparison-v1",
    { auditDrop: true, auditVehicleClasses: true });
  return { ...report, entry_front_s_m, vehicle_class_geometry: diagnostics };
}

export function compareAnkengEsAlignment(model, evaluation) {
  const { policies, diagnostics, entry_front_s_m } = esAlignmentStudy(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-native-es-alignment-v1",
    { auditDrop: true, auditVehicleClasses: true, captureFootprintWitnesses: true });
  requireMatchedDemand(report, "aligned-es-14", "ES alignment variants received different complete demand inputs", "legacy-es-14");
  return { ...report, entry_front_s_m, vehicle_class_geometry: diagnostics };
}

export function compareAnkengPathConflicts(model, evaluation) {
  const { policies, diagnostics, entry_front_s_m, path_conflict_geometry } = pathConflictStudy(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-cross-path-foes-v1",
    { auditDrop: true, auditVehicleClasses: true, auditPathConflicts: true, captureFootprintWitnesses: true });
  requireMatchedDemand(report, "cross-path-foes-14", "Path conflict variants received different complete demand inputs", "aligned-es-14");
  return { ...report, entry_front_s_m, path_conflict_geometry, vehicle_class_geometry: diagnostics };
}

export function compareAnkengProtectedHeadway(model, evaluation) {
  return compareCapacityVariants(model, evaluation, protectedHeadwayPolicies(model), "ankeng-protected-headway-v1",
    { auditDrop: true, auditVehicleClasses: true, auditPathConflicts: true, captureFootprintWitnesses: true });
}

export function compareAnkengClassHolds(model, evaluation) {
  const { policies, screened } = classHoldStudy(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-class-holds-v1",
    { auditDrop: true, auditVehicleClasses: true, auditPathConflicts: true, captureFootprintWitnesses: true });
  for (const alternative of Object.keys(policies).slice(1)) {
    requireMatchedDemand(report, alternative, "Class hold variants received different complete demand inputs", "protected-fixed-hold-14");
  }
  return { ...report, screened_merge_zones: screened };
}

export function compareAnkengProtectedMergeRelease(model, evaluation) {
  const policies = protectedMergeReleasePolicies(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-protected-merge-release-v1",
    { auditDrop: true, auditVehicleClasses: true, auditPathConflicts: true, auditFlowStages: true, captureFootprintWitnesses: true });
  for (const alternative of Object.keys(policies).slice(1)) {
    requireMatchedDemand(report, alternative, "Protected merge release variants received different complete demand inputs", "protected-exclusive-14");
  }
  return report;
}

export function compareAnkengOutletClearances(model, evaluation) {
  const { screening, policies } = outletClearanceStudy(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-screened-outlet-clearance-v1",
    { auditDrop: true, auditVehicleClasses: true, auditPathConflicts: true, auditFlowStages: true, captureFootprintWitnesses: true });
  for (const variant of Object.keys(policies).slice(1)) {
    requireMatchedDemand(report, variant, "Outlet clearance variants received different demand", "protected-exclusive-14");
  }
  return { ...report, outlet_clearance_screening: screening };
}

export function compareAnkengStopSafeZipper(model, evaluation) {
  const policies = stopSafeZipperPolicies(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-stop-safe-zipper-v1",
    { auditDrop: true, auditVehicleClasses: true, auditPathConflicts: true, auditSafetyBrakes: true, captureFootprintWitnesses: true });
  for (const name of Object.keys(policies).slice(1)) {
    requireMatchedDemand(report, name, "Stop-safe zipper variants received different demand", "protected-short-final-outlet-14");
  }
  return report;
}

export function compareAnkengCorridorStopSafe(model, evaluation) {
  const policies = corridorStopSafePolicies(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-corridor-stop-safe-v1",
    { auditDrop: true, auditVehicleClasses: true, auditPathConflicts: true, auditSafetyBrakes: true, auditFlowStages: true,
      auditQueue: true, captureFootprintWitnesses: true });
  for (const variant of Object.keys(policies).slice(1)) {
    requireMatchedDemand(report, variant, "Corridor stop-safe variants received different demand", "short-stop-safe-14");
  }
  return report;
}

export function compareAnkengCapacityTransfer(model, evaluation) {
  const { policies, candidate } = capacityTransferStudy(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-capacity-transfer-v1",
    { auditDrop: true, auditVehicleClasses: true, auditLaneChanges: true, auditPathConflicts: true, captureFootprintWitnesses: true });
  if (report.status !== "evaluated") return { ...report, candidate };
  const scores = report.common_sample_scores.downstream.volume;
  const [fixed, short, transfer, both] = Object.keys(policies).map(name => scores[name].simulated_mean);
  const interaction = { downstream_volume_per_min: fixed === null || short === null || transfer === null || both === null ?
    null : (both - short) - (transfer - fixed) };
  return { ...report, candidate, interaction };
}

export function compareAnkengUpstreamLaneDistribution(model, evaluation) {
  const { policies, ...study } = upstreamLaneDistributionStudy(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-upstream-lane-distribution-v1",
    { auditDrop: true, auditVehicleClasses: true, auditLaneChanges: true, auditTransferChain: true,
      auditPathConflicts: true, captureFootprintWitnesses: true });
  return { ...report, ...study };
}

function ankengUpstreamBrakingGapPolicies(model) {
  const { policies } = upstreamLaneDistributionStudy(model);
  const absolute = policies["upstream-mainline-and-ramp-14"];
  const lane_change_zones = absolute.map.lane_change_zones.map(zone => ({ ...zone, gap_policy: RELATIVE_BRAKING_GAP }));
  return { "upstream-mainline-and-ramp-14": absolute, "upstream-relative-braking-14": { ...absolute, map: { ...absolute.map, lane_change_zones },
    lane_change_trial: { ...absolute.lane_change_trial, gap_policy: RELATIVE_BRAKING_GAP } } };
}

export function createAnkengUpstreamBrakingGapScenario(model, evaluation, variant, windowIndex) {
  return createAnkengStudyScenario(model, evaluation, ankengUpstreamBrakingGapPolicies(model), variant, windowIndex, "upstream braking gap");
}

export function compareAnkengUpstreamBrakingGap(model, evaluation) {
  const { fixed_route_supply, ...report } = compareCapacityVariants(model, evaluation, ankengUpstreamBrakingGapPolicies(model), "ankeng-upstream-braking-gap-v1",
    { auditDrop: true, auditVehicleClasses: true, auditLaneChanges: true, auditTransferChain: true,
      auditPathConflicts: true, auditFlowStages: true, captureFootprintWitnesses: true });
  return report;
}

export function compareAnkengRampConfluenceRelease(model, evaluation) {
  const report = compareCapacityVariants(model, evaluation, rampConfluenceReleasePolicies(model), "ankeng-ramp-confluence-release-v1",
    { auditDrop: true, auditVehicleClasses: true, auditPathConflicts: true, auditFlowStages: true, auditQueue: true, captureFootprintWitnesses: true });
  requireMatchedDemand(report, "ramp-confluence-ready-rival-14", "Ramp confluence variants received different demand",
    "ramp-confluence-exclusive-14");
  return report;
}

export function compareAnkengRampArrivalTiming(model, evaluation) {
  return compareCapacityVariants(model, evaluation, rampArrivalTimingPolicies(model), "ankeng-ramp-arrival-timing-v1",
    { auditDrop: true, auditVehicleClasses: true, auditPathConflicts: true, auditFlowStages: true, auditQueue: true,
      auditArrivalTiming: true, captureFootprintWitnesses: true });
}

export function compareAnkengProtectedZipperTurns(model, evaluation) {
  const report = compareCapacityVariants(model, evaluation, protectedZipperTurnPolicies(model), "ankeng-protected-zipper-turns-v1",
    { auditDrop: true, auditVehicleClasses: true, auditPathConflicts: true, captureFootprintWitnesses: true });
  requireMatchedDemand(report, "protected-ready-rival-14", "Protected zipper turn variants received different complete demand inputs",
    "protected-zipper-14");
  return report;
}

export function compareAnkengProtectedZipperPacing(model, evaluation) {
  const report = compareCapacityVariants(model, evaluation, protectedZipperPacingPolicies(model), "ankeng-protected-zipper-pacing-v1",
    { auditDrop: true, auditVehicleClasses: true, auditPathConflicts: true, auditFlowStages: true, captureFootprintWitnesses: true });
  requireMatchedDemand(report, "protected-steady-approach-14", "Protected zipper pacing variants received different demand",
    "protected-ready-rival-14");
  return report;
}

export function compareAnkengTransferChain(model, evaluation) {
  const { policies, ...study } = transferChainStudy(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-protected-inward-transfer-chain-v1", {
    auditDrop: true, auditVehicleClasses: true, auditLaneChanges: true, auditPathConflicts: true, auditTransferChain: true,
    captureFootprintWitnesses: true,
  });
  return { ...report, ...study };
}

export function compareAnkengLaneDistribution(model, evaluation) {
  const { policies, candidates, diagnostics, entry_front_s_m } = laneDistributionStudy(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-hypothetical-lane-distribution-v1",
    { auditDrop: true, auditVehicleClasses: true, auditLaneChanges: true });
  return { ...report, marking_permission: "hypothetical-unverified", candidates, entry_front_s_m, vehicle_class_geometry: diagnostics };
}

export function compareAnkengLaneChangeCommitment(model, evaluation) {
  const { policies, candidates, diagnostics, entry_front_s_m } = laneChangeCommitmentStudy(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-hypothetical-lane-change-commitment-v1",
    { auditDrop: true, auditVehicleClasses: true, auditLaneChanges: true });
  // Both arms can change lanes, so the control's preferred destinations are not supply bounds.
  const { fixed_route_supply, ...comparison } = report;
  return { ...comparison, marking_permission: "hypothetical-unverified", candidate: candidates.upstream,
    entry_front_s_m, vehicle_class_geometry: diagnostics };
}

export function compareAnkengQueueTransfers(model, evaluation) {
  const { candidate, policies } = ankengQueueTransferStudy(model);
  const report = compareCapacityVariants(model, evaluation, policies, "ankeng-queue-transfer-v1",
    { auditDrop: true, auditVehicleClasses: true, auditLaneChanges: true, auditPathConflicts: true });
  const { fixed_route_supply, ...comparison } = report;
  return { ...comparison, candidate };
}

function requireMatchedDemand(report, alternative, message, baselineVariant = "exclusive-14") {
  if (report.status === "evaluated") {
    const baseline = report.variants[baselineVariant].accounting;
    requireValid(report.variants[alternative].accounting.every(({ demand_sha256 }, index) =>
      demand_sha256 === baseline[index].demand_sha256), message);
  }
}

function compareCapacityVariants(model, evaluation, policies, study, measurementOptions) {
  const warmup = 4;
  const coverage = rampStudyCoverage(model, evaluation, warmup);
  const windows = coverage.evaluated_windows;
  const metadata = { study, geometry: model.geometry, warmup_minutes: warmup,
    evaluation_start_at: evaluation.start_at, coverage };
  if (!windows.length) return { ...metadata, status: "insufficient_contiguous_input" };
  const variants = {};
  for (const [variant, policy] of Object.entries(policies)) {
    const candidate = capacityVariantModel(model, policy);
    variants[variant] = { merge_mode: policy.merge_mode, ...(policy.following ? { following: policy.following } : {}),
      ...(policy.leader_headway_s === undefined ? {} : { leader_headway_s: policy.leader_headway_s }),
      ...(policy.admission ? { admission_policy: policy.admission } : {}),
      ...(policy.merge_target_lane_id ? { merge_target_lane_id: policy.merge_target_lane_id } : {}),
      ...(policy.hold_distance_m === undefined ? {} : { hold_distance_m: policy.hold_distance_m }),
      ...(policy.vehicle_classes === undefined ? {} : { vehicle_classes: policy.vehicle_classes }),
      ...(policy.lane_change_trial ? { lane_change_trial: policy.lane_change_trial } : {}),
      ...(policy.es_alignment ? { es_alignment: policy.es_alignment } : {}),
      ...(policy.arrival_timing ? { arrival_timing: policy.arrival_timing } : {}),
      ...measure(candidate, evaluation, windows, policy.min_cruise_mps, warmup, variant, measurementOptions) };
  }
  const [baseline] = Object.values(variants);
  const compareClasses = measurementOptions?.auditVehicleClasses === true;
  const compareLaneChanges = measurementOptions?.auditLaneChanges === true;
  const retimeArrivals = measurementOptions?.auditArrivalTiming === true;
  const demandKey = retimeArrivals ? "demand_without_request_tick_sha256" :
    compareLaneChanges ? "demand_sha256" : compareClasses ? "measured_demand_sha256" : "boundary_sha256";
  const mismatch = compareLaneChanges ? "Lane distribution variants received different complete demand inputs" :
    compareClasses ? "Vehicle class variants received different measured inputs, routes, entry positions or speeds" :
      "Capacity variants did not receive identical observed boundary input";
  for (const row of Object.values(variants)) {
    requireValid(row.accounting.length === baseline.accounting.length && row.accounting.every((window, index) =>
      window[demandKey] === baseline.accounting[index][demandKey]), mismatch);
  }
  const common_sample_scores = Object.fromEntries(model.outcomeIds.map(id => [id, commonScores(Object.fromEntries(
    Object.entries(variants).map(([name, variant]) => [name, variant.outcomes[id].minutes])))]));
  const outlet = model.detectorBindings.find(row => row.id === "downstream");
  const fixed_route_supply = baseline.accounting.map(({ start_minute_index, minutes, requests_by_destination_lane }) => {
    const bins = evaluation.bins.slice(start_minute_index, start_minute_index + minutes);
    const lanes = outlet.lanes.map(({ id, lane_id }) => {
      const covered = bins.map(bin => bin.detectors.find(row => row.id === outlet.id)?.lanes.find(lane => lane.id === id)?.volume)
        .filter(Number.isSafeInteger);
      const observed = covered.reduce((sum, volume) => sum + volume, 0);
      const arrivals = requests_by_destination_lane[lane_id] ?? 0;
      return { id, complete_minutes: covered.length, observed_passages: observed, assigned_arrivals: arrivals,
        excess_over_assigned: Math.max(0, observed - arrivals) };
    });
    return { start_minute_index, minutes, lanes };
  });
  let lane_distribution;
  if (compareLaneChanges) {
    const fieldBins = baseline.simulated_bins.map(bin => evaluation.bins[bin.minute_index]);
    const byVariant = Object.fromEntries(Object.entries(variants).map(([name, row]) => [name, row.simulated_bins]));
    lane_distribution = compareLaneDistributions(fieldBins, byVariant);
    for (const row of Object.values(variants)) delete row.simulated_bins;
  }
  return { ...metadata, status: "evaluated", variants, common_sample_scores, fixed_route_supply,
    ...(lane_distribution ? { lane_distribution } : {}) };
}

export function scoreAnkengSumoBaseline(model, evaluation, report) {
  const specialScenarios = { "geometry-hold-14": createAnkengDropHoldScenario, "capacity-fixed-14": createAnkengCapacityTransferScenario };
  const variant = [...Object.keys(ANKENG_CAPACITY_VARIANTS), ...Object.keys(specialScenarios), ...Object.keys(ANKENG_CAPACITY_WARMUP_MINUTES)].find(name =>
    report?.scenario_id === `ankeng-vd-${name}-${report?.recording_id}-${report?.window?.start_minute_index}`);
  requireValid(variant, "Unknown SUMO baseline scenario variant");
  const capacityWarmup = ANKENG_CAPACITY_WARMUP_MINUTES[variant];
  const warmup = capacityWarmup ?? 4;
  const { evaluated_windows } = rampStudyCoverage(model, evaluation, capacityWarmup ? ANKENG_WARMUP_MINUTES["warmup-15"] : warmup);
  const windows = capacityWarmup ? evaluated_windows.map(window => ankengWarmupWindow(evaluation, window, warmup)) : evaluated_windows;
  const windowIndex = windows.findIndex(window => report?.window?.start_minute_index === window.start_minute_index &&
    report.window.minutes === window.minutes && Date.parse(report.window.first_label_utc) === Date.parse(window.first_label_utc));
  requireValid(windowIndex >= 0 && report.step_ns === STEP_NS && report.warmup_minutes === warmup &&
    report.recording_id === evaluation.start_at.slice(0, 10) && typeof report.scenario_id === "string" && Array.isArray(report.series),
    "SUMO report does not match an Ankeng capacity scenario window");
  const createScenario = capacityWarmup ? createAnkengCapacityWarmupScenario : specialScenarios[variant] ?? createAnkengCapacityScenario;
  const { arrivals, map } = createScenario(model, evaluation, variant, windowIndex);
  const packageHash = value => createHash("sha256").update(`${JSON.stringify(value, null, 2)}\n`).digest("hex");
  requireValid(report.source_demand_sha256 === packageHash(arrivals) && report.source_map_sha256 === packageHash(map),
    "SUMO report did not use the expected exported demand and map files");

  const { start_minute_index: start, minutes } = windows[windowIndex];
  const byDetector = new Map(model.outcomeIds.map(id => [id, new Map()]));
  for (const { detector_id, minute_index, label_utc, simulated } of report.series) {
    const measured = byDetector.get(detector_id);
    requireValid(measured && Number.isSafeInteger(minute_index) && minute_index >= start + warmup && minute_index < start + minutes &&
      !measured.has(minute_index), "Unexpected or duplicate SUMO sample");
    const bin = evaluation.bins[minute_index];
    requireValid(Date.parse(label_utc) === Date.parse(bin.label_utc), "SUMO sample does not match the field clock");
    requireValid(Number.isSafeInteger(simulated?.volume) && simulated.volume >= 0 &&
      (simulated.speed_kph === null || (Number.isFinite(simulated.speed_kph) && simulated.speed_kph >= 0)), "Invalid SUMO sample");
    const field = station(bin.detectors.find(row => row.id === detector_id)?.lanes);
    measured.set(minute_index, { field, simulated });
  }
  requireValid([...byDetector.values()].every(measured => measured.size === minutes - warmup), "The report is missing SUMO samples");
  const outcomes = Object.fromEntries([...byDetector].map(([id, measured]) => [id,
    Object.fromEntries(["volume", "speed_kph"].map(metric => [metric, errorSummary([...measured.values()], metric)]))]));
  return { study: "ankeng-sumo-field-comparison-v1", sumo_version: report.sumo_version, scenario_id: report.scenario_id,
    evaluation_start_at: evaluation.start_at, warmup_minutes: warmup, outcomes, accounting: report.accounting };
}

export function compareAnkengMergePolicies(model, training, holdout) {
  const baseline = runConditionalVdStudy(model, training, holdout);
  const { geometry, warmup_minutes, selected_min_cruise_mps, training_start_at, holdout_start_at, training_candidates } = baseline;
  const alternative = withAnkengApproachFollowing(model);
  const windows = completeVdInputWindows(holdout, alternative.routes, warmup_minutes + 1);
  const approach_following = measure(alternative, holdout, windows, selected_min_cruise_mps, warmup_minutes, "approach-following-holdout");
  requireValid(baseline.holdout.accounting.every((row, index) => row.demand_sha256 === approach_following.accounting[index]?.demand_sha256),
    "Merge policies did not receive identical boundary demand");
  return { study: "ankeng-merge-policy-paired-v1", geometry, warmup_minutes, selected_min_cruise_mps,
    training_start_at, holdout_start_at, training_candidates, exclusive: baseline.holdout, approach_following,
    common_sample_scores: commonScores({ exclusive: baseline.holdout.downstream_minutes,
      approach_following: approach_following.downstream_minutes }) };
}
