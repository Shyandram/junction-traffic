import { createHash } from "node:crypto";
import { basename } from "node:path";

import { createApproachBrakingAudit } from "./amit-braking.mjs";
import { buildAmitThroughGeometry, validateAmitThroughMovement } from "./amit-corridor-geometry.mjs";
import { summarizeAmitPhaseDiagnostics } from "./amit-cross-site-metrics.mjs";
import { amitSourceDischargeBody, createAmitDischargeObserver } from "./amit-discharge-observer.mjs";
import { compareAmitPassages, summarizeAmitPassages, summarizeAmitRequestedPassages } from "./amit-holdout.mjs";
import { amitImageLineM, compileAmitLaneBoundary, createAmitLaneBoundaryObserver } from "./amit-lane-boundary.mjs";
import { addAmitDividerCrossings, buildAmitParallelThroughGeometry } from "./amit-parallel-geometry.mjs";
import { createAmitQueueAudit } from "./amit-queue-audit.mjs";
import { compareAmitCommonRedWindows, compareAmitRedExposurePairs } from "./amit-red-exposure-pairs.mjs";
import { createAmitRedExposureObserver } from "./amit-red-exposure.mjs";
import { amitRightTurnExit, buildAmitSharedRightTurn, createAmitTurnSpeedObserver } from "./amit-shared-right-turn.mjs";
import { compareAmitSignalAcceptance, measureAmitSignalDischarge } from "./amit-signal-acceptance.mjs";
import { createAmitSignalMotionAudit } from "./amit-signal-motion.mjs";
import { createAmitSpeedSampler, fitAmitSpeedPolicy, predictAmitSpeedChange, scoreAmitSpeedPolicy } from "./amit-speed-policy.mjs";
import { createAmitYellowOnsetObserver } from "./amit-yellow-onset.mjs";
import { loadAmitReplay } from "./amit-replay.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { COMPACT_KEEP_CLEAR_COMMITMENT, KEEP_CLEAR_COMMITMENT } from "./corridor-lane-change.mjs";
import { LEADER_BRAKING } from "./corridor-leader-braking.mjs";
import { ADAPTIVE_QUEUED_ENTRY, corridorVehicleBraking, CorridorWorld } from "./corridor-world.mjs";
import { createDirectedLineObserver } from "./directed-line-observer.mjs";
import { ReplayWorld } from "./replay.mjs";
import { isId, isRecord, requireValid } from "./road-map.mjs";
import { intervalAt } from "./signal-timeline.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const types = ["car", "motorcycle"];
const INSERTION_LINE_ID = "insertion";
const candidateProfiles = [7, 10, 13].flatMap(car => [8, 11, 14].map(motorcycle => ({ car, motorcycle })));
const baseline = { car: 10, motorcycle: 11 };
const phaseStates = new Set(["green", "yellow", "red"]);

function linesFor(observation) {
  return [
    { ...observation.upstream, id: "entry", signal_group_id: observation.signal_group_id },
    { ...observation.stop, id: "stop", signal_group_id: observation.signal_group_id },
    { ...observation.exit_line, id: "exit" },
  ];
}

function summarizeStops(records, signalIntervals, stepNs) {
  const stops = records.filter(record => record.line_id === "stop");
  const by_phase = { green: 0, yellow: 0, red: 0, unknown: 0 };
  const headways = [];
  let previous;
  let phase = 0;
  for (const stop of stops) {
    by_phase[phaseStates.has(stop.signal_state) ? stop.signal_state : "unknown"]++;
    while (signalIntervals[phase]?.until_tick * stepNs <= stop.time_ns) phase++;
    const active = signalIntervals[phase];
    const sameGreen = stop.signal_state === "green" && active?.state === "green" &&
      active.tick * stepNs <= stop.time_ns && previous?.phase === phase;
    if (sameGreen) headways.push((stop.time_ns - previous.time_ns) / 1e9);
    previous = stop.signal_state === "green" ? { phase, time_ns: stop.time_ns } : undefined;
  }
  headways.sort((a, b) => a - b);
  const middle = (headways.length - 1) / 2;
  return { by_phase, consecutive_same_green_pairs: headways.length,
    headway_p50_s: headways.length ? (headways[Math.floor(middle)] + headways[Math.ceil(middle)]) / 2 : null };
}

