import { nativeCore } from "../physics/native-core.js";
import { capabilityOf } from "./corridor-capability.mjs";
import { findDestinationRoute } from "./corridor-destinations.mjs";
import { roadsideBody } from "./corridor-roadside-stops.mjs";
import { footprintsOverlap } from "./planar-footprints.mjs";
import { indexIds, requireValid } from "./road-map.mjs";
import { poseAt, routePartAt } from "./route-geometry.mjs";

const EPS = 1e-8;
const REFUGE_WAIT_SECONDS = 5;
const nativeFailureStop = nativeCore?.classifyVehicleFailureStop;
if (nativeCore && typeof nativeFailureStop !== "function") throw new Error("Rebuild JUNCTION_NATIVE_CORE for vehicle failure stops");

export const failureStopStatus = Object.freeze({ moving: 0, waiting: 1, timing: 2, stopped: 3, abandoned: 4 });

export function classifyFailureStop(agent, tick, dt, forced) {
  const { vehicleFailure: failure, speed, position, profile } = agent;
  const front = position + profile.length / 2;
  const stopFront = failure.stopFront ?? NaN;
  const stoppedSeconds = (tick - (failure.stoppedSinceTick ?? tick)) * dt;
  const mayAbandon = Boolean(failure.lane_change_zone_ids || failure.refugeBlockage);
  if (nativeFailureStop) return nativeFailureStop(speed, front, stopFront, stoppedSeconds, EPS, REFUGE_WAIT_SECONDS,
    Number(Boolean(agent.requiredTransfer)), Number(mayAbandon), Number(Boolean(agent.laneChange)), Number(forced));
  if (speed > EPS) return failureStopStatus.moving;
  const waitingForRefuge = agent.requiredTransfer || front < stopFront - EPS;
  const canAbandon = mayAbandon && !agent.laneChange;
  if (waitingForRefuge && !forced) {
    if (!canAbandon) return failureStopStatus.waiting;
    if (stoppedSeconds < REFUGE_WAIT_SECONDS) return failureStopStatus.timing;
  }
  return waitingForRefuge && canAbandon ? failureStopStatus.abandoned : failureStopStatus.stopped;
}

export function compileEmergencyPullovers(map, buildRoute) {
  const rows = map.emergency_pullovers === undefined ? [] : map.emergency_pullovers;
  indexIds(rows, "emergency pullover");
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const byEntry = new Map();
  for (const { id, entry_lane_id: entry, refuge_lane_id: refuge, stop_front_s_m: stop } of rows) {
    const target = lanes.get(refuge);
    requireValid(entry !== refuge && lanes.get(entry)?.successors.includes(refuge) && target &&
      Number.isFinite(target.width_m) && target.width_m > 0 && Number.isFinite(stop) && stop > 0 &&
      stop < buildRoute([refuge]).length, `Invalid emergency pullover: ${id}`);
    if (!byEntry.has(entry)) byEntry.set(entry, []);
    byEntry.get(entry).push({ id, refuge, stop, width: target.width_m, types: target.allowed_types });
  }
  return byEntry;
}

export function planVehicleFailure(agent, cap, options, { buildRoute, network, mergeGuard, laneChanges, laneWidths,
  closed, dt, grip, berthFree, canStopInRefuge, canUseRoute = () => true, legacy }) {
  const continuationLaneId = agent.vehicleFailure?.continuationLaneId ?? agent.route.laneIds.at(-1);
  const failure = { state: "seeking_refuge", max_speed_mps: cap, continuationLaneId };
  const { segment, offset } = routePartAt(agent.route, agent.position);
  const lane = segment.location.lane_id;
  const index = agent.route.laneIds.indexOf(lane);
  const transition = agent.route.transitions[index];
  const front = agent.position + agent.profile.length / 2;
  const brakingDistance = agent.speed * dt + agent.speed ** 2 / (2 * capabilityOf(agent, grip, legacy));
  const available = option => !closed.has(option.refuge) && option.types.includes(agent.type) && option.width >= agent.profile.width &&
    option.stop >= agent.profile.length && canStopInRefuge(option.refuge, option.stop - agent.profile.length) &&
    berthFree(option.refuge, option.stop - agent.profile.length, option.stop);
  let best;
  const canChangePlan = cap > 0 && lane !== undefined && !closed.has(lane) && !agent.laneChange && !agent.offset_m &&
    !agent.roadIncidentIds?.length && !agent.waitingArea && front <= (transition?.entry ?? offset + segment.length) + EPS;
  if (canChangePlan) {
    for (const option of options.get(lane) ?? []) {
      if (!available(option)) continue;
      const ids = [...agent.route.laneIds.slice(0, index + 1), option.refuge];
      if (new Set(ids).size !== ids.length || !network.allowsRoute(ids, agent.type)) continue;
      const route = buildRoute(ids);
      if (mergeGuard?.canReroute(agent, route) === false || !canUseRoute(route)) continue;
      const stopFront = route.parts.at(-1).offset + option.stop;
      if (stopFront - front < brakingDistance || best && (stopFront > best.stopFront ||
        stopFront === best.stopFront && option.id > best.id)) continue;
      best = { id: option.id, refuge: option.refuge, route, stopFront, berthFront: option.stop };
    }
  }
  const clearedIntent = { requiredTransfer: undefined, laneChangeIntent: undefined };
  if (!best && canChangePlan && laneChanges && agent.type === "car") {
    let lateral;
    for (const [entry, refs] of options) for (const option of refs) {
      if (closed.has(entry) || !available(option)) continue;
      const plan = laneChanges.requiredEntry(lane, option.refuge, agent.profile, agent.cruise, front - offset, dt, route =>
        route.laneIds.every(id => !closed.has(id) && (laneWidths.get(id) ?? Infinity) >= agent.profile.width) &&
        (route.laneIds.at(-1) !== option.refuge || route.laneIds.at(-2) === entry) && canUseRoute(route), continuationLaneId);
      if (!plan || plan.hold + offset - agent.position < brakingDistance) continue;
      const zoneIds = [];
      let terminal;
      for (let stage = plan; stage; stage = stage.next) {
        zoneIds.push(stage.zone.id);
        terminal = stage.route;
      }
      if (lateral && (zoneIds.length > lateral.zoneIds.length || zoneIds.length === lateral.zoneIds.length && option.id > lateral.option.id)) continue;
      lateral = { option, plan, zoneIds, stopFront: terminal.parts.at(-1).offset + option.stop };
    }
    if (lateral) return { ...agent, laneChangeIntent: undefined, missedExitDestination: undefined,
      requiredTransfer: { ...lateral.plan, hold: lateral.plan.hold + offset }, vehicleFailure: { ...failure, pullover_id: lateral.option.id,
        refuge_lane_id: lateral.option.refuge, lane_change_zone_ids: lateral.zoneIds, stopFront: lateral.stopFront,
        berthFront: lateral.option.stop } };
  }
  if (!best) return { ...agent, ...clearedIntent, vehicleFailure: { ...failure, state: "braking_in_lane", max_speed_mps: 0 } };
  return { ...agent, ...clearedIntent, route: best.route, vehicleFailure: { ...failure, pullover_id: best.id,
    refuge_lane_id: best.refuge, stopFront: best.stopFront, berthFront: best.berthFront } };
}

