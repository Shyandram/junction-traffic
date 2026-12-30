import { ReplayWorld } from "./replay.mjs";
import { isId, isRecord, isVector, requireValid, validateMap } from "./road-map.mjs";
import { indexSignals, intervalAt, PERMISSIVE_GREEN, isRed } from "./signal-timeline.mjs";

const observablePhases = new Set(["red", "red_yellow", "yellow", "green", PERMISSIVE_GREEN, "flashing_red", "flashing_yellow"]);
const vehicleTypes = new Set(["car", "motorcycle"]);
const counts = (flashing, permissive) => ({ red: 0, yellow: 0, green: 0, ...(permissive ? { [PERMISSIVE_GREEN]: 0 } : {}),
  ...(flashing ? { flashing_red: 0, flashing_yellow: 0 } : {}), unknown: 0 });
const tolerance = 1e-8;

function continuousPhases(rows) {
  const phases = [];
  for (const row of rows) {
    const last = phases.at(-1);
    if (last?.state === row.state && last.until_tick === row.tick) {
      last.until_tick = row.until_tick;
      if (!last.sources.includes(row.source)) last.sources.push(row.source);
    } else phases.push({ ...row, sources: [row.source] });
  }
  return phases;
}

function compileBindings(map, signalIntervals, bindings) {
  const { signalIds } = validateMap(map);
  const timelines = indexSignals(signalIntervals, signalIds);
  requireValid(Array.isArray(bindings) && bindings.length > 0, "Expected a nonempty array of approach bindings");
  const compiled = new Map();
  for (const spec of bindings) {
    requireValid(isRecord(spec), "Expected an approach binding object");
    const { lane_id: id, stop_line_id: lineId, signal_group_id: groupId,
      approach_distance_m: distance, vertical_tolerance_m: vertical = 1 } = spec;
    requireValid(isId(id) && !compiled.has(id), `Missing or duplicate approach lane: ${id}`);
    requireValid(Number.isFinite(distance) && distance > 0 && Number.isFinite(vertical) && vertical >= 0,
      `Invalid approach distance or elevation tolerance: ${id}`);
    const lane = map.lanes.find(row => row.id === id);
    const line = map.stop_lines.find(row => row.id === lineId);
    const group = map.signal_groups.find(row => row.id === groupId);
    requireValid(lane && line && group?.stop_line_ids.includes(lineId) && (line.lane_id == null || line.lane_id === id),
      `Unbound approach, stop line or signal group: ${id}`);
    const movements = map.movements.filter(row => row.incoming_lane_id === id);
    const movementIds = new Set(movements.map(row => row.id));
    requireValid(movements.length > 0 && movements.every(row => group.movement_ids.includes(row.id)) &&
      !map.signal_groups.some(other => other !== group && other.movement_ids.some(movement => movementIds.has(movement))),
    `Approach ${id} requires one sole signal group for all movements`);
    const centerline = lane.centerline_m;
    requireValid(Array.isArray(centerline) && centerline.length >= 2 && isVector(centerline.at(-2)) &&
      isVector(centerline.at(-1)) && line.line_m.length === 2, `Expected a directed approach and straight stop line: ${id}`);
    const [start, end] = line.line_m;
    const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
    requireValid(Number.isFinite(length) && length > tolerance, `Invalid horizontal stop line: ${lineId}`);
    const tangent = [(end[0] - start[0]) / length, (end[1] - start[1]) / length];
    const normal = [-tangent[1], tangent[0]];
    const [prior, last] = centerline.slice(-2);
    const delta = last.map((value, axis) => value - prior[axis]);
    const projection = delta[0] * normal[0] + delta[1] * normal[1];
    requireValid(Number.isFinite(projection) && Math.abs(projection) > tolerance,
      `Approach direction is parallel to stop line: ${id}`);
    if (projection < 0) { normal[0] *= -1; normal[1] *= -1; }
    const crossSlope = (end[2] - start[2]) / length;
    const across = delta[0] * tangent[0] + delta[1] * tangent[1];
    const grade = (delta[2] - crossSlope * across) / Math.abs(projection);
    requireValid(Number.isFinite(grade) && Number.isFinite(crossSlope), `Invalid approach slope: ${id}`);
    const phases = continuousPhases(timelines.get(groupId));
    const hasFlashingRed = phases.some(row => row.state === "flashing_red");
    const flashing = hasFlashingRed || phases.some(row => row.state === "flashing_yellow");
    const permissive = phases.some(row => row.state === PERMISSIVE_GREEN);
    const { flashing_red_stop_speed_mps: stopSpeed = 0.2,
      flashing_red_stop_distance_m: stopDistance = Math.min(2, distance) } = spec;
    requireValid(Number.isFinite(stopSpeed) && stopSpeed >= 0 && Number.isFinite(stopDistance) &&
      stopDistance > 0 && stopDistance <= distance, `Invalid flashing-red stop threshold: ${id}`);
    compiled.set(id, {
      id, lineId, groupId, distance, vertical, length, start, tangent, normal, grade, crossSlope,
      movementIds, outgoing: new Set(movements.map(row => row.outgoing_lane_id)),
      phases,
      metrics: {
        binding: { lane_id: id, stop_line_id: lineId, signal_group_id: groupId, approach_distance_m: distance,
          vertical_tolerance_m: vertical, movement_ids: [...movementIds] },
        approach_arrivals: counts(flashing, permissive),
        stop_line_crossings: counts(flashing, permissive),
        first_red: { exposed: 0, observable: 0, crossed_red: 0, stayed_upstream: 0, unobservable: 0 },
        ...(hasFlashingRed ? { first_flashing_red: { stop_speed_mps: stopSpeed, stop_distance_m: stopDistance,
          exposed: 0, observable_crossings: 0, stop_observed: 0, no_stop_observed: 0, stayed_upstream: 0, unobservable: 0 } } : {}),
      },
    });
  }
  return compiled;
}