async function prepareClip(prefix, release, movement, { dischargeBreaks, dividerSurvey, brakingAudit = false,
  upstreamGate = dividerSurvey, yellowCommitment, sharedRightExit, speedSamples = false, redExposureBehavior, queueAudit = false,
  captureGreenWindows = false, signalAudit = false, lineFraction = false, insertionOffsetM, start } = {}) {
  const source = await loadAmitReplay(prefix, { release });
  const upstreamLineM = upstreamGate?.upstream_gate_px === undefined ? undefined :
    amitImageLineM(upstreamGate.upstream_gate_px, upstreamGate.meters_per_pixel);
  const { map, observation } = buildAmitThroughGeometry(source.map, { ...movement, upstreamLineM,
    ...(insertionOffsetM === undefined ? {} : { insertionOffsetM }) });
  const { step_ns, duration_ticks: fullDuration } = source.manifest;
  const selectedSignal = source.signalIntervals.filter(interval => interval.signal_group_id === observation.signal_group_id);
  const known = selectedSignal.filter(interval => phaseStates.has(interval.state));
  requireValid(known.some(interval => interval.state === "green"), `No known green through phase for ${prefix}`);
  const duration_ticks = Math.min(fullDuration, Math.max(...known.map(interval => interval.until_tick)) - 1);
  requireValid(duration_ticks > 0, `No usable through-phase window for ${prefix}`);
  const lines = linesFor(observation);
  const signalIntervals = selectedSignal.filter(interval => interval.tick <= duration_ticks).map(interval =>
    ({ ...interval, until_tick: Math.min(interval.until_tick, duration_ticks + 1) }));
  const include = agent => types.includes(agent.type) && agent.source_entry_label === observation.entry_label &&
    agent.source_exit_label === observation.exit_label;
  const front = agent => [agent.source_front_xy_m[0], -agent.source_front_xy_m[1]];
  let turnSource;
  if (sharedRightExit !== undefined) {
    const signalGroupId = `${observation.approach}R`;
    const stopOrigin = observation.stop.line_m[0];
    const exitLine = amitRightTurnExit(source.map, sharedRightExit, stopOrigin);
    const turnLines = [{ ...lines[0], signal_group_id: signalGroupId }, { ...lines[1], signal_group_id: signalGroupId },
      { ...exitLine, id: "exit" }];
    const signals = source.signalIntervals.filter(row => row.signal_group_id === signalGroupId && row.tick <= duration_ticks)
      .map(row => ({ ...row, until_tick: Math.min(row.until_tick, duration_ticks + 1) }));
    requireValid(signals.some(row => row.state === "green"), `No known green right turn phase for ${prefix}`);
    const includeTurn = agent => types.includes(agent.type) && agent.source_entry_label === observation.entry_label && agent.source_exit_label === `${sharedRightExit}O`;
    const turnDetector = createDirectedLineObserver(turnLines, { captureLineFraction: true, front, identity: agent => agent.source_track_id, include: includeTurn });
    turnSource = { lines: turnLines, detector: turnDetector, signals, exit: sharedRightExit,
      speeds: createAmitTurnSpeedObserver(includeTurn, { front, stop: turnLines[1], exit: turnLines[2] }) };
  }
  const eligibility = redExposureBehavior === undefined ? undefined : {
    min_red_s: redExposureBehavior.min_red_s, clear_s: redExposureBehavior.clear_s, approach_m: redExposureBehavior.approach_m, step_ns,
  };
  const redExposure = createAmitRedExposureObserver(observation, signalIntervals, { include, front, body: amitSourceDischargeBody, eligibility });
  const yellowOnset = yellowCommitment !== undefined && createAmitYellowOnsetObserver(observation, signalIntervals, step_ns,
    yellowCommitment, { include, front, braking: corridorVehicleBraking });
  const dischargeSettings = dischargeBreaks === undefined ? undefined :
    { stop: observation.stop, signalIntervals, stepNs: step_ns, stopBreaks: dischargeBreaks, captureGreenWindows };
  const discharge = dischargeSettings && createAmitDischargeObserver({ ...dischargeSettings, include, body: amitSourceDischargeBody });
  const divider = dividerSurvey === undefined ? undefined : compileAmitLaneBoundary(dividerSurvey, observation.upstream);
  const boundarySettings = { stepNs: step_ns, include, body: amitSourceDischargeBody, signalGroupId: observation.signal_group_id };
  const fullBoundary = divider && createAmitLaneBoundaryObserver(divider.line_m, boundarySettings);
  const sharedBoundary = divider && createAmitLaneBoundaryObserver(divider.shared_line_m, { ...boundarySettings, captureContext: true });
  // G15 I3 (plan Task 10): the field detector also watches the insertion line. Its records are split off below, so every
  // scoring set (entries, cohort, field, discharge, queue, motion) is the same as without it.
  // The insertion line is unbounded: plan R18 defines the inserted set by first-seen distance to the stop line (the probe's
  // perpendicular distance, parity/probes.mjs firstSeenUpstream), so a track crossing L beside the translated stop-line
  // segment is inserted too (at A02 the approach runs about 6° off the stop-line normal, so at 54 m the segment slides
  // sideways off the tracks; Task 10 ruling).
  const detectorLines = observation.insertion ? [...lines, { ...observation.insertion, id: INSERTION_LINE_ID, bounded: false }] : lines;
  const detector = createDirectedLineObserver(detectorLines, {
    captureLineFraction: dischargeSettings !== undefined || lineFraction,
    include,
    identity: agent => agent.source_track_id,
    front,
  });
  const replay = new ReplayWorld();
  try {
    const initial = await replay.reset(source);
    detector.observe(initial);
    turnSource?.detector.observe(initial);
    turnSource?.speeds.observe(initial);
    redExposure.observe(initial);
    if (yellowOnset) yellowOnset.observe(initial);
    discharge?.observe(initial);
    fullBoundary?.observe(initial);
    sharedBoundary?.observe(initial);
    for (let tick = 1; tick <= duration_ticks; tick++) {
      const step = await replay.step();
      detector.observe(step.observation);
      turnSource?.detector.observe(step.observation);
      turnSource?.speeds.observe(step.observation);
      redExposure.observe(step.observation);
      if (yellowOnset) yellowOnset.observe(step.observation);
      discharge?.observe(step.observation);
      fullBoundary?.observe(step.observation);
      sharedBoundary?.observe(step.observation);
    }
  } finally {
    await replay.close();
  }
  const detected = detector.result();
  const records = detected.filter(record => record.line_id !== INSERTION_LINE_ID);
  const insertionEntries = observation.insertion ? detected.filter(record => record.line_id === INSERTION_LINE_ID) : undefined;
  const entries = records.filter(record => record.line_id === "entry");
  const entryByAgent = new Map(entries.map(entry => [entry.agent_id, entry.time_ns]));
  // A later track fragment cannot establish a trip with the earlier segment.
  const cohort = records.filter(record => entryByAgent.get(record.agent_id) <= record.time_ns);
  const field = summarizeAmitPassages(cohort, step_ns, duration_ticks);
  const all = summarizeAmitPassages(records, step_ns, duration_ticks);
  const includeCohort = agent => include(agent) && entryByAgent.has(agent.id);
  const braking = brakingAudit ? createApproachBrakingAudit(observation, step_ns, signalIntervals, includeCohort) : undefined;
  const speedSampler = speedSamples ? createAmitSpeedSampler(observation, step_ns, { includeActor: includeCohort }) : undefined;
  const queue = queueAudit && createAmitQueueAudit(observation, step_ns, signalIntervals, { body: amitSourceDischargeBody,
    include: (agent, timeNs) => include(agent) && entryByAgent.get(agent.id) <= timeNs });
  const motion = signalAudit && createAmitSignalMotionAudit(observation, signalIntervals, step_ns, {
    front, include: (agent, timeNs) => include(agent) && entryByAgent.get(agent.id) <= timeNs,
    // Start rows (G15 Task 15 fix round 1) admit queued vehicles out to L, beyond the 12 m entry: through tracks that cross the
    // entry line at some time (the cohort's trips), not only those that crossed it before pregreen.
    ...(start && { start: { ...start, include: agent => include(agent) && entryByAgent.has(agent.id) } }),
  });
  const coverage = signalAudit ? [] : undefined;
  // I3: through tracks present in the first frame that holds any agent (parity/probes.mjs firstSeenUpstream). Their first
  // observation is not an appearance, so they are censored from L and keep the 12 m entry (field-probes.json visibility.basis).
  const firstFrameIds = observation.insertion ? new Set() : undefined;
  let firstFrameSeen = false;
  let previousObservedTick = -1;
  if (braking || speedSampler || queue || coverage || firstFrameIds) {
    for await (const frame of source.frames()) {
      if (frame.tick > duration_ticks) break;
      if (firstFrameIds && !firstFrameSeen && frame.agents.length) {
        firstFrameSeen = true;
        for (const agent of frame.agents) if (agent.valid === true && include(agent)) firstFrameIds.add(agent.id);
      }
      if (coverage) {
        const observed = frame.agents.length > 0;
        if (observed && frame.tick === previousObservedTick + 1 && previousObservedTick > 0) {
          const start_ns = previousObservedTick * step_ns;
          const end_ns = frame.tick * step_ns;
          if (coverage.at(-1)?.end_ns === start_ns) coverage.at(-1).end_ns = end_ns;
          else coverage.push({ start_ns, end_ns });
        }
        previousObservedTick = observed ? frame.tick : -1;
      }
      // The AMIT reader inserts empty frames where the entire source frame is missing.
      braking?.step({ ...frame, frameObserved: frame.tick === 0 || frame.agents.length > 0 });
      speedSampler?.step(frame.tick, frame.agents, intervalAt(signalIntervals, frame.tick)?.state);
      if (queue) queue.observe({ ...frame, frameObserved: frame.agents.length > 0 });
      if (motion) motion.observe({ ...frame, frameObserved: frame.agents.length > 0 });
    }
  }
  return {
    id: source.manifest.source.recording_id, source: source.manifest.source, siteId: source.manifest.site_id,
    map, lines, observation, entries, field, all, cohort, step_ns, duration_ticks,
    ...(insertionEntries && { insertionEntries, insertionCensoredIds: [...firstFrameIds].sort() }),
    ...(turnSource && { turnSource: { lines: turnSource.lines, signals: turnSource.signals,
      exit: turnSource.exit, records: turnSource.detector.result(), speeds: turnSource.speeds } }),
    fieldRedExposure: redExposure.result(id => entryByAgent.has(id)),
    ...(eligibility && { redEligibility: eligibility, fieldRedExposureSamples: redExposure.samples(id => entryByAgent.has(id)) }),
    ...(yellowOnset && { fieldYellowOnset: yellowOnset.result(cohort) }),
    ...(braking && { fieldBrakingAudit: braking.result() }),
    ...(queue && { fieldQueue: queue.result() }),
    ...(coverage && { fieldSignalDischarge: measureAmitSignalDischarge(cohort, signalIntervals, step_ns, coverage),
      fieldSignalMotion: motion.result(cohort) }),
    ...(speedSampler && { speedSamples: speedSampler.result(), speedHorizonS: speedSampler.horizon_s }),
    ...(dischargeSettings ? { sourceMap: source.map, dischargeSettings, fieldDischarge: discharge.result(cohort) } : {}),
    ...(divider && { divider, upstreamLineM, fieldFullBoundary: fullBoundary.result(),
      fieldSharedBoundary: sharedBoundary.result(id => entryByAgent.has(id)) }),
    field_stops: summarizeStops(cohort, selectedSignal, step_ns),
    omitted_unknown_terminal_ticks: fullDuration - duration_ticks, signalIntervals,
  };
}

function scenarioFor(clip, speeds, fittedOn, allowConcurrentFollowers, parallel, queueStartResponse) {
  const { id, source, siteId, map, observation, step_ns, duration_ticks, entries, signalIntervals } = clip;
  const scenarioMap = parallel?.map ?? map;
  const rightTurn = parallel?.rightTurn;
  const arrivals = entries.map(({ agent_id, type, time_ns, speed_mps }) => {
    const channel = parallel?.assignments.get(agent_id);
    return { id: agent_id, type, tick: Math.max(1, Math.ceil(time_ns / step_ns)),
      start_lane_id: channel?.approach_lane_id ?? "approach", end_lane_id: channel?.departure_lane_id ?? "departure",
      ...(type === "motorcycle" && parallel?.motorcycleDestination && { destination_group_id: parallel.motorcycleDestination }),
      desired_mps: speeds[type], entry_speed_mps: Math.min(speed_mps ?? 0, speeds[type]),
      entry_front_s_m: channel?.entry_front_s_m ?? observation.entry_front_s_m };
  });
  if (rightTurn) arrivals.push(...rightTurn.arrivals);
  return {
    manifest: {
      schema_version: "0.1", scenario_id: parallel ? `amit-parallel-through-${id}${parallel.suffix ?? ""}${queueStartResponse ? "-response" : ""}` : `amit-through-${id}`,
      site_id: siteId, coordinate_frame: map.coordinate_frame,
      step_ns, duration_ticks, source: { ...source, derived: parallel ? "parallel-through-boundary-demand-v1" : "single-through-boundary-demand-v1" },
      closed_loop: { model: "lane-following-v1", ...(queueStartResponse ? { queue_start_response: queueStartResponse } : {}),
        study: { fitted_on: fittedOn, desired_mps: speeds, monitoring: observation,
        ...(parallel ? { bands: parallel.bands } : {}) } },
    },
    map: { ...scenarioMap, movements: scenarioMap.movements.map(movement => ({ ...movement,
      allow_concurrent_followers: movement.id !== rightTurn?.movementId && allowConcurrentFollowers })) },
    arrivals, signalIntervals: rightTurn ? [...signalIntervals, ...clip.turnSource.signals] : signalIntervals,
  };
}