export function failureObservation({ stopFront, berthFront, stoppedSinceTick, continuationLaneId, refugeBlockage, nextRefugeSearchTick, ...reported }) {
  if (reported.lane_change_zone_ids) reported.lane_change_zone_ids = [...reported.lane_change_zone_ids];
  return reported;
}

export function findRefugeBlockage(agent, closed, obstacles, buildRoute) {
  if (isRefugeRouteClosed(agent, closed)) return { reason: "route_closed" };
  if (!obstacles.length) return null;
  const { refuge_lane_id: lane, berthFront } = agent.vehicleFailure;
  const { length, width, height = agent.type === "motorcycle" ? 1.65 : 1.5 } = agent.profile;
  const route = buildRoute([lane]);
  const { segment } = route.parts[0];
  const rear = berthFront - length;
  const candidates = obstacles.filter(({ occupied }) => occupied.some(row => row.segment === segment &&
    row.interval.from < berthFront && rear < row.interval.until));
  if (!candidates.length) return null;
  const berth = roadsideBody({ ...poseAt(route, berthFront - length / 2, 0, true), id: agent.id,
    length_m: length, width_m: width, height_m: height });
  const blocker = candidates.find(row => row.top > berth.base && berth.top > row.base && footprintsOverlap(row.body, berth.body));
  return blocker ? { reason: "berth_occupied", blocker_id: blocker.actor.id } : null;
}

export function isRefugeRouteClosed(agent, closed) {
  if (!closed.size) return false;
  if (closed.has(agent.vehicleFailure.refuge_lane_id)) return true;
  if (!agent.requiredTransfer) {
    const rear = agent.position - agent.profile.length / 2;
    return agent.route.parts.some(({ segment, end }) => end > rear && closed.has(segment.location.lane_id));
  }
  if (closed.has(routePartAt(agent.route, agent.position).segment.location.lane_id)) return true;
  for (let stage = agent.requiredTransfer; stage; stage = stage.next) {
    if (closed.has(stage.zone.to) || !stage.next && stage.route.laneIds.some(lane => closed.has(lane))) return true;
  }
  return false;
}

export function repairContinuation(agent, closed, { buildRoute, network, laneWidths, mergeGuard, canClearMergeOutlet, waitingAreas }) {
  if (agent.roadIncidentIds?.length) return null;
  const { route, position, profile, vehicleFailure } = agent;
  const rear = position - profile.length / 2;
  const { continuationLaneId } = vehicleFailure;
  if (vehicleFailure.unreached_refuge_lane_id && route.laneIds.at(-1) !== continuationLaneId) {
    const lane = routePartAt(route, position).segment.location.lane_id;
    const index = route.laneIds.indexOf(lane);
    const transition = route.transitions[index];
    if (index >= 0 && !closed.has(lane) && transition && position + profile.length / 2 <= transition.entry + EPS) {
      const prefix = route.laneIds.slice(0, index);
      const candidate = continueFrom(lane, prefix, continuationLaneId);
      if (candidate) return candidate;
    }
  }
  if (route.parts.some(({ segment, end }) => end > rear && closed.has(segment.location.lane_id))) return null;
  if (!vehicleFailure.refuge_lane_id) return route;

  // Preserve the full route prefix so the body and existing movement reservations stay in place.
  return continueFrom(route.laneIds.at(-1), route.laneIds.slice(0, -1), agent.destination);

  function continueFrom(start, prefix, destination) {
    const excluded = new Set([...prefix, ...closed]);
    for (const [lane, width] of laneWidths) if (width !== undefined && width < profile.width) excluded.add(lane);
    return findDestinationRoute(network, start, destination, agent.destinationGroup, agent.type,
      { prefixLanes: prefix, excludedLanes: excluded }, tail => {
        const ids = [...prefix, ...tail];
        if (new Set(ids).size !== ids.length) return null;
        const candidate = buildRoute(ids);
        return canClearMergeOutlet(candidate, profile) && mergeGuard?.canReroute(agent, candidate) !== false &&
          waitingAreas?.supportsRoute(candidate, agent.type, profile) !== false ? candidate : null;
      });
  }
}
