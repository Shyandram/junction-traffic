import { simulatedBody } from "./amit-discharge-observer.mjs";
import { comparePlanarSweeps, compilePlanarSweep } from "./planar-footprints.mjs";
import { isId, isVector, requireValid } from "./road-map.mjs";

const vehicleTypes = ["car", "motorcycle"];
const signalStates = ["red", "yellow", "green", "unknown"];
const clearanceM = 0.15;
const confirmationNs = 250_000_000;
const contextLeadNs = 500_000_000;
const maximumNeighborDistanceM = 25;
const maximumOffsetM = 4.5;
const maximumHeightDifferenceM = 0.5;
const dot = ([ax, ay], [bx, by]) => ax * bx + ay * by;
const cross = ([ax, ay], [bx, by]) => ax * by - ay * bx;
const delta = ([ax, ay], [bx, by]) => [ax - bx, ay - by];

export function amitImageLineM(points, scale) {
  requireValid(Number.isFinite(scale) && scale > 0 && Array.isArray(points) && points.length === 2 &&
    points.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)),
  "Expected an AMIT survey line in source pixels");
  return points.map(([x, y]) => [x * scale, -(y * scale) || 0, 0]);
}

export function compileAmitLaneBoundary(survey, upstream) {
  const line = amitImageLineM(survey?.line_px, survey?.meters_per_pixel);
  const [start, end] = line;
  const vector = delta(end, start);
  requireValid(dot(vector, upstream.direction_xy) > 0, "Expected the AMIT divider in the direction of travel");
  const [gateStart, gateEnd] = upstream.line_m;
  const gate = delta(gateEnd, gateStart);
  const denominator = cross(vector, gate);
  const offset = delta(gateStart, start);
  const fraction = cross(offset, gate) / denominator;
  const gateFraction = cross(offset, vector) / denominator;
  requireValid(fraction >= 0 && fraction < 1 && gateFraction >= 0 && gateFraction <= 1,
    "The AMIT divider must meet the modeled upstream gate within both lines");
  const sharedStart = [start[0] + fraction * vector[0], start[1] + fraction * vector[1], 0];
  return { line_m: line, shared_line_m: [sharedStart, end], upstream_line_fraction: gateFraction, clearance_m: clearanceM,
    confirmation_s: confirmationNs / 1e9, maximum_center_offset_m: maximumOffsetM };
}