function simulate(clip, speeds, trainedOn, allowConcurrentFollowers = true, parallel, queueStartResponse,
  { auditBraking = false, auditAdmission = false, following, leaderHeadwayS, admission, redEntryBehavior, yellowCommitment,
    speedPolicy, captureActions = false, signalSetback } = {}) {
  const scenario = scenarioFor(clip, speeds, trainedOn, allowConcurrentFollowers, parallel, queueStartResponse);
  if (speedPolicy !== undefined) Object.assign(scenario.manifest.closed_loop,
    { external_flow: true, boundary_exchange: "synchronous-v1" });
  if (following !== undefined) scenario.manifest.closed_loop.following = following;
  if (leaderHeadwayS !== undefined) scenario.manifest.closed_loop.leader_headway_s = leaderHeadwayS;
  if (admission !== undefined) scenario.manifest.closed_loop.admission = admission;
  if (signalSetback !== undefined) scenario.manifest.closed_loop.signal_stop_setback_m = signalSetback;
  if (redEntryBehavior !== undefined) scenario.manifest.closed_loop.red_entry_behavior = redEntryBehavior;
  if (yellowCommitment !== undefined) scenario.manifest.closed_loop.yellow_commitment = yellowCommitment;
  const world = new CorridorWorld();
  const turn = parallel?.rightTurn;
  const policySampler = speedPolicy && createAmitSpeedSampler(clip.observation, clip.step_ns, { collect: false });
  const policyActions = captureActions ? [] : undefined;
  const policyRequests = speedPolicy && { car: 0, motorcycle: 0 };
  function predict({ observation, vehicles }) {
    const pairs = policySampler.step(observation.tick, observation.agents, observation.signals[clip.observation.signal_group_id]?.state);
    const caps = [];
    for (const { agent_id, next_movement_id } of vehicles) {
      const sample = pairs.get(agent_id);
      if (!sample || next_movement_id !== "through") continue;
      const delta = predictAmitSpeedChange(speedPolicy, sample);
      if (delta === null || delta >= -0.15) continue;
      policyRequests[sample.type]++;
      caps.push({ agent_id, max_speed_mps: Math.max(0, sample.speed_mps + delta * clip.step_ns / (policySampler.horizon_s * 1e9)) });
    }
    return caps;
  }
  const turnIds = turn && new Set(turn.arrivals.map(row => row.id));
  const detector = createDirectedLineObserver(clip.lines, { captureLineFraction: clip.sourceMap !== undefined,
    ...(turnIds && { include: agent => !turnIds.has(agent.id) }) });
  const turnDetector = turnIds?.size && createDirectedLineObserver(clip.turnSource.lines, { captureLineFraction: true, include: agent => turnIds.has(agent.id) });
  const turnSpeeds = turnDetector && createAmitTurnSpeedObserver(agent => turnIds.has(agent.id),
    { stop: clip.turnSource.lines[1], exit: clip.turnSource.lines[2] });
  const redExposure = createAmitRedExposureObserver(clip.observation, clip.signalIntervals,
    { ...(turnIds && { include: agent => !turnIds.has(agent.id) }), eligibility: clip.redEligibility });
  const yellowOnset = yellowCommitment !== undefined && createAmitYellowOnsetObserver(clip.observation, clip.signalIntervals, clip.step_ns,
    yellowCommitment, { braking: corridorVehicleBraking });
  const yellowSpawnTicks = yellowOnset && new Map();
  const yellowCorePassages = yellowOnset && new Map();
  const yellowBoundaryPassages = yellowCommitment?.evaluate_on_entry && [];
  const trackLaneChanges = Boolean(scenario.map.lane_change_zones?.length);
  const footprints = (clip.sourceMap || auditBraking || redEntryBehavior !== undefined || yellowCommitment !== undefined) ?
    createCorridorFootprintAudit({ includeMovements: true, captureWitnesses: Boolean(clip.sourceMap), trackLaneChanges }) : undefined;
  const discharge = clip.dischargeSettings && createAmitDischargeObserver({ ...clip.dischargeSettings,
    ...(turnIds && { include: agent => !turnIds.has(agent.id) }) });
  const queue = clip.fieldQueue && createAmitQueueAudit(clip.observation, clip.step_ns, clip.signalIntervals, { trackPending: true });
  const motion = clip.fieldSignalMotion && createAmitSignalMotionAudit(clip.observation, clip.signalIntervals, clip.step_ns);
  const boundary = clip.divider && createAmitLaneBoundaryObserver(clip.divider.shared_line_m,
    { stepNs: clip.step_ns, signalGroupId: clip.observation.signal_group_id, captureContext: true });
  const braking = auditBraking && createApproachBrakingAudit(clip.observation, clip.step_ns, clip.signalIntervals);
  const entryRequests = (auditBraking || auditAdmission) && new Map(scenario.arrivals.map(row => [row.id, row]));
  const entryByType = entryRequests && Object.fromEntries(types.map(type => [type, {
    spawned: 0, delayed_spawns: 0, delayed_requested_positive_speed: 0, delayed_admitted_positive_speed: 0,
    delayed_total_seconds: 0, on_time_speed_below_request: 0,
  }]));
  let delayed_spawns = 0;
  let route_completed = 0;
  let safety_brakes = 0;
  let queueStartEvents = 0;
  let redEntryEvents = 0;
  const yellowPasses = { yellow: 0, red: 0 };
  const laneChanges = trackLaneChanges ? { starts: 0, completions: 0, blocks_by_reason: {} } : undefined;
  let result;
  const initial = world.reset(scenario);
  detector.observe(initial);
  if (turnDetector) turnDetector.observe(initial);
  if (turnSpeeds) turnSpeeds.observe(initial);
  redExposure.observe(initial);
  if (yellowOnset) yellowOnset.observe(initial);
  discharge?.observe(initial);
  queue?.observe(initial);
  motion?.observe(initial);
  boundary?.observe(initial);
  if (braking) braking.step(initial);
  do {
    const sync = speedPolicy !== undefined && { target_tick: (result?.observation.tick ?? 0) + 1 };
    if (speedPolicy) {
      const applied = world.stepWithSpeedPolicy(sync, predict);
      result = applied.frame;
      policyActions?.push(applied.actions);
    } else result = world.step(sync || undefined);
    detector.observe(result.observation);
    if (turnDetector) turnDetector.observe(result.observation);
    if (turnSpeeds) turnSpeeds.observe(result.observation);
    redExposure.observe(result.observation);
    if (yellowOnset) yellowOnset.observe(result.observation);
    discharge?.observe(result.observation);
    queue?.observe(result.observation);
    motion?.observe(result.observation);
    boundary?.observe(result.observation);
    if (braking) braking.step(result.observation);
    const finishing = trackLaneChanges && new Set(result.events.filter(event => event.type === "lane_change_end").map(event => event.agent_id));
    footprints?.step(result.observation.agents, finishing);
    for (const event of result.events) {
      if (event.type === "spawn") {
        if (yellowSpawnTicks) yellowSpawnTicks.set(event.agent_id, event.tick);
        const delay = event.tick - event.request_tick;
        if (delay > 0) delayed_spawns++;
        if (entryRequests) {
          const request = entryRequests.get(event.agent_id);
          const actor = result.observation.agents.find(row => row.id === event.agent_id);
          const speed = Math.hypot(...actor.velocity_mps);
          const stats = entryByType[request.type];
          stats.spawned++;
          if (delay > 0) {
            stats.delayed_spawns++;
            stats.delayed_total_seconds += delay * clip.step_ns / 1e9;
            if (request.entry_speed_mps > 0) stats.delayed_requested_positive_speed++;
            if (speed > 1e-8) stats.delayed_admitted_positive_speed++;
          } else if (speed < request.entry_speed_mps - 1e-8) stats.on_time_speed_below_request++;
        }
      }
      if (event.type === "despawn") route_completed++;
      if (isCannotStopEvent(event)) safety_brakes++;
      if (event.type === "queue_start_wait") queueStartEvents++;
      if (event.type === "vehicle_signal_violation" && event.red_entry_source === "behavior") redEntryEvents++;
      if (event.type === "signal_pass" && event.entry_source === "yellow_commitment") yellowPasses[event.signal_state]++;
      if (yellowBoundaryPassages && event.type === "signal_pass" && event.yellow_decision_origin === "boundary_entry") {
        yellowBoundaryPassages.push({ agent_id: event.agent_id, tick: event.tick, signal_state: event.signal_state });
      }
      if (yellowCorePassages && event.type === "signal_pass") {
        yellowCorePassages.set(event.agent_id, { tick: event.tick, signal_state: event.signal_state ?? null, entry_source: event.entry_source ?? null });
      }
      if (laneChanges) {
        if (event.type === "lane_change_start") laneChanges.starts++;
        else if (event.type === "lane_change_end") laneChanges.completions++;
        else if (event.type === "lane_change_blocked") {
          laneChanges.blocks_by_reason[event.reason] = (laneChanges.blocks_by_reason[event.reason] ?? 0) + 1;
        }
      }
    }
  } while (!result.done);
  const records = detector.result();
  const turnRecords = turnDetector && turnDetector.result();
  const simulation = summarizeAmitPassages(records, clip.step_ns, clip.duration_ticks);
  const comparison = compareAmitPassages(clip.field, simulation);
  return {
    scenario, simulation, comparison, records, stops: summarizeStops(records, clip.signalIntervals, clip.step_ns),
    ...(turnRecords && { turnSimulation: summarizeAmitPassages(turnRecords, clip.step_ns, clip.duration_ticks), turnSpeeds: turnSpeeds.result(turnRecords) }),
    redExposure: redExposure.result(),
    ...(clip.fieldRedExposureSamples && { redExposureSamples: redExposure.samples() }),
    ...(yellowOnset && { yellowOnset: yellowOnset.result(records),
      yellowOnsetPairs: yellowOnset.pairFieldCandidates(clip.fieldYellowOnset.events, records, scenario.arrivals, yellowSpawnTicks, yellowCorePassages) }),
    footprints: footprints?.result(), discharge: discharge?.result(records),
    ...(queue && { queue: queue.result() }),
    ...(clip.fieldSignalDischarge && { signalDischarge: measureAmitSignalDischarge(records, clip.signalIntervals, clip.step_ns,
      [{ start_ns: 0, end_ns: clip.duration_ticks * clip.step_ns }]), signalMotion: motion.result(records) }),
    sharedBoundary: boundary?.result(),
    ...(braking && { braking: braking.result() }),
    ...(policyActions && { policyActions }),
    ...(entryByType && { admission: { by_type: entryByType } }),
    diagnostics: { delayed_spawns, route_completed, safety_brakes, pending_at_end: result.observation.pending,
      ...(policyRequests && { policy_brake_requests: policyRequests }),
      ...(queueStartResponse ? { queue_start_events: queueStartEvents } : {}),
      ...(redEntryBehavior !== undefined && { red_entry_events: redEntryEvents }),
      ...(yellowCommitment !== undefined && { yellow_commitment_passes: yellowPasses }),
      ...(yellowBoundaryPassages && { yellow_boundary_passages: yellowBoundaryPassages }),
      ...(laneChanges && { lane_changes: laneChanges }),
      source_speeds_above_cruise: clip.entries.filter(entry => entry.speed_mps > speeds[entry.type]).length },
  };
}

