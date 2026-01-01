import { createHash } from "node:crypto";

import { createEngineStream, engineUniform } from "../library/behaviour/index.js";
import { requireLegacyFlag } from "../physics/behaviour-legacy.js";
import { destinationAssignment, findDestinationRoute } from "./corridor-destinations.mjs";
import { compileLaneChangeGeometry } from "./corridor-lane-change-geometry.mjs";
import { compileLaneChangeRestrictions } from "./corridor-lane-change-restrictions.mjs";
import { capabilityOf } from "./corridor-capability.mjs";
import { comfortTraitAt } from "./corridor-comfort-trait.mjs";
import { compileMobil, mobilPermits } from "./corridor-mobil.mjs";
import { isId, isRecord, requireValid } from "./road-map.mjs";
import { poseAt, routePartAt } from "./route-geometry.mjs";

const EPS = 1e-7;
const INTENT_SECONDS = 8;
const SPEED_DECAY_SECONDS = 5;
const GAP_SECONDS = 1;
const COOLDOWN_SECONDS = 3;
const SPEED_ENVELOPE_SECTIONS = 16;
const CURVED_ENVELOPE_MARGIN_M = 0.75;
const REQUIRED_HOLD_MARGIN_M = 0.1;
const MAX_REQUIRED_TRANSFERS = 4;
const ROADSIDE_STOP_TRIGGER = "roadside-stop";
const SLOWER_LEADER_TRIGGER = "slower-leader";
const STOPPED_QUEUE_TRIGGER = "stopped-queue";
const QUEUE_LEADER_MAX_SPEED_MPS = 2;
const QUEUE_LOOKAHEAD_SECONDS = 5;
export const PROGRESS_COMMITMENT = "progress-v1";
export const KEEP_CLEAR_COMMITMENT = "keep-clear-v1";
export const COMPACT_KEEP_CLEAR_COMMITMENT = "compact-keep-clear-v1";
export const RELATIVE_BRAKING_GAP = "relative-braking-v1";