function projectFront(agent, tick, binding) {
  const east = Math.cos(agent.yaw_rad);
  const north = Math.sin(agent.yaw_rad);
  const forward = east * binding.normal[0] + north * binding.normal[1];
  const lateral = east * binding.tangent[0] + north * binding.tangent[1];
  const rise = binding.grade * forward + binding.crossSlope * lateral;
  // Project the vehicle's half-length along the local road plane.
  const half = agent.length_m / 2 / Math.hypot(1, rise);
  const x = agent.position_m[0] - binding.start[0] + half * east;
  const y = agent.position_m[1] - binding.start[1] + half * north;
  const signedDistance = x * binding.normal[0] + y * binding.normal[1];
  return {
    tick, d: Math.abs(signedDistance) <= tolerance ? 0 : signedDistance,
    across: x * binding.tangent[0] + y * binding.tangent[1], z: agent.position_m[2] + half * rise,
    facesForward: forward > tolerance, speed: Math.hypot(...agent.velocity_mps), inLane: agent.lane_id === binding.id,
  };
}

function matchesElevation(point, binding) {
  const expected = binding.start[2] + binding.crossSlope * point.across + binding.grade * point.d;
  return Math.abs(point.z - expected) <= binding.vertical + tolerance;
}

function withinWidthAndHeight(point, binding) {
  return point.across >= -tolerance && point.across <= binding.length + tolerance && matchesElevation(point, binding);
}

function boundaryHit(previous, current, target, binding) {
  const fraction = (target - previous.d) / (current.d - previous.d);
  return withinWidthAndHeight({
    d: target, across: previous.across + fraction * (current.across - previous.across),
    z: previous.z + fraction * (current.z - previous.z),
  }, binding) ? fraction : null;
}

function observedPhase(binding, from, to, gap) {
  if (gap) return { phase: "unknown", reason: "trajectory_gap" };
  const first = intervalAt(binding.phases, from);
  const last = intervalAt(binding.phases, to);
  if (!observablePhases.has(first?.state) || !observablePhases.has(last?.state)) {
    return { phase: "unknown", reason: "signal_unavailable" };
  }
  if (first !== last) return { phase: "unknown", reason: "phase_transition" };
  return { phase: first.state, signal_interval: [first.tick, first.until_tick], signal_sources: [...first.sources] };
}

function trace(tracks, agent, binding) {
  let approaches = tracks.get(agent.id);
  if (!approaches) tracks.set(agent.id, approaches = new Map());
  let pass = approaches.get(binding.id);
  if (!pass) approaches.set(binding.id, pass = { agent, binding, last: null, arrival: false, closed: false });
  return pass;
}

