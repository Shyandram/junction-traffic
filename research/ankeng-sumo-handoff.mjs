import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { screenAnkengOutletClearances } from "./ankeng-heavy-model.mjs";
import { configureAnkengLinkedTrial, createGeometryAudit } from "./ankeng-articulated-replay.mjs";
import { runAnkengLiveHandoff } from "./ankeng-sumo-live.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { ADAPTIVE_QUEUED_ENTRY, CorridorWorld, corridorVehicleFootprint, loadCorridorScenario } from "./corridor-world.mjs";
import { compileDirectedLine, directedLineCrossing } from "./directed-line-observer.mjs";
import { loadFreewayVdStudy } from "./freeway-vd-input.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";
import { readJson } from "./scene-input.mjs";
import { createSimVdObserver } from "./sim-vd.mjs";
import { createAnkengFinalStaging } from "./ankeng-final-staging.mjs";
import { commonScores, station } from "./vd-conditional-trial.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const mergeId = "merge-section";
const postDropId = "post-drop-handoff";
const preLinkedId = "pre-linked-handoff";
const preFinalId = "pre-final-handoff";
const preLinkedLanes = ["ankeng-before-0", "ankeng-before-1", "ankeng-before-2", "ankeng-ramp-connector-0", "ankeng-ramp-connector-1"];
const preFinalLanes = ["ankeng-before-0", "ankeng-before-1", "ankeng-before-2", "ankeng-before-3"];
const tunnelId = "downstream";
const dropId = "ankeng-after-drop-2";
const postDropStationM = 30;
const sha256 = content => createHash("sha256").update(content).digest("hex");
const attributes = text => Object.fromEntries([...text.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));

function stationOnRoute(route, binding) {
  const line = compileDirectedLine({ id: binding.lane_id, ...binding });
  const positions = route.parts[0].segment.spans.flatMap(({ offset, end, start }) => {
    const hit = directedLineCrossing(start, poseAt(route, end, 0).position_m, line);
    return hit ? [offset + hit.ratio * (end - offset)] : [];
  });
  requireValid(positions.length === 1, `Expected one directed merge boundary on ${binding.lane_id}`);
  return positions[0];
}