function describeRedExposurePairs(clip, compliant, candidate) {
  const compare = result => compareAmitRedExposurePairs(clip.entries, clip.fieldRedExposureSamples, result.redExposureSamples);
  const reference = compare(compliant);
  const trial = compare(candidate);
  const { step_ns, ...eligibility } = clip.redEligibility;
  return { step_ns, eligibility, compliant: reference, candidate: trial, common_window: compareAmitCommonRedWindows(reference, trial) };
}

function describeYellowAdmission(reference, adaptive, describe) {
  requireValid(JSON.stringify(reference.scenario.arrivals) === JSON.stringify(adaptive.scenario.arrivals),
    "Adaptive yellow entry changed AMIT lane requests");
  return { identical_routed_requests: true, admission_model: ADAPTIVE_QUEUED_ENTRY,
    reference_admission: reference.admission, adaptive: { ...describe(adaptive), admission: adaptive.admission } };
}

function describeClip(clip, result, baselineScore, baselineWithFollowersScore, withPhaseDiagnostics) {
  const { id, all, field, observation, omitted_unknown_terminal_ticks } = clip;
  const description = {
    recording_id: id, geometry: observation, omitted_unknown_terminal_ticks,
    boundary_demand: Object.fromEntries(types.map(type => [type, field.by_type[type].counts.entry])),
    field_all_eligible_passages: Object.fromEntries(types.map(type => [type, all.by_type[type].counts])),
    stop_observations: { field: clip.field_stops, simulation: result.stops },
    red_exposure: { field: clip.fieldRedExposure, simulation: result.redExposure },
    ...(clip.fieldYellowOnset && { field_yellow_onset: clip.fieldYellowOnset }),
    field, simulation: result.simulation, comparison: result.comparison, baseline_score: baselineScore,
    baseline_with_followers_score: baselineWithFollowersScore,
    simulation_diagnostics: result.diagnostics,
  };
  if (withPhaseDiagnostics) {
    const fieldEntryPhases = new Map(clip.entries.map(entry => [entry.agent_id, entry.signal_state]));
    description.site_id = clip.siteId;
    description.phase_diagnostics = {
      arrival_phase_source: "observed_upstream_passage",
      field: summarizeAmitPhaseDiagnostics(clip.cohort, clip.signalIntervals, clip.step_ns),
      simulation: summarizeAmitPhaseDiagnostics(result.records, clip.signalIntervals, clip.step_ns, fieldEntryPhases),
    };
  }
  return description;
}

export function downstreamFraction(record, line) {
  const [[x0, y0], [x1, y1]] = line.line_m;
  const [dx, dy] = line.direction_xy;
  return dx * (y1 - y0) - dy * (x1 - x0) < 0 ? record.line_fraction : 1 - record.line_fraction;
}

function bandIndex(fraction, breaks) {
  if (fraction < breaks[0] || fraction > breaks.at(-1)) return -1;
  const index = breaks.findIndex(boundary => fraction < boundary) - 1;
  return index < 0 ? breaks.length - 2 : index;
}

function parallelRouting(clip, movement, bands) {
  const { map, channels } = buildAmitParallelThroughGeometry(clip.sourceMap, { ...movement, upstreamLineM: clip.upstreamLineM }, bands);
  const assignments = new Map();
  const outside_entry_by_type = { car: 0, motorcycle: 0 };
  const class_reassignments_by_type = { car: 0, motorcycle: 0 };
  const assigned_by_channel = Object.fromEntries(channels.map(channel => [channel.id, { car: 0, motorcycle: 0 }]));
  for (const entry of clip.entries) {
    const fraction = downstreamFraction(entry, clip.observation.upstream);
    const observedIndex = bandIndex(fraction, bands.entryBreaks);
    if (observedIndex < 0) outside_entry_by_type[entry.type]++;
    const allowed = channels.filter(channel => channel.allowed_types.includes(entry.type));
    requireValid(allowed.length > 0, `No parallel through channel fits ${entry.type} in ${clip.id}`);
    const distance = ({ entry_fraction: [lo, hi] }) => Math.max(0, lo - fraction, fraction - hi);
    const matching = channels[observedIndex];
    const channel = matching?.allowed_types.includes(entry.type) ? matching :
      allowed.reduce((nearest, option) => distance(option) < distance(nearest) ? option : nearest);
    if (matching && matching !== channel) class_reassignments_by_type[entry.type]++;
    assignments.set(entry.agent_id, channel);
    assigned_by_channel[channel.id][entry.type]++;
  }
  return { map, bands, channels, assignments, outside_entry_by_type, class_reassignments_by_type, assigned_by_channel };
}

function splitOuterMotorcycleBand(physical) {
  const bisect = breaks => [...breaks.slice(0, -1), (breaks.at(-2) + breaks.at(-1)) / 2, breaks.at(-1)];
  return {
    entryBreaks: bisect(physical.bands.entryBreaks), stopBreaks: bisect(physical.bands.stopBreaks),
    exitBreaks: bisect(physical.bands.exitBreaks), channelTypes: [...physical.channels.slice(0, -1).map(channel => channel.allowed_types),
      ["motorcycle"], ["motorcycle"]],
  };
}

function sharedRightRouting(clip, routing, speeds, geometry = {}) {
  const outer = routing.channels.at(-1);
  requireValid(types.every(type => outer.allowed_types.includes(type)), "Shared right turn requires a car-and-motorcycle outer lane");
  const turn = buildAmitSharedRightTurn(routing.map, clip.sourceMap, { approach: clip.observation.approach, exit: clip.turnSource.exit, outer, ...geometry });
  const upstream = clip.observation.upstream;
  const entries = clip.turnSource.records.filter(row => row.line_id === "entry");
  const accepted = entries.filter(row => bandIndex(downstreamFraction(row, upstream), routing.bands.entryBreaks) === routing.channels.length - 1);
  const entryTimes = new Map(accepted.map(row => [row.agent_id, row.time_ns]));
  const records = clip.turnSource.records.filter(row => entryTimes.get(row.agent_id) <= row.time_ns);
  const field = summarizeAmitPassages(records, clip.step_ns, clip.duration_ticks);
  const arrivals = accepted.map(({ agent_id: id, type, time_ns, speed_mps }) => {
    const desired_mps = Math.min(6, speeds[type]);
    return { id, type, tick: Math.max(1, Math.ceil(time_ns / clip.step_ns)), start_lane_id: outer.approach_lane_id, end_lane_id: turn.exitLaneId,
      desired_mps, entry_speed_mps: Math.min(speed_mps ?? 0, desired_mps), entry_front_s_m: outer.entry_front_s_m };
  });
  return { ...routing, map: turn.map, suffix: "-shared-right", rightTurn: { ...turn, arrivals, field,
    sourceEntries: accepted, fieldSpeeds: clip.turnSource.speeds.result(records), outside_outer_entries: entries.length - arrivals.length } };
}

function localizedRightSpeed(routing, speeds, cap) {
  const { rightTurn } = routing;
  const entrySpeeds = new Map(rightTurn.sourceEntries.map(row => [row.agent_id, row.speed_mps ?? 0]));
  const arrivals = rightTurn.arrivals.map(row => ({ ...row, desired_mps: speeds[row.type],
    entry_speed_mps: Math.min(speeds[row.type], entrySpeeds.get(row.id)) }));
  const movements = routing.map.movements.map(row => row.id === rightTurn.movementId ? { ...row, speed_limit_mps: cap } : row);
  return { ...routing, suffix: "-local-right-speed", map: { ...routing.map, movements }, rightTurn: { ...rightTurn, arrivals } };
}

function summarizeBandPassages(records, observation, { bands, channels }) {
  const gates = { entry: [observation.upstream, bands.entryBreaks], stop: [observation.stop, bands.stopBreaks],
    exit: [observation.exit_line, bands.exitBreaks] };
  const passages_by_gate = Object.fromEntries(Object.keys(gates).map(name => [name,
    Object.fromEntries([...channels.map(channel => channel.id), "outside"].map(id => [id, { car: 0, motorcycle: 0 }]))]));
  const crossingBands = new Map();
  for (const record of records) {
    const [line, breaks] = gates[record.line_id];
    const index = bandIndex(downstreamFraction(record, line), breaks);
    const band = channels[index]?.id ?? "outside";
    passages_by_gate[record.line_id][band][record.type]++;
    if (record.line_id === "stop") continue;
    if (!crossingBands.has(record.agent_id)) crossingBands.set(record.agent_id, { type: record.type });
    crossingBands.get(record.agent_id)[record.line_id] = { band, time: record.time_ns };
  }
  const paired_entry_exit_by_type = Object.fromEntries(types.map(type => [type,
    { same_band: 0, different_band: 0, outside_band: 0, no_later_exit: 0 }]));
  for (const { type, entry, exit } of crossingBands.values()) {
    if (!entry) continue;
    const counts = paired_entry_exit_by_type[type];
    if (!exit || exit.time < entry.time) counts.no_later_exit++;
    else if (entry.band === "outside" || exit.band === "outside") counts.outside_band++;
    else if (entry.band === exit.band) counts.same_band++;
    else counts.different_band++;
  }
  return { passages_by_gate, paired_entry_exit_by_type };
}

function requestHash(scenario) {
  // Route and longitudinal boundary coordinates vary with the road representation.
  const requests = scenario.arrivals.map(({ id, type, tick, entry_speed_mps, desired_mps }) =>
    [id, type, tick, entry_speed_mps, desired_mps]);
  return createHash("sha256").update(JSON.stringify(requests)).digest("hex");
}

function sameThroughInputs(reference, trial) {
  return ["arrivals", "map", "signalIntervals"].every(key => JSON.stringify(reference[key]) === JSON.stringify(trial[key]));
}

/**
 * G15 field clip: the signal, queue and motion audits plus each crossing's position along its line, so run
 * records can split the stop line into channels. `lineFraction: false` exists only for the capture-invariance test.
 */