export function compileLaneChanges(map, buildRoute, network, filtering, { legacy } = {}) {
  requireLegacyFlag(legacy); // G27 1b: resolved by the world (P1b-T2e)
  const rows = map.lane_change_zones === undefined ? [] : map.lane_change_zones;
  requireValid(Array.isArray(rows), "Expected lane-change zones array");
  if (!rows.length) {
    compileLaneChangeRestrictions(map.lane_change_restrictions, new Map());
    return null;
  }
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const controls = [...map.movements, ...(map.crosswalks ?? []), ...map.stop_lines].map(row =>
    ({ id: row.id, points: row.path_m ?? row.line_m }));
  const zones = new Map();
  const zonesById = new Map();
  for (const row of rows) {
    const { id, source_lane_id: from, target_lane_id: to, allowed_types: types, source, trigger } = row ?? {};
    requireValid(isId(id) && !zonesById.has(id) && lanes.has(from) && lanes.has(to) && from !== to, "Invalid lane-change zone or lane IDs");
    requireValid(isId(source), `Missing lane-change marking provenance: ${id}`);
    const commitment = row.commitment_policy;
    const gapPolicy = row.gap_policy;
    requireValid(gapPolicy === undefined || gapPolicy === RELATIVE_BRAKING_GAP, `Invalid lane-change gap policy: ${id}`);
    const compact = commitment === COMPACT_KEEP_CLEAR_COMMITMENT;
    const queueBypass = trigger === STOPPED_QUEUE_TRIGGER;
    const keepClear = commitment === KEEP_CLEAR_COMMITMENT || compact || queueBypass;
    requireValid(commitment === undefined || (!queueBypass && commitment === PROGRESS_COMMITMENT) ||
      (keepClear && (trigger === undefined || trigger === SLOWER_LEADER_TRIGGER)) || (queueBypass && commitment === KEEP_CLEAR_COMMITMENT),
      `Invalid lane-change commitment policy: ${id}`);
    requireValid(trigger === undefined || trigger === ROADSIDE_STOP_TRIGGER || trigger === SLOWER_LEADER_TRIGGER || queueBypass,
      `Invalid lane-change trigger: ${id}`);
    const mobil = compileMobil(row.mobil, id);
    requireValid(!mobil || trigger === SLOWER_LEADER_TRIGGER, `MOBIL requires a slower-leader lane-change zone: ${id}`);
    const allowOvertakingReturn = row.allow_overtaking_return;
    requireValid(allowOvertakingReturn === undefined || (trigger === SLOWER_LEADER_TRIGGER && typeof allowOvertakingReturn === "boolean"),
      `Overtaking return requires a slower-leader lane-change zone: ${id}`);
    const type = types?.[0];
    requireValid(Array.isArray(types) && types.length === 1 && (type === "car" || trigger === SLOWER_LEADER_TRIGGER && type === "motorcycle") &&
      lanes.get(from).allowed_types.includes(type) && lanes.get(to).allowed_types.includes(type), `Invalid lane-change vehicle class: ${id}`);
    const minimumClosingSpeed = row.minimum_closing_speed_mps;
    requireValid(minimumClosingSpeed === undefined || (trigger === SLOWER_LEADER_TRIGGER &&
      Number.isFinite(minimumClosingSpeed) && minimumClosingSpeed >= 0), `Invalid minimum closing speed: ${id}`);
    const maximumLateralSpeed = row.maximum_lateral_speed_mps;
    requireValid(maximumLateralSpeed === undefined || (compact && Number.isFinite(maximumLateralSpeed) && maximumLateralSpeed > 0),
      `Invalid maximum lateral speed for compact lane change: ${id}`);
    const paceLateralEntry = row.pace_lateral_entry;
    requireValid(paceLateralEntry === undefined || (maximumLateralSpeed !== undefined && typeof paceLateralEntry === "boolean"),
      `Invalid lateral entry pacing: ${id}`);
    const crossing = row.prohibited_crossing;
    requireValid(crossing === undefined || (trigger === SLOWER_LEADER_TRIGGER && isRecord(crossing) &&
      Number.isSafeInteger(crossing.seed) && Number.isFinite(crossing.willingness_probability) &&
      crossing.willingness_probability >= 0 && crossing.willingness_probability <= 1), `Invalid prohibited crossing: ${id}`);
    const sourceWidth = lanes.get(from).width_m, targetWidth = lanes.get(to).width_m;
    const markingFraction = crossing?.marking_fraction === undefined ?
      (sourceWidth > 0 && targetWidth > 0 ? sourceWidth / (sourceWidth + targetWidth) : 0.5) : crossing.marking_fraction;
    requireValid(!crossing || Number.isFinite(markingFraction) && markingFraction > 0 && markingFraction < 1, `Invalid prohibited crossing fraction: ${id}`);
    requireValid(!filtering.has(from) && !filtering.has(to), `Lane-change zone overlaps motorcycle filtering: ${id}`);
    const otherPaths = map.lanes.filter(lane => lane.id !== from && lane.id !== to).map(lane =>
      ({ id: lane.id, points: lane.centerline_m }));
    const { source: sourcePart, target: targetPart, ...geometry } = compileLaneChangeGeometry(row, buildRoute, [...otherPaths, ...controls], compact);
    for (const [lane, part] of [[from, sourcePart], [to, targetPart]]) {
      for (const merge of map.merge_zones ?? []) {
        requireValid((!merge.approach_lane_ids.includes(lane) || part.end <= part.route.length - merge.hold_distance_m + EPS) &&
          (merge.target_lane_id !== lane || part.start >= (merge.outlet_clearance_m ?? 4) - EPS),
        `Lane-change interval intersects a merge guard: ${id}`);
      }
    }
    const alternatives = zones.get(from) ?? [];
    requireValid(alternatives.every(zone => zone.type !== type || zone.to !== to || sourcePart.end <= zone.start || sourcePart.start >= zone.end),
      `Overlapping outward lane-change intervals: ${id}`);
    const zone = { id, from, to, type, commitment: queueBypass ? KEEP_CLEAR_COMMITMENT : commitment, keepClear,
      trigger, queueBypass, minimumClosingSpeed, maximumLateralSpeed, paceLateralEntry, gapPolicy, mobil, allowOvertakingReturn,
      crossing: crossing && { ...crossing, markingFraction, progressAtMarking: progressForLateralFraction(markingFraction) },
      start: sourcePart.start, end: sourcePart.end, targetSegment: targetPart.route.parts[0].segment,
      targetStart: targetPart.start, targetEnd: targetPart.end, ...geometry, routes: new Map() };
    zonesById.set(id, zone);
    alternatives.push(zone);
    alternatives.sort((first, second) => first.start - second.start || (first.id < second.id ? -1 : Number(first.id > second.id)));
    zones.set(from, alternatives);
  }
  const restrictions = compileLaneChangeRestrictions(map.lane_change_restrictions, zonesById);
  // "off" (G27 1b D11): one engine stream per crossing seed, made here at compile, so a seed the stream refuses (-0, R32)
  // fails at reset rather than at the first marking decision; null keeps the legacy draw.
  const crossingStreams = new Map();
  if (!legacy) for (const zone of zonesById.values()) {
    if (!zone.crossing) continue;
    const stream = createEngineStream({ engine: "corridor", seed: zone.crossing.seed }); // every zone's seed is checked
    if (!crossingStreams.has(zone.crossing.seed)) crossingStreams.set(zone.crossing.seed, stream);
  }
  const crossingStream = legacy ? null : seed => crossingStreams.get(seed);

  function requiredEntry(start, end, profile, cruise, entryFront, dt, routeAllowed, continuation) {
    const center = (entryFront ?? profile.length) - profile.length / 2;
    function connect(lane, destination, excludedLanes) {
      const laneIds = network.findRoute(lane, destination, "car", { excludedLanes });
      const route = laneIds && buildRoute(laneIds);
      return route && routeAllowed(route) ? route : null;
    }
    const stages = [{ lane: start, center, visited: new Set([start]), preceding: [] }];
    for (const stage of stages) {
      for (const zone of zones.get(stage.lane) ?? []) {
        if (zone.type !== "car" || zone.trigger || stage.visited.has(zone.to)) continue;
        const { padding } = changeEnvelope(zone, profile);
        const run = zone.compactRun ?? zone.width * 8;
        const hold = zone.end - padding - run - cruise * dt - REQUIRED_HOLD_MARGIN_M;
        const enterAt = Math.max(stage.center, zone.start + padding);
        if (hold < enterAt) continue;
        const route = connect(zone.to, end, stage.visited);
        if (route) {
          return stage.preceding.reduceRight((next, prior) => ({ ...prior, next }), { zone, route, hold });
        }
        if (stage.preceding.length + 1 >= MAX_REQUIRED_TRANSFERS) continue;
        const onward = continuation === undefined ? buildRoute([zone.to]) : connect(zone.to, continuation, stage.visited);
        if (!onward || !routeAllowed(onward)) continue;
        const afterRun = zone.targetAt(enterAt + run);
        stages.push({ lane: zone.to, center: afterRun + cruise * COOLDOWN_SECONDS,
          visited: new Set([...stage.visited, zone.to]), preceding: [...stage.preceding, { zone, route: onward, hold }] });
      }
    }
    return null;
  }

  function targetRoute(zone, agent, closed) {
    if (agent.requiredTransfer) {
      const { route } = agent.requiredTransfer;
      return route.laneIds.some(id => closed.has(id)) ? null : route;
    }
    const group = agent.destinationGroup;
    const preferred = agent.route.laneIds.at(-1);
    const exclusions = group && closed.size ? [...closed] : [];
    const key = JSON.stringify([group?.id ?? null, preferred, exclusions]);
    if (!zone.routes.has(key)) {
      const options = { excludedLanes: new Set([zone.from, ...exclusions]) };
      zone.routes.set(key, findDestinationRoute(network, zone.to, preferred, group, agent.type, options, buildRoute));
    }
    return zone.routes.get(key);
  }

  function policyZones(agent) {
    if (agent.laneChange || agent.parking || agent.vehicleFailure || agent.roadIncidentIds?.length) return [];
    const part = routePartAt(agent.route, agent.position);
    const local = agent.position - part.offset;
    const sourceLane = part.segment.location.lane_id;
    if (sourceLane === undefined) return [];
    const options = agent.requiredTransfer ? [agent.requiredTransfer.zone] : zones.get(sourceLane) ?? [];
    return options.filter(zone => zone.from === sourceLane && !zone.trigger && zone.type === agent.type &&
      local < zone.end && !reversesTransfer(zone, agent.lastLaneChange?.zone));
  }

  function policyOptions(agent) {
    return policyZones(agent).map(zone => ({ zone_id: zone.id, target_lane_id: zone.to, source_s_m: [zone.start, zone.end] }));
  }

  function planPolicy(agent, requested, motion, checks, events) {
    const zone = policyZones(agent).find(row => row.id === requested);
    if (!zone) return { agent, reason: "unavailable_zone" };
    if (agent.requiredTransfer && agent.missedExitDestination && agent.position > agent.requiredTransfer.hold) {
      return { agent, reason: "outside_maneuver_window" };
    }
    if (agent.lastLaneChange && (motion.tick - agent.lastLaneChange.tick) * motion.dt < COOLDOWN_SECONDS) {
      return { agent, reason: "lane_change_cooldown" };
    }
    const { closed } = motion.traffic;
    if (closed.has(zone.to) || closed.has(zone.from)) return { agent, reason: "target_closed" };
    const route = targetRoute(zone, agent, closed);
    if (!route || route.laneIds.some(id => closed.has(id))) return { agent, reason: "target_route_unavailable" };
    const part = routePartAt(agent.route, agent.position);
    const proposalEvents = [];
    const proposal = planCandidate(agent, zone, { policyRoute: route }, part, agent.position - part.offset, motion, checks, proposalEvents);
    if (!proposal.laneChange) return { agent, reason: proposalEvents.find(row => row.type === "lane_change_blocked")?.reason ?? "outside_maneuver_window" };
    events.push(...proposalEvents);
    return { agent: proposal };
  }

  function plan(agent, motion, checks, events) {
    if (agent.laneChangeIntent?.approachSpeedLimit !== undefined) {
      agent = { ...agent, laneChangeIntent: { ...agent.laneChangeIntent, approachSpeedLimit: undefined } };
    }
    if ((agent.type !== "car" && agent.type !== "motorcycle") || agent.laneChange || agent.parking) return agent;
    if (agent.requiredTransfer && agent.missedExitDestination && agent.position > agent.requiredTransfer.hold) {
      events.push({ type: "missed_exit", agent_id: agent.id, requested_exit_lane_id: agent.destination,
        continuation_lane_id: agent.missedExitDestination, zone_id: agent.requiredTransfer.zone.id });
      return { ...agent, requiredTransfer: undefined, laneChangeIntent: undefined };
    }
    if (agent.lastLaneChange && (motion.tick - agent.lastLaneChange.tick) * motion.dt < COOLDOWN_SECONDS) return agent;
    const part = routePartAt(agent.route, agent.position);
    const local = agent.position - part.offset;
    const sourceLane = part.segment.location.lane_id;
    const options = agent.requiredTransfer ? [agent.requiredTransfer.zone] : zones.get(sourceLane);
    if (!options || (!agent.requiredTransfer && !agent.destinationGroup && agent.destination === sourceLane)) return agent;
    const occupied = motion.occupied.get(part.segment) ?? [];
    let fallback;
    for (const zone of options) {
      if (zone.type !== agent.type || local >= zone.end) continue;
      if (zone.allowOvertakingReturn ? !overtakingReturnClear(agent, zone, local, motion.occupied)
        : reversesTransfer(zone, agent.lastLaneChange?.zone)) continue;
      const obstruction = zone.trigger === ROADSIDE_STOP_TRIGGER ? nearestRoadsideStop(occupied, zone, agent.id, local) : undefined;
      if (zone.trigger === ROADSIDE_STOP_TRIGGER && obstruction === undefined) continue;
      let slowerLeader;
      if (zone.trigger === SLOWER_LEADER_TRIGGER || zone.queueBypass) {
        const recent = zone.paceLateralEntry && agent.laneChangeIntent?.zone === zone
          ? agent.laneChangeIntent.recent * Math.exp(-motion.dt / SPEED_DECAY_SECONDS) : agent.speed;
        const sightDistance = zone.queueBypass && motion.weather
          ? motion.weather.driverConditionsAt(poseAt(agent.route, agent.position, agent.speed).position_m, motion.tick)?.sight_distance_m
          : undefined;
        slowerLeader = beneficialLeader(agent, zone, local, occupied, motion.occupied.get(zone.targetSegment) ?? [],
          Math.max(recent, agent.speed), sightDistance, motion.legacy);
        if (!slowerLeader) continue;
        if (zone.crossing) {
          let wants = agent.markingDecisions?.get(zone.id);
          if (wants === undefined) {
            wants = willingToCross(agent.id, zone, crossingStream);
            if (local >= zone.start - EPS) {
              agent = { ...agent, markingDecisions: new Map(agent.markingDecisions).set(zone.id, wants) };
              events.push({ type: "lane_marking_decision", agent_id: agent.id, agent_type: agent.type, zone_id: zone.id,
                source_lane_id: zone.from, target_lane_id: zone.to, source_s_m: local, lead_vehicle_id: slowerLeader.id,
                decision: wants ? "attempt_crossing" : "respect_marking" });
            }
          }
          if (!wants) continue;
        }
      }
      const proposalEvents = [];
      const proposal = planCandidate(agent, zone, { obstruction, slowerLeader }, part, local, motion, checks, proposalEvents);
      if (proposal.laneChange) {
        events.push(...proposalEvents);
        return proposal;
      }
      if (!fallback || (!fallback.agent.laneChangeIntent.announced && proposal.laneChangeIntent.announced)) {
        fallback = { agent: proposal, events: proposalEvents };
      }
    }
    if (fallback) {
      events.push(...fallback.events);
      return fallback.agent.markingDecisions === agent.markingDecisions ? fallback.agent : { ...fallback.agent, markingDecisions: agent.markingDecisions };
    }
    return agent.laneChangeIntent?.zone.trigger ? { ...agent, laneChangeIntent: undefined } : agent;
  }

  function planCandidate(agent, zone, { obstruction, slowerLeader, policyRoute }, part, local, { dt, occupied, traffic },
    { gripAt, controlRoom, progressRoom, canUseRoute }, events) {
    const obstructionId = obstruction?.id;
    const history = agent.laneChangeIntent?.zone === zone && agent.laneChangeIntent.obstructionId === obstructionId
      ? agent.laneChangeIntent : null;
    const recent = Math.max(agent.speed, (history?.recent ?? 0) * Math.exp(-dt / SPEED_DECAY_SECONDS));
    const intent = { zone, recent, ...(obstruction && { obstructionId }),
      announced: history?.announced ?? false, blocked: history?.blocked ?? null };
    const next = { ...agent, laneChangeIntent: intent };
    const { radius, padding } = changeEnvelope(zone, agent.profile);
    const distance = zone.compactRun !== undefined ? Math.max(zone.compactRun, recent * 2) :
      zone.trigger === SLOWER_LEADER_TRIGGER ? Math.max(zone.width * 5, recent * 2.5) : Math.max(zone.width * 8, recent * 3);
    const stepRoom = agent.cruise * dt;
    const approach = Math.max(0, zone.start + padding - local);
    if (approach > 0 && (!zone.paceLateralEntry || approach > agent.cruise * INTENT_SECONDS)) return next;
    const candidateS = local + approach;
    const origin = agent.position + approach;
    // The vehicle still occupies the source lane during the entire lateral transfer.
    const sourceEnd = obstruction ? Math.min(zone.end, obstruction.from - agent.profile.gap) : zone.end;
    const remaining = sourceEnd - candidateS - padding - stepRoom;
    if ((!obstruction && remaining < distance) ||
        (!policyRoute && !slowerLeader && !intent.announced && remaining > distance + recent * INTENT_SECONDS + radius)) return next;
    const route = policyRoute ?? targetRoute(zone, agent, traffic.closed);
    if (!route || canUseRoute?.(route) === false) return next;

    const leaderId = slowerLeader?.id;
    const details = { agent_id: agent.id, zone_id: zone.id, source_lane_id: zone.from, target_lane_id: zone.to, source_s_m: local,
      ...(approach > 0 && { preview_source_s_m: candidateS }),
      ...triggerDetails(zone, obstructionId, leaderId), ...(policyRoute && { decision_source: "external_policy" }) };
    let blocker;
    const target = zone.targetAt(candidateS);
    const restricted = traffic.laneChangeRestrictions?.byZone.get(zone.id)?.filter(row =>
      row.to > candidateS - padding + EPS && row.from < candidateS + distance + padding + stepRoom - EPS);
    if (remaining < distance) {
      blocker = { reason: "source_obstruction", blocker_id: obstructionId, gap_m: Math.max(0, remaining), required_gap_m: distance };
    } else if (traffic.closed.has(zone.to) || traffic.closed.has(zone.from)) {
      blocker = { reason: "target_closed" };
    } else if (restricted?.length) {
      blocker = { reason: "temporary_marking", restriction_ids: restricted.map(row => row.id) };
    } else {
      const targetSpeed = agent.speed * zone.maxRatio;
      const braking = capabilityOf(agent, gripAt(poseAt(route, target, targetSpeed).position_m), legacy); // U5
      const stoppingDistance = targetSpeed * dt + targetSpeed ** 2 / (2 * braking);
      const targetRoom = controlRoom({ ...agent, route }, target + radius, stoppingDistance, target);
      blocker = targetRoom < stoppingDistance ? { reason: "target_control", gap_m: targetRoom, required_gap_m: stoppingDistance } :
        targetGap(agent, route, target, radius, occupied, gripAt, braking, targetSpeed,
          slowerLeader ? distance * zone.maxRatio : undefined, zone, dt);
    }
    if (!blocker && !zone.keepClear && slowerLeader?.speed_mps <= EPS && slowerLeader.from - local - padding - agent.profile.gap < distance) {
      blocker = { reason: "source_progress", blocker_id: slowerLeader.id,
        gap_m: Math.max(0, slowerLeader.from - local - padding - agent.profile.gap), required_gap_m: distance };
    }
    if (!blocker && (policyRoute || zone.keepClear || zone.commitment === PROGRESS_COMMITMENT || slowerLeader || agent.requiredTransfer)) {
      // The distance-based lateral path cannot progress without longitudinal room on both lanes.
      const keepClear = policyRoute || zone.keepClear || agent.requiredTransfer;
      const required = keepClear ? distance + stepRoom : agent.profile.length;
      const sourceRoom = progressRoom(agent, origin + radius, required, origin);
      if (sourceRoom < required - EPS) blocker = { reason: keepClear ? "source_clearance" : "source_progress",
        gap_m: sourceRoom, required_gap_m: required };
      else {
        const targetRequired = required * zone.maxRatio;
        const clear = progressRoom({ ...agent, route }, target + radius, targetRequired, target);
        if (clear < targetRequired - EPS) blocker = { reason: keepClear ? "target_clearance" : "target_progress",
          gap_m: clear, required_gap_m: targetRequired };
      }
    }
    const change = { zone, route, radius, distance, origin, sourceOffset: part.offset,
      ...(obstruction && { obstructionId }), ...(slowerLeader && { leaderId }), ...(policyRoute && { policy: true }) };
    if (!blocker && zone.maximumLateralSpeed !== undefined) {
      change.speedEnvelope = compileSpeedEnvelope(zone, distance);
      const currentGrip = gripAt(poseAt(agent.route, agent.position, agent.speed).position_m);
      const entryGrip = approach > 0 ? gripAt(poseAt(agent.route, origin, agent.speed).position_m) : currentGrip;
      const braking = capabilityOf(agent, Math.min(currentGrip, entryGrip), legacy); // U5
      const maxEntrySpeed = laneChangeSpeedLimit(change, origin, braking, dt) + braking * dt;
      const approachSpeed = brakingApproachLimit(maxEntrySpeed, approach, braking, dt);
      const freeSpeed = approach > 0 ? Math.min(agent.cruise, agent.speed + agent.profile.acceleration * currentGrip * dt) : agent.speed;
      if (freeSpeed > approachSpeed + EPS) {
        blocker = { reason: "lateral_speed_entry", speed_mps: agent.speed, max_entry_speed_mps: maxEntrySpeed };
        if (zone.paceLateralEntry) {
          intent.approachSpeedLimit = approachSpeed;
          blocker.pacing = true;
        }
      }
    }
    if (approach > 0 && !blocker?.pacing) return next;
    if (!intent.announced) events.push({ type: "lane_change_intent", ...details });
    intent.announced = true;
    if (blocker) {
      const key = JSON.stringify([blocker.reason, blocker.blocker_id, blocker.restriction_ids]);
      if (intent.blocked !== key) events.push({ type: "lane_change_blocked", ...details, ...blocker });
      intent.blocked = key;
      return next;
    }
    events.push({ type: "lane_change_start", ...details, speed_mps: agent.speed,
      ...(zone.keepClear && { commitment_policy: zone.commitment, transfer_distance_m: distance }),
      ...(change.speedEnvelope && { maximum_lateral_speed_mps: zone.maximumLateralSpeed }),
      ...(zone.minimumClosingSpeed !== undefined && slowerLeader && { source_closing_speed_mps: agent.speed - slowerLeader.speed_mps }) });
    return { ...next, laneChange: change };
  }

  // G27 1b C-MZ1 rev 5.1 D1 (world.fork()): the compiled zones (geometry, target functions, the destination memo zone.routes) are registered as immutable
  // and the instance is shared. Its closure memory is pure: zone.routes is a memo of findDestinationRoute by its key (the routes are the scenario's cached
  // routes), restrictions.at is a memo of the active schedule by tick interval (its result depends only on the tick; emitChanges compares the rows by id when the
  // objects differ), and the crossing streams are counter-hash streams (no draw state). No per-run state lives here: an agent's manoeuvre state (laneChange,
  // laneChangeIntent, requiredTransfer, markingDecisions, lastLaneChange) lives on the agent and is copied with it.
  const api = { plan, policyOptions, planPolicy, restrictions, requiredEntry, fork };
  function fork({ register }) {
    register(zones);
    register(zonesById);
    return api;
  }
  return api;
}