function buildHandoff(source, report, xml, { shortOutlet, postDrop, preLinked, preFinal, adaptiveEntry, tunnelSpeedCap, controlMap, linkedPolicy,
  stopBufferM }) {
  const { manifest, arrivals } = source;
  const map = controlMap ?? source.map;
  const { detector_bindings } = manifest.generation;
  const inlet = detector_bindings.find(row => row.id === mergeId);
  const downstream = detector_bindings.find(row => row.id === tunnelId);
  const stepSeconds = manifest.step_ns / 1e9;
  const sorted = arrivals.toSorted((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : Number(a.id > b.id)));
  const route = compileRoutes(map);
  const upstreamPartition = preLinked || preFinal;
  const handoffId = preLinked ? preLinkedId : preFinal ? preFinalId : postDrop ? postDropId : mergeId;
  const upstreamLanes = preLinked ? preLinkedLanes : preFinalLanes;
  const indexed = postDrop || upstreamPartition;
  const byTrack = report.detectors.filter(row => row.detector_id === handoffId);
  requireValid(byTrack.length === (upstreamPartition ? upstreamLanes.length : postDrop ? 3 : inlet.lanes.length) &&
    new Set(byTrack.map(row => row.field_lane_id)).size === byTrack.length,
  "Expected one SUMO detector for every handoff lane");
  const entries = new Map(byTrack.map(sumo => {
    const { source_lane_id: lane_id, field_lane_id: fieldLane } = sumo;
    const lane = route([lane_id]);
    let front;
    if (indexed) {
      front = sumo.source_station_m;
      const expectedLane = upstreamPartition ? upstreamLanes[Number(fieldLane)] : /^[0-2]$/.test(fieldLane) && `ankeng-after-drop-${fieldLane}`;
      const expectedStation = upstreamPartition ? report.pre_linked_station_m ?? postDropStationM : postDropStationM;
      requireValid(/^\d$/.test(fieldLane) && lane_id === expectedLane &&
        front === expectedStation && front > 0 && front < lane.length && Array.isArray(sumo.source_point_m) && sumo.source_point_m.length === 3 &&
        poseAt(lane, front, 0).position_m.every((value, i) => Math.abs(value - sumo.source_point_m[i]) < 1e-6),
      `SUMO handoff station does not match ${lane_id}`);
      if (upstreamPartition) {
        const hold = Math.max(0, ...map.merge_zones.filter(zone => zone.approach_lane_ids.includes(lane_id))
          .map(zone => zone.hold_distance_m));
        const starts = (map.path_conflicts ?? []).flatMap(zone => zone.paths.flat())
          .filter(section => section.lane_id === lane_id).map(section => section.start_s_m);
        const fieldLine = inlet.lanes.find(binding => binding.lane_id === lane_id);
        if (fieldLine) starts.push(stationOnRoute(lane, fieldLine));
        requireValid(front + stopBufferM < Math.min(lane.length - hold, ...starts),
          `The handoff band reaches a Junction conflict region or field detector on ${lane_id}`);
        requireValid(arrivals.every(row => row.start_lane_id !== lane_id || row.entry_front_s_m < front),
          `Source requests start at or beyond the handoff on ${lane_id}`);
      }
    } else {
      const binding = inlet.lanes.find(row => row.id === fieldLane);
      requireValid(binding?.lane_id === lane_id, `SUMO detector does not match ${lane_id}`);
      front = stationOnRoute(lane, binding);
    }
    requireValid(sumo.projection_offset_m >= 0 && sumo.projection_offset_m < 0.5, `Unexpected SUMO projection offset on ${lane_id}`);
    return [`${handoffId}-${fieldLane}`, { lane_id, front }];
  }));
  const parsed = new Set();
  const byMinute = new Map();
  const transferred = [];
  for (const event of xml.matchAll(/<instantOut\b([^>]*?)\/>/g)) {
    const { id, time, state, vehID, speed, length } = attributes(event[1]);
    const detector = entries.get(id);
    if (!detector || state !== "enter" || Number(time) >= manifest.duration_ticks * stepSeconds) continue;
    const trip = /^v\d+$/.test(vehID) ? sorted[Number(vehID.slice(1))] : undefined;
    const arrivalSeconds = Number(time);
    const tick = Math.max(1, Math.ceil(arrivalSeconds / stepSeconds - 1e-8));
    const entrySpeed = Number(speed);
    requireValid(trip && !parsed.has(vehID) && Number.isFinite(arrivalSeconds) && arrivalSeconds >= 0 &&
      Number.isFinite(entrySpeed) && entrySpeed >= 0 && entrySpeed <= trip.desired_mps + 1e-5 &&
      Number(length) === corridorVehicleFootprint(trip.type).length_m && detector.front >= Number(length),
    `Invalid SUMO handoff trajectory for ${vehID} at ${id}`);
    parsed.add(vehID);
    const minute = Math.floor(arrivalSeconds / 60);
    byMinute.set(minute, (byMinute.get(minute) ?? 0) + 1);
    transferred.push({ ...trip, tick, start_lane_id: detector.lane_id, entry_front_s_m: detector.front,
      entry_speed_mps: Math.min(trip.desired_mps, entrySpeed) });
  }
  const { window, warmup_minutes } = report;
  const handoffWarmup = indexed ? 0 : warmup_minutes;
  const reportedMinutes = indexed ? report.handoff_series : report.series.filter(row => row.detector_id === mergeId);
  requireValid(reportedMinutes.length === window.minutes - handoffWarmup && reportedMinutes.every((row, index) =>
    row.detector_id === handoffId && row.minute_index === window.start_minute_index + handoffWarmup + index &&
    row.simulated.volume === (byMinute.get(handoffWarmup + index) ?? 0)),
  "SUMO crossing event counts disagree with its published handoff counts");
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const suffix = new Set();
  for (const { lane_id } of entries.values()) {
    let id = lane_id;
    while (id !== undefined && !suffix.has(id)) {
      suffix.add(id);
      const lane = lanes.get(id);
      requireValid(lane && lane.successors.length <= 1, `Invalid fixed downstream lane ${id}`);
      id = lane.successors[0];
    }
  }
  const retainedMerges = map.merge_zones.filter(zone => zone.approach_lane_ids.every(id => suffix.has(id)));
  requireValid(preLinked ? retainedMerges.length === 2 &&
    ["ankeng-before-3", dropId].every(target => retainedMerges.some(zone => zone.target_lane_id === target)) :
    postDrop ? retainedMerges.length === 0 :
    retainedMerges.length === 1 && retainedMerges[0].target_lane_id === dropId, "Unexpected retained merge zones in Junction");
  const screened = shortOutlet ? screenAnkengOutletClearances(map).zones.find(row => row.target_lane_id === dropId)?.screened_m : undefined;
  requireValid(!shortOutlet || Number.isFinite(screened), "Expected a screened terminal outlet clearance");
  const [terminal] = retainedMerges;
  const tunnelLanes = new Set(downstream.lanes.map(lane => lane.lane_id));
  const downstreamMap = { ...map, lanes: map.lanes.filter(lane => suffix.has(lane.id)).map(lane =>
    tunnelSpeedCap !== undefined && tunnelLanes.has(lane.id) ?
      { ...lane, speed_limit_mps: Math.min(lane.speed_limit_mps ?? Infinity, tunnelSpeedCap) } : lane),
    merge_zones: shortOutlet ? [{ ...terminal, outlet_clearance_m: screened }] : retainedMerges,
    ...(postDrop && { path_conflicts: [] }) };
  const timing = upstreamPartition ? `-${preLinked ? "pre-linked" : "pre-final"}-${linkedPolicy}` :
    postDrop ? "-post-drop" : shortOutlet ? "-short-outlet" : "";
  const entry = adaptiveEntry ? "-adaptive-entry" : "";
  const speedCap = tunnelSpeedCap === undefined ? "" : `-tunnel-cap-${tunnelSpeedCap}`;
  const bindings = upstreamPartition ? [inlet, downstream] : [downstream];
  return { bindings, handoffId, clearance: downstreamMap.merge_zones[0]?.outlet_clearance_m ?? null, scenario: { ...source,
    manifest: { ...manifest, scenario_id: `${manifest.scenario_id}-sumo-handoff${timing}${entry}${speedCap}`,
      closed_loop: { ...manifest.closed_loop, ...(adaptiveEntry && { admission: ADAPTIVE_QUEUED_ENTRY }) },
      generation: { ...manifest.generation, detector_bindings: bindings } }, map: downstreamMap,
    arrivals: transferred.toSorted((a, b) => a.tick - b.tick || a.id.localeCompare(b.id)) } };
}

