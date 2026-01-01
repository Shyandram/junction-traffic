import { createHash } from "node:crypto";
import { cpus } from "node:os";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";

import { createTunnelClosureScenario } from "./corridor-example.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { connectCorridorDistricts } from "./corridor-load-network.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const DURATION_TICKS = 12_000;
const MEMORY_SAMPLE_TICKS = 100;
const MIB = 1024 ** 2;
const vehicleCounts = () => ({ car: 0, motorcycle: 0 });
const mergePolicies = {
  "approach-following": { mode: "approach_following" },
  "following-brake-envelope": { mode: "approach_following", approach_following_brake_envelope: "same_approach" },
  "following-stop-safe": { mode: "approach_following", approach_following_brake_envelope: "stop_safe" },
  "following-committed": { mode: "approach_following", approach_following_brake_envelope: "continue_if_committed" },
  "following-alternate": { mode: "approach_following", approach_following_brake_envelope: "alternate_when_waiting" },
  "following-batch-3": { mode: "approach_following", approach_following_brake_envelope: "alternate_when_waiting",
    approach_following_batch_size: 3 },
  "following-batch-6": { mode: "approach_following", approach_following_brake_envelope: "alternate_when_waiting",
    approach_following_batch_size: 6 },
  "predictive": { mode: "predictive_zipper" },
  "stop-safe": { mode: "predictive_zipper", zipper_approach_policy: "stop_safe" },
  "rolling-receiving": { mode: "predictive_zipper", zipper_approach_policy: "receiving_space", zipper_pacing: "steady_approach" },
};

export function createCorridorLoadScenario({ corridors = 4, mode = "closed", sensors = false, connected = false,
  mergePolicy, stepMs, districtStaggerMs = 0 } = {}) {
  requireValid(Number.isSafeInteger(corridors) && corridors >= 1 && corridors <= 32, "Expected 1 to 32 corridors");
  requireValid(["open", "closed", "detour"].includes(mode) && typeof sensors === "boolean" && typeof connected === "boolean",
    "Invalid corridor load benchmark settings");
  requireValid(mergePolicy === undefined || connected && Object.hasOwn(mergePolicies, mergePolicy),
    "Merge policy comparison requires connected corridors and a supported policy");
  requireValid(stepMs === undefined || mergePolicy && !sensors && [50, 100, 200].includes(stepMs),
    "Step comparison requires a merge policy, no sensors and a supported step");
  requireValid(Number.isSafeInteger(districtStaggerMs) && districtStaggerMs >= 0 && districtStaggerMs <= 4000 &&
    districtStaggerMs % 100 === 0 && (districtStaggerMs === 0 || connected),
    "Expected district stagger from 0 to 4000 ms on the 100 ms demand grid");
  const template = createTunnelClosureScenario(mode === "detour");
  const { tick: templateClose, until_tick: templateReopen } = template.manifest.closed_loop.experiment;
  const close = connected ? 2200 : templateClose;
  const reopen = connected ? 8000 : templateReopen;
  const map = { topology_version: template.map.topology_version, lanes: [], movements: [], stop_lines: [], signal_groups: [] };
  const arrivals = [], signalIntervals = [], closures = [], devices = [];
  for (let index = 0; index < corridors; index++) {
    const id = value => `${index}:${value}`;
    const xOffset = connected ? 0 : index * 1300;
    const yOffset = connected ? index * 320 : 0;
    const shift = points => points.map(([x, y, z]) => [x + xOffset, y + yOffset, z]);
    for (const lane of template.map.lanes) map.lanes.push({ ...lane, id: id(lane.id),
      centerline_m: shift(lane.centerline_m), successors: lane.successors.map(id) });
    for (const movement of template.map.movements) map.movements.push({ ...movement, id: id(movement.id),
      incoming_lane_id: id(movement.incoming_lane_id), outgoing_lane_id: id(movement.outgoing_lane_id), path_m: shift(movement.path_m) });
    for (const line of template.map.stop_lines) map.stop_lines.push({ ...line, id: id(line.id), lane_id: id(line.lane_id), line_m: shift(line.line_m) });
    for (const group of template.map.signal_groups) map.signal_groups.push({ ...group, id: id(group.id),
      stop_line_ids: group.stop_line_ids.map(id), movement_ids: group.movement_ids.map(id) });
    for (const row of template.signalIntervals) signalIntervals.push({ ...row, signal_group_id: id(row.signal_group_id), until_tick: DURATION_TICKS + 1 });
    if (!connected && mode !== "open") for (const row of template.closures) closures.push({ ...row, lane_id: id(row.lane_id) });
    for (const row of template.arrivals) arrivals.push({ ...row, id: id(row.id), tick: row.tick + index * districtStaggerMs / 100,
      start_lane_id: id(row.start_lane_id), end_lane_id: connected && row.end_lane_id === "mountain" ? "metro:exit" : id(row.end_lane_id) });
    if (sensors) devices.push({ id: id("portal-lidar"), type: "lidar", position_m: [xOffset + 520, yOffset + 36, 20], yaw_rad: Math.PI,
      period_ticks: 5, range_m: 80, azimuths_rad: [-0.12, 0, 0.12] });
  }
  if (connected) {
    connectCorridorDistricts(map, corridors);
    if (mergePolicy) for (const zone of map.merge_zones) Object.assign(zone, mergePolicies[mergePolicy]);
    if (mode !== "open") closures.push({ lane_id: "metro:tunnel", tick: close, until_tick: reopen });
    if (mode === "closed") closures.push({ lane_id: "metro:detour", tick: close, until_tick: reopen });
  }
  arrivals.sort((a, b) => a.tick - b.tick);
  const { manifest } = template;
  const stepNs = stepMs === undefined ? manifest.step_ns : stepMs * 1e6;
  const duration = DURATION_TICKS * manifest.step_ns / stepNs;
  const controlTick = tick => Math.round(tick * manifest.step_ns / stepNs);
  if (stepNs !== manifest.step_ns) {
    for (const row of arrivals) row.tick = controlTick(row.tick - 1) + 1;
    for (const row of signalIntervals) row.until_tick = duration + 1;
    for (const row of closures) {
      row.tick = controlTick(row.tick);
      row.until_tick = controlTick(row.until_tick);
    }
  }
  return { manifest: { ...manifest, scenario_id: `load-${corridors}-${mode}${connected ? "-connected" : ""}${sensors ? "-lidar" : ""}`,
    step_ns: stepNs, duration_ticks: duration,
    closed_loop: { ...manifest.closed_loop, experiment: { corridors, mode, sensors, close_tick: controlTick(close), reopen_tick: controlTick(reopen),
      ...(connected && { connected }), ...(mergePolicy && { merge_policy: mergePolicy }),
      ...(districtStaggerMs && { district_stagger_ms: districtStaggerMs }) } } },
  map, arrivals, signalIntervals, closures, ...(sensors && { range_sensors: { sensors: devices } }) };
}