function changeEnvelope(zone, profile) {
  const radius = Math.hypot(profile.length, profile.width) / 2 + (zone.curved ? CURVED_ENVELOPE_MARGIN_M : 0);
  return { radius, padding: Math.max(radius, radius / zone.minRatio) };
}

function nearestRoadsideStop(intervals, zone, agentId, local) {
  let nearest;
  const first = Math.max(local, zone.start);
  for (const row of intervals) {
    if (row.roadside_stop === true && row.id !== agentId && row.until > first + EPS && row.from <= zone.end + EPS &&
        (nearest === undefined || row.from < nearest.from)) nearest = row;
  }
  return nearest;
}

function triggerDetails(zone, obstructionId, leaderId) {
  if (obstructionId !== undefined) return { trigger: zone.trigger, obstruction_id: obstructionId };
  if (leaderId === undefined) return {};
  return { trigger: zone.trigger, lead_vehicle_id: leaderId, ...(zone.crossing && { marking_crossing: "prohibited" }) };
}

function nearestLeader(rows, position, agentId) {
  let nearest;
  for (const row of rows) {
    if (row.id !== agentId && (row.from + row.until) / 2 >= position &&
        (nearest === undefined || row.from < nearest.from)) nearest = row;
  }
  return nearest;
}

function nearestFollower(rows, position, agentId) {
  let nearest;
  for (const row of rows) {
    if (row.id !== agentId && (row.from + row.until) / 2 < position &&
        (nearest === undefined || row.until > nearest.until)) nearest = row;
  }
  return nearest;
}

