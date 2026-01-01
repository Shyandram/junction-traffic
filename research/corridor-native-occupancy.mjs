import { nativeCore } from "../physics/native-core.js";
import { visitRouteSections } from "./route-geometry.mjs";

const nativeProjection = nativeCore?.projectRouteOccupancy;
const nativeBatchProjection = nativeCore?.projectRouteOccupancyBatch;
if (nativeCore && typeof nativeProjection !== "function") throw new Error("Rebuild JUNCTION_NATIVE_CORE to enable projectRouteOccupancy");
if (nativeCore && typeof nativeCore.createRoadOccupancyIndex !== "function") throw new Error("Rebuild JUNCTION_NATIVE_CORE to enable the road occupancy index");
if (nativeCore && typeof nativeCore.nearestRoadRoute !== "function") throw new Error("Rebuild JUNCTION_NATIVE_CORE to enable route occupancy queries");
if (nativeCore && nativeCore.nearestRoadRouteRaw !== true) throw new Error("Rebuild JUNCTION_NATIVE_CORE: nearestRoadRoute must return the raw gap (A4)");
if (nativeCore && typeof nativeBatchProjection !== "function") throw new Error("Rebuild JUNCTION_NATIVE_CORE to enable batched occupancy projection");

const roadStride = 9;
const queryStride = 7; // ABI 3 (C-MZ1 MZ-6, spec section 8): the visible limit column
const centeredJobStride = 33; // ABI 3: the Member column
const centeredResultStride = 17;
const noCredits = new Float64Array(0);
const roadSteps = new WeakMap();

function indexKey(keys, value) {
  let key = keys.get(value);
  if (key === undefined) keys.set(value, key = keys.size);
  return key;
}

function ownerKey(step, id) {
  const key = indexKey(step.owners, id);
  // a road-incident interval (ruling 1b-Y) has no owner id (null): the native label list holds strings only, so it carries "" and `nativeRoadFiltering` reads it back as null
  if (key === step.ownerLabels.length) step.ownerLabels.push(id ?? "");
  return key;
}

export function createNativeRoadOccupancy() {
  return nativeCore ? { handle: nativeCore.createRoadOccupancyIndex(), owners: new Map(), ownerLabels: [], segments: new Map(),
    pending: new Float64Array(16 * roadStride), used: 0, current: null, sections: [],
    query: new Float64Array(8 * queryStride), credits: noCredits } : null;
}

export function beginRoadOccupancy(seed, step) {
  if (!step) return new Map(Array.from(seed, ([segment, intervals]) => [segment, [...intervals]]));
  const occupied = new Map();
  nativeCore.resetRoadOccupancyIndex(step.handle);
  step.owners.clear();
  step.ownerLabels.length = 0;
  step.segments.clear();
  step.used = 0;
  step.current = occupied;
  roadSteps.set(occupied, step);
  for (const [segment, intervals] of seed) {
    if (!intervals.length) occupied.set(segment, []);
    for (const interval of intervals) appendRoadOccupancy(occupied, segment, interval);
  }
  return occupied;
}

function roadIndex(occupied) {
  if (!nativeCore) return null;
  const step = roadSteps.get(occupied);
  return step?.current === occupied ? step : null;
}

function mirrorRoadOccupancy(occupied, segment, interval) {
  let intervals = occupied.get(segment);
  if (!intervals) occupied.set(segment, intervals = []);
  intervals.push(interval);
}

export function appendRoadOccupancy(occupied, segment, interval) {
  mirrorRoadOccupancy(occupied, segment, interval);
  const step = roadIndex(occupied);
  if (step) pendRoadOccupancy(step, segment, interval);
}