/**
 * `start` (G15 Task 15): the motion audit's start rule { channelOf, jitter_m, window_m } (parity/amit-run.mjs startOptions,
 * research/amit-signal-motion.mjs); without it the clip has no start rows, which fieldRun refuses.
 */
export function prepareAmitSignalClip(prefix, { release, movement, lineFraction = true, insertionOffsetM, start }) {
  validateAmitThroughMovement(movement);
  return prepareClip(prefix, release, movement, { signalAudit: true, queueAudit: true, lineFraction, insertionOffsetM, start });
}

export const AMIT_INSERTIONS = ["line12", "upstream"];

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * G15 I3 (plan Task 10, R18): the boundary crossing each 12 m entry is inserted from. A vehicle whose track crosses the
 * insertion line at or before its 12 m entry is inserted there (its first such crossing); a vehicle first seen downstream
 * of the insertion line (or whose track is not observed on both sides of it in consecutive frames), and a track present in
 * the clip's first frame (`insertionCensoredIds`; censored from L, field-probes.json visibility.basis), keep the 12 m entry.
 * One row per 12 m
 * entry, in crossing-time order then agent id: { agent_id, type, line: "insertion" | "line12", time_ns, speed_mps,
 * entry_front_s_m }. The field speed is unclipped.
 */
export function amitInsertionEntries(clip) {
  requireValid(Array.isArray(clip.insertionEntries) && Array.isArray(clip.insertionCensoredIds) &&
    Number.isFinite(clip.observation.insertion_front_s_m), "Upstream insertion needs a clip prepared with insertionOffsetM");
  const censored = new Set(clip.insertionCensoredIds);
  const first = new Map();
  for (const row of clip.insertionEntries) {
    if (censored.has(row.agent_id)) continue;
    const earlier = first.get(row.agent_id);
    if (!earlier || row.time_ns < earlier.time_ns) first.set(row.agent_id, row);
  }
  return clip.entries.map(entry => {
    const crossing = first.get(entry.agent_id);
    const inserted = crossing !== undefined && crossing.time_ns <= entry.time_ns;
    const row = inserted ? crossing : entry;
    return { agent_id: entry.agent_id, type: entry.type, line: inserted ? "insertion" : "line12", time_ns: row.time_ns,
      speed_mps: row.speed_mps, entry_front_s_m: inserted ? clip.observation.insertion_front_s_m : clip.observation.entry_front_s_m };
  }).sort((a, b) => a.time_ns - b.time_ns || compareText(a.agent_id, b.agent_id));
}

/**
 * The G15 scenario for a field clip: concurrent followers allowed, fitted on the clip itself. Builds only, runs nothing.
 * `insertion: "upstream"` (G15 I3) inserts each vehicle at its amitInsertionEntries crossing: the tick rule, the speed clip
 * and the request fields are those of the 12 m entry, with entry_front_s_m at the insertion line. `line12` is today's.
 */
export function amitSignalScenario(clip, desiredMps, { insertion = "line12" } = {}) {
  requireValid(AMIT_INSERTIONS.includes(insertion), `Unknown AMIT insertion ${insertion}`);
  if (insertion === "line12") return scenarioFor(clip, desiredMps, clip.id, true);
  const rows = amitInsertionEntries(clip);
  const scenario = scenarioFor({ ...clip, entries: rows }, desiredMps, clip.id, true);
  const fronts = new Map(rows.map(row => [row.agent_id, row.entry_front_s_m]));
  scenario.arrivals = scenario.arrivals.map(arrival => ({ ...arrival, entry_front_s_m: fronts.get(arrival.id) }));
  scenario.manifest.scenario_id = `${scenario.manifest.scenario_id}-upstream`;
  const inserted = rows.filter(row => row.line === "insertion").length;
  scenario.manifest.closed_loop.study.insertion = { line: "upstream", offset_m: clip.observation.insertion_offset_m,
    front_s_m: clip.observation.insertion_front_s_m, inserted, kept_12m: rows.length - inserted };
  return scenario;
}

export function amitParallelPackageSha256({ manifest, map, arrivals, signalIntervals }) {
  const { scenario_id, source, step_ns, duration_ticks } = manifest;
  const { map: _map, closed_loop, schema_version, ...metadata } = manifest;
  const { demand, signals, ...config } = closed_loop;
  return createHash("sha256").update(JSON.stringify({ scenario_id, source, step_ns, duration_ticks, schema_version,
    metadata, config, map, arrivals, signalIntervals })).digest("hex");
}

function compareBrakingAudit(clip, reference, speeds, profileSource, routing, queueStartResponse,
  { leaderHeadwayS, adaptiveEntryAudit }) {
  const run = options => {
    const result = simulate(clip, speeds, profileSource, true, routing, queueStartResponse,
      { auditBraking: true, ...options });
    requireValid(JSON.stringify(result.scenario.arrivals) === JSON.stringify(reference.scenario.arrivals),
      `Braking audit changed AMIT lane requests for ${clip.id}`);
    return result;
  };
  const normal = run({ following: LEADER_BRAKING });
  const alternative = leaderHeadwayS === undefined ? undefined : run({ following: LEADER_BRAKING, leaderHeadwayS });
  const adaptive = adaptiveEntryAudit && run({ admission: ADAPTIVE_QUEUED_ENTRY });
  const safety = result => ({ safety_brakes: result.diagnostics.safety_brakes,
    cross_route_overlapping_pairs: result.footprints.unique_vehicle_pairs });
  return { request_sha256: requestHash(reference.scenario), window: {
    upstream_line_m: clip.observation.upstream.line_m, stop_line_m: clip.observation.stop.line_m,
  }, field: clip.fieldBrakingAudit, default_following: reference.braking, leader_braking: normal.braking,
  downstream: { default_following: reference.simulation.by_type, leader_braking: normal.simulation.by_type },
  safety: { default_following: safety(reference), leader_braking: safety(normal) },
  admission: { default_following: reference.admission, leader_braking: normal.admission },
  ...(alternative && { headway_trial: { headway_s: leaderHeadwayS, ...alternative.braking,
    downstream: alternative.simulation.by_type, safety: safety(alternative), admission: alternative.admission } }),
  ...(adaptive && { adaptive_entry_trial: { admission_model: ADAPTIVE_QUEUED_ENTRY, ...adaptive.braking,
    downstream: adaptive.simulation.by_type, safety: safety(adaptive), admission: adaptive.admission } }) };
}

export async function compareAmitSingleLaneFollowing(prefixes,
  { release, movement, speeds, profileSource, upstreamGates, leaderHeadwayS, adaptiveEntryAudit = false } = {}) {
  validateAmitThroughMovement(movement);
  requireValid(isRecord(speeds) && types.every(type => Number.isFinite(speeds[type]) && speeds[type] > 0),
    "Expected frozen positive car and motorcycle speeds");
  requireValid(typeof profileSource === "string" && /^A\d{2}-\d{2}$/.test(profileSource),
    "Expected a recording ID for the frozen profile source");
  const ids = recordingIds(prefixes, 1);
  for (const id of ids) requireValid(isRecord(upstreamGates) && Array.isArray(upstreamGates[id]?.upstream_gate_px),
    `Missing surveyed upstream gate for ${id}`);
  const clips = [];
  for (const [index, prefix] of prefixes.entries()) {
    const id = ids[index];
    const clip = await prepareClip(prefix, release, movement, { brakingAudit: true, upstreamGate: upstreamGates[id] });
    const reference = simulate(clip, speeds, profileSource, true, undefined, undefined, { auditBraking: true });
    clips.push({ recording_id: id, source: clip.source, used_to_fit_desired_speeds: id === profileSource,
      upstream_offset_m: clip.observation.upstream_offset_m, observed_passages_by_type: clip.field.by_type,
      braking_audit: compareBrakingAudit(clip, reference, speeds, profileSource, undefined, undefined, { leaderHeadwayS, adaptiveEntryAudit }) });
  }
  return { method: "amit-single-lane-following-paired-v1", movement,
    frozen_profile: { desired_mps: speeds, fitted_on: profileSource }, clips };
}

export async function compareAmitLearnedSpeed(prefixes, { release, speeds, upstreamGates = {}, exportHoldout = false } = {}) {
  const ids = recordingIds(prefixes);
  requireValid(isRecord(speeds) && types.every(type => Number.isFinite(speeds[type]) && speeds[type] > 0),
    "Expected frozen positive car and motorcycle speeds");
  requireValid(isRecord(upstreamGates), "Expected an AMIT upstream gate map");
  const [trainingId] = ids;
  const load = (prefix, id) => prepareClip(prefix, release, { approach: "A", exit: "C" },
    { speedSamples: true, upstreamGate: upstreamGates[id] });
  const training = await load(prefixes[0], trainingId);
  const model = fitAmitSpeedPolicy(training.speedSamples);
  const report = { method: model.method, fitted_on: trainingId, horizon_s: training.speedHorizonS,
    desired_mps: speeds, following: LEADER_BRAKING, model, holdouts: [] };
  const describe = row => ({ score: row.comparison.score, by_type: row.simulation.by_type, diagnostics: row.diagnostics });
  let firstHoldout;
  for (let index = 1; index < prefixes.length; index++) {
    const clip = await load(prefixes[index], ids[index]);
    requireValid(clip.speedHorizonS === training.speedHorizonS, "AMIT speed prediction clocks differ");
    const options = { following: LEADER_BRAKING };
    const rules = simulate(clip, speeds, trainingId, true, undefined, undefined, { ...options, speedPolicy: false });
    const learned = simulate(clip, speeds, trainingId, true, undefined, undefined,
      { ...options, speedPolicy: model, captureActions: exportHoldout && index === 1 });
    report.holdouts.push({ recording_id: clip.id, site_id: clip.siteId, upstream_offset_m: clip.observation.upstream_offset_m,
      duration_s: clip.field.duration_s, speed_forecast: scoreAmitSpeedPolicy(model, clip.speedSamples),
      field: clip.field.by_type, rules: describe(rules), learned: describe(learned) });
    if (learned.policyActions) firstHoldout = { scenario: learned.scenario, actions: learned.policyActions };
  }
  return { report, firstHoldout };
}