try {
  const { positionals, values } = parseArgs({ allowPositionals: true,
    options: { "export-handoff": { type: "string" }, "short-outlet": { type: "boolean" },
      "post-drop": { type: "boolean" }, "adaptive-entry": { type: "boolean" }, "live-dir": { type: "string" },
      "pre-linked": { type: "boolean" }, "pre-final": { type: "boolean" },
      "linked-screen": { type: "string" }, "linked-policy": { type: "string" }, "final-staging": { type: "string" },
      "live-rolling-m": { type: "string" }, "live-stop-buffer-m": { type: "string" }, "tunnel-speed-cap-mps": { type: "string" } } });
  const { "post-drop": postDrop, "short-outlet": shortOutlet, "adaptive-entry": adaptiveEntry, "live-dir": liveDirectory } = values;
  const { "pre-linked": preLinked, "pre-final": preFinal, "linked-screen": linkedScreen,
    "linked-policy": linkedPolicy = "ready-both" } = values;
  const upstreamPartition = preLinked || preFinal;
  const finalStaging = values["final-staging"];
  requireValid(finalStaging === undefined || preFinal && linkedPolicy === "ready-final" &&
    ["fixed", "moving", "guarded", "braking-priority", "receiving-guard", "receiving-priority"].includes(finalStaging),
    "Final staging requires --pre-final --linked-policy ready-final --final-staging fixed|moving|guarded|braking-priority|receiving-guard|receiving-priority");
  const rollingM = Number(values["live-rolling-m"] ?? 0);
  const stopBufferM = Number(values["live-stop-buffer-m"] ?? 0);
  const tunnelSpeedCap = values["tunnel-speed-cap-mps"] === undefined ? undefined : Number(values["tunnel-speed-cap-mps"]);
  requireValid(positionals.length === 3 && [postDrop, shortOutlet, preLinked, preFinal].filter(Boolean).length <= 1 &&
    (liveDirectory === undefined || ((postDrop || upstreamPartition) && values["export-handoff"] === undefined)) &&
    (upstreamPartition ? linkedScreen && liveDirectory : linkedScreen === undefined && values["linked-policy"] === undefined),
  "Usage: node research/ankeng-sumo-handoff.mjs MANIFEST SUMO_REPORT EVALUATION_DIR [--short-outlet | --post-drop | (--pre-linked | --pre-final) --linked-screen SCREEN_JSON] [--live-dir NEW_DIR]");
  requireValid(Number.isFinite(rollingM) && rollingM >= 0 && (rollingM === 0 || Boolean(liveDirectory)),
    "Expected a nonnegative rolling distance with a live handoff");
  requireValid(Number.isFinite(stopBufferM) && stopBufferM >= 0 && (stopBufferM === 0 || Boolean(liveDirectory)),
    "Expected a nonnegative stop buffer with a live handoff");
  requireValid(tunnelSpeedCap === undefined || (Number.isFinite(tunnelSpeedCap) && tunnelSpeedCap > 0),
    "Expected a positive tunnel speed cap in m/s");
  const [manifestFile, sumoReportFile, data] = positionals;
  const [source, report, xml, evaluation] = await Promise.all([
    loadCorridorScenario(manifestFile), readJson(sumoReportFile),
    readFile(join(dirname(sumoReportFile), "crossings.xml"), "utf8"),
    loadFreewayVdStudy(join(data, "study.json"), join(data, "VD.xml"), data),
  ]);
  const { manifest } = source;
  const packageFile = path => readFile(join(dirname(manifestFile), path));
  const [mapBytes, demandBytes] = await Promise.all([packageFile(manifest.map), packageFile(manifest.closed_loop.demand)]);
  requireValid(report.scenario_id === manifest.scenario_id && report.step_ns === manifest.step_ns &&
    report.recording_id === evaluation.field.start_at.slice(0, 10) &&
    report.window.start_minute_index === manifest.generation.window.start_minute_index &&
    report.window.minutes === manifest.generation.window.minutes && report.window.first_label_utc === manifest.generation.window.first_label_utc &&
    report.source_map_sha256 === sha256(mapBytes) && report.source_demand_sha256 === sha256(demandBytes) &&
    report.accounting.collisions === 0 && report.accounting.teleports === 0,
  "Expected the measured source window and its exact, collision-free SUMO run");
  requireValid(report.tunnel_speed_cap_mps == null || report.tunnel_speed_cap_mps === tunnelSpeedCap,
    "A capped SUMO source requires the same Junction tunnel speed cap");
  if (postDrop || upstreamPartition) requireValid(Array.isArray(report.handoff_series) && report.crossings_sha256 === sha256(xml),
    "Expected exact crossings from the matching standalone SUMO handoff detectors");
  const screen = upstreamPartition ? await readJson(linkedScreen) : undefined;
  if (screen) requireValid(screen.map_sha256 === report.source_map_sha256, "Linked screen does not match the source map");
  const controlMap = screen && configureAnkengLinkedTrial(source.map, screen, linkedPolicy);
  const { bindings, clearance, scenario, handoffId } = buildHandoff(source, report, xml,
    { shortOutlet, postDrop, preLinked, preFinal, adaptiveEntry, tunnelSpeedCap, controlMap, linkedPolicy, stopBufferM });
  let staging, stagingZone, stagingScreenHash;
  if (finalStaging) {
    [stagingZone] = scenario.map.merge_zones;
    ({ control: staging, screenHash: stagingScreenHash } = createAnkengFinalStaging(scenario.map, stagingZone, screen.drawbar_m,
      source.arrivals, manifest.step_ns / 1e9, finalStaging));
    scenario.map = { ...scenario.map, merge_zones: [] };
    const brakingPriority = finalStaging === "braking-priority" || finalStaging === "receiving-priority";
    const receivingGuard = finalStaging === "receiving-guard" || finalStaging === "receiving-priority";
    if (brakingPriority || receivingGuard) scenario.map.path_conflicts = scenario.map.path_conflicts.map(row =>
      row.id === "ankeng-final-drop-foes" ? { ...row, ...(brakingPriority && { braking_approach_priority: true }),
        ...(receivingGuard && { receiving_approach_guard: true }) } : row);
    scenario.manifest.scenario_id += `-staging-${finalStaging}`;
  }
  if (values["export-handoff"]) await writeCorridorPackage(scenario, values["export-handoff"]);
  const detector = createSimVdObserver(scenario, bindings);
  const footprints = createCorridorFootprintAudit({ captureWitnesses: true, includeSameSection: Boolean(staging) });
  const articulated = screen ? screen.drawbar_m.map(drawbar => createGeometryAudit(source, drawbar)) : [];
  const world = new CorridorWorld();
  const admitted = new Set(), completed = new Set();
  const admissionSpeeds = new Map();
  const linkedDiagnostics = { entries_by_target: {}, pacing_steps: 0, safety_brakes: 0 };
  const observe = frame => {
    detector.step(frame.observation);
    footprints.step(frame.observation.agents);
    for (const audit of articulated) audit.step(frame.observation);
    for (const { type, agent_id, target_lane_id } of frame.events) {
      if (type === "spawn") {
        admitted.add(agent_id);
        const agent = frame.observation.agents.find(agent => agent.id === agent_id);
        if (agent) admissionSpeeds.set(agent_id, Math.hypot(...agent.velocity_mps));
      }
      if (type === "despawn") completed.add(agent_id);
      if (upstreamPartition && frame.observation.tick >= report.warmup_minutes * 60e9 / manifest.step_ns) {
        if (type === "merge_zone_enter") linkedDiagnostics.entries_by_target[target_lane_id] =
          (linkedDiagnostics.entries_by_target[target_lane_id] ?? 0) + 1;
        if (type === "zipper_pace") linkedDiagnostics.pacing_steps++;
        if (isCannotStopEvent({ type })) linkedDiagnostics.safety_brakes++;
      }
    }
  };
  let live, frame;
  if (liveDirectory) {
    live = await runAnkengLiveHandoff({ world, scenario, sourceArrivals: source.arrivals, report,
      sumoDirectory: dirname(sumoReportFile), directory: liveDirectory, observe, rollingM, stopBufferM, handoffId,
      ...(staging && { speedCaps: previous => staging.actions(previous.agents, previous.tick) }) });
    frame = live.frame;
  } else {
    observe({ observation: world.reset(scenario), events: [] });
    do {
      frame = world.step();
      observe(frame);
    } while (!frame.done);
  }
  const requests = live?.offered ?? scenario.arrivals;
  const pending = Object.values(frame.observation.pending).reduce((a, b) => a + b, 0);
  const active = frame.observation.agents.length;
  requireValid(admitted.size === active + completed.size && requests.length === admitted.size + pending,
    "Boundary handoff does not conserve transferred vehicle IDs");
  const tunnelSpeeds = new Map(detector.passages({ includeSpeed: true }).filter(row => row.detector_id === tunnelId)
    .map(row => [row.agent_id, row.speed_mps]));
  const detected = new Set(tunnelSpeeds.keys());
  const pairedSpeeds = requests.flatMap(({ id, entry_speed_mps }) =>
    Number.isFinite(tunnelSpeeds.get(id)) && admissionSpeeds.has(id) ?
      [{ requested: entry_speed_mps, admitted: admissionSpeeds.get(id), tunnel: tunnelSpeeds.get(id) }] : []);
  const speedStages = { vehicles: pairedSpeeds.length,
    mean_mps: Object.fromEntries(["requested", "admitted", "tunnel"].map(key => [key,
      pairedSpeeds.length ? pairedSpeeds.reduce((sum, row) => sum + row[key], 0) / pairedSpeeds.length : null])) };
  const byLane = Object.fromEntries([...Map.groupBy(requests, row => row.start_lane_id)].map(([id, rows]) => {
    const entered = rows.filter(row => admitted.has(row.id)).length;
    return [id, { ...(live && { offered: rows.length }), transferred: live ? entered : rows.length,
      admitted: entered, pending: rows.length - entered,
      observed_tunnel: rows.filter(row => detected.has(row.id)).length }];
  }));
  const observedBins = detector.result().slice(report.warmup_minutes);
  const stationMinutes = Object.fromEntries(bindings.map(({ id }) => {
    const sumoMinutes = report.series.filter(row => row.detector_id === id);
    return [id, observedBins.map((bin, i) => {
      const { minute_index, label_utc, simulated } = sumoMinutes[i];
      const observed = evaluation.field.bins[minute_index];
      requireValid(minute_index === report.window.start_minute_index + bin.minute_index &&
        Date.parse(label_utc) === Date.parse(observed.label_utc), "SUMO and Junction score clocks differ");
      return { minute_index, label_utc, field: station(observed.detectors.find(row => row.id === id)?.lanes),
        sumo: simulated, handoff: station(bin.detectors.find(row => row.id === id)?.lanes) };
    })];
  }));
  const minutes = stationMinutes[tunnelId];
  console.log(JSON.stringify({ study: live ? "ankeng-sumo-junction-handoff-live" : "ankeng-sumo-junction-handoff-replay",
    scenario_id: live?.scenarioId ?? scenario.manifest.scenario_id,
    window: report.window, warmup_minutes: report.warmup_minutes, source_sumo_scenario_id: report.scenario_id, sumo_version: report.sumo_version, crossing_xml_sha256: sha256(xml),
    source_map_sha256: report.source_map_sha256, source_demand_sha256: report.source_demand_sha256,
    handoff_location: handoffId, clearance_m: clearance,
    ...(upstreamPartition && { linked_policy: linkedPolicy, passage_count_scope: tunnelId, retained_merge_zones: scenario.map.merge_zones,
      linked_diagnostics: linkedDiagnostics, articulated_audits: articulated.map(audit => audit.result()), station_minutes: stationMinutes }),
    ...(staging && { final_staging: { mode: finalStaging, zone: stagingZone, screen_sha256: stagingScreenHash,
      ...staging.result(frame.observation.tick) } }),
    admission: scenario.manifest.closed_loop.admission ?? null, tunnel_speed_cap_mps: tunnelSpeedCap ?? null,
    source_sumo_tunnel_speed_cap_mps: report.tunnel_speed_cap_mps ?? null,
    by_lane: byLane, paired_speed_stages: speedStages,
    ...(live && { live_handoff: live.audit }),
    accounting: { original_requests: source.arrivals.length, transferred: live?.audit.transferred ?? requests.length, admitted: admitted.size,
      pending, active, completed: completed.size, observed_tunnel: detected.size },
    corridor_footprints: footprints.result(),
    downstream_scores: commonScores({ sumo: minutes.map(({ sumo: simulated, ...row }) => ({ ...row, simulated })),
      handoff: minutes.map(({ handoff: simulated, ...row }) => ({ ...row, simulated })) }), minutes }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