function pendRoadOccupancy(step, segment, interval) {
  if (step.used + roadStride > step.pending.length) {
    const larger = new Float64Array(step.pending.length * 2);
    larger.set(step.pending);
    step.pending = larger;
  }
  const { pending, used, segments } = step;
  pending[used] = indexKey(segments, segment);
  pending[used + 1] = ownerKey(step, interval.id);
  pending[used + 2] = interval.from;
  pending[used + 3] = interval.until;
  pending[used + 4] = interval.min_lateral_m;
  pending[used + 5] = interval.max_lateral_m;
  pending[used + 6] = Number(Boolean(interval.curveEnvelope));
  pending[used + 7] = Number(interval.type === "car");
  pending[used + 8] = Number.isFinite(interval.speed_mps) ? interval.speed_mps : NaN;
  step.used += roadStride;
}

/**
 * C-MZ1 MZ-6 (spec 5.7 (3) and section 8): packs every segment's rows sorted by `compare` (from, then the owner key) before the visibility boundary, in place: the JS
 * arrays are sorted (stable) and the native index is rebuilt from them in the same order, so a nearest-row tie (the first index of equal gaps) never depends on the
 * order in which the bodies wrote their step-start rows.
 */
export function repackRoadOccupancy(occupied, compare) {
  for (const intervals of occupied.values()) intervals.sort(compare);
  const step = roadIndex(occupied);
  if (!step) return;
  nativeCore.resetRoadOccupancyIndex(step.handle);
  step.owners.clear();
  step.ownerLabels.length = 0;
  step.segments.clear();
  step.used = 0;
  for (const [segment, intervals] of occupied) for (const interval of intervals) pendRoadOccupancy(step, segment, interval);
}

function flushRoadOccupancy(step) {
  if (step.used) {
    nativeCore.reserveRoadIntervals(step.handle, step.pending.subarray(0, step.used));
    step.used = 0;
  }
}

export function hasNativeRoadOccupancy(occupied) {
  return !!roadIndex(occupied);
}

export function nativeRoadFiltering(road, segment, agent, settings, station, dt) {
  const step = roadIndex(road);
  if (!step) return null;
  flushRoadOccupancy(step);
  const packet = step.filtering ??= { config: new Float64Array(19), result: new Float64Array(5) };
  const { width_m, side, start_s_m, end_s_m, return_margin_m, edge_clearance_m, lateral_clearance_m,
    longitudinal_clearance_m, max_lateral_speed_mps, max_filter_speed_mps, lookahead_m, min_speed_advantage_mps } = settings;
  packet.config.set([width_m, side === "left" ? 1 : -1, start_s_m, end_s_m, return_margin_m, edge_clearance_m, lateral_clearance_m,
    longitudinal_clearance_m, max_lateral_speed_mps, max_filter_speed_mps, lookahead_m,
    min_speed_advantage_mps, station, agent.length_m, agent.width_m, agent.speed_mps,
    agent.cruise_mps ?? max_filter_speed_mps, agent.offset_m ?? 0, dt]);
  nativeCore.chooseMotorcycleFiltering(step.handle, indexKey(step.segments, segment), ownerKey(step, agent.id),
    step.owners.get(agent.leader_id) ?? -1, step.ownerLabels, packet.config, packet.result);
  const [offset_m, leaderKey, completed, gate_gap_m, speed_limit_mps] = packet.result;
  return { offset_m, leader_id: leaderKey < 0 ? null : step.ownerLabels[leaderKey] || null,
    pass_completed: completed === 1, gate_gap_m, speed_limit_mps };
}

// ABI 3 (C-MZ1 MZ-6, spec section 8): `visible` (optional) maps a segment to its boundary row count `visible_n`; a member's query searches only the rows below it.
// Without it every row is searched (+Infinity), as before ABI 3.
function packRoadSections(step, route, from, until, lateral, visible) {
  const required = route.parts.length * queryStride;
  if (step.query.length < required) step.query = new Float64Array(Math.max(required, step.query.length * 2));
  let count = 0;
  visitRouteSections(route, from, until, ({ offset, segment }) => {
    const key = step.segments.get(segment);
    if (key === undefined) return;
    const bound = lateral?.segment === segment ? lateral : undefined;
    const row = count * queryStride;
    step.query[row] = key;
    step.query[row + 1] = offset;
    step.query[row + 2] = bound?.min ?? NaN;
    step.query[row + 3] = bound?.max ?? NaN;
    step.query[row + 4] = bound?.clearance ?? 0;
    step.query[row + 5] = Number(Boolean(bound?.curve));
    step.query[row + 6] = visible ? visible.get(segment) ?? 0 : Infinity; // a member sees no row of a segment that had none at the boundary
    step.sections[count++] = segment;
  });
  step.sections.length = count;
  return count;
}