export function createAmitLaneBoundaryObserver(line, {
  stepNs, include = () => true, body = simulatedBody, signalGroupId, captureContext = false,
} = {}) {
  requireValid(Array.isArray(line) && line.length === 2 && line.every(isVector) && line[0][2] === line[1][2],
    "Expected a planar AMIT lane divider");
  requireValid(Number.isSafeInteger(stepNs) && stepNs > 0, "Expected a positive AMIT divider observation step");
  requireValid(signalGroupId === undefined || isId(signalGroupId), "Invalid AMIT divider signal group");
  const [start, end] = line;
  const vector = delta(end, start);
  const length = Math.hypot(...vector);
  requireValid(Number.isFinite(length) && length > 0, "Expected a nonzero AMIT lane divider");
  const forward = vector.map(component => component / length);
  const normal = [-forward[1], forward[0]];
  let active = new Map();
  let previousTick = -1;
  let previousPhase;
  const tracks = new Map();
  const events = [];
  const history = captureContext ? new Map() : null;
  const historyTicks = Math.ceil(contextLeadNs / stepNs) + 1;

  function sample(agent, forContext = false) {
    const pose = body(agent);
    if (!pose || !Number.isFinite(pose.width_m) || pose.width_m <= 0 || !Number.isFinite(pose.z_m) ||
        Math.abs(pose.z_m - start[2]) > maximumHeightDifferenceM) return null;
    const front = delta(pose.front, start), rear = delta(pose.rear, start);
    const axis = delta(front, rear);
    const axisLength = Math.hypot(...axis);
    const alignment = dot(axis, forward) / axisLength;
    if (!Number.isFinite(alignment) || alignment < Math.SQRT1_2) return null;
    const frontS = dot(front, forward), rearS = dot(rear, forward);
    const s = (frontS + rearS) / 2;
    const towardLeftFront = dot(front, normal), towardLeftRear = dot(rear, normal);
    const offset = (towardLeftFront + towardLeftRear) / 2;
    const extension = forContext ? maximumNeighborDistanceM : 0;
    if (s < -extension || s > length + extension || Math.abs(offset) > maximumOffsetM) return null;
    const padding = pose.width_m * alignment / 2;
    const low = Math.min(towardLeftFront, towardLeftRear) - padding;
    const high = Math.max(towardLeftFront, towardLeftRear) + padding;
    const point = { s, offset, side: low >= clearanceM ? 1 : high <= -clearanceM ? -1 : 0, straddles: low < 0 && high > 0 };
    if (!forContext) return point;
    const bodyPadding = (pose.width_m / 2) * Math.abs(cross(axis, forward)) / axisLength;
    const velocity = agent.velocity_mps;
    return { ...point, agent_id: agent.id, type: agent.type, first: rearS - bodyPadding, last: frontS + bodyPadding,
      speed_mps: isVector(velocity) ? Math.hypot(...velocity) : null,
      body: { position_m: [(pose.front[0] + pose.rear[0]) / 2, (pose.front[1] + pose.rear[1]) / 2, pose.z_m],
        yaw_rad: Math.atan2(axis[1], axis[0]), length_m: axisLength, width_m: pose.width_m, height_m: agent.height_m ?? 1.5 } };
  }

  function crossingContext(id, timeNs, sourceSide) {
    const tick = Math.round((timeNs - contextLeadNs) / stepNs);
    const frame = history?.get(tick);
    const own = frame?.get(id);
    if (!own) return undefined;
    let source, ahead, behind;
    for (const other of frame.values()) {
      if (other === own || Math.abs(other.s - own.s) > maximumNeighborDistanceM) continue;
      if (other.offset * sourceSide > 0 && other.s >= own.s && (!source || other.s < source.s)) source = other;
      if (other.offset * sourceSide >= 0) continue;
      if (other.s >= own.s && (!ahead || other.s < ahead.s)) ahead = other;
      if (other.s < own.s && (!behind || other.s > behind.s)) behind = other;
    }
    const evidence = (other, follower = false) => other ? { agent_id: other.agent_id, type: other.type,
      gap_m: follower ? own.first - other.last : other.first - own.last, speed_mps: other.speed_mps } : null;
    return { tick, s_m: own.s, offset_m: own.offset, speed_mps: own.speed_mps, source_leader: evidence(source),
      target_leader: evidence(ahead), target_follower: evidence(behind, true) };
  }

  function auditNeighborInterval(id, tick, result) {
    const from = history.get(tick), to = history.get(tick + 1);
    const ownFrom = from?.get(id), ownTo = to?.get(id);
    if (!ownFrom || !ownTo) return;
    result.subject_intervals++;
    const own = compilePlanarSweep(ownFrom.body, ownTo.body);
    let overlap = false, inconclusive = false;
    for (const [otherId, otherFrom] of from) {
      const otherTo = to.get(otherId);
      if (otherId === id || !otherTo) continue;
      const before = otherFrom.s - ownFrom.s, after = otherTo.s - ownTo.s;
      if (Math.min(before, after) > maximumNeighborDistanceM || Math.max(before, after) < -maximumNeighborDistanceM) continue;
      const verdict = comparePlanarSweeps(own, compilePlanarSweep(otherFrom.body, otherTo.body));
      result.neighbor_pair_intervals++;
      if (verdict.status === "inconclusive") inconclusive = true;
      if (verdict.status === "overlap") {
        overlap = true;
        result.first_overlap ??= { other_agent_id: otherId, from_tick: tick, fraction: verdict.fraction };
      }
    }
    if (overlap) result.overlapping_intervals++;
    if (inconclusive) result.inconclusive_intervals++;
  }

  function update(state, point, tick, time) {
    const { track, stableSide, previous } = state;
    if (stableSide && point.straddles) track.straddles = true;
    if (stableSide && point.offset * stableSide < 0 && previous.offset * stableSide >= 0) {
      const fraction = previous.offset / (previous.offset - point.offset);
      const time_ns = Math.round(time - stepNs * (1 - fraction));
      const context = crossingContext(state.id, time_ns, stableSide);
      state.crossing = { time_ns, ...(context && { pre_crossing: context }),
        s_m: previous.s + fraction * (point.s - previous.s), ...(previousPhase && { signal_state: previousPhase }) };
      if (history) {
        state.crossing.lateral_speed_at_crossing_mps = Math.abs(point.offset - previous.offset) * 1e9 / stepNs;
        const from_tick = Math.max(0, Math.round((time_ns - contextLeadNs) / stepNs));
        const audit = { from_tick, subject_intervals: 0, neighbor_pair_intervals: 0, overlapping_intervals: 0, inconclusive_intervals: 0 };
        for (const startTick of history.keys()) {
          if (startTick >= from_tick && startTick < tick - 1) auditNeighborInterval(state.id, startTick, audit);
        }
        state.crossing.swept_neighborhood = audit;
      }
    }
    if (point.offset * stableSide >= 0) state.crossing = undefined;
    if (state.crossing?.swept_neighborhood) auditNeighborInterval(state.id, tick - 1, state.crossing.swept_neighborhood);
    if (point.side !== previous?.side) state.sideSince = time;
    state.previous = point;
    if (point.side === 0 || point.side === stableSide || time - state.sideSince < confirmationNs) return;
    if (state.crossing) {
      events.push({ agent_id: state.id, type: track.type, direction: stableSide === 1 ? "left_to_right" : "right_to_left",
        ...state.crossing, confirmed_tick: tick });
      state.crossing = undefined;
    }
    state.stableSide = point.side;
    track.eligible = true;
  }

  function observe({ tick, time_ns: time, agents, signals }) {
    requireValid(Number.isSafeInteger(tick) && tick > previousTick && Number.isSafeInteger(time) && time === tick * stepNs,
      "Expected ordered AMIT divider observation steps");
    const continuous = tick === previousTick + 1;
    let contextFrame;
    if (history) {
      contextFrame = new Map();
      for (const agent of agents) {
        const point = agent.valid === false ? null : sample(agent, true);
        if (point) contextFrame.set(agent.id, point);
      }
      history.set(tick, contextFrame);
      for (const old of history.keys()) {
        if (tick - old <= historyTicks) break;
        history.delete(old);
      }
    }
    const next = new Map();
    for (const agent of agents) {
      if (!vehicleTypes.includes(agent.type) || !include(agent)) continue;
      const point = contextFrame ? contextFrame.get(agent.id) : sample(agent);
      if (!point || point.s < 0 || point.s > length) continue;
      let track = tracks.get(agent.id);
      if (!track) tracks.set(agent.id, track = { type: agent.type });
      const prior = continuous ? active.get(agent.id) : undefined;
      if (previousPhase && prior?.stableSide) {
        const exposure = track.exposure ??= {};
        exposure[previousPhase] = (exposure[previousPhase] ?? 0) + 1;
      }
      const state = prior ?? { id: agent.id, track, stableSide: 0 };
      update(state, point, tick, time);
      next.set(agent.id, state);
    }
    for (const [id, state] of active) {
      if (state.crossing && (!continuous || !next.has(id))) state.track.censored = true;
    }
    active = next;
    previousTick = tick;
    if (signalGroupId !== undefined) {
      const state = signals?.[signalGroupId]?.state;
      previousPhase = signalStates.includes(state) ? state : "unknown";
    }
  }

  function summarizeExposure(selected, events) {
    const phases = Object.fromEntries(signalStates.map(state => [state, Object.fromEntries(vehicleTypes.map(type =>
      [type, { eligible_tracks: 0, eligible_vehicle_s: 0, crossings: 0, crossings_per_1000_vehicle_s: null }]))]));
    for (const { type, exposure } of selected) {
      for (const [phase, steps] of Object.entries(exposure ?? {})) {
        const stats = phases[phase][type];
        stats.eligible_tracks++;
        stats.eligible_vehicle_s += steps;
      }
    }
    for (const { type, signal_state } of events) phases[signal_state][type].crossings++;
    for (const phase of Object.values(phases)) {
      for (const stats of Object.values(phase)) {
        stats.eligible_vehicle_s *= stepNs / 1e9;
        if (stats.eligible_vehicle_s) stats.crossings_per_1000_vehicle_s = 1000 * stats.crossings / stats.eligible_vehicle_s;
      }
    }
    return phases;
  }

  function result(select = () => true) {
    const selected = events.filter(event => select(event.agent_id)).sort((a, b) => a.time_ns - b.time_ns);
    const by_type = Object.fromEntries(vehicleTypes.map(type => [type, { eligible_tracks: 0, tracks_with_crossing: 0,
      tracks_with_straddling: 0, tracks_with_unconfirmed_crossing: 0, crossings: 0,
      by_direction: { left_to_right: 0, right_to_left: 0 }, fraction_with_crossing: null }]));
    const crossingIds = new Set(selected.map(event => event.agent_id));
    const eligible = [];
    for (const [id, track] of tracks) {
      if (!track.eligible || !select(id)) continue;
      if (signalGroupId !== undefined) eligible.push(track);
      const counts = by_type[track.type];
      counts.eligible_tracks++;
      if (crossingIds.has(id)) counts.tracks_with_crossing++;
      if (track.straddles) counts.tracks_with_straddling++;
      if (track.censored || active.get(id)?.crossing) counts.tracks_with_unconfirmed_crossing++;
    }
    for (const { type, direction } of selected) {
      by_type[type].crossings++;
      by_type[type].by_direction[direction]++;
    }
    for (const counts of Object.values(by_type)) {
      if (counts.eligible_tracks) counts.fraction_with_crossing = counts.tracks_with_crossing / counts.eligible_tracks;
    }
    return { by_type, events: selected, ...(signalGroupId !== undefined && { by_signal_state: summarizeExposure(eligible, selected) }) };
  }

  return { observe, result };
}
