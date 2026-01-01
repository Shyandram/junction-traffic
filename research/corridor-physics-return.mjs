import { nativeCore } from "../physics/native-core.js";
import { findDestinationRoute } from "./corridor-destinations.mjs";
import { footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";
import { poseAt } from "./route-geometry.mjs";

const MAX_POSITION_ERROR_M = 0.05;
const MAX_ANGLE_ERROR_RAD = 0.02;
const MAX_STATIONARY_RATE = 1e-8;
const nativeProjectStations = nativeCore?.projectPhysicsReturnStations;
const nativeGeometryFit = nativeCore?.checkPhysicsReturnGeometry;
const nativeOverlap = nativeCore?.findPhysicsOverlap;
if (nativeCore && (typeof nativeProjectStations !== "function" || typeof nativeGeometryFit !== "function" ||
  typeof nativeOverlap !== "function")) {
  throw new Error("Rebuild JUNCTION_NATIVE_CORE for physics handoff geometry");
}
const SPAN_STRIDE = 11, STATION_STRIDE = 4;
const FOOTPRINT_STRIDE = 9;
const FIT_OUTSIDE = 0, FIT_ALIGNED = 2, FIT_CHECK_REFERENCE = 3;
const geometryCache = new WeakMap();
const fitPacket = nativeGeometryFit ? new Float64Array(16) : null;

function packFootprint(buffer, offset, { body, base, top }) {
  const { x, y, ux, uy, halfLength, halfWidth, radius } = body;
  buffer.set([x, y, ux, uy, halfLength, halfWidth, radius, base, top], offset);
}

// Allow an accepted placement to be reserved for later receipts in the same step.
export function createPhysicsOccupancy(others, additionalCapacity = 0) {
  if (!nativeOverlap) return {
    add: placement => others.push(placement),
    findOverlap: ({ body, base, top }) => others.findIndex(other =>
      base < other.top && top > other.base && footprintsOverlap(body, other.body)),
  };
  const occupied = new Float64Array((others.length + additionalCapacity) * FOOTPRINT_STRIDE);
  const candidate = new Float64Array(FOOTPRINT_STRIDE);
  let end = 0;
  const add = placement => {
    packFootprint(occupied, end, placement);
    end += FOOTPRINT_STRIDE;
  };
  for (const other of others) add(other);
  return {
    add,
    findOverlap(placement) {
      packFootprint(candidate, 0, placement);
      return nativeOverlap(candidate, occupied.subarray(0, end));
    },
  };
}

function returnGeometry(route) {
  const key = route.parts.length === 1 && route.parts[0].offset === 0 ? route.parts[0].segment : route;
  const cached = geometryCache.get(key);
  if (cached) return cached;
  const count = route.parts.reduce((size, { segment }) => size + segment.spans.length, 0);
  const geometry = new Float64Array(count * SPAN_STRIDE);
  let row = 0;
  for (const { segment, offset: partOffset } of route.parts) {
    for (const { start: [x, y, z], direction: [dx, dy, dz], offset, end } of segment.spans) {
      geometry.set([x, y, z, dx, dy, dz, partOffset, offset, end, Math.atan2(dy, dx), Math.atan2(dz, Math.hypot(dx, dy))],
        row * SPAN_STRIDE);
      row += 1;
    }
  }
  geometryCache.set(key, geometry);
  return geometry;
}

function nearestStation(route, x, y) {
  let best;
  for (const part of route.parts) {
    for (const span of part.segment.spans) {
      const [dx, dy] = span.direction;
      const [sx, sy] = span.start;
      const along = Math.max(0, Math.min(span.end - span.offset, (x - sx) * dx + (y - sy) * dy));
      const ex = x - sx - dx * along;
      const ey = y - sy - dy * along;
      const distance = Math.hypot(ex, ey);
      if (!best || distance < best.distance) {
        best = { s_m: part.offset + span.offset + along, distance, lateral: -ex * dy + ey * dx, yaw: Math.atan2(dy, dx) };
      }
    }
  }
  return best;
}

// Reuse the compiled spans across front, centre and stopped-body projection queries.
export function compileReturnStationProjection(route) {
  if (!nativeProjectStations) return points => points.map(([x, y]) => nearestStation(route, x, y));
  const geometry = returnGeometry(route);
  let coordinates, projected;
  return points => {
    if (!points.length) return [];
    if (!geometry.length) return points.map(() => undefined);
    const size = points.length * 2;
    if (!coordinates || coordinates.length < size) {
      coordinates = new Float64Array(size);
      projected = new Float64Array(points.length * STATION_STRIDE);
    }
    points.forEach(([x, y], index) => {
      coordinates[index * 2] = x;
      coordinates[index * 2 + 1] = y;
    });
    nativeProjectStations(geometry, coordinates.subarray(0, size), projected);
    return points.map((_, index) => {
      const row = index * STATION_STRIDE;
      return { s_m: projected[row], distance: projected[row + 1], lateral: projected[row + 2], yaw: projected[row + 3] };
    });
  };
}

function stationaryAlignment(pose, actor) {
  const difference = pose.yaw_rad - actor.yaw_rad;
  return Math.hypot(...pose.position_m.map((value, i) => value - actor.position_m[i])) <= MAX_POSITION_ERROR_M &&
    Math.abs(Math.atan2(Math.sin(difference), Math.cos(difference))) <= MAX_ANGLE_ERROR_RAD &&
    Math.abs(pose.pitch_rad - actor.pitch_rad) <= MAX_ANGLE_ERROR_RAD && Math.abs(actor.roll_rad) <= MAX_ANGLE_ERROR_RAD &&
    Math.hypot(...actor.velocity_mps) <= MAX_STATIONARY_RATE && Math.abs(actor.yaw_rate_rad_s ?? 0) <= MAX_STATIONARY_RATE;
}

function returnFit(approach, position, profile, actor) {
  const [x, y, z] = actor.position_m, [vx, vy, vz] = actor.velocity_mps;
  fitPacket.set([position, approach.length, profile.length, x, y, z, actor.yaw_rad, actor.pitch_rad, actor.roll_rad,
    vx, vy, vz, actor.yaw_rate_rad_s ?? 0, MAX_POSITION_ERROR_M, MAX_ANGLE_ERROR_RAD, MAX_STATIONARY_RATE]);
  return nativeGeometryFit(returnGeometry(approach), fitPacket);
}

export function preparePhysicsReturn({ lane_id: lane, s_m: position }, record, closed, scenario) {
  const { actor, profile, trip, response, boundaryExternal } = record;
  const { laneWidths, network, buildRoute, controls, mergeGuard, pathConflicts, canClearMergeOutlet, waitingAreas } = scenario;
  const width = laneWidths.get(lane);
  requireValid(!waitingAreas?.byLane.has(lane), `Physics return cannot start inside waiting area lane ${lane}`);
  requireValid(trip && Number.isFinite(width) && width >= profile.width && !closed.has(lane),
    `Physics return requires an open lane of sufficient width and a known trip: ${actor.id}`);
  const rear = position - profile.length / 2, front = position + profile.length / 2;
  const approach = buildRoute([lane]);
  const fit = nativeGeometryFit ? returnFit(approach, position, profile, actor) : undefined;
  requireValid(fit === undefined ? rear >= 0 && front < approach.length : fit !== FIT_OUTSIDE,
    `Physics return requires the full vehicle inside ${lane}`);
  const pose = poseAt(approach, position, 0, true);
  requireValid(fit === FIT_ALIGNED || ((fit === undefined || fit === FIT_CHECK_REFERENCE) && stationaryAlignment(pose, actor)),
    `Physics return requires stationary lane alignment: ${actor.id}`);
  const excluded = new Set(closed);
  for (const [id, laneWidth] of laneWidths) if (laneWidth !== undefined && laneWidth < profile.width) excluded.add(id);
  const route = findDestinationRoute(network, lane, trip.destination, trip.destinationGroup, actor.type,
    { excludedLanes: excluded }, ids => {
      if (!network.allowsRoute(ids, actor.type) || new Set(ids).size !== ids.length) return null;
      const candidate = buildRoute(ids);
      return canClearMergeOutlet(candidate, profile) && waitingAreas?.supportsRoute(candidate, actor.type, profile) !== false ? candidate : null;
    });
  requireValid(route, `Physics return requires an open continuation: ${actor.id}`);
  const components = actor.damage?.components;
  const agent = { ...trip, id: actor.id, type: actor.type, profile, response, boundaryExternal, route,
    start: lane, position, speed: 0, wait: null,
    ...(components?.length && { damage: { disabled: false, components: structuredClone(components) } }) };
  const reservations = new Map();
  controls.singleLane?.reserveLaneObstacle(lane, { id: agent.id, from: rear, until: front }, reservations);
  requireValid(!reservations.size && !mergeGuard?.protectsPlacement(agent, rear, front) &&
    !pathConflicts?.protectsPlacement(agent, rear, front), `Physics return intersects a protected traffic region: ${actor.id}`);
  return { agent, pose };
}
