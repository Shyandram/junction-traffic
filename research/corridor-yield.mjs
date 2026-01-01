import { nativeCore } from "../physics/native-core.js";
import { indexIds, requireValid } from "./road-map.mjs";
import { PERMISSIVE_GREEN } from "./signal-timeline.mjs";

export function compileYieldRules(rows, movements, lanes) {
  indexIds(rows, "yield rule");
  const rules = new Map();
  const lookahead = new Map();
  const roundabout = { lookahead: new Map(), distance: 0, lanes: new Set() };
  const incoming = new Map();
  for (const row of rows) {
    const { id, movement_id: movement, priority_movement_ids: priorities, min_gap_s: gap, priority_lookahead_m: distance,
      when_signal: whenSignal, priority_lookahead_mode: mode, clearance_margin_s: clearanceMargin,
      approach_speed_mps: approachSpeed, shoulder_reentry: shoulderReentry } = row;
    requireValid(movements.has(movement) && !rules.has(movement), `Unknown or duplicated yielding movement: ${movement}`);
    requireValid(Array.isArray(priorities) && priorities.length && new Set(priorities).size === priorities.length,
      `Expected unique priority movements for yield rule ${id}`);
    requireValid(Number.isFinite(gap) && gap > 0 && Number.isFinite(distance) && distance > 0,
      `Invalid gap or lookahead for yield rule ${id}`);
    requireValid(clearanceMargin === undefined || Number.isFinite(clearanceMargin) && clearanceMargin >= 0,
      `Invalid clearance margin for yield rule ${id}`);
    requireValid(approachSpeed === undefined || Number.isFinite(approachSpeed) && approachSpeed > 0,
      `Invalid approach speed for yield rule ${id}`);
    requireValid(shoulderReentry === undefined || typeof shoulderReentry === "boolean", `Invalid shoulder_reentry for yield rule ${id}`);
    requireValid(whenSignal === undefined || whenSignal === PERMISSIVE_GREEN, `Invalid when_signal for yield rule ${id}`);
    requireValid(mode === undefined || mode === "roundabout", `Invalid priority_lookahead_mode for yield rule ${id}`);
    if (mode === "roundabout" && !roundabout.lanes.size) {
      for (const lane of lanes.values()) {
        if (lane.source_junction === "roundabout" && lane.source_lane_count === 1) roundabout.lanes.add(lane.id);
      }
    }
    if (!incoming.has(movement)) incoming.set(movement, 0);
    for (const priority of priorities) {
      requireValid(movements.has(priority) && priority !== movement, `Invalid priority movement ${priority} for yield rule ${id}`);
      incoming.set(priority, (incoming.get(priority) ?? 0) + 1);
      lookahead.set(priority, Math.max(lookahead.get(priority) ?? 0, distance));
      if (mode === "roundabout") {
        const { incoming_lane_id: from, outgoing_lane_id: to } = movements.get(priority);
        requireValid(roundabout.lanes.has(from) && roundabout.lanes.has(to), `Invalid circulating movement for yield rule ${id}`);
        roundabout.lookahead.set(priority, Math.max(roundabout.lookahead.get(priority) ?? 0, distance));
        roundabout.distance = Math.max(roundabout.distance, distance);
      }
    }
    rules.set(movement, { id, priorities: [...priorities], gap, distance, whenSignal, mode, clearanceMargin, approachSpeed, ...(shoulderReentry && { shoulderReentry }) });
  }

  const ready = [...incoming].filter(([, count]) => count === 0).map(([id]) => id);
  for (let index = 0; index < ready.length; index++) {
    for (const priority of rules.get(ready[index])?.priorities ?? []) {
      const remainder = incoming.get(priority) - 1;
      incoming.set(priority, remainder);
      if (remainder === 0) ready.push(priority);
    }
  }
  requireValid(ready.length === incoming.size, "Yield priority cycle");
  return { rules, lookahead, roundabout };
}

export function activeYieldRule(permit, signals) {
  const rule = permit?.yieldRule;
  if (rule && (rule.whenSignal === undefined || signals[permit.groupId]?.state === rule.whenSignal)) return rule;
}

export function earliestArrival(distance, speed, cruise, acceleration) {
  if (distance === 0) return 0;
  const toCruise = Math.max(0, (cruise - speed) / acceleration);
  const accelerationDistance = (speed + cruise) / 2 * toCruise;
  if (distance < accelerationDistance) {
    return distance / ((speed + Math.sqrt(speed ** 2 + 2 * acceleration * distance)) / 2);
  }
  return toCruise + (distance - accelerationDistance) / Math.max(cruise, speed);
}

function predictPriorityReference(agents, lookahead, canApproach, tolerance, roundabout, canContinue) {
  const approaches = new Map();
  if (!lookahead.size) return approaches;
  function record(agent, { movementId }, distance, viaRoundabout = false) {
    const eta = earliestArrival(distance, agent.speed, agent.cruise, agent.profile.acceleration);
    if (!approaches.has(movementId)) approaches.set(movementId, []);
    approaches.get(movementId).push({ agentId: agent.id, distance, eta, ...(viaRoundabout && { viaRoundabout }) });
  }
  for (const agent of agents) {
    const front = agent.position + agent.profile.length / 2;
    const { transitions, laneIds } = agent.route;
    const first = transitions.findIndex(transition => transition.entry + tolerance >= front);
    if (first < 0) continue;
    const next = transitions[first];
    const distance = Math.max(0, next.entry - front);
    const direct = distance <= (lookahead.get(next.movementId) ?? -1);
    const circulating = distance <= (roundabout?.distance ?? -1) && roundabout.lanes.has(laneIds[first]) &&
      roundabout.lanes.has(next.nextLane);
    if ((!direct && !circulating) || !canApproach(agent, next, front, distance)) continue;
    if (direct) record(agent, next, distance);
    if (!circulating || !canContinue(agent, next)) continue;
    for (let index = first + 1; index < transitions.length; index++) {
      const transition = transitions[index];
      const remaining = Math.max(0, transition.entry - front);
      if (remaining > roundabout.distance || !roundabout.lanes.has(transition.nextLane) ||
          !canApproach(agent, transition, front, remaining)) break;
      if (remaining <= (roundabout.lookahead.get(transition.movementId) ?? -1)) {
        record(agent, transition, remaining, true);
      }
      if (!canContinue(agent, transition)) break;
    }
  }
  return approaches;
}

