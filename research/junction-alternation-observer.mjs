import { compileDirectedLine, directedLineCrossing } from "./directed-line-observer.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { ReplayWorld } from "./replay.mjs";
import { indexIds, isId, isRecord, isVector, requireValid, validateMap } from "./road-map.mjs";
import { intervalAt, sortIntervals } from "./signal-timeline.mjs";

const EPSILON = 1e-8;
const vehicleTypes = new Set(["car", "motorcycle", "truck", "bus"]);
const unknownVehicleTypes = new Set(["other", "unknown"]);
const orderExclusions = new Set(["no_known_predecessor", "previous_approach_unavailable", "nonconflicting_predecessor"]);
const compareIds = (a, b) => a < b ? -1 : Number(a > b);

function finishGeometry(approach, incoming, outgoing, lineSpec, vertical) {
  const [a, b] = incoming.centerline_m?.slice(-2) ?? [];
  const [c, d] = outgoing.centerline_m?.slice(0, 2) ?? [];
  requireValid([a, b, c, d].every(isVector), `Expected inlet and outlet centerline geometry for ${approach.id}`);
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const inletLength = Math.hypot(dx, dy);
  const line = compileDirectedLine({ id: approach.id, line_m: lineSpec.line_m, direction_xy: [dx, dy], vertical_tolerance_m: vertical });
  const first = line.project(a), last = line.project(b);
  requireValid(last.distance - first.distance > EPSILON, `Invalid inlet grade for ${approach.id}`);
  const crossSlope = (line.z1 - line.z0) / line.length;
  const grade = (b[2] - a[2] - crossSlope * (last.along - first.along)) / (last.distance - first.distance);
  const outDx = d[0] - c[0], outDy = d[1] - c[1];
  const outletLength = Math.hypot(outDx, outDy);
  const { receiving_distance_m: distance = 5, receiving_width_m: width = outgoing.width_m } = approach;
  requireValid(Number.isFinite(distance) && distance > 0 && distance <= outletLength && Number.isFinite(width) && width > 0,
    `Invalid receiving strip for ${approach.id}`);
  const outGrade = (d[2] - c[2]) / outletLength;
  const receiving = { body: footprint({ position_m: [c[0] + outDx * distance / (2 * outletLength), c[1] + outDy * distance / (2 * outletLength)],
    yaw_rad: Math.atan2(outDy, outDx), length_m: distance, width_m: width }),
  zAt: ([x, y]) => c[2] + outGrade * Math.min(distance, Math.max(0, ((x - c[0]) * outDx + (y - c[1]) * outDy) / outletLength)) };
  return { line, grade, crossSlope, direction: [dx / inletLength, dy / inletLength], receiving };
}