// C-38: the MOBIL record of a vehicle at `local` with its speed scaled by `ratio`. D15: the comfort deceleration is the agent's
// trait in "off" (the profile's own comfort when it has one, else the capability); "pre-g27" (no trait) keeps the old formula.
// D14: profile.braking is max_decel_mps2.
function mobilVehicleAt(agent, local, ratio, legacy) {
  const half = agent.profile.length / 2;
  return { from: local - half, until: local + half, speed_mps: agent.speed * ratio,
    cruise_mps: agent.cruise, gap_m: agent.profile.gap, acceleration_mps2: agent.profile.acceleration,
    comfort_braking_mps2: comfortTraitAt(agent, legacy, "C-38 MOBIL") ?? agent.profile.driverComfortBrakingMps2 ?? Math.min(2, agent.profile.braking) };
}

function beneficialLeader(agent, zone, center, sourceRows, targetRows, sightSpeed, sightDistance = Infinity, legacy) {
  const leader = nearestLeader(sourceRows, center, agent.id);
  const lookahead = zone.queueBypass ? QUEUE_LOOKAHEAD_SECONDS : 3;
  if (!leader || leader.roadside_stop || leader.speed_mps > agent.cruise - 1 ||
      (zone.queueBypass && (!Number.isFinite(leader.braking_mps2) || leader.disabled_vehicle ||
        leader.road_incident || leader.road_pedestrian || leader.road_object || leader.speed_mps > QUEUE_LEADER_MAX_SPEED_MPS)) ||
      (zone.minimumClosingSpeed !== undefined && agent.speed - leader.speed_mps < zone.minimumClosingSpeed) ||
      leader.from - center - agent.profile.length / 2 > Math.min(sightDistance, Math.max(8, sightSpeed * lookahead))) return undefined;
  const targetCenter = zone.targetAt(center);
  const target = nearestLeader(targetRows, targetCenter, agent.id);
  if (zone.mobil) {
    const vehicleAt = (local, ratio) => mobilVehicleAt(agent, local, ratio, legacy);
    return mobilPermits({ ego: vehicleAt(center, 1), shifted: vehicleAt(targetCenter, zone.maxRatio), sourceLead: leader,
      sourceBehind: nearestFollower(sourceRows, center, agent.id), targetLead: target,
      targetBehind: nearestFollower(targetRows, targetCenter, agent.id) }, zone.mobil) ? leader : undefined;
  }
  // Compare projected headway first. Current braking and swept space are checked separately.
  const sourceRoom = leader.from - center + 2 * leader.speed_mps;
  const targetRoom = target === undefined ? Infinity : (target.from - targetCenter + 2 * target.speed_mps) / zone.maxRatio;
  return targetRoom > sourceRoom + agent.profile.length ? leader : undefined;
}