function measureMemory() {
  const { rss, heapUsed } = process.memoryUsage();
  return { rss_initial_mib: rss / MIB, rss_peak_mib: rss / MIB, heap_used_peak_mib: heapUsed / MIB,
    sample_period_ticks: MEMORY_SAMPLE_TICKS };
}

function updateMemory(memory) {
  const { rss, heapUsed } = process.memoryUsage();
  memory.rss_peak_mib = Math.max(memory.rss_peak_mib, rss / MIB);
  memory.heap_used_peak_mib = Math.max(memory.heap_used_peak_mib, heapUsed / MIB);
}

export function runCorridorLoadBenchmark({ trace = false, mergeAudit = false, ...settings } = {}) {
  const scenario = createCorridorLoadScenario(settings);
  const { step_ns: stepNs, duration_ticks: duration, closed_loop: { experiment } } = scenario.manifest;
  const { connected, close_tick: close, reopen_tick: reopen } = experiment;
  const stoppedReasons = new Set(connected ? ["closure", "queue", "merge_queue", "merge_yield"] : ["closure", "queue"]);
  const gates = new Set(connected ? ["metro:tunnel", "metro:detour"] : scenario.map.lanes.filter(lane =>
    ["tunnel", "ridge"].includes(lane.id.split(":")[1])).map(lane => lane.id));
  const upstream = new Set(scenario.map.lanes.filter(lane => connected ?
    !gates.has(lane.id) && lane.id !== "metro:exit" && !lane.id.endsWith(":lower-road") :
    ["town", "ramp", "bridge", "rural"].includes(lane.id.split(":")[1])).map(lane => lane.id));
  const bridges = new Set(scenario.map.lanes.filter(lane => lane.road_class === "bridge").map(lane => lane.id));
  const districtLanes = new Map(scenario.map.lanes.filter(lane => /^\d+:/.test(lane.id) && upstream.has(lane.id))
    .map(lane => [lane.id, lane.id.split(":")[0]]));
  const upperDemand = new Set(scenario.arrivals.filter(row => upstream.has(row.start_lane_id)).map(row => row.id));
  const world = new CorridorWorld();
  const initial = world.reset(scenario);
  const audit = mergeAudit && createCorridorFootprintAudit({ includeSameSection: true, sweptActor: () => true, captureWitnesses: true });
  const approachFrom = new Map(), outletUntil = new Map();
  if (audit) {
    requireValid(connected, "Merge footprint audit requires connected corridors");
    const buildRoute = compileRoutes(scenario.map);
    for (const zone of scenario.map.merge_zones) {
      for (const lane of zone.approach_lane_ids) {
        approachFrom.set(lane, buildRoute([lane]).length - zone.hold_distance_m - 12);
      }
      outletUntil.set(zone.target_lane_id, zone.outlet_clearance_m + 12);
    }
  }
  const hash = trace ? createHash("sha256").update(JSON.stringify(initial)).update("\n") : null;
  const measurements = new Float64Array(duration);
  const memory = measureMemory();
  const requestedByType = vehicleCounts(), completedByType = vehicleCounts();
  const waiting = new Set(), rerouted = new Set();
  let recovery = null, cohortSize = null, requested = 0, completed = 0;
  let peakActive = 0, peakPending = 0, peakUpstreamStopped = 0, safetyBrakes = 0;
  let peakBridgeStopped = 0, peakDistrictsStopped = 0, peakDistrictVehiclesStopped = 0, peakCollectorStopped = 0;
  let stoppedAtReopen = null;
  const mergeEntries = {}, safetyReasons = {}, metroEntriesByDistrict = {};
  let metroEntries = 0;
  let scans = 0, returns = 0, frame, coreMs = 0, overruns = 0;
  const stepMs = stepNs / 1e6;
  const wallStart = performance.now();
  for (let index = 0; index < duration; index++) {
    const before = performance.now();
    frame = world.step();
    const elapsed = performance.now() - before;
    measurements[index] = elapsed;
    coreMs += elapsed;
    if (elapsed > stepMs) overruns++;
    const { tick, agents, pending } = frame.observation;
    if (audit) audit.step(agents.filter(({ lane_id, s_m }) =>
      s_m >= (approachFrom.get(lane_id) ?? Infinity) || s_m <= (outletUntil.get(lane_id) ?? -Infinity)));
    if (tick >= close && tick <= reopen) {
      let stopped = 0, bridgeStopped = 0, districtStopped = 0;
      const districts = new Set();
      for (const agent of agents) {
        if (!upstream.has(agent.lane_id) || !stoppedReasons.has(agent.wait_reason)) continue;
        stopped++;
        if (bridges.has(agent.lane_id)) bridgeStopped++;
        const district = districtLanes.get(agent.lane_id);
        if (district !== undefined) {
          districts.add(district);
          districtStopped++;
        }
      }
      peakUpstreamStopped = Math.max(peakUpstreamStopped, stopped);
      peakBridgeStopped = Math.max(peakBridgeStopped, bridgeStopped);
      peakDistrictsStopped = Math.max(peakDistrictsStopped, districts.size);
      peakDistrictVehiclesStopped = Math.max(peakDistrictVehiclesStopped, districtStopped);
      peakCollectorStopped = Math.max(peakCollectorStopped, stopped - districtStopped);
      if (tick === reopen) stoppedAtReopen = { districts: districtStopped, collector: stopped - districtStopped, bridges: bridgeStopped };
    }
    for (const event of frame.events) {
      if (event.type === "arrival_requested") {
        requested++;
        requestedByType[event.agent_type]++;
        if (tick <= reopen && upperDemand.has(event.agent_id)) waiting.add(event.agent_id);
      } else if (event.type === "despawn") {
        completed++;
        completedByType[event.agent_type]++;
      } else if (event.type === "lane_enter") {
        if (gates.has(event.lane_id)) waiting.delete(event.agent_id);
        if (event.lane_id === "metro:exit") {
          metroEntries++;
          const district = event.agent_id.split(":", 1)[0];
          metroEntriesByDistrict[district] = (metroEntriesByDistrict[district] ?? 0) + 1;
        }
      } else if (event.type === "route_changed") rerouted.add(event.agent_id);
      else if (isCannotStopEvent(event)) {
        safetyBrakes++;
        safetyReasons[event.reason] = (safetyReasons[event.reason] ?? 0) + 1;
      } else if (event.type === "merge_zone_enter") mergeEntries[event.target_lane_id] = (mergeEntries[event.target_lane_id] ?? 0) + 1;
    }
    if (tick === reopen) cohortSize = waiting.size;
    if (tick >= reopen && recovery === null && waiting.size === 0) recovery = tick;
    for (const scan of frame.observation.range_measurements ?? []) {
      scans++;
      returns += scan.points.length;
    }
    const inQueue = pending.car + pending.motorcycle;
    peakActive = Math.max(peakActive, agents.length);
    peakPending = Math.max(peakPending, inQueue);
    requireValid(requested === completed + inQueue + agents.length, `Corridor load demand differs at tick ${tick}`);
    if (hash) hash.update(JSON.stringify(frame)).update("\n");
    if (tick % MEMORY_SAMPLE_TICKS === 0) updateMemory(memory);
  }
  const wallMs = performance.now() - wallStart;
  requireValid(frame.done && frame.observation.tick === duration && requested === scenario.arrivals.length,
    "Corridor load trial ended before all scheduled demand was observed");
  const finalActiveByType = vehicleCounts();
  const finalPendingByType = frame.observation.pending;
  for (const { type } of frame.observation.agents) finalActiveByType[type]++;
  for (const type of Object.keys(requestedByType)) requireValid(requestedByType[type] === completedByType[type] +
    finalActiveByType[type] + finalPendingByType[type], `Corridor load demand differs for ${type}`);
  measurements.sort();
  const percentile = p => measurements[Math.ceil(p * measurements.length) - 1];
  const simulatedMs = duration * stepMs;
  return {
    configuration: { ...experiment, lanes: scenario.map.lanes.length, duration_ticks: duration, step_ns: stepNs,
      node: process.version, platform: process.platform, cpu: cpus()[0]?.model ?? null },
    traffic: { steps: frame.observation.tick, requested_by_type: requestedByType, completed_by_type: completedByType,
      peak_active: peakActive, peak_pending: peakPending, peak_upstream_stopped: peakUpstreamStopped,
      peak_bridge_stopped: peakBridgeStopped, peak_districts_stopped: peakDistrictsStopped,
      ...(connected && { peak_district_vehicles_stopped: peakDistrictVehiclesStopped, peak_collector_stopped: peakCollectorStopped,
        stopped_at_reopen: stoppedAtReopen, merge_entries: mergeEntries }),
      final_active: frame.observation.agents.length, final_pending: frame.observation.pending.car + frame.observation.pending.motorcycle,
      final_active_by_type: finalActiveByType, final_pending_by_type: finalPendingByType,
      rerouted: rerouted.size, waiting_cohort_at_reopen: cohortSize,
      recovery_after_reopen_s: recovery === null ? null : (recovery - reopen) * stepNs / 1e9,
      cohort_not_past_gate_at_end: waiting.size, safety_brakes: safetyBrakes, lidar_scans: scans, lidar_returns: returns },
    ...(experiment.merge_policy && { merge_diagnostics: { safety_brakes_by_reason: safetyReasons, metro_exit_entries: metroEntries,
      metro_exit_entries_by_district: metroEntriesByDistrict } }),
    ...(audit && { merge_footprints: audit.result() }),
    performance: { step_ms: { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), max: measurements.at(-1) },
      deadline_misses: overruns, core_ms: coreMs, measured_wall_ms: wallMs, core_simulated_to_wall_ratio: simulatedMs / coreMs,
      trial_simulated_to_wall_ratio: simulatedMs / wallMs, memory },
    ...(hash && { trace_sha256: hash.digest("hex") }),
  };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { corridors: { type: "string", default: "4" }, mode: { type: "string", default: "closed" },
      sensors: { type: "boolean" }, connected: { type: "boolean" }, trace: { type: "boolean" }, export: { type: "string" },
      "merge-policy": { type: "string" }, "step-ms": { type: "string" }, "merge-audit": { type: "boolean" },
      "district-stagger-ms": { type: "string", default: "0" } } });
    const settings = { corridors: Number(values.corridors), mode: values.mode, sensors: values.sensors ?? false, connected: values.connected ?? false,
      mergePolicy: values["merge-policy"], stepMs: values["step-ms"] === undefined ? undefined : Number(values["step-ms"]),
      districtStaggerMs: Number(values["district-stagger-ms"]) };
    if (values.export !== undefined) {
      requireValid(!values.trace, "Run benchmark tracing separately from --export");
      console.log(await writeCorridorPackage(createCorridorLoadScenario(settings), values.export));
    } else console.log(JSON.stringify(runCorridorLoadBenchmark({ ...settings, trace: values.trace, mergeAudit: values["merge-audit"] }), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