function compileStudy(map, spec) {
  validateMap(map);
  requireValid(isRecord(spec) && isId(spec.id), "Expected a junction observation binding");
  const { approaches: rows, conflict_zone: zone, queue_distance_m: queueDistance = 18, max_head_distance_m: headDistance = Math.min(6, queueDistance),
    max_queue_speed_mps: maxSpeed = 1, min_queued_vehicles_per_approach: minVehicles = 1,
    vertical_tolerance_m: vertical = 0.75, unobserved_intervals: masks = [] } = spec;
  requireValid(Number.isFinite(queueDistance) && queueDistance > 0 && Number.isFinite(headDistance) && headDistance > 0 &&
    headDistance <= queueDistance && Number.isFinite(maxSpeed) && maxSpeed >= 0 && Number.isFinite(vertical) && vertical >= 0 &&
    Number.isSafeInteger(minVehicles) && minVehicles >= 1, "Invalid junction observation thresholds");
  requireValid(isRecord(zone) && isVector(zone.center_m) && [zone.length_m, zone.width_m].every(value => Number.isFinite(value) && value > 0) &&
    Number.isFinite(zone.yaw_rad ?? 0), "Invalid junction conflict zone");
  const { center_m: center, length_m, width_m, yaw_rad = 0 } = zone;
  const occupancy = { body: footprint({ position_m: center, length_m, width_m, yaw_rad }), zAt: () => center[2] };
  indexIds(rows, "junction observation approach");
  requireValid(rows.length >= 2, "Expected at least two junction observation approaches");
  const byLane = new Map();
  const approached = new Set();
  const approaches = rows.map(row => {
    const { id, movement_id: movementId, stop_line_id: lineId } = row;
    const movement = map.movements.find(item => item.id === movementId);
    const incoming = map.lanes.find(lane => lane.id === movement?.incoming_lane_id);
    const outgoing = map.lanes.find(lane => lane.id === movement?.outgoing_lane_id);
    const line = map.stop_lines.find(item => item.id === lineId);
    requireValid(incoming && outgoing && line && (line.lane_id == null || line.lane_id === incoming.id) && !byLane.has(incoming.id),
      `Invalid movement or stop-line binding for ${id}`);
    requireValid(map.movements.filter(item => item.incoming_lane_id === incoming.id).length === 1 && incoming.successors.length === 1,
      `Expected one movement on observation inlet ${incoming.id}`);
    const result = { id, movementId, inletId: incoming.id, outletId: outgoing.id,
      ...finishGeometry(row, incoming, outgoing, line, vertical), conflicts: new Set() };
    byLane.set(incoming.id, result);
    approached.add(movementId);
    return result;
  });
  for (const approach of approaches) {
    const own = map.movements.find(row => row.id === approach.movementId);
    for (const opponent of approaches) {
      if (approach === opponent) continue;
      const other = map.movements.find(row => row.id === opponent.movementId);
      if (approach.outletId === opponent.outletId || own.conflict_movement_ids?.includes(other.id) ||
          other.conflict_movement_ids?.includes(own.id)) approach.conflicts.add(opponent.id);
    }
  }
  requireValid(approaches.some(approach => approach.conflicts.size), "Expected a conflicting pair in junction observation approaches");
  requireValid(Array.isArray(masks) && masks.every(row => Number.isSafeInteger(row?.tick) && row.tick >= 0 &&
    Number.isSafeInteger(row.until_tick) && row.until_tick > row.tick), "Invalid unobserved junction intervals");
  const unobserved = masks.map(row => ({ ...row }));
  sortIntervals(unobserved, "Unobserved junction", spec.id);
  const signalIds = map.signal_groups.filter(group => group.movement_ids.some(id => approached.has(id))).map(row => row.id);
  return { id: spec.id, approaches, byLane, occupancy, queueDistance, headDistance, maxSpeed, minVehicles, vertical, unobserved, signalIds };
}

function frontPose(actor, { line, direction, grade, crossSlope }) {
  const dx = Math.cos(actor.yaw_rad), dy = Math.sin(actor.yaw_rad);
  const [x, y, z] = actor.position_m;
  const midpoint = line.project(actor.position_m), ahead = line.project([x + dx, y + dy, z]);
  const rise = crossSlope * (ahead.along - midpoint.along) + grade * (ahead.distance - midpoint.distance);
  const half = actor.length_m / 2 / Math.hypot(1, rise);
  const front = [x + dx * half, y + dy * half, z + rise * half];
  const pointElevation = line.z0 + crossSlope * midpoint.along + grade * midpoint.distance;
  return { front, ...line.project(front), facesInlet: dx * direction[0] + dy * direction[1] > 0.5,
    centerDistance: midpoint.distance,
    onLevel: Math.abs(z - pointElevation) <= line.vertical_tolerance_m + EPSILON };
}

function usable(actor) {
  return actor.valid === true && isVector(actor.position_m) && isVector(actor.velocity_mps) && Number.isFinite(actor.yaw_rad) &&
    Number.isFinite(actor.length_m) && actor.length_m > 0 && Number.isFinite(actor.width_m) && actor.width_m > 0;
}