// streamFor is null under "pre-g27"; in "off" it returns the engine stream of a seed (G27 1b D11), key [zone id].
function willingToCross(agentId, { crossing, id }, streamFor) {
  if (crossing === undefined || crossing.willingness_probability === 1) return true;
  if (crossing.willingness_probability === 0) return false;
  if (streamFor === null) {
    const draw = createHash("sha256").update(JSON.stringify([crossing.seed, id, agentId])).digest().readUIntBE(0, 6) / 2 ** 48;
    return draw < crossing.willingness_probability;
  }
  return engineUniform(streamFor(crossing.seed), "engine.corridor.no_crossing_line", agentId, [id]) < crossing.willingness_probability;
}

function reversesTransfer(candidate, previous) {
  return previous && previous.from === candidate.to && previous.to === candidate.from &&
    candidate.end > previous.targetStart && candidate.start < previous.targetEnd;
}

function overtakingReturnClear(agent, zone, local, occupied) {
  const previous = agent.lastLaneChange;
  if (!previous?.leaderId || !reversesTransfer(zone, previous.zone)) return false;
  const rear = zone.targetAt(local) - agent.profile.length / 2;
  const overtaken = (occupied.get(zone.targetSegment) ?? []).filter(row => row.id === previous.leaderId);
  return overtaken.length > 0 && overtaken.every(row => rear >= row.until + agent.profile.gap - EPS);
}