function packCredits(step, creditedAtStart) {
  if (!creditedAtStart?.size) return noCredits;
  if (step.credits.length < creditedAtStart.size) step.credits = new Float64Array(creditedAtStart.size);
  let count = 0;
  for (const id of creditedAtStart) {
    const owner = step.owners.get(id);
    if (owner !== undefined) step.credits[count++] = owner;
  }
  return step.credits.subarray(0, count);
}

export function nativeRoadClearance(occupied, route, id, front, horizon, gap, tolerance, lateral, creditedAtStart, visible) {
  const step = roadIndex(occupied);
  const count = packRoadSections(step, route, front, front + horizon + gap, lateral, visible);
  if (!count) return { room: Infinity };
  flushRoadOccupancy(step);
  const credits = packCredits(step, creditedAtStart);
  const { sectionIndex, intervalIndex, room, raw } = nativeCore.nearestRoadRoute(step.handle, step.query, count, credits,
    ownerKey(step, id), front, gap, tolerance);
  const leader = sectionIndex < 0 ? undefined : occupied.get(step.sections[sectionIndex])[intervalIndex];
  // A4: raw is the C++ search's own distance to the leader's rear (offset + from - front), as JS roomAhead forms it; room + gap rounds differently
  return { room: Math.max(0, room), leader, raw };
}

export function nativeRoadAdmissionBlocked(occupied, route, rear, front, gap, tolerance, lateral) {
  const step = roadIndex(occupied);
  const count = packRoadSections(step, route, Math.max(0, rear - gap), front + gap, lateral);
  if (!count) return false;
  flushRoadOccupancy(step);
  return nativeCore.roadRouteAdmissionBlocked(step.handle, step.query, count, rear, front, gap, tolerance);
}