function snapshot(frame, study, previous) {
  const { tick, time_ns, agents, signals, closed_lane_ids = [] } = frame;
  const tracks = new Map(), relevant = new Set(), occupied = new Set();
  const queues = new Map(study.approaches.map(a => [a.id, { head: null, slow: 0, blocked: closed_lane_ids.includes(a.outletId) }]));
  let invalid = false;
  for (const actor of agents) {
    if (!usable(actor)) {
      invalid = true;
      continue;
    }
    const approach = vehicleTypes.has(actor.type) ? study.byLane.get(actor.lane_id) : undefined;
    const body = footprint(actor);
    const overlaps = region => Math.abs(actor.position_m[2] - region.zAt(actor.position_m)) <= study.vertical + EPSILON &&
      footprintsOverlap(region.body, body);
    if (overlaps(study.occupancy)) {
      occupied.add(actor.id);
      relevant.add(actor.id);
    }
    for (const candidate of study.approaches) if (overlaps(candidate.receiving)) {
      queues.get(candidate.id).blocked = true;
      relevant.add(actor.id);
    }
    const pose = approach && frontPose(actor, approach);
    tracks.set(actor.id, { actor, approach, pose });
    if (!pose?.facesInlet || !pose.onLevel || pose.along < -EPSILON || pose.along > approach.line.length + EPSILON ||
        pose.distance > 0 || pose.distance < -study.queueDistance) continue;
    relevant.add(actor.id);
    const queue = queues.get(approach.id);
    if (Math.hypot(...actor.velocity_mps) <= study.maxSpeed) queue.slow++;
    const head = queue.head;
    if (!head || pose.distance > head.distance + EPSILON) queue.head = { ids: new Set([actor.id]), distance: pose.distance };
    else if (Math.abs(pose.distance - head.distance) <= EPSILON) head.ids.add(actor.id);
  }
  const localCut = !!previous && ([...previous.relevant].some(id => !tracks.has(id)) || [...relevant].some(id => !previous.tracks.has(id)));
  const masked = !!intervalAt(study.unobserved, tick);
  const unsignalized = study.signalIds.every(id => signals?.[id]?.state === "off");
  const ready = new Set();
  for (const [id, queue] of queues) {
    if (queue.head?.distance >= -study.headDistance && queue.slow >= study.minVehicles && !queue.blocked) ready.add(id);
  }
  return { tick, time_ns, tracks, relevant, queues, ready, occupied, invalid, masked, localCut, unsignalized };
}

function findPassages(previous, current, seen) {
  const events = [];
  for (const [id, first] of previous.tracks) {
    const { approach, pose } = first, second = current.tracks.get(id)?.actor;
    if (!approach || !pose.onLevel || !pose.facesInlet || pose.distance > 0 || !second ||
        second.type !== first.actor.type || second.source_track_id !== first.actor.source_track_id || seen.get(approach.id).has(id)) continue;
    if ((second.movement_id !== undefined && second.movement_id !== approach.movementId) ||
        (second.lane_id != null && second.lane_id !== approach.inletId && second.lane_id !== approach.outletId)) continue;
    const next = frontPose(second, approach);
    if (!next.onLevel || next.centerDistance < pose.centerDistance - EPSILON) continue;
    const pass = directedLineCrossing(pose.front, next.front, approach.line);
    if (!pass) continue;
    seen.get(approach.id).add(id);
    events.push({ agent_id: id, source_track_id: second.source_track_id ?? id, agent_type: second.type, approach_id: approach.id,
      tick_interval: [previous.tick, current.tick], estimated_time_ns: previous.time_ns + Math.round(pass.ratio * (current.time_ns - previous.time_ns)) });
  }
  return events.sort((a, b) => a.estimated_time_ns - b.estimated_time_ns || compareIds(a.agent_id, b.agent_id));
}

function classify(event, previous, predecessor, study, exclusion) {
  const approach = study.approaches.find(row => row.id === event.approach_id);
  const { queues, ready } = previous;
  const competitors = [...ready].filter(id => approach.conflicts.has(id));
  const own = queues.get(approach.id);
  let reason = exclusion;
  if (!reason) {
    if (previous.occupied.size) reason = "junction_occupied";
    else if (own.blocked) reason = "outlet_blocked";
    else if (!ready.has(approach.id) || !own.head.ids.has(event.agent_id)) reason = "head_not_waiting";
    else if (!competitors.length) reason = "no_competing_queue";
    else if (predecessor === null) reason = "no_known_predecessor";
    else if (!ready.has(predecessor)) reason = "previous_approach_unavailable";
    else if (predecessor !== approach.id && !approach.conflicts.has(predecessor)) reason = "nonconflicting_predecessor";
  }
  return { ...event, previous_approach_id: predecessor, competing_approach_ids: competitors,
    ...(reason === "coverage_gap" && { estimated_time_ns: null }),
    blocked_approach_ids: [...queues].filter(([, queue]) => queue.blocked).map(([id]) => id),
    contested: reason === null || orderExclusions.has(reason),
    outcome: reason ? "excluded" : predecessor === approach.id ? "repeated_approach" : "alternated", reason };
}