function brakingTravel(speed, brake, time) {
  const elapsed = Math.min(time, speed / brake);
  return elapsed * (speed - brake * elapsed / 2);
}

export function relativeBrakingGap(followerSpeed, followerBrake, frontSpeed, frontBrake, staticGap) {
  const frontStop = frontSpeed / frontBrake;
  const followerStop = GAP_SECONDS + followerSpeed / followerBrake;
  const closureAt = time => followerSpeed * Math.min(time, GAP_SECONDS) +
    brakingTravel(followerSpeed, followerBrake, Math.max(0, time - GAP_SECONDS)) -
    brakingTravel(frontSpeed, frontBrake, time);
  let closure = Math.max(0, closureAt(GAP_SECONDS), closureAt(frontStop), closureAt(followerStop));
  // Inside the interval where both are braking, peak closure can precede either stop.
  if (followerBrake > frontBrake) {
    const equalSpeedAt = (followerSpeed + followerBrake * GAP_SECONDS - frontSpeed) / (followerBrake - frontBrake);
    if (equalSpeedAt > GAP_SECONDS && equalSpeedAt < Math.min(frontStop, followerStop)) {
      closure = Math.max(closure, closureAt(equalSpeedAt));
    }
  }
  return staticGap + closure;
}

function targetGap(agent, route, position, radius, occupied, gripAt, braking, targetSpeed, transferDistance, zone, dt) {
  const intervals = occupied.get(route.parts[0].segment) ?? [];
  const need = (speed, braking, gap) => Math.max(gap, speed * GAP_SECONDS + speed ** 2 / (2 * braking));
  const requiredFront = need(targetSpeed, braking, agent.profile.gap);
  for (const row of intervals) {
    if (agent.id === row.id) continue;
    const center = (row.from + row.until) / 2;
    const leader = center >= position;
    const gap = leader ? row.from - position - radius : position - radius - row.until;
    const useRelative = zone.gapPolicy === RELATIVE_BRAKING_GAP && row.speed_mps > EPS && Number.isFinite(row.braking_mps2) &&
      row.braking_mps2 > 0 && !row.roadside_stop && !row.disabled_vehicle && !row.road_incident && !row.road_object && !row.road_pedestrian;
    const rowBrake = !leader || useRelative ? row.braking_mps2 * gripAt(poseAt(route, center, 0).position_m) : 0;
    let required = useRelative ? (leader ? relativeBrakingGap(targetSpeed, braking * zone.minRatio, row.speed_mps, rowBrake, agent.profile.gap) :
      relativeBrakingGap(row.speed_mps, rowBrake, agent.speed * zone.minRatio, braking * zone.maxRatio, row.gap_m)) :
      leader ? requiredFront : need(row.speed_mps, rowBrake, row.gap_m);
    // The new swept body can be visible to the rear driver before the ego
    // advances. Leave room for that driver's next step against a stationary sweep.
    if (zone.allowOvertakingReturn && !leader && Number.isFinite(row.gap_m) && Number.isFinite(row.speed_mps)) {
      required = Math.max(required, row.gap_m + (row.speed_mps + (row.acceleration_mps2 ?? 0) * dt) * dt);
    }
    if (gap < required - EPS) return { reason: leader ? "target_leader" : "target_follower",
      blocker_id: row.id, gap_m: gap, required_gap_m: required };
    if (leader && transferDistance !== undefined && (row.roadside_stop || row.disabled_vehicle) &&
        gap < transferDistance + agent.profile.gap - EPS) return { reason: "target_progress",
      blocker_id: row.id, gap_m: gap, required_gap_m: transferDistance + agent.profile.gap };
  }
  return null;
}

