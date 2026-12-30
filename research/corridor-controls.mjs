import { indexIds, requireValid } from "./road-map.mjs";
import { compileAllWayStops } from "./corridor-all-way-stop.mjs";
import { compileRailCrossings } from "./corridor-rail-crossing.mjs";
import { compileRightTurnOnRed } from "./corridor-right-turn-on-red.mjs";
import { compileSignalFailSafes } from "./corridor-signal-fail-safe.mjs";
import { compileSingleLaneSections } from "./corridor-single-lane.mjs";
import { compileStopControls } from "./corridor-stop-controls.mjs";
import { compileTaiwanJunctions } from "./corridor-taiwan-junction.mjs";
import { compileYieldRules, createPriorityApproachForecast } from "./corridor-yield.mjs";
import { indexSignals, intervalAt, PERMISSIVE_GREEN, sortIntervals, isRed } from "./signal-timeline.mjs";

const STOP_TOLERANCE_M = 0.05;
const STRAIGHT_ALIGNMENT_M = 1e-8;
const FOLLOWER_ALIGNMENT_COS = Math.cos(Math.PI / 12);
const faultDisplays = new Map([["dark", "off"], ["stuck_red", "red"], ["stuck_green", "green"]]);

function isStraightContinuation(incoming, path, outgoing) {
  if ([incoming, path, outgoing].some(line => line.length !== 2)) return false;
  const [[x, y, z], [endX, endY]] = path;
  const length = Math.hypot(endX - x, endY - y);
  if (length === 0) return false;
  const u = (endX - x) / length, v = (endY - y) / length;
  return [incoming, path, outgoing].every(([[a, b, c], [d, e, f]]) =>
    c === z && f === z && (d - a) * u + (e - b) * v > 0 &&
    Math.abs((a - x) * v - (b - y) * u) <= STRAIGHT_ALIGNMENT_M &&
    Math.abs((d - x) * v - (e - y) * u) <= STRAIGHT_ALIGNMENT_M);
}

export function isAlignedFollowerPath(incoming, path, outgoing) {
  const start = incoming.at(-1), end = outgoing[0];
  const chord = end.map((value, axis) => value - start[axis]);
  const length = Math.hypot(...chord);
  if (!(length > STRAIGHT_ALIGNMENT_M)) return false;
  const points = [incoming.at(-2), start, ...path, end, outgoing[1]];
  return points.slice(1).every((point, index) => {
    const delta = point.map((value, axis) => value - points[index][axis]);
    const span = Math.hypot(...delta);
    return span <= STRAIGHT_ALIGNMENT_M || delta.reduce((dot, value, axis) => dot + value * chord[axis], 0) >=
      span * length * FOLLOWER_ALIGNMENT_COS;
  });
}

function touchesEndpoint(line, endpoint) {
  return line.slice(1).some((end, index) => {
    const start = line[index];
    const delta = end.map((value, axis) => value - start[axis]);
    const length = Math.hypot(...delta);
    if (length === 0) return false;
    const direction = delta.map(value => value / length);
    const offset = endpoint.map((value, axis) => value - start[axis]);
    const projected = offset.reduce((sum, value, axis) => sum + value * direction[axis], 0);
    const along = Math.min(length, Math.max(0, projected));
    return Math.hypot(...offset.map((value, axis) => value - along * direction[axis])) <= STOP_TOLERANCE_M;
  });
}

function indexSignalFaults(faults, signalGroups) {
  indexIds(faults, "signal fault");
  const groups = new Map();
  for (const { id, signal_group_id: group, kind, tick, until_tick } of faults) {
    requireValid(signalGroups.has(group) && faultDisplays.has(kind) && Number.isSafeInteger(tick) && tick >= 0 &&
      Number.isSafeInteger(until_tick) && until_tick > tick, `Invalid signal fault ${id}`);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push({ fault_id: id, signal_group_id: group, kind, tick, until_tick,
      displayed_state: faultDisplays.get(kind) });
  }
  for (const [id, rows] of groups) sortIntervals(rows, "Signal fault", id);
  return groups;
}