/** Count completed release choices from geometry, with a separate record of excluded passages. */
export function createJunctionAlternationObserver(map, binding, { step_ns: stepNs } = {}) {
  requireValid(Number.isSafeInteger(stepNs) && stepNs > 0, "Expected positive junction observation step_ns");
  const study = compileStudy(map, binding);
  const seen = new Map(study.approaches.map(a => [a.id, new Set()]));
  const passages = [];
  const coverage = { frames: 0, invalid_pose_frames: 0, masked_frames: 0, local_track_cut_intervals: 0,
    discontinuous_intervals: 0, controlled_signal_frames: 0, unmatched_vehicle_entries: 0, clear_competing_queue_frames: 0 };
  let previous, predecessor = null;
  function observe(frame) {
    const { tick, time_ns } = frame;
    requireValid(Number.isSafeInteger(tick) && tick >= 0 && tick > (previous?.tick ?? -1) &&
      Number.isSafeInteger(time_ns) && time_ns >= 0 && time_ns > (previous?.time_ns ?? -1), "Expected increasing junction observations");
    indexIds(frame.agents, "junction observation agent");
    const current = snapshot(frame, study, previous);
    coverage.frames++;
    if (current.invalid) coverage.invalid_pose_frames++;
    if (current.masked) coverage.masked_frames++;
    if (current.localCut) coverage.local_track_cut_intervals++;
    if (!current.unsignalized) coverage.controlled_signal_frames++;
    if (current.unsignalized && !current.occupied.size && !current.invalid && !current.masked && !current.localCut &&
        study.approaches.some(a => current.ready.has(a.id) && [...a.conflicts].some(id => current.ready.has(id)))) {
      coverage.clear_competing_queue_frames++;
    }
    if (previous) {
      const continuous = current.tick === previous.tick + 1 && current.time_ns - previous.time_ns === stepNs;
      if (!continuous) coverage.discontinuous_intervals++;
      const events = continuous ? findPassages(previous, current, seen) : [];
      const unmatched = [...current.occupied].filter(id => {
        const { type } = current.tracks.get(id).actor;
        return !previous.occupied.has(id) && (vehicleTypes.has(type) || unknownVehicleTypes.has(type)) &&
          !previous.tracks.get(id)?.approach && !events.some(event => event.agent_id === id);
      }).length;
      coverage.unmatched_vehicle_entries += unmatched;
      const exclusion = !current.unsignalized || !previous.unsignalized ? "controlled_or_unknown_signal" :
        !continuous || current.masked || previous.masked || current.invalid || previous.invalid || current.localCut || unmatched ? "coverage_gap" :
          events.length > 1 ? "simultaneous_passages" : null;
      if (exclusion) predecessor = null;
      for (const event of events) passages.push(classify(event, previous, predecessor, study, exclusion));
      if (!exclusion && events.length === 1) predecessor = events[0].approach_id;
    }
    previous = current;
  }
  function result() {
    const counters = () => ({ observed_passages: 0, contested_passages: 0, eligible_decisions: 0, alternated: 0, repeated_approach: 0 });
    const overall = counters();
    const breakdown = Object.fromEntries(study.approaches.map(({ id }) => [id, counters()]));
    const types = new Map();
    const excluded = {};
    for (const { approach_id: id, agent_type: type, contested, outcome, reason } of passages) {
      if (!types.has(type)) types.set(type, counters());
      for (const count of [overall, breakdown[id], types.get(type)]) {
        count.observed_passages++;
        if (contested) count.contested_passages++;
        if (!reason) {
          count.eligible_decisions++;
          count[outcome]++;
        }
      }
      if (reason) excluded[reason] = (excluded[reason] ?? 0) + 1;
    }
    const rate = overall.eligible_decisions ? overall.alternated / overall.eligible_decisions : null;
    return { method: "junction-alternation-observation-v1", junction_id: study.id, ...overall, alternation_rate: rate,
      observation_settings: { queue_distance_m: study.queueDistance, max_head_distance_m: study.headDistance,
        max_queue_speed_mps: study.maxSpeed, min_queued_vehicles_per_approach: study.minVehicles, vertical_tolerance_m: study.vertical },
      by_approach: breakdown, by_vehicle_type: Object.fromEntries(types), excluded, coverage: { ...coverage }, passages: structuredClone(passages) };
  }
  return { observe, result };
}

export async function measureJunctionAlternation(scenario, binding, { world = new ReplayWorld() } = {}) {
  const observer = createJunctionAlternationObserver(scenario.map, binding, { step_ns: scenario.manifest.step_ns });
  try {
    observer.observe(await world.reset(scenario));
    let frame;
    do {
      frame = await world.step();
      observer.observe(frame.observation);
    } while (!frame.done);
    return { scenario_id: scenario.manifest.scenario_id, source: scenario.manifest.source, ...observer.result() };
  } finally {
    await world.close?.();
  }
}