export async function compareAmitParallelThrough(prefixes, { release, movement, speeds, profileSource,
  entryBreaks, stopBreaks, exitBreaks, bandsByRecording, splitOuterMotorcycle = false, queueStartResponse, dividersByRecording,
  motorcycleCrossing, brakingAudit = false, queueAudit = false, leaderHeadwayS, adaptiveEntryAudit = false, redEntryBehavior, yellowCommitment, yellowAdmissionAudit = false,
  sharedRightExit, rightTurnSpeedTraining, rightTurnObservedExit = false, rightTurnTypedConflicts = false } = {}) {
  validateAmitThroughMovement(movement);
  requireValid(isRecord(speeds) && types.every(type => Number.isFinite(speeds[type]) && speeds[type] > 0),
    "Expected frozen positive car and motorcycle speeds");
  requireValid(profileSource === undefined || isId(profileSource), "Invalid frozen profile source");
  requireValid(typeof splitOuterMotorcycle === "boolean", "Invalid motorcycle channel split setting");
  requireValid(typeof queueAudit === "boolean" && (!queueAudit || sharedRightExit === undefined),
    "AMIT paired queue audit expects a through-only demand cohort");
  requireValid(leaderHeadwayS === undefined || brakingAudit, "Leader headway trial requires a braking audit");
  requireValid(typeof adaptiveEntryAudit === "boolean", "Invalid adaptive entry audit setting");
  requireValid(!yellowAdmissionAudit || yellowCommitment !== undefined, "Yellow admission audit requires yellow commitment settings");
  requireValid(sharedRightExit === undefined || (/^[ABCD]$/.test(sharedRightExit) && sharedRightExit !== movement.approach && sharedRightExit !== movement.exit),
    "Expected another AMIT exit leg for the shared right turn");
  requireValid(queueStartResponse === undefined || isRecord(queueStartResponse), "Expected a paired queue start response configuration");
  requireValid(Array.isArray(prefixes) && prefixes.length >= 1, "Expected AMIT recording prefixes");
  const ids = prefixes.map(prefix => basename(prefix));
  requireValid(ids.every(id => /^A\d{2}-\d{2}$/.test(id)) && new Set(ids).size === ids.length, "Expected distinct AMIT recording IDs");
  const speedTrainingIndex = ids.indexOf(rightTurnSpeedTraining);
  requireValid(rightTurnSpeedTraining === undefined || (sharedRightExit !== undefined && speedTrainingIndex >= 0),
    "Right turn speed training requires a shared right exit and a selected training recording");
  requireValid(typeof rightTurnObservedExit === "boolean" && (!rightTurnObservedExit || speedTrainingIndex >= 0),
    "Observed right turn exit requires a right turn speed training recording");
  requireValid(typeof rightTurnTypedConflicts === "boolean" && (!rightTurnTypedConflicts || speedTrainingIndex >= 0),
    "Typed right turn conflicts require a right turn speed training recording");
  requireValid(dividersByRecording === undefined || (isRecord(dividersByRecording) && ids.every(id => isRecord(dividersByRecording[id]))),
    "Expected an AMIT divider survey for each selected recording");
  requireValid(motorcycleCrossing === undefined || (isRecord(motorcycleCrossing) && !splitOuterMotorcycle &&
    ids.every(id => Array.isArray(dividersByRecording?.[id].upstream_gate_px)) &&
    Number.isSafeInteger(motorcycleCrossing.seed) && Number.isFinite(motorcycleCrossing.willingness_probability) &&
    motorcycleCrossing.willingness_probability >= 0 && motorcycleCrossing.willingness_probability <= 1 &&
    [undefined, KEEP_CLEAR_COMMITMENT, COMPACT_KEEP_CLEAR_COMMITMENT].includes(motorcycleCrossing.commitment_policy) &&
    (motorcycleCrossing.maximum_lateral_speed_mps === undefined || (
      motorcycleCrossing.commitment_policy === COMPACT_KEEP_CLEAR_COMMITMENT &&
      Number.isFinite(motorcycleCrossing.maximum_lateral_speed_mps) && motorcycleCrossing.maximum_lateral_speed_mps > 0)) &&
    (motorcycleCrossing.pace_lateral_entry === undefined || (motorcycleCrossing.maximum_lateral_speed_mps !== undefined &&
      typeof motorcycleCrossing.pace_lateral_entry === "boolean")) &&
    (motorcycleCrossing.minimum_closing_speed_mps === undefined ||
      (Number.isFinite(motorcycleCrossing.minimum_closing_speed_mps) && motorcycleCrossing.minimum_closing_speed_mps >= 0))),
  "The motorcycle crossing experiment requires two physical channels, a surveyed divider and gate, and valid crossing settings");
  requireValid(bandsByRecording === undefined || (isRecord(bandsByRecording) && entryBreaks === undefined &&
    stopBreaks === undefined && exitBreaks === undefined), "Choose shared bands or a per-recording band plan");
  const clips = [];
  let firstParallelScenario;
  let rightSpeedProfile;
  let rightExitProfile;
  const independentEntryAudit = adaptiveEntryAudit && !brakingAudit;
  const indices = prefixes.map((_, index) => index);
  if (speedTrainingIndex >= 0) indices.unshift(...indices.splice(speedTrainingIndex, 1));
  for (const index of indices) {
    const prefix = prefixes[index];
    const id = ids[index];
    const layout = bandsByRecording === undefined ? { entryBreaks, stopBreaks, exitBreaks } : bandsByRecording[id];
    requireValid(isRecord(layout), `Missing parallel band plan for ${id}`);
    const physicalStopBreaks = layout.stopBreaks ?? layout.entryBreaks;
    requireValid(Array.isArray(physicalStopBreaks), `Missing parallel stop bands for ${id}`);
    const clip = await prepareClip(prefix, release, movement,
      { dischargeBreaks: physicalStopBreaks, dividerSurvey: dividersByRecording?.[id], brakingAudit, queueAudit, yellowCommitment, sharedRightExit,
        captureGreenWindows: queueAudit || queueStartResponse !== undefined,
        redExposureBehavior: redEntryBehavior });
    const physicalEntryBreaks = clip.upstreamLineM ? [0, downstreamFraction({ line_fraction: clip.divider.upstream_line_fraction }, clip.observation.upstream), 1] :
      layout.entryBreaks;
    const physical = parallelRouting(clip, movement, { entryBreaks: physicalEntryBreaks,
      stopBreaks: physicalStopBreaks, exitBreaks: layout.exitBreaks });
    requireValid(!splitOuterMotorcycle || physical.channels.length >= 2,
      "Splitting the outer motorcycle channel requires at least two physical channels");
    const routing = splitOuterMotorcycle ? { ...parallelRouting(clip, movement, splitOuterMotorcycleBand(physical)),
      suffix: "-outer-motorcycle" } : physical;
    let crossingRouting;
    if (motorcycleCrossing) {
      routing.motorcycleDestination = "through-exit";
      routing.map = { ...routing.map, destination_groups: [{ id: routing.motorcycleDestination,
        lane_ids: routing.channels.map(channel => channel.departure_lane_id) }] };
      crossingRouting = { ...routing, suffix: "-motorcycle-crossing", map: { ...routing.map,
        lane_change_zones: addAmitDividerCrossings(routing.map, routing.channels, clip.divider.shared_line_m, motorcycleCrossing) } };
    }
    const referenceRouting = queueStartResponse ? routing : splitOuterMotorcycle ? physical : undefined;
    const reference = simulate(clip, speeds, profileSource, true, referenceRouting);
    const parallel = simulate(clip, speeds, profileSource, true, routing, queueStartResponse,
      { auditBraking: brakingAudit, auditAdmission: independentEntryAudit });
    const adaptiveEntry = independentEntryAudit && simulate(clip, speeds, profileSource, true, routing, queueStartResponse,
      { admission: ADAPTIVE_QUEUED_ENTRY, auditAdmission: true });
    const signalOptions = { redEntryBehavior, yellowCommitment, auditAdmission: yellowAdmissionAudit };
    const signalTrial = redEntryBehavior === undefined && yellowCommitment === undefined ? undefined :
      simulate(clip, speeds, profileSource, true, routing, queueStartResponse, signalOptions);
    const yellowAdaptive = yellowAdmissionAudit && simulate(clip, speeds, profileSource, true, routing, queueStartResponse,
      { ...signalOptions, admission: ADAPTIVE_QUEUED_ENTRY });
    const braking = brakingAudit &&
      compareBrakingAudit(clip, parallel, speeds, profileSource, routing, queueStartResponse, { leaderHeadwayS, adaptiveEntryAudit });
    const crossing = crossingRouting && simulate(clip, speeds, profileSource, true, crossingRouting);
    const turnRouting = clip.turnSource && sharedRightRouting(clip, routing, speeds);
    const noTurnDemand = turnRouting && { ...turnRouting, suffix: "-shared-right-empty", rightTurn: { ...turnRouting.rightTurn, arrivals: [] } };
    const turnReference = noTurnDemand && simulate(clip, speeds, profileSource, true, noTurnDemand, queueStartResponse, signalOptions);
    const turnTrial = turnRouting && simulate(clip, speeds, profileSource, true, turnRouting, queueStartResponse, signalOptions);
    if (index === speedTrainingIndex) {
      const observed = turnRouting.rightTurn.fieldSpeeds.all;
      const cap = observed.median_of_trip_medians_mps;
      requireValid(Number.isFinite(cap) && cap > 0, `No measured moving right turns in ${id}`);
      rightSpeedProfile = { fitted_on: id, movement_speed_limit_mps: cap, observed };
      if (rightTurnObservedExit) {
        const fraction = observed.exit_fraction_p50;
        requireValid(Number.isFinite(fraction) && fraction >= 0 && fraction <= 1, `No measured right turn exit positions in ${id}`);
        rightExitProfile = { fitted_on: id, exit_fraction: fraction };
      }
    }
    const localized = rightSpeedProfile && simulate(clip, speeds, profileSource, true,
      localizedRightSpeed(turnRouting, speeds, rightSpeedProfile.movement_speed_limit_mps), queueStartResponse, signalOptions);
    let observedExit;
    let typedConflicts;
    let centeredTypedConflicts;
    if (rightExitProfile || rightTurnTypedConflicts) {
      const runGeometry = (suffix, exitFraction, conflictsByType) => {
        const turn = sharedRightRouting(clip, routing, speeds, { exitFraction, conflictsByType });
        const withSpeed = localizedRightSpeed(turn, speeds, rightSpeedProfile.movement_speed_limit_mps);
        const candidate = simulate(clip, speeds, profileSource, true, { ...withSpeed, suffix }, queueStartResponse, signalOptions);
        requireValid(JSON.stringify(candidate.scenario.arrivals) === JSON.stringify(localized.scenario.arrivals),
          `Right turn geometry changed AMIT routed requests for ${clip.id}`);
        return candidate;
      };
      if (rightTurnTypedConflicts) centeredTypedConflicts = runGeometry("-centered-typed-right-conflicts", 0.5, true);
      if (rightExitProfile) {
        observedExit = runGeometry("-observed-right-exit", rightExitProfile.exit_fraction, false);
        if (rightTurnTypedConflicts) typedConflicts = runGeometry("-typed-right-conflicts", rightExitProfile.exit_fraction, true);
      }
    }
    if (index === 0) firstParallelScenario = (typedConflicts || centeredTypedConflicts || observedExit || localized ||
      turnTrial || yellowAdaptive || signalTrial || crossing || parallel).scenario;
    const reference_request_sha256 = requestHash(reference.scenario);
    const parallel_request_sha256 = requestHash(parallel.scenario);
    requireValid(reference_request_sha256 === parallel_request_sha256, `Unequal AMIT parallel requests for ${clip.id}`);
    if (queueStartResponse) requireValid(sameThroughInputs(reference.scenario, parallel.scenario),
      `Queue start response changed AMIT lane requests, geometry or signals for ${clip.id}`);
    if (adaptiveEntry) requireValid(sameThroughInputs(parallel.scenario, adaptiveEntry.scenario),
      `Adaptive entry changed AMIT lane requests, geometry or signals for ${clip.id}`);
    if (crossing) requireValid(JSON.stringify(crossing.scenario.arrivals) === JSON.stringify(parallel.scenario.arrivals),
      `Motorcycle crossing changed AMIT lane requests for ${clip.id}`);
    if (signalTrial) requireValid(JSON.stringify(signalTrial.scenario.arrivals) === JSON.stringify(parallel.scenario.arrivals),
      `Signal behavior changed AMIT lane requests for ${clip.id}`);
    if (turnTrial) requireValid(JSON.stringify(turnTrial.scenario.arrivals.slice(0, clip.entries.length)) === JSON.stringify(turnReference.scenario.arrivals),
      `Shared right turn changed AMIT through requests for ${clip.id}`);
    if (localized) {
      const throughCount = clip.entries.length;
      const demandWithoutSpeed = scenario => scenario.arrivals.slice(throughCount).map(({ desired_mps, entry_speed_mps, ...request }) => request);
      requireValid(JSON.stringify(localized.scenario.arrivals.slice(0, throughCount)) === JSON.stringify(turnReference.scenario.arrivals) &&
        JSON.stringify(demandWithoutSpeed(localized.scenario)) === JSON.stringify(demandWithoutSpeed(turnTrial.scenario)),
      `Localized right speed changed AMIT routes or arrival clocks for ${clip.id}`);
    }
    const entryPhases = new Map(clip.entries.map(entry => [entry.agent_id, entry.signal_state]));
    const describe = result => ({
      boundary_demand: Object.fromEntries(types.map(type => [type, clip.field.by_type[type].counts.entry])),
      simulation: result.simulation, comparison: result.comparison, stop_observations: result.stops,
      red_exposure: result.redExposure,
      ...(result.yellowOnset && { yellow_onset: result.yellowOnset, yellow_onset_pairs: result.yellowOnsetPairs }),
      phase_diagnostics: summarizeAmitPhaseDiagnostics(result.records, clip.signalIntervals, clip.step_ns, entryPhases),
      band_observations: summarizeBandPassages(result.records, clip.observation, physical),
      simulation_diagnostics: result.diagnostics, footprints: result.footprints, motorcycle_discharge: result.discharge,
      ...(result.queue && { queue_audit: result.queue }),
      ...(clip.divider && { shared_divider_crossings: result.sharedBoundary }),
    });
    const describeTyped = (result, exit_geometry) => ({ exit_geometry, identical_routed_requests: true,
      right_turn_simulation: result.turnSimulation, right_turn_simulated_speeds: result.turnSpeeds, through: describe(result) });
    const measured_bands = { outside_entry_by_type: routing.outside_entry_by_type,
      class_reassignments_by_type: routing.class_reassignments_by_type, assigned_by_channel: routing.assigned_by_channel,
      ...summarizeBandPassages(clip.cohort, clip.observation, physical) };
    clips[index] = { recording_id: clip.id, bands: routing.bands, channels: routing.channels,
      ...(referenceRouting ? { reference_bands: referenceRouting.bands, reference_channels: referenceRouting.channels } : {}),
      ...(queueStartResponse && { identical_routed_requests: true,
        reference_from_request: summarizeAmitRequestedPassages(reference.records, reference.scenario.arrivals, clip.step_ns, clip.duration_ticks) }),
      reference_request_sha256, parallel_request_sha256, measured_bands, field: clip.field,
      parallel_package_sha256: amitParallelPackageSha256(parallel.scenario),
      parallel_from_request: summarizeAmitRequestedPassages(parallel.records, parallel.scenario.arrivals, clip.step_ns, clip.duration_ticks),
      field_red_exposure: clip.fieldRedExposure,
      ...(redEntryBehavior !== undefined && { red_exposure_pairs: describeRedExposurePairs(clip, parallel, signalTrial) }),
      ...(clip.fieldYellowOnset && { field_yellow_onset: clip.fieldYellowOnset }),
      field_phase_diagnostics: summarizeAmitPhaseDiagnostics(clip.cohort, clip.signalIntervals, clip.step_ns),
      field_motorcycle_discharge: clip.fieldDischarge,
      ...(clip.fieldQueue && { field_queue_audit: clip.fieldQueue }),
      ...(adaptiveEntry && { adaptive_entry_audit: { identical_routed_requests: true, admission_model: ADAPTIVE_QUEUED_ENTRY,
        reference_admission: parallel.admission, adaptive: { ...describe(adaptiveEntry), admission: adaptiveEntry.admission,
          from_request: summarizeAmitRequestedPassages(adaptiveEntry.records, adaptiveEntry.scenario.arrivals, clip.step_ns, clip.duration_ticks) } } }),
      ...(braking && { braking_audit: braking }),
      ...(clip.divider && { divider_survey: clip.divider, field_full_divider_crossings: clip.fieldFullBoundary,
        field_shared_divider_crossings: clip.fieldSharedBoundary }),
      ...(crossing && { motorcycle_crossing: { identical_routed_requests: true, ...describe(crossing) } }),
      ...(signalTrial && { [yellowCommitment === undefined ? "red_entry_behavior" : "yellow_commitment"]:
        { identical_routed_requests: true, ...describe(signalTrial) } }),
      ...(yellowAdaptive && { yellow_admission_audit: describeYellowAdmission(signalTrial, yellowAdaptive, describe) }),
      ...(turnTrial && { shared_right_turn: { identical_through_requests: true, signal_group_id: turnRouting.rightTurn.signalGroupId,
        right_turn_requests: turnRouting.rightTurn.arrivals.length, outside_outer_entries: turnRouting.rightTurn.outside_outer_entries,
        right_turn_field: turnRouting.rightTurn.field, right_turn_simulation: turnTrial.turnSimulation,
        right_turn_field_speeds: turnRouting.rightTurn.fieldSpeeds, right_turn_simulated_speeds: turnTrial.turnSpeeds,
        ...(localized && { localized_speed: { used_to_fit: index === speedTrainingIndex, identical_routes_and_arrival_ticks: true,
          right_turn_simulation: localized.turnSimulation, right_turn_simulated_speeds: localized.turnSpeeds, through: describe(localized) } }),
        ...(observedExit && { observed_exit_geometry: { used_to_fit: index === speedTrainingIndex, identical_routed_requests: true,
          right_turn_simulation: observedExit.turnSimulation, right_turn_simulated_speeds: observedExit.turnSpeeds, through: describe(observedExit) } }),
        ...(typedConflicts && { typed_path_conflicts: describeTyped(typedConflicts, "fitted_fraction"),
          centered_typed_path_conflicts: describeTyped(centeredTypedConflicts, "marking_midpoint") }),
        ...(!typedConflicts && centeredTypedConflicts && {
          typed_path_conflicts: describeTyped(centeredTypedConflicts, "marking_midpoint") }),
        through_reference: describe(turnReference), through_with_turns: describe(turnTrial) } }),
      reference: describe(reference), parallel: describe(parallel) };
  }
  const method = motorcycleCrossing ? "amit-motorcycle-divider-crossing-paired-v1" : queueStartResponse ? "amit-queue-start-response-paired-v1" :
    splitOuterMotorcycle ? "amit-outer-motorcycle-split-paired-v1" : "amit-parallel-through-paired-v1";
  return { firstParallelScenario, report: { method,
    movement, release: release ?? "unspecified",
    ...(motorcycleCrossing && { motorcycle_crossing: motorcycleCrossing }),
    ...(queueStartResponse ? { queue_start_response: queueStartResponse } : {}),
    ...(redEntryBehavior !== undefined && { red_entry_behavior: redEntryBehavior }),
    ...(yellowCommitment !== undefined && { yellow_commitment: yellowCommitment }),
    ...(sharedRightExit !== undefined && { shared_right_exit: sharedRightExit }),
    ...(rightSpeedProfile && { right_turn_speed_profile: rightSpeedProfile }),
    ...(rightExitProfile && { right_turn_exit_profile: rightExitProfile }),
    arrival_phase_source: "observed_upstream_passage",
    frozen_profile: { desired_mps: speeds, ...(profileSource === undefined ? {} : { fitted_on: profileSource }) }, clips } };
}