export function laneChangeTargetPosition(change, sourcePosition) {
  return change.zone.targetAt(sourcePosition - change.sourceOffset);
}

const quintic = p => p ** 3 * (10 + p * (-15 + 6 * p));
const quinticRate = p => 30 * p ** 2 * (1 - p) ** 2;

function progressForLateralFraction(fraction) {
  let left = 0, right = 1;
  for (let i = 0; i < 48; i++) {
    const middle = (left + right) / 2;
    if (quintic(middle) < fraction) left = middle;
    else right = middle;
  }
  return (left + right) / 2;
}

function compileSpeedEnvelope(zone, distance) {
  return Array.from({ length: SPEED_ENVELOPE_SECTIONS }, (_, i) => {
    const left = i / SPEED_ENVELOPE_SECTIONS;
    const right = (i + 1) / SPEED_ENVELOPE_SECTIONS;
    const steepest = Math.max(left, Math.min(0.5, right));
    // The normal component comes from the blended target tangent and the quintic lateral displacement.
    const gradient = zone.targetNormalRate * quintic(right) + zone.width * quinticRate(steepest) / distance;
    return { start: left * distance, end: right * distance, speed: zone.maximumLateralSpeed / gradient };
  });
}

function brakingApproachLimit(speed, room, braking, dt) {
  if (room <= 0) return speed;
  const brakeStep = braking * dt;
  return Math.max(speed, Math.sqrt(brakeStep ** 2 + speed ** 2 + 2 * braking * room) - brakeStep);
}

