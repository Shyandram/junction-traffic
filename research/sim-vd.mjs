import { compileDirectedLine, directedLineCrossing, inferredFront } from "./directed-line-observer.mjs";
import { indexIds, isId, isVector, requireValid, validateMap } from "./road-map.mjs";

const SECOND_NS = 1e9;
const MINUTE_NS = 60 * SECOND_NS;
const GEOMETRY_TOLERANCE_M = 1e-8;

function crossesCenterline(centerline, { line_m, direction_xy, vertical_tolerance_m = 0.5 }) {
  const [[x0, y0, z0], [x1, y1, z1]] = line_m;
  const length = Math.hypot(x1 - x0, y1 - y0);
  const tx = (x1 - x0) / length;
  const ty = (y1 - y0) / length;
  const directionLength = Math.hypot(...direction_xy);
  const orientation = Math.sign(-ty * (direction_xy[0] / directionLength) + tx * (direction_xy[1] / directionLength));

  function project([x, y, z]) {
    const rx = x - x0;
    const ry = y - y0;
    const distance = (-rx * ty + ry * tx) * orientation;
    return { along: rx * tx + ry * ty, distance: Math.abs(distance) <= GEOMETRY_TOLERANCE_M ? 0 : distance, z };
  }

  function withinLine(before, after) {
    if (!Number.isFinite(before.distance) || !Number.isFinite(after.distance)) return false;
    const span = after.distance - before.distance;
    const fraction = Number.isFinite(span) ? -before.distance / span :
      (-before.distance / 2) / (after.distance / 2 - before.distance / 2);
    const along = before.along * (1 - fraction) + after.along * fraction;
    if (!Number.isFinite(along) || along < -GEOMETRY_TOLERANCE_M || along > length + GEOMETRY_TOLERANCE_M) return false;
    const detectorFraction = Math.max(0, Math.min(1, along / length));
    const detectorZ = z0 * (1 - detectorFraction) + z1 * detectorFraction;
    const laneZ = before.z * (1 - fraction) + after.z * fraction;
    return Math.abs(laneZ - detectorZ) <= vertical_tolerance_m + GEOMETRY_TOLERANCE_M;
  }

  let before = project(centerline[0]);
  let lastSide = 0;
  for (let index = 1; index < centerline.length; index++) {
    const after = project(centerline[index]);
    // Evaluate an interior vertex on departure to distinguish a crossing from a touch.
    // At the lane's terminal point, an approach in the correct direction suffices.
    const approaches = before.distance < 0 && (after.distance > 0 || (after.distance === 0 && index === centerline.length - 1));
    const departs = before.distance === 0 && after.distance > 0 && lastSide <= 0;
    if ((approaches || departs) && withinLine(before, after)) return true;
    if (before.distance !== 0) lastSide = Math.sign(before.distance);
    before = after;
  }
  return false;
}

function compileDetectors(map, bindings) {
  validateMap(map);
  const lanesById = new Map(map.lanes.map(lane => [lane.id, lane]));
  indexIds(bindings, "virtual detector");
  requireValid(bindings.length > 0, "Expected at least one virtual detector");
  const groups = new Map();
  const detectors = bindings.map(({ id, lanes }) => {
    indexIds(lanes, `virtual detector ${id} lane`);
    requireValid(lanes.length > 0, `Expected lanes for virtual detector ${id}`);
    const boundLanes = new Set();
    return { id, lanes: lanes.map(({ id: lane, lane_id, line_m, direction_xy, vertical_tolerance_m }) => {
      requireValid(lanesById.has(lane_id), `Unknown map lane ${lane_id} for virtual detector ${id}`);
      requireValid(!boundLanes.has(lane_id), `Duplicate map lane ${lane_id} for virtual detector ${id}`);
      boundLanes.add(lane_id);
      if (!groups.has(lane_id)) groups.set(lane_id, { lines: [], missing: new Map(), previousInvalid: false });
      const group = groups.get(lane_id);
      const lineId = JSON.stringify([id, lane]);
      const geometry = { id: lineId, line_m, direction_xy, vertical_tolerance_m };
      group.lines.push({ detector: id, lane, geometry, line: compileDirectedLine(geometry) });
      return { id: lane, lane_id, lineId };
    }) };
  });
  for (const [laneId, group] of groups) {
    const { centerline_m: centerline } = lanesById.get(laneId);
    requireValid(Array.isArray(centerline) && centerline.length >= 2 && [...centerline].every(isVector),
      `Invalid centerline for virtual detector map lane ${laneId}`);
    for (const { geometry, line } of group.lines) {
      requireValid(crossesCenterline(centerline, geometry),
        `Virtual detector line ${line.id} must cross the directed centerline of map lane ${laneId}`);
    }
  }
  return { detectors, groups, lanesById };
}