function recordingIds(prefixes, minimum = 2) {
  requireValid(Array.isArray(prefixes), "Expected AMIT recording prefixes");
  const ids = prefixes.map(prefix => basename(prefix));
  requireValid(ids.length >= minimum && new Set(ids).size === ids.length, "Expected distinct AMIT recording IDs");
  requireValid(ids.every(id => /^A\d{2}-\d{2}$/.test(id)), "Expected AMIT recording IDs such as A03-01");
  return ids;
}

export async function calibrateAmitThrough(prefixes, { release, redEntryBehavior, yellowCommitment, yellowAdmissionAudit = false } = {}) {
  const ids = recordingIds(prefixes);
  requireValid(ids.every(id => id.slice(0, 3) === ids[0].slice(0, 3)),
    "AMIT holdout recordings must be separate clips of the same site");
  requireValid(!yellowAdmissionAudit || yellowCommitment !== undefined, "Yellow admission audit requires yellow commitment settings");
  return calibrate(prefixes, { release, redEntryBehavior, yellowCommitment, yellowAdmissionAudit });
}

export async function calibrateAmitAcrossSites(prefixes, { release, trainingMovement, holdoutMovement, signalAudit = false, queueStartResponse, signalSetback } = {}) {
  const ids = recordingIds(prefixes);
  const heldSite = ids[1].slice(0, 3);
  requireValid(heldSite !== ids[0].slice(0, 3) && ids.slice(1).every(id => id.slice(0, 3) === heldSite),
    "AMIT cross-site holdout recordings must belong to one different site from training");
  validateAmitThroughMovement(trainingMovement);
  validateAmitThroughMovement(holdoutMovement);
  requireValid(queueStartResponse === undefined && signalSetback === undefined || signalAudit,
    "AMIT queue response and signal setback comparisons require the signal audit");
  return calibrate(prefixes, { release, trainingMovement, holdoutMovement, signalAudit, queueStartResponse, signalSetback });
}