export async function measureSignalCompliance(scenario, bindings, { world = new ReplayWorld() } = {}) {
  const compiled = compileBindings(scenario.map, scenario.signalIntervals ?? [], bindings);
  const tracks = new Map();
  const events = [];
  const stepNs = scenario.manifest.step_ns;
  function describe(pass) {
    const { agent, binding } = pass;
    return { agent_id: agent.id, source_track_id: agent.source_track_id, agent_type: agent.type, lane_id: binding.id,
      stop_line_id: binding.lineId, signal_group_id: binding.groupId };
  }
  function emit(pass, type, previous, current, fraction, category) {
    const interval = [previous?.tick ?? null, current.tick];
    let phase = previous ? observedPhase(pass.binding, previous.tick, current.tick, current.tick - previous.tick !== 1)
      : { phase: "unknown", reason: "left_censored" };
    if (phase.phase !== "unknown" &&
      (!matchesElevation(previous, pass.binding) || !matchesElevation(current, pass.binding))) {
      phase = { phase: "unknown", reason: "elevation_discontinuity" };
    }
    pass.binding.metrics[category][phase.phase]++;
    events.push({ type, ...describe(pass), ...phase, tick_interval: interval,
      estimated_time_ns: phase.phase === "unknown" ? null : Math.round((previous.tick + fraction * (current.tick - previous.tick)) * stepNs) });
    return phase.phase;
  }
  function endRed(pass, outcome, tick, reason) {
    if (!pass.red || pass.redDone) return;
    const metrics = pass.binding.metrics.first_red;
    if (outcome !== "unobservable") metrics.observable++;
    metrics[outcome]++;
    events.push({ type: "first_red_outcome", ...describe(pass), outcome, reason,
      first_red_tick: pass.red.tick, final_tick: tick, red_signal_interval: [pass.red.window.tick, pass.red.window.until_tick] });
    pass.redDone = true;
  }
  function expose(pass, tick, window) {
    if (pass.red) return;
    pass.red = { tick, window };
    pass.binding.metrics.first_red.exposed++;
  }
  function beginFlash(pass, tick, window) {
    if (pass.flash) return;
    const { last, binding } = pass;
    const priorSignal = last && intervalAt(binding.phases, last.tick);
    const observedEntry = last?.inLane && last.facesForward && last.d <= 0 && withinWidthAndHeight(last, binding) &&
      (last.d < -binding.distance || (priorSignal !== window && observablePhases.has(priorSignal?.state)));
    pass.flash = { tick, window, complete: observedEntry && last.tick === tick - 1, lowTick: null, stop: null, done: false };
    binding.metrics.first_flashing_red.exposed++;
  }
  function endFlash(pass, outcome, tick, reason) {
    const { flash } = pass;
    if (!flash || flash.done) return;
    const metrics = pass.binding.metrics.first_flashing_red;
    metrics[outcome]++;
    if (outcome === "stop_observed" || outcome === "no_stop_observed") metrics.observable_crossings++;
    events.push({ type: "first_flashing_red_outcome", ...describe(pass), outcome, reason,
      first_flashing_red_tick: flash.tick, final_tick: tick,
      flashing_red_signal_interval: [flash.window.tick, flash.window.until_tick], stop_tick_interval: flash.stop });
    flash.done = true;
  }
  function observeFlashStop(pass, now, signal, inZone) {
    if (inZone && signal?.state === "flashing_red") beginFlash(pass, now.tick, signal);
    const { flash, last, binding } = pass;
    if (!flash || flash.done) return;
    if (!inZone || (last && last.tick !== now.tick - 1)) flash.complete = false;
    if (signal !== flash.window) {
      if (flash.complete && observablePhases.has(signal?.state)) endFlash(pass, "stayed_upstream", now.tick, "observed_through_phase_end");
      else endFlash(pass, "unobservable", now.tick, "unresolved_at_phase_end");
    } else if (inZone) {
      const metric = binding.metrics.first_flashing_red;
      if (now.d >= -metric.stop_distance_m && now.speed <= metric.stop_speed_mps) {
        if (flash.lowTick === now.tick - 1 && !flash.stop) flash.stop = [flash.lowTick, now.tick];
        flash.lowTick = now.tick;
      }
    }
  }
  function resolveFlashCrossing(pass, phase, now, signal, arrivalFraction) {
    if (phase === "flashing_red" && !pass.flash && arrivalFraction !== null) beginFlash(pass, now.tick, signal);
    const { flash } = pass;
    if (!flash || flash.done) return;
    if (phase === "flashing_red" && flash.window === signal) {
      if (flash.stop) return endFlash(pass, "stop_observed", now.tick, "stop_line_crossing");
      if (flash.complete && flash.lowTick === null) return endFlash(pass, "no_stop_observed", now.tick, "stop_line_crossing");
    }
    endFlash(pass, "unobservable", now.tick, "unresolved_at_crossing");
  }
  function observePass(pass, agent, tick) {
    if (pass.closed || !agent.valid) return;
    const { binding, last } = pass;
    const inLane = agent.lane_id === binding.id;
    const compatible = agent.movement_id == null || binding.movementIds.has(agent.movement_id);
    if (!compatible || (!inLane && agent.lane_id != null && !binding.outgoing.has(agent.lane_id))) {
      endRed(pass, "unobservable", tick, "approach_changed");
      endFlash(pass, "unobservable", tick, "approach_changed");
      pass.closed = true;
      return;
    }
    const now = projectFront(agent, tick, binding);
    const inZone = inLane && now.facesForward && now.d <= 0 && now.d >= -binding.distance && withinWidthAndHeight(now, binding);
    const signal = intervalAt(binding.phases, tick);
    if (last?.facesForward && last.d <= 0 && now.d > 0) {
      const fraction = boundaryHit(last, now, 0, binding);
      if (fraction !== null) {
        const arrivalFraction = last.d < -binding.distance ? boundaryHit(last, now, -binding.distance, binding) : null;
        if (!pass.arrival && arrivalFraction !== null) {
          emit(pass, "approach_arrival", last, now, arrivalFraction, "approach_arrivals");
        }
        const result = emit(pass, "stop_line_crossing", last, now, fraction, "stop_line_crossings");
        if (isRed(result)) expose(pass, last.tick, signal);
        if (isRed(result) && signal === pass.red?.window && !pass.red.gap) endRed(pass, "crossed_red", tick, "stop_line_crossing");
        else endRed(pass, "unobservable", tick, "unresolved_at_crossing");
        resolveFlashCrossing(pass, result, now, signal, arrivalFraction);
        pass.closed = true;
        return;
      }
    }
    if (!inLane) {
      if (pass.flash) pass.flash.complete = false;
      return;
    }
    if (!pass.arrival && inZone) {
      const fraction = last?.facesForward && last.d < -binding.distance ? boundaryHit(last, now, -binding.distance, binding) : null;
      emit(pass, "approach_arrival", fraction === null ? null : last, now, fraction, "approach_arrivals");
      pass.arrival = true;
    }
    if (pass.red && !pass.redDone) {
      if (last && tick - last.tick !== 1) pass.red.gap = true;
      if (tick >= pass.red.window.until_tick) {
        if (inZone && observablePhases.has(signal?.state) && !isRed(signal.state) && !pass.red.gap) {
          endRed(pass, "stayed_upstream", tick, "observed_through_phase_end");
        } else endRed(pass, "unobservable", tick, "unresolved_at_phase_end");
      }
    }
    if (inZone && isRed(signal?.state)) expose(pass, tick, signal);
    observeFlashStop(pass, now, signal, inZone);
    pass.last = now;
  }
  function observe({ tick, agents }) {
    for (const agent of agents) {
      if (!vehicleTypes.has(agent.type)) continue;
      const binding = agent.valid && compiled.get(agent.lane_id);
      if (binding) trace(tracks, agent, binding);
      for (const pass of tracks.get(agent.id)?.values() ?? []) observePass(pass, agent, tick);
    }
  }
  function retire(id, tick, reason) {
    for (const pass of tracks.get(id)?.values() ?? []) {
      endRed(pass, "unobservable", tick, reason);
      endFlash(pass, "unobservable", tick, reason);
    }
    tracks.delete(id);
  }
  try {
    observe(await world.reset(scenario));
    let result;
    do {
      result = await world.step();
      observe(result.observation);
      for (const event of result.events) {
        if (event.type === "despawn") retire(event.agent_id, result.observation.tick, "track_ended");
      }
    } while (!result.done);
    for (const id of tracks.keys()) retire(id, result.observation.tick, "recording_ended");
    return {
      scenario_id: scenario.manifest.scenario_id, source: scenario.manifest.source, observations: result.observation.tick + 1,
      by_approach: Object.fromEntries([...compiled].map(([id, binding]) => [id, binding.metrics])),
      events,
    };
  } finally {
    await world.close?.();
  }
}