function addCoverage(bucket, start, end) {
  for (let cursor = start; cursor < end;) {
    const minute = Math.floor(cursor / MINUTE_NS);
    const until = Math.min(end, (minute + 1) * MINUTE_NS);
    bucket.set(minute, (bucket.get(minute) ?? 0) + (until - cursor));
    cursor = until;
  }
}

function accumulator() {
  return { byClass: new Map([["car", 0], ["motorcycle", 0], ["other", 0]]), count: 0, speedSamples: 0, meanSpeed: 0 };
}

function summarizeCrossings(groups, end) {
  const byLine = new Map();
  for (const group of groups.values()) {
    for (const { line } of group.lines) for (const { time_ns, type, speed_mps } of line.crossings.values()) {
      if (time_ns >= end) continue;
      if (!byLine.has(line.id)) byLine.set(line.id, new Map());
      const minutes = byLine.get(line.id);
      const minute = Math.floor(time_ns / MINUTE_NS);
      if (!minutes.has(minute)) minutes.set(minute, accumulator());
      const bin = minutes.get(minute);
      bin.count++;
      bin.byClass.set(type, (bin.byClass.get(type) ?? 0) + 1);
      if (speed_mps !== null) {
        bin.speedSamples++;
        bin.meanSpeed += (speed_mps - bin.meanSpeed) / bin.speedSamples;
      }
    }
  }
  return byLine;
}

function observeCrossings(groups, id, before, after, start, end) {
  if (before.type !== after.type) return;
  const sameLane = before.lane === after.lane;
  if (!sameLane && before.target !== after.lane) return;
  const otherLane = sameLane ? after.target ?? before.target : after.lane;
  const first = groups.get(before.lane), other = otherLane === before.lane ? undefined : groups.get(otherLane);
  if (!first && !other) return;
  const crossings = new Map();
  for (const group of [first, other]) {
    for (const { detector, line } of group?.lines ?? []) {
      const pass = directedLineCrossing(before.point, after.point, line);
      if (!pass) continue;
      const { ratio, lineRatio } = pass;
      const offset = Math.abs(lineRatio - 0.5) * line.length;
      const prior = crossings.get(detector);
      // Prefer the first intersection. At a shared edge prefer the nearest line center, then the source lane.
      if (!prior || ratio < prior.ratio || (ratio === prior.ratio && offset < prior.offset)) {
        crossings.set(detector, { line, ratio, offset });
      }
    }
  }
  for (const { line, ratio } of crossings.values()) {
    if (line.crossings.has(id)) continue;
    const speed_mps = before.speed === null || after.speed === null ? null : before.speed * (1 - ratio) + after.speed * ratio;
    line.crossings.set(id, { agent_id: id, type: after.type, time_ns: start + Math.round((end - start) * ratio), speed_mps });
  }
}