function emitSignalFaultChanges(before, after, events) {
  for (const [group, { fault_id, signal_group_id, kind }] of before ?? []) {
    if (after?.get(group)?.fault_id !== fault_id) events.push({ type: "signal_fault_cleared", fault_id, signal_group_id, kind });
  }
  for (const [group, row] of after ?? []) {
    if (before?.get(group)?.fault_id !== row.fault_id) events.push({ type: "signal_fault_started", ...row });
  }
}

function indexClosures(closures, lanes) {
  requireValid(Array.isArray(closures), "Expected closure intervals array");
  const groups = new Map();
  for (const row of closures) {
    const id = row?.lane_id;
    requireValid(lanes.has(id), `Unknown closure lane: ${id}`);
    requireValid(Number.isSafeInteger(row.tick) && row.tick >= 0 && Number.isSafeInteger(row.until_tick) &&
      row.until_tick > row.tick, `Invalid closure interval for ${id}`);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push({ ...row });
  }
  for (const [id, rows] of groups) sortIntervals(rows, "Closure", id);
  return groups;
}

export function compileCorridorControls(map, signalIntervals = [], closures = [], crossingSignalIds = new Set(),
  localizedCrossingMovementIds = new Set(), signalFaults = [], buildRoute, tolerance) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const movements = new Map(map.movements.map(movement => [movement.id, movement]));
  const stops = new Map(map.stop_lines.map(stop => [stop.id, stop]));
  const permitted = new Map();
  const usedStops = new Set();
  const signalGroups = indexSignals(signalIntervals, map.signal_groups.map(group => group.id));
  const faultGroups = indexSignalFaults(signalFaults, signalGroups);
  const failSafes = compileSignalFailSafes(map.signal_fail_safes === undefined ? [] : map.signal_fail_safes, signalGroups, faultGroups);
  let hasFlashingRed = false, hasFlashingYellow = false;
  for (const group of map.signal_groups) {
    requireValid(group.movement_ids.length || (crossingSignalIds.has(group.id) && group.stop_line_ids.length === 0),
      `Unsupported corridor controls: no movements in signal ${group.id}`);
    const rows = signalGroups.get(group.id);
    const fallback = failSafes?.bySignal.get(group.id)?.fallback;
    const flashingRed = fallback === "flashing_red" || rows.some(row => row.state === "flashing_red");
    const flashingYellow = fallback === "flashing_yellow" || rows.some(row => row.state === "flashing_yellow");
    const cautionSpeed = group.flashing_yellow_speed_mps ?? 5;
    requireValid(Number.isFinite(cautionSpeed) && cautionSpeed > 0, `Invalid flashing yellow speed for ${group.id}`);
    requireValid(group.movement_ids.length > 0 || !flashingRed && !flashingYellow, `Flashing vehicle indication on pedestrian-only signal ${group.id}`);
    hasFlashingRed ||= flashingRed;
    hasFlashingYellow ||= flashingYellow;
    const lines = group.stop_line_ids.map(id => stops.get(id));
    for (const id of group.movement_ids) {
      const { incoming_lane_id: laneId } = movements.get(id);
      const matching = lines.filter(line => line.lane_id === laneId);
      requireValid(matching.length === 1 && !permitted.has(id),
        `Unsupported corridor controls: movement ${id} needs one signal and one stop line for ${laneId}`);
      const stop = matching[0];
      requireValid(touchesEndpoint(stop.line_m, lanes.get(laneId).centerline_m.at(-1)),
        `Stop line ${stop.id} must cross the endpoint of lane ${laneId}`);
      usedStops.add(stop.id);
      permitted.set(id, { groupId: group.id, stopId: stop.id, conflicts: new Set(),
        ...(flashingRed && { flashStopControl: { id: `flashing-red:${id}`, stopId: stop.id, minStopSeconds: 0, signalGroupId: group.id } }),
        ...(flashingYellow && { cautionSpeed }) });
    }
  }
  const stopControls = compileStopControls(map);
  for (const [movement, stopControl] of stopControls) {
    const lane = lanes.get(movements.get(movement).incoming_lane_id);
    const stop = stops.get(stopControl.stopId);
    requireValid(!permitted.has(movement), `STOP movement ${movement} also has a signal`);
    requireValid(touchesEndpoint(stop.line_m, lane.centerline_m.at(-1)), `Stop line ${stop.id} must cross the endpoint of lane ${lane.id}`);
    usedStops.add(stop.id);
    permitted.set(movement, { stopControl, conflicts: new Set() });
  }
  const allWayStops = compileAllWayStops(map, stopControls);
  const taiwanJunctions = compileTaiwanJunctions(map.unsignalized_junctions === undefined ? [] : map.unsignalized_junctions,
    lanes, movements, permitted, allWayStops);
  for (const [movementId, member] of taiwanJunctions?.byMovement ?? []) {
    if (!permitted.has(movementId)) permitted.set(movementId, { conflicts: new Set() });
    const permit = permitted.get(movementId);
    const laneId = movements.get(movementId).incoming_lane_id;
    let stopId = permit.stopId ?? permit.stopControl?.stopId;
    if (stopId === undefined) {
      const lines = [...stops.values()].filter(line => line.lane_id === laneId);
      requireValid(lines.length <= 1, `Unsignalized approach ${laneId} has multiple stop lines`);
      if (lines.length) {
        requireValid(touchesEndpoint(lines[0].line_m, lanes.get(laneId).centerline_m.at(-1)),
          `Stop line ${lines[0].id} must cross the endpoint of lane ${laneId}`);
        stopId = lines[0].id;
        usedStops.add(stopId);
      }
    }
    permit.junction = member;
    permit.junctionControl = { id: `junction:${member.group.id}:${movementId}`, stopId, minStopSeconds: 0, junctionId: member.group.id };
  }
  requireValid(usedStops.size === stops.size, "Unsupported corridor controls: unbound stop line");
  const rightTurns = compileRightTurnOnRed(map, lanes, movements, permitted);
  const yieldRows = map.yield_rules === undefined ? [] : map.yield_rules;
  requireValid(Array.isArray(yieldRows), "Expected yield rule array");
  const priority = compileYieldRules([...yieldRows, ...rightTurns.priorityRows], movements, lanes);
  for (const [movement, rule] of priority.rules) {
    if (!permitted.has(movement)) permitted.set(movement, { conflicts: new Set() });
    const yielding = permitted.get(movement);
    requireValid(rule.whenSignal === undefined || yielding.groupId !== undefined, `Conditional yield rule ${rule.id} requires a signal group`);
    if (yielding.rightTurnOnRed?.id === rule.id) yielding.rightTurnOnRed.yieldRule = rule;
    else yielding.yieldRule = rule;
    for (const id of rule.priorities) {
      if (!permitted.has(id)) permitted.set(id, { conflicts: new Set() });
      yielding.conflicts.add(id);
      permitted.get(id).conflicts.add(movement);
    }
  }
  const permissiveGroups = new Set(map.signal_groups.filter(({ movement_ids: ids }) =>
    ids.length && ids.every(id => permitted.get(id)?.yieldRule?.whenSignal === PERMISSIVE_GREEN)).map(row => row.id));
  function requireBoundSignal(id, state, external = false) {
    requireValid(state !== PERMISSIVE_GREEN || permissiveGroups.has(id), `Permissive green for ${id} needs a conditional yield rule for each movement`);
    requireValid(!external || !railControl?.preemptionSignals.has(id), `Rail preemption signal ${id} is controlled by its fixed program`);
  }
  for (const [id, rows] of signalGroups) for (const { state } of rows) requireBoundSignal(id, state);
  const singleLane = compileSingleLaneSections(map.single_lane_sections === undefined ? [] : map.single_lane_sections, lanes, movements, permitted);
  const railControl = compileRailCrossings(map.rail_crossings === undefined ? [] : map.rail_crossings, movements, permitted, signalGroups,
    buildRoute, tolerance);
  for (const movement of movements.values()) {
    for (const conflict of movement.conflict_movement_ids ?? []) {
      const first = permitted.get(movement.id);
      const second = permitted.get(conflict);
      requireValid(first && second && movement.id !== conflict,
        `Unsupported corridor controls: conflict must join controlled movements ${movement.id}, ${conflict}`);
      first.conflicts.add(conflict);
      second.conflicts.add(movement.id);
    }
  }
  if (hasFlashingRed && hasFlashingYellow) {
    for (const [movementId, permit] of permitted) {
      if (!permit.flashStopControl) continue;
      const priorities = [...permit.conflicts].filter(otherId => {
        const other = permitted.get(otherId);
        return other?.cautionSpeed !== undefined && !permit.yieldRule?.priorities.includes(otherId) &&
          !other.yieldRule?.priorities.includes(movementId);
      });
      if (!priorities.length) continue;
      permit.flashYieldRule = { id: `flashing-yield:${movementId}`, priorities, distance: 14, gap: 1.5 };
      for (const id of priorities) priority.lookahead.set(id, Math.max(priority.lookahead.get(id) ?? 0, permit.flashYieldRule.distance));
    }
  }
  for (const [movement, group] of allWayStops?.byMovement ?? []) {
    const permit = permitted.get(movement);
    permit.allWayGroup = group;
    for (const other of group.movementIds) if (other !== movement) permit.conflicts.add(other);
  }
  const incomingLanes = new Map();
  for (const lane of lanes.values()) {
    for (const next of lane.successors) {
      if (!incomingLanes.has(next)) incomingLanes.set(next, new Set());
      incomingLanes.get(next).add(lane.id);
    }
  }
  let hasFollowerExitReservations = false;
  let hasFollowerExitCredits = false;
  for (const { id, incoming_lane_id: incoming, outgoing_lane_id: outgoing, path_m: path, allow_concurrent_followers: allow,
    credit_committed_exit_occupancy: credit, credit_recent_exit_occupancy: recentCredit } of movements.values()) {
    requireValid(allow === undefined || typeof allow === "boolean", `Invalid concurrent follower setting for ${id}`);
    requireValid(credit === undefined || typeof credit === "boolean" && (!credit || allow === true),
      `Committed exit occupancy credit requires concurrent followers: ${id}`);
    requireValid(recentCredit === undefined || typeof recentCredit === "boolean" && (!recentCredit || credit === true),
      `Recent exit occupancy credit requires committed exit occupancy credit: ${id}`);
    if (!allow) continue;
    if (localizedCrossingMovementIds.has(id)) {
      if (!permitted.has(id)) permitted.set(id, { conflicts: new Set() });
      const permit = permitted.get(id);
      requireValid(!permit.yieldRule, `Concurrent followers require a priority pedestrian-conflict movement: ${id}`);
      requireValid(isStraightContinuation(lanes.get(incoming).centerline_m, path, lanes.get(outgoing).centerline_m),
        `Concurrent followers require a straight level approach, movement and exit: ${id}`);
    } else {
      const permit = permitted.get(id);
      requireValid(permit?.groupId !== undefined, `Concurrent followers require a signal-controlled movement: ${id}`);
      if (permit.conflicts.size) {
        requireValid(!permit.yieldRule && !permit.railCrossing && !permit.singleLane && !permit.junction &&
          !permit.flashStopControl && permit.cautionSpeed === undefined && !permit.allWayGroup,
        `Concurrent followers with vehicle conflicts require a protected signal movement: ${id}`);
        requireValid(isAlignedFollowerPath(lanes.get(incoming).centerline_m, path, lanes.get(outgoing).centerline_m),
          `Concurrent followers with vehicle conflicts require aligned approach, movement and exit: ${id}`);
        permit.followerExitMovement = id;
        hasFollowerExitReservations = true;
      }
    }
    const permit = permitted.get(id);
    requireValid(!credit || permit.followerExitMovement === id, `Committed exit occupancy credit requires protected receiving space: ${id}`);
    if (recentCredit) {
      permit.creditRecentExitOccupancy = true;
      hasFollowerExitCredits = true;
    }
    const excludedIncoming = new Set([incoming]);
    for (const competitor of permit.conflicts) {
      const movement = movements.get(competitor);
      if (movement.outgoing_lane_id === outgoing) excludedIncoming.add(movement.incoming_lane_id);
    }
    requireValid([...incomingLanes.get(outgoing)].every(lane => excludedIncoming.has(lane)),
      `Concurrent followers require protected approaches to a shared exit: ${id}`);
    permit.allowConcurrentFollowers = true;
    if (credit) permit.creditCommittedExitOccupancy = true;
  }
  const closureGroups = indexClosures(closures, lanes);
  function at(tick, signalOverrides) {
    const active = [];
    const activeFaults = faultGroups.size ? new Map() : undefined;
    const failSafeStates = failSafes?.at(tick);
    const railCrossings = railControl?.at(tick);
    const railCommands = new Map();
    for (const crossing of railCrossings?.values() ?? []) {
      for (const [id, state] of Object.entries(crossing.signal_preemption?.command_overrides ?? {})) {
        railCommands.set(id, { state, source: "rail_signal_preemption", rail_crossing_id: crossing.id });
      }
    }
    for (const [id, rows] of signalGroups) {
      const commanded = railCommands.get(id) ?? signalOverrides?.get(id) ?? intervalAt(rows, tick) ?? { state: "unknown", source: null };
      const faults = faultGroups.get(id);
      const fault = faults && intervalAt(faults, tick);
      const failSafe = failSafeStates?.get(failSafes.bySignal.get(id)?.id);
      const displayed = failSafe?.display_overrides[id] ?? fault?.displayed_state;
      if (fault) {
        const { fault_id, signal_group_id, kind, displayed_state: faultDisplay } = fault;
        activeFaults.set(id, { fault_id, signal_group_id, kind, commanded_state: commanded.state, displayed_state: displayed,
          ...(failSafe && { fault_displayed_state: faultDisplay, fail_safe_id: failSafe.fail_safe_id }) });
      }
      const signal = displayed === undefined ? commanded : { state: displayed, source: failSafe ? "signal_fail_safe" : "signal_fault",
        ...(failSafe && { fail_safe_id: failSafe.fail_safe_id, commanded_state: commanded.state }) };
      const redDisplay = rightTurns.redDisplays.get(id);
      active.push([id, isRed(signal.state) && redDisplay !== undefined ? { ...signal, red_display: redDisplay } : signal]);
    }
    const closed = new Set();
    for (const [id, rows] of closureGroups) if (intervalAt(rows, tick)) closed.add(id);
    const signals = Object.fromEntries(active);
    return { signals, closed, signalFaults: activeFaults, signalFailSafes: failSafeStates,
      activeUnsignalized: taiwanJunctions?.activeAt(signals), railCrossings };
  }
  const forecastPriorityApproaches = createPriorityApproachForecast(priority.lookahead, priority.roundabout);
  const hasYieldApproachLimit = [...priority.rules.values()].some(rule => rule.approachSpeed !== undefined);
  const scheduledQueueLanes = new Map();
  for (const [id, { groupId }] of permitted) {
    const { incoming_lane_id: lane, outgoing_lane_id: outlet } = movements.get(id);
    if (groupId !== undefined && lanes.get(lane).successors.length === 1 && !faultGroups.has(groupId) &&
        !failSafes?.bySignal.has(groupId)) scheduledQueueLanes.set(lane, { groupId, outlet });
  }
  function forecastQueueClearances(delays, blocked, traffic, overrides, tick, step) {
    const result = new Map();
    for (const [lane, { groupId, outlet }] of scheduledQueueLanes) {
      if (blocked.has(lane) || traffic.closed.has(lane) || traffic.closed.has(outlet) || overrides?.has(groupId)) continue;
      const intervals = signalGroups.get(groupId), visible = traffic.signals[groupId];
      let phase = intervalAt(intervals, tick);
      if (!phase || visible.state !== phase.state || visible.source !== phase.source) continue;
      while (isRed(phase?.state)) phase = intervalAt(intervals, phase.until_tick);
      if (phase?.state !== "green") continue;
      const opens = Math.max(tick, phase.tick);
      const service = delays.get(lane) ?? 0;
      if ((phase.until_tick - opens) * step >= service) result.set(lane, (opens - tick) * step + service);
    }
    return result;
  }
  return { at, permitted, priority, forecastPriorityApproaches, allWayStops, taiwanJunctions, singleLane, railControl, requireBoundSignal,
    ...(faultGroups.size && { emitSignalFaultChanges }),
    ...(failSafes && { emitSignalFailSafeChanges: failSafes.emitChanges }),
    hasStopControls: stopControls.size > 0 || hasFlashingRed || taiwanJunctions !== null || rightTurns.hasTurns, hasFlashingYellow,
    hasControls: permitted.size > 0 || closureGroups.size > 0, hasFollowerExitReservations, hasFollowerExitCredits, hasYieldApproachLimit,
    forecastQueueClearances };
}