export function laneChangeSpeedLimit(change, position, braking, dt) {
  if (!change?.speedEnvelope) return Infinity;
  const s = position - change.origin;
  let limit = Infinity;
  for (const { start, end, speed } of change.speedEnvelope) {
    if (s >= end) continue;
    const room = start - s;
    // Use one step of travel plus braking distance to reach a downstream cap.
    const approach = brakingApproachLimit(speed, room, braking, dt);
    limit = Math.min(limit, approach);
  }
  return limit;
}

export function laneChangePose(agent, source) {
  const { zone, origin, distance, route, sourceOffset } = agent.laneChange;
  const p = Math.max(0, Math.min(1, (agent.position - origin) / distance));
  const fraction = quintic(p);
  const slope = quinticRate(p) / distance;
  let displacement = zone.lateral;
  let direction;
  if (zone.curved) {
    const targetS = laneChangeTargetPosition(agent.laneChange, agent.position);
    const target = poseAt(route, targetS, zone.ratioAt(agent.position - sourceOffset));
    const sourceTangent = poseAt(agent.route, agent.position, 1).velocity_mps;
    displacement = target.position_m.map((value, i) => value - source.position_m[i]);
    direction = sourceTangent.map((value, i) => (1 - fraction) * value + fraction * target.velocity_mps[i] + slope * displacement[i]);
  } else {
    direction = zone.axis.map((value, i) => value + slope * displacement[i]);
  }
  return { ...source, position_m: source.position_m.map((value, i) => value + fraction * displacement[i]),
    velocity_mps: direction.map(value => value * agent.speed), yaw_rad: Math.atan2(direction[1], direction[0]),
    ...(source.pitch_rad !== undefined && { pitch_rad: Math.atan2(direction[2], Math.hypot(direction[0], direction[1])) }),
    lane_change: { zone_id: zone.id, target_lane_id: zone.to, progress: p } };
}

export function finishLaneChange(agent, tick, events, previousPosition = agent.position) {
  const change = agent.laneChange;
  if (!change) return agent;
  const { zone, route, sourceOffset } = change;
  if (zone.crossing) {
    const { progressAtMarking, markingFraction } = zone.crossing;
    const position = change.origin + progressAtMarking * change.distance;
    if (previousPosition < position && agent.position >= position) {
      const pose = laneChangePose({ ...agent, position, speed: 0 }, poseAt(agent.route, position, 0));
      events.push({ type: "lane_marking_crossed", agent_id: agent.id, agent_type: agent.type, zone_id: zone.id,
        source_lane_id: zone.from, target_lane_id: zone.to, source_s_m: position - sourceOffset, position_m: pose.position_m,
        marking_fraction: markingFraction, step_fraction: (position - previousPosition) / (agent.position - previousPosition),
        ...triggerDetails(zone, change.obstructionId, change.leaderId) });
    }
  }
  if (agent.position < change.origin + change.distance) return agent;
  const local = agent.position - sourceOffset;
  const next = { ...agent, route, position: laneChangeTargetPosition(change, agent.position), speed: agent.speed * zone.ratioAt(local),
    laneChange: undefined, laneChangeIntent: undefined, requiredTransfer: agent.requiredTransfer?.next,
    lastLaneChange: { zone, tick: tick + 1, leaderId: change.leaderId } };
  events.push({ type: "lane_change_end", agent_id: agent.id, zone_id: zone.id,
    source_lane_id: zone.from, target_lane_id: zone.to, source_s_m: local, ...destinationAssignment(next),
    ...triggerDetails(zone, change.obstructionId, change.leaderId), ...(change.policy && { decision_source: "external_policy" }) });
  events.push({ type: "lane_enter", agent_id: agent.id, lane_id: zone.to });
  return next;
}

// test-only exports (no production importer): the C-38 MOBIL vehicle record.
export { mobilVehicleAt };