export function advanceNativeCenteredBatch(occupied, agents, dt, tolerance, slots, traffic, limitsFor) {
  const step = roadIndex(occupied);
  if (!step || !agents.length) return null;
  if (typeof nativeCore.advanceCenteredRoadBatch !== "function" || nativeCore.centeredRoadJobStride !== centeredJobStride ||
      nativeCore.centeredRoadResultStride !== centeredResultStride) {
    throw new Error("Rebuild JUNCTION_NATIVE_CORE for the current centered road batch layout");
  }
  flushRoadOccupancy(step);
  const packet = step.centered ??= {
    geometry: new Float64Array(0), leaders: new Float64Array(0), jobs: new Float64Array(0),
    receiving: new Float64Array(0), gates: new Float64Array(0), movementOwners: new Float64Array(0),
    conflicts: new Float64Array(0), reservations: new Float64Array(0), paths: new Float64Array(0), pathStates: new Float64Array(0),
    merges: new Float64Array(0), mergeStates: new Float64Array(0),
    results: new Float64Array(0), sweeps: new Float64Array(0),
  };
  const { reservations, movementProgress, movementClearances, followerExitLengths, followerExitCredits, trackedMovements, permits,
    pathConflicts, pathOwners, pathEntries, mergeGuard, mergeOwners, mergeEntries, occupancyFiltering, members } = traffic;
  // ABI 3 (C-MZ1 MZ-6, spec 5.7 (4) and 8): `members` (optional) maps a component member's id to its visibility (segment -> boundary row count `visible_n`). A member's
  // job gets its own part rows with those limits (VisibleLimit) and Member 1; every other job shares its route's part rows with VisibleLimit +Infinity and Member 0.
  const ownerStride = nativeCore.centeredRoadOwnerStride ?? 4;
  if (ownerStride !== 5 && (ownerStride !== 4 || followerExitCredits)) {
    throw new Error("Rebuild JUNCTION_NATIVE_CORE for the current movement owner layout");
  }
  const partStride = 7, jobStride = centeredJobStride, resultStride = centeredResultStride, sweepStride = 3, gateStride = 10, conflictStride = 2,
    reservationStride = 5, pathStride = 6, mergeStride = 8; // Ruling 1b-AF: a Rank column on the path and merge rows; C-AF2 StartHeld (C-AQ5: 2 = the hold lifted) and C-AQ2 SeamLine on the merge rows
  const boundaryHoldFlag = 1, boundaryExitFlag = 2, gateHoldFlag = 4, downstreamHoldFlag = 8, conflictHoldFlag = 16, pathHoldFlag = 32;
  const mergeQueueFlag = 64, mergeYieldFlag = 128, zipperPaceFlag = 256;
  const failureHoldFlag = 512, startHeldFlag = 1024, overrunFlag = 2048, gapIntrusionFlag = 4096;
  const brakingColumn = 8;
  let geometryEnd = 0, leaderEnd = 0, gateEnd = 0, reservationEnd = 0, sweepCapacity = 0;
  const routes = new Map(), segmentRanges = new Map();
  const movementKeys = new Map(), conflictRanges = new Map();
  const movementOwners = [], conflicts = [];
  const pathKeys = new Map(), paths = [], pathStates = [];
  const pathTargets = () => [...pathKeys.keys()], mergeTargets = () => [...mergeKeys.keys()];
  const mergeKeys = new Map(), approachKeys = new Map(), merges = [], mergeStates = [];
  const jobMergeTargets = [], jobPathIds = []; // per job, the ids of its region rows in packing order (decodes the U9 handover masks)
  const keyForApproach = source => source === undefined ? -1 : indexKey(approachKeys, source);
  function keyForMovement(id) {
    if (movementKeys.has(id)) return movementKeys.get(id);
    const key = indexKey(movementKeys, id);
    const progress = movementProgress?.get(id);
    for (const owner of reservations.get(id) ?? []) {
      movementOwners.push(key, ownerKey(step, owner), progress?.get(owner) ?? -Infinity, followerExitLengths?.get(owner) ?? -1);
      if (ownerStride === 5) movementOwners.push(-1);
    }
    for (const released of followerExitCredits?.get(id) ?? []) {
      movementOwners.push(key, ownerKey(step, released.id), -Infinity, released.lengthWithGap, released.rear);
    }
    return key;
  }
  packet.jobs = growPacket(packet.jobs, agents.length * jobStride);
  for (const [order, agent] of agents.entries()) {
    const { route, profile, position, speed } = agent;
    const count = route.parts.length;
    const visible = members?.get(agent.id);
    let own; // a member's own part rows (not shared through `routes`)
    if (visible || !routes.has(route)) {
      const partStart = geometryEnd / partStride;
      const reservationStart = reservationEnd / reservationStride;
      let reservationCount = 0;
      // A later movement may commit at a setback even if its entry gate is still outside the braking horizon.
      if (route.transitions.some(({ movementId }) => trackedMovements.has(movementId))) {
        reservationCount = route.transitions.length;
        packet.reservations = growPacket(packet.reservations, reservationEnd + reservationCount * reservationStride);
        for (const { entry, exit, movementId } of route.transitions) {
          const permit = permits.get(movementId);
          const section = permit?.singleLane;
          const movement = trackedMovements.has(movementId) ? keyForMovement(movementId) : -1;
          packet.reservations.set([entry - (section?.setback ?? 0), exit + (section?.exitClearance ?? 0),
            entry, movement, Number(permit?.followerExitMovement !== undefined)], reservationEnd);
          reservationEnd += reservationStride;
        }
      }
      if (!visible) routes.set(route, { partStart, reservationStart, reservationCount });
      else own = { partStart, reservationStart, reservationCount };
      packet.geometry = growPacket(packet.geometry, geometryEnd + count * partStride);
      for (const { segment, offset, end } of route.parts) {
        if (!segmentRanges.has(segment)) {
          const intervals = occupied.get(segment) ?? [];
          segmentRanges.set(segment, { start: leaderEnd / 2, count: intervals.length });
          packet.leaders = growPacket(packet.leaders, leaderEnd + intervals.length * 2);
          for (const interval of intervals) {
            packet.leaders[leaderEnd++] = interval.speed_mps ?? 0;
            packet.leaders[leaderEnd++] = interval.roadside_stop ? NaN : interval.braking_mps2 ?? NaN;
          }
        }
        const leader = segmentRanges.get(segment);
        const lateralClearance = occupancyFiltering.get(segment.location.lane_id)?.lateral_clearance_m ?? NaN;
        packet.geometry.set([indexKey(step.segments, segment), offset, end, leader.start, leader.count, lateralClearance, visible ? visible.get(segment) ?? 0 : Infinity],
          geometryEnd);
        if (visible) traffic.rowsRead?.push(["occupancy", agent.id, segment.location.lane_id ?? null, (occupied.get(segment) ?? []).length, visible.get(segment) ?? 0]);
        geometryEnd += partStride;
      }
    }
    const { freeSpeed, braking, preferredBraking, horizon, headway, positionLimit, receivingKey, gateGap, openGates, pacedSpeed, holdStart, restSnap,
      // Task 7 (ABI 2): the world sets Mode (0 legacy, 1 "off"); the contact room is computed in C++ from the batch's own terms, ContactRoom is a caller
      // cap (Infinity here) and AheadReserve (7D, R12) is the world's ahead reserve for the first open gate (0 under "pre-g27").
      mode = 0, contactRoom = Infinity, aheadReserve = 0 } = limitsFor(agent);
    const gateStart = gateEnd / gateStride;
    const gateCount = openGates?.length ?? 0;
    if (gateCount) {
      packet.gates = growPacket(packet.gates, gateEnd + gateCount * gateStride);
      for (const { entry, exit, start, required, movementId, conflicts: opposing, junctionMovements,
        outletLength, creditOccupancy, storageClosed } of openGates) {
        const movement = keyForMovement(movementId);
        if (!conflictRanges.has(movement)) {
          const first = conflicts.length / conflictStride;
          for (const id of junctionMovements ?? []) conflicts.push(keyForMovement(id), Infinity);
          for (const id of opposing ?? []) {
            conflicts.push(keyForMovement(id), movementClearances?.get(id)?.get(movementId) ?? Infinity);
          }
          conflictRanges.set(movement, { first, count: conflicts.length / conflictStride - first });
        }
        const range = conflictRanges.get(movement);
        packet.gates.set([entry, exit, start, required, movement, range.first, range.count, outletLength,
          Number(creditOccupancy), Number(storageClosed)], gateEnd);
        gateEnd += gateStride;
      }
    }
    const { partStart, reservationStart, reservationCount } = own ?? routes.get(route);
    const pathStart = paths.length / pathStride;
    const pathIds = jobPathIds[order] = [];
    if (pathConflicts) {
      const blocked = pathEntries?.blocked.get(agent.id), held = pathEntries?.held?.get(agent.id); // C-PC1: a hysteresis hold is packed like a blocked region
      pathConflicts.visitRegions(agent, ({ id, side, start, end }, rank) => {
        if (!pathKeys.has(id)) {
          pathKeys.set(id, pathKeys.size);
          pathStates.push(pathOwners.get(id) ?? -1, pathEntries?.preferred.get(id) ?? -1, pathOwners.rank?.get(id) ?? -1, Number(pathOwners.overran?.get(id) ?? false));
        }
        paths.push(pathKeys.get(id), side, start, end, Number((blocked?.has(id) || held?.has(id)) ?? false), rank);
        pathIds.push(id);
      });
    }
    const pathCount = paths.length / pathStride - pathStart;
    const mergeStart = merges.length / mergeStride;
    const mergeTargetsOfJob = jobMergeTargets[order] = [];
    const halfLength = profile.length / 2;
    if (mergeGuard) {
      // C++ needs the braking horizon for decisions and the swept front for reservations.
      const mergeUntil = Math.max(position + halfLength + horizon, position + freeSpeed * dt + halfLength) + tolerance;
      mergeGuard.visitRegions(agent, mergeEntries, mergeUntil, ({ target, start, end, source }, denied, rank, startHeld, seamLine) => {
        if (!mergeKeys.has(target)) {
          mergeKeys.set(target, mergeKeys.size);
          const owner = mergeOwners.get(target);
          const winner = mergeGuard.startWinnerOf(target); // 1b-AF/1b-AG: the step-start winner holds the vehicles ranked behind it before it has entered
          mergeStates.push(owner ? ownerKey(step, owner.id) : -1, keyForApproach(owner?.source), Number(owner?.shared ?? false), owner?.rank ?? -1, Number(owner?.overran ?? false),
            winner ? ownerKey(step, winner.id) : -1, keyForApproach(winner?.source));
        }
        merges.push(mergeKeys.get(target), start, end, keyForApproach(source), Number(denied), rank, Number(startHeld), seamLine);
        mergeTargetsOfJob.push(target);
      });
    }
    const mergeCount = merges.length / mergeStride - mergeStart;
    const failureStopFront = agent.vehicleFailure ? agent.vehicleFailure.stopFront ?? route.length : Infinity;
    packet.jobs.set([partStart, count, ownerKey(step, agent.id), position, halfLength, profile.gap,
      speed, freeSpeed, braking, preferredBraking, headway, positionLimit, receivingKey, gateGap, gateStart, gateCount,
      reservationStart, reservationCount, profile.length + profile.gap, pathStart, pathCount, mergeStart, mergeCount,
      pacedSpeed, profile.width / 2, Number(agent.type === "car"), failureStopFront, Number(holdStart), restSnap, mode, contactRoom, aheadReserve, Number(Boolean(visible && traffic.memberCopies))], order * jobStride);
    sweepCapacity += count;
  }
  packet.results = growPacket(packet.results, agents.length * resultStride);
  packet.sweeps = growPacket(packet.sweeps, sweepCapacity * sweepStride);
  packet.receiving = growPacket(packet.receiving, slots.length);
  packet.receiving.set(slots);
  packet.movementOwners = growPacket(packet.movementOwners, movementOwners.length);
  packet.movementOwners.set(movementOwners);
  packet.conflicts = growPacket(packet.conflicts, conflicts.length);
  packet.conflicts.set(conflicts);
  packet.paths = growPacket(packet.paths, paths.length);
  packet.paths.set(paths);
  packet.pathStates = growPacket(packet.pathStates, pathStates.length);
  packet.pathStates.set(pathStates);
  packet.merges = growPacket(packet.merges, merges.length);
  packet.merges.set(merges);
  packet.mergeStates = growPacket(packet.mergeStates, mergeStates.length);
  packet.mergeStates.set(mergeStates);
  nativeCore.advanceCenteredRoadBatch(step.handle, packet.geometry.subarray(0, geometryEnd),
    packet.jobs.subarray(0, agents.length * jobStride), packet.leaders.subarray(0, leaderEnd), packet.receiving.subarray(0, slots.length),
    packet.gates.subarray(0, gateEnd), packet.movementOwners.subarray(0, movementOwners.length), packet.conflicts.subarray(0, conflicts.length),
    packet.reservations.subarray(0, reservationEnd), packet.paths.subarray(0, paths.length), packet.pathStates.subarray(0, pathStates.length),
    packet.merges.subarray(0, merges.length), packet.mergeStates.subarray(0, mergeStates.length), dt, tolerance, packet.results, packet.sweeps);

  // Mirror one completed job at a time so its leader indices refer to the same append order.
  return (order, agent) => {
    const row = order * resultStride;
    const [speed, position, plannedSpeed, room, safetyBrake, leaderPart, leaderIndex, sweepStart, count, flags, gateGap, gateFlag,
      contactRoom, winnerCode, winnerIndex, mergeHandover, pathHandover] = packet.results.subarray(row, row + resultStride);
    const { parts } = agent.route;
    const leader = leaderPart < 0 ? undefined : occupied.get(parts[leaderPart].segment)?.[leaderIndex];
    for (let index = sweepStart; index < sweepStart + count; index++) {
      const sweep = index * sweepStride;
      const segment = parts[packet.sweeps[sweep]].segment;
      const interval = { id: agent.id, from: packet.sweeps[sweep + 1], until: packet.sweeps[sweep + 2] };
      if (occupancyFiltering.has(segment.location.lane_id)) {
        const halfWidth = agent.profile.width / 2;
        interval.type = agent.type;
        interval.speed_mps = agent.speed;
        if (traffic.filtering.has(segment.location.lane_id)) interval.filteringFollower = agent;
        interval.min_lateral_m = -halfWidth;
        interval.max_lateral_m = halfWidth;
      }
      mirrorRoadOccupancy(occupied, segment, interval);
    }
    const dynamicGateReason = gateFlag === conflictHoldFlag ? "conflict" : gateFlag === downstreamHoldFlag ? "downstream_queue" : undefined;
    return { speed, position, plannedSpeed, room, safetyBrake, leader, gateGap, dynamicGateReason,
      braking: packet.jobs[order * jobStride + brakingColumn],
      boundaryHold: Boolean(flags & boundaryHoldFlag), boundaryExit: Boolean(flags & boundaryExitFlag),
      gateHold: Boolean(flags & gateHoldFlag), downstreamHold: Boolean(flags & downstreamHoldFlag),
      conflictHold: Boolean(flags & conflictHoldFlag), pathHold: Boolean(flags & pathHoldFlag),
      mergeQueue: Boolean(flags & mergeQueueFlag), mergeYield: Boolean(flags & mergeYieldFlag),
      zipperPace: Boolean(flags & zipperPaceFlag), failureHold: Boolean(flags & failureHoldFlag), startHeld: Boolean(flags & startHeldFlag),
      overrun: Boolean(flags & overrunFlag), gapIntrusion: Boolean(flags & gapIntrusionFlag),
      // Task 7B: the contact room the kernel used and the operand that set it (the C++ ContactTerm code and its index). The code is never
      // inferred from the hold flags; a path or merge winner carries the key of the region, mapped back to its id here.
      // Task 7C (U9): the merge targets and path regions whose reservation this step took over (the C++ section masks, decoded to ids).
      mergeHandovers: unmask(mergeHandover, jobMergeTargets[order]), pathHandovers: unmask(pathHandover, jobPathIds[order]),
      contactRoom, winnerCode, winnerIndex, winnerRegion: winnerCode === 4 ? pathTargets()[winnerIndex] : winnerCode === 5 || winnerCode === 6 ? mergeTargets()[winnerIndex] : undefined };
  };
}