/** Measure a front-bumper passage per vehicle and virtual lane line in half-open scene minutes. */
export function createSimVdObserver({ manifest, map }, bindings, { duration_s } = {}) {
  const { step_ns: stepNs, duration_ticks: durationTicks } = manifest;
  const end = duration_s === undefined ? durationTicks * stepNs : Math.round(duration_s * SECOND_NS);
  requireValid(Number.isSafeInteger(stepNs) && stepNs > 0 && Number.isSafeInteger(end) && end > 0 &&
    (duration_s === undefined ? Number.isSafeInteger(durationTicks) && durationTicks > 0 : Number.isFinite(duration_s)),
    "Invalid virtual detector scene clock or duration");
  const { detectors, groups, lanesById } = compileDetectors(map, bindings);
  const movementIds = new Set(map.movements.map(movement => movement.id));
  const coverage = new Map();
  let previousLanes = new Map();
  let previousSamples = new Map();
  let previousUnassigned = false;
  let origin;
  let previousTick = -1;

  function step({ tick, time_ns, agents }) {
    const elapsed = tick * stepNs;
    requireValid(Number.isSafeInteger(tick) && tick > previousTick && Number.isSafeInteger(elapsed),
      "Expected increasing virtual detector observation ticks");
    requireValid(Number.isSafeInteger(time_ns) && time_ns >= 0 && (origin === undefined || time_ns - elapsed === origin),
      "Virtual detector observation clock does not match the scene step");
    indexIds(agents, "virtual detector observation agent");
    const continuous = previousTick >= 0 && tick === previousTick + 1;
    const start = previousTick * stepNs;
    const invalidLanes = new Set();
    const currentLanes = new Map();
    const currentSamples = new Map();
    let unassigned = false;
    for (const agent of agents) {
      if (!isId(agent.type) || agent.type === "pedestrian") continue;
      const assigned = lanesById.has(agent.lane_id);
      const onConnection = movementIds.has(agent.movement_id) ||
        (lanesById.has(agent.from_lane_id) && lanesById.has(agent.to_lane_id));
      if (!assigned && onConnection) continue;
      const laneId = assigned ? agent.lane_id : continuous ? previousLanes.get(agent.id) : undefined;
      if (laneId === undefined) {
        unassigned = true;
        continue;
      }
      currentLanes.set(agent.id, laneId);
      const front = assigned && agent.valid === true ? inferredFront(agent) : null;
      if (!front || !front.every(Number.isFinite)) {
        if (groups.has(laneId)) invalidLanes.add(laneId);
        continue;
      }
      const target = agent.lane_change?.target_lane_id;
      const sample = { lane: laneId, target: lanesById.has(target) ? target : undefined, type: agent.type,
        point: [...front, agent.position_m[2]], speed: isVector(agent.velocity_mps) ? Math.hypot(...agent.velocity_mps) : null };
      currentSamples.set(agent.id, sample);
      const before = continuous && previousSamples.get(agent.id);
      if (before) observeCrossings(groups, agent.id, before, sample, start, elapsed);
    }

    const observable = continuous && !unassigned && !previousUnassigned;
    const until = Math.min(elapsed, end);
    if (observable) addCoverage(coverage, start, until);
    for (const [laneId, group] of groups) {
      const invalid = invalidLanes.has(laneId);
      if (observable && (invalid || group.previousInvalid)) addCoverage(group.missing, start, until);
      group.previousInvalid = invalid;
    }
    origin ??= time_ns - elapsed;
    previousTick = tick;
    previousLanes = currentLanes;
    previousSamples = currentSamples;
    previousUnassigned = unassigned;
  }

  function result() {
    const byLine = summarizeCrossings(groups, end);
    const empty = accumulator();
    return Array.from({ length: Math.ceil(end / MINUTE_NS) }, (_, minute_index) => {
      const observedNs = coverage.get(minute_index) ?? 0;
      return {
        minute_index,
        start_s: minute_index * 60,
        end_s: Math.min((minute_index + 1) * MINUTE_NS, end) / SECOND_NS,
        coverage_s: observedNs / SECOND_NS,
        complete: observedNs === MINUTE_NS,
        detectors: detectors.map(({ id, lanes }) => ({ id, lanes: lanes.map(({ id, lane_id, lineId }) => {
          const laneNs = observedNs - (groups.get(lane_id).missing.get(minute_index) ?? 0);
          const complete = laneNs === MINUTE_NS;
          const { byClass, count, speedSamples, meanSpeed } = byLine.get(lineId)?.get(minute_index) ?? empty;
          return { id, lane_id, volume: complete ? count : null,
            volume_by_class: Object.fromEntries(byClass), speed_kph: complete && speedSamples ? meanSpeed * 3.6 : null,
            occupancy_pct: null, coverage_s: laneNs / SECOND_NS, complete, observed_count: count,
            speed_sample_count: speedSamples };
        }) })),
      };
    });
  }

  function passages({ includeSpeed = false } = {}) {
    return [...groups.values()].flatMap(group => group.lines.flatMap(({ detector, lane, line }) =>
      [...line.crossings.values()].filter(row => row.time_ns < end).map(({ time_ns, agent_id, speed_mps }) =>
        ({ detector_id: detector, lane_id: lane, agent_id, time_ns, ...(includeSpeed && { speed_mps }) })))).sort((a, b) => a.time_ns - b.time_ns);
  }

  return { step, result, passages };
}