async function calibrate(prefixes, { release, trainingMovement, holdoutMovement, redEntryBehavior, yellowCommitment, yellowAdmissionAudit = false, signalAudit = false, queueStartResponse, signalSetback }) {
  const crossSite = Boolean(holdoutMovement);
  const audit = { yellowCommitment, redExposureBehavior: redEntryBehavior };
  const training = await prepareClip(prefixes[0], release, trainingMovement, { ...audit, signalAudit, queueAudit: signalAudit });
  requireValid(types.every(type => training.field.by_type[type].entry_to_exit.completed > 0),
    "Training requires completed boundary-to-exit samples for cars and motorcycles");
  const assessed = candidateProfiles.map(desired_mps => ({ desired_mps, ...simulate(training, desired_mps, training.id) }));
  const selected = assessed.reduce((best, trial) => trial.comparison.score < best.comparison.score ? trial : best);
  const baselineWithFollowersScore = assessed.find(trial => trial.desired_mps.car === baseline.car &&
    trial.desired_mps.motorcycle === baseline.motorcycle).comparison.score;
  const baselineScore = simulate(training, baseline, training.id, false).comparison.score;
  function signalTrial(clip, reference, description) {
    if (redEntryBehavior === undefined && yellowCommitment === undefined) return reference;
    const options = { redEntryBehavior, yellowCommitment, auditAdmission: yellowAdmissionAudit };
    const trial = simulate(clip, selected.desired_mps, training.id, true, undefined, undefined, options);
    requireValid(JSON.stringify(trial.scenario.arrivals) === JSON.stringify(reference.scenario.arrivals),
      `Signal behavior changed AMIT lane requests for ${clip.id}`);
    const entryPhases = new Map(clip.entries.map(entry => [entry.agent_id, entry.signal_state]));
    const describe = result => ({ simulation: result.simulation, comparison: result.comparison,
      red_exposure: result.redExposure, phase_diagnostics: summarizeAmitPhaseDiagnostics(result.records, clip.signalIntervals, clip.step_ns, entryPhases),
      ...(result.yellowOnset && { yellow_onset: result.yellowOnset, yellow_onset_pairs: result.yellowOnsetPairs }),
      footprints: result.footprints, simulation_diagnostics: result.diagnostics });
    description[yellowCommitment === undefined ? "red_entry_behavior" : "yellow_commitment"] = { identical_routed_requests: true, ...describe(trial) };
    if (redEntryBehavior !== undefined) description.red_exposure_pairs = describeRedExposurePairs(clip, reference, trial);
    if (!yellowAdmissionAudit) return trial;
    const adaptive = simulate(clip, selected.desired_mps, training.id, true, undefined, undefined, { ...options, admission: ADAPTIVE_QUEUED_ENTRY });
    description.yellow_admission_audit = describeYellowAdmission(trial, adaptive, describe);
    if (redEntryBehavior !== undefined) description.yellow_admission_audit.red_exposure_pairs = describeRedExposurePairs(clip, reference, adaptive);
    return adaptive;
  }
  const withPhaseDiagnostics = crossSite || redEntryBehavior !== undefined || yellowCommitment !== undefined;
  function describeSignalAudit(clip, result) {
    const field = { discharge: clip.fieldSignalDischarge, queue: clip.fieldQueue, motion: clip.fieldSignalMotion };
    const junction = { discharge: result.signalDischarge, queue: result.queue, motion: result.signalMotion };
    return { package_sha256: amitParallelPackageSha256(result.scenario), field, junction,
      junction_acceptance: compareAmitSignalAcceptance(field, junction, clip.step_ns) };
  }
  function signalResponseTrial(clip, reference, field, response, setback) {
    const candidate = simulate(clip, selected.desired_mps, training.id, true, undefined, response, { signalSetback: setback });
    requireValid(sameThroughInputs(reference.scenario, candidate.scenario), "Signal trial changed the frozen AMIT scenario inputs");
    const junction = { discharge: candidate.signalDischarge, queue: candidate.queue, motion: candidate.signalMotion };
    return { ...(response && { settings: response }), ...(setback !== undefined && { signal_stop_setback_m: setback }),
      junction, acceptance: compareAmitSignalAcceptance(field, junction, clip.step_ns),
      comparison: candidate.comparison, diagnostics: candidate.diagnostics };
  }

  const calibration = describeClip(training, selected, baselineScore, baselineWithFollowersScore, withPhaseDiagnostics);
  if (signalAudit) {
    calibration.signal_audit = describeSignalAudit(training, selected);
    if (signalSetback !== undefined) calibration.signal_audit.signal_setback_trial = signalResponseTrial(
      training, selected, calibration.signal_audit.field, undefined, signalSetback);
  }
  signalTrial(training, selected, calibration);
  const holdouts = [];
  let firstHoldoutScenario;
  for (const prefix of prefixes.slice(1)) {
    const clip = await prepareClip(prefix, release, holdoutMovement, { ...audit, signalAudit, queueAudit: signalAudit });
    const result = simulate(clip, selected.desired_mps, training.id);
    const referenceScore = simulate(clip, baseline, training.id, false).comparison.score;
    const referenceWithFollowersScore = simulate(clip, baseline, training.id).comparison.score;
    const description = describeClip(clip, result, referenceScore, referenceWithFollowersScore, withPhaseDiagnostics);
    const trial = signalTrial(clip, result, description);
    firstHoldoutScenario ??= trial.scenario;
    if (signalAudit) {
      description.signal_audit = describeSignalAudit(clip, result);
      const { field } = description.signal_audit;
      if (queueStartResponse !== undefined) description.signal_audit.queue_start_trial = signalResponseTrial(
        clip, result, field, queueStartResponse);
      if (signalSetback !== undefined) {
        description.signal_audit.signal_setback_trial = signalResponseTrial(clip, result, field, undefined, signalSetback);
        if (queueStartResponse !== undefined) description.signal_audit.signal_setback_with_response_trial = signalResponseTrial(
          clip, result, field, queueStartResponse, signalSetback);
      }
    }
    holdouts.push(description);
  }
  return {
    firstHoldoutScenario,
    report: {
      method: crossSite ? "amit-cross-site-through-heldout-v1" : "amit-single-through-heldout-v1",
      scope: crossSite ? "cross-site-holdout-single-through" : "same-site-time-holdout-single-through",
      source: { dataset: training.source.dataset, doi: training.source.doi, release: training.source.release,
        license: training.source.license, site_id: training.siteId },
      selected_profile: { desired_mps: selected.desired_mps, allow_concurrent_followers: true },
      baseline_profile: { desired_mps: baseline, allow_concurrent_followers: false },
      ...(redEntryBehavior !== undefined && { red_entry_behavior: redEntryBehavior }),
      ...(yellowCommitment !== undefined && { yellow_commitment: yellowCommitment }),
      calibration, holdouts,
      candidate_scores: assessed.map(({ desired_mps, comparison }) => ({ desired_mps, score: comparison.score })),
    },
  };
}