// The ids whose bit is set in a handover mask (bit i is the i-th region row of the job; at most 52 rows, the mantissa of a double).
function unmask(mask, ids) {
  const found = [];
  for (let bit = 0; mask > 0 && bit < ids.length; bit++, mask = Math.floor(mask / 2)) if (mask % 2 === 1) found.push(ids[bit]);
  return found;
}

const routePackets = new WeakMap();
const inputStride = 5, projectionStride = 7;

function routePacket(route, filtering, profile) {
  let byFiltering = routePackets.get(route);
  if (!byFiltering) routePackets.set(route, byFiltering = new WeakMap());
  let byFootprint = byFiltering.get(filtering);
  if (!byFootprint) byFiltering.set(filtering, byFootprint = new Map());
  const key = `${profile.length}/${profile.width}`;
  let packet = byFootprint.get(key);
  if (packet) return packet;
  const input = new Float64Array(route.parts.length * inputStride);
  for (const [index, { offset, end, segment }] of route.parts.entries()) {
    const lane = segment.location.lane_id;
    const curve = filtering.get(lane)?.extent?.(profile);
    const pad = curve ? curve.radius - profile.length / 2 : 0;
    const radius = curve?.lateral ?? profile.width / 2;
    input.set([offset, end, pad, radius, curve ? 2 : Number(filtering.has(lane))], index * inputStride);
  }
  packet = { input, output: new Float64Array(route.parts.length * projectionStride) };
  byFootprint.set(key, packet);
  return packet;
}