export function createPriorityApproachForecast(lookahead, roundabout) {
  if (!lookahead.size) return () => new Map();
  if (!nativeCore) return (agents, canApproach, tolerance, canContinue) =>
    predictPriorityReference(agents, lookahead, canApproach, tolerance, roundabout, canContinue);
  const forecast = nativeCore.predictPriorityApproaches;
  if (typeof forecast !== "function") throw new Error("JUNCTION_NATIVE_CORE must export predictPriorityApproaches");
  const transitionStride = 4, vehicleStride = 6, approachStride = 5;
  const recordFlag = 1, continueFlag = 2, roundaboutFlag = 4;
  const geometry = new WeakMap();
  const starts = new Map();
  const roundaboutDistance = roundabout?.distance ?? -1;
  let transitions = new Float64Array(0), vehicles = new Float64Array(0), output = new Float64Array(0);
  const grow = (buffer, size) => {
    if (buffer.length >= size) return buffer;
    const larger = new Float64Array(Math.max(size, buffer.length * 2));
    larger.set(buffer);
    return larger;
  };

  function routeRows(route) {
    let rows = geometry.get(route);
    if (rows) return rows;
    rows = new Float64Array(route.transitions.length * transitionStride);
    for (const [index, { entry, movementId, nextLane }] of route.transitions.entries()) {
      const ring = roundabout ? Number(roundabout.lanes.has(route.laneIds[index])) + 2 * Number(roundabout.lanes.has(nextLane)) : 0;
      rows.set([entry, lookahead.get(movementId) ?? -1, roundabout?.lookahead.get(movementId) ?? -1, ring], index * transitionStride);
    }
    geometry.set(route, rows);
    return rows;
  }

  return (agents, canApproach, tolerance, canContinue) => {
    const approaches = new Map();
    if (!agents.length) return approaches;
    starts.clear();
    let used = 0;
    vehicles = grow(vehicles, agents.length * vehicleStride);
    for (const [index, agent] of agents.entries()) {
      const { route, position, speed, cruise, profile } = agent;
      const count = route.transitions.length;
      if (!starts.has(route)) {
        starts.set(route, used / transitionStride);
        const rows = routeRows(route);
        transitions = grow(transitions, used + rows.length);
        transitions.set(rows, used);
        used += rows.length;
      }
      vehicles.set([starts.get(route), count, position + profile.length / 2, speed, cruise, profile.acceleration],
        index * vehicleStride);
    }
    starts.clear();
    const activeTransitions = transitions.subarray(0, used);
    const activeVehicles = vehicles.subarray(0, agents.length * vehicleStride);
    output = grow(output, agents.length * approachStride);
    const count = forecast(activeTransitions, activeVehicles, roundaboutDistance, tolerance, output);
    if (count > output.length / approachStride) {
      output = grow(output, count * approachStride);
      forecast(activeTransitions, activeVehicles, roundaboutDistance, tolerance, output);
    }
    let stoppedAgent = -1;
    for (let index = 0; index < count; index++) {
      const offset = index * approachStride;
      const agentIndex = output[offset];
      if (agentIndex === stoppedAgent) continue;
      const agent = agents[agentIndex];
      const transition = agent.route.transitions[output[offset + 1]];
      const distance = output[offset + 2], eta = output[offset + 3], flags = output[offset + 4];
      if (!canApproach(agent, transition, vehicles[agentIndex * vehicleStride + 2], distance)) {
        stoppedAgent = agentIndex;
        continue;
      }
      if (flags & recordFlag) {
        const { movementId } = transition;
        if (!approaches.has(movementId)) approaches.set(movementId, []);
        approaches.get(movementId).push({ agentId: agent.id, distance, eta, ...(flags & roundaboutFlag && { viaRoundabout: true }) });
      }
      if ((flags & continueFlag) && !canContinue(agent, transition)) stoppedAgent = agentIndex;
    }
    return approaches;
  };
}

export function predictPriorityApproaches(agents, lookahead, canApproach, tolerance, roundabout, canContinue) {
  return createPriorityApproachForecast(lookahead, roundabout)(agents, canApproach, tolerance, canContinue);
}

export function findYieldBlocker(rule, approaches, agentId, acceptsMovement, requiredGap = rule.gap) {
  let closest = null;
  for (const priority of rule.priorities) {
    if (acceptsMovement && !acceptsMovement(priority)) continue;
    for (const approach of approaches.get(priority) ?? []) {
      if (approach.viaRoundabout && rule.mode !== "roundabout") continue;
      if (approach.agentId !== agentId && approach.distance <= rule.distance && approach.eta < (closest?.eta ?? requiredGap)) {
        closest = { ...approach, movementId: priority };
      }
    }
  }
  return closest;
}