export const projectNativeOccupancy = nativeProjection && function (agent, start, end, filtering, nextOffset, unbounded, reserve) {
  const { route, profile, position, offset_m = 0 } = agent;
  const { input, output } = routePacket(route, filtering, profile);
  // Road admission reserves a footprint before the request has a committed center.
  const count = nativeProjection(input, output, start, end, Number(position), offset_m ?? 0, nextOffset ?? 0, Number(unbounded));
  for (let index = 0; index < count; index++) {
    const row = index * projectionStride;
    const part = route.parts[output[row]];
    const kind = output[row + 3];
    const center = output[row + 6];
    reserve(part.segment, output[row + 1], output[row + 2], kind, kind ? output[row + 4] : undefined,
      kind ? output[row + 5] : undefined, Number.isNaN(center) ? undefined : center);
  }
};

const batchJobStride = 8, batchOutputStride = 8;

function growPacket(buffer, required) {
  if (buffer.length >= required) return buffer;
  const next = new Float64Array(Math.max(required, buffer.length * 2));
  next.set(buffer);
  return next;
}

// Project every initial footprint in one call. Commit each agent's rows in the
// established order so a lane-change or waiting-area reservation keeps priority.
export function projectNativeOccupancyBatch(occupied, jobs, filtering) {
  if (!jobs.length) return () => {};
  const step = roadIndex(occupied);
  const scratch = step.projectionBatch ??= { geometry: new Float64Array(0), jobs: new Float64Array(0),
    output: new Float64Array(0), offsets: new Map() };
  scratch.jobs = growPacket(scratch.jobs, jobs.length * batchJobStride);
  scratch.offsets.clear();
  let geometryUsed = 0;
  for (const [index, job] of jobs.entries()) {
    const { agent, start, end, nextOffset, unbounded } = job;
    const { input } = routePacket(agent.route, filtering, agent.profile);
    let offset = scratch.offsets.get(input);
    if (offset === undefined) {
      offset = geometryUsed / inputStride;
      scratch.offsets.set(input, offset);
      scratch.geometry = growPacket(scratch.geometry, geometryUsed + input.length);
      scratch.geometry.set(input, geometryUsed);
      geometryUsed += input.length;
    }
    scratch.jobs.set([offset, agent.route.parts.length, start, end, Number(agent.position), agent.offset_m ?? 0,
      nextOffset ?? 0, Number(unbounded)], index * batchJobStride);
  }
  scratch.output = growPacket(scratch.output, jobs.length * batchOutputStride * 2);
  const run = () => nativeBatchProjection(scratch.geometry, scratch.jobs, jobs.length, scratch.output);
  const count = run();
  if (count * batchOutputStride > scratch.output.length) {
    scratch.output = growPacket(scratch.output, count * batchOutputStride);
    run();
  }
  const { output } = scratch;
  let index = 0;
  return (order, reserve) => {
    for (; index < count; index++) {
      const row = index * batchOutputStride;
      const job = jobs[output[row]];
      if (job.order !== order) break;
      const kind = output[row + 4], center = output[row + 7];
      const part = job.agent.route.parts[output[row + 1]];
      reserve(job.agent, part.segment, output[row + 2], output[row + 3], kind, kind ? output[row + 5] : undefined,
        kind ? output[row + 6] : undefined, Number.isNaN(center) ? undefined : center);
    }
  };
}
