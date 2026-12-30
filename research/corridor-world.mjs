import { dirname, resolve } from "node:path";
import { legacyTable } from "../library/engine-tables.js";
import { LEGACY } from "../library/data/legacy.js";
import { LIBRARY } from "../library/index.js";
import { V0_PARAMETER_SET, compileParameterSet, createStream, drawValue } from "../library/behaviour/index.js";
import { comfortTraitAt } from "./corridor-comfort-trait.mjs";
import { resolveBehaviourLegacy } from "../physics/behaviour-legacy.js";
import { checkLongitudinalInvariant, invariantMode } from "../physics/g27-invariants.js";

import { boundaryProfile, boundaryResult, compileBoundaryExchange, InvalidBoundaryAction, parseLaneChangeRequests, parseSpeedCaps,
  validateBoundaryArrivals } from "./corridor-boundary.mjs";
import { compileCorridorControls } from "./corridor-controls.mjs";
import { compileCorridorCrossings } from "./corridor-crossings.mjs";
import { completedDestination, destinationAssignment, findDestinationRoute } from "./corridor-destinations.mjs";
import { classifyFailureStop, compileEmergencyPullovers, failureObservation, failureStopStatus, findRefugeBlockage,
  planVehicleFailure, repairContinuation } from "./corridor-emergency-pullovers.mjs";
import { compileCorridorDriverProfiles } from "./corridor-driver-profiles.mjs";
import { compileDriverResponse } from "./corridor-driver-response.mjs";
import { planEmergencyJunctions } from "./corridor-emergency-junction.mjs";
import { advanceEmergencyOffset, compileEmergencyPassage, emergencySeamRoom, reserveEmergencySeam } from "./corridor-emergency-passage.mjs";
import { advanceEmergencyResponse, compileEmergencyResponse, prepareEmergencyUpdates } from "./corridor-emergency-response.mjs";
import { jointSingleLaneSpan, singleLaneAllows } from "./corridor-single-lane.mjs";
import { compileEmergencySignalPlan, EMERGENCY_SIGNAL_SOURCE } from "./corridor-emergency-signal-plan.mjs";
import { chooseFiltering, compileLaneFiltering } from "./corridor-filtering.mjs";
import { advanceSeamFiltering, compileSeamFiltering } from "./corridor-seam-filtering.mjs";
import { compileLaneChanges, finishLaneChange, laneChangePose, laneChangeSpeedLimit, laneChangeTargetPosition } from "./corridor-lane-change.mjs";
import { compileLowSpeedHeadway, compileOpeningAcceleration, LEADER_BRAKING, leaderBrakingSpeed, openingAccelerationFactor, REST_SNAP_MPS } from "./corridor-leader-braking.mjs";
import { capabilityOf, cappedCapabilityOf } from "./corridor-capability.mjs";
import { advanceLongitudinalVehicle, asksStartResponse, canStopBefore, stationarySafeSpeed } from "./corridor-longitudinal.mjs";
import { OVERRUN_CLASSES, contactOnset, overrunClass, overrunEpisodes } from "./corridor-overrun.mjs";
import { compileMergeGuard, MERGE_OUTLET_CLEARANCE_M } from "./corridor-merge-guard.mjs";
import { bareJunctionPlan, compareRequestOrder } from "./corridor-bare-junction.mjs";
import { compileMovementClearance } from "./corridor-movement-clearance.mjs";
import { advanceNativeCenteredBatch, appendRoadOccupancy, beginRoadOccupancy, createNativeRoadOccupancy, hasNativeRoadOccupancy,
  nativeRoadAdmissionBlocked, nativeRoadClearance, projectNativeOccupancy, projectNativeOccupancyBatch, repackRoadOccupancy } from "./corridor-native-occupancy.mjs";
import { CorridorParking, indexParkingFacilities } from "./corridor-parking.mjs";
import { compilePathConflicts } from "./corridor-path-conflicts.mjs";
import { preparePhysicsFeed } from "./corridor-physics-feed.mjs";
import { preparePhysicsReturn } from "./corridor-physics-return.mjs";
import { compileQueueStartResponse, recordQueueStartResponse } from "./corridor-queue-start.mjs";
import { compileSignalSetback } from "./corridor-stop-setback.mjs";
import { compileRedEntryBehavior } from "./corridor-red-behavior.mjs";
import { activeRightTurnOnRed } from "./corridor-right-turn-on-red.mjs";
import { railApproachSpeed } from "./corridor-rail-crossing.mjs";
import { emptyRoadIncidents, prepareRoadIncidents, roadIncidentSpeedLimit } from "./corridor-road-incidents.mjs";
import { contactIncident, contactPairKey, pedestrianContactIncident, resolveContacts } from "./corridor-contact-incidents.mjs";
import { footprint, footprintsOverlap, sweptPlanarFootprints } from "./planar-footprints.mjs";
import { compileRoadsideStops, projectRoadsideStops } from "./corridor-roadside-stops.mjs";
import { activeStopControl, advanceStopState, compileStopCompliance, stopControlHolds } from "./corridor-stop-controls.mjs";
import { surfaceGripAt } from "./corridor-surface-patches.mjs";
import { advanceTransitStop, compileTransitStops, interruptTransit, planTransitStops, transitObservation, transitStopRoom } from "./corridor-transit.mjs";
import { compileWeather } from "./corridor-weather.mjs";
import { availableWaitingSlot, compileWaitingAreas, finishWaitingAreaStep, waitingAreaEvent, waitingAreaExtent,
  waitingAreaPlan, waitingAreaPose, waitingExitHolds, waitsForNextGreen } from "./corridor-waiting-areas.mjs";
import { chooseWaitingAreaQueues } from "./corridor-waiting-queue-choice.mjs";
import { advanceWaitingTransfer, planWaitingTransfers, reserveWaitingTransfer, waitingTransferPose } from "./corridor-waiting-transfer.mjs";
import { activeYieldRule, earliestArrival, findYieldBlocker } from "./corridor-yield.mjs";
import { compileYellowCommitment } from "./corridor-yellow-commitment.mjs";
import { compileRangeSensors } from "./range-sensors.mjs";
import { compileDriverVisibility } from "./driver-visibility.mjs";
import { createLaneNetwork, indexIds, isId, isRecord, requireValid } from "./road-map.mjs";
import { compileRoutes, poseAt, routePartAt, visitRouteSections } from "./route-geometry.mjs";
import { readJson, scenarioFile, validateManifest } from "./scene-input.mjs";
import { expandSignalCycles, intervalAt, isRed, PERMISSIVE_GREEN, ruleState } from "./signal-timeline.mjs";
import { compileTurnCalendar } from "./site-turn-calendar.mjs";

const MODEL = "lane-following-v1";
export const ADAPTIVE_QUEUED_ENTRY = "adaptive-queued-v1";
// G15 admission modes (spec §5.1; research/corridor-g15-admission.test.mjs cites SUMO's insertion rule they follow).
// I1: insert at exactly the requested speed, also after a delay, or wait.
export const DEMAND_SPEED_ENTRY = "demand-speed-v1";
// I2: I1 at the request tick, the adaptive queued speed (queuedEntrySpeed) on later ticks.
export const DEMAND_SPEED_ADAPTIVE_ENTRY = "demand-speed-adaptive-v1";
// I4: the requested speed whenever the footprint is free; a diagnostic oracle, never a model.
export const FIELD_REPLAY_ORACLE_ENTRY = "field-replay-oracle-v1";
const ADMISSION_MODES = [ADAPTIVE_QUEUED_ENTRY, DEMAND_SPEED_ENTRY, DEMAND_SPEED_ADAPTIVE_ENTRY, FIELD_REPLAY_ORACLE_ENTRY];
// The terms of the #admitToRoad spacing minimum, in evaluation order: the `binding` a reduced admission speed reports.
export const ADMISSION_SPACING_TERMS = Object.freeze(["leader_room", "transfer", "transit", "gate", "boundary", "merge_room",
  "merge_entry", "path_conflict"]);
const TOLERANCE = 1e-8;
// I1's speed comparison (G15 Task 9 brief), `assumed`: a float tolerance.
const DEMAND_SPEED_TOLERANCE = 1e-9;
const WEATHER_REACTION_S = 1.2;
// C-77: the crossing-preview deceleration cap. Its own cap, not implicit rule 14 (U4), so it stays 1.6 in both flag states.
const C77_DECELERATION_CAP_MPS2 = 1.6;

// D15 (R30): in "off" a vehicle carries its comfort deceleration as a per-vehicle trait, drawn through the behaviour library.
// v0 is a point mass equal to the class capability (max_decel_mps2), so the draw returns it exactly (1a Review Focus 2);
// phase 2 will give it a spread. The seed is irrelevant to a point mass, so it is fixed. Compiled once, on first use.
let comfortTraitOf;
// TODO(phase 2): the run seed must be supplied here (fixed 0 today: v0 is a point mass, so the seed cannot change a draw).
function comfortTraitDrawer() {
  if (comfortTraitOf === undefined) {
    const compiled = compileParameterSet(V0_PARAMETER_SET);
    const stream = createStream({ modelVersion: compiled.modelVersion, seed: 0, purposes: compiled.purposes });
    comfortTraitOf = (type, id) => drawValue(stream, compiled.lookup("corridor", "comfort_decel_mps2", type), id);
  }
  return comfortTraitOf;
}

// D15, the C-02 planner expression. `trait` is agent.comfortDecelMps2: set in "off" (the profile's own comfort when it has one,
// else the class capability), undefined under "pre-g27", where the old expression stays verbatim. With the point-mass trait
// min(braking, trait * grip) equals the old expression bit for bit (braking = capability * grip <= trait * grip).
function preferredBrakingOf(profile, trait, braking, grip) {
  if (trait === undefined) return profile.driverComfortBrakingMps2 === undefined ? braking : Math.min(braking, profile.driverComfortBrakingMps2 * grip);
  return Math.min(braking, trait * grip);
}
const responseRoles = new Set(["police", "ambulance", "fire_engine", "tow_truck", "road_maintenance", "incident_command",
  "engineering_rescue", "hazmat_response"]);
// Vehicle profiles: the library's legacy snapshot (library/data/legacy.js `corridor`, the numbers this file held before
// sub-project 2, pinned in research/corridor-library.test.mjs) with the mapped variant's finite length_m, width_m and
// height_m on top (library batch 3). Two-wheelers take only length and width: the scooter's height excludes the rider.
// acceleration, braking, gap and longVehicle are calibrated model parameters and stay legacy. A missing (NaN) library
// value keeps the legacy number (R13). Map order is the pending-type order.
const FOOTPRINT_FIELDS = { length_m: "length", width_m: "width", height_m: "height" };
const TWO_WHEELERS = new Set(["motorcycle", "bicycle"]);

// D14: the snapshot names the capability max_decel_mps2; the engine keeps its identifier `profile.braking` (R8), mapped here in place.
// profile.braking still exists because every engine read of the capability (and the pre-g27 `min(2, braking)` expression) uses that name.
const renameCapability = row =>
  Object.fromEntries(Object.entries(row).map(([key, value]) => [key === "max_decel_mps2" ? "braking" : key, value]));

function buildCorridorProfiles() {
  const table = Object.fromEntries(Object.entries(legacyTable("corridor")).map(([type, row]) => [type, renameCapability(row)]));
  for (const [type, profile] of Object.entries(table)) {
    const id = LIBRARY.resolve(LEGACY.corridor.types[type].variant);
    if (id < 0) continue;
    for (const [field, key] of Object.entries(FOOTPRINT_FIELDS)) {
      if (key === "height" && TWO_WHEELERS.has(type)) continue;
      const value = LIBRARY.value(id, field);
      if (Number.isFinite(value)) profile[key] = value;
    }
  }
  return table;
}

const profiles = new Map(Object.entries(buildCorridorProfiles()));
export const CORRIDOR_VEHICLE_TYPES = Object.freeze([...profiles.keys()]);

export function corridorVehicleProfile(type) {
  const profile = profiles.get(type);
  requireValid(profile, `Unsupported corridor vehicle type: ${type}`);
  return Object.freeze({ ...profile });
}

export function corridorVehicleSpacing(type) {
  const profile = profiles.get(type);
  requireValid(profile, `Unsupported corridor vehicle type: ${type}`);
  return { length_m: profile.length, gap_m: profile.gap };
}

export function corridorVehicleFootprint(type) {
  const profile = profiles.get(type);
  requireValid(profile, `Unsupported corridor vehicle type: ${type}`);
  return { length_m: profile.length, width_m: profile.width };
}

export function corridorVehicleBraking(type) {
  const profile = profiles.get(type);
  requireValid(profile, `Unsupported corridor vehicle type: ${type}`);
  return profile.braking;
}

export function corridorVehicleAcceleration(type) {
  const profile = profiles.get(type);
  requireValid(profile, `Unsupported corridor vehicle type: ${type}`);
  return profile.acceleration;
}

// Near misses of closed_loop.behaviour_legacy that would otherwise be ignored and run the default (G27 1b review M6).
const LEGACY_KEY_MISSPELLINGS = ["behavior_legacy", "behaviourLegacy", "behaviorLegacy"];

/**
 * D58 (implicit rule 2): the following model a manifest runs. A manifest without closed_loop.following runs the moving
 * leader (leader-braking-v1) in "off" and the stationary-wall rule (no model) under "pre-g27". Every read of the key in
 * validation and compile goes through here, so a default cannot be honoured at one site and missed at another.
 */
function followingModel(manifest, legacy) {
  return manifest.closed_loop.following ?? (legacy ? undefined : LEADER_BRAKING);
}

/** Validates a corridor manifest and returns the resolved behaviour legacy flag (true for "pre-g27"). */
function validateCorridorManifest(manifest, { useEnv = true } = {}) {
  validateManifest(manifest);
  requireValid(manifest.closed_loop?.model === MODEL, `Expected closed-loop model ${MODEL}`);
  requireValid(manifest.closed_loop.vehicle_variants === undefined || manifest.closed_loop.vehicle_variants === null,
    "closed_loop.vehicle_variants is read by the native core only");
  for (const key of LEGACY_KEY_MISSPELLINGS) {
    requireValid(!Object.hasOwn(manifest.closed_loop, key), `Unknown closed_loop key ${key}: the behaviour legacy flag is closed_loop.behaviour_legacy`);
  }
  // The flag is resolved before the following checks: the default following model depends on it (D58).
  const legacy = resolveBehaviourLegacy(manifest.closed_loop.behaviour_legacy, { useEnv });
  requireValid(manifest.closed_loop.following === undefined || manifest.closed_loop.following === LEADER_BRAKING,
    "Unsupported corridor following model");
  const following = followingModel(manifest, legacy);
  const headway = manifest.closed_loop.leader_headway_s;
  requireValid(headway === undefined || (following === LEADER_BRAKING &&
    Number.isFinite(headway) && headway >= manifest.step_ns / 1e9),
  "Leader headway requires leader-braking-v1 and a finite value of at least one time step");
  // A number, or a per-vehicle distribution checked in full by compileSignalSetback (corridor-stop-setback.mjs).
  const signalSetback = manifest.closed_loop.signal_stop_setback_m;
  requireValid(signalSetback === undefined || isRecord(signalSetback) || Number.isFinite(signalSetback) && signalSetback >= 0,
    "Signal stop setback must be a finite nonnegative distance");
  const admission = manifest.closed_loop.admission;
  requireValid(admission === undefined || ADMISSION_MODES.includes(admission), "Unsupported corridor admission model");
  requireValid(![DEMAND_SPEED_ENTRY, DEMAND_SPEED_ADAPTIVE_ENTRY].includes(admission) || following === LEADER_BRAKING,
    "Demand-speed admission requires leader-braking-v1");
  const diagnostic = manifest.closed_loop.diagnostic_only;
  requireValid(diagnostic === undefined || typeof diagnostic === "boolean", "closed_loop.diagnostic_only must be a boolean");
  requireValid(admission !== FIELD_REPLAY_ORACLE_ENTRY || diagnostic === true, "field-replay-oracle-v1 is diagnostic only");
  requireValid(manifest.closed_loop.admission_occupancy === undefined || manifest.closed_loop.admission_occupancy === "end-of-step",
    "Unsupported corridor admission occupancy");
  return legacy;
}

function parkingCanClearControl(route, profile, trackedMovements) {
  const last = route.transitions.findLast(transition => trackedMovements.has(transition.movementId));
  return !last || route.length - last.exit >= profile.length - TOLERANCE;
}

/**
 * `useEnvLegacy` (default true) lets an absent closed_loop.behaviour_legacy fall back to the JUNCTION_BEHAVIOUR_LEGACY switch;
 * record-writing entry points pass false (G27 1b R1). Loading only checks the flag; the world compiles it (prepareScenario).
 */
export async function loadCorridorScenario(manifestPath, { useEnvLegacy = true } = {}) {
  const manifest = await readJson(manifestPath);
  validateCorridorManifest(manifest, { useEnv: useEnvLegacy !== false }); // also resolves (and so checks) the behaviour legacy flag
  const base = dirname(resolve(manifestPath));
  const { signals, closures: closurePath, parking: parkingPath, pedestrians: pedestrianPath,
    weather: weatherPath, range_sensors: sensorPath, signal_faults: faultPath, driver_visibility: driverPath,
    driver_response: responsePath, emergency_response: emergencyPath } = manifest.closed_loop;
  const optional = (path, label) => path === undefined ? undefined : readJson(scenarioFile(base, path, label));
  const [map, arrivals, signalIntervals = [], closures = [], parking, pedestrians, weather, range_sensors, signalFaults, driver_visibility,
    driver_response, emergency_response] = await Promise.all([
    readJson(scenarioFile(base, manifest.map, "map")),
    readJson(scenarioFile(base, manifest.closed_loop.demand, "demand")),
    optional(signals, "signal plan"),
    optional(closurePath, "closure schedule"),
    optional(parkingPath, "parking configuration"),
    optional(pedestrianPath, "pedestrian demand"),
    optional(weatherPath, "weather configuration"),
    optional(sensorPath, "range sensor configuration"),
    optional(faultPath, "signal fault schedule"),
    optional(driverPath, "driver visibility configuration"),
    optional(responsePath, "driver response configuration"),
    optional(emergencyPath, "emergency response configuration"),
  ]);
  const signalCycles = signalIntervals?.format?.startsWith("red-green-cycle-") ? signalIntervals : undefined;
  return { manifest, map, arrivals,
    signalIntervals: signalCycles ? expandSignalCycles(signalCycles, manifest.duration_ticks) : signalIntervals,
    // v2 keeps the plan beside the rows: a walk group's clearance is only told apart from a vehicle amber there
    ...(signalCycles?.format === "red-green-cycle-v2" && { signalCycles }),
    closures, parking, pedestrians, weather, range_sensors,
    ...(signalFaults !== undefined && { signalFaults }), ...(driver_visibility !== undefined && { driver_visibility }),
    ...(driver_response !== undefined && { driver_response }), ...(emergency_response !== undefined && { emergency_response }) };
}

/**
 * G27 1b C-MZ1 MZ-6 (plan rev 3, 2.1 / 2.7): the merge-zone arbitration switch closed_loop.merge_arbitration = "c-mz1" (opt-in until MZ-9). With it, every merge
 * zone of the map is ARBITRATED: the world prepares its scenario from the map with those zones removed (the C-MZ1 prototype's world, oracleSceneJson), so no merge-guard
 * rule, event, onset operand or admission order sees them, and the zone list is kept only in the arbiter config. Returns { effective (the scenario prepareScenario reads),
 * config (null without the switch; else frozen { mode, zones, targets: the zones' target lanes, whose seams get no bare-junction arbitration }) }. `records`: a
 * record-writing entry point (useEnvLegacy false) refuses the switch, so it cannot alter a record.
 */
export function arbitratedScenario(scenario, { records = false } = {}) {
  requireValid(isRecord(scenario) && isRecord(scenario.manifest), "Expected a corridor scenario");
  const closedLoop = scenario.manifest.closed_loop;
  if (!isRecord(closedLoop) || !Object.hasOwn(closedLoop, "merge_arbitration")) return { effective: scenario, config: null };
  requireValid(closedLoop.merge_arbitration === "c-mz1", 'closed_loop.merge_arbitration must be "c-mz1"');
  requireValid(!records, "closed_loop.merge_arbitration is not accepted by a record-writing entry point (C-MZ1 is opt-in until MZ-9)");
  const { merge_arbitration: _switch, ...rest } = closedLoop;
  const zones = scenario.map?.merge_zones ?? [];
  const effective = { ...scenario, manifest: { ...scenario.manifest, closed_loop: rest }, map: { ...scenario.map, merge_zones: [] } };
  // `lanes`: the approach and target lanes of the arbitrated zones. Involvement (spec 2.2) needs a body's front on an approach lane, or its rear not yet clear on the
  // target, so a step whose start has no body on these lanes has no region problem (MZ-6 A6: the arbiter is idle then)
  const config = deepFreeze({ mode: "c-mz1", zones: structuredClone(zones), targets: [...new Set(zones.map(zone => zone.target_lane_id))],
    lanes: [...new Set(zones.flatMap(zone => [...zone.approach_lane_ids, zone.target_lane_id]))] });
  return { effective, config };
}
/**
 * C-MZ1 MZ-6 Stage A: the arbiter is registered by research/corridor-merge-arbitration.mjs (an import cycle world <-> arbiter is avoided). A world with the switch on
 * refuses to step until one is registered. factory.create({ effective, config, previous }) returns a session { decide(world, step, levels, arrivals) ->
 * { arbiterCaps }, observe(step, frame, levels) -> { divergence }, idle(step, levels, events, next), fork(), result() }.
 */
let mergeArbiterFactory = null;
export function registerMergeArbiter(factory) {
  requireValid(typeof factory?.create === "function", "registerMergeArbiter expects { create }");
  mergeArbiterFactory = factory;
}
const deepFreeze = value => { if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.freeze(value); for (const part of Object.values(value)) deepFreeze(part); } return value; };

function prepareScenario(arbitrated, options = {}) {
  const { effective: scenario, config: mergeArbitration } = arbitrated;
  requireValid(isRecord(scenario), "Expected a corridor scenario");
  const { manifest, map, arrivals } = scenario;
  // G27 1b behaviour legacy flag (R1): "pre-g27" keeps every pre-G27 draw; "off" is the new default.
  const legacy = validateCorridorManifest(manifest, { useEnv: options.useEnvLegacy !== false });
  requireValid(map?.import_metadata?.controls_resolved !== false, "Imported map has unresolved traffic controls");
  const congestionRouting = compileCongestionRouting(manifest.closed_loop, manifest.step_ns / 1e9);
  let calendarResolver;
  const network = createLaneNetwork(map, { routing: manifest.closed_loop.routing, resolveCalendar: calendar => {
    calendarResolver ??= compileTurnCalendar(manifest.turn_calendar, manifest.step_ns, manifest.duration_ticks);
    return calendarResolver(calendar);
  } });
  const routeTurnPolicies = new WeakMap();
  const turnRestricted = network.scheduledRestrictions && (({ route, type }, transition, tick) => {
    let types = routeTurnPolicies.get(route);
    if (!types) routeTurnPolicies.set(route, types = new Map());
    if (!types.has(type)) {
      const indexed = network.scheduledRestrictions(route.laneIds, type);
      types.set(type, new Map([...indexed].map(([index, policies]) => [route.transitions[index], policies])));
    }
    return types.get(type).get(transition)?.some(intervals => intervalAt(intervals, tick));
  });
  const postedLimits = new Map(map.lanes.filter(lane => lane.speed_limit_mps !== undefined)
    .map(lane => [lane.id, [{ from: 0, until: Infinity, cap: lane.speed_limit_mps }]]));
  const boundary = compileBoundaryExchange(manifest.closed_loop, map);
  const laneWidths = (boundary || map.transit_stops?.length) && new Map(map.lanes.map(lane => [lane.id, lane.width_m]));
  const destinationGroups = new Map((map.destination_groups ?? []).map(({ id, lane_ids }) => [id, { id, lanes: [...lane_ids] }]));
  const filtering = compileLaneFiltering(map);
  const walkClearance = new Set(scenario.signalCycles?.groups?.filter(row => row.walk_clearance_ticks !== undefined).map(row => row.signal_group_id));
  const crossings = compileCorridorCrossings(map, scenario.pedestrians, manifest.duration_ticks, walkClearance);
  // G27 1b C-MZ1 rev 5.1 D1: every route (and every object inside it) is registered as immutable, so the whole-world fork shares it instead of copying
  // it; a segment is a key of the occupancy maps, so the fork must keep its identity. Registration changes no value and no frame.
  const forkStatics = new WeakSet();
  const compiledRoutes = compileRoutes(map);
  const buildRoute = laneIds => registerForkStatic(compiledRoutes(laneIds), forkStatics);
  const seamFiltering = compileSeamFiltering(map, filtering, buildRoute);
  const lateralFiltering = seamFiltering.lanes.size ? new Map([...filtering, ...Array.from(seamFiltering.lanes)
    .filter(id => !filtering.has(id)).map(id => [id, undefined])]) : filtering;
  const emergencyResponse = compileEmergencyResponse(scenario.emergency_response);
  const emergencyPassage = compileEmergencyPassage(map, buildRoute, scenario.emergency_response);
  requireValid(!emergencyResponse || boundary, "Emergency response requires a synchronous corridor");
  requireValid(!emergencyPassage || emergencyResponse, "Emergency passages require emergency_response settings");
  requireValid(!emergencyPassage || [...seamFiltering.lanes].every(id => !emergencyPassage.managedLanes.has(id)),
    "Motorcycle seams cannot share emergency passages");
  const occupancyFiltering = emergencyPassage ? new Map([...lateralFiltering, ...Array.from(emergencyPassage.managedLanes,
    id => [id, emergencyPassage.curves.get(id)])]) : lateralFiltering;
  const emergencyPullovers = compileEmergencyPullovers(map, buildRoute);
  const controls = compileCorridorControls(map, scenario.signalIntervals, scenario.closures, crossings.signalIds, crossings.localizedMovementIds,
    scenario.signalFaults, buildRoute, TOLERANCE);
  const waitingAreas = compileWaitingAreas(map, buildRoute, controls.permitted, profiles);
  const emergencySignalPlan = compileEmergencySignalPlan(scenario.emergency_response?.signal_priority, { map, permits: controls.permitted,
    externalSignalGroupIds: manifest.closed_loop.external_signal_group_ids, railSignalGroupIds: controls.railControl?.preemptionSignals,
    signalFaults: scenario.signalFaults });
  const movementClearances = compileMovementClearance(map, controls, crossings.movementIds, buildRoute, profiles);
  for (const id of crossings.movementIds) {
    requireValid(crossings.localizedMovementIds.has(id) || !controls.permitted.get(id)?.allowConcurrentFollowers,
      `Concurrent followers cannot use a whole-crosswalk pedestrian conflict: ${id}`);
  }
  const continuousMovements = new Set([...controls.permitted].filter(([, permit]) => permit.allowConcurrentFollowers).map(([id]) => id));
  const trackedMovements = new Set([...controls.permitted.keys(), ...crossings.movementIds]);
  const weather = scenario.weather === undefined ? null : compileWeather(scenario.weather);
  const sensors = scenario.range_sensors === undefined ? null : compileRangeSensors(scenario.range_sensors);
  const driverVisibility = scenario.driver_visibility === undefined ? null :
    compileDriverVisibility(scenario.driver_visibility, scenario.range_sensors?.obstacles);
  const { byId: facilities, entryLaneIds, exitLaneIds, initial } = indexParkingFacilities(scenario.parking, map);
  const mergeGuard = compileMergeGuard(map, buildRoute, TOLERANCE);
  const laneChanges = compileLaneChanges(map, buildRoute, network, lateralFiltering, { legacy });
  const jointInternalLanes = controls.singleLane?.internalLanes;
  if (jointInternalLanes?.size) for (const zone of map.lane_change_zones ?? []) {
    requireValid(!jointInternalLanes.has(zone.source_lane_id) && !jointInternalLanes.has(zone.target_lane_id),
      `Lane change zone ${zone.id} enters or leaves a joint single-lane interior`);
  }
  const pathConflicts = compilePathConflicts(map, buildRoute, lateralFiltering, profiles, TOLERANCE);
  const dt = manifest.step_ns / 1e9;
  const drawComfort = legacy ? null : comfortTraitDrawer();
  // R30: the trait, for one request (admission, restore and flow import all come through here), or nothing under "pre-g27".
  const comfortFor = (id, type, profile) => drawComfort === null ? {} :
    { comfortDecelMps2: profile.driverComfortBrakingMps2 ?? drawComfort(type, id) };
  const driverProfiles = compileCorridorDriverProfiles(manifest.closed_loop.driver_profiles, profiles, dt, { legacy });
  const duration = manifest.duration_ticks;
  const driverResponse = compileDriverResponse(scenario.driver_response, scenario.driver_visibility, duration);
  const transitStops = compileTransitStops(map, buildRoute, profiles.get("bus"), duration);
  const following = followingModel(manifest, legacy); // D58: absent key is leader-braking-v1 in "off", a stationary wall in "pre-g27"
  const leaderHeadway = following === LEADER_BRAKING ?
    manifest.closed_loop.leader_headway_s ?? Math.max(1, dt) : null;
  const leaderHeadwayForSpeed = compileLowSpeedHeadway(manifest.closed_loop.leader_low_speed_headway, leaderHeadway, dt);
  const leaderOpening = compileOpeningAcceleration(manifest.closed_loop.leader_opening_acceleration, leaderHeadway);
  const queueStart = compileQueueStartResponse(manifest.closed_loop.queue_start_response, profiles, dt, duration, TOLERANCE,
    { map, permits: controls.permitted, stepNs: manifest.step_ns, legacy });
  const redEntryBehavior = compileRedEntryBehavior(manifest.closed_loop.red_entry_behavior, profiles, scenario.signalIntervals, TOLERANCE, { legacy });
  const stopCompliance = compileStopCompliance(manifest.closed_loop.stop_compliance, profiles, { legacy });
  const yellowCommitment = compileYellowCommitment(manifest.closed_loop.yellow_commitment, scenario.signalIntervals, TOLERANCE);
  let { stops: roadsideStops, projectDisabled, projectObject } = compileRoadsideStops(map, buildRoute, profiles, duration,
    Boolean(boundary), emergencyPassage?.curves);
  if (!projectDisabled && manifest.closed_loop.external_flow === true) {
    // AV P2 D1b (ruling T0-R1): external-flow worlds may now take physics rows, so they need the disabled-vehicle and object
    // projections. Built lazily on the first physics row: the flag only builds these two callbacks (no roadside-stop rows here,
    // so the stops stay []), and an eager build cost more than the 5% budget of prepareScenario (advisory measurement).
    // The scenario is treated as immutable after prepare (as restoreFlow already assumes), so a late build equals an eager one.
    let projections;
    const projectionsFor = () => projections ??= compileRoadsideStops(map, buildRoute, profiles, duration, true, emergencyPassage?.curves);
    projectDisabled = (actor, profile, previous) => projectionsFor().projectDisabled(actor, profile, previous);
    projectObject = (actor, previous) => projectionsFor().projectObject(actor, previous);
  }
  if (!projectObject && !legacy && crossings.hasWalkers) {
    // Ruling 1b-AI ("off"): crosswalk walkers are projected as bodies on the vehicle lanes; built lazily like the external-flow projections above
    let walkerProjections;
    projectObject = (actor, previous) => (walkerProjections ??= compileRoadsideStops(map, buildRoute, profiles, duration, true, emergencyPassage?.curves)).projectObject(actor, previous);
  }
  for (const facility of facilities.values()) {
    requireValid(Number.isSafeInteger(duration + Math.max(facility.entry_service_ticks, facility.exit_service_ticks)),
      `Parking schedule overflow: ${facility.id}`);
  }
  const arrivalIds = indexIds(arrivals, "arrival");
  const pedestrianIds = indexIds(scenario.pedestrians ?? [], "pedestrian");
  const roadsideIds = roadsideStops.map(stop => stop.actor.id);
  for (const id of pedestrianIds) requireValid(!arrivalIds.has(id), `Duplicate pedestrian or arrival ID: ${id}`);
  for (const id of roadsideIds) requireValid(!arrivalIds.has(id) && !pedestrianIds.has(id) && !initial.some(vehicle => vehicle.id === id),
    `Duplicate roadside stop or actor ID: ${id}`);
  const externalFlow = manifest.closed_loop.external_flow === true;
  const allowedTypes = new Set(["car", "motorcycle", ...map.lanes.flatMap(lane => lane.allowed_types)]);
  const pendingTypes = [...profiles.keys()].filter(type => allowedTypes.has(type));
  const mergeClearances = new Map((map.merge_zones ?? []).map(({ target_lane_id, outlet_clearance_m }) =>
    [target_lane_id, outlet_clearance_m ?? MERGE_OUTLET_CLEARANCE_M]));
  const reservedIds = externalFlow ? new Set([...arrivalIds, ...pedestrianIds, ...roadsideIds, ...initial.map(vehicle => vehicle.id)]) : null;
  const routes = new Map();
  function canClearMergeOutlet(route, profile, frontArrival = false) {
    if (!profile.longVehicle || !mergeClearances.size) return true;
    // Ordinary completion is center-based. Parking and external handoff may
    // instead remove the vehicle as soon as its front reaches the route end.
    const tail = externalFlow || frontArrival ? profile.length : profile.length / 2;
    return route.parts.every(({ offset, segment }) => {
      const clearance = mergeClearances.get(segment.location.lane_id);
      return clearance === undefined || route.length - offset >= clearance + tail - TOLERANCE;
    });
  }

  function profileFor(id, type, cruise) {
    const profile = profiles.get(type);
    requireValid(profile && Number.isFinite(cruise) && cruise > 0 &&
      Number.isFinite(cruise * dt + cruise ** 2 / (2 * profile.braking)),
    `Invalid corridor arrival: ${id}`);
    const realized = driverProfiles?.(id, type, profile) ?? profile;
    if (realized !== profile) {
      const comfort = realized.driverComfortBrakingMps2 ?? realized.braking;
      requireValid(Number.isFinite(cruise ** 2 / (2 * comfort) + cruise * (realized.driverHeadwaySeconds ?? dt)),
        `Invalid realized driver stopping distance: ${id}`);
    }
    return realized === profile ? profile : { ...realized, driverSettings: {
      standstill_gap_m: realized.gap,
      ...(realized.driverHeadwaySeconds !== undefined && { following_headway_s: realized.driverHeadwaySeconds }),
      ...(realized.driverComfortBrakingMps2 !== undefined && { comfortable_braking_mps2: realized.driverComfortBrakingMps2 }),
    } };
  }
  function routeFor(start, end, type, profile, id, explicit, allowMissing = false) {
    requireValid(isId(start) && isId(end), `Invalid route endpoints for ${id}`);
    if (explicit !== undefined) {
      requireValid(Array.isArray(explicit) && explicit.length > 0 && explicit[0] === start && explicit.at(-1) === end &&
        Array.from(explicit).every(isId) && new Set(explicit).size === explicit.length, `Invalid explicit boundary route: ${id}`);
    }
    const key = JSON.stringify([explicit ?? [start, end], type, explicit !== undefined]);
    if (!routes.has(key)) {
      let laneIds;
      if (explicit === undefined) laneIds = network.findRoute(start, end, type);
      else {
        requireValid(network.allowsRoute(explicit, type), `Invalid explicit boundary route edge or restriction: ${id}`);
        laneIds = [...explicit];
      }
      if (laneIds) routes.set(key, buildRoute(laneIds));
    }
    let route = routes.get(key);
    if (allowMissing && !route) return null;
    requireValid(route, `No route for ${id}: ${start} -> ${end}`);
    if (waitingAreas && explicit === undefined && !waitingAreas.supportsRoute(route, type, profile)) {
      const excludedLanes = new Set(waitingAreas.incompatibleLanes(type, profile));
      const alternative = excludedLanes.size && network.findRoute(start, end, type, { excludedLanes });
      if (alternative) route = buildRoute(alternative);
    }
    requireValid(!waitingAreas || waitingAreas.supportsRoute(route, type, profile), `Invalid waiting area route or vehicle size: ${id}`);
    requireValid(route.length >= profile.length, `Route shorter than vehicle: ${id}`);
    requireValid(controls.singleLane?.supportsRoute(route) !== false, `Route starts or ends inside a joint single-lane control: ${id}`);
    requireValid(canClearMergeOutlet(route, profile), `Route too short to clear the merge outlet: ${id}`);
    requireValid((!controls.hasControls && !crossings.movementIds.size && !exitLaneIds.has(start)) ||
      route.parts[0].segment.length >= profile.length, `Controlled corridor entrance shorter than vehicle: ${id}`);
    return route;
  }
  function departureFor(facility, end, request) {
    requireValid(!entryLaneIds.has(end), `Parking exit cannot terminate at another parking entrance: ${end}`);
    const start = facility.exit_lane_id;
    return { ...request, start, destination: end, facilityId: facility.id,
      route: routeFor(start, end, request.type, request.profile, request.id) };
  }
  function prepareRequest(row, originalRequestTick, fromBoundary = false) {
    const { id, type, tick, start_lane_id: start, end_lane_id: end, destination_group_id: groupId, desired_mps: cruise,
      entry_front_s_m: entryFront, entry_speed_mps: entrySpeed = 0, parking, route_lane_ids: explicit,
      entry_lateral_offset_m: offset = 0, response_role, response_to, missed_exit_end_lane_id: missedExitDestination,
      red_entry: redEntry, transit_stop_ids: transitStopIds } = row;
    const base = profileFor(id, type, cruise);
    const profile = fromBoundary ? boundaryProfile(row, base) : base;
    requireValid(Number.isSafeInteger(tick) && tick >= 1 && tick <= duration, `Invalid corridor arrival tick: ${id}`);
    requireValid(originalRequestTick === undefined || (Number.isSafeInteger(originalRequestTick) &&
      originalRequestTick >= 1 && originalRequestTick <= tick), `Invalid original request tick: ${id}`);
    requireValid(!exitLaneIds.has(start), `Parking exit lane ${start} is reserved for facility departures`);
    const timing = originalRequestTick === undefined ? { tick } : { tick, originalRequestTick };
    const destinationGroup = groupId === undefined ? undefined : destinationGroups.get(groupId);
    if (groupId !== undefined) {
      requireValid(destinationGroup?.lanes.includes(end), `Destination group must contain the preferred end lane: ${id}`);
      requireValid(parking === undefined && destinationGroup.lanes.every(lane => !entryLaneIds.has(lane)),
        `Parking entrances cannot use a destination group: ${id}`);
    }
    const canPlanTransfer = laneChanges && type === "car" && explicit === undefined && parking === undefined &&
      !destinationGroup && !entryLaneIds.has(end);
    requireValid(missedExitDestination === undefined || (type === "car" && explicit === undefined && parking === undefined &&
      !destinationGroup && isId(missedExitDestination) && missedExitDestination !== end && missedExitDestination !== start &&
      !entryLaneIds.has(missedExitDestination)), `Invalid missed-exit continuation for ${id}`);
    let route = routeFor(start, end, type, profile, id, fromBoundary || transitStopIds !== undefined || waitingAreas ? explicit : undefined,
      canPlanTransfer || missedExitDestination !== undefined);
    let requiredTransfer;
    let missedAtEntry = false;
    if (!route) {
      requiredTransfer = canPlanTransfer && laneChanges.requiredEntry(start, end, profile, cruise, entryFront, dt, candidate =>
        candidate.length >= profile.length && canClearMergeOutlet(candidate, profile) && (!fromBoundary || fitsRouteLanes(candidate)) &&
        waitingAreas?.supportsRoute(candidate, type, profile) !== false, missedExitDestination);
      requireValid(requiredTransfer || missedExitDestination !== undefined, `No route or usable required transfer window for ${id}: ${start} -> ${end}`);
      missedAtEntry = !requiredTransfer;
      route = routeFor(start, missedExitDestination ?? start, type, profile, id);
    }
    function fitsRouteLanes(candidate) {
      return candidate.laneIds.every(lane => laneWidths.get(lane) === undefined || profile.width <= laneWidths.get(lane));
    }
    requireValid(response_role === undefined ? response_to === undefined :
      responseRoles.has(response_role) && (response_to === undefined || isId(response_to)), `Invalid response vehicle assignment: ${id}`);
    const response = response_role === undefined ? undefined : { response_role, ...(response_to !== undefined && { response_to }) };
    const request = { id, type, ...timing, start, destination: end, cruise, profile, route, ...(requiredTransfer && { requiredTransfer, missedExitDestination }),
      ...(missedAtEntry && { missedAtEntry, missedExitDestination }),
      ...(waitingAreas?.queueChoices.size && explicit !== undefined && { waitingAreaExplicitRoute: true }),
      ...(destinationGroup ? { destinationGroup } : {}), ...(response && { response }), ...comfortFor(id, type, profile) };
    if (redEntry !== undefined) {
      requireValid(isRecord(redEntry) && Object.keys(redEntry).length === 3, `Invalid vehicle red entry window: ${id}`);
      const { movement_id: movement, tick: redStart, until_tick: redEnd } = redEntry;
      let onRoute = route.transitions.some(row => row.movementId === movement);
      for (let stage = requiredTransfer; stage && !onRoute; stage = stage.next) {
        onRoute = stage.route.transitions.some(row => row.movementId === movement);
      }
      requireValid(onRoute && controls.permitted.get(movement)?.groupId !== undefined && Number.isSafeInteger(redStart) && redStart >= 1 &&
        Number.isSafeInteger(redEnd) && redEnd > redStart && redEnd <= duration + 1, `Invalid vehicle red entry window: ${id}`);
      request.redEntry = { movement, start: redStart, end: redEnd };
    }
    if (entryFront !== undefined) {
      requireValid(Number.isFinite(entryFront) && entryFront >= profile.length &&
        entryFront <= request.route.parts[0].segment.length, `Invalid entry front position for ${id}`);
      request.entryFront = entryFront;
    }
    const firstTransition = route.transitions[0];
    const firstSetback = controls.permitted.get(firstTransition?.movementId)?.singleLane?.setback;
    requireValid(!firstSetback || (entryFront ?? profile.length) <= firstTransition.entry - firstSetback + TOLERANCE,
      `Arrival ${id} starts beyond the uncontrolled single-lane yield point`);
    if (fromBoundary) {
      requireValid(fitsRouteLanes(route),
        `External vehicle body exceeds a route lane's declared width: ${id}`);
      request.boundaryExternal = true;
    }
    if (offset !== 0) {
      const zone = filtering.get(start);
      requireValid(type === "motorcycle" && zone && Number.isFinite(offset) && (zone.side === "left" ? offset > 0 : offset < 0) &&
        Math.abs(offset) + profile.width / 2 + zone.edge_clearance_m <= zone.width_m / 2 &&
        entryFront - profile.length >= zone.start_s_m && entryFront < zone.end_s_m - zone.return_margin_m,
      `Entry lateral offset is outside a surveyed motorcycle filtering window: ${id}`);
      request.offset_m = offset;
    }
    requireValid(Number.isFinite(entrySpeed) && entrySpeed >= 0 && entrySpeed <= cruise, `Invalid entry speed for ${id}`);
    if (entrySpeed > 0) request.entrySpeed = entrySpeed;
    if (transitStopIds !== undefined) {
      requireValid(parking === undefined && destinationGroup === undefined, `Transit stops require a fixed service route: ${id}`);
      request.transit = planTransitStops(transitStops, transitStopIds, request);
      requireValid(fitsRouteLanes(route), `Transit vehicle body exceeds a route lane's declared width: ${id}`);
      if (boundary) requireValid(request.transit.stops.at(-1).position + profile.length / 2 < route.length - TOLERANCE,
        `Transit stop must leave space before the outbound boundary: ${id}`);
    }
    if (parking === undefined) {
      requireValid(!entryLaneIds.has(end), `Parking entrance ${end} requires parking intent`);
      return request;
    }
    requireValid(isRecord(parking), `Invalid parking intent: ${id}`);
    const { facility_id: facilityId, dwell_ticks: dwellTicks, release_tick: releaseTick = 0, exit_end_lane_id: exitEnd } = parking;
    const facility = facilities.get(facilityId);
    requireValid(facility && facility.entry_lane_id === end, `Parking entrance ${end} does not match facility ${facilityId}`);
    requireValid(Number.isSafeInteger(dwellTicks) && dwellTicks >= 0 && Number.isSafeInteger(duration + dwellTicks) &&
      Number.isSafeInteger(releaseTick) && releaseTick >= 0, `Invalid parking release or dwell: ${id}`);
    requireValid(parkingCanClearControl(request.route, profile, trackedMovements),
      `Parking receiving space is too short to clear the preceding controlled movement: ${id}`);
    requireValid(canClearMergeOutlet(request.route, profile, true), `Route too short to clear the merge outlet: ${id}`);
    return {
      ...request, facilityId,
      parking: { facilityId, dwellTicks, releaseTick,
        departure: departureFor(facility, exitEnd, { id, type, ...timing, cruise, profile, ...(response && { response }), ...comfortFor(id, type, profile) }) },
    };
  }
  const requests = arrivals.map(row => prepareRequest(row));
  const stored = initial.map(({ id, type, facility_id: facilityId, release_tick: releaseTick, exit_end_lane_id: end, desired_mps: cruise }) => {
    requireValid(!arrivalIds.has(id) && !pedestrianIds.has(id), `Duplicate parking or arrival ID: ${id}`);
    const facility = facilities.get(facilityId);
    requireValid(facility && Number.isSafeInteger(releaseTick) && releaseTick >= 1, `Invalid initial parking vehicle: ${id}`);
    return { facilityId, releaseTick, request: departureFor(facility, end,
      (initialProfile => ({ id, type, tick: 0, cruise, profile: initialProfile, ...comfortFor(id, type, initialProfile) }))(profileFor(id, type, cruise))) };
  });
  requests.sort((a, b) => a.tick - b.tick);
  const endpointAdmission = manifest.closed_loop.admission_occupancy === "end-of-step";
  requireValid(!endpointAdmission || !laneChanges && !filtering.size && !waitingAreas && !emergencyPassage && !facilities.size,
    "End-of-step admission requires fixed centered road traffic");
  const supportsMigration = externalFlow && !boundary && !driverResponse && !sensors?.hasDelayedSamples && !requests.length && !map.movements.length &&
    !map.route_restrictions?.length &&
    !map.stop_lines.length && !map.signal_groups.length && !crossings.hasWalkers && !controls.railControl &&
    !filtering.size && !facilities.size && !laneChanges && !roadsideStops.length && !transitStops.size;
  // ruling 1b-AH, M-1 ("off"): the projection of a contact's bodies on the road (the object projection, built lazily when no other feature built it)
  let footprintProjections;
  const footprintProjection = legacy ? undefined : projectObject ?? ((actor, previous) =>
    (footprintProjections ??= compileRoadsideStops(map, buildRoute, profiles, duration, true, emergencyPassage?.curves)).projectObject(actor, previous));
  // F2 (rounds 3, 4): the branches of every lane-to-lane diverge, for the diverge body projection (#projectDivergeBodies): for a lane with two or more successors, each
  // successor's projection segments (its lane, and the connector to it when the lanes do not touch), its planar centreline pieces and the half-width of its projection area
  // (the area compileRoadsideStops projects onto: the larger of the lane width and the widest class it admits, plus a curve's corner extension)
  const divergeBranches = legacy ? undefined : new Map(map.lanes.filter(lane => lane.successors.length > 1).map(lane => [lane.id, lane.successors.map(id => {
    const branch = map.lanes.find(row => row.id === id);
    const segments = [buildRoute([id]).parts[0].segment, buildRoute([lane.id, id]).parts.find(({ segment }) => segment.location.lane_id === undefined)?.segment].filter(Boolean);
    const widths = [Number.isFinite(branch.width_m) ? branch.width_m : 0, ...branch.allowed_types.map(type => profiles.get(type)?.width ?? 0)];
    const pieces = segments.flatMap(segment => segment.spans.map(({ start, direction, offset, end }) =>
      [start[0], start[1], start[0] + direction[0] * (end - offset), start[1] + direction[1] * (end - offset)]));
    return { lane: id, segments: new Set(segments), pieces, halfWidth: Math.max(...widths) / 2 + (emergencyPassage?.curves?.get(id)?.cornerExtension ?? 0) };
  })]));
  // F2 round 6 (I4): how many lanes feed each lane (lane successors and movements, each incoming lane once). A seam into a lane with one feeder is a link, not a junction
  const feeders = new Map();
  for (const lane of map.lanes) for (const next of lane.successors) feeders.set(next, (feeders.get(next) ?? new Set()).add(lane.id));
  for (const movement of map.movements) feeders.set(movement.outgoing_lane_id, (feeders.get(movement.outgoing_lane_id) ?? new Set()).add(movement.incoming_lane_id));
  const laneFeeders = new Map([...feeders].map(([lane, from]) => [lane, from.size]));
  return { legacy, namespace: manifest.scenario_id, forkStatics, footprintProjection, divergeBranches, laneFeeders, step: manifest.step_ns, duration, dt, requests, controls, network, buildRoute, filtering, turnRestricted, reservedIds, prepareRequest, boundary,
    laneWidths, postedLimits, congestionRouting,
    canClearMergeOutlet, mergeClearances, pendingTypes,
    adaptiveEntry: [ADAPTIVE_QUEUED_ENTRY, DEMAND_SPEED_ADAPTIVE_ENTRY].includes(manifest.closed_loop.admission),
    demandEntry: [DEMAND_SPEED_ENTRY, DEMAND_SPEED_ADAPTIVE_ENTRY].includes(manifest.closed_loop.admission),
    oracleEntry: manifest.closed_loop.admission === FIELD_REPLAY_ORACLE_ENTRY, endpointAdmission,
    signalSetbackFor: compileSignalSetback(manifest.closed_loop.signal_stop_setback_m, profiles, manifest.closed_loop.signal_stop_offset_m, { legacy }),
    leaderHeadway, leaderHeadwayForSpeed, leaderOpening,
    supportsMigration, roadsideStops, projectDisabled, projectObject, emergencyPullovers, emergencyResponse, emergencyPassage, emergencySignalPlan,
    occupancyFiltering, seamFiltering,
    parking: facilities.size ? new CorridorParking(facilities, stored) : null,
    crossingMovements: crossings.movementIds, trackedMovements, movementClearances, weather, sensors, driverVisibility, mergeGuard, mergeArbitration, laneChanges, pathConflicts,
    queueStart, redEntryBehavior, stopCompliance, yellowCommitment, driverProfiles, driverResponse, waitingAreas,
    walkers: crossings.hasWalkers ? crossings.createWorld(continuousMovements, roadsideStops.length ?
      (route, { halfWidth, height }) => projectRoadsideStops(route, roadsideStops, halfWidth, height) : undefined, legacy,
      legacy || !projectObject ? undefined : movementPathHits(map, buildRoute, projectObject)) : null };
}

/**
 * C-AL1, C-AL2 ("off"): actor -> the ids of the movements whose vehicle path (the incoming lane, the movement box and the outgoing lane, each as wide as the road occupancy the
 * vehicle solver uses for a body, so the same geometry as ruling 1b-AI) the actor's body touches, its elevation respected.
 */
function movementPathHits(map, buildRoute, projectObject) {
  let paths;
  return actor => {
    paths ??= (map.movements ?? []).map(row => [row.id, new Set(buildRoute([row.incoming_lane_id, row.outgoing_lane_id]).parts.map(part => part.segment))]);
    const touched = new Set(projectObject({ ...actor, height_m: 1.5 }).occupied.map(({ segment }) => segment));
    return new Set(paths.filter(([, segments]) => [...segments].some(segment => touched.has(segment))).map(([id]) => id));
  };
}

function reserveOccupancy(occupied, trackLeader, agent, segment, from, until, kind, min, max, center, legacy) {
  const interval = { id: agent.id, from, until };
  if (trackLeader) {
    interval.speed_mps = agent.speed;
    interval.braking_mps2 = agent.profile.braking;
    interval.gap_m = agent.profile.gap;
    interval.cruise_mps = agent.cruise;
    interval.acceleration_mps2 = agent.profile.acceleration;
    // D15: the trait in "off"; "pre-g27" (no trait) keeps the old formula. D14: braking is max_decel_mps2 (capability).
    const trait = comfortTraitAt(agent, legacy, "follower record (reserveOccupancy)");
    interval.comfort_braking_mps2 = trait ?? agent.profile.driverComfortBrakingMps2 ?? Math.min(2, agent.profile.braking);
  }
  if (kind) {
    interval.type = agent.type;
    interval.speed_mps = agent.speed ?? 0;
    interval.min_lateral_m = min;
    interval.max_lateral_m = max;
    if (kind === 1 && Number.isFinite(agent.speed)) interval.filteringFollower = agent;
    if (kind === 2) {
      interval.curveEnvelope = true;
      if (center !== undefined) interval.center_m = center;
    }
  }
  appendRoadOccupancy(occupied, segment, interval);
}

function occupy(occupied, agent, start, end, filtering, nextOffset = agent.offset_m ?? 0, trackLeader = false, unboundedLateral = false, legacy) {
  const reserve = (segment, from, until, kind, min, max, center) =>
    reserveOccupancy(occupied, trackLeader, agent, segment, from, until, kind, min, max, center, legacy);
  if (projectNativeOccupancy) {
    projectNativeOccupancy(agent, start, end, filtering, nextOffset, unboundedLateral, reserve);
    return;
  }
  visitRouteSections(agent.route, start, end, ({ offset, end: limit, segment }) => {
    const lane = segment.location.lane_id;
    const curve = filtering.get(lane)?.extent?.(agent.profile);
    const pad = curve ? curve.radius - agent.profile.length / 2 : 0;
    const from = Math.max(start - pad, offset) - offset;
    const until = Math.min(end + pad, limit) - offset;
    if (until <= from) return;
    const kind = unboundedLateral || !filtering.has(lane) ? 0 : curve ? 2 : 1;
    if (!kind) {
      reserve(segment, from, until, 0);
      return;
    }
    const lateral = agent.offset_m ?? 0;
    const radius = curve?.lateral ?? agent.profile.width / 2;
    const center = kind === 2 && agent.position >= offset && agent.position <= limit ? agent.position - offset : undefined;
    reserve(segment, from, until, kind, Math.min(lateral, nextOffset) - radius, Math.max(lateral, nextOffset) + radius, center);
  });
}

function visitLaneChangeOccupancy(agent, position, visit) {
  const change = agent.laneChange;
  const { radius, route, zone } = change;
  const rear = agent.position - radius;
  const front = position + radius;
  visit(agent, rear, front);
  const targetRear = laneChangeTargetPosition(change, agent.position) - radius;
  const targetFront = laneChangeTargetPosition(change, position) + radius;
  visit({ ...agent, route, speed: agent.speed * zone.maxRatio }, targetRear, targetFront);
}

function occupyLaneChange(occupied, agent, position, filtering, trackLeader, unboundedLateral = false, legacy) {
  visitLaneChangeOccupancy(agent, position, (vehicle, from, until) =>
    occupy(occupied, vehicle, from, until, filtering, undefined, trackLeader, unboundedLateral, legacy));
}

function initialOccupancyBatch(occupied, agents, filtering, unboundedLaneChanges) {
  if (!hasNativeRoadOccupancy(occupied)) return null;
  const jobs = [];
  for (const [order, agent] of agents.entries()) {
    if (agent.waitingArea?.transfer) continue;
    if (agent.laneChange) {
      visitLaneChangeOccupancy(agent, agent.position, (vehicle, start, end) => jobs.push({ order, agent: vehicle, start, end,
        nextOffset: vehicle.offset_m ?? 0, unbounded: unboundedLaneChanges }));
    } else {
      const extent = waitingAreaExtent(agent.waitingArea, agent.profile.length / 2);
      jobs.push({ order, agent, start: agent.position - extent, end: agent.position + extent,
        nextOffset: agent.offset_m ?? 0, unbounded: false });
    }
  }
  return projectNativeOccupancyBatch(occupied, jobs, filtering);
}

function laterallySeparated(segment, interval, lateral) {
  return lateral?.segment === segment && (!lateral.curve || interval.curveEnvelope) &&
    (interval.max_lateral_m + lateral.clearance <= lateral.min + TOLERANCE ||
    interval.min_lateral_m - lateral.clearance >= lateral.max - TOLERANCE);
}

/**
 * C-MZ1 MZ-6 (spec 5.7 (4) and section 8, component Jacobi): occupied -> { members: Map id -> visible (segment -> `visible_n`, the boundary's row count), rowsRead }
 * for a step with component members. A member's road search reads only the rows below `visible_n` (the step-start rows and the pre-written sweeps), never a row
 * another body appended during motion; every other body reads every row, as before. Each member read is logged in `rowsRead` as ["occupancy", id, lane, rows
 * present, visible_n] (the rows actually searched are min(present, visible_n)).
 */
const VISIBILITY = new WeakMap();
function visibleFor(occupied, agent) {
  const sight = VISIBILITY.get(occupied);
  return sight?.members.get(agent.id);
}

function roomAhead(occupied, agent, front, horizon, lateral, nearest, creditedAtStart, detachedCredits = false) {
  const visible = visibleFor(occupied, agent);
  if (visible) {
    const rowsRead = VISIBILITY.get(occupied).rowsRead;
    visitRouteSections(agent.route, front, front + horizon + agent.profile.gap, ({ segment }) => {
      rowsRead.push(["occupancy", agent.id, segment.location.lane_id ?? null, occupied.get(segment)?.length ?? 0, visible.get(segment) ?? 0]);
    });
  }
  if (hasNativeRoadOccupancy(occupied) && !detachedCredits) {
    const { room, leader, raw } = nativeRoadClearance(occupied, agent.route, agent.id, front, horizon,
      agent.profile.gap, TOLERANCE, lateral, creditedAtStart, visible);
    if (nearest && leader) {
      nearest.leader = leader;
      nearest.raw = raw; // R22: the distance to the body's rear, the standstill gap not subtracted
    }
    return room;
  }
  let room = Infinity;
  visitRouteSections(agent.route, front, front + horizon + agent.profile.gap, ({ offset, segment }) => {
    const intervals = occupied.get(segment);
    if (!intervals?.length) return;
    const limit = visible ? Math.min(intervals.length, visible.get(segment) ?? 0) : intervals.length;
    for (let index = 0; index < limit; index++) {
      const interval = intervals[index];
      if (interval.id === agent.id || offset + interval.until < front - TOLERANCE) continue;
      if (offset === front && (detachedCredits || interval.from <= TOLERANCE) && creditedAtStart?.has(interval.id)) continue;
      if (laterallySeparated(segment, interval, lateral)) continue;
      const gap = offset + interval.from - front - agent.profile.gap;
      if (gap < room) {
        room = gap;
        if (nearest) {
          nearest.leader = interval;
          nearest.raw = offset + interval.from - front;
        }
      }
    }
  });
  return Math.max(0, room);
}

// F2 round 7 (5a, controller ruling): corner car-following. A follower on the same route never touches its leader's real body. The 1-D room measures the gap along
// the route; where the path between the two bodies bends, the engine's polyline pose (a body lies along the span that holds its centre) puts the leader's turned body
// closer than that gap (its rear swings back across the approach). The follower's room is then min(the 1-D room, the planar clearance of its own swept path, corner
// poses included (sweptPlanarFootprints), to the leader's footprint at the start of the step, minus the standstill gap). The planar clearance is the largest travel along
// the route whose swept boxes stay clear of that footprint (the swept set grows with the travel, so the first touch is bisected). It is never larger than the 1-D raw
// distance (the search stops there), so the constraint is only ever more conservative; on a straight path the two agree and the 1-D room is kept exactly.
const BENT_ROUTES = new WeakMap();
function routeBends(route) {
  if (!BENT_ROUTES.has(route)) {
    const directions = route.parts.flatMap(({ segment }) => segment.spans.map(span => span.direction));
    BENT_ROUTES.set(route, directions.some(([x, y, z = 0]) => x !== directions[0][0] || y !== directions[0][1] || z !== (directions[0][2] ?? 0)));
  }
  return BENT_ROUTES.get(route);
}

const bodyShape = agent => ({ length_m: agent.profile.length, width_m: agent.profile.width });

/** The planar clearance (m of travel along the follower's route) from `position` to the leader body's footprint, at most `raw` (raw when the swept path to raw is clear). */
function cornerClearance(agent, position, raw, leader) {
  const other = sweptPlanarFootprints(leader.route, bodyShape(leader), { start_s_m: leader.position, end_s_m: leader.position });
  const shape = bodyShape(agent);
  const hits = travel => sweptPlanarFootprints(agent.route, shape, { start_s_m: position, end_s_m: Math.min(agent.route.length, position + travel) })
    .some(a => other.some(b => footprintsOverlap(a, b)));
  if (!(raw > 0) || !hits(raw)) return raw;
  if (hits(0)) return 0;
  let low = 0, high = raw;
  for (let iteration = 0; iteration < 40; iteration++) {
    const middle = (low + high) / 2;
    if (hits(middle)) high = middle;
    else low = middle;
  }
  return low;
}

/** The leader is on the follower's route: every lane of the follower's route from the one that holds its centre to the one that holds the leader's centre is on the leader's route. */
function sameRoute(follower, leader) {
  const own = routePartAt(follower.route, follower.position), target = routePartAt(leader.route, leader.position).segment;
  const parts = follower.route.parts, start = parts.indexOf(own), end = parts.findIndex((part, index) => index >= start && part.segment === target);
  if (start < 0 || end < 0) return false;
  const lanes = new Set(leader.route.parts.map(part => part.segment));
  return parts.slice(start, end + 1).every(part => lanes.has(part.segment));
}

/** The ids whose start-of-step leader (the nearest body on the route) the planar check binds: their room is planned by the JS planner, which applies it. */
function cornerFollowers(occupied, agents) {
  const result = new Set();
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  for (const agent of agents) {
    if (agent.laneChange || agent.waitingArea || agent.parking) continue;
    const front = agent.position + agent.profile.length / 2;
    const nearest = {};
    roomAhead(occupied, agent, front, Math.max(0, agent.route.length - front), undefined, nearest);
    const leader = nearest.leader && byId.get(nearest.leader.id);
    if (!leader || leader.laneChange || !(routeBends(agent.route) || routeBends(leader.route)) || !sameRoute(agent, leader)) continue;
    if (cornerClearance(agent, agent.position, nearest.raw, leader) < nearest.raw) result.add(agent.id);
  }
  return result;
}

function admissionLateral(request, rear, front, filtering) {
  const zone = filtering.get(request.start);
  if (!zone || rear < zone.start_s_m - TOLERANCE || front > zone.end_s_m + TOLERANCE) return undefined;
  const offset = request.offset_m ?? 0;
  const halfWidth = request.profile.width / 2;
  return { segment: request.route.parts[0].segment, min: offset - halfWidth, max: offset + halfWidth, clearance: zone.lateral_clearance_m };
}

function hasAdmissionSpace(occupied, request, rear, front, lateral) {
  const { gap } = request.profile;
  if (hasNativeRoadOccupancy(occupied)) {
    return !nativeRoadAdmissionBlocked(occupied, request.route, rear, front, gap, TOLERANCE, lateral);
  }
  let canEnter = true;
  visitRouteSections(request.route, Math.max(0, rear - gap), front + gap, ({ offset, segment }) => {
    canEnter &&= !(occupied.get(segment) ?? []).some(interval => offset + interval.until > rear - gap + TOLERANCE &&
      offset + interval.from < front + gap - TOLERANCE && !laterallySeparated(segment, interval, lateral));
  });
  return canEnter;
}

function overlappingRoadIncidents(agent, occupied) {
  if (!occupied.size) return [];
  const ids = new Set();
  const extent = agent.laneChange?.radius ?? agent.profile.length / 2;
  function scan(route, position) {
    const rear = position - extent, front = position + extent;
    visitRouteSections(route, rear, front, ({ offset, segment }) => {
      for (const { from, until, incident_id } of occupied.get(segment) ?? []) {
        if (Math.min(front, offset + until) - Math.max(rear, offset + from) > TOLERANCE) ids.add(incident_id);
      }
    });
  }
  scan(agent.route, agent.position);
  if (agent.laneChange) scan(agent.laneChange.route, laneChangeTargetPosition(agent.laneChange, agent.position));
  return [...ids];
}

function compileCongestionRouting(settings, step) {
  const options = settings.congestion_routing;
  if (options === undefined) return null;
  const { update_interval_s: interval, minimum_saving_s: saving, cooldown_s: cooldown, queue_headway_s: headway,
    delay_model: delayModel = "snapshot" } = options ?? {};
  const intervalTicks = Math.ceil(interval / step), cooldownTicks = Math.ceil(cooldown / step);
  requireValid(settings.routing === "free-flow-time" && isRecord(options) &&
    Object.keys(options).length === (Object.hasOwn(options, "delay_model") ? 5 : 4) && ["snapshot", "scheduled-clearance"].includes(delayModel) &&
    Number.isSafeInteger(intervalTicks) && interval >= step && Number.isSafeInteger(cooldownTicks) && cooldown >= interval &&
    Number.isFinite(saving) && saving > 0 && Number.isFinite(headway) && headway > 0,
  "Congestion routing requires free-flow-time routing, a positive interval, saving and headway, and a cooldown at least as long as the interval");
  return { intervalTicks, cooldownTicks, saving, headway, delayModel };
}

const queueBlockers = new Set(["downstream_queue", "boundary_queue", "closure", "path_conflict", "merge_queue", "merge_yield", "conflict", "yield"]);

function sampleLaneDelays(agents, postedLimits, headway, blocked) {
  const result = new Map();
  for (const agent of agents) {
    if (agent.parking || agent.waitingArea) continue;
    const { segment } = routePartAt(agent.route, agent.position);
    const lane = segment.location.lane_id;
    if (lane === undefined) continue;
    if (blocked && queueBlockers.has(agent.wait)) blocked.add(lane);
    const cruise = Math.min(agent.cruise, postedLimits.get(lane)?.[0].cap ?? Infinity);
    const delay = headway * Math.max(0, 1 - agent.speed / cruise);
    if (delay > TOLERANCE) result.set(lane, (result.get(lane) ?? 0) + delay);
  }
  return result;
}

function reroute(agent, closed, scenario, cache, events) {
  if (agent.laneChange || agent.seamFiltering || agent.transit || agent.waitingArea || closed.size === 0 || !agent.route.laneIds.some(lane => closed.has(lane))) return agent;
  const { lane_id: lane } = poseAt(agent.route, agent.position, agent.speed);
  if (lane === undefined) return agent;
  const index = agent.route.transitions.findIndex(transition => transition.entry > agent.position);
  const next = agent.route.transitions[index];
  if (!next || agent.position + agent.profile.length / 2 > next.entry + TOLERANCE) return agent;
  let alternatives = cache.get(agent.route);
  if (!alternatives) cache.set(agent.route, alternatives = new Map());
  const key = agent.destinationGroup ? `${index}:${agent.destinationGroup.id}` : index;
  if (!alternatives.has(key)) {
    const prefix = agent.route.laneIds.slice(0, index);
    const affected = agent.route.laneIds.slice(index + 1).some(id => closed.has(id));
    const preferred = agent.route.laneIds.at(-1);
    const candidate = affected ? findDestinationRoute(scenario.network, lane, preferred, agent.destinationGroup, agent.type,
      { excludedLanes: new Set([...prefix, ...closed]), prefixLanes: prefix }, tail => {
        const route = scenario.buildRoute([...prefix, ...tail]);
        return scenario.canClearMergeOutlet(route, agent.profile, Boolean(agent.parking)) && (!agent.parking ||
          parkingCanClearControl(route, agent.profile, scenario.trackedMovements)) ? route : null;
      }) : null;
    alternatives.set(key, candidate);
  }
  const route = alternatives.get(key);
  // A committed vehicle must retain its approach provenance until its footprint clears the merge.
  if (!route || scenario.mergeGuard?.canReroute(agent, route) === false ||
      scenario.waitingAreas?.supportsRoute(route, agent.type, agent.profile) === false) return agent;
  const updated = { ...agent, route };
  events.push({
    type: "route_changed", agent_id: agent.id, from_lane_id: lane, destination_lane_id: route.laneIds.at(-1),
    previous_next_lane_id: next.nextLane, next_lane_id: route.transitions[index].nextLane, reason: "closure",
    ...destinationAssignment(updated),
  });
  return updated;
}

function rerouteAroundQueue(agent, scenario, closed, laneDelays, clearanceByLane, tick, events) {
  const policy = scenario.congestionRouting;
  if (agent.laneChange || agent.seamFiltering || agent.requiredTransfer || agent.transit || agent.parking || agent.waitingArea ||
      tick - (agent.lastCongestionReroute ?? -Infinity) < policy.cooldownTicks) return agent;
  const part = routePartAt(agent.route, agent.position);
  const lane = part.segment.location.lane_id;
  const index = agent.route.transitions.findIndex(transition => transition.entry > agent.position);
  const next = agent.route.transitions[index];
  if (lane === undefined || !next || agent.position + agent.profile.length / 2 > next.entry + TOLERANCE) return agent;
  const current = agent.route.laneIds.slice(index);
  const prefix = agent.route.laneIds.slice(0, index);
  const { network } = scenario;
  const timing = clearanceByLane?.size ? { clearanceByLane,
    elapsed: Math.max(0, next.entry - agent.position - agent.profile.length / 2) /
      Math.min(agent.cruise, scenario.postedLimits.get(lane)?.[0].cap ?? Infinity) } : undefined;
  const alternative = network.findRoute(lane, current.at(-1), agent.type,
    { excludedLanes: new Set([...prefix, ...closed]), prefixLanes: prefix, laneDelays, timing });
  if (!alternative || alternative.every((id, ruleIndex) => id === current[ruleIndex]) && alternative.length === current.length) return agent;
  const saving = network.routeCost(current, laneDelays, timing) - network.routeCost(alternative, laneDelays, timing);
  if (saving < policy.saving) return agent;
  const route = scenario.buildRoute([...prefix, ...alternative]);
  if (!scenario.canClearMergeOutlet(route, agent.profile) || scenario.mergeGuard?.canReroute(agent, route) === false ||
      scenario.waitingAreas?.supportsRoute(route, agent.type, agent.profile) === false || scenario.controls.singleLane?.supportsRoute(route) === false) return agent;
  events.push({ type: "route_changed", agent_id: agent.id, from_lane_id: lane, previous_next_lane_id: next.nextLane,
    next_lane_id: alternative[1], destination_lane_id: alternative.at(-1), reason: "congestion", estimated_saving_s: saving });
  return { ...agent, route, lastCongestionReroute: tick };
}

function receivingEndFor(agent, exit, permit, span) {
  if (span) return span.end + agent.profile.length;
  return exit + agent.profile.length + Math.max(permit?.singleLane?.exitClearance ?? 0, permit?.railCrossing?.exitBuffer ?? 0);
}

function railOutletOpen(motion, agent, exit, receivingEnd) {
  return agent.route.length >= receivingEnd - TOLERANCE && !agent.route.transitions.some(next =>
    next.entry >= exit - TOLERANCE && next.entry < receivingEnd - TOLERANCE &&
    (closedGate(motion, next.nextLane, next.movementId, agent, next) || signalOrSignStop(motion.permits.get(next.movementId), agent, motion)));
}

function fixedReceivingSpaceOpen(motion, agent, exit, receivingEnd, permit, span) {
  const section = permit?.singleLane;
  if (section && agent.route.length < receivingEnd - TOLERANCE) return false;
  if (span === null || span?.transitions.some(transition => transition.entry >= exit - TOLERANCE &&
    closedGate(motion, transition.nextLane, transition.movementId, agent, transition))) return false;
  if (section?.uncontrolled) {
    const next = agent.route.transitions.find(transition => transition.entry >= exit - TOLERANCE);
    const following = motion.permits.get(next?.movementId)?.singleLane;
    if (following?.uncontrolled && !span?.transitions.includes(next) &&
        next.entry - following.setback < receivingEnd - TOLERANCE) return false;
  }
  return !permit?.railCrossing || railOutletOpen(motion, agent, exit, receivingEnd);
}

/**
 * Task 7D (1b-AA, review M-3; C-58 state ruling): whether the C-58 exposure of `agentId` to `incidentId` is already a recorded collision: the
 * (vehicle, incident) pair is recorded (an earlier exposure, an overrun of the incident body, or an overrun of the closure of a lane that this
 * incident alone closes), or the agent is one of the vehicles of the contact that made the incident. `pairs` is agent id -> Set(incident ids).
 */
function exposureCovered(pairs, contactIncidents, agentId, incidentId) {
  return contactIncidents.has(incidentId) || Boolean(pairs.get(agentId)?.has(incidentId));
}

/** C-58 state ruling: records the structured (vehicle, incident) pair. */
function addIncidentPair(pairs, agentId, incidentId) {
  (pairs.get(agentId) ?? pairs.set(agentId, new Set()).get(agentId)).add(incidentId);
}

/** C-IN2: the ids of the road incidents in force (a closing body on the road: a full lane or a lane range; "reported" and "restricted" rows are not bodies). */
function activeIncidentIds(road) {
  const ids = new Set();
  for (const rows of road.occupied.values()) for (const row of rows) if (row.incident_id !== undefined) ids.add(row.incident_id);
  return ids;
}

/**
 * Task 7D (R12, U3, early deceleration; "off" only): the ahead reserve of `agent` at the entry of `movementId`. `front` is the vehicle's front on its own
 * route where the gate is evaluated (the advance and the batch pass the start-of-tick front; a lane changer's target route passes its mapped front). Its
 * distance to that movement's entry along its own route picks the rows of `motion.aheadReserve` (start-of-tick, aheadReserves) strictly nearer the
 * entry, so a vehicle whose next transition is a plain lane continuation (a seam) still counts the vehicles ahead of it (review I-1). The movement's
 * current follower-exit owners are left out: they are charged their reserved length as owners (review M-1, M7: an owner added this tick is not
 * counted twice). 0 for no such movement on the route and under "pre-g27". canReceive adds it to the room it requires; it never adds physical length
 * and never enters a contact room.
 */
function aheadReserveFor(motion, agent, movementId, front = agent && agent.position + agent.profile.length / 2) {
  const rows = motion.aheadReserve?.get(movementId);
  if (!rows || !agent || movementId == null) return 0;
  const transition = agent.route.transitions.find(row => row.movementId === movementId && row.entry + TOLERANCE >= front);
  if (!transition) return 0;
  const distance = transition.entry - front;
  const followerExit = motion.permits.get(movementId)?.followerExitMovement;
  const owners = followerExit === undefined ? undefined : motion.reservations.get(followerExit);
  let value = 0;
  for (const row of rows) {
    if (!(row.distance < distance)) break;
    if (row.id !== agent.id && !owners?.has(row.id)) value += row.lengthWithGap;
  }
  return value;
}

/**
 * Task 7D (R12, U3): the rows of the ahead reserve, once per tick from start-of-tick positions: for every movement, the vehicles whose next
 * movement transition (a plain lane continuation, with no movement id, is skipped) is that movement, with their front's distance to its entry along
 * their own route and their length plus standstill gap, nearest first (ties by id). JS only; the C++ batch receives each job's sum (AheadReserve), so
 * both backends add the same value in the same place.
 */
function aheadReserves(agents) {
  const byMovement = new Map();
  for (const agent of agents) {
    const front = agent.position + agent.profile.length / 2;
    const next = agent.route.transitions.find(({ entry, movementId }) => movementId != null && entry + TOLERANCE >= front);
    if (!next) continue;
    const row = { id: agent.id, distance: next.entry - front, lengthWithGap: agent.profile.length + agent.profile.gap };
    (byMovement.get(next.movementId) ?? byMovement.set(next.movementId, []).get(next.movementId)).push(row);
  }
  for (const rows of byMovement.values()) rows.sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : Number(a.id > b.id)));
  return byMovement;
}

function canReceive(motion, agent, entry, exit, permit, movementId, front = undefined, admission = false) {
  // R12, U3: 0 under "pre-g27". C-R12a: an admission query with a hypothetical front (a request not yet on the road) adds no ahead reserve
  const reserve = admission ? 0 : aheadReserveFor(motion, agent, movementId, front);
  if (permit?.followerExitMovement !== undefined) {
    const { segment } = routePartAt(agent.route, exit);
    let required = agent.profile.length + reserve;
    const owners = motion.reservations.get(permit.followerExitMovement);
    let credit = permit.creditCommittedExitOccupancy ? owners : undefined;
    for (const owner of owners ?? []) {
      if (owner === agent.id) continue;
      const reserved = motion.followerExitLengths.get(owner);
      if (reserved === undefined) return false;
      required += reserved;
    }
    let detached = false;
    for (const released of motion.followerExitCredits?.get(permit.followerExitMovement) ?? []) {
      if (released.id === agent.id || released.rear >= required + agent.profile.gap - TOLERANCE) continue;
      if (!detached) credit = new Set(credit);
      detached = true;
      credit.add(released.id);
      required += released.lengthWithGap;
    }
    if (segment.length < required - TOLERANCE) return false;
    // A straddling owner has already been charged its full length and gap above.
    return roomAhead(motion.occupied, agent, exit, required, undefined, undefined, credit, detached) >= required - TOLERANCE;
  }
  const rail = permit?.railCrossing;
  const start = permit?.allowConcurrentFollowers && !rail ? exit : entry;
  const span = jointSingleLaneSpan(permit?.singleLane, movementId, agent.route);
  const receivingEnd = receivingEndFor(agent, exit, permit, span);
  if (!fixedReceivingSpaceOpen(motion, agent, exit, receivingEnd, permit, span)) return false;
  const requiredRoom = receivingEnd - start + reserve;
  // A continuous through movement uses the regular spacing envelope along its connector.
  return roomAhead(motion.occupied, agent, start, requiredRoom) >= requiredRoom - TOLERANCE;
}

function junctionActive(permit, traffic) {
  return permit?.junction && traffic.activeUnsignalized?.has(permit.junction.group.id);
}

function junctionDecision(permit, agent, motion) {
  const decision = motion.junctionDecisions?.get(agent.id);
  return decision?.member === permit?.junction ? decision : undefined;
}

function signalOrSignStop(permit, agent, motion) {
  return activeStopControl(permit, motion.traffic.signals) ?? rightTurnOnRedFor(permit, agent, motion)?.stop;
}

function controlFor(permit, agent, motion) {
  const stop = signalOrSignStop(permit, agent, motion);
  if (stop || !junctionActive(permit, motion.traffic)) return stop;
  const decision = junctionDecision(permit, agent, motion);
  const control = permit.junctionControl;
  if (motion.junctionReleases?.has(control.junctionId) || permit.junction.alwaysStop || agent.stopState?.controlId === control.id || decision?.cycleBreak ||
      (decision?.distance <= 0.05 && decision.blocker)) return control;
}

function allowsRedEntry(agent, movementId, tick, state) {
  const entry = agent?.redEntry;
  return isRed(state) && entry !== undefined && movementId === entry.movement && tick >= entry.start && tick < entry.end;
}

function allowsYellowCommitment(agent, movementId, state) {
  const entry = agent?.yellowEntry;
  return entry !== undefined && entry.movement === movementId && (state === "yellow" || isRed(state));
}

function rightTurnOnRedFor(permit, agent, motion) {
  const turn = activeRightTurnOnRed(permit, motion.traffic.signals, motion.tick);
  if (!turn) return;
  const { movementId } = turn;
  if (motion.waitingAreas?.byEntry.has(movementId) || motion.waitingAreas?.byExit.has(movementId)) return;
  if (allowsRedEntry(agent, movementId, motion.tick, "red") || allowsYellowCommitment(agent, movementId, "red") ||
      (agent && motion.emergencyJunction?.allowsRed(agent.id, movementId))) return;
  return turn;
}

/**
 * R25 (plan Step 3c, N4; "off" only): on the vehicle's own approach, at its real front (`approach = { capability, front, speed? }`, passed only by the
 * advance's gateAhead, centeredGates and signalSetbackGate, and by the advance's lane-change target gate, Ruling C-R25a, in the target path's frame with
 * its speed), a yellow the vehicle cannot stop for at capability (canStopBefore to the movement entry, reaction 0) does not close the gate. The first such evaluation records yellow_go once per agent, movement and yellow (motion.recordYellowGo).
 */
function yellowGoes(motion, agent, transition, approach, indication, groupId, record = true) {
  if (motion.legacy || !approach || !agent || !transition || indication.state !== "yellow") return false;
  const distance = transition.entry - approach.front;
  const speed = approach.speed ?? agent.speed ?? 0; // C-R25a: the target path's speed for a lane changer's target gate
  if (canStopBefore(distance, speed, approach.capability, motion.dt, 0, TOLERANCE)) return false;
  if (record) motion.recordYellowGo?.(agent, transition.movementId, groupId, distance, approach.capability, ...(approach.speed === undefined ? [] : [speed]));
  return true;
}

function closedGate(motion, nextLane, movementId, agent, transition, approach) {
  if (motion.traffic.closed.has(nextLane)) return "closure";
  if (motion.boxBlocked?.has(movementId)) return "closure"; // ruling 1b-AH: a contact inside the box blocks the movements whose paths meet its footprint, until it is cleared
  if (motion.blockedCrossings.has(movementId)) return "pedestrian_crossing";
  if (transition && motion.turnRestricted?.(agent, transition, motion.tick)) return "turn_restriction";
  const permit = motion.permits.get(movementId);
  if (permit?.railCrossing) {
    const crossing = motion.railCrossings.get(permit.railCrossing.id);
    if (crossing.phase !== "open") return "rail_crossing";
    if (crossing.signal_preemption?.held_entry_movement_ids?.includes(movementId)) return "rail_pre_signal";
  }
  if (agent && motion.emergencyJunction?.holds(agent.id, movementId)) return "emergency_yield";
  const signal = permit?.groupId;
  if (signal === undefined) return null;
  const indication = motion.traffic.signals[signal];
  const { state } = indication;
  const exitArea = motion.waitingAreas?.byExit.get(movementId);
  const heldInArea = exitArea && (agent?.waitingArea?.area !== exitArea || agent.waitingArea.stage === "entering");
  if (state !== "green" && (exitArea || motion.waitingAreas?.byEntry.has(movementId))) {
    // R25 (review M-2): a yellow the vehicle cannot stop for opens only this signal check; a vehicle the exit area holds anyway is held there,
    // and only a vehicle that then goes records yellow_go
    if (!yellowGoes(motion, agent, transition, approach, indication, signal, false)) return "signal";
    if (heldInArea) return "waiting_area_stop";
    yellowGoes(motion, agent, transition, approach, indication, signal);
    return null;
  }
  if (heldInArea) return "waiting_area_stop";
  return state === "green" || state === PERMISSIVE_GREEN || state === "flashing_red" || state === "flashing_yellow" ||
    rightTurnOnRedFor(permit, agent, motion) ||
    (indication.source !== EMERGENCY_SIGNAL_SOURCE &&
      ((isRed(state) && agent && motion.emergencyJunction?.allowsRed(agent.id, movementId)) ||
        allowsRedEntry(agent, movementId, motion.tick, state) || allowsYellowCommitment(agent, movementId, state))) ||
    (state === "off" && junctionActive(permit, motion.traffic)) || yellowGoes(motion, agent, transition, approach, indication, signal) ? null : "signal";
}

function requiredStopReason(permit, agent, motion) {
  const control = controlFor(permit, agent, motion);
  if (stopControlHolds(control, agent.stopState, motion.dt) && agent.rollingStop?.control !== control) {
    return control.junctionId ? "junction_stop" : control.rightTurnOnRed ? "right_turn_on_red_stop" : "stop_sign";
  }
  if (permit?.allWayGroup && motion.allWayReleases && motion.allWayReleases.get(permit.allWayGroup.id) !== agent.id) {
    return "all_way_stop";
  }
}

/**
 * Ruling 1b-AN ("off" only, shoulder re-entry only: a yield rule that carries the explicit `shoulder_reentry` flag), the shoulder re-entry decision made in time. The existing yield rule
 * finds a blocker only when the priority vehicle's ETA to its entry is under the rule's gap, which for a car arriving at speed is the first tick it can no longer stop. The yielder instead
 * decides from the whole encounter: with its own earliest arrival at the entry line (`arrival`), it yields when the priority vehicle enters less than the gap after that
 * (`eta - arrival < gap`) and has not yet cleared the conflict zone by then (`arrival < clearEta`, the priority vehicle's entry ETA plus its movement and its length at its pace).
 * Otherwise it merges ahead of the priority vehicle (or behind it, once it has cleared). The search range is the rule's own lookahead (the forecast already applies it).
 * The decision is taken only while the vehicle can still stop before its entry line: canStopBefore at capability braking with a reaction of zero, checked here at every step, so the
 * last stoppable step is the latest one at which it can still choose to yield (a vehicle that can no longer stop has no yield to decide and merges ahead).
 * A priority vehicle already inside the conflict zone keeps the yield until it clears.
 */
function predictedYieldBlocker(rule, agent, movementId, permit, entry, front, motion, requiredGap) {
  const arrival = earliestArrival(Math.max(0, entry - front), agent.speed, agent.cruise, agent.profile.acceleration);
  let stoppable;
  let closest = null;
  for (const priority of rule.priorities) {
    // the priority vehicle is inside the conflict zone until the clearance of the compiled movement pair: the yield lasts from its entry to its clear (labelled yield, as the approach was)
    if (permit.conflicts.has(priority)) {
      const clearance = motion.movementClearances?.get(priority)?.get(movementId);
      const progress = motion.movementProgress?.get(priority);
      for (const owner of [...(motion.reservations.get(priority) ?? [])].sort()) {
        if (owner !== agent.id && (clearance === undefined || !((progress?.get(owner) ?? -Infinity) > clearance + TOLERANCE))) {
          return { agentId: owner, distance: 0, eta: 0, movementId: priority };
        }
      }
    }
    for (const approach of motion.priorityApproaches.get(priority) ?? []) {
      if (approach.agentId === agent.id || (approach.viaRoundabout && rule.mode !== "roundabout") || approach.clearEta === undefined || approach.distance > rule.distance) continue;
      if (!(approach.eta - arrival < requiredGap && arrival < approach.clearEta && approach.eta < (closest?.eta ?? Infinity))) continue;
      stoppable ??= canStopBefore(Math.max(0, entry - front), agent.speed,
        capabilityOf(agent, drivingEnvironment(agent, motion, 0, 0).grip, false), motion.dt, 0, TOLERANCE);
      if (stoppable) closest = { ...approach, movementId: priority };
    }
  }
  return closest;
}

function priorityYieldGate(permit, agent, { movementId, entry, exit }, motion, inJunction = false, front) {
  const { traffic, permits, priorityApproaches } = motion;
  let rule = inJunction ? undefined : rightTurnOnRedFor(permit, agent, motion)?.yieldRule ?? activeYieldRule(permit, traffic.signals);
  let requiredGap = rule?.gap;
  if (rule?.clearanceMargin !== undefined && rule.priorities.some(id => priorityApproaches.has(id))) {
    const grip = drivingEnvironment(agent, motion, 0, 0).grip;
    const rearClearance = exit - entry + agent.profile.length;
    const routeCap = roadIncidentSpeedLimit(motion.roadLimits, agent.route, entry, exit + agent.profile.length,
      agent.cruise, capabilityOf(agent, grip, motion.legacy), motion.dt);
    const pace = Math.min(agent.cruise, routeCap);
    const clearing = earliestArrival(rearClearance, Math.min(agent.speed, pace), pace, agent.profile.acceleration * grip);
    requiredGap = Math.max(requiredGap, clearing + rule.clearanceMargin + motion.dt);
  }
  let blocker = rule && findYieldBlocker(rule, priorityApproaches, agent.id, undefined, requiredGap);
  if (!blocker && rule?.shoulderReentry && front !== undefined && !motion.legacy) blocker = predictedYieldBlocker(rule, agent, movementId, permit, entry, front, motion, requiredGap);
  if (!blocker && permit.flashYieldRule && traffic.signals[permit.groupId].state === "flashing_red") {
    rule = permit.flashYieldRule;
    blocker = findYieldBlocker(rule, priorityApproaches, agent.id,
      id => traffic.signals[permits.get(id).groupId].state === "flashing_yellow");
  }
  if (blocker) return { reason: "yield", rule, blocker, movementId, source: "priorityYieldGate" };
}

function unsignalizedGate(permit, agent, movementId, motion) {
  const group = permit.junction.group;
  if (motion.junctionReleases?.has(group.id)) {
    const release = motion.junctionReleases.get(group.id);
    if (release?.agentId !== agent.id || release.member !== permit.junction) return { reason: "junction_alternation", source: "unsignalizedGate" };
  } else {
    const blocker = junctionDecision(permit, agent, motion)?.blocker;
    if (blocker) return { reason: "yield", rule: { id: group.id }, blocker, movementId, source: "unsignalizedGate" };
  }
}

function singleLaneSetbackGate(section, movementId, entry, front, horizon, agent) {
  if (!(section?.setback > 0) || singleLaneAllows(section, movementId, agent)) return;
  const yieldLine = entry - section.setback;
  if (front <= yieldLine + TOLERANCE && yieldLine <= front + horizon) {
    return { gap: Math.max(0, yieldLine - front), reason: section.uncontrolled ? "single_lane_yield" : "single_lane_control", source: "singleLaneSetbackGate" };
  }
}

/**
 * The signal stop-line setback gate (G15 E2). A vehicle that can stop comfortably before the stop line (seen ≥ brake,
 * seen the front's distance to the line, brake = v²/(2b) with b the profile's comfortable deceleration, the planner's
 * preferred braking with grip) honours its drawn setback only as far as that comfortable stop: effective setback =
 * min(drawn, seen − brake). One that cannot keeps the drawn setback, as before. This is SUMO 1.28.0 at a red or yellow
 * link, MSVehicle::planMoveInternal: `canBrakeBeforeLaneEnd = seen >= brakeDist` and, only then, `laneStopOffset =
 * MIN2(laneStopOffset, seen - brakeDist)` "avoid emergency braking if possible" (src/microsim/MSVehicle.cpp:2806, :2836-
 * 2837 at tag v1_28_0, raw-file SHA-256 7d02f211…). Two differences: SUMO's brakeDist uses its own stop deceleration,
 * Junction the comfortable one (Task 13 fix round 1 ruling), and SUMO floors the offset at POSITION_EPS (:2839), Junction
 * at 0, which leaves the stop to the stop-line gate. A setback the vehicle can reach comfortably returns the drawn value
 * itself (frames bit-identical to the drawn-only gate). Numeric setbacks go through this gate too, since ea77335.
 */
function signalSetbackGate(motion, transition, permit, agent, front, horizon, approach) {
  const { entry, movementId, nextLane } = transition;
  const drawn = motion.signalSetbackFor?.(agent);
  if (!drawn) return;
  const state = motion.traffic.signals[permit?.groupId]?.state;
  if (!isRed(state) && state !== "yellow") return;
  const { profile } = agent;
  const grip = motion.weather || motion.surface.size ? motionGripAt(motion, poseAt(agent.route, front, 0).position_m) : 1;
  const braking = capabilityOf(agent, grip, motion.legacy); // U5
  const comfortable = preferredBrakingOf(profile, comfortTraitAt(agent, motion.legacy, "C-02 signal setback"), braking, grip); // D15
  const speed = agent.speed ?? 0;
  const seen = entry - front;
  const brake = speed * speed / (2 * comfortable);
  const setback = seen >= brake ? Math.max(0, Math.min(drawn, seen - brake)) : drawn;
  if (!setback) return;
  const incoming = routePartAt(agent.route, Math.max(0, entry - TOLERANCE * 2));
  const target = Math.max(incoming.offset, entry - setback);
  if (front <= target + TOLERANCE && target <= front + horizon &&
      closedGate(motion, nextLane, movementId, agent, transition, approach) === "signal") { // R25: the approach's yellow_go
    return { gap: Math.max(0, target - front), reason: "signal", source: "signalSetbackGate" };
  }
}

// R25: `approach` ({ capability, front }) is set only by the vehicle's own advance at its real front; the hypothetical-front callers pass nothing.
// C-R12a: `admission` marks an admission query (a request with a hypothetical front); its downstream test adds no R12 ahead reserve.
function gateAhead(agent, front, horizon, motion, entering = false, approach = undefined, admission = false) {
  const { traffic, permits, reservations, crossingMovements } = motion;
  if (!permits.size && !traffic.closed.size && !crossingMovements.size && !motion.turnRestricted) return { gap: Infinity, reason: null };
  for (const transition of agent.route.transitions) {
    const { entry, exit, nextLane, movementId } = transition;
    if (entry + TOLERANCE < front) continue;
    const permit = permits.get(movementId);
    const section = permit?.singleLane;
    const setback = singleLaneSetbackGate(section, movementId, entry, front, horizon, agent) ??
      signalSetbackGate(motion, transition, permit, agent, front, horizon, approach);
    if (setback) return setback;
    if (entry > front + horizon) break;
    const gap = Math.max(0, entry - front);
    const closed = closedGate(motion, nextLane, movementId, agent, transition, approach);
    if (closed) return { gap, reason: closed };
    const waitingEntry = motion.waitingAreas?.byEntry.get(movementId);
    const slot = waitingEntry && availableWaitingSlot(waitingEntry, motion.waitingAreaClaims, agent);
    if (waitingEntry && !slot) return { gap, reason: "waiting_area_full" };
    if (section?.setback === 0 && section.permission !== movementId) return { gap, reason: "single_lane_control" };
    const stop = requiredStopReason(permit, agent, motion);
    if (stop) return { gap, reason: stop };
    // Simultaneous admissions may introduce priority traffic before the next move.
    const inJunction = junctionActive(permit, traffic);
    if (entering && (inJunction || permit?.yieldRule || permit?.conflicts.size || crossingMovements.has(movementId))) {
      return { gap, reason: "conflict" };
    }
    if (permit) {
      const junction = inJunction && unsignalizedGate(permit, agent, movementId, motion);
      if (junction) return { gap, ...junction };
      const yielding = priorityYieldGate(permit, agent, transition, motion, inJunction, front);
      if (yielding) return { gap, ...yielding };
      if (inJunction && permit.junction.group.movementIds.some(id => {
        const owners = reservations.get(id);
        return owners && (owners.size > 1 || !owners.has(agent.id));
      })) return { gap, reason: "conflict" };
      const conflict = [...permit.conflicts].some(id => {
        const owners = reservations.get(id);
        if (!owners || owners.size === 1 && owners.has(agent.id)) return false;
        const clearance = motion.movementClearances?.get(id)?.get(movementId);
        if (clearance === undefined) return true;
        const progress = motion.movementProgress.get(id);
        return [...owners].some(owner => owner !== agent.id && !((progress?.get(owner) ?? -Infinity) > clearance + TOLERANCE));
      });
      if (conflict) return { gap, reason: "conflict" };
    } else if (!crossingMovements.has(movementId)) continue;
    if (slot) {
      const requiredRoom = exit + slot.station + (slot.alignment?.radius ?? agent.profile.length / 2) - entry;
      if (roomAhead(motion.occupied, agent, entry, requiredRoom) < requiredRoom - TOLERANCE) {
        return { gap, reason: "waiting_area_blocked" };
      }
    } else if (!canReceive(motion, agent, entry, exit, permit, movementId, front, admission)) return { gap, reason: "downstream_queue" };
  }
  return { gap: Infinity, reason: null };
}

function approachSpeedLimit(distance, target, braking, dt) {
  const brakingStep = braking * dt;
  return Math.max(target, Math.sqrt(brakingStep ** 2 + target ** 2 + 2 * braking * distance) - brakingStep);
}

function yieldApproachLimit(agent, front, { hasYieldApproachLimit, permits, traffic, dt, legacy }, braking, physicalBraking) {
  if (!hasYieldApproachLimit) return Infinity;
  const transition = agent.route.transitions.find(({ entry }) => entry >= front - TOLERANCE);
  const permit = permits.get(transition?.movementId);
  if (!permit || junctionActive(permit, traffic)) return Infinity;
  const rule = activeYieldRule(permit, traffic.signals);
  if (rule?.approachSpeed === undefined || rule.approachSpeed >= agent.cruise) return Infinity;
  return Math.max(agent.speed - physicalBraking * dt,
    approachSpeedLimit(Math.max(0, transition.entry - front), rule.approachSpeed,
      comfortTraitAt(agent, legacy, "C-23 yield approach") === undefined ? Math.min(2, braking) : braking, dt)); // D15: `braking` is preferredBraking, already min(capability, trait * grip)
}

function flashingYellowLimit(agent, front, { hasFlashingYellow, permits, traffic, dt }, braking) {
  if (!hasFlashingYellow) return Infinity;
  let limit = Infinity;
  for (const { entry, exit, movementId } of agent.route.transitions) {
    if (front - agent.profile.length >= exit - TOLERANCE) continue;
    const permit = permits.get(movementId);
    if (permit?.cautionSpeed === undefined || traffic.signals[permit.groupId].state !== "flashing_yellow") continue;
    // Allow travel during this step before braking the remainder to the caution speed.
    limit = Math.min(limit, approachSpeedLimit(Math.max(0, entry - front), permit.cautionSpeed, braking, dt));
  }
  return limit;
}

function pathConflictRoom(motion, agent, center, horizon, info) {
  return motion.pathConflicts?.room(motion.pathOwners, motion.pathEntries, agent, center, horizon, info) ?? Infinity;
}

function motionGripAt({ weather, tick, surface }, point) {
  const weatherGrip = weather?.gripAt(point, tick) ?? 1;
  return surface.size ? Math.min(weatherGrip, surfaceGripAt(surface, point)) : weatherGrip;
}

function queuedEntrySpeed(request, front, motion, externalFlow, lateral) {
  const { dt, occupied, mergeGuard, mergeOwners, mergeEntries } = motion;
  const { profile, route, entrySpeed } = request;
  const center = front - profile.length / 2;
  const grip = motionGripAt(motion, positionWithOffset(poseAt(route, center, 0), request.offset_m ?? 0));
  const braking = capabilityOf(request, grip, motion.legacy); // U5
  const horizon = entrySpeed * dt + entrySpeed ** 2 / (2 * braking);
  const stopAtEnd = request.parking || externalFlow;
  const room = Math.min(horizon, roomAhead(occupied, request, front, horizon, lateral),
    requiredTransferRoom(request, center),
    transitStopRoom(request, center, motion.tick),
    gateAhead(request, front, horizon, motion, true, undefined, true).gap, // C-R12a: an admission query
    mergeGuard?.roomAhead(mergeOwners, request, front, horizon, { admission: true }) ?? Infinity,
    mergeGuard?.entryGap(mergeEntries, request, front, horizon) ?? Infinity,
    pathConflictRoom(motion, request, center, horizon, { admission: true }),
    stopAtEnd ? Math.max(0, route.length - front) : Infinity);
  if (room <= TOLERANCE) return 0;
  if (room === horizon) return entrySpeed;
  // Reserve one step of travel followed by a continuous stop at available grip.
  return 2 * room / (dt + Math.sqrt(dt ** 2 + 2 * room / braking));
}

function requiredTransferRoom(agent, center) {
  return agent.requiredTransfer && !agent.laneChange && !agent.missedExitDestination ? Math.max(0, agent.requiredTransfer.hold - center) : Infinity;
}

function receivingSlotsFor(motion, agent) {
  if (agent.boundaryExternal && motion.receivingByAgent) return motion.receivingByAgent.get(agent.id)?.slots ?? 0;
  return motion.receivingSlots;
}

// `approach` (Ruling C-R25a, R25): passed only by the advance's lane-change target gate, in the target path's own frame; the hypothetical callers (the
// start-lane-change, path-conflict and all-way queries) pass none and keep the N4 contract.
function targetControlRoom(agent, front, horizon, motion, entering = false, approach = undefined) {
  const { mergeGuard, mergeOwners, mergeEntries } = motion;
  return Math.min(gateAhead(agent, front, horizon, motion, entering, approach).gap,
    mergeGuard?.roomAhead(mergeOwners, agent, front, horizon) ?? Infinity,
    mergeGuard?.entryGap(mergeEntries, agent, front, horizon) ?? Infinity,
    receivingSlotsFor(motion, agent) === 0 ? Math.max(0, agent.route.length - front) : Infinity);
}

function visibilitySpeed(distance, braking) {
  // Solve reaction distance plus braking distance for speed without subtracting two close values.
  const noReactionSpeed = Math.SQRT2 * Math.sqrt(distance) * Math.sqrt(braking);
  const reactionSpeed = braking * WEATHER_REACTION_S;
  return noReactionSpeed * (noReactionSpeed / (Math.hypot(noReactionSpeed, reactionSpeed) + reactionSpeed));
}

function recordMovementOwner(owners, movementId, id) {
  if (!owners.has(movementId)) owners.set(movementId, new Set());
  owners.get(movementId).add(id);
}

function recordFollowerExitCredit(agent, motion) {
  if (!motion.followerExitCredits || agent.speed <= TOLERANCE || agent.vehicleFailure || agent.roadIncidentIds?.length ||
      agent.laneChange || agent.offset_m || agent.transit || agent.parking || agent.waitingArea) return;
  const rear = agent.position - agent.profile.length / 2;
  const part = routePartAt(agent.route, rear);
  const transition = agent.route.transitions.findLast(candidate => candidate.exit <= rear + TOLERANCE);
  if (!transition || part.offset !== transition.exit || !motion.permits.get(transition.movementId)?.creditRecentExitOccupancy) return;
  const id = transition.movementId;
  if (!motion.followerExitCredits.has(id)) motion.followerExitCredits.set(id, []);
  motion.followerExitCredits.get(id).push({ id: agent.id, rear: rear - transition.exit, lengthWithGap: agent.profile.length + agent.profile.gap });
}

/**
 * Ruling 1b-AL ("off" only): gap acceptance of a walker that is not a red-light runner and that FIRST tries to enter a conflict band of `movement`. It may enter only if
 * every vehicle whose route takes the movement can stop before the walker's body (the walkers' step holds the movement's reserved vehicles by the existing rule, so the
 * caller judges only unreserved movements). `standing` is the walker's next-step body in the vehicle path (C-AL1); the test is the step-start distance from the vehicle
 * front to that body's footprint on the vehicle's route (the same projection as ruling 1b-AI), this tick's braking capability and canStopBefore with a reaction of zero.
 */
function walkerGapAccepted(agents, motion, projectObject, movement, standing) {
  if (!projectObject) return true;
  let body;
  for (const agent of agents) {
    if (!(agent.speed > 0)) continue;
    const half = agent.profile.length / 2, front = agent.position + half;
    // C-AL1: a vehicle past the movement's entry that no longer holds it (a crosswalk on the outgoing lane) is still judged; a body behind its front is not on its way
    if (!agent.route.transitions.some(row => row.movementId === movement)) continue;
    if (!body) {
      body = new Map();
      for (const { segment, interval } of projectObject({ ...standing, height_m: 1.5 }).occupied) appendRoadOccupancy(body, segment, interval);
    }
    const grip = motion.weather || motion.surface.size ? motionGripAt(motion, poseAt(agent.route, agent.position, 0).position_m) : 1;
    const braking = capabilityOf(agent, grip, false);
    const horizon = agent.speed * motion.dt + agent.speed ** 2 / (2 * braking) + 1;
    const nearest = {};
    roomAhead(body, agent, front, horizon, undefined, nearest);
    if (nearest.raw !== undefined && !canStopBefore(nearest.raw, agent.speed, braking, motion.dt, 0, TOLERANCE)) return false;
  }
  return true;
}

function reserveCrossings(agent, position, nextPosition, motion, events) {
  const { permits, trackedMovements, reservations, singleLane, railControl, railOccupants } = motion;
  if (!trackedMovements.size) return;
  const half = agent.profile.length / 2;
  for (const { entry, exit, movementId } of agent.route.transitions) {
    const permit = permits.get(movementId);
    const reservationStart = entry - (permit?.singleLane?.setback ?? 0);
    if (nextPosition + half <= reservationStart + TOLERANCE) break;
    if (!trackedMovements.has(movementId) || position - half >= exit + (permit?.singleLane?.exitClearance ?? 0) - TOLERANCE) continue;
    recordMovementOwner(reservations, movementId, agent.id);
    if (motion.movementClearances?.has(movementId)) {
      let positions = motion.movementProgress.get(movementId);
      if (!positions) motion.movementProgress.set(movementId, positions = new Map());
      positions.set(agent.id, position - entry);
    }
    if (permit?.followerExitMovement !== undefined) motion.followerExitLengths.set(agent.id, agent.profile.length + agent.profile.gap);
    if (!events && permit?.railCrossing && position + half > entry + TOLERANCE && position - half < exit - TOLERANCE) {
      railControl.recordOccupancy(railOccupants, permit.railCrossing, movementId, agent.id,
        position - half - entry, position + half - entry);
    }
    if (events && permit?.singleLane && position + half <= reservationStart + TOLERANCE) singleLane.commit(permit.singleLane);
    if (events && permit && nextPosition + half > entry + TOLERANCE && position + half <= entry + TOLERANCE) {
      if (permit.singleLane) singleLane.enter(permit.singleLane, movementId, agent, events);
      if (permit.railCrossing) events.push({ type: "rail_crossing_enter", crossing_id: permit.railCrossing.id, movement_id: movementId,
        agent_id: agent.id, ...agent.response });
      const control = controlFor(permit, agent, motion);
      if (control && !control.junctionId && !control.rightTurnOnRed) {
        const stopEvent = { agent_id: agent.id, movement_id: movementId, stop_control_id: control.id, stop_line_id: control.stopId,
          ...(control.signalGroupId && { signal_group_id: control.signalGroupId }) };
        const rolling = agent.rollingStop?.control === control;
        events.push({ type: "stop_sign_pass", ...stopEvent, ...(rolling && { entry_source: "rolling_stop" }),
          ...(permit.allWayGroup && { all_way_stop_id: permit.allWayGroup.id,
            ...(motion.hasAllWayEmergencyPriority?.(agent) && { entry_source: "emergency_priority" }) }) });
        if (rolling) events.push({ type: "stop_sign_violation", ...stopEvent, agent_type: agent.type,
          ...(permit.allWayGroup && { all_way_stop_id: permit.allWayGroup.id }),
          speed_mps: (nextPosition - position) / motion.dt });
      }
      const signal = motion.traffic.signals[permit.groupId];
      const state = signal?.state;
      const fault = motion.traffic.signalFaults?.get(permit.groupId);
      const rightTurn = rightTurnOnRedFor(permit, agent, motion);
      const signalDetails = {
        ...(signal?.red_display !== undefined && { red_display: signal.red_display }),
        ...(fault && { signal_fault_id: fault.fault_id, commanded_signal_state: fault.commanded_state }),
        ...(signal?.fail_safe_id && { signal_fail_safe_id: signal.fail_safe_id, commanded_signal_state: signal.commanded_state }),
      };
      if (junctionActive(permit, motion.traffic)) {
        const junctionId = permit.junction.group.id;
        motion.taiwanJunctions.pass(permit.junction, motion.tick + 1);
        events.push({ type: "junction_pass", agent_id: agent.id, movement_id: movementId,
          junction_id: junctionId, stop_line_id: permit.junctionControl.stopId,
          ...(state === "off" && { signal_state: state, signal_group_id: permit.groupId }),
          ...signalDetails,
          ...(junctionDecision(permit, agent, motion)?.cycleBreak && { cycle_break: true }),
          ...(motion.junctionReleases?.has(junctionId) && { control_mode: "congestion_alternation" }) });
      }
      else if (permit.groupId !== undefined) {
        const emergencyEntry = isRed(state) && motion.emergencyJunction?.allowsRed(agent.id, movementId);
        const managedSignal = signal?.source === EMERGENCY_SIGNAL_SOURCE;
        const phasePriorityEntry = managedSignal && state === "green" && signal.emergency_agent_id === agent.id;
        const yellowEntry = allowsYellowCommitment(agent, movementId, state);
        const redEntry = allowsRedEntry(agent, movementId, motion.tick, state) || (isRed(state) && yellowEntry);
        events.push({ type: "signal_pass", agent_id: agent.id, movement_id: movementId,
          signal_group_id: permit.groupId, stop_line_id: permit.stopId,
          ...((managedSignal || emergencyEntry || redEntry || yellowEntry || rightTurn || fault || signal?.fail_safe_id || state === PERMISSIVE_GREEN ||
            state === "flashing_red" || state === "flashing_yellow") && { signal_state: ruleState(state) }),
          ...(managedSignal && { emergency_signal_controller_id: signal.emergency_signal_controller_id }),
          ...(phasePriorityEntry ? { entry_source: EMERGENCY_SIGNAL_SOURCE } :
            emergencyEntry ? { entry_source: "emergency_priority" } : yellowEntry ? { entry_source: "yellow_commitment" } :
            rightTurn && { entry_source: "right_turn_on_red", ...(agent.stopState?.fullStopTick !== undefined && { full_stop_tick: agent.stopState.fullStopTick }) }), // an overrun crosses the line without the full stop (Task 7B2)
          ...(yellowEntry && agent.yellowEntry.origin && { yellow_decision_origin: agent.yellowEntry.origin }),
          ...signalDetails });
        if (redEntry && !emergencyEntry) events.push({ type: "vehicle_signal_violation", agent_id: agent.id, agent_type: agent.type, movement_id: movementId,
          signal_group_id: permit.groupId, stop_line_id: permit.stopId, signal_state: ruleState(state),
          ...(yellowEntry ? { red_entry_source: "yellow_commitment" } :
            agent.redEntry.source === "behavior" ? { red_entry_source: "behavior" } : {}), ...signalDetails });
      }
      const yieldRule = rightTurn?.yieldRule ?? activeYieldRule(permit, motion.traffic.signals);
      if (yieldRule && !junctionActive(permit, motion.traffic)) events.push({ type: "yield_pass", agent_id: agent.id, movement_id: movementId,
        rule_id: yieldRule.id });
    }
  }
}

function positionWithOffset(pose, offset, curve) {
  const { position_m, yaw_rad } = pose;
  if (offset === 0) return position_m;
  if (curve) {
    const shifted = { s_m: pose.s_m, position_m: [...position_m], velocity_mps: [0, 0, 0] };
    curve.shift(shifted, offset, 0);
    return shifted.position_m;
  }
  const [x, y, z] = position_m;
  return [x - Math.sin(yaw_rad) * offset, y + Math.cos(yaw_rad) * offset, z];
}

function effectiveRoadLimits(posted, temporary) {
  if (!posted.size) return temporary;
  if (!temporary.size) return posted;
  const limits = new Map(posted);
  for (const [id, intervals] of temporary) limits.set(id, [...(limits.get(id) ?? []), ...intervals]);
  return limits;
}

function leaderWaitReason(leader) {
  return leader?.road_incident ? "road_incident" : leader?.road_pedestrian ? "pedestrian_crossing" :
    leader?.road_object ? "road_object" : leader?.disabled_vehicle ? "disabled_vehicle" :
    leader?.roadside_stop ? "roadside_stop" : "queue";
}

function recordSafetyBrake(events, agent, reason, braking, plannedSpeed, room, dt) {
  const { id, type, route, position, speed, restoredLocalS } = agent;
  const { segment, offset } = routePartAt(route, position);
  events.push({ type: "safety_brake", agent_id: id, agent_type: type, reason, ...segment.location,
    s_m: restoredLocalS ?? position - offset, speed_before_mps: speed, braking_limit_mps2: braking,
    planned_travel_m: plannedSpeed * dt, allowed_travel_m: room });
}

function recordSectionEntries(events, { id, route, position }, nextPosition) {
  visitRouteSections(route, position, nextPosition, ({ offset, segment }) => {
    if (offset <= position) return;
    const location = segment.location;
    if (location.lane_id) events.push({ type: "lane_enter", agent_id: id, ...location });
    if (location.movement_id) events.push({ type: "movement_enter", agent_id: id, ...location });
  });
}

function recordYieldWait(events, agent, source) {
  if (agent.wait === "yield") return;
  events.push({ type: "yield_wait", agent_id: agent.id, movement_id: source.movementId, rule_id: source.rule.id,
    priority_agent_id: source.blocker.agentId, priority_movement_id: source.blocker.movementId,
    predicted_arrival_s: source.blocker.eta,
    ...(source.blocker.reason && { junction_id: source.rule.id, priority_reason: source.blocker.reason }) });
}

function recordStopState(events, agent, nextPosition, nextSpeed, motion) {
  if (!motion.hasStopControls) return;
  const { permits, dt, tick } = motion;
  const state = advanceStopState(agent, nextPosition, nextSpeed, permits, dt, 0.05,
    { tick: tick + 1, resolveControl: (permit, actor) => controlFor(permit, actor, motion) });
  if (state) {
    const front = agent.position + agent.profile.length / 2;
    const transition = agent.route.transitions.find(({ entry }) => front <= entry + TOLERANCE);
    const control = controlFor(permits.get(transition?.movementId), agent, motion);
    if (stopControlHolds(control, agent.stopState, dt) && !stopControlHolds(control, state, dt)) {
      events.push({ type: control.junctionId ? "junction_stop" : control.rightTurnOnRed ? "right_turn_on_red_full_stop" : "stop_sign_full_stop",
        agent_id: agent.id, movement_id: transition.movementId, stop_control_id: control.id, stop_line_id: control.stopId,
        stopped_ticks: state.stoppedTicks, ...(control.junctionId && { junction_id: control.junctionId }),
        ...(control.signalGroupId && { signal_group_id: control.signalGroupId }) });
    }
  }
  return state;
}

const clearDrivingEnvironment = { grip: 1, sight: Infinity };

function drivingEnvironment(agent, { weather, surface, tick, dt }, oldOffset, nextOffset, bend) {
  if (!weather && !surface.size) return clearDrivingEnvironment;
  const { route, position, speed, cruise, profile, waitingArea, laneChange } = agent;
  const pose = waitingAreaPose(waitingArea, position, poseAt(route, position, speed));
  const vehiclePose = laneChange ? laneChangePose(agent, pose) : pose;
  const localWeather = weather?.driverConditionsAt(bend ? positionWithOffset(vehiclePose, oldOffset, bend) : vehiclePose.position_m, tick);
  let grip = localWeather?.grip_scale ?? 1;
  if (surface.size) {
    const travel = Math.max(speed, Math.min(cruise, speed + profile.acceleration * dt)) * dt;
    const end = Math.min(route.length, position + travel);
    const forecast = waitingAreaPose(waitingArea, end, poseAt(route, end, speed));
    const endPose = laneChange ? laneChangePose({ ...agent, position: end }, forecast) : forecast;
    grip = Math.min(grip, surfaceGripAt(surface, positionWithOffset(vehiclePose, oldOffset, bend),
      positionWithOffset(endPose, nextOffset, endPose.lane_id === vehiclePose.lane_id ? bend : undefined)));
  }
  return { grip, sight: localWeather?.sight_distance_m ?? Infinity };
}

function filteringStoppingClearance(agent, motion, nextOffset) {
  const { speed, profile, offset_m: offset = 0 } = agent;
  const { dt } = motion;
  if (speed === 0) return profile.gap;
  const { grip } = drivingEnvironment(agent, motion, offset, nextOffset ?? offset);
  // D15: the trait in "off" (the profile's comfort, else the capability: same value); D14: profile.braking is max_decel_mps2
  // U5: min(capability, comfort) * grip reads capabilityOf (cappedCapabilityOf keeps the old form for a zero grip)
  const comfort = comfortTraitAt(agent, motion.legacy, "filtering stopping clearance") ?? profile.driverComfortBrakingMps2;
  const braking = comfort === undefined ? capabilityOf(agent, grip, motion.legacy) : cappedCapabilityOf(agent, comfort, grip, motion.legacy);
  const headway = profile.driverHeadwaySeconds ?? motion.leaderHeadwayForSpeed?.(speed) ?? motion.leaderHeadway ?? dt;
  return profile.gap + speed * Math.max(dt, headway) + speed * speed / (2 * braking);
}

function visibilityLimit(sight, speed, braking, dt) {
  return sight === Infinity ? Infinity : Math.max(speed - braking * dt, visibilitySpeed(sight, braking));
}

function crossingPreviewLimit(agent, motion, preferredBraking) {
  if (!motion.walkerApproaches?.size) return Infinity;
  const dt = motion.dt;
  const front = agent.position + agent.profile.length / 2;
  const pace = Math.min(agent.cruise, Math.max(agent.speed, 0.8));
  const deceleration = Math.min(preferredBraking, C77_DECELERATION_CAP_MPS2); // C-77
  const reduction = deceleration * dt;
  let cap = Infinity;
  for (const { entry, exit, movementId } of agent.route.transitions) {
    if (front > entry + TOLERANCE) continue;
    const forecasts = motion.walkerApproaches.get(movementId);
    if (!forecasts) continue;
    const distance = Math.max(0, entry - front);
    const arriving = distance / pace;
    const clearing = (exit + agent.profile.length - front) / pace;
    let target = Infinity;
    for (const { begins, clears, stopPreview } of forecasts) {
      if (arriving > clears + dt || clearing < begins - dt) continue;
      target = stopPreview > 0 && begins <= stopPreview ? 0 : 0.8;
      if (target === 0) break;
    }
    if (target !== Infinity) {
      cap = Math.min(cap, Math.sqrt(target ** 2 + 2 * deceleration * distance + reduction ** 2) - reduction);
    }
  }
  return cap;
}

function centeredGates(agent, front, horizon, motion, capability) {
  let openGates;
  const approach = { capability, front }; // R25: the batched vehicle's own approach at its real front
  for (const transition of agent.route.transitions) {
    const { entry, exit, nextLane, movementId } = transition;
    if (entry + TOLERANCE < front) continue;
    const permit = motion.permits.get(movementId);
    const section = permit?.singleLane;
    const setback = singleLaneSetbackGate(section, movementId, entry, front, horizon, agent) ??
      signalSetbackGate(motion, transition, permit, agent, front, horizon, approach);
    if (setback) return { ...setback, openGates };
    if (entry > front + horizon) break;
    const sectionHold = section?.setback === 0 && section.permission !== movementId ? "single_lane_control" : undefined;
    const reason = closedGate(motion, nextLane, movementId, agent, transition, approach) ?? sectionHold ?? requiredStopReason(permit, agent, motion);
    if (reason) return { gap: Math.max(0, entry - front), reason, openGates };
    const inJunction = junctionActive(permit, motion.traffic);
    if (permit) {
      const junction = inJunction && unsignalizedGate(permit, agent, movementId, motion);
      if (junction) return { gap: Math.max(0, entry - front), ...junction, openGates };
      const yielding = priorityYieldGate(permit, agent, transition, motion, inJunction, front);
      if (yielding) return { gap: Math.max(0, entry - front), ...yielding, openGates };
    }
    if (!permit && !motion.crossingMovements.has(movementId)) continue;
    const rail = permit?.railCrossing;
    const start = permit?.allowConcurrentFollowers && !rail ? exit : entry;
    const span = jointSingleLaneSpan(section, movementId, agent.route);
    const end = receivingEndFor(agent, exit, permit, span);
    const reserveOutlet = permit?.followerExitMovement !== undefined;
    const outletLength = reserveOutlet ? routePartAt(agent.route, exit).segment.length : -1;
    (openGates ??= []).push({ entry, exit, start, required: reserveOutlet ? agent.profile.length : end - start,
      movementId, conflicts: permit?.conflicts, outletLength, creditOccupancy: Boolean(permit?.creditCommittedExitOccupancy),
      junctionMovements: inJunction ? permit.junction.group.movementIds : undefined,
      storageClosed: !fixedReceivingSpaceOpen(motion, agent, exit, end, permit, span) });
  }
  return { gap: Infinity, reason: null, openGates };
}

// R25: the yellow_go events closedGate recorded for this agent while its gates were built (centeredGates runs for the whole batch first), published at
// the same point of the agent's events on both paths.
function flushYellowGo(motion, agent, events) {
  const pending = motion.yellowGoPending?.get(agent.id);
  if (!pending) return;
  events.push(...pending);
  motion.yellowGoPending.delete(agent.id);
}

function recordRollingStopBlocked(events, agent, gate, freeSpeed, motion) {
  const plan = agent.rollingStop;
  if (!plan || !gate.reason || gate.gap > plan.distance + TOLERANCE || gate.reason === plan.state.blockedBy) return;
  const { control, movementId } = plan;
  const group = motion.permits.get(movementId)?.allWayGroup;
  if (group && plan.distance >= freeSpeed * motion.dt - TOLERANCE) return;
  events.push({ type: "stop_sign_roll_blocked", agent_id: agent.id, agent_type: agent.type, movement_id: movementId,
    stop_control_id: control.id, stop_line_id: control.stopId, ...(control.signalGroupId && { signal_group_id: control.signalGroupId }),
    ...(group && { all_way_stop_id: group.id }), reason: gate.reason });
  plan.state = { ...plan.state, blockedBy: gate.reason };
}

function signalEntryPlan(agent, front, motion, grip, lateral) {
  const hasSpaceAtGate = (permittedAgent, distance) =>
    roomAhead(motion.occupied, agent, front, distance, lateral) >= distance - TOLERANCE &&
    gateAhead(permittedAgent, front, distance, motion).gap >= distance - TOLERANCE;
  const red = motion.redEntryBehavior?.(agent, front, motion,
    (permission, distance) => hasSpaceAtGate({ ...agent, redEntry: permission }, distance));
  const yellow = motion.yellowCommitment?.(agent, front, motion, grip,
    (permission, distance) => hasSpaceAtGate({ ...agent, yellowEntry: permission }, distance));
  const gateAgent = yellow ? { ...agent, yellowEntry: yellow } : red?.permission ? { ...agent, redEntry: red.permission } : agent;
  return { gateAgent, redState: red?.state, yellowState: yellow ?? null };
}

function needsLiveSignalClearance(agent, motion) {
  if ((!motion.redEntryBehavior && !motion.yellowCommitment) || agent.redEntry) return false;
  const front = agent.position + agent.profile.length / 2;
  const next = agent.route.transitions.find(row => row.entry >= front - TOLERANCE);
  if (!next) return false;
  const group = motion.permits.get(next.movementId)?.groupId;
  const signal = motion.traffic.signals[group];
  if (!Number.isSafeInteger(signal?.tick) || motion.traffic.signalFaults?.has(group)) return false;
  if (isRed(signal.state) && motion.redEntryBehavior?.canApproach(agent.type, next.entry - front)) return true;
  if (!motion.yellowCommitment || (!isRed(signal.state) && signal.state !== "yellow")) return false;
  return agent.yellowBehavior?.movement === next.movementId || (signal.state === "yellow" && signal.tick === motion.tick);
}

// Sample before movement so driver response uses the same observation in both execution paths.
function openingAccelerationFactors(agents, motion, policy) {
  const factors = new Map();
  for (const agent of agents) {
    if (agent.speed >= policy.fullSpeed || agent.laneChange || agent.waitingArea || agent.vehicleFailure ||
        agent.roadIncidentIds?.length || motion.emergencyPassage?.has(agent.id)) continue;
    const { segment } = routePartAt(agent.route, agent.position);
    if (motion.occupancyFiltering.has(segment.location.lane_id)) continue;
    const nearest = {};
    const front = agent.position + agent.profile.length / 2;
    const gap = roomAhead(motion.occupied, agent, front, policy.lookahead, undefined, nearest);
    if (gap <= policy.lookahead && Number.isFinite(nearest.leader?.speed_mps)) {
      factors.set(agent.id, openingAccelerationFactor(agent.speed, nearest.leader.speed_mps, gap, policy));
    }
  }
  return factors;
}

/**
 * The start state an advanced agent carries: the response plan's state, or with a pre-motion start pass
 * (lognormal-position-v1, research/corridor-queue-start.mjs) the state that pass built, held or not.
 */
function queueStartState(motion, agent, response) {
  return motion.queueStartStates ? motion.queueStartStates.get(agent.id) ?? null : response;
}

function prepareCenteredBatch(agents, motion, events, speedCaps, driverCaps, liveSignalClearance) {
  const { occupied, dt, roadLimits, leaderHeadway, receivingSlots, receivingByAgent, mergeGuard, mergeOwners, zipperClearances } = motion;
  const externalBoundary = receivingSlots !== undefined;
  // Group members share one capacity object. Unassigned external vehicles have zero slots.
  const slots = externalBoundary ? [receivingSlots, 0] : [];
  const groupKeys = receivingByAgent && new Map();
  function receivingKeyFor(agent) {
    if (!externalBoundary) return -1;
    if (!agent.boundaryExternal || !receivingByAgent) return 0;
    const group = receivingByAgent.get(agent.id);
    if (!group) return 1;
    if (!groupKeys.has(group)) {
      groupKeys.set(group, slots.length);
      slots.push(group.slots);
    }
    return groupKeys.get(group);
  }
  const gatePlans = [];
  const startPlans = motion.queueStart ? [] : null;
  const take = advanceNativeCenteredBatch(occupied, agents, dt, TOLERANCE, slots, motion, agent => {
    const { profile, route, position, speed, cruise } = agent;
    const { grip, sight } = drivingEnvironment(agent, motion, agent.offset_m ?? 0, 0);
    const braking = capabilityOf(agent, grip, motion.legacy); // U5
    const preferredBraking = preferredBrakingOf(profile, comfortTraitAt(agent, motion.legacy, "C-02 planner"), braking, grip); // D15 (C-02); D14: braking is max_decel_mps2 * grip
    const half = profile.length / 2;
    const roadCap = roadIncidentSpeedLimit(roadLimits, route, position - half, position + half, Math.max(cruise, speed), braking, dt);
    const requested = Math.min(speedCaps?.get(agent.id) ?? Infinity, driverCaps?.get(agent.id) ?? Infinity,
      agent.vehicleFailure?.max_speed_mps ?? Infinity);
    const minSpeed = speed - braking * dt;
    const decisions = motion.stopCompliance ? [] : undefined;
    const stopPlan = motion.stopCompliance?.(agent, position + half, motion, braking, decisions);
    const acceleration = profile.acceleration * (motion.openingFactors?.get(agent.id) ?? 1);
    const freeSpeed = Math.min(cruise, speed + acceleration * grip * dt, visibilityLimit(sight, speed, braking, dt),
      Math.max(minSpeed, roadCap), Math.max(minSpeed, requested),
      Math.max(minSpeed, stopPlan?.limit ?? Infinity),
      yieldApproachLimit(agent, position + half, motion, preferredBraking, braking),
      Math.max(minSpeed, flashingYellowLimit(agent, position + half, motion, braking)),
      Math.max(minSpeed, railApproachSpeed(agent, position + half, motion, braking)),
      Math.max(minSpeed, crossingPreviewLimit(agent, motion, preferredBraking)),
      Math.max(minSpeed, motion.mergeYieldCaps?.get(agent.id) ?? Infinity));
    const horizon = freeSpeed * dt + freeSpeed ** 2 / (2 * preferredBraking);
    let signalPlan;
    if (liveSignalClearance) {
      const segment = motion.filtering.size ? routePartAt(route, position).segment : undefined;
      const filtering = motion.filtering.get(segment?.location.lane_id);
      const lateral = filtering && { segment, clearance: filtering.lateral_clearance_m, min: -profile.width / 2, max: profile.width / 2 };
      signalPlan = signalEntryPlan(agent, position + half, motion, grip, lateral);
    }
    const signalAgent = signalPlan?.gateAgent ?? agent;
    const gateAgent = stopPlan?.control && freeSpeed <= stopPlan.rollSpeed + TOLERANCE ? { ...signalAgent, rollingStop: stopPlan } : signalAgent;
    const gate = centeredGates(gateAgent, position + half, horizon, motion, braking);
    const positionLimit = externalBoundary ? Math.max(position, route.length - half) : route.length;
    gatePlans.push({ gate, gateAgent, signalPlan, stopPlan, decisions, freeSpeed, positionLimit });
    const pacedSpeed = mergeGuard?.zipperSpeed?.(zipperClearances, agent, position + half, dt, braking) ?? Infinity;
    const startPlan = motion.queueStart?.(agent, motion);
    startPlans?.push(startPlan);
    return { freeSpeed, braking, preferredBraking, horizon, headway: profile.driverHeadwaySeconds ?? motion.leaderHeadwayForSpeed?.(speed) ?? leaderHeadway ?? 0, positionLimit,
      receivingKey: receivingKeyFor(agent), gateGap: gate.gap, openGates: gate.openGates, pacedSpeed, holdStart: Boolean(startPlan),
      restSnap: motion.legacy ? 0 : REST_SNAP_MPS, mode: motion.legacy ? 0 : 1, // Task 7B: "off" runs the kernel in mode 1 (contact rooms: the batch computes them)
      // Task 7D (R12): the batch adds AheadReserve to its first open gate only, which is the next untraversed movement exactly when the ids match
      aheadReserve: gate.openGates?.[0] ? aheadReserveFor(motion, gateAgent, gate.openGates[0].movementId, position + half) : 0 };
  });
  if (!take) return null;
  return (order, agent) => {
    const result = take(order, agent);
    const { speed, position, plannedSpeed, room, leader, braking, gateGap, dynamicGateReason,
      boundaryHold, boundaryExit, gateHold, downstreamHold, conflictHold, pathHold, mergeQueue, mergeYield, zipperPace, failureHold, startHeld } = result;
    const trackLeader = (agent.profile.driverHeadwaySeconds ?? leaderHeadway) !== null || motion.hasRoadsideStops;
    const { gate, gateAgent, signalPlan, stopPlan, decisions, freeSpeed } = gatePlans[order];
    if (decisions) {
      events.push(...decisions);
      recordRollingStopBlocked(events, gateAgent, { gap: gateGap, reason: dynamicGateReason ?? gate.reason }, freeSpeed, motion);
    }
    flushYellowGo(motion, agent, events); // R25
    const reason = failureHold ? "vehicle_failure" : pathHold ? "path_conflict" : mergeQueue ? "merge_queue" : mergeYield ? "merge_yield" :
      boundaryHold ? "boundary_queue" : conflictHold ? "conflict" : downstreamHold ? "downstream_queue" :
      gateHold ? gate.reason : leaderWaitReason(trackLeader ? leader : undefined);
    motion.invariants?.capability.set(agent.id, braking); // R27 (a)
    // Task 7B: legacy keeps its safety_brake; "off" records the overrun episode or the gap intrusion (the winning operand comes from the batch,
    // never inferred from the hold flags). ZipperPace is already false in the batch when the plan exceeds the room.
    const operand = !motion.legacy && result.contactRoom !== Infinity ? nativeOperand(result, agent, gatePlans[order].gate, position, motion) : null;
    if (!motion.legacy) trackOnset(motion, agent, operand, result.contactRoom, braking);
    const outcome = recordCannotStop(motion, events, agent, { safetyBrake: result.safetyBrake, overrun: result.overrun, gapIntrusion: result.gapIntrusion,
      plannedSpeed }, operand, reason, braking, room, result.contactRoom);
    if (zipperPace && !outcome.exceeded) events.push({ type: "zipper_pace", agent_id: agent.id });
    if (!motion.legacy) {
      motion.invariants?.step.set(agent.id, { contactRoom: result.contactRoom, plannedSpeed, overrun: result.overrun,
        limit: gatePlans[order].positionLimit });
    }
    const response = startHeld ? recordQueueStartResponse(startPlans[order], agent.id, events) : null;
    const stopState = recordStopState(events, gateAgent, position, speed, motion);
    const handoverKeys = reserveRegions(motion, events, agent, agent.position, position,
      { overrun: result.overrun, contactRoom: result.contactRoom }, braking, result);
    if (!motion.legacy) motion.overrun.settle(agent.id, [outcome.key, ...handoverKeys], speed === 0);
    reserveCrossings(gateAgent, agent.position, position, motion, events);
    recordSectionEntries(events, agent, position);
    const wait = response ? "queue_start_response" : speed === 0 && room !== Infinity ? reason : null;
    if (wait === "yield") recordYieldWait(events, agent, gate);
    const next = { ...agent, position, speed, wait,
      ...(startPlans && { queueStart: queueStartState(motion, agent, response) }),
      ...(motion.stopCompliance && { stopCompliance: stopPlan?.state }),
      ...(motion.redEntryBehavior && { redBehavior: signalPlan?.redState }),
      ...(motion.yellowCommitment && { yellowBehavior: signalPlan?.yellowState ?? null }),
      ...(motion.hasStopControls && { stopState }),
      ...(agent.restoredLocalS !== undefined && { restoredLocalS: position === agent.position ? agent.restoredLocalS : undefined }) };
    return { next, boundaryExit };
  };
}

// Task 7B: the operand the batch named for an overrun (the C++ ContactTerm codes: 1 body, 2 gate, 3 boundary, 4 path, 5 merge queue, 6 merge
// yield, 7 failure). A dynamic gate carries its index in the vehicle's open gates; a path or merge winner carries its region id.
function nativeOperand(result, agent, gate, position, motion) {
  const { winnerCode, winnerIndex, winnerRegion, leader, dynamicGateReason } = result;
  const half = agent.profile.length / 2;
  switch (winnerCode) {
    case 1: return bodyOperand(leader);
    case 2:
      if (winnerIndex >= 0) return gateOperand(motion, agent, agent.position + half, dynamicGateReason, gate.openGates[winnerIndex].movementId);
      return gateOperand(motion, agent, agent.position + half, gate.reason, undefined, gate.source);
    case 3: return { source: "room", reason: "boundary_queue", instance: "route_end" };
    case 4: return { source: "room", reason: "path_conflict", instance: winnerRegion };
    case 5: return { source: "room", reason: "merge_queue", instance: winnerRegion };
    case 6: return { source: "room", reason: "merge_yield", instance: winnerRegion };
    case 7: return { source: "room", reason: "vehicle_failure", instance: agent.id };
    default: throw new Error(`overrun of ${agent.id} names no contact operand (code ${winnerCode})`);
  }
}

function prepareCenteredRuns(agents, motion, events, speedCaps, driverCaps, returning) {
  if (!hasNativeRoadOccupancy(motion.occupied)) return null;
  // A vehicle's sweep can reach a managed lane even before its center enters it.
  const passageLanes = motion.emergencyPassageSettings?.managedLanes;
  const seamLanes = motion.seamFiltering.lanes;
  const waitingAreas = motion.waitingAreas;
  const canBatch = agent => !returning?.has(agent.id) && !motion.cornerFollowers?.has(agent.id) && !agent.laneChange && !agent.laneChangeIntent && !agent.requiredTransfer &&
    !agent.waitingArea && !agent.emergencyLateral && !agent.parking && !agent.transit &&
    agent.vehicleFailure?.refugeBlockage?.reason !== "route_closed" && !agent.roadIncidentIds?.length && !agent.offset_m &&
    !(waitingAreas && agent.route.transitions.some(({ movementId }) =>
      waitingAreas.byEntry.has(movementId) || waitingAreas.byExit.has(movementId))) &&
    !motion.emergencyPassage?.has(agent.id) &&
    !(passageLanes && agent.route.parts.some(({ segment }) => passageLanes.has(segment.location.lane_id))) &&
    !(seamLanes.size && agent.route.parts.some(({ segment }) => seamLanes.has(segment.location.lane_id))) &&
    (!motion.filtering.size || agent.type !== "motorcycle" ||
      !agent.route.parts.some(({ segment }) => motion.filtering.has(segment.location.lane_id)));
  let start = 0, end = 0, take;
  return (order, agent) => {
    if (order >= end) {
      start = order;
      const eligible = canBatch(agent);
      const liveSignalClearance = eligible && needsLiveSignalClearance(agent, motion);
      end = order + 1;
      // Start each run after all earlier vehicles have committed their reservations and outlet transfers.
      // A driver testing signal permission needs that live clearance before preparing its native job.
      if (!liveSignalClearance) {
        while (end < agents.length && canBatch(agents[end]) === eligible &&
            (!eligible || !needsLiveSignalClearance(agents[end], motion))) end++;
      }
      take = eligible ? prepareCenteredBatch(start === 0 && end === agents.length ? agents : agents.slice(start, end),
        motion, events, speedCaps, driverCaps, liveSignalClearance) : null;
    }
    return take?.(order - start, agent);
  };
}

// Task 7B (R22, R23): the contact operands. Every stopping constraint of table 1 offers its distance to contact (a rule line: the line; a body:
// its rear, the standstill gap not subtracted, plus a moving leader's minimum travel). The nearest one is the contact room the kernel's mode 1
// tests, and its (source, reason, instance) names the overrun. The census sources by gate reason (rows 1.7 to 1.33); the same reason may come
// from a second function (signalSetbackGate for signal), and both keys are in OVERRUN_CLASSES. `waiting_area_blocked` and a body in the receiving
// lane (1.29, 1.33) have no line of their own: the body is the route's leader, so its rear is the contact (those rows are 7C, onset by table 4).
const GATE_SOURCE = Object.freeze({
  closure: "closedGate", pedestrian_crossing: "closedGate", turn_restriction: "closedGate", rail_crossing: "closedGate",
  rail_pre_signal: "closedGate", emergency_yield: "closedGate", signal: "closedGate", waiting_area_stop: "closedGate",
  waiting_area_full: "gateAhead", single_lane_control: "gateAhead", single_lane_yield: "singleLaneSetbackGate",
  stop_sign: "requiredStopReason", junction_stop: "requiredStopReason", right_turn_on_red_stop: "requiredStopReason",
  all_way_stop: "requiredStopReason", conflict: "gateAhead", junction_alternation: "unsignalizedGate", yield: "unsignalizedGate",
  downstream_queue: "canReceive",
});
const GATE_WITHOUT_OWN_LINE = new Set(["waiting_area_blocked"]);
/** The gate reasons of census table 2 and the function that offers each as an overrun source (tests check that every pair is an OVERRUN_CLASSES key). */
export const OVERRUN_GATE_SOURCES = Object.freeze({ ...GATE_SOURCE, waiting_area_blocked: "gateAhead" });

function gateOperand(motion, agent, front, reason, gateIndex, namedSource) {
  const transition = agent.route.transitions.find(({ entry }) => entry + TOLERANCE >= front);
  let source = namedSource ?? GATE_SOURCE[reason]; // a gate that names its own function (the setback and yield gates) keeps that source
  if (source === "closedGate" && reason === "closure" && (motion.traffic.incidentClosed?.has(transition?.nextLane) || motion.boxBlocked?.has(transition?.movementId))) source = "incidentGate";
  if (source === undefined) throw new Error(`no overrun class for gate:${reason}`);
  overrunClass(source, reason);
  const lane = transition?.nextLane;
  // C-IN1: the incidents whose regions close the lane (the onset mark is kept by them); C-IN3: `incident` only when one incident alone closes it, so
  // the closure and that body are provably one collision (several incidents on one lane name none: each counts on its own)
  const incidents = source === "incidentGate" ? motion.traffic.incidentClosed?.get(lane) : undefined;
  return { source, reason, instance: gateIndex ?? transition?.movementId ?? lane ?? "gate", lane, ...(incidents?.length && { incidents: [...incidents] }),
    ...(incidents?.length === 1 && { incident: incidents[0] }) };
}

function bodyOperand(leader) {
  const id = leader.id ?? leader.incident_id;
  const reason = leaderWaitReason(leader);
  return { source: "leaderWaitReason", reason, instance: id, other_id: id, ...(reason === "road_incident" && { incident: id, incidents: [id] }) };
}

// Task 7B (census table 4, the trivial exogenous case): an agent on its first tick that cannot stop before its nearest contact is an infeasible
// state (a restore, a flow import or an admission at speed). Its overrun of that operand is exogenous, however many ticks later it happens.
function trackOnset(motion, agent, operand, contactRoom, braking) {
  const episodes = motion.overrun;
  const incidentActive = id => Boolean(motion.onsetNow?.incidents?.has(id)); // C-IN1 (b): the marked incident is still in force
  // review M-1: a marked incident with a room of its own ahead (its lane closure or its body on the route) is judged on that room
  const incidentStoppable = id => {
    const room = incidentOwnRoom(motion, agent, id);
    return room === Infinity ? undefined : canStopBefore(room, agent.speed, braking, motion.dt, 0, TOLERANCE);
  };
  if (!operand) return episodes.follow(agent.id, undefined, false, { stoppable: true, incidentActive, incidentStoppable });
  const key = `${operand.source}:${operand.reason}#${operand.instance}`;
  // U8 (N3, census table 4): an overrun is exogenous only when table 4 names the input and either the agent has no previous tick (a restore, a
  // flow import, an admission, a boundary arrival) or the constraint instance did not exist on the previous tick (a closure interval or an
  // incident closure that begins, an injected body, a receiving slot that drops to 0). Another movement filling the receiving lane and a lane
  // changer cutting in are in no row of table 4: "model". A signal turning red under an existing agent is in no row either.
  // C-IN1 (b): a mark that names road incidents (operand.incidents) is kept by them while one is in force and the agent cannot stop
  const fresh = episodes.isFresh(agent.id);
  const stoppable = canStopBefore(contactRoom, agent.speed, braking, motion.dt, 0, TOLERANCE);
  if ((fresh || newTable4Instance(motion, agent, operand) || extentActivation(motion, agent, operand, braking)) && !stoppable) {
    episodes.markInfeasible(agent.id, key, operand.incidents, motion.tick);
    if (fresh) episodes.markFreshInfeasible(agent.id);
  }
  episodes.follow(agent.id, key, false, { stoppable, incidentActive, incidentStoppable });
}

/** C-IN2a: each road incident in force -> Map(lane id -> [from, until]), its occupied interval on each lane (step start). */
function incidentExtents(road) {
  const extents = new Map();
  for (const [segment, rows] of road.occupied) for (const row of rows) {
    const lane = segment.location.lane_id;
    if (row.incident_id === undefined || lane === undefined) continue;
    (extents.get(row.incident_id) ?? extents.set(row.incident_id, new Map()).get(row.incident_id)).set(lane, [row.from, row.until]);
  }
  return extents;
}

/**
 * C-IN2a: where an incident extent (lane id -> [from, until]) lies on `route` for a body from `rear` to `front`: null when no part of it is ahead,
 * { overlap: true } when it covers the body (C-58, 1b-AA), else the room to its nearest start and that start's lane.
 */
function extentAhead(route, front, rear, extent) {
  let found = null;
  visitRouteSections(route, rear, Infinity, ({ offset, segment }) => {
    const span = extent.get(segment.location.lane_id);
    if (!span || found?.overlap) return;
    const start = offset + span[0], end = offset + span[1];
    if (end <= rear + TOLERANCE) return;
    if (start < front - TOLERANCE) found = { overlap: true };
    else if (!found || start - front < found.room) found = { room: start - front, lane: segment.location.lane_id };
  });
  return found;
}

const sameExtent = (a, b) => a.size === b.size && [...a].every(([lane, [from, until]]) => b.get(lane)?.[0] === from && b.get(lane)?.[1] === until);

/**
 * C-IN2a: an external update that moves or widens an incident already in force (same id), on the lane of its nearest start ahead of the car, is an
 * external activation when it turns the car from able to stop before the old extent into unable to stop before the new one. Both are judged with
 * the same step-start front, speed and this tick's capability. The car's own approach and a leader that moves away change no extent: their
 * classification stays. The C-IN2 conditions hold: a region ahead, no gate in front (its body is the operand), not overlapping the car.
 */
function extentActivation(motion, agent, operand, braking) {
  if (operand.source !== "leaderWaitReason" || operand.reason !== "road_incident") return false;
  const id = operand.incident;
  const before = motion.onsetFacts?.extents?.get(id), now = motion.onsetNow?.extents?.get(id);
  if (!before || !now || !motion.onsetFacts.incidents?.has(id) || motion.contactIncidentIds?.has(id) || sameExtent(before, now)) return false;
  const front = agent.position + agent.profile.length / 2, rear = front - agent.profile.length;
  const next = extentAhead(agent.route, front, rear, now), old = extentAhead(agent.route, front, rear, before);
  if (!next || next.overlap || !old || old.overlap || !before.has(next.lane)) return false;
  const stops = room => canStopBefore(room, agent.speed, braking, motion.dt, 0, TOLERANCE);
  return stops(old.room) && !stops(next.room);
}

/**
 * Review M-1: the room of road incident `id` itself ahead of `agent` (step start): its lane closure on the route (the gate at the entry of a lane it
 * closes) or its occupied interval on the route, whichever is nearer; 0 when it covers the car; Infinity when neither is ahead.
 */
function incidentOwnRoom(motion, agent, id) {
  const front = agent.position + agent.profile.length / 2;
  let room = Infinity;
  for (const transition of agent.route.transitions) {
    if (transition.entry + TOLERANCE < front) continue;
    if (motion.traffic.incidentClosed?.get(transition.nextLane)?.includes(id)) {
      room = Math.max(0, transition.entry - front);
      break;
    }
  }
  const extent = motion.onsetNow?.extents?.get(id);
  const ahead = extent && extentAhead(agent.route, front, front - agent.profile.length, extent);
  if (ahead) room = Math.min(room, ahead.overlap ? 0 : ahead.room);
  return room;
}

const TABLE4_BODY_REASONS = new Set(["road_object", "pedestrian_crossing", "disabled_vehicle", "roadside_stop"]);

/** Census table 4 rows 4.1 to 4.4 and 4.6: the constraint instance of this operand did not exist on the previous tick (`motion.onsetFacts`). Exported for its unit test. */
export function newTable4Instance(motion, agent, operand) {
  const facts = motion.onsetFacts;
  if (!facts) return false;
  const { source, reason, lane, instance, other_id: otherId } = operand;
  // I-3 (C-ON1): a box block (ruling 1b-AH) is an instance by its blocked movement id, new only on its first tick; its exit lane is open, so the lane test cannot see it
  if (reason === "closure" && source === "incidentGate" && motion.boxBlocked?.has(instance)) {
    if (!facts.boxBlocked?.has(instance)) return true;
    if (!motion.traffic.incidentClosed?.has(lane)) return false;
  }
  if (reason === "closure" && (source === "closedGate" || source === "incidentGate")) return lane !== undefined && !facts.closed.has(lane);
  // C-IN2: a road incident region ahead of the car (no gate in front: its lane closure would be the operand) is a new instance on the first tick an
  // external input puts it in force; one a contact of the model made (1b-Y) is not an external input. An overlap of the car is C-58 (1b-AA).
  if (source === "leaderWaitReason" && reason === "road_incident") {
    return otherId !== undefined && facts.incidents !== undefined && !facts.incidents.has(otherId) && !motion.contactIncidentIds?.has(otherId);
  }
  if (source === "leaderWaitReason" && TABLE4_BODY_REASONS.has(reason)) {
    // the instance is the body on a lane: a body that moves onto the lane under a car that was already driving is a new instance of the constraint
    if (otherId === undefined) return false;
    // 1b-AJ: a crosswalk walker is a table 4 instance only if it is a scheduled red-light runner; every other walker is a model onset. I-4 (C-ON1): a runner's onset is
    // judged once, on the first tick it physically constrains this car (step-start state, `motion.runnerOnsets`), not on the tick it binds
    if (motion.walkerBodies?.has(otherId)) return motion.redRunners?.has(otherId) && motion.runnerOnsets?.get(contactPairKey(agent.id, otherId)) === true;
    const before = facts.bodies.get(otherId);
    return !before || [...(motion.onsetNow.bodies.get(otherId) ?? [])].some(lane => !before.has(lane));
  }
  // 4.7 and 4.9: a corridor body that has just been admitted or imported (no previous tick) is an input from outside; a vehicle that was already
  // driving and changes lane into the way (a cut-in) is model-internal, whatever its footprint does to the follower
  if (source === "leaderWaitReason" && reason === "queue") return otherId !== undefined && motion.overrun.isFresh(otherId);
  if (source === "room" && reason === "boundary_queue") return !facts.slotZero.has(agent.id);
  return false;
}

/** The records of a step that the kernel did not clamp: the overrun (one event per episode, R24) or the gap intrusion (a diagnostic). */
function recordCannotStop(motion, events, agent, step, operand, reason, braking, room, contactRoom) {
  const { dt } = motion;
  if (step.safetyBrake) { // mode 0 only: "pre-g27"
    recordSafetyBrake(events, agent, reason, braking, step.plannedSpeed, room, dt);
    return { exceeded: true };
  }
  if (motion.legacy) return { exceeded: false };
  if (step.overrun) {
    if (!operand) throw new Error(`overrun of ${agent.id} without a contact operand`);
    const { source, reason: operandReason, instance, other_id: otherId } = operand;
    const { segment, offset } = routePartAt(agent.route, agent.position);
    const key = `${source}:${operandReason}#${instance}`;
    // Task 7D (review M-3, C-58 state ruling): the overrun of an incident body, or of the closure of a lane that incident alone closes, is that
    // incident's collision: the (vehicle, incident) pair is recorded and its C-58 exposure adds none
    const { incident } = operand;
    if (incident !== undefined && motion.incidentPairs) addIncidentPair(motion.incidentPairs, agent.id, incident);
    const onset = motion.overrun.onsetOf(agent.id, key, incident);
    const markTick = incident === undefined ? undefined : motion.overrun.incidentMarkTick(agent.id, incident); // C-IN3a
    if (otherId !== undefined && overrunClass(source, operandReason).physical) motion.contactCandidates.set(agent.id, { other: otherId, onset }); // 1b-Y: a body that may touch
    // C-IN3, C-IN3a: the closure and the body of one incident under one live incident mark are two events (R24) with one collision counting key
    const event = motion.overrun.observe(agent, key, true, { source, reason: operandReason, onset,
      ...(otherId !== undefined && { other_id: otherId }), ...(markTick !== undefined && { collision_key: `road_incident:${incident}#${markTick}` }), constraint_id: String(instance), ...segment.location,
      s_m: agent.restoredLocalS ?? agent.position - offset, speed_before_mps: agent.speed, capability_mps2: braking,
      contact_room_m: contactRoom });
    if (event) events.push(event);
    if (source === "closedGate" && operandReason === "pedestrian_crossing") { motion.crossingOnsets.set(agent.id, motion.overrun.onsetOf(agent.id, key)); // P-Q4: the movement's vehicle crossed the pedestrian line without being able to stop
      if (!motion.crossingOverruns.has(String(instance))) motion.crossingOverruns.set(String(instance), new Set());
      motion.crossingOverruns.get(String(instance)).add(agent.id);
    }
    return { exceeded: true, key };
  }
  if (step.gapIntrusion) {
    events.push({ type: "gap_intrusion", agent_id: agent.id, agent_type: agent.type, reason, planned_travel_m: step.plannedSpeed * dt, allowed_travel_m: room });
    return { exceeded: true };
  }
  return { exceeded: false };
}

/**
 * Task 7C (U9): reserves the merge regions and path conflicts a step swept. In "off" an overrunning vehicle that crosses a line into a region
 * another vehicle owns takes the reservation (merge_overrun or path_overrun, one event per episode) and the other approach yields under its
 * existing rule; a conflict no overrun caused still throws. Returns the episode keys the handovers hold open. `native` is the C++ batch's own
 * list of handovers, which must equal this one (JS equals C++).
 */
function reserveRegions(motion, events, agent, from, to, step, braking, native) {
  const { mergeGuard, mergeOwners, pathConflicts, pathOwners, legacy } = motion;
  const half = agent.profile.length / 2;
  const mergeOff = legacy ? undefined : { overrun: step.overrun === true, handovers: [], pending: motion.pendingEnters };
  motion.takerStates?.set(agent.id, [from, agent.speed, braking]); // C-ON2: this tick's step-start state and capability
  const pathOff = legacy ? undefined : { overrun: step.overrun === true, handovers: [] };
  mergeGuard?.reserve(mergeOwners, agent, from - half, to + half, from + half, events, mergeOff);
  pathConflicts?.reserve(pathOwners, agent, from, to, pathOff);
  if (legacy) return [];
  if (native) {
    const same = (first, second) => first.length === second.length && [...first].sort().every((id, index) => id === [...second].sort()[index]);
    if (!same(native.mergeHandovers, mergeOff.handovers) || !same(native.pathHandovers, pathOff.handovers)) {
      throw new Error(`JS and C++ disagree on the U9 handover of ${agent.id}: merge ${JSON.stringify(mergeOff.handovers)} against ` +
        `${JSON.stringify(native.mergeHandovers)}, path ${JSON.stringify(pathOff.handovers)} against ${JSON.stringify(native.pathHandovers)}`);
    }
  }
  const keys = [];
  const record = (reason, ids) => {
    for (const id of new Set(ids)) {
      const key = `room:${reason}#${id}`;
      keys.push(key);
      const { segment, offset } = routePartAt(agent.route, agent.position);
      const onset = motion.overrun.onsetOf(agent.id, key) === "exogenous" || motion.overrun.hasExogenousOpen(agent.id, id) ? "exogenous" : "model";
      motion.regionTakers?.set(agent.id, onset);
      const event = motion.overrun.observe(agent, key, true, { source: "room", reason, onset,
        constraint_id: String(id), ...segment.location, s_m: agent.restoredLocalS ?? agent.position - offset, speed_before_mps: agent.speed,
        capability_mps2: braking, contact_room_m: step.contactRoom });
      if (event) events.push(event);
    }
  };
  if (step.overrun) { // a displacement by a better-ranked vehicle that did not overrun is a handover, not an overrun of its own
    record("merge_queue", mergeOff?.handovers ?? []);
    record("path_conflict", pathOff?.handovers ?? []);
  }
  return keys;
}

// R27 (G27 1b, test-only): the state the invariant hook compares before and after one agent's tick. Built only in an "off" world under
// JUNCTION_G27_INVARIANTS=record|throw. `limit` and `openEpisode` are the boundary freeze (Task 7 supplies overrun episodes).
function invariantState(agent, limit = agent.route.length, openEpisode = false) {
  const part = routePartAt(agent.route, agent.position);
  return { speed: agent.speed, position: agent.position, routeId: agent.route.laneIds.join(">"), laneId: part.segment.location.lane_id,
    offsetFrame: part.offset, laneChange: Boolean(agent.laneChange), waitingTransfer: Boolean(agent.waitingArea?.transfer),
    limit, openEpisode, roadIncidentContact: Boolean(agent.roadIncidentIds?.length), physicsHandover: false };
}

function observeInvariant(motion, agent, next, events, eventMark) {
  const invariants = motion.invariants;
  if (!invariants) return;
  // Task 7B: the step's contact room, planned speed and overrun flag (check c) and the position limit it held (the limitFrozen exemption); an
  // agent with an open overrun episode at its limit is the exempt boundary freeze.
  const step = invariants.step.get(agent.id);
  checkLongitudinalInvariant({ agentId: agent.id, tick: motion.tick, before: invariantState(agent), after: invariantState(next,
    step?.limit ?? next.route.length, motion.overrun.hasOpen(agent.id)), dt: motion.dt,
    capability: invariants.capability.get(agent.id), plannedSpeed: step?.plannedSpeed, contactRoom: step?.contactRoom, overrun: step?.overrun,
    eventsForAgent: events.slice(eventMark).filter(event => event.agent_id === agent.id),
    tolerance: TOLERANCE, mode: invariants.mode });
  invariants.capability.delete(agent.id);
  invariants.step.delete(agent.id);
}

function advance(agent, motion, events, requestedCap = Infinity) {
  const { occupied, dt, tick, filtering, mergeGuard, mergeOwners, mergeEntries, zipperClearances,
    roadLimits, occupancyFiltering, emergencyPassageSettings } = motion;
  const { profile, position, speed, route, restoredLocalS } = agent;
  const leaderHeadway = profile.driverHeadwaySeconds ?? motion.leaderHeadwayForSpeed?.(speed) ?? motion.leaderHeadway;
  const half = profile.length / 2;
  const part = filtering.size || emergencyPassageSettings?.curves.size ? routePartAt(route, position) : null;
  const curve = emergencyPassageSettings?.curves.get(part?.segment.location.lane_id)?.extent(profile);
  const waitingExtent = waitingAreaExtent(agent.waitingArea, half);
  const envelope = agent.laneChange?.radius ?? curve?.radius ?? waitingExtent;
  const oldOffset = agent.offset_m ?? 0;
  const passageOrder = motion.emergencyPassage?.get(agent.id);
  const emergencyOffset = (passageOrder || agent.emergencyLateral) &&
    advanceEmergencyOffset(agent, passageOrder, { occupied, dt, ...emergencyPassageSettings });
  const lane = part?.segment.location.lane_id;
  const settings = filtering.get(lane);
  const seamZone = motion.seamFiltering.zones.get(lane);
  const seamOffset = !emergencyOffset && seamZone && agent.type === "motorcycle" && !agent.laneChange ?
    advanceSeamFiltering(agent, seamZone, motion, position - part.offset, actor => filteringStoppingClearance(actor, motion),
      drivingEnvironment(agent, motion, oldOffset, oldOffset).grip,
      motion.traffic.closed.has(lane) || motion.traffic.closed.has(seamZone.seam.segment.location.lane_id)) : null;
  const protectedOffset = emergencyOffset || seamOffset;
  const decision = !emergencyOffset && !seamZone && settings && agent.type === "motorcycle" ? chooseFiltering({
    id: agent.id, type: agent.type, width_m: profile.width, length_m: profile.length,
    speed_mps: speed, cruise_mps: agent.cruise, offset_m: oldOffset, leader_id: agent.leader_id ?? null,
  }, { settings, local_s_m: position - part.offset, occupied, segment: part.segment, dt,
    rearClearance: follower => filteringStoppingClearance(follower, motion),
    frontClearance: () => filteringStoppingClearance(agent, motion, 0) }) : null;
  const nextOffset = protectedOffset?.offset ?? decision?.offset_m ?? 0;
  const clearance = emergencyOffset ? emergencyPassageSettings.lateral_clearance_m : settings?.lateral_clearance_m ?? 0;
  const lateral = protectedOffset?.lateral ?? (settings || motion.seamFiltering.lanes.has(lane) ? {
    segment: part.segment, clearance,
    min: Math.min(oldOffset, nextOffset) - profile.width / 2,
    max: Math.max(oldOffset, nextOffset) + profile.width / 2,
  } : undefined);
  const { grip, sight } = drivingEnvironment(agent, motion, oldOffset, nextOffset, emergencyOffset?.state.curve);
  const braking = capabilityOf(agent, grip, motion.legacy); // U5
  motion.invariants?.capability.set(agent.id, braking); // R27 (a): the capability this tick's floor uses
  const preferredBraking = preferredBrakingOf(profile, comfortTraitAt(agent, motion.legacy, "C-02 planner"), braking, grip); // D15 (C-02); D14: braking is max_decel_mps2 * grip
  const stopPlan = motion.stopCompliance?.(agent, position + half, motion, braking, events);
  const stopApproachLimit = Math.max(speed - braking * dt, stopPlan?.limit ?? Infinity);
  const filterLimit = Math.max(decision?.speed_limit_mps ?? Infinity, speed - braking * dt);
  const lateralSpeedLimit = Math.max(Math.min(laneChangeSpeedLimit(agent.laneChange, position, braking, dt),
    agent.laneChangeIntent?.approachSpeedLimit ?? Infinity), speed - braking * dt);
  const ratio = agent.laneChange?.zone.maxRatio ?? 1;
  const cruise = ratio > 1 ? Math.max(speed - braking * dt, agent.cruise / ratio) : agent.cruise;
  const cautionLimit = Math.max(speed - braking * dt, flashingYellowLimit(agent, position + half, motion, braking));
  const railLimit = Math.max(speed - braking * dt, railApproachSpeed(agent, position + half, motion, braking));
  let incidentLimit = roadIncidentSpeedLimit(roadLimits, route, position - envelope, position + envelope, Math.max(cruise, speed), braking, dt);
  if (agent.laneChange && (roadLimits.size || agent.laneChange.route.has_movement_speed_limits)) {
    const target = laneChangeTargetPosition(agent.laneChange, position);
    incidentLimit = Math.min(incidentLimit, roadIncidentSpeedLimit(roadLimits, agent.laneChange.route, target - envelope, target + envelope,
      Math.max(cruise, speed) * ratio, braking * ratio, dt) / ratio);
  }
  const acceleration = profile.acceleration * (motion.openingFactors?.get(agent.id) ?? 1);
  const freeSpeed = Math.min(cruise, speed + acceleration * grip * dt, filterLimit, lateralSpeedLimit, cautionLimit, railLimit,
    visibilityLimit(sight, speed, braking, dt), stopApproachLimit, yieldApproachLimit(agent, position + half, motion, preferredBraking, braking),
    Math.max(speed - braking * dt, incidentLimit), Math.max(speed - braking * dt, crossingPreviewLimit(agent, motion, preferredBraking)),
    Math.max(speed - braking * dt, motion.mergeYieldCaps?.get(agent.id) ?? Infinity),
    Math.max(speed - braking * dt, Math.min(requestedCap, protectedOffset?.speedLimit ?? passageOrder?.speed_limit_mps ?? Infinity) / ratio));
  const horizon = freeSpeed * dt + freeSpeed ** 2 / (2 * preferredBraking);
  const nearest = leaderHeadway !== null || motion.hasRoadsideStops || !motion.legacy ? {} : null; // "off" always tracks the leader: its rear is a contact
  const followingHorizon = leaderHeadway === null ? horizon : horizon + freeSpeed * (leaderHeadway - dt);
  let spacing = roomAhead(occupied, agent, position + envelope, followingHorizon, lateral, nearest);
  const cornerLeader = motion.cornerFollowers?.has(agent.id) && nearest?.leader ? motion.cornerBodies.get(nearest.leader.id) : undefined;
  // #16 (controller ruling 2026-12-05, logged for veto): a binding planar clearance is a stationary room. The moving-leader credit (the leader's travel, its braking
  // distance) holds only while the gap grows as the leader advances; a turned leader's protrusion slides across the follower's path and does not recede with it (A05
  // hairpin: the clearance fell by exactly the follower's travel each tick while the leader ran at 5-6.5 m/s). So the follower must be able to stop within the planar
  // clearance minus the standstill gap, and the contact operand takes the planar distance with no leader travel. The 1-D following terms are kept, so this only
  // ever tightens the bound.
  let cornerRoom = Infinity;
  if (cornerLeader && !cornerLeader.laneChange && sameRoute(agent, cornerLeader)) { // F2 round 7 (5a): the planar clearance through the bend (cornerClearance); the contact operand takes it as well
    const planar = cornerClearance(agent, position, nearest.raw, cornerLeader);
    if (planar < nearest.raw) {
      const raw = nearest.raw, linear = spacing;
      nearest.raw = planar;
      cornerRoom = Math.max(0, planar - profile.gap);
      spacing = Math.min(spacing, cornerRoom);
      motion.cornerWitness?.({ agent_id: agent.id, leader_id: cornerLeader.id, raw, planar, spacing: linear, bound: spacing });
    }
  }
  const seamGap = protectedOffset ? emergencySeamRoom(occupied, protectedOffset.state, agent, nextOffset, followingHorizon, clearance) : Infinity;
  const protectedGap = Math.min(seamGap, protectedOffset?.boundaryRoom ?? Infinity);
  let targetSpacing = Infinity;
  if (agent.laneChange) {
    const { route: target } = agent.laneChange;
    const targetAgent = { ...agent, route: target };
    const targetPosition = laneChangeTargetPosition(agent.laneChange, position);
    const targetFront = targetPosition + envelope;
    const targetHorizon = horizon * ratio;
    const localRatio = agent.laneChange.zone.ratioAt(position - agent.laneChange.sourceOffset);
    const yellowApproach = { capability: braking * localRatio, front: targetPosition + half, speed: speed * localRatio };
    targetSpacing = Math.min(roomAhead(occupied, targetAgent, targetFront, targetHorizon),
      // Ruling C-R25a (R25): the target path's own frame, its front, speed and capability. C-R25b: the yellow judgement takes the local ratio of the
      // zone at the vehicle's station and the target-path front at its half length (the room terms above keep the zone's maximum ratio and the envelope)
      targetControlRoom(targetAgent, targetFront, targetHorizon, motion, false, yellowApproach),
      pathConflictRoom(motion, targetAgent, targetFront - envelope, targetHorizon)) / ratio;
  }
  const signalPlan = (motion.redEntryBehavior || motion.yellowCommitment) && signalEntryPlan(agent, position + half, motion, grip, lateral);
  let gateAgent = signalPlan?.gateAgent ?? agent;
  if (stopPlan?.control && freeSpeed <= stopPlan.rollSpeed + TOLERANCE) gateAgent = { ...gateAgent, rollingStop: stopPlan };
  const gate = gateAhead(gateAgent, position + half, horizon, motion, false, { capability: braking, front: position + half }); // R25: the real front
  recordRollingStopBlocked(events, gateAgent, gate, freeSpeed, motion);
  flushYellowGo(motion, agent, events); // R25
  const mergeInfo = {}, mergeEntryInfo = {}, pathInfo = {}; // the region that holds the vehicle: the instance of its contact operand (Task 7C)
  const mergeGap = mergeGuard?.roomAhead(mergeOwners, agent, position + half, horizon, mergeInfo) ?? Infinity;
  const mergeEntryGap = mergeGuard?.entryGap(mergeEntries, agent, position + half, horizon, mergeEntryInfo) ?? Infinity;
  const pathGap = pathConflictRoom(motion, agent, position, horizon, pathInfo);
  const parkingGap = agent.parking ? Math.max(0, route.length - half - position) : Infinity;
  const failureStopFront = agent.requiredTransfer ? route.length : agent.vehicleFailure?.stopFront ?? route.length;
  const failureGap = agent.vehicleFailure ? Math.max(0, failureStopFront - half - position) : Infinity;
  const filterGap = decision?.gate_gap_m ?? Infinity;
  const waitingPlan = motion.waitingAreas && waitingAreaPlan(motion.waitingAreas, motion.waitingAreaClaims, agent, motion.traffic.signals, exitLine => {
    const exit = gateAhead(gateAgent, exitLine, 0, motion);
    return !exit.reason && motion.waitingExitHolds?.has(agent.id) ? { gap: 0, reason: "conflict" } : exit; // Task 7C: a close connector's conflict is held from step start
  });
  const waitingGap = waitingPlan?.gap ?? Infinity;
  const externalBoundary = !agent.parking && motion.receivingSlots !== undefined;
  const boundaryGap = externalBoundary && receivingSlotsFor(motion, agent) === 0 ? Math.max(0, route.length - half - position) : Infinity;
  const transferRoom = requiredTransferRoom(agent, position);
  const transitGap = transitStopRoom(agent, position, tick);
  const stationaryRoom = Math.min(gate.gap, parkingGap, filterGap, boundaryGap, mergeGap, mergeEntryGap, targetSpacing, pathGap, transferRoom, failureGap, transitGap, protectedGap,
    waitingGap);
  const room = Math.min(spacing, stationaryRoom);
  const leader = nearest?.leader;
  let reason = leaderWaitReason(leader);
  if (gate.gap <= spacing && gate.reason) reason = gate.reason;
  if (agent.parking && parkingGap <= Math.min(spacing, gate.gap)) reason = "parking_gate";
  if (filterGap !== Infinity && filterGap === room) reason = "filter_merge";
  if (boundaryGap !== Infinity && boundaryGap === room) reason = "boundary_queue";
  if (mergeEntryGap !== Infinity && mergeEntryGap === room) reason = "merge_yield";
  if (mergeGap !== Infinity && mergeGap === room) reason = "merge_queue";
  if (targetSpacing !== Infinity && targetSpacing === room) reason = "lane_change_target";
  if (pathGap !== Infinity && pathGap === room) reason = "path_conflict";
  if (transferRoom !== Infinity && transferRoom === room) reason = "required_lane_change";
  if (failureGap !== Infinity && failureGap === room) reason = "vehicle_failure";
  if (transitGap !== Infinity && transitGap === room) reason = "transit_stop";
  if (protectedGap !== Infinity && protectedGap === room) reason = seamOffset ? "motorcycle_seam_clearance" : "emergency_passage_clearance";
  if (waitingGap !== Infinity && waitingGap === room) reason = waitingPlan.reason;
  const movingLeader = leaderHeadway !== null && nearest?.leader?.braking_mps2 !== undefined && !nearest.leader.roadside_stop ? nearest.leader : null;
  const stoppingRoom = movingLeader ? Math.min(stationaryRoom, cornerRoom) : room; // #16: a binding planar clearance is stationary (cornerRoom)
  const pacedSpeed = mergeGuard?.zipperSpeed?.(zipperClearances, agent, position + half, dt, braking) ?? Infinity;
  const limit = externalBoundary ? Math.max(position, route.length - half) : route.length;
  // Task 7B (R22): in "off" the kernel runs in mode 1 with the nearest contact room of table 1. The operands are offered in this order; the first
  // to reach the minimum names the overrun.
  let contactRoom = Infinity, contactOperand = null;
  const kernelMode = motion.legacy ? 0 : 1;
  if (!motion.legacy) {
    const offer = (value, source, reason, instance, otherId, lane, { incident, incidents } = {}) => {
      if (!(value < contactRoom)) return;
      contactRoom = value;
      contactOperand = { source, reason, instance, ...(otherId !== undefined && { other_id: otherId }), ...(lane !== undefined && { lane }),
        ...(incidents !== undefined && { incidents }), ...(incident !== undefined && { incident }) }; // C-IN1, C-IN3: the road incidents of the operand
    };
    const body = nearest.leader;
    if (body && nearest.raw !== undefined) {
      const travel = movingLeader && cornerRoom === Infinity ? Math.max(0, Number(movingLeader.speed_mps) - movingLeader.braking_mps2 * dt) * dt : 0; // #16: none on a planar room
      const operand = bodyOperand(body);
      offer(Math.max(0, nearest.raw + travel), operand.source, operand.reason, operand.instance, operand.other_id, undefined, operand);
    }
    if (gate.reason && !GATE_WITHOUT_OWN_LINE.has(gate.reason)) {
      const operand = gateOperand(motion, agent, position + half, gate.reason, undefined, gate.source);
      offer(gate.gap, operand.source, operand.reason, operand.instance, undefined, operand.lane, operand);
    }
    offer(parkingGap, "room", "parking_gate", "route_end");
    offer(filterGap, "room", "filter_merge", agent.id);
    offer(boundaryGap, "room", "boundary_queue", "route_end");
    // the order of the C++ batch for the terms it shares: body, gate, boundary, path, merge queue, merge yield (Task 7C: a tie names the same operand)
    offer(pathGap, "room", "path_conflict", pathInfo.id);
    offer(mergeGap, "room", "merge_queue", mergeInfo.target);
    offer(mergeEntryGap, "room", "merge_yield", mergeEntryInfo.target);
    offer(targetSpacing, "room", "lane_change_target", agent.id);
    offer(transferRoom, "room", "required_lane_change", agent.id);
    offer(failureGap, "room", "vehicle_failure", agent.id);
    offer(transitGap, "room", "transit_stop", agent.id);
    offer(protectedGap, "room", seamOffset ? "motorcycle_seam_clearance" : "emergency_passage_clearance", agent.id);
    if (waitingPlan && waitingGap !== Infinity) {
      const own = `waitingPlan:${waitingPlan.reason}` in OVERRUN_CLASSES;
      const operand = own ? { source: "waitingPlan", reason: waitingPlan.reason, instance: agent.id } :
        gateOperand(motion, agent, position + half, waitingPlan.reason, undefined, waitingPlan.gate?.source);
      offer(waitingGap, operand.source, operand.reason, operand.instance);
    }
  }
  const motionStep = advanceLongitudinalVehicle(speed, freeSpeed, room, stoppingRoom, braking, preferredBraking, dt,
    TOLERANCE, pacedSpeed, spacing, movingLeader ? Number(movingLeader.speed_mps) : 0, movingLeader?.braking_mps2 ?? 0,
    movingLeader ? leaderHeadway : 0, position, limit, motion.legacy ? 0 : REST_SNAP_MPS, kernelMode, contactRoom); // rule 1b-M: the rest snap, off under "pre-g27"
  const { boundedSpeed, plannedSpeed } = motionStep;
  if (!motion.legacy) trackOnset(motion, agent, contactOperand, contactRoom, braking);
  const outcome = recordCannotStop(motion, events, agent, motionStep, contactOperand, reason, braking, room, contactRoom);
  if (!outcome.exceeded && pacedSpeed < boundedSpeed - TOLERANCE) events.push({ type: "zipper_pace", agent_id: agent.id });
  if (!motion.legacy) motion.invariants?.step.set(agent.id, { contactRoom, plannedSpeed, overrun: motionStep.overrun, limit });
  // Rule 1b-M: a follower that rolls (not at exact rest) still asks the start response when it would move, using the speed it would have
  // moved at before the roll. A follower the gap holds at exact rest (restHeld) cannot move safely and never asks, whatever its planned
  // speed (rule 1b-U; docs/amit-green-start-response.md): signal_queue's delays chain, each starting when the leader leaves room.
  const wouldMove = asksStartResponse(motionStep, TOLERANCE);
  const response = wouldMove ? recordQueueStartResponse(motion.queueStart?.(agent, motion), agent.id, events) : null;
  const nextSpeed = response ? 0 : motionStep.nextSpeed;
  const nextPosition = response ? motionStep.heldPosition : motionStep.nextPosition;
  const stopState = recordStopState(events, gateAgent, nextPosition, nextSpeed, motion);
  // Retain the swept interval for this tick so approaches cannot claim the same space.
  const sweptExtent = waitingAreaExtent(waitingPlan?.state, waitingExtent);
  if (agent.laneChange) occupyLaneChange(occupied, agent, nextPosition, occupancyFiltering, false, emergencyPassageSettings != null);
  else occupy(occupied, agent, position - sweptExtent, nextPosition + sweptExtent, occupancyFiltering, nextOffset);
  if (protectedOffset) reserveEmergencySeam(occupied, protectedOffset.state, agent, nextPosition, nextOffset);
  const handoverKeys = reserveRegions(motion, events, agent, position, nextPosition, { overrun: motionStep.overrun, contactRoom }, braking);
  if (!motion.legacy) motion.overrun.settle(agent.id, [outcome.key, ...handoverKeys], motionStep.nextSpeed === 0);
  reserveCrossings(gateAgent, position, nextPosition, motion, events);
  recordSectionEntries(events, agent, nextPosition);
  const wait = response ? "queue_start_response" : nextSpeed === 0 && room !== Infinity ? reason : null;
  const transit = agent.transit ? advanceTransitStop(agent, nextPosition, nextSpeed, tick + 1, events) : undefined;
  if (wait === "yield") {
    const source = waitingGap === room && waitingPlan?.gate?.reason === "yield" ? waitingPlan.gate : gate;
    recordYieldWait(events, agent, source);
  }
  if (decision && oldOffset === 0 && nextOffset !== 0) {
    events.push({ type: "filter_start", agent_id: agent.id, target_agent_id: decision.leader_id });
  }
  if (decision?.pass_completed) events.push({ type: "filter_pass", agent_id: agent.id, passed_agent_id: agent.leader_id });
  if (seamOffset && oldOffset === 0 && nextOffset !== 0) events.push({ type: "seam_filter_start", agent_id: agent.id });
  if (seamOffset?.retreat && !agent.seamRetreat) events.push({ type: "seam_filter_retreat", agent_id: agent.id,
    reason: seamOffset.pinched ? "pinched" : "return" });
  if (seamOffset && Math.abs(oldOffset) + profile.width / 2 > settings.width_m / 2 + TOLERANCE &&
      Math.abs(nextOffset) + profile.width / 2 <= settings.width_m / 2 + TOLERANCE) {
    events.push({ type: "seam_filter_clear", agent_id: agent.id });
  }
  if (!emergencyOffset && oldOffset !== 0 && nextOffset === 0) events.push({ type: "filter_end", agent_id: agent.id });
  const waitingArea = waitingPlan ? finishWaitingAreaStep(agent, waitingPlan, nextPosition, nextSpeed, motion.waitingAreaClaims, events) : undefined;
  return finishLaneChange({
    ...agent,
    position: nextPosition,
    speed: nextSpeed,
    wait,
    ...((waitingPlan || agent.waitingArea) && { waitingArea }),
    ...(agent.transit && { transit }),
    ...(motion.hasStopControls && { stopState }),
    ...(motion.queueStart ? { queueStart: queueStartState(motion, agent, response) } : {}),
    ...(motion.redEntryBehavior ? { redBehavior: signalPlan.redState } : {}),
    ...(motion.stopCompliance ? { stopCompliance: stopPlan?.state } : {}),
    ...(motion.yellowCommitment ? { yellowBehavior: signalPlan.yellowState } : {}),
    ...(restoredLocalS !== undefined ? { restoredLocalS: nextPosition === position ? restoredLocalS : undefined } : {}),
    ...(decision ? { offset_m: nextOffset, lateral_velocity_mps: (nextOffset - oldOffset) / dt, leader_id: decision.leader_id } : {}),
    ...(seamOffset && { offset_m: nextOffset, lateral_velocity_mps: (nextOffset - oldOffset) / dt,
      seamFiltering: nextOffset !== 0 ? seamZone : undefined, seamRetreat: nextOffset !== 0 && seamOffset.retreat }),
    ...(emergencyOffset ? { offset_m: nextOffset, lateral_velocity_mps: (nextOffset - oldOffset) / dt,
      emergencyLateral: passageOrder || nextOffset !== 0 || oldOffset !== 0 ? emergencyOffset.state : undefined } :
      agent.emergencyLateral && { emergencyLateral: undefined, ...(!decision && { lateral_velocity_mps: 0 }) }),
  }, tick, events, position);
}

// F2 round 4: the diverge windows of a route (#projectDivergeBodies). For each split on the route (a route lane with two or more successors) and each branch that is not on
// the route: the planar distance from the route's centreline to that branch's centreline, sampled every DIVERGE_SAMPLE_M over the whole route (from its start to its end).
// F2 round 6 (M4): the window used to start at the split less the largest r + h + 3 m, the 3 m an underived allowance for the lateral offset; sampling the whole route
// needs no bound on the offset (the per-body test adds the body's own offset), and the window holds the same distances where the old one did. A pure function of the static
// route and map geometry, memoised on the route object (routes are static and shared).
const DIVERGE_SAMPLE_M = 0.5, DIVERGE_WINDOWS = new WeakMap();
function divergeWindows(route, branches) {
  let windows = DIVERGE_WINDOWS.get(route);
  if (windows) return windows;
  windows = [];
  const own = new Set(route.laneIds);
  for (const [index, transition] of route.transitions.entries()) {
    if (transition.movementId !== undefined) continue; // F2 round 6 (I3): lane-to-lane links only; a split through a movement (a junction box) keeps the movement's own rules
    for (const branch of branches.get(route.laneIds[index]) ?? []) {
      if (own.has(branch.lane)) continue;
      const from = 0, count = Math.floor(route.length / DIVERGE_SAMPLE_M) + 1, distances = new Float64Array(count);
      for (let sample = 0; sample < count; sample++) {
        const [x, y] = poseAt(route, Math.min(route.length, from + sample * DIVERGE_SAMPLE_M), 0).position_m;
        let nearest = Infinity;
        for (const [ax, ay, bx, by] of branch.pieces) {
          const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
          const t = length > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
          nearest = Math.min(nearest, Math.hypot(x - ax - t * dx, y - ay - t * dy));
        }
        distances[sample] = nearest;
      }
      windows.push({ from, until: from + (count - 1) * DIVERGE_SAMPLE_M, distances, halfWidth: branch.halfWidth, segments: branch.segments });
    }
  }
  DIVERGE_WINDOWS.set(route, windows);
  return windows;
}

// Item 4: the distance ahead within which a step-start state [position, speed, capability] cannot stop (canStopBefore false exactly below it), plus its position; undefined
// when it can stop anywhere ahead. canStopBefore(d) is max(0, v - b dt) <= stationarySafeSpeed(d) + tolerance, and stationarySafeSpeed is increasing in d.
function unstoppableReach([position, speed, braking], dt, tolerance) {
  const target = Math.max(0, speed - braking * dt) - tolerance, step = braking * dt;
  if (target <= 0) return undefined;
  return position + Math.max(tolerance, ((target + step) ** 2 - step ** 2) / (2 * braking));
}

function snapshot(agent, includePitch = false, observationTick) {
  const { profile, id, type, tick, route, position, speed, restoredLocalS } = agent;
  let pose;
  if (restoredLocalS === undefined) pose = poseAt(route, position, speed, includePitch);
  else {
    const { segment } = routePartAt(route, position);
    pose = poseAt({ parts: [{ segment, offset: 0, end: segment.length }] }, restoredLocalS, speed, includePitch);
  }
  if (agent.laneChange) pose = laneChangePose(agent, pose);
  pose = waitingAreaPose(agent.waitingArea, position, pose);
  pose = waitingTransferPose(agent.waitingArea, pose);
  const offset = agent.offset_m ?? 0;
  const lateralVelocity = agent.lateral_velocity_mps ?? 0;
  if (offset !== 0 || lateralVelocity !== 0) {
    if (agent.emergencyLateral?.curve && pose.lane_id === agent.emergencyLateral.segment.location.lane_id) {
      agent.emergencyLateral.curve.shift(pose, offset, lateralVelocity);
    } else {
      const left = [-Math.sin(pose.yaw_rad), Math.cos(pose.yaw_rad), 0];
      pose.position_m = pose.position_m.map((component, axis) => component + left[axis] * offset);
      pose.velocity_mps = pose.velocity_mps.map((component, axis) => component + left[axis] * lateralVelocity);
    }
    pose.lateral_offset_m = offset;
  }
  const transit = transitObservation(agent.transit, observationTick);
  const inBoxTransfer = agent.waitingArea?.transfer;
  return {
    id, type, source_track_id: id, valid: true, length_m: profile.length, width_m: profile.width,
    request_tick: agent.originalRequestTick ?? tick, wait_reason: agent.wait, ...pose,
    ...(transit && { transit_stop: transit }),
    ...agent.response,
    ...(agent.requiredTransfer && { required_lane_change_zone_id: agent.requiredTransfer.zone.id }),
    ...(agent.roadIncidentIds?.length && { road_incident_ids: [...agent.roadIncidentIds] }),
    ...(agent.waitingArea && { waiting_area_id: agent.waitingArea.area.id, slot: agent.waitingArea.slot.slot,
      ...(agent.waitingArea.area.channel !== undefined && { waiting_area_channel_id: agent.waitingArea.area.channel }),
      waiting_area_stage: agent.waitingArea.stage }),
    ...(inBoxTransfer && { waiting_area_transfer: { target_channel_id: inBoxTransfer.next.state.area.channel,
      target_slot: inBoxTransfer.next.state.slot.slot } }),
    ...(agent.vehicleFailure && { vehicle_failure: failureObservation(agent.vehicleFailure) }),
    ...(agent.damage && { damage: structuredClone(agent.damage) }),
    ...destinationAssignment(agent),
    ...(profile.height === undefined ? {} : { height_m: profile.height }),
    ...(profile.driverSettings && { driver_profile: { ...profile.driverSettings } }),
    ...(agent.facilityId ? { parking_facility_id: agent.facilityId, parking_leg: agent.parking ? "inbound" : "outbound" } : {}),
  };
}

function recoveryLocation(agent) {
  const { lane_id, movement_id, from_lane_id, to_lane_id, s_m, position_m } = snapshot(agent);
  return { ...(lane_id !== undefined && { lane_id }), ...(movement_id !== undefined && { movement_id }),
    ...(from_lane_id !== undefined && { from_lane_id, to_lane_id }), s_m, position_m };
}

function finishVehicleFailureStop(agent, events, tick, dt, forced = false) {
  let failure = agent.vehicleFailure;
  if (!failure || failure.state === "awaiting_recovery" || failure.state === "awaiting_route") return;
  const stopStatus = classifyFailureStop(agent, tick, dt, forced);
  if (stopStatus === failureStopStatus.moving) {
    if (failure.stoppedSinceTick !== undefined) agent.vehicleFailure = { ...failure, stoppedSinceTick: undefined };
    return;
  }
  if (stopStatus === failureStopStatus.waiting) return;
  if (stopStatus === failureStopStatus.timing) {
    agent.vehicleFailure = { ...failure, stoppedSinceTick: failure.stoppedSinceTick ?? tick };
    return;
  }
  if (stopStatus === failureStopStatus.abandoned) {
    const { refuge_lane_id, stopFront, berthFront, ...pending } = failure;
    failure = { ...pending, unreached_refuge_lane_id: refuge_lane_id, stop_reason: forced ? "road_failure" : "refuge_wait_timeout" };
    agent.requiredTransfer = undefined;
    agent.laneChangeIntent = undefined;
  }
  agent.vehicleFailure = { ...failure, state: "awaiting_recovery", max_speed_mps: 0 };
  events.push({ type: "vehicle_failure_stop", agent_id: agent.id, ...recoveryLocation(agent),
    ...failureObservation(agent.vehicleFailure) });
}

function flowRequest({ id, type, tick, cruise, originalRequestTick, response }) {
  return { id, type, tick, desired_mps: cruise, ...response,
    ...(originalRequestTick === undefined ? {} : { original_request_tick: originalRequestTick }) };
}

function exactFlowRequest(request) {
  return { ...flowRequest(request), start_lane_id: request.start, end_lane_id: request.destination,
    route_lane_ids: [...request.route.laneIds],
    ...(request.destinationGroup ? { destination_group_id: request.destinationGroup.id } : {}),
    ...(request.entryFront === undefined ? {} : { entry_front_s_m: request.entryFront }),
    ...(request.entrySpeed === undefined ? {} : { entry_speed_mps: request.entrySpeed }) };
}

function prepareExactFlowRequest(row, prepared, tick) {
  const { id, tick: requestTick, start_lane_id: start, end_lane_id: end, route_lane_ids: lanes } = row;
  requireValid(requestTick <= tick, `Invalid exact corridor flow request tick: ${id}`);
  const request = prepared.prepareRequest(row, row.original_request_tick);
  const terminal = Array.isArray(lanes) ? lanes.at(-1) : undefined;
  requireValid(Array.isArray(lanes) && lanes.length > 0 && lanes[0] === start &&
    (terminal === end || request.destinationGroup?.lanes.includes(terminal)) &&
    new Set(lanes).size === lanes.length, `Invalid exact corridor flow route: ${id}`);
  if (request.route.laneIds.length === lanes.length && request.route.laneIds.every((lane, index) => lane === lanes[index])) return request;
  for (let index = 1; index < lanes.length; index++) {
    requireValid(prepared.network.allowsRoute([lanes[index - 1], lanes[index]], request.type),
      `Invalid exact corridor flow route edge for ${id}: ${lanes[index - 1]} -> ${lanes[index]}`);
  }
  const route = prepared.buildRoute([...lanes]);
  requireValid(prepared.controls.singleLane?.supportsRoute(route) !== false,
    `Exact corridor route starts or ends inside a joint single-lane control: ${id}`);
  requireValid(route.length >= request.profile.length, `Invalid exact corridor flow route length: ${id}`);
  requireValid(prepared.canClearMergeOutlet(route, request.profile), `Route too short to clear the merge outlet: ${id}`);
  return { ...request, route };
}

function restoreExactFlowAgent(row, request, legacy) {
  const { position, speed_mps: speed, wait_reason: wait, restored_local_s_m: restoredLocalS,
    last_congestion_reroute_tick: lastCongestionReroute } = row;
  const { id, route, profile, cruise } = request;
  requireValid(Number.isFinite(position) && position >= profile.length / 2 - TOLERANCE && position < route.length,
    `Invalid exact corridor flow vehicle position: ${id}`);
  requireValid(Number.isFinite(speed) && speed >= 0 && speed <= cruise && (wait === null || isId(wait)),
    `Invalid exact corridor flow vehicle speed or wait reason: ${id}`);
  if (restoredLocalS !== undefined) {
    const { segment, offset } = routePartAt(route, position);
    requireValid(segment.location.lane_id !== undefined && Number.isFinite(restoredLocalS) && restoredLocalS >= 0 &&
      restoredLocalS < segment.length && offset + restoredLocalS === position,
    `Invalid exact corridor flow restored local position: ${id}`);
  }
  requireValid(lastCongestionReroute === undefined || Number.isSafeInteger(lastCongestionReroute) && lastCongestionReroute >= 0,
    `Invalid exact corridor flow congestion reroute tick: ${id}`);
  const exposed = legacy ? undefined : row.road_incident_ids; // 1b-AD, off only
  requireValid(exposed === undefined || Array.isArray(exposed) && exposed.every(isId), `Invalid exact corridor flow road incident ids: ${id}`);
  return { ...request, position, speed, wait, ...(restoredLocalS === undefined ? {} : { restoredLocalS }),
    ...(lastCongestionReroute === undefined ? {} : { lastCongestionReroute }), ...(exposed?.length ? { roadIncidentIds: [...exposed] } : {}) };
}

function restoreFlowAgent(row, request, prepared) {
  const { lane_id: lane, s_m: localS, speed_mps: speed, wait_reason: wait } = row;
  let { route } = request;
  const onLane = ({ segment }) => segment.location.lane_id === lane;
  let part = route.parts.find(onLane);
  if (!part && isId(lane)) {
    const prefix = prepared.network.findRoute(request.start, lane, request.type);
    const suffix = prefix && prepared.network.findRoute(lane, request.destination, request.type, {
      excludedLanes: new Set(prefix.slice(0, -1)),
    });
    if (suffix) {
      route = prepared.buildRoute([...prefix.slice(0, -1), ...suffix]);
      part = route.parts.find(onLane);
    }
  }
  requireValid(part && Number.isFinite(localS) && localS >= 0 && localS < part.segment.length,
    `Invalid corridor flow vehicle position: ${request.id}`);
  const position = part.offset + localS;
  const half = request.profile.length / 2;
  requireValid(position >= half - TOLERANCE && position + half <= route.length + TOLERANCE &&
    routePartAt(route, position) === part, `Invalid corridor flow vehicle footprint: ${request.id}`);
  requireValid(Number.isFinite(speed) && speed >= 0 && speed <= request.cruise && (wait === null || isId(wait)),
    `Invalid corridor flow vehicle speed or wait reason: ${request.id}`);
  requireValid(prepared.canClearMergeOutlet(route, request.profile), `Route too short to clear the merge outlet: ${request.id}`);
  // Keep the supplied local position until the vehicle moves. Recomputing it from the route offset can round it.
  return { ...request, route, position, speed, wait, restoredLocalS: localS };
}

// Rule C-EX1 (G27 1b Task 7C, "off" only): a vehicle that a window move brings into micro from meso is rebuilt at the meso nominal speed,
// which can leave it unable to stop behind its same-path leader (an artifact of the hand-off, not traffic). `clearance` maps the id of each
// NEWLY imported vehicle to the clear distance from its front to that leader's rear (absent or Infinity: no leader in micro). The room is that
// distance minus the vehicle's own standstill gap (profile.gap, as the planner's stopping room), the leader is taken at rest, and the speed is
// capped at stationarySafeSpeed(room) for this tick's capability braking at local grip with no reaction time, then verified with
// canStopBefore (tau = 0). Vehicles not in the map (existing micro vehicles, ordinary restores and flow imports, R35) are unchanged.
function capWindowImports(agents, clearance, { legacy, dt, weather }, tick) {
  if (clearance === undefined || legacy) return agents;
  requireValid(clearance instanceof Map, "Window import clearances must be a Map");
  const ids = new Set(agents.map(agent => agent.id));
  for (const [id, clear] of clearance) {
    requireValid(ids.has(id) && typeof clear === "number" && !Number.isNaN(clear), `Invalid window import clearance: ${id}`);
  }
  const motion = { weather, surface: new Map(), tick, dt };
  return agents.map(agent => {
    const clear = clearance.get(agent.id);
    if (clear === undefined || clear === Infinity) return agent;
    const room = Math.max(0, clear - agent.profile.gap);
    const braking = capabilityOf(agent, drivingEnvironment(agent, motion, agent.offset_m ?? 0, 0).grip, legacy); // U5
    const speed = Math.min(agent.speed, stationarySafeSpeed(room, braking, dt, TOLERANCE));
    requireValid(canStopBefore(room, speed, braking, dt, 0, TOLERANCE), `Window import cannot stop behind its leader: ${agent.id}`);
    return speed === agent.speed ? agent : { ...agent, speed };
  });
}

// Legacy throws on overlapping vehicle footprints. In "off" (Task 7C, 1b-Y) an overlap of two identifiable corridor vehicles is an exogenous contact: it is
// returned (rear vehicle first) and becomes a road incident. Format, id and range validation stay.
function validateFlowFootprints(agents, { filtering, mergeGuard, pathConflicts, legacy }, linear) {
  const overlaps = new Map();
  const occupied = new Map();
  const mergeOwners = mergeGuard && new Map();
  const pathOwners = pathConflicts && new Map();
  for (const agent of agents) {
    const half = agent.profile.length / 2;
    occupy(occupied, agent, agent.position - half, agent.position + half, filtering);
    mergeGuard?.reserve(mergeOwners, agent, agent.position - half, agent.position + half);
    pathConflicts?.reserve(pathOwners, agent, agent.position, agent.position);
  }
  for (const intervals of occupied.values()) {
    intervals.sort((a, b) => a.from - b.from);
    if (legacy) { // pre-g27: adjacent intervals only, exactly as before
      for (let index = 1; index < intervals.length; index++) {
        const previous = intervals[index - 1], current = intervals[index];
        requireValid(previous.until <= current.from + TOLERANCE, `Overlapping corridor flow vehicle footprints: ${previous.id}, ${current.id}`);
      }
      continue;
    }
    // "off" (M-7): every interval is compared with the farthest reach so far, so a body that overlaps a later one with another body between them is found too
    // F2 round 7 (item 3): `linear`, when given, receives the key of every pair whose intervals overlap on a lane (not only the running-maximum pairs recorded above)
    if (linear) for (let index = 0; index < intervals.length; index++) {
      for (let next = index + 1; next < intervals.length && intervals[next].from + TOLERANCE < intervals[index].until; next++) {
        if (intervals[next].id !== intervals[index].id) linear.add(contactPairKey(intervals[index].id, intervals[next].id));
      }
    }
    let reach = intervals[0];
    for (let index = 1; index < intervals.length; index++) {
      const current = intervals[index];
      if (reach.until > current.from + TOLERANCE) {
        requireValid(isId(reach.id) && isId(current.id), `Overlapping corridor flow vehicle footprints: ${reach.id}, ${current.id}`);
        overlaps.set(contactPairKey(reach.id, current.id), [reach.id, current.id]);
      }
      if (current.until > reach.until) reach = current;
    }
  }
  return [...overlaps.entries()].sort(([a], [b]) => a < b ? -1 : Number(a > b)).map(([, pair]) => pair);
}

// F2 round 7 (item 3 side finding, controller ruling 2026-12-03: a bug): an "off" flow restore refuses two bodies that overlap in the plane where the lane intervals do
// not (`skip`, every pair whose intervals overlap on a lane: validateFlowFootprints keeps those as 1b-Y restore contacts). At a polyline corner a body lies along the span holding its centre, so a turned body's rear swings
// back across the approach: a pair restored with a positive 1-D gap could overlap in the plane, and no step resolved it (the C-CD1 pass rolls a body back only to its
// step start, which already overlapped). The pairs tested are those the C-CD1 contact pass tests (a shared lane or movement, a merge or path region, both on movements:
// pairs on routes that share nothing are kept apart by the lane layout); the overlap reported is the separating-axis penetration depth of the two footprints.
function refusePlanarFlowOverlaps(agents, { mergeGuard, pathConflicts }, skip) {
  const placesOf = agent => new Set([agent.route, ...(agent.laneChange?.route ? [agent.laneChange.route] : [])].flatMap(route => route.parts.flatMap(({ segment: { location } }) =>
    location.lane_id !== undefined ? [`lane:${location.lane_id}`] : location.movement_id !== undefined ? [`movement:${location.movement_id}`] : [])));
  const inRegion = agent => {
    const half = agent.profile.length / 2;
    return mergeGuard?.protectsPlacement(agent, agent.position - half, agent.position + half) === true ||
      pathConflicts?.protectsPlacement(agent, agent.position - half, agent.position + half) === true;
  };
  const onMovement = agent => {
    const half = agent.profile.length / 2;
    return agent.route.parts.some(({ offset, end, segment: { location } }) => location.movement_id !== undefined && offset < agent.position + half && end > agent.position - half);
  };
  const bodies = agents.map(agent => { const pose = snapshot(agent); return { agent, pose, body: footprint(pose), places: placesOf(agent) }; })
    .sort((a, b) => a.agent.id < b.agent.id ? -1 : Number(a.agent.id > b.agent.id));
  const extent = (body, nx, ny) => body.halfLength * Math.abs(nx * body.ux + ny * body.uy) + body.halfWidth * Math.abs(ny * body.ux - nx * body.uy);
  for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
    const first = bodies[i], second = bodies[j];
    if (skip.has(contactPairKey(first.agent.id, second.agent.id))) continue;
    if (!inRegion(first.agent) && !inRegion(second.agent) && ![...first.places].some(place => second.places.has(place)) && !(onMovement(first.agent) && onMovement(second.agent))) continue;
    const a = first.pose, b = second.pose;
    if (a.position_m[2] >= b.position_m[2] + (b.height_m ?? 1.5) || b.position_m[2] >= a.position_m[2] + (a.height_m ?? 1.5) || !footprintsOverlap(first.body, second.body)) continue;
    const dx = second.body.x - first.body.x, dy = second.body.y - first.body.y;
    const depth = Math.min(...[[first.body.ux, first.body.uy], [-first.body.uy, first.body.ux], [second.body.ux, second.body.uy], [-second.body.uy, second.body.ux]]
      .map(([nx, ny]) => extent(first.body, nx, ny) + extent(second.body, nx, ny) - Math.abs(dx * nx + dy * ny)));
    requireValid(false, `Overlapping corridor flow vehicle bodies in the plane: ${first.agent.id}, ${second.agent.id} (overlap ${depth.toFixed(3)} m)`);
  }
}

function trafficAt(scenario, tick, signals, incidentLanes) {
  const traffic = scenario.controls.at(tick, signals);
  if (incidentLanes) for (const lane of incidentLanes.keys()) traffic.closed.add(lane);
  traffic.incidentClosed = incidentLanes ?? null; // Task 7B: 1.7b (an incident lane is a region, SR-2) is told from 1.7a (a scheduled closure, a rule)
  const restrictions = scenario.laneChanges?.restrictions;
  if (restrictions) traffic.laneChangeRestrictions = restrictions.at(tick);
  return traffic;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// G27 1b C-MZ1 rev 5.1 D1: the whole-world fork (spec 4.2 item 1, "Fork coverage by feature class", A16 (2), K9, K12).
//
// `world.fork()` returns an independent CorridorWorld that the same engine steps. It is an explicit state copy (no replay from t = 0, no checkpoint): every private
// field of the world is copied by the rule of FORK_FIELDS, every member of the prepared scenario by the rule of FORK_PREPARED, and every mutable value is copied
// with `forkValue` (identity-preserving across the whole world, so aliasing such as traffic.incidentClosed === road.byLane survives). Immutable objects (routes,
// their segments, the prepared requests, the vehicle profiles) are shared. A value the copy does not know (a function, a class instance, an accessor) refuses the
// fork ("unclassified state") rather than being shared or dropped.
//
// Refusal (the chosen form): `fork()` throws a CorridorForkRefused error, `{ refused: true, classes: [...], reasons: { class: [...] } }`, when the world holds a
// feature class whose gate has not passed (FORK_COVERED), or one the caller does not accept (`covered`, a subset of FORK_COVERED: e.g. the classes gated on
// the caller's backend). `forkCoverage()` returns the same classification without throwing. The classes are derived from the
// prepared scenario and the live state (e.g. physical actors present now). The caller (the tier-2 lookahead) maps a refusal to `merge_arbitration_unknown`.

/** The feature classes of the D1 table, in its order, plus the emergency features the table does not list. */
export const FORK_CLASSES = Object.freeze(["core flow", "merge state", "longitudinal internals", "signals and stop lines", "walkers and crossings",
  "lane changes and lateral filtering", "roadside and transit stops, facilities", "driver response, delayed sensors", "demand, requests, non-external flows",
  "map.movements, route restrictions", "rail", "physical actors", "RNG and order", "emergency response (not in the D1 table)"]);
/** The classes whose coverage gate passes (research/corridor-world-fork.test.mjs: fork-then-step equals step bit for bit for K_max steps, JS backend). */
export const FORK_COVERED = Object.freeze(new Set(["core flow", "merge state", "longitudinal internals", "signals and stop lines",
  "walkers and crossings", "lane changes and lateral filtering", "roadside and transit stops, facilities", "driver response, delayed sensors", "demand, requests, non-external flows",
  "map.movements, route restrictions", "rail", "physical actors", "RNG and order", "emergency response (not in the D1 table)"]));

/**
 * The audit of CorridorWorld's private fields (field -> [class, how the fork copies it]). research/corridor-world-fork.test.mjs checks that this table names
 * exactly the fields the class declares and that fork() assigns every one of them.
 */
export const FORK_FIELDS = Object.freeze({
  scenario: ["(all)", "the prepared scenario, member by member (FORK_PREPARED)"],
  tick: ["core flow", "number"],
  cursor: ["demand, requests, non-external flows", "number (index into the shared prepared.requests)"],
  queues: ["core flow / demand", "deep copy (entrance -> { requests, head }; scheduled requests shared, boundary requests copied)"],
  pending: ["core flow", "deep copy (type -> count)"],
  agents: ["core flow (+ every class with per-agent state: queueStart, stopState, redBehavior, yellowBehavior, ...)", "deep copy, array order kept (processing order)"],
  physicalActors: ["physical actors", "deep copy (settled and moving bodies under physics, physics pedestrians, objects; damage and components)"],
  detached: ["physical actors", "deep copy (detached components by object id)"],
  separatedRiders: ["physical actors", "deep copy (riders separated from their vehicle)"],
  surface: ["physical actors", "deep copy (surface patches)"],
  road: ["physical actors (road and contact incidents)", "deep copy, segment keys shared (incident rows, lane ranges, occupancy)"],
  nativeRoadOccupancy: ["core flow", "fresh scratch index (createNativeRoadOccupancy; reset at every step start by beginRoadOccupancy)"],
  traffic: ["core flow / signals", "deep copy (signals, closed lanes, faults; incidentClosed aliases road.byLane)"],
  detours: ["core flow", "fresh WeakMap (a pure memo of reroute by route; equal values are rebuilt)"],
  boxBlocks: ["physical actors", "deep copy (contacts wholly inside a junction box: the movements they block)"],
  runnerOnsets: ["walkers and crossings", "deep copy"],
  crossingOverruns: ["walkers and crossings", "deep copy"],
  pathHolds: ["merge state", "deep copy (C-PC1 hysteresis memory)"],
  bareStandoffs: ["merge state", "deep copy (C1 supplement: the bare-seam stand-offs in force at the last step, one merge_standoff per episode)"],
  regionOwners: ["merge state", "deep copy"],
  takerHistory: ["merge state", "deep copy"], causeStarts: ["core flow", "deep copy (derived from the overrun tracker's table 4 marks, a core flow class like the tracker)"],
  leaderCauseStarts: ["core flow", "deep copy (table 4 marks, failures and scenario incidents)"], causeEpochs: ["core flow", "deep copy"],
  restoredIds: ["core flow", "deep copy"], restoreBounds: ["core flow", "deep copy"], restoreLeaders: ["core flow", "deep copy"],
  contactIncidents: ["physical actors", "deep copy (the contact adapter records: the dedup keys of open contact incidents)"],
  pendingContactEvents: ["physical actors (one-shot)", "deep copy; listed in the fork's one-shot ledger"],
  onsetFacts: ["core flow (one-shot after reset/restore when null)", "deep copy; null listed in the one-shot ledger"],
  overrun: ["core flow", "overrunEpisodes.fork() (exact copy of every container)"],
  yellowGo: ["signals and stop lines", "deep copy"],
  incidentPairs: ["physical actors", "deep copy"],
  // F2 (fixed): restoreExactFlow used to keep pedestrianVisits, emergency, emergencyJunctionRequests, emergencySignalPriority, driverResponse and driverResponseSamples
  // from the world's previous run; it now takes them from the restored world. fork() copies whatever the world holds, so a fork equals its origin either way.
  emergency: ["emergency response (not in the D1 table)", "deep copy (signals, awareness, readyByDriver)"],
  emergencyJunctionRequests: ["emergency response (not in the D1 table)", "deep copy"],
  emergencySignalPriority: ["emergency response (not in the D1 table)", "deep copy (controller states, overrides, observations)"],
  driverResponse: ["driver response, delayed sensors", "deep copy (states by agent and target, caps, rows)"],
  driverResponseSamples: ["driver response, delayed sensors", "deep copy (the visible targets per observer captured at the last observation, read by the next step)"],
  pedestrianVisits: ["walkers and crossings (boundary pedestrian visits)", "deep copy"],
  onAdmissionBlocked: ["(hook)", "not copied: fork({ onAdmissionBlocked }) or none (hooks never change frames)"],
  onAdmission: ["(hook)", "not copied: fork({ onAdmission }) or none"],
  cornerWitnessHook: ["(test hook)", "not copied: a fork has none (hooks never change frames)"],
  useEnvLegacy: ["(option)", "same value"],
  uncontrolledSeams: ["(test option)", "same value"],
  forkOrigin: ["(fork ledger)", "set on the fork: { tick, classes, one_shots }"],
  arbiterCaps: ["merge state", "not copied (null outside a step: set only within stepWithArbiterCaps)"],
  arbitrationSource: ["merge state", "same value (frozen effective scenario and config)"],
  arbitrationStep: ["merge state", "same value"],
  arbitrationObservation: ["merge state", "same value (deep-frozen)"],
  arbitration: ["merge state", "fork (session.fork(): locks, plans with their controllers' released keys, completed set, ledger, episodes, stand-off trackers)"],
  arbitrationIgnored: ["merge state", "deep copy (diagnostic log)"],
  arbiterMembers: ["merge state", "not copied (null outside a step: set only within stepWithArbiterCaps)"],
  arbitrationRowsRead: ["merge state", "deep copy (the last step's diagnostic, arbitration.rows_read)"],
  controlState: ["signals and stop lines (single-lane sections, Taiwan junctions)", "the run state of the shared compiled controls: exported at the fork on both worlds, copied for the fork; each step loads it and stores it back"],
});

/**
 * The prepared scenario's members (key -> [class, rule]). "static": immutable after prepare (or a pure memo whose result depends only on its arguments), shared.
 * "copy": a mutable value, copied with forkValue. "fork": a stateful module, given its own instance by its fork() method. "refused": only shared while the
 * class it belongs to refuses (the member is null or empty whenever the fork proceeds; asserted). A member not in this table refuses the fork (K9: a new
 * engine feature needs a fork rule and a gate).
 */
export const FORK_PREPARED = Object.freeze({
  legacy: ["core flow", "static"], namespace: ["core flow", "static"], forkStatics: ["core flow", "static (a registry of immutable objects; additions are idempotent)"],
  footprintProjection: ["physical actors", "static (lazy pure memo)"], divergeBranches: ["core flow", "static (diverge lane id -> branch projection segments and planar geometry)"], laneFeeders: ["core flow", "static (lane id -> number of feeding lanes)"], step: ["core flow", "static"], duration: ["core flow", "static"], dt: ["core flow", "static"],
  requests: ["demand, requests, non-external flows", "static (read through the cursor)"],
  controls: ["signals and stop lines", "static (signal plans, closures, faults, fail-safes and rail timelines are pure functions of the tick; the run state of single-lane sections and Taiwan junction alternation is per world: #controlState)"],
  network: ["map.movements, route restrictions", "static (graph and pure route search)"], buildRoute: ["core flow", "static (cached segments)"],
  filtering: ["lane changes and lateral filtering", "static"], turnRestricted: ["map.movements, route restrictions", "static (pure memo by route and type)"],
  reservedIds: ["core flow", "copy"], prepareRequest: ["core flow", "static (pure memo of routes; per-id draws are counter-hash)"],
  boundary: ["core flow", "static (a pure parser)"], laneWidths: ["core flow", "static"], postedLimits: ["core flow", "static"],
  congestionRouting: ["core flow", "static"], canClearMergeOutlet: ["core flow", "static"], mergeClearances: ["merge state", "static"],
  pendingTypes: ["core flow", "static"], adaptiveEntry: ["core flow", "static"], demandEntry: ["core flow", "static"], oracleEntry: ["core flow", "static"],
  endpointAdmission: ["core flow", "static"], signalSetbackFor: ["signals and stop lines", "static (pure memo of a counter-hash draw by id)"],
  leaderHeadway: ["longitudinal internals", "static"], leaderHeadwayForSpeed: ["longitudinal internals", "static"],
  leaderOpening: ["longitudinal internals", "static"], supportsMigration: ["core flow", "static"],
  roadsideStops: ["roadside and transit stops, facilities", "static (fixed stops, cleared by their clear tick against the world tick; registered)"], projectDisabled: ["physical actors", "static (lazy pure memo)"],
  projectObject: ["physical actors", "static (lazy pure memo)"], emergencyPullovers: ["physical actors", "static"],
  emergencyResponse: ["emergency response (not in the D1 table)", "static (the compiled configuration; the state is #emergency)"],
  emergencyPassage: ["emergency response (not in the D1 table)", "fork (emergencyPassage.fork({ register }): the compiled layouts and seams registered as immutable, the instance shared; plan is a pure function)"],
  emergencySignalPlan: ["emergency response (not in the D1 table)", "static (compiled controllers, registered; step(previous, inputs) is pure, the state is #emergencySignalPriority)"], occupancyFiltering: ["lane changes and lateral filtering", "static"],
  seamFiltering: ["lane changes and lateral filtering", "static"], parking: ["roadside and transit stops, facilities", "fork (CorridorParking.fork({ copy, register }): configurations shared, the entering, parked and exiting queues copied)"],
  crossingMovements: ["map.movements, route restrictions", "static"], trackedMovements: ["map.movements, route restrictions", "static"],
  movementClearances: ["map.movements, route restrictions", "static"], weather: ["core flow", "static (a pure memo of the tick)"],
  sensors: ["driver response, delayed sensors", "fork (the suite's fork({ copy }): sensors recompiled from the same configuration, the delayed-delivery buffer and last clock copied)"],
  driverVisibility: ["driver response, delayed sensors", "static (compiled observers and obstacles; a sample is a pure function of the observation)"],
  mergeGuard: ["merge state", "fork"], mergeArbitration: ["merge state", "static (frozen C-MZ1 arbiter config: mode, zones, targets)"], laneChanges: ["lane changes and lateral filtering", "fork (laneChanges.fork({ register }): the compiled zones registered as immutable, the instance shared; its closure memory is pure memos (zone.routes, restrictions.at by tick) and counter-hash streams)"], pathConflicts: ["merge state", "fork"],
  queueStart: ["longitudinal internals", "static (the state lives on agent.queueStart)"],
  redEntryBehavior: ["signals and stop lines", "static (state on agent.redBehavior)"], stopCompliance: ["signals and stop lines", "static"],
  yellowCommitment: ["signals and stop lines", "static (state on agent.yellowBehavior)"], driverProfiles: ["RNG and order", "static (counter-hash draws by id)"],
  driverResponse: ["driver response, delayed sensors", "static (compiled profiles; the state is #driverResponse and #driverResponseSamples)"], waitingAreas: ["roadside and transit stops, facilities", "static (compiled areas, slots and transfers, registered; claims are rebuilt from the agents every step; the state is agent.waitingArea)"],
  walkers: ["walkers and crossings", "fork (the walker world's fork({ copy, register }): its compiled crosswalks shared, every closure container copied)"],
});

/** The refusal of `fork()`: `refused` is true, `classes` the uncovered feature classes present, `reasons` what was found per class. */
export class CorridorForkRefused extends Error {
  constructor(classes, reasons = {}) {
    super(`Corridor fork refused: uncovered feature class(es) ${classes.join(", ")}`);
    this.name = "CorridorForkRefused";
    this.refused = true;
    this.classes = [...classes];
    this.reasons = reasons;
  }
}

/** Registers `value` and every object inside it (arrays, plain objects, maps, sets, functions as leaves) as immutable for the fork. Returns `value`. */
function registerForkStatic(value, statics) {
  if (value === null || (typeof value !== "object" && typeof value !== "function") || statics.has(value)) return value;
  statics.add(value);
  if (typeof value === "function" || ArrayBuffer.isView(value)) return value;
  if (value instanceof Map) for (const [key, entry] of value) { registerForkStatic(key, statics); registerForkStatic(entry, statics); }
  else if (value instanceof Set) for (const entry of value) registerForkStatic(entry, statics);
  else for (const key of Object.keys(value)) registerForkStatic(value[key], statics);
  return value;
}

const forkStaticsReady = new WeakSet();
/** The prepared scenario's immutable objects: its routes (registered by buildRoute), its scheduled requests (lazily, at the first fork) and the profiles. */
function forkStaticsOf(prepared) {
  const statics = prepared.forkStatics;
  if (!forkStaticsReady.has(statics)) {
    for (const request of prepared.requests) registerForkStatic(request, statics);
    for (const profile of profiles.values()) registerForkStatic(profile, statics);
    // the compiled lateral layouts: agents hold references to them (agent.seamFiltering is a seam zone), so they keep their identity in the fork
    for (const key of ["filtering", "occupancyFiltering", "seamFiltering"]) registerForkStatic(prepared[key], statics);
    // the compiled lane-change zones (agent.laneChange, laneChangeIntent and requiredTransfer refer to them); laneChanges.fork only registers them
    prepared.laneChanges?.fork({ register: root => registerForkStatic(root, statics) }); // registration only; it returns the shared instance
    // the compiled facilities: agent.waitingArea refers to its area and slot, agent.transit to the compiled stops (inside the prepared requests)
    registerForkStatic(prepared.roadsideStops, statics);
    registerForkStatic(prepared.waitingAreas, statics);
    // the compiled rail crossings (their obstruction detectors key the world's traffic.railDetectorStreaks, so they keep their identity)
    // the movement permits with their compiled rail crossings (the detectors key traffic.railDetectorStreaks), single-lane sections and junction groups: shared,
    // keeping their identity; the run fields of sections and groups are per world (#controlState)
    for (const permit of prepared.controls.permitted.values()) registerForkStatic(permit, statics);
    // the compiled emergency passage layouts and signal controllers (agent lateral states and controller states refer to them)
    prepared.emergencyPassage?.fork({ register: root => registerForkStatic(root, statics) }); // registration only; it returns the shared instance
    registerForkStatic(prepared.emergencySignalPlan, statics);
    forkStaticsReady.add(statics);
  }
  return statics;
}

/** The run state of the stateful compiled controls (single-lane sections, unsignalized-junction alternation), as data; null when there are none. */
function exportControlState(controls) {
  if (!controls.singleLane && !controls.taiwanJunctions) return null;
  return { singleLane: controls.singleLane?.exportState() ?? null, taiwanJunctions: controls.taiwanJunctions?.exportState() ?? null };
}
function importControlState(controls, state) {
  if (state.singleLane) controls.singleLane.importState(state.singleLane);
  if (state.taiwanJunctions) controls.taiwanJunctions.importState(state.taiwanJunctions);
}

/** The unclassified-state refusal of forkValue. */
const unclassified = (path, what) => new CorridorForkRefused(["unclassified state"], { "unclassified state": [`${what} at ${path}`] });

/**
 * The fork's copy of a mutable value: arrays (holes and extra keys kept), maps and sets (insertion order kept, keys copied by the same rule), typed arrays,
 * and plain objects (key order kept, frozenness kept). Shared: primitives and the registered immutable objects. `memo` keeps every alias an alias.
 * Anything else (a function, a class instance, an accessor or symbol key) refuses: it is state the fork cannot classify.
 */
function forkValue(value, memo, statics, path = "world", describe = false) {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
  if (statics.has(value) && !describe) return value;
  if (memo.has(value)) return memo.get(value);
  if (typeof value === "function") {
    // forkStateForTest only: a compiled function (inside a registered immutable object) is described by its source, so two separately compiled worlds compare
    if (describe && statics.has(value)) return { function: String(value) };
    throw unclassified(path, "a function");
  }
  let copy;
  if (ArrayBuffer.isView(value)) {
    copy = new value.constructor(value);
    memo.set(value, copy);
    return copy;
  }
  const proto = Object.getPrototypeOf(value);
  if (Array.isArray(value)) copy = new Array(value.length);
  else if (value instanceof Map && proto === Map.prototype) copy = new Map();
  else if (value instanceof Set && proto === Set.prototype) copy = new Set();
  else if (proto === Object.prototype || proto === null) copy = Object.create(proto);
  else throw unclassified(path, `an instance of ${proto?.constructor?.name ?? "an unknown class"}`);
  memo.set(value, copy);
  if (copy instanceof Map) for (const [key, entry] of value) copy.set(forkValue(key, memo, statics, `${path}.<key>`, describe), forkValue(entry, memo, statics, `${path}.get(${String(key)})`, describe));
  if (copy instanceof Set) for (const entry of value) copy.add(forkValue(entry, memo, statics, `${path}.<entry>`, describe));
  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === "length") continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key === "symbol" || !("value" in descriptor) || !descriptor.enumerable) throw unclassified(`${path}.${String(key)}`, "a symbol, accessor or hidden key");
    copy[key] = forkValue(descriptor.value, memo, statics, `${path}.${key}`, describe);
  }
  if (Object.isFrozen(value)) Object.freeze(copy);
  return copy;
}

export class CorridorWorld {
  #scenario;
  #tick;
  #cursor;
  #queues;
  #pending;
  #agents;
  #physicalActors;
  #detached;
  #separatedRiders;
  #surface;
  #road;
  #nativeRoadOccupancy;
  #traffic;
  #detours;
  #boxBlocks = new Map(); // ruling 1b-AH (off): incident id -> { vehicle_ids, movement_ids } of a contact with both bodies wholly inside a junction box (C-AH1)
  #runnerOnsets = new Map(); // I-4 (C-ON1, "off"): car|runner pair key -> whether the car could not stop when the runner first physically constrained it (1b-AJ)
  #crossingOverruns = new Map(); // P-Q4: movement id -> the vehicles whose pedestrian_crossing_overrun is recorded while they hold the movement ("off")
  // C1 supplement to 1b-AP amended (2026-12-03, user decision (a)): the bare-seam stand-offs in force at the last step (exit lane and the sorted ids), so a stand-off is
  // recorded once per episode (merge_standoff when it begins)
  #bareStandoffs = new Set();
  #pathHolds = new Map(); // C-PC1 (off): agent id -> the path regions that constrained it at the last step start (the hysteresis memory)
  #regionOwners = { merge: [], path: [] }; // Ruling 1b-AF (I-4): the owners that took a merge or path region by overrunning, durable across the tick-start rebuild
  // C-ON2 ("off"): taker id -> the step-start [position, speed, capability] of each tick since its exogenous takeover (the takeover tick first), while it stays a taker
  #takerHistory = new Map();
  // Item 4 (F2 round 4, "off"); F2 round 6 (I2): the per-pair onset proof runs per constraint, from the tick its cause became active. #causeStarts: agent id -> the tick its
  // own table 4 cause (an exogenous mark or open episode, or an exogenous takeover) became active, while it stays active; #leaderCauseStarts: the same for a cause that
  // activates the constraints of the bodies behind it (its own cause, a vehicle failure, or a scenario road incident on it); #causeEpochs: cause tick -> agent id -> the
  // dominating step-start [position, speed, capability] since that tick (the least position plus the distance it cannot stop within; null once one could stop anywhere ahead)
  #causeStarts = new Map();
  #leaderCauseStarts = new Map();
  #causeEpochs = new Map();
  // Item 4, table 4.8 (restore): the ids a restoreFlow imported (a constraint between two of them was active at the restore), while they stay in the world; and per restored
  // id, the dominating step-start [position, speed, capability] since the restore (the row with the least position plus the distance it cannot stop within; null once a
  // step start could stop anywhere ahead: at rest, or no recorded state)
  #restoredIds = new Set();
  #restoreBounds = new Map();
  // F2 round 6 (I2), table 4.8: per restored id, whether the constraint it imposes was active at the restore: [committed, standing], committed when it could no longer stop
  // before the seam its body has not passed (its passage was committed), standing its position while it has stood there since the restore (null once it moved, or if it was
  // moving). null until the first step after a restore computes it from that step's start (the restored state)
  #restoreLeaders = new Map();
  #contactIncidents = new Map(); // Task 7C (1b-AE): pair key -> { incident_id, vehicle_ids, tick, contact_point_m, lane_ranges } while its road incident is open (the dedup keys)
  #pendingContactEvents = []; // contact events of a restore, published with the first step
  #onsetFacts = null; // Task 7C (U8): the previous tick's closed lanes, body ids and zero-slot agents (null after a reset or restore)
  #overrun = overrunEpisodes(); // Task 7B (R24): the open overrun episodes; empty at reset and after a restore (7C carries them in exact checkpoints)
  #yellowGo = new Map(); // Task 7D (R25, "off"): signal group id -> the "agent|movement" keys that recorded yellow_go in the group's current yellow
  #incidentPairs = new Map(); // Task 7D (1b-AA, M-3, C-58 state ruling): agent id -> the ids of the road incidents whose collision with it is recorded (cleared with the incident)
  #emergency;
  #emergencyJunctionRequests;
  #emergencySignalPriority;
  #driverResponse;
  #driverResponseSamples;
  #pedestrianVisits;
  #onAdmissionBlocked;
  #onAdmission;
  #cornerWitnessHook; // test-only (C-MZ1 containment witness): see the constructor
  #useEnvLegacy;
  #uncontrolledSeams; // test-only (C-MZ1 oracle): see the constructor
  #forkOrigin = null; // G27 1b D1: on a fork, { tick, classes, one_shots } at the fork point (fork()); null on a world that is not a fork
  // G27 1b D1: the run state of the compiled single-lane sections and unsignalized-junction groups, kept by this world while it shares them with a fork
  // (fork() sets it on both worlds; step() loads it before the step and stores it after). null: the compiled objects hold this world's state.
  #controlState = null;
  // C-MZ1 MZ-6 (plan rev 3, 2.2): the arbiter's own cap channel. #arbiterCaps is set only for the duration of one stepWithArbiterCaps call (null otherwise);
  // #arbitrationIgnored logs arbiter caps that reached a body without longitudinal control (spec 5.6 obstacles get no action, so it stays empty on the corpus).
  #arbiterCaps = null;
  #arbitrationIgnored = [];
  // C-MZ1 MZ-6 Stage B (B3, spec 5.7 (4)): the component members of the step (the involved bodies of every region problem), set with #arbiterCaps for one
  // stepWithArbiterCaps call; their sweeps are pre-written and they read only the rows below the boundary (VISIBILITY). #arbitrationRowsRead: the last step's
  // member reads (arbitration.rows_read).
  #arbiterMembers = null;
  #arbitrationRowsRead = [];
  // the live arbitration (switch on): the effective scenario and config it was prepared from, the arbitrated steps since the reset or restore (= tick - its tick,
  // plan R6), the frozen published observation (plan 2.3, S4: the caller holds the live object), and the session (created at the first step; null before)
  #arbitrationSource = null;
  #arbitrationStep = 0;
  #arbitrationObservation = null;
  #arbitration = null;

  /**
   * onAdmission({ tick, agent_id, request_tick, requested_mps, admitted_mps, binding }) reports each successful road
   * admission (G15 Task 8). `binding` names the rule that set the admitted speed below the request: "none", "delayed_zero",
   * "adaptive_queued", the ADMISSION_SPACING_TERMS entry of the spacing minimum, or a later cap ("filter_speed",
   * "flashing_yellow", "road_limit"). The hook only receives copies; it never changes frames.
   * useEnvLegacy (default true): whether a scenario without closed_loop.behaviour_legacy reads the JUNCTION_BEHAVIOUR_LEGACY
   * switch. Record-writing entry points pass false, so the switch cannot alter a record (G27 1b R1).
   * testUncontrolledSeams (TEST-ONLY, default false; research/corridor-merge-oracle.mjs, C-MZ1 MZ-0): a seam that no merge zone covers is only geometry, with no bare-junction
   * arbitration (no 1b-AM/AP/AQ caps, no R-3 predicted sweeps), so the oracle's external speed caps alone decide who passes first. Physics, car-following, contact detection and
   * every other rule are unchanged. No record-writing entry point passes it; when it is false (the default) the step is the unchanged code path.
   */
  // testCornerClearance (C-MZ1 containment witness, test-only): called for every follower whose room the F2 round 7 (5a) planar corner clearance changed this step, with
  // { agent_id, leader_id, raw (the 1-D raw distance), planar (cornerClearance), spacing (the 1-D spacing), bound (the spacing taken: min(spacing, planar - gap)) }. It never
  // changes a frame.
  constructor({ onAdmissionBlocked, onAdmission, useEnvLegacy = true, testUncontrolledSeams = false, testCornerClearance } = {}) {
    this.#onAdmissionBlocked = onAdmissionBlocked;
    this.#onAdmission = onAdmission;
    this.#cornerWitnessHook = testCornerClearance;
    this.#useEnvLegacy = useEnvLegacy !== false;
    this.#uncontrolledSeams = testUncontrolledSeams === true;
  }

  planBoundaryArrival(row) {
    requireValid(this.#scenario?.boundary, "Plan an arrival on a reset synchronous corridor");
    validateBoundaryArrivals([row]);
    indexIds([row], "external arrival");
    const request = this.#prepareExternalRequest(row, this.#tick + 1);
    const transfer = request.requiredTransfer;
    const zones = [];
    for (let stage = transfer; stage; stage = stage.next) zones.push(stage.zone.id);
    return { initial_lane_ids: [...request.route.laneIds], ...(transfer && {
      required_lane_change_zone_id: transfer.zone.id, after_lane_change_lane_ids: [...transfer.route.laneIds],
    }), ...(zones.length > 1 && { required_lane_change_zone_ids: zones }),
    ...(request.missedAtEntry && { missed_exit_end_lane_id: request.missedExitDestination }) };
  }

  #prepareExternalRequest(row, tick) {
    const { reservedIds, prepareRequest, boundary } = this.#scenario;
    requireValid(!reservedIds.has(row.id), `Duplicate external arrival ID: ${row.id}`);
    requireValid(row.tick === undefined || row.tick === tick, `External arrival ${row.id} must use the next tick`);
    return prepareRequest({ ...row, tick }, row.original_request_tick, Boolean(boundary));
  }

  reset(scenario) {
    const arbitrated = arbitratedScenario(scenario, { records: !this.#useEnvLegacy });
    this.#initialize(prepareScenario(arbitrated, { useEnvLegacy: this.#useEnvLegacy }));
    return this.#startArbitration(arbitrated, this.#observe());
  }

  /** C-MZ1 MZ-6: (re)start the live arbitration after a reset or restore; keeps a deep-frozen copy of the published observation. Returns `observation`. */
  #startArbitration(arbitrated, observation) {
    this.#arbitration = null;
    this.#arbitrationSource = arbitrated.config ? deepFreeze({ effective: structuredClone(arbitrated.effective), config: arbitrated.config }) : null;
    this.#arbitrationStep = 0;
    this.#arbitrationObservation = arbitrated.config && this.#nearArbitration(arbitrated.config, observation) ? deepFreeze(structuredClone(observation)) : null;
    return observation;
  }

  #initialize(prepared, tick = 0) {
    this.#scenario = prepared;
    this.#tick = tick;
    this.#cursor = 0;
    this.#queues = new Map();
    this.#pending = Object.fromEntries(prepared.pendingTypes.map(type => [type, 0]));
    this.#agents = [];
    this.#pedestrianVisits = null;
    this.#physicalActors = new Map();
    this.#detached = new Set();
    this.#separatedRiders = new Set();
    this.#surface = new Map();
    this.#road = emptyRoadIncidents();
    this.#nativeRoadOccupancy = createNativeRoadOccupancy();
    this.#overrun = overrunEpisodes();
    this.#yellowGo = new Map();
    this.#incidentPairs = new Map();
    this.#onsetFacts = null;
    this.#contactIncidents = new Map();
    this.#regionOwners = { merge: [], path: [] };
    this.#takerHistory = new Map();
    this.#causeStarts = new Map();
    this.#leaderCauseStarts = new Map();
    this.#causeEpochs = new Map();
    this.#restoredIds = new Set();
    this.#restoreBounds = new Map();
    this.#restoreLeaders = new Map();
    this.#pathHolds = new Map();
    this.#bareStandoffs = new Set();
    this.#crossingOverruns = new Map();
    this.#boxBlocks = new Map();
    this.#runnerOnsets = new Map();
    this.#pendingContactEvents = [];
    this.#traffic = trafficAt(prepared, tick);
    this.#detours = new WeakMap();
    this.#emergency = null;
    this.#emergencyJunctionRequests = new Map();
    this.#emergencySignalPriority = undefined;
    this.#driverResponse = prepared.driverResponse ? { states: new Map(), rows: [] } : null;
    this.#forkOrigin = null; // a reset or restore ends a fork's ledger
    this.#controlState = null; // and compiles its own controls
  }

  checkpointFlow() {
    requireValid(this.#scenario?.supportsMigration, "Corridor scenario does not support flow migration");
    // C-150 (AV P2 D1b): flow migration cannot carry physical actors yet (D2), so refuse rather than drop them.
    requireValid(!this.hasPhysicalActors(), "Corridor flow checkpoint requires no physical actors");
    requireValid(!this.#scenario.congestionRouting, "Congestion routing requires an exact flow checkpoint");
    const active = this.#agents.map(agent => {
      requireValid(!agent.destinationGroup, "Destination groups require an exact flow checkpoint");
      const part = routePartAt(agent.route, agent.position);
      const lane = part.segment.location.lane_id;
      requireValid(lane !== undefined, `Cannot checkpoint a corridor flow vehicle between lanes: ${agent.id}`);
      return { ...flowRequest(agent), lane_id: lane, s_m: agent.restoredLocalS ?? (agent.position - part.offset),
        speed_mps: agent.speed, wait_reason: agent.wait };
    });
    const pending = [];
    for (const { requests, head } of this.#queues.values()) {
      for (let index = head; index < requests.length; index++) {
        const request = requests[index];
        requireValid(!request.destinationGroup, "Destination groups require an exact flow checkpoint");
        pending.push({ ...flowRequest(request), start_lane_id: request.start,
          ...(request.entryFront === undefined ? {} : { entry_front_s_m: request.entryFront }),
          ...(request.entrySpeed === undefined ? {} : { entry_speed_mps: request.entrySpeed }) });
      }
    }
    return { tick: this.#tick, active, pending };
  }

  /**
   * `importClearance` (optional, rule C-EX1): a Map from the id of each vehicle a window move newly brings into micro to the clear distance
   * from its front to its same-path leader's rear. Those speeds are capped so each can stop behind that leader (capWindowImports, "off" only).
   * Without it the restore is exactly as before.
   */
  restoreFlow(scenario, flow, { importClearance } = {}) {
    const arbitrated = arbitratedScenario(scenario, { records: !this.#useEnvLegacy });
    const prepared = prepareScenario(arbitrated, { useEnvLegacy: this.#useEnvLegacy });
    requireValid(prepared.supportsMigration, "Corridor scenario does not support flow migration");
    requireValid(!prepared.congestionRouting, "Congestion routing requires an exact flow checkpoint");
    requireValid(isRecord(flow), "Invalid corridor flow checkpoint");
    const { tick, start_lane_id: start, end_lane_id: end, active, pending } = flow;
    requireValid(Number.isSafeInteger(tick) && tick >= 0 && tick <= prepared.duration, "Invalid corridor flow tick");
    const lanes = new Set(scenario.map.lanes.map(lane => lane.id));
    requireValid(lanes.has(start) && lanes.has(end), "Invalid corridor flow route endpoints");
    const ids = indexIds(active, "active corridor flow");
    for (const id of indexIds(pending, "pending corridor flow")) {
      requireValid(!ids.has(id), `Duplicate corridor flow vehicle ID: ${id}`);
      ids.add(id);
    }
    const prepare = ({ id, type, tick: requestTick, desired_mps: desired, original_request_tick: originalRequestTick,
      entry_front_s_m, entry_speed_mps, destination_group_id, response_role, response_to }, origin) => {
      requireValid(destination_group_id === undefined, "Destination groups require an exact flow checkpoint");
      requireValid(requestTick <= tick, `Future corridor flow arrival tick: ${id}`);
      return prepared.prepareRequest({ id, type, tick: requestTick, desired_mps: desired, start_lane_id: origin, end_lane_id: end,
        entry_front_s_m, entry_speed_mps, response_role, response_to }, originalRequestTick);
    };
    const agents = capWindowImports(active.map(row => restoreFlowAgent(row,
      prepare(row, row.start_lane_id === undefined ? start : row.start_lane_id), prepared)), importClearance, prepared, tick);
    const queue = pending.map(row => prepare(row, row.start_lane_id));
    const linear = new Set(), overlaps = validateFlowFootprints(agents, prepared, linear);
    if (!prepared.legacy) refusePlanarFlowOverlaps(agents, prepared, linear);

    prepared.reservedIds = ids;
    this.#initialize(prepared, tick);
    this.#agents = agents;
    if (!prepared.legacy) {
      this.#restoredIds = new Set(agents.map(agent => agent.id)); // item 4: table 4.8, the restore is a cause for pairs it imported
      this.#restoreLeaders = null; // I2: whether each one's constraint was active at the restore, from the first step's start
    }
    this.#restoreContacts(overlaps, agents, tick);
    for (const request of queue) this.#queueArrival(request);
    return this.#startArbitration(arbitrated, this.#observe());
  }

  checkpointExactFlow() {
    requireValid(this.#scenario?.supportsMigration, "Corridor scenario does not support exact flow checkpoints");
    // C-150 (AV P2 D1b): the exact checkpoint has no physical-actor state either.
    requireValid(!this.hasPhysicalActors(), "Corridor flow checkpoint requires no physical actors");
    const active = this.#agents.map(agent => ({ ...exactFlowRequest(agent), position: agent.position, speed_mps: agent.speed,
      wait_reason: agent.wait,
      ...(agent.lastCongestionReroute === undefined ? {} : { last_congestion_reroute_tick: agent.lastCongestionReroute }),
      ...(agent.restoredLocalS === undefined ? {} : { restored_local_s_m: agent.restoredLocalS }),
      ...(!this.#scenario.legacy && agent.roadIncidentIds?.length ? { road_incident_ids: [...agent.roadIncidentIds] } : {}) })); // 1b-AD, off only: the exposure the vehicle already has
    const pending = [];
    for (const { requests, head } of this.#queues.values()) {
      for (let index = head; index < requests.length; index++) pending.push(exactFlowRequest(requests[index]));
    }
    return { version: 1, tick: this.#tick, active, pending, reserved_ids: [...this.#scenario.reservedIds],
      closed_lane_ids: [...this.#traffic.closed], ...this.#exactState() };
  }

  // Read-only, for tests: each agent's D15 comfort trait (undefined under "pre-g27"). It is never part of the observation (R30).
  driverComfortTraits() {
    return new Map(this.#agents.map(agent => [agent.id, agent.comfortDecelMps2]));
  }

  // Read-only: the same predicate as the C-150 checkpoint guard, so callers deferring a checkpoint cannot disagree with it.
  hasPhysicalActors() {
    return (this.#physicalActors?.size ?? 0) > 0;
  }

  restoreExactFlow(scenario, checkpoint) {
    const arbitrated = arbitratedScenario(scenario, { records: !this.#useEnvLegacy });
    const prepared = prepareScenario(arbitrated, { useEnvLegacy: this.#useEnvLegacy });
    requireValid(prepared.supportsMigration, "Corridor scenario does not support exact flow checkpoints");
    requireValid(isRecord(checkpoint) && checkpoint.version === 1, "Invalid exact corridor flow checkpoint version");
    const { tick, active, pending, reserved_ids: reserved, closed_lane_ids: closed } = checkpoint;
    requireValid(Number.isSafeInteger(tick) && tick >= 0 && tick <= prepared.duration, "Invalid exact corridor flow tick");
    const expectedClosures = [...prepared.controls.at(tick).closed];
    requireValid(Array.isArray(closed) && expectedClosures.length === closed.length &&
      expectedClosures.every((lane, index) => lane === closed[index]), "Invalid exact corridor flow closures at checkpoint tick");
    const ids = indexIds(active, "active exact corridor flow");
    for (const id of indexIds(pending, "pending exact corridor flow")) {
      requireValid(!ids.has(id), `Duplicate exact corridor flow vehicle ID: ${id}`);
      ids.add(id);
    }
    requireValid(Array.isArray(reserved), "Expected exact corridor flow reserved IDs");
    for (const id of reserved) {
      requireValid(isId(id) && !prepared.reservedIds.has(id), `Invalid or duplicate exact corridor flow reserved ID: ${id}`);
      prepared.reservedIds.add(id);
    }
    requireValid([...ids].every(id => prepared.reservedIds.has(id)), "Missing reserved ID for exact corridor flow vehicle");
    requireValid(tick > 0 || reserved.length === 0, "Reserved exact corridor flow vehicle before first tick");

    const restored = new CorridorWorld();
    restored.#initialize(prepared, tick);
    restored.#agents = active.map(row => {
      requireValid(row.last_congestion_reroute_tick === undefined || prepared.congestionRouting && row.last_congestion_reroute_tick <= tick,
        `Invalid exact corridor flow congestion routing state: ${row.id}`);
      return restoreExactFlowAgent(row, prepareExactFlowRequest(row, prepared, tick), prepared.legacy);
    });
    const overlaps = validateFlowFootprints(restored.#agents, prepared);
    restored.#restoreExactState(scenario, checkpoint, prepared); // I-1: the checkpoint's incidents and contacts first; a pair already in contact is not made again
    restored.#restoreContacts(overlaps, restored.#agents, tick);
    let previousEntrance;
    for (const row of pending) {
      const request = prepareExactFlowRequest(row, prepared, tick);
      requireValid(request.start === previousEntrance || !restored.#queues.has(request.start),
        `Split entrance queue in exact corridor flow: ${request.start}`);
      restored.#queueArrival(request);
      previousEntrance = request.start;
    }
    const observation = restored.#observe();
    this.#scenario = restored.#scenario;
    this.#tick = restored.#tick;
    this.#cursor = restored.#cursor;
    this.#queues = restored.#queues;
    this.#pending = restored.#pending;
    this.#agents = restored.#agents;
    this.#physicalActors = restored.#physicalActors;
    this.#detached = restored.#detached;
    this.#separatedRiders = restored.#separatedRiders;
    this.#surface = restored.#surface;
    this.#road = restored.#road;
    this.#nativeRoadOccupancy = restored.#nativeRoadOccupancy;
    this.#overrun = restored.#overrun;
    this.#yellowGo = restored.#yellowGo;
    this.#incidentPairs = restored.#incidentPairs;
    this.#onsetFacts = restored.#onsetFacts;
    this.#contactIncidents = restored.#contactIncidents;
    this.#boxBlocks = restored.#boxBlocks;
    this.#crossingOverruns = restored.#crossingOverruns;
    this.#runnerOnsets = restored.#runnerOnsets;
    this.#regionOwners = restored.#regionOwners;
    this.#takerHistory = restored.#takerHistory;
    this.#causeStarts = restored.#causeStarts;
    this.#leaderCauseStarts = restored.#leaderCauseStarts;
    this.#causeEpochs = restored.#causeEpochs;
    this.#restoredIds = restored.#restoredIds;
    this.#restoreBounds = restored.#restoreBounds;
    this.#restoreLeaders = restored.#restoreLeaders;
    this.#pathHolds = restored.#pathHolds;
    this.#bareStandoffs = restored.#bareStandoffs;
    this.#pendingContactEvents = restored.#pendingContactEvents;
    this.#traffic = restored.#traffic;
    this.#detours = restored.#detours;
    // F2: every per-run field comes from the restored world, so a world restored over a used one equals a fresh restore (these kept the old run's values before)
    this.#pedestrianVisits = restored.#pedestrianVisits;
    this.#emergency = restored.#emergency;
    this.#emergencyJunctionRequests = restored.#emergencyJunctionRequests;
    this.#emergencySignalPriority = restored.#emergencySignalPriority;
    this.#driverResponse = restored.#driverResponse;
    this.#driverResponseSamples = restored.#driverResponseSamples;
    this.#forkOrigin = null;
    this.#controlState = null;
    return this.#startArbitration(arbitrated, observation);
  }

  /**
   * G27 1b C-MZ1 rev 5.1 D1: the feature classes this world holds now, from the prepared scenario and the live state, and which of them the fork does not
   * cover yet. { present: [class], uncovered: [class], reasons: { class: [what was found] } }. A class with any uncovered finding is uncovered.
   */
  forkCoverage({ covered = FORK_COVERED } = {}) {
    requireValid(this.#scenario, "Call reset before classifying the corridor for a fork");
    requireValid(covered instanceof Set && [...covered].every(klass => FORK_COVERED.has(klass)), "Fork coverage accepts only gated classes");
    const s = this.#scenario, agents = this.#agents;
    const present = new Set(), uncovered = new Set(), reasons = {};
    const find = (klass, reason) => {
      present.add(klass);
      (reasons[klass] ??= []).push(reason);
      if (!covered.has(klass)) uncovered.add(klass);
    };
    const anyAgent = test => agents.some(test);
    const queued = [...this.#queues.values()].flatMap(({ requests, head }) => requests.slice(head));
    find("core flow", "vehicles, lanes, closures, boundary queues");
    find("RNG and order", "counter-hash streams (no stream state) and the agent processing order");
    if (s.mergeGuard) find("merge state", "merge zones");
    if (s.pathConflicts) find("merge state", "path conflicts");
    if (this.#regionOwners.merge.length || this.#regionOwners.path.length || this.#takerHistory.size || this.#pathHolds.size || this.#bareStandoffs.size) find("merge state", "region owners, taker history, path holds or bare-seam stand-offs");
    if (s.leaderHeadway !== null || s.leaderHeadwayForSpeed || s.leaderOpening) find("longitudinal internals", "leader-braking following, low-speed headway or opening acceleration");
    if (s.queueStart || anyAgent(agent => agent.queueStart)) find("longitudinal internals", "queue-start response state");
    const signalGroups = Object.keys(this.#traffic?.signals ?? {}).length;
    if (signalGroups || s.redEntryBehavior || s.stopCompliance || s.yellowCommitment || s.controls.hasStopControls || this.#yellowGo.size ||
        anyAgent(agent => agent.stopState || agent.redBehavior || agent.yellowBehavior || agent.redEntry)) find("signals and stop lines", "signals, stop lines or stop controls");
    if (s.controls.singleLane) find("signals and stop lines", "single-lane sections (permission, convoy and readiness state)");
    if (s.controls.taiwanJunctions) find("signals and stop lines", "Taiwan unsignalized junctions (alternation state)");
    if (s.walkers) find("walkers and crossings", "crosswalk walkers");
    if (this.#runnerOnsets.size || this.#crossingOverruns.size || this.#pedestrianVisits?.size) find("walkers and crossings", "runner onsets, crossing overruns or boundary pedestrian visits");
    if (s.laneChanges || s.filtering.size || s.seamFiltering.lanes.size || s.occupancyFiltering.size ||
        anyAgent(agent => agent.laneChange || agent.offset_m || agent.seamFiltering || agent.requiredTransfer || agent.emergencyLateral || agent.laneChangeIntent)) {
      find("lane changes and lateral filtering", "lane-change zones, filtering or a lateral state");
    }
    if (s.roadsideStops.length || s.parking || s.waitingAreas || anyAgent(agent => agent.transit || agent.waitingArea || agent.parking) ||
        queued.some(request => request.transit || request.parking) || s.requests.some(request => request.transit || request.parking)) {
      find("roadside and transit stops, facilities", "roadside stops, transit, parking or waiting areas");
    }
    if (s.driverResponse || s.sensors || s.driverVisibility || this.#driverResponse) find("driver response, delayed sensors", "driver response, range sensors or driver visibility");
    if (s.requests.length || !s.reservedIds || queued.length) find("demand, requests, non-external flows", "scheduled requests or entrance queues");
    if (s.controls.permitted.size || s.trackedMovements.size || s.turnRestricted || s.movementClearances) find("map.movements, route restrictions", "movements or scheduled restrictions");
    if (s.controls.railControl || this.#traffic?.railCrossings) find("rail", "rail crossings");
    if (this.hasPhysicalActors() || this.#detached.size || this.#separatedRiders.size || this.#surface.size || this.#road.rows.size || this.#road.occupied.size ||
        this.#contactIncidents.size || this.#boxBlocks.size || this.#pendingContactEvents.length || this.#incidentPairs.size ||
        anyAgent(agent => agent.vehicleFailure || agent.roadIncidentIds?.length)) {
      find("physical actors", "physical actors, road or contact incidents, surface patches, faults or boundary pedestrians");
    }
    if (s.emergencyResponse || s.emergencyPassage || s.emergencySignalPlan || this.#emergency) find("emergency response (not in the D1 table)", "emergency response");
    const order = klass => FORK_CLASSES.indexOf(klass);
    return { present: [...present].sort((a, b) => order(a) - order(b)), uncovered: [...uncovered].sort((a, b) => order(a) - order(b)), reasons };
  }

  /** On a fork: { tick, classes, one_shots } at its fork point (the one-shot ledger, below); null on a world that is not a fork. */
  forkOrigin() {
    return this.#forkOrigin === null ? null : structuredClone(this.#forkOrigin);
  }

  /**
   * G27 1b C-MZ1 rev 5.1 D1: an independent world that the same engine steps, taken between two steps (the step-start state of the next step). Stepping the
   * fork never changes this world, and stepping this world never changes the fork; fork-then-step equals step bit for bit for every covered class.
   * Throws CorridorForkRefused when the world holds a class whose gate has not passed (or a value the copy cannot classify); it never drops state.
   * The hooks are not inherited (they would report the fork's admissions as this world's): pass `{ onAdmission, onAdmissionBlocked }` to observe the fork.
   *
   * One-shot ledger (A16 (9), D8): `forkOrigin().one_shots` records each one-shot the world holds at the fork point as "pending" (it fires in the fork's next
   * step, exactly once, as it would in this world's) or "consumed" (it fired before the fork point and never fires in the fork). The world-held one-shots:
   * the restore's contact events (pendingContactEvents) and the restore's first-tick onset reset (onsetFacts null after a reset or restore). External harness
   * commands are not world state: the caller passes a step's actions to the fork's step 0 only, so they fire once.
   */
  fork({ onAdmission, onAdmissionBlocked, covered = FORK_COVERED } = {}) {
    requireValid(this.#scenario, "Call reset before forking the corridor");
    const coverage = this.forkCoverage({ covered });
    if (coverage.uncovered.length) throw new CorridorForkRefused(coverage.uncovered, Object.fromEntries(coverage.uncovered.map(klass => [klass, coverage.reasons[klass]])));
    const statics = forkStaticsOf(this.#scenario), memo = new Map();
    const copy = (value, path) => forkValue(value, memo, statics, path);
    const prepared = {};
    for (const key of Object.keys(this.#scenario)) {
      const rule = FORK_PREPARED[key];
      if (!rule) throw new CorridorForkRefused(["unclassified state"], { "unclassified state": [`prepared scenario member ${key} has no fork rule`] });
      const value = this.#scenario[key], how = rule[1];
      if (how === "copy") prepared[key] = copy(value, `scenario.${key}`);
      else if (how.startsWith("fork")) prepared[key] = value === null ? null : value.fork({ copy: part => copy(part, `scenario.${key}`), register: root => registerForkStatic(root, statics) });
      else if (how === "refused") {
        // the class refuses whenever this member is set (forkCoverage), so it is empty here
        requireValid(value === null || value === undefined || (Array.isArray(value) && value.length === 0), `Fork invariant: prepared ${key} is set in a covered world`);
        prepared[key] = value;
      } else prepared[key] = value;
    }
    const world = new CorridorWorld({ onAdmissionBlocked, onAdmission, useEnvLegacy: this.#useEnvLegacy, testUncontrolledSeams: this.#uncontrolledSeams });
    world.#scenario = prepared;
    world.#tick = this.#tick;
    world.#cursor = this.#cursor;
    world.#queues = copy(this.#queues, "queues");
    world.#pending = copy(this.#pending, "pending");
    world.#agents = copy(this.#agents, "agents");
    world.#physicalActors = copy(this.#physicalActors, "physicalActors");
    world.#detached = copy(this.#detached, "detached");
    world.#separatedRiders = copy(this.#separatedRiders, "separatedRiders");
    world.#surface = copy(this.#surface, "surface");
    world.#road = copy(this.#road, "road");
    world.#nativeRoadOccupancy = createNativeRoadOccupancy();
    world.#traffic = copy(this.#traffic, "traffic");
    world.#detours = new WeakMap();
    world.#boxBlocks = copy(this.#boxBlocks, "boxBlocks");
    world.#runnerOnsets = copy(this.#runnerOnsets, "runnerOnsets");
    world.#crossingOverruns = copy(this.#crossingOverruns, "crossingOverruns");
    world.#pathHolds = copy(this.#pathHolds, "pathHolds");
    world.#bareStandoffs = copy(this.#bareStandoffs, "bareStandoffs");
    world.#regionOwners = copy(this.#regionOwners, "regionOwners");
    world.#takerHistory = copy(this.#takerHistory, "takerHistory");
    world.#causeStarts = copy(this.#causeStarts, "causeStarts");
    world.#leaderCauseStarts = copy(this.#leaderCauseStarts, "leaderCauseStarts");
    world.#causeEpochs = copy(this.#causeEpochs, "causeEpochs");
    world.#restoredIds = copy(this.#restoredIds, "restoredIds");
    world.#restoreBounds = copy(this.#restoreBounds, "restoreBounds");
    world.#restoreLeaders = copy(this.#restoreLeaders, "restoreLeaders");
    world.#contactIncidents = copy(this.#contactIncidents, "contactIncidents");
    world.#pendingContactEvents = copy(this.#pendingContactEvents, "pendingContactEvents");
    world.#onsetFacts = copy(this.#onsetFacts, "onsetFacts");
    world.#overrun = this.#overrun.fork();
    world.#yellowGo = copy(this.#yellowGo, "yellowGo");
    world.#incidentPairs = copy(this.#incidentPairs, "incidentPairs");
    world.#emergency = copy(this.#emergency, "emergency");
    world.#emergencyJunctionRequests = copy(this.#emergencyJunctionRequests, "emergencyJunctionRequests");
    world.#emergencySignalPriority = copy(this.#emergencySignalPriority, "emergencySignalPriority");
    world.#driverResponse = copy(this.#driverResponse, "driverResponse");
    world.#driverResponseSamples = copy(this.#driverResponseSamples, "driverResponseSamples");
    world.#pedestrianVisits = copy(this.#pedestrianVisits, "pedestrianVisits");
    world.#onAdmissionBlocked = onAdmissionBlocked;
    world.#onAdmission = onAdmission;
    world.#cornerWitnessHook = undefined; // a test hook: the fork has none
    world.#useEnvLegacy = this.#useEnvLegacy;
    world.#uncontrolledSeams = this.#uncontrolledSeams;
    world.#arbiterCaps = null; // set only within one stepWithArbiterCaps call
    world.#arbitrationSource = this.#arbitrationSource;
    world.#arbitrationStep = this.#arbitrationStep;
    world.#arbitrationObservation = this.#arbitrationObservation;
    world.#arbitration = this.#arbitration?.fork() ?? null;
    world.#arbitrationIgnored = copy(this.#arbitrationIgnored, "arbitrationIgnored");
    world.#arbiterMembers = null; // set only within one stepWithArbiterCaps call
    world.#arbitrationRowsRead = copy(this.#arbitrationRowsRead, "arbitrationRowsRead");
    // the stateful controls are shared: each of the two worlds keeps its own copy of their run state from here on (step() loads it)
    const controlState = this.#controlState ?? exportControlState(this.#scenario.controls);
    this.#controlState = controlState;
    world.#controlState = copy(controlState, "controlState");
    world.#forkOrigin = { tick: this.#tick, classes: coverage.present, one_shots: [
      { kind: "restore_contact_events", status: this.#pendingContactEvents.length ? "pending" : "consumed", count: this.#pendingContactEvents.length },
      { kind: "restore_onset_reset", status: this.#onsetFacts === null && !this.#scenario.legacy ? "pending" : "consumed" },
    ] };
    return world;
  }

  /**
   * Test-only (F2 round 6, I3): the diverge bodies the current state projects (#projectDivergeBodies onto an empty occupancy): [agent id, lane id, from, until, speed].
   */
  divergeProjectionForTest() {
    const occupied = new Map();
    this.#projectDivergeBodies(occupied);
    return [...occupied].flatMap(([segment, rows]) => rows.map(row => [row.id, segment.location.lane_id, row.from, row.until, row.speed_mps]));
  }

  /**
   * Test-only (research/corridor-world-fork.test.mjs): a deep copy of the world's data state, for deep equality between a world and its fork after the same
   * steps. Module closures are not data: the overrun tracker is given as its exact snapshot, the merge and path modules (step-scoped state) are omitted.
   * Immutable objects are copied too (not shared), and a compiled function inside one is given by its source, so a fork and a separately reset world compare.
   */
  /** Test-only (C-MZ1 MZ-6): null without the switch; else { config, coveredSeams (the target lanes whose seams get no bare-junction arbitration) }. */
  arbitrationForTest() {
    const config = this.#scenario?.mergeArbitration ?? null;
    return config && { config, coveredSeams: new Set(config.targets), step: this.#arbitrationStep, session: this.#arbitration?.result() ?? null,
      observation: this.#arbitrationObservation, row: this.#arbitration?.row ?? null, previous: this.#arbitration?.previous ?? null };
  }

  forkStateForTest() {
    const memo = new Map(), statics = forkStaticsOf(this.#scenario), copy = value => forkValue(value, memo, statics, "world", true);
    return { tick: this.#tick, cursor: this.#cursor, queues: copy(this.#queues), pending: copy(this.#pending), agents: copy(this.#agents),
      reservedIds: copy(this.#scenario.reservedIds), physicalActors: copy(this.#physicalActors), detached: copy(this.#detached), separatedRiders: copy(this.#separatedRiders),
      surface: copy(this.#surface), road: copy(this.#road), traffic: copy(this.#traffic), boxBlocks: copy(this.#boxBlocks), runnerOnsets: copy(this.#runnerOnsets),
      crossingOverruns: copy(this.#crossingOverruns), pathHolds: copy(this.#pathHolds), bareStandoffs: copy(this.#bareStandoffs), regionOwners: copy(this.#regionOwners), takerHistory: copy(this.#takerHistory), causeStarts: copy(this.#causeStarts), leaderCauseStarts: copy(this.#leaderCauseStarts), causeEpochs: copy(this.#causeEpochs), restoredIds: copy(this.#restoredIds), restoreBounds: copy(this.#restoreBounds), restoreLeaders: copy(this.#restoreLeaders),
      contactIncidents: copy(this.#contactIncidents), pendingContactEvents: copy(this.#pendingContactEvents), onsetFacts: copy(this.#onsetFacts),
      overrun: this.#overrun.snapshot({ has: () => true }), yellowGo: copy(this.#yellowGo), incidentPairs: copy(this.#incidentPairs), emergency: copy(this.#emergency),
      emergencyJunctionRequests: copy(this.#emergencyJunctionRequests), emergencySignalPriority: copy(this.#emergencySignalPriority),
      driverResponse: copy(this.#driverResponse), driverResponseSamples: copy(this.#driverResponseSamples), pedestrianVisits: copy(this.#pedestrianVisits),
      parking: this.#scenario.parking?.forkState(copy) ?? null, sensors: this.#scenario.sensors?.forkState(copy) ?? null,
      controls: copy(this.#controlState ?? exportControlState(this.#scenario.controls)) };
  }

  /**
   * Ruling 1b-Y (1b-AB, 1b-AC, 1b-AE): resolves the tick's contacts between corridor vehicles. The follower stops at the leader's rear; each new pair
   * (a pair with an open incident is not rebuilt) becomes one road incident (obstruction, closed, one range per occupied lane), applied once, in the
   * stable key order, through prepareRoadIncidents; the adapter record keeps the incident id with both vehicle ids.
   */
  /**
   * Item 4 (F2 round 4); F2 round 6 (I2): the per-pair onset of a new contact, per constraint. Exogenous only with a proof that a table 4 cause activated the constraint
   * between the two bodies at some tick and the follower could not stop before this pair's contact boundary at any step start from that tick (contactOnset on the
   * dominating state of #causeEpochs). The cause tick is the constraint's own:
   *  - a cause of the follower (`cause`: an exogenous mark or open episode of the follower, or an exogenous takeover): the tick it became active (#causeStarts);
   *  - a cause of the leader (`otherId`: its own table 4 cause, a vehicle failure or a scenario road incident on it): the tick it became active (#leaderCauseStarts);
   *  - table 4.8, the restore: both bodies were imported by the restore and the constraint was active at the restore (the leader's passage was committed, or it stood
   *    where it is now from the restore on: #restoreLeaders, `otherPosition` its position at the contact); the follower's step starts since the restore (#restoreBounds).
   * Otherwise model.
   */
  #pairOnset(cause, followerId, otherId, boundary, otherPosition) {
    const { dt } = this.#scenario;
    const unable = state => Boolean(state) && contactOnset("exogenous", [state], boundary, dt, TOLERANCE) === "exogenous";
    const since = at => at === undefined ? undefined : this.#causeEpochs.get(at)?.get(followerId);
    if (cause === "exogenous" && unable(since(this.#causeStarts.get(followerId)))) return "exogenous";
    if (unable(since(this.#leaderCauseStarts.get(otherId)))) return "exogenous";
    const leader = this.#restoreLeaders?.get(otherId);
    const active = leader !== undefined && (leader[0] || leader[1] !== null && Math.abs(otherPosition - leader[1]) <= TOLERANCE);
    return this.#restoredIds.has(followerId) && this.#restoredIds.has(otherId) && active && unable(this.#restoreBounds.get(followerId)) ? "exogenous" : "model";
  }

  #applyContacts(active, applied, events, candidates, tick, takers, before, walkerBodies, crossingOnsets, displaced) {
    let contacts = [], agents = active;
    const onsets = new Map();
    if (candidates.size) {
      ({ contacts, agents } = resolveContacts(active, new Map([...candidates].map(([follower, { other }]) => [follower, other])), TOLERANCE));
      // item 4: the per-pair onset proof (contactOnset), the boundary being the follower's resolved position (it stops at the leader's rear)
      for (const row of contacts) onsets.set(row.key, this.#pairOnset(candidates.get(row.follower)?.onset, row.follower, row.leader,
        agents.find(agent => agent.id === row.follower)?.position ?? Infinity, agents.find(agent => agent.id === row.leader)?.position));
    }
    // I-5, C-CD1 ("off"): contacts between corridor bodies that the overrun operands do not cover. Every unordered pair of bodies (lane changers included, M6) that can meet is tested
    // on the same end-of-step snapshot, before any I-5 correction, with the footprint audit's planar and height conditions. A pair can meet when one body is a taker (a current
    // overrunning owner, this tick's region taker, or a displaced taker whose takeover history is kept) or lies inside a merge or path region of its route, or (F2) when their
    // routes share a lane or movement. The actual overlaps are collected first (one per pair key), then resolved. The pair's follower is its taker (a current taker before a
    // displaced one, then the first in id order); it stops at the last position of its step where the bodies do not overlap (its start if they already overlapped), against
    // the other body's end pose; a body that follows in several pairs keeps the nearest of those positions.
    // F2 round 7 (5b', controller ruling, supersedes "the body that moved further this step, then the lower id") for a pair with no taker:
    //  1. a same-route pair (sameRoute of 5a, either way round; neither changing lanes): the follower is the body behind in route order (two bodies on one lane: the lower
    //     position on the shared place nearest to both, routeOrder);
    //  2. otherwise, when exactly one body's end pose overlaps the other's step-start pose, that body's own motion this step made the overlap: it is the follower (this is
    //     what keeps a stationary body that a turning body's swung rear reaches, as at a bare seam, from being named: R-4/U3, U2, table 4.8);
    //  3. otherwise the follower is the body whose mean step velocity (its planar displacement over the step / dt) has the larger closing component along the contact
    //     normal toward the other (the separating axis of least penetration of the two end footprints, closingOrder).
    // A tie (equal route positions, or equal closing components within TOLERANCE) rolls back both bodies, each against the other's end pose; the contact names the lower id.
    // F2: without the shared-route pairs, two bodies converging at a seam no region covers (a bare seam, or one left uncontrolled) overlapped with no contact, and an exact
    // restore then found the overlap on the shared lane and opened it as its own exogenous contact (`source: "restore"`), so the checkpoint was no round-trip fixed point.
    // Pairs on routes that share nothing are kept apart by the lane layout; they stay outside this test (all pairs would turn a scene's lane-spacing artefact into contacts).
    const byId = new Map(agents.map(agent => [agent.id, agent]));
    const posesTouch = (a, b, bodyA, bodyB) => !(a.position_m[2] >= b.position_m[2] + (b.height_m ?? 1.5) || b.position_m[2] >= a.position_m[2] + (a.height_m ?? 1.5)) &&
      footprintsOverlap(bodyA, bodyB);
    const touching = (first, second) => {
      const a = snapshot(first), b = snapshot(second);
      return posesTouch(a, b, footprint(a), footprint(b));
    };
    // F2 round 6 (I6): each body's end-of-step pose and footprint once per contact pass (the pair test used to rebuild both for every pair), and a broad phase: the bodies
    // sorted by the low x of their bounding circle (footprint.radius, the circle footprintsOverlap rejects outside of), swept so that only pairs whose x ranges overlap
    // reach the pair filter and the exact test. The pairs are then visited in the old order (ids sorted, first < second), so the contacts and stops are unchanged
    const ends = new Map(), endOf = agent => {
      if (!ends.has(agent.id)) { const pose = snapshot(agent); ends.set(agent.id, { pose, body: footprint(pose) }); }
      return ends.get(agent.id);
    };
    const { mergeGuard, pathConflicts } = this.#scenario;
    const inRegion = agent => {
      const half = agent.profile.length / 2;
      return mergeGuard?.protectsPlacement(agent, agent.position - half, agent.position + half) === true ||
        pathConflicts?.protectsPlacement(agent, agent.position - half, agent.position + half) === true;
    };
    // F2 round 6 (M6): a lane-changing body's places are those of both its routes (the source and the target); it is tested like any other body (its pose is the lane
    // change pose)
    const places = new Map(), placesOf = agent => {
      if (!places.has(agent.id)) places.set(agent.id, new Set([agent.route, ...(agent.laneChange?.route ? [agent.laneChange.route] : [])].flatMap(route =>
        route.parts.flatMap(({ segment: { location } }) =>
          location.lane_id !== undefined ? [`lane:${location.lane_id}`] : location.movement_id !== undefined ? [`movement:${location.movement_id}`] : []))));
      return places.get(agent.id);
    };
    // F2 round 6 (M6): two bodies that both lie on a movement (inside junction boxes) can meet whether or not a conflict is declared between their movements (crossing
    // paths the map does not declare)
    const onMovement = agent => {
      const half = agent.profile.length / 2;
      return agent.route.parts.some(({ offset, end, segment: { location } }) => location.movement_id !== undefined && offset < agent.position + half && end > agent.position - half);
    };
    const shareRoute = (a, b) => { const mine = placesOf(a); for (const place of placesOf(b)) if (mine.has(place)) return true; return false; };
    const ids = [...byId.keys()].sort(), overlaps = [];
    const sweep = ids.map((id, index) => { const { body } = endOf(byId.get(id)); return { index, low: body.x - body.radius, high: body.x + body.radius }; })
      .sort((a, b) => a.low - b.low || a.index - b.index);
    const pairs = [];
    for (let at = 0; at < sweep.length; at++) for (let next = at + 1; next < sweep.length && sweep[next].low <= sweep[at].high; next++)
      pairs.push(sweep[at].index < sweep[next].index ? [sweep[at].index, sweep[next].index] : [sweep[next].index, sweep[at].index]);
    pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const [first, second] of pairs) {
      const a = byId.get(ids[first]), b = byId.get(ids[second]);
      if (!takers?.has(a.id) && !takers?.has(b.id) && !inRegion(a) && !inRegion(b) && !shareRoute(a, b) && !(onMovement(a) && onMovement(b))) continue;
      const endA = endOf(a), endB = endOf(b);
      if (posesTouch(endA.pose, endB.pose, endA.body, endB.body)) overlaps.push([a, b]);
    }
    const stops = new Map(), mutual = new Set();
    // F2 round 7 (5b): the place keys of a body's route with the route distance at which each starts (the first time the route enters it)
    const starts = agent => {
      const result = new Map();
      for (const { offset, end, segment: { location } } of agent.route.parts) {
        const place = location.lane_id !== undefined ? `lane:${location.lane_id}` : location.movement_id !== undefined ? `movement:${location.movement_id}` : undefined;
        if (place !== undefined && !result.has(place)) result.set(place, [offset, end - offset]);
      }
      return result;
    };
    const routeOrder = (a, b) => { // [behind, ahead], or null on a tie
      const mine = starts(a), theirs = starts(b);
      let best = null;
      for (const place of [...mine.keys()].filter(place => theirs.has(place)).sort()) {
        const [startA, length] = mine.get(place), [startB] = theirs.get(place);
        const sa = a.position - startA, sb = b.position - startB;
        const outside = s => Math.max(0, -s, s - length);
        const score = outside(sa) + outside(sb);
        if (!best || score < best.score) best = { score, sa, sb };
      }
      if (Math.abs(best.sa - best.sb) <= TOLERANCE) return null;
      return best.sa < best.sb ? [a, b] : [b, a];
    };
    const closingOrder = (a, b) => { // [follower, other] by the closing component along the contact normal, or null on a tie
      const { body: bodyA } = endOf(a), { body: bodyB } = endOf(b);
      const dx = bodyB.x - bodyA.x, dy = bodyB.y - bodyA.y;
      const extent = (body, nx, ny) => body.halfLength * Math.abs(nx * body.ux + ny * body.uy) + body.halfWidth * Math.abs(ny * body.ux - nx * body.uy);
      let normal = null;
      for (const [nx, ny] of [[bodyA.ux, bodyA.uy], [-bodyA.uy, bodyA.ux], [bodyB.ux, bodyB.uy], [-bodyB.uy, bodyB.ux]]) {
        const depth = extent(bodyA, nx, ny) + extent(bodyB, nx, ny) - Math.abs(dx * nx + dy * ny);
        if (!normal || depth < normal.depth) normal = { depth, nx: dx * nx + dy * ny < 0 ? -nx : nx, ny: dx * nx + dy * ny < 0 ? -ny : ny };
      }
      const dt = this.#scenario.dt;
      const velocity = agent => {
        const start = before.get(agent.id), [x, y] = endOf(agent).pose.position_m;
        if (!start) return [0, 0];
        const [x0, y0] = snapshot(start).position_m;
        return [(x - x0) / dt, (y - y0) / dt];
      };
      const [vax, vay] = velocity(a), [vbx, vby] = velocity(b);
      const closingA = vax * normal.nx + vay * normal.ny, closingB = -(vbx * normal.nx + vby * normal.ny);
      if (Math.abs(closingA - closingB) <= TOLERANCE) return null;
      return closingA > closingB ? [a, b] : [b, a];
    };
    const stopAgainst = (follower, other) => {
      const start = before.get(follower.id)?.position ?? follower.position;
      const overlapAt = position => touching({ ...follower, position }, other);
      let low = start, high = follower.position;
      if (overlapAt(low)) high = low;
      else for (let iteration = 0; iteration < 40; iteration++) {
        const middle = (low + high) / 2;
        if (overlapAt(middle)) high = middle;
        else low = middle;
      }
      stops.set(follower.id, Math.min(stops.get(follower.id) ?? Infinity, low));
      return low;
    };
    for (const [a, b] of overlaps) {
      const rank = agent => !takers?.has(agent.id) ? 2 : displaced?.has(agent.id) ? 1 : 0; // a current taker, then a displaced one, then none
      let order;
      if (rank(a) !== rank(b)) order = rank(a) < rank(b) ? [a, b] : [b, a];
      else if (rank(a) < 2) order = [a, b];
      else if (!a.laneChange && !b.laneChange && (sameRoute(a, b) || sameRoute(b, a))) order = sameRoute(a, b) && sameRoute(b, a) ? routeOrder(a, b) : sameRoute(a, b) ? [a, b] : [b, a];
      else {
        const startOf = agent => before.get(agent.id) ?? agent;
        const aMade = touching(a, startOf(b)), bMade = touching(startOf(a), b);
        order = aMade && !bMade ? [a, b] : bMade && !aMade ? [b, a] : closingOrder(a, b);
      }
      const tie = order === null;
      const [follower, other] = order ?? [a, b]; // a tie: both roll back; the contact names the lower id (a: the pairs are in id order)
      const key = contactPairKey(follower.id, other.id);
      const low = stopAgainst(follower, other);
      if (tie) {
        stopAgainst(other, follower);
        mutual.add(key);
      }
      if (!contacts.some(row => row.key === key)) contacts.push({ follower: follower.id, leader: other.id, key });
      // Item 4 (F2 round 4): one per-pair proof for every follower, takers included (C-ON2's takeover inheritance is this proof): exogenous only if a table 4 cause activated
      // the constraint (the takeover's onset, else the candidate's) and the follower could not stop before this contact boundary (its position at the touch) at any step start
      // from the cause tick to now (discrete canStopBefore, that tick's capability, tau = 0); otherwise model
      const cause = takers?.get(follower.id) === "exogenous" || candidates.get(follower.id)?.onset === "exogenous" ? "exogenous" : "model";
      onsets.set(key, this.#pairOnset(cause, follower.id, other.id, low, other.position));
    }
    for (const [id, position] of stops) byId.set(id, { ...byId.get(id), position, speed: 0 });
    // 1b-AK: a vehicle whose body meets a walker's body (both swept through the tick, synchronized) stops with no overlap; the person's id replaces a leader vehicle's
    const personRanges = new Map(), contactPoints = new Map(), personPoses = new Map();
    for (const [personId, { actor, previous }] of [...(walkerBodies ?? [])].sort(([a], [b]) => a < b ? -1 : Number(a > b))) {
      let stopAt = 1; // review P M-a: once a contact stops this walker at a fraction of its step, the cars judged after it see it stopped there
      for (const carId of [...byId.keys()].sort()) {
        const car = byId.get(carId), start = before.get(carId);
        if (!car || !start || car.laneChange || start.position === car.position && car.speed === 0 && start.speed === 0 && !candidates.has(carId)) continue;
        const key = contactPairKey(carId, personId);
        const steps = 10;
        const walkerAt = fraction => {
          const from = previous?.position_m ?? actor.position_m, reached = Math.min(fraction, stopAt);
          return { ...actor, position_m: from.map((value, axis) => value + (actor.position_m[axis] - value) * reached) };
        };
        const overlapAt = (position, fraction) => {
          const a = snapshot({ ...car, position }), b = walkerAt(fraction);
          return Math.abs(a.position_m[2] - b.position_m[2]) < 1.5 && footprintsOverlap(footprint(a), footprint(b));
        };
        const positionAt = fraction => start.position + (car.position - start.position) * fraction;
        let hit = -1;
        for (let index = 0; index <= steps; index++) if (overlapAt(positionAt(index / steps), index / steps)) { hit = index; break; }
        if (hit < 0) continue;
        const clear = position => { for (let index = 0; index <= steps; index++) if (overlapAt(position, index / steps)) return false; return true; };
        let low = start.position, high = positionAt(hit / steps);
        if (!clear(low)) high = low;
        else for (let iteration = 0; iteration < 40; iteration++) {
          const middle = (low + high) / 2;
          if (clear(middle)) low = middle;
          else high = middle;
        }
        byId.set(carId, { ...car, position: low, speed: 0 });
        // C-AK1: both stop at the first pose with no overlap. A walker whose step ends on the stopped car stops at the last sampled-then-bisected fraction of its step clear of it.
        let fraction = 1;
        if (overlapAt(low, 1)) {
          let first = 0;
          while (first < steps && !overlapAt(low, first / steps)) first++;
          let clearFraction = 0, touching = first / steps;
          if (first > 0) {
            clearFraction = (first - 1) / steps;
            for (let iteration = 0; iteration < 40; iteration++) {
              const middle = (clearFraction + touching) / 2;
              if (overlapAt(low, middle)) touching = middle;
              else clearFraction = middle;
            }
          }
          fraction = Math.min(clearFraction, stopAt);
          stopAt = fraction;
          this.#scenario.walkers.stopWalker(personId, fraction);
        }
        if (!contacts.some(row => row.key === key)) contacts.push({ follower: carId, leader: personId, key, person: true });
        onsets.set(key, candidates.get(carId)?.onset ?? crossingOnsets?.get(carId) ?? "model");
        // M-5: the contact is where the bodies meet: the walker at its first sampled pose that touches the car (or its stop pose), the car at its stop pose; the lane ranges
        // are the walker's body there, not its swept tick, and the contact point is the point of the car's body nearest to the walker's centre
        const met = walkerAt(Math.min(hit / steps, fraction));
        personPoses.set(key, met);
        const body = footprint(snapshot({ ...car, position: low }));
        const along = (met.position_m[0] - body.x) * body.ux + (met.position_m[1] - body.y) * body.uy;
        const across = -(met.position_m[0] - body.x) * body.uy + (met.position_m[1] - body.y) * body.ux;
        const a = Math.max(-body.halfLength, Math.min(body.halfLength, along)), b = Math.max(-body.halfWidth, Math.min(body.halfWidth, across));
        contactPoints.set(key, [body.x + a * body.ux - b * body.uy, body.y + a * body.uy + b * body.ux, snapshot({ ...car, position: low }).position_m[2]]);
        const { occupied } = this.#scenario.projectObject({ ...met, height_m: 1.5 });
        personRanges.set(key, occupied.flatMap(({ segment, interval }) => segment.location.lane_id === undefined ? [] :
          [{ lane_id: segment.location.lane_id, from_s_m: interval.from, to_s_m: interval.until }]));
      }
    }
    if (!contacts.length) return;
    contacts.sort((a, b) => a.key < b.key ? -1 : Number(a.key > b.key));
    for (const row of contacts) byId.set(row.follower, byId.get(row.follower) ?? agents.find(agent => agent.id === row.follower));
    const resolved = agents.map(agent => byId.get(agent.id));
    active.splice(0, active.length, ...resolved);
    const dt = this.#scenario.dt;
    for (const { follower, leader, key, person } of contacts) {
      const pose = byId.get(follower);
      for (const id of mutual.has(key) ? [follower, leader] : [follower]) { // F2 round 7 (5b): a tie rolls back both bodies
        const entry = applied.find(([row]) => row === id);
        if (entry) {
          const speedBefore = entry[1].speed_mps - entry[1].acceleration_mps2 * dt;
          entry[1] = { ...entry[1], speed_mps: 0, acceleration_mps2: -speedBefore / dt };
        }
      }
      if (this.#contactIncidents.has(key)) continue;
      this.#openContactIncident({ follower, leader, key, person, pose, other: person ? undefined : byId.get(leader), personRanges: personRanges.get(key) ?? [],
        contactPoint: contactPoints.get(key), personPose: personPoses.get(key), onset: onsets.get(key) }, tick, events);
    }
  }

  /**
   * Ruling C-PI3 ("off"): each external physics contact of kind "pedestrian" between a corridor vehicle and a person (stable pair-key order, once per pair) is the pair's
   * contact incident, opened as the world's own sweep opens it (`#openContactIncident`, the person's body and the contact point at contact, `source: "external_physics"`)
   * and its counted collision: the physical class of a person's body ahead (leaderWaitReason:pedestrian_crossing, `pedestrian_overrun`, the reason the world gives a
   * physics pedestrian it follows) through the pair's overrun episode. A person is a crosswalk walker or (C-PI2b) an R35 exogenous pedestrian-incident arrival under
   * physics (`pedestrian_incident_arrivals`, in this step or before). A pair that already has a contact incident (the world's sweep found it, or an earlier physics
   * contact) is neither opened nor counted again; a later overrun of the world for the same pair meets the open episode and is not counted again either.
   * C-PI3a: the onset follows the contact's SOURCE. An external physics contact is injected by the script; the world geometry did not produce it (a contact the world
   * produced already holds the pair's incident and is skipped above), so it is exogenous, whatever the pair's runner judgement (C-ON1 I-4) says. Returns whether a road
   * incident was opened.
   */
  #confirmPersonContacts(events, tick, walkers, physical) {
    const people = new Map((walkers?.observe().agents ?? []).filter(row => row.crosswalk_id !== undefined).map(row => [row.id, row]));
    for (const [id, { actor, incidentOrigin }] of physical) if (incidentOrigin && actor.type === "pedestrian" && !people.has(id)) people.set(id, actor);
    if (!people.size) return false;
    const cars = new Map(this.#agents.map(agent => [agent.id, agent]));
    const pairs = new Map();
    for (const event of events) {
      if (event.type !== "contact" || event.source !== "external_physics" || event.kind !== "pedestrian") continue;
      const [first, second] = event.agent_ids;
      const [carId, personId] = cars.has(first) && people.has(second) ? [first, second] : cars.has(second) && people.has(first) ? [second, first] : [];
      if (carId === undefined) continue;
      const key = contactPairKey(carId, personId);
      if (!pairs.has(key)) pairs.set(key, { carId, personId, event });
    }
    let opened = false;
    for (const [key, { carId, personId, event }] of [...pairs].sort(([a], [b]) => a < b ? -1 : Number(a > b))) {
      const car = cars.get(carId), person = people.get(personId);
      const onset = "exogenous";
      if (this.#contactIncidents.has(key)) continue; // the world's sweep (or an earlier physics contact) already opened and counted this pair
      const roadBefore = this.#road;
      const { occupied } = this.#scenario.projectObject({ ...person, height_m: 1.5 });
      const personRanges = occupied.flatMap(({ segment, interval }) => segment.location.lane_id === undefined ? [] :
        [{ lane_id: segment.location.lane_id, from_s_m: interval.from, to_s_m: interval.until }]);
      this.#openContactIncident({ follower: carId, leader: personId, key, person: true, pose: car, personRanges, contactPoint: [...event.position_m], personPose: person, onset,
        extra: { source: "external_physics" } }, tick, events);
      opened ||= this.#road !== roadBefore;
      const counted = this.#overrun.observe(car, `leaderWaitReason:pedestrian_crossing#${personId}`, true, { source: "leaderWaitReason", reason: "pedestrian_crossing", onset,
        other_id: personId, constraint_id: personId, confirmed_by: "external_physics", speed_before_mps: car.speed, relative_speed_mps: event.relative_speed_mps });
      if (counted) events.push(counted);
    }
    return opened;
  }

  /**
   * One new contact pair becomes one road incident (1b-Y, 1b-AE, 1b-AK): the `vehicle_contact` event, the 1b-AH box block when both bodies are wholly inside a junction box, the
   * road incident row (none when both bodies are in movement boxes) and the dedup key. `extra` adds fields to the event (C-PI3: `source: "external_physics"`).
   */
  #openContactIncident({ follower, leader, key, person, pose, other, personRanges, contactPoint, personPose, onset, extra }, tick, events) {
    const { row, record } = person ? pedestrianContactIncident(pose, leader, personRanges, this.#scenario.namespace, tick, contactPoint) :
      contactIncident(pose, other, this.#scenario.namespace, tick);
    events.push({ type: "vehicle_contact", ...(person && { leader_kind: "pedestrian" }), incident_id: record.incident_id, vehicle_ids: [...record.vehicle_ids], follower_id: follower, leader_id: leader,
      ...(onset && { onset }), contact_point_m: [...record.contact_point_m], lane_ranges: structuredClone(record.lane_ranges), ...extra });
    // ruling 1b-AH (off): a contact with BOTH bodies wholly inside a junction box blocks the movements whose paths meet the contact's footprint, until the vehicles are
    // cleared. C-AH1 (review M-2): a mixed contact (a body on an approach or exit lane, even partly in the box) closes only the lane ranges occupied at contact (the row above).
    const whollyInBox = agent => { const half = agent.profile.length / 2;
      const parts = agent.route.parts.filter(part => part.offset < agent.position + half && part.end > agent.position - half);
      return parts.length > 0 && parts.every(part => part.segment.location.lane_id === undefined); };
    const project = this.#scenario.footprintProjection;
    const vehicleActor = agent => ({ ...snapshot(agent), height_m: agent.profile.height ?? 1.5 });
    const personOccupied = person ? project({ ...personPose, height_m: 1.5 }).occupied : [];
    const otherWhollyInBox = person ? personOccupied.length > 0 && personOccupied.every(({ segment }) => segment.location.lane_id === undefined) : whollyInBox(other);
    if (whollyInBox(pose) && otherWhollyInBox) {
      const occupied = [...project(vehicleActor(pose)).occupied, ...(person ? personOccupied : project(vehicleActor(other)).occupied)];
      const movement_ids = [...new Set(occupied.flatMap(({ segment }) => segment.location.lane_id === undefined && segment.location.movement_id !== undefined ?
        [segment.location.movement_id] : []))].sort();
      if (movement_ids.length) {
        this.#boxBlocks.set(record.incident_id, { vehicle_ids: [...record.vehicle_ids], movement_ids, record: structuredClone({ ...record, movement_ids }) });
        events[events.length - 1].movement_ids = movement_ids;
      }
    }
    if (!row) {
      const block = this.#boxBlocks.get(record.incident_id);
      this.#contactIncidents.set(key, block ? { ...record, movement_ids: block.movement_ids } : record); // dedupe key: the pair is in contact; no road incident row exists for it
      return;
    }
    this.#road = prepareRoadIncidents(this.#road, [row], [], { has: () => true }, this.#scenario.buildRoute, events);
    this.#detours = new WeakMap();
    this.#contactIncidents.set(key, record);
  }

  /**
   * "off" restore or import (1b-Y, brief point 3): two overlapping footprints are an exogenous contact. Each pair (stable key order) becomes the same
   * incident a contact in a run makes, with its event published on the first step; the poses stay as restored.
   */
  #restoreContacts(overlaps, agents, tick) {
    const byId = new Map(agents.map(agent => [agent.id, agent]));
    for (const [rear, front] of overlaps) {
      if (this.#contactIncidents.has(contactPairKey(rear, front))) continue;
      const follower = byId.get(rear), leader = byId.get(front);
      const { row, record } = contactIncident(follower, leader, this.#scenario.namespace, tick);
      if (!row) continue; // both bodies in movement boxes: no lane range (R-2)
      const events = [];
      this.#road = prepareRoadIncidents(this.#road, [row], [], { has: () => true }, this.#scenario.buildRoute, events);
      this.#contactIncidents.set(contactPairKey(rear, front), record);
      this.#pendingContactEvents.push({ type: "vehicle_contact", incident_id: record.incident_id, vehicle_ids: [...record.vehicle_ids], follower_id: rear,
        leader_id: front, onset: "exogenous", source: "restore", contact_point_m: [...record.contact_point_m], lane_ranges: structuredClone(record.lane_ranges) }, ...events);
    }
  }

  /**
   * 1b-AD: the exact checkpoint carries the road incidents, the contact adapter records (the dedup keys), the open overrun episodes with the agents'
   * first-tick memory, the previous tick's onset facts and the contacts not yet published. A checkpoint without these fields restores as empty.
   */
  #exactState() {
    if (this.#scenario.legacy) return {};
    const present = new Set(this.#agents.map(agent => agent.id));
    const snapshot = this.#overrun.snapshot(present);
    const pairs = [...this.#incidentPairs].filter(([id, incidents]) => present.has(id) && incidents.size);
    return {
      ...(this.#road.rows.size && { road_incidents: Array.from(this.#road.rows.values(), row => structuredClone(row)) }),
      ...(this.#contactIncidents.size && { contact_incidents: this.contactIncidents() }),
      ...(snapshot.known.length && { overrun_episodes: snapshot }),
      ...(this.#onsetFacts && { onset_facts: { closed: [...this.#onsetFacts.closed], bodies: [...this.#onsetFacts.bodies].map(([id, lanes]) => [id, [...lanes]]),
        slot_zero: [...this.#onsetFacts.slotZero], ...(this.#onsetFacts.boxBlocked?.size && { box_blocked: [...this.#onsetFacts.boxBlocked].sort() }),
        ...(this.#onsetFacts.incidents?.size && { incidents: [...this.#onsetFacts.incidents].sort() }), // C-IN2: the incidents in force
        ...(this.#onsetFacts.extents?.size && { extents: [...this.#onsetFacts.extents].sort(([a], [b]) => a < b ? -1 : Number(a > b)) // C-IN2a
          .map(([id, lanes]) => [id, [...lanes].sort(([a], [b]) => a < b ? -1 : Number(a > b)).map(([lane, [from, until]]) => [lane, from, until])]) }) } }),
      // M-4: the box blocks (1b-AH), the crossing overruns (P-Q4) and the runner onsets (1b-AJ, I-4)
      ...(this.#boxBlocks.size && { box_blocks: [...this.#boxBlocks].sort(([a], [b]) => a < b ? -1 : Number(a > b)).map(([id, block]) => [id, structuredClone(block)]) }),
      ...(this.#crossingOverruns.size && { crossing_overruns: [...this.#crossingOverruns].sort(([a], [b]) => a < b ? -1 : Number(a > b)).map(([id, ids]) => [id, [...ids].sort()]) }),
      ...(this.#runnerOnsets.size && { runner_onsets: [...this.#runnerOnsets].sort(([a], [b]) => a < b ? -1 : Number(a > b)) }),
      ...(this.#pendingContactEvents.length && { pending_contact_events: structuredClone(this.#pendingContactEvents) }),
      ...((this.#regionOwners.merge.length || this.#regionOwners.path.length) && { region_owners: structuredClone(this.#regionOwners) }),
      ...(this.#takerHistory.size && { taker_history: [...this.#takerHistory].sort(([a], [b]) => a < b ? -1 : Number(a > b)).map(([id, rows]) => [id, structuredClone(rows)]) }), // C-ON2
      ...(this.#causeEpochs.size && { cause_history: { // item 4; F2 round 6 (I2): per constraint
        starts: [...this.#causeStarts].sort(([a], [b]) => a < b ? -1 : Number(a > b)), leader_starts: [...this.#leaderCauseStarts].sort(([a], [b]) => a < b ? -1 : Number(a > b)),
        epochs: [...this.#causeEpochs].sort(([a], [b]) => a - b).map(([at, rows]) => [at, [...rows].sort(([a], [b]) => a < b ? -1 : Number(a > b)).map(([id, row]) => [id, row && [...row]])]) } }),
      ...(this.#restoredIds.size && { restore_cause: { ids: [...this.#restoredIds].sort(), // item 4, table 4.8
        bounds: [...this.#restoreBounds].sort(([a], [b]) => a < b ? -1 : Number(a > b)).map(([id, row]) => [id, row && [...row]]),
        ...(this.#restoreLeaders && { leaders: [...this.#restoreLeaders].sort(([a], [b]) => a < b ? -1 : Number(a > b)).map(([id, [committed, standing]]) => [id, committed, standing]) }) } }),
      ...(this.#bareStandoffs.size && { bare_standoffs: [...this.#bareStandoffs].sort().map(key => JSON.parse(key)) }), // C1 supplement (user decision (a)): [exit lane, ids]
      ...(this.#pathHolds.size && { path_holds: [...this.#pathHolds].map(([id, regions]) => [id, [...regions].sort()]).sort(([a], [b]) => a < b ? -1 : Number(a > b)) }), // C-PC1
      ...(this.#yellowGo.size && { yellow_go: [...this.#yellowGo].map(([group, keys]) => [group, [...keys]]) }), // Task 7D (R25): the once-per-yellow keys
      ...(pairs.length && { incident_pairs: pairs.sort(([a], [b]) => a < b ? -1 : Number(a > b)) // Task 7D (M-3, C-58 state ruling)
        .map(([id, incidents]) => [id, [...incidents].sort()]) }),
    };
  }

  /**
   * Task 7D (Ruling 1b-AA, census table 3 row 3.1 and table 4 row 4.5): a new exposure to a road incident (C-58) is a contact that has already
   * happened, so in "off" it is one collision event with onset "exogenous", class `leaderWaitReason:road_incident` (the incident is the body).
   * The C-58 stop and the incident handling stay as they are. Once per (agent, incident) for the world's life (review M-3, carried in exact
   * checkpoints): not again after an earlier exposure or an overrun of that incident body (even when that episode has closed), not after an overrun
   * of the closure of one of the incident's lanes (incidentGate:closure, the same contact), and not for the vehicles of the contact (1b-Y) that made
   * the incident (their contact event counts it). The event carries the fields of recordCannotStop (review M-4).
   */
  #recordExposure(agent, incidentIds, events, motion) {
    const contact = new Set([...this.#contactIncidents.values()].filter(row => row.vehicle_ids.includes(agent.id)).map(row => row.incident_id));
    for (const incidentId of incidentIds) {
      if (exposureCovered(this.#incidentPairs, contact, agent.id, incidentId)) continue;
      const markTick = this.#overrun.incidentMarkTick(agent.id, incidentId); // C-IN3a: the same live mark's key, if any
      const { segment, offset } = routePartAt(agent.route, agent.position);
      const event = this.#overrun.observe(agent, `leaderWaitReason:road_incident#${incidentId}`, true, { source: "leaderWaitReason", reason: "road_incident",
        onset: "exogenous", other_id: incidentId, ...(markTick !== undefined && { collision_key: `road_incident:${incidentId}#${markTick}` }), constraint_id: String(incidentId), ...segment.location, s_m: agent.restoredLocalS ?? agent.position - offset,
        speed_before_mps: agent.speed, capability_mps2: capabilityOf(agent, drivingEnvironment(agent, motion, agent.offset_m ?? 0, 0).grip, false) });
      addIncidentPair(this.#incidentPairs, agent.id, incidentId);
      if (event) events.push(event);
    }
  }

  /**
   * Task 7D (R25, "off"): a signal group that is no longer yellow drops its yellow_go keys, so the next yellow records again; `recordYellowGo` (called by
   * closedGate on an approach path) records once per agent, movement and yellow and queues the event for the agent's step (flushYellowGo).
   */
  #prepareYellowGo(motion) {
    for (const group of [...this.#yellowGo.keys()]) if (motion.traffic.signals[group]?.state !== "yellow") this.#yellowGo.delete(group);
    motion.yellowGoPending = new Map();
    motion.recordYellowGo = (agent, movementId, groupId, distance, capability, speed = agent.speed) => {
      const seen = this.#yellowGo.get(groupId) ?? this.#yellowGo.set(groupId, new Set()).get(groupId);
      const key = `${agent.id}|${movementId}`;
      if (seen.has(key)) return;
      seen.add(key);
      const pending = motion.yellowGoPending.get(agent.id) ?? motion.yellowGoPending.set(agent.id, []).get(agent.id);
      pending.push({ type: "yellow_go", agent_id: agent.id, agent_type: agent.type, movement_id: movementId, signal_group_id: groupId,
        speed_mps: speed, distance_m: distance, capability_mps2: capability });
    };
  }

  #restoreExactState(scenario, checkpoint, prepared) {
    const { road_incidents: roads, contact_incidents: contacts, overrun_episodes: episodes, onset_facts: facts, pending_contact_events: pending,
      box_blocks: boxes, crossing_overruns: overruns, runner_onsets: runners } = checkpoint;
    const lanes = new Set(scenario.map.lanes.map(lane => lane.id));
    const ids = new Set(this.#agents.map(agent => agent.id));
    if (roads !== undefined) {
      requireValid(Array.isArray(roads), "Invalid exact corridor flow road incidents");
      this.#road = prepareRoadIncidents(emptyRoadIncidents(), roads, [], lanes, prepared.buildRoute, []);
    }
    if (boxes !== undefined) {
      requireValid(Array.isArray(boxes) && boxes.every(row => Array.isArray(row) && row.length === 2 && isId(row[0]) && isRecord(row[1]) &&
        [row[1].vehicle_ids, row[1].movement_ids].every(ids => Array.isArray(ids) && ids.every(isId)) && isRecord(row[1].record)), "Invalid exact corridor flow box blocks");
      this.#boxBlocks = new Map(boxes.map(([id, block]) => [id, structuredClone(block)]));
    }
    if (overruns !== undefined) {
      requireValid(Array.isArray(overruns) && overruns.every(row => Array.isArray(row) && isId(row[0]) && Array.isArray(row[1]) && row[1].every(isId)),
        "Invalid exact corridor flow crossing overruns");
      this.#crossingOverruns = new Map(overruns.map(([id, ids]) => [id, new Set(ids)]));
    }
    if (runners !== undefined) {
      requireValid(Array.isArray(runners) && runners.every(row => Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "boolean"),
        "Invalid exact corridor flow runner onsets");
      this.#runnerOnsets = new Map(runners.map(([key, value]) => [key, value]));
    }
    if (contacts !== undefined) {
      requireValid(Array.isArray(contacts), "Invalid exact corridor flow contact incidents");
      for (const record of contacts) {
        // M-4: a contact with no road row (both bodies in a junction box) is restored with its box block
        requireValid(isRecord(record) && (this.#road.rows.has(record.incident_id) || this.#boxBlocks.has(record.incident_id)) && Array.isArray(record.vehicle_ids) && record.vehicle_ids.length === 2 &&
          record.vehicle_ids.every(isId) && Number.isSafeInteger(record.tick) && Array.isArray(record.contact_point_m) && Array.isArray(record.lane_ranges),
        "Invalid exact corridor flow contact incident");
        this.#contactIncidents.set(contactPairKey(...record.vehicle_ids), structuredClone(record));
      }
    }
    if (episodes !== undefined) {
      requireValid(isRecord(episodes), "Invalid exact corridor flow overrun episodes");
      this.#overrun.restoreSnapshot(episodes, ids);
    }
    if (facts !== undefined) {
      requireValid(isRecord(facts) && [facts.closed, facts.bodies, facts.slot_zero].every(Array.isArray), "Invalid exact corridor flow onset facts");
      requireValid(facts.bodies.every(row => Array.isArray(row) && isId(row[0]) && Array.isArray(row[1])), "Invalid exact corridor flow onset facts");
      requireValid(facts.box_blocked === undefined || Array.isArray(facts.box_blocked) && facts.box_blocked.every(isId), "Invalid exact corridor flow onset facts");
      requireValid(facts.incidents === undefined || Array.isArray(facts.incidents) && facts.incidents.every(isId), "Invalid exact corridor flow onset facts");
      requireValid(facts.extents === undefined || Array.isArray(facts.extents) && facts.extents.every(row => Array.isArray(row) && row.length === 2 && isId(row[0]) &&
        Array.isArray(row[1]) && row[1].every(span => Array.isArray(span) && span.length === 3 && isId(span[0]) && Number.isFinite(span[1]) && Number.isFinite(span[2]))),
      "Invalid exact corridor flow onset facts");
      // C-IN2: a checkpoint without the incident ids (none in force, or written before them) restores the incidents of its road as existing ones
      this.#onsetFacts = { closed: new Set(facts.closed), bodies: new Map(facts.bodies.map(([id, lanes]) => [id, new Set(lanes)])), slotZero: new Set(facts.slot_zero),
        boxBlocked: new Set(facts.box_blocked ?? []), incidents: new Set(facts.incidents ?? activeIncidentIds(this.#road)),
        extents: facts.extents ? new Map(facts.extents.map(([id, lanes]) => [id, new Map(lanes.map(([lane, from, until]) => [lane, [from, until]]))])) :
          incidentExtents(this.#road) }; // C-IN2a: as the incident ids
    }
    const owned = checkpoint.region_owners;
    if (owned !== undefined) {
      requireValid(isRecord(owned) && [owned.merge, owned.path].every(rows => Array.isArray(rows) && rows.every(row => Array.isArray(row) && row.length === 3 &&
        isId(row[0]) && isId(row[1]) && typeof row[2] === "string")),
        "Invalid exact corridor flow region owners");
      this.#regionOwners = { merge: owned.merge.map(row => [...row]), path: owned.path.map(row => [...row]) };
    }
    const history = checkpoint.taker_history; // C-ON2
    if (history !== undefined) {
      requireValid(Array.isArray(history) && history.every(row => Array.isArray(row) && row.length === 2 && isId(row[0]) && Array.isArray(row[1]) && row[1].length > 0 &&
        row[1].every(state => Array.isArray(state) && state.length === 3 && state.every(Number.isFinite))), "Invalid exact corridor flow taker history");
      this.#takerHistory = new Map(history.filter(([id]) => ids.has(id)).map(([id, rows]) => [id, rows.map(state => [...state])]));
    }
    const causes = checkpoint.cause_history; // item 4; F2 round 6 (I2): { starts, leader_starts, epochs }
    if (causes !== undefined) {
      const isState = state => Array.isArray(state) && state.length === 3 && state.every(Number.isFinite);
      const isStarts = rows => Array.isArray(rows) && rows.every(row => Array.isArray(row) && row.length === 2 && isId(row[0]) && Number.isSafeInteger(row[1]));
      requireValid(isRecord(causes) && isStarts(causes.starts) && isStarts(causes.leader_starts) && Array.isArray(causes.epochs) &&
        causes.epochs.every(row => Array.isArray(row) && row.length === 2 && Number.isSafeInteger(row[0]) && Array.isArray(row[1]) &&
          row[1].every(entry => Array.isArray(entry) && entry.length === 2 && isId(entry[0]) && (entry[1] === null || isState(entry[1])))) &&
        [...causes.starts, ...causes.leader_starts].every(([, at]) => causes.epochs.some(([tick]) => tick === at)), "Invalid exact corridor flow cause history");
      this.#causeStarts = new Map(causes.starts.filter(([id]) => ids.has(id)));
      this.#leaderCauseStarts = new Map(causes.leader_starts.filter(([id]) => ids.has(id)));
      this.#causeEpochs = new Map(causes.epochs.map(([at, rows]) => [at, new Map(rows.filter(([id]) => ids.has(id)).map(([id, row]) => [id, row && [...row]]))]));
    }
    const restoreCause = checkpoint.restore_cause; // item 4, table 4.8
    if (restoreCause !== undefined) {
      requireValid(isRecord(restoreCause) && Array.isArray(restoreCause.ids) && restoreCause.ids.every(isId) && Array.isArray(restoreCause.bounds) &&
        restoreCause.bounds.every(row => Array.isArray(row) && row.length === 2 && isId(row[0]) && (row[1] === null ||
          Array.isArray(row[1]) && row[1].length === 3 && row[1].every(Number.isFinite))) && (restoreCause.leaders === undefined || Array.isArray(restoreCause.leaders) &&
        restoreCause.leaders.every(row => Array.isArray(row) && row.length === 3 && isId(row[0]) && typeof row[1] === "boolean" && (row[2] === null || Number.isFinite(row[2])))) &&
        // F2 round 7 (M7): the bounds and the leader rows name restored ids only
        [...restoreCause.bounds, ...(restoreCause.leaders ?? [])].every(([id]) => restoreCause.ids.includes(id)),
      "Invalid exact corridor flow restore cause");
      this.#restoredIds = new Set(restoreCause.ids.filter(id => ids.has(id)));
      this.#restoreBounds = new Map(restoreCause.bounds.filter(([id]) => ids.has(id)).map(([id, row]) => [id, row && [...row]]));
      this.#restoreLeaders = restoreCause.leaders === undefined ? null : new Map(restoreCause.leaders.filter(([id]) => ids.has(id)).map(([id, committed, standing]) => [id, [committed, standing]]));
    }
    const holds = checkpoint.path_holds; // C-PC1
    if (holds !== undefined) {
      requireValid(Array.isArray(holds) && holds.every(row => Array.isArray(row) && row.length === 2 && isId(row[0]) && Array.isArray(row[1]) && row[1].every(isId)),
        "Invalid exact corridor flow path holds");
      this.#pathHolds = new Map(holds.filter(([id]) => ids.has(id)).map(([id, regions]) => [id, new Set(regions)]));
    }
    const standoffs = checkpoint.bare_standoffs; // C1 supplement (user decision (a)): [exit lane, sorted ids]
    if (standoffs !== undefined) {
      requireValid(Array.isArray(standoffs) && standoffs.every(row => Array.isArray(row) && row.length === 2 && isId(row[0]) && Array.isArray(row[1]) && row[1].length > 1 &&
        row[1].every(isId)), "Invalid exact corridor flow bare stand-offs");
      this.#bareStandoffs = new Set(standoffs.map(([lane, ids]) => JSON.stringify([lane, [...ids].sort()])));
    }
    if (pending !== undefined) {
      requireValid(Array.isArray(pending), "Invalid exact corridor flow pending contacts");
      this.#pendingContactEvents.push(...structuredClone(pending));
    }
    const yellowGo = prepared.legacy ? undefined : checkpoint.yellow_go; // Task 7D (R25, "off" only); absent restores as empty (as 1b-AD)
    if (yellowGo !== undefined) {
      requireValid(Array.isArray(yellowGo) && yellowGo.every(row => Array.isArray(row) && row.length === 2 && isId(row[0]) && Array.isArray(row[1]) &&
        row[1].every(key => typeof key === "string")), "Invalid exact corridor flow yellow_go keys");
      this.#yellowGo = new Map(yellowGo.map(([group, keys]) => [group, new Set(keys)]));
    }
    const pairs = prepared.legacy ? undefined : checkpoint.incident_pairs; // Task 7D (M-3, C-58 state ruling, "off" only); absent restores as empty
    if (pairs !== undefined) {
      requireValid(Array.isArray(pairs) && pairs.every(row => Array.isArray(row) && row.length === 2 && isId(row[0]) && Array.isArray(row[1]) &&
        row[1].every(isId)), "Invalid exact corridor flow incident pairs");
      this.#incidentPairs = new Map(pairs.filter(([id]) => ids.has(id)).map(([id, incidents]) => [id, new Set(incidents)]));
    }
  }

  /**
   * F2 (rounds 3, 4; "off" only): the body of a vehicle at a diverge. The engine's occupancy is per lane, so once a vehicle's rear has passed the point where its lane splits
   * it occupies only its own branch; but two branches that leave one point at an angle stay closer than a body width for a while, and the vehicle's body still covers the
   * start of the other branch (the parking surge's lot-entry leaves the approach at 53 degrees: two 1.78 m bodies are clear of each other only about 2.2 m past the split).
   * Each step, the swept body of such a vehicle (its step-start pose to the pose one step of free travel ahead, the bound of where it can be this step, swept as
   * compileRoadsideStops sweeps a moving object: the same projection, so the same heights) is appended to the occupancy of every sibling branch it overlaps, as a body at rest
   * with the vehicle's id and its step-start speed (F2 round 6, I3; it was 0) (leader reason "queue": a model vehicle, not a table 4 body). A vehicle on that branch then follows
   * it as it follows any body ahead. Only splits on lane-to-lane links are projected (I3): a route transition through a movement is not a diverge window.
   *
   * Which vehicles are projected is decided by geometry, not by a fixed window (`divergeWindow`): a body whose centre is farther than r + h from a branch's centreline, with r
   * the half-diagonal of the body (every point of the body is within r of its centre) and h the half-width of the branch's projection area (every point of the area is within
   * h of the centreline), cannot touch that area. The route's centreline is sampled every 0.5 m from its start to its end (M4), so a centre
   * between two samples is within 0.25 m of one; the test adds that and the vehicle's lateral offset. Any angle and any curvature is covered (an acute split stays near for
   * (r + h) / sin(angle), and a branch that comes back near the route later is found as well). Movements (junction boxes) are not lanes and keep their own rules.
   */
  #projectDivergeBodies(occupied) {
    const project = this.#scenario.footprintProjection, branches = this.#scenario.divergeBranches, dt = this.#scenario.dt;
    if (!project || !branches?.size) return;
    for (const agent of this.#agents) {
      if (agent.laneChange || agent.waitingArea) continue;
      const { route, profile } = agent, travel = Math.min(agent.cruise, agent.speed + profile.acceleration * dt) * dt;
      const reach = Math.hypot(profile.length / 2, profile.width / 2) + Math.abs(agent.offset_m ?? 0) + DIVERGE_SAMPLE_M / 2;
      const siblings = new Set();
      for (const window of divergeWindows(route, branches)) {
        if (window.until < agent.position || window.from > agent.position + travel) continue;
        const first = Math.max(0, Math.floor((agent.position - window.from) / DIVERGE_SAMPLE_M)), last = Math.min(window.distances.length - 1,
          Math.ceil((agent.position + travel - window.from) / DIVERGE_SAMPLE_M));
        for (let index = first; index <= last; index++) if (window.distances[index] <= reach + window.halfWidth) {
          for (const segment of window.segments) siblings.add(segment);
          break;
        }
      }
      if (!siblings.size) continue;
      const height_m = profile.height ?? 1.5;
      const start = { ...snapshot(agent), height_m }, end = { ...snapshot({ ...agent, position: Math.min(route.length, agent.position + travel), restoredLocalS: undefined }), height_m };
      const { sweep } = project(end, start);
      for (const { segment, interval } of sweep.occupied) {
        if (!siblings.has(segment)) continue;
        appendRoadOccupancy(occupied, segment, { id: agent.id, type: agent.type, from: interval.from, until: interval.until, speed_mps: agent.speed }); // I3: its real speed
      }
    }
  }

  /**
   * Ruling 1b-AI ("off" only): a walker on a crosswalk is a physical body in the vehicle solver, before and after the crosswalk line. Its swept body (this tick's start pose to
   * its end pose, one synchronized sweep) is appended to the road occupancy as a pedestrian body (kind road_pedestrian), so it is the vehicle's leader: both `room` and
   * `contactRoom` see it, braking is at capability, and a vehicle that cannot stop has the physical class leaderWaitReason:pedestrian_crossing.
   */
  #projectWalkers(walkers, before, occupied, motion, projectObject) {
    const bodies = new Map();
    for (const row of walkers.observe().agents) {
      if (row.crosswalk_id === undefined) continue;
      const actor = { ...row, height_m: 1.5 };
      const previous = before.has(row.id) ? { ...before.get(row.id), height_m: 1.5 } : undefined;
      const projected = projectObject(actor, previous);
      const swept = projected.sweep ?? projected;
      for (const { segment, interval } of swept.occupied) appendRoadOccupancy(occupied, segment, interval);
      bodies.set(row.id, { actor, previous, occupied: swept.occupied });
    }
    motion.walkerBodies = bodies;
    motion.redRunners = walkers.redRunnerIds();
    if (bodies.size) motion.hasRoadsideStops = true;
  }

  /**
   * I-4 (C-ON1, ruling 1b-AJ): on the first tick a red-light runner's body is on a car's way (its swept body on the car's route ahead, the occupancy the solver sees), the car's
   * step-start state decides the onset of any later overrun of that runner: exogenous only if it could not stop then (this tick's capability, canStopBefore with τ=0).
   */
  #recordRunnerOnsets(agents, motion) {
    const runners = [...(motion.walkerBodies ?? [])].filter(([id]) => motion.redRunners.has(id));
    for (const key of [...this.#runnerOnsets.keys()]) if (!runners.some(([id]) => key.split("|").includes(id))) this.#runnerOnsets.delete(key);
    motion.runnerOnsets = this.#runnerOnsets;
    for (const [runnerId, { occupied: intervals }] of runners) {
      const body = new Map();
      for (const { segment, interval } of intervals) appendRoadOccupancy(body, segment, interval);
      for (const agent of agents) {
        const key = contactPairKey(agent.id, runnerId);
        if (this.#runnerOnsets.has(key)) continue;
        const front = agent.position + agent.profile.length / 2;
        const nearest = {};
        roomAhead(body, agent, front, Math.max(0, agent.route.length - front), undefined, nearest);
        if (nearest.raw === undefined) continue;
        const grip = motion.weather || motion.surface.size ? motionGripAt(motion, poseAt(agent.route, agent.position, 0).position_m) : 1;
        this.#runnerOnsets.set(key, !canStopBefore(nearest.raw, agent.speed, capabilityOf(agent, grip, false), motion.dt, 0, TOLERANCE));
      }
    }
  }

  /** I-4 (C-ON1): the car|runner pairs judged so far, each with whether the car could not stop when that runner first physically constrained it (sorted by pair key). */
  runnerOnsets() {
    return [...this.#runnerOnsets].sort(([a], [b]) => a < b ? -1 : Number(a > b));
  }

  /** The open contact incidents (Ruling 1b-AE): incident id, both vehicle ids, the first contact tick, the contact point and the closed lane ranges. */
  contactIncidents() {
    const boxes = [...this.#boxBlocks.values()].map(block => block.record).filter(record => ![...this.#contactIncidents.values()].some(row => row.incident_id === record.incident_id));
    return [...this.#contactIncidents.values(), ...boxes].sort((a, b) => a.incident_id < b.incident_id ? -1 : Number(a.incident_id > b.incident_id)).map(row => structuredClone(row));
  }

  #observe() {
    const { walkers, weather, sensors, driverVisibility, driverResponse, parking, roadsideStops, waitingAreas } = this.#scenario;
    const walk = walkers?.observe();
    const observation = {
      tick: this.#tick, time_ns: this.#tick * this.#scenario.step,
      signals: Object.fromEntries(Object.entries(this.#traffic.signals).map(([id, state]) => [id, { ...state }])),
      ...(this.#traffic.signalFaults?.size && { signal_faults: [...this.#traffic.signalFaults.values()].map(row => ({ ...row })) }),
      ...(this.#traffic.signalFailSafes?.size && { signal_fail_safes: [...this.#traffic.signalFailSafes.values()].map(row => structuredClone(row)) }),
      closed_lane_ids: [...this.#traffic.closed],
      ...(this.#traffic.laneChangeRestrictions && {
        active_lane_change_restriction_ids: [...this.#traffic.laneChangeRestrictions.byId.keys()],
      }),
      agents: this.#agents.map(agent => snapshot(agent, sensors?.needsActorPitch || driverVisibility !== null, this.#tick)), pending: { ...this.#pending },
      ...(parking ? { parking: parking.observe(this.#tick) } : {}),
      ...(waitingAreas && { waiting_areas: waitingAreas.observe(this.#agents) }),
      ...(weather ? { weather: weather.at(this.#tick) } : {}),
      ...(this.#surface.size ? { surface_patches: Array.from(this.#surface.values(), patch => structuredClone(patch)) } : {}),
      ...(this.#road.rows.size ? { road_incidents: Array.from(this.#road.rows.values(), row => structuredClone(row)) } : {}),
      ...(this.#scenario.controls.singleLane && { single_lane_sections: this.#scenario.controls.singleLane.observe() }),
      ...(this.#traffic.railCrossings && { rail_crossings: [...this.#traffic.railCrossings.values()].map(row => structuredClone(row)) }),
      ...(this.#scenario.emergencyResponse && {
        emergency_signals: [...(this.#emergency?.signals.values() ?? [])].map(row => ({ ...row })),
        emergency_junction_requests: [...this.#emergencyJunctionRequests.values()].map(row => ({ ...row })),
      }),
      ...(this.#scenario.emergencySignalPlan && {
        emergency_signal_priority: structuredClone(this.#emergencySignalPriority?.observations ?? []),
      }),
    };
    if (walk) {
      observation.agents.push(...walk.agents);
      observation.pending.pedestrian = walk.pending;
      if (walk.refuge_occupancy) observation.refuge_occupancy = walk.refuge_occupancy;
    }
    for (const { actor, clearTick } of roadsideStops) {
      if (clearTick === undefined || clearTick > this.#tick) observation.agents.push(structuredClone(actor));
    }
    for (const { actor } of this.#physicalActors.values()) {
      const destination = actor.type === "object" ? (observation.physics_objects ??= []) : observation.agents;
      destination.push(structuredClone(actor));
    }
    if (sensors) observation.range_measurements = sensors.sample(observation, weather ?? undefined);
    if (driverVisibility) observation.driver_visibility = driverVisibility.sample(observation, weather ?? undefined);
    if (driverResponse) {
      this.#driverResponseSamples = driverResponse.capture(observation.driver_visibility);
      observation.driver_responses = this.#driverResponse.rows.map(row => ({ ...row }));
    }
    return observation;
  }

  #blockAdmission(request, reason) {
    this.#onAdmissionBlocked?.({ tick: this.#tick, agent_id: request.id, lane_id: request.start, reason });
    return false;
  }

  #admitToRoad(request, motion, events) {
    if (this.#traffic.closed.has(request.start)) return this.#blockAdmission(request, "lane_closed");
    const { occupied, filtering, mergeGuard, mergeOwners, mergeEntries } = motion;
    const { length, braking } = request.profile;
    const front = request.entryFront ?? length;
    const rear = front - length;
    const center = front - length / 2;
    if (mergeGuard && !mergeGuard.canAdmit(mergeOwners, request, rear, front, mergeEntries)) {
      return this.#blockAdmission(request, "merge_protection");
    }
    if (pathConflictRoom(motion, request, center, 0, { admission: true }) === 0) return this.#blockAdmission(request, "path_conflict");
    const lateral = admissionLateral(request, rear, front, filtering);
    const curve = motion.emergencyPassageSettings?.curves.get(request.start)?.extent(request.profile);
    const extra = curve ? curve.radius - length / 2 : 0;
    if (!hasAdmissionSpace(occupied, request, rear - extra, front + extra, lateral)) {
      return this.#blockAdmission(request, "entry_footprint_space");
    }
    const requested = request.entrySpeed ?? 0;
    const { adaptiveEntry, demandEntry, oracleEntry } = this.#scenario;
    // I1 holds the requested speed on every tick; I2 only at the request tick; I4 always, with no speed rule.
    const demand = demandEntry && !(adaptiveEntry && this.#tick > request.tick);
    let speed = demand || oracleEntry || this.#tick === request.tick ? requested : 0;
    let binding = speed < requested ? "delayed_zero" : "none";
    let yellowBehavior;
    if (speed > 0) {
      const grip = motion.weather || motion.surface.size ?
        motionGripAt(motion, positionWithOffset(poseAt(request.route, center, 0), request.offset_m ?? 0)) : 1;
      if (request.entryFront !== undefined && (request.originalRequestTick ?? request.tick) === this.#tick) {
        yellowBehavior = motion.yellowCommitment?.({ ...request, speed }, front, motion, grip,
          (permission, distance) => roomAhead(occupied, request, front, distance, lateral) >= distance - TOLERANCE &&
            gateAhead({ ...request, yellowEntry: permission }, front, distance, motion, true, undefined, true).gap >= distance - TOLERANCE, true); // C-R12a
      }
      // I4 admits at the requested speed: it has no speed rule, only the checks above.
      if (!oracleEntry) {
        const entryBraking = capabilityOf(request, grip, motion.legacy); // U5
        const horizon = speed ** 2 / (2 * entryBraking);
        // I1 bounds the speed by the nearest leader's motion with leader-braking-v1's safe speed, scanned as far as that
        // bound can fall below the request; a leader without a tracked speed (admitted this tick, a roadside stop) is a wall.
        let leaderSafe = Infinity;
        if (demand) {
          const headway = request.profile.driverHeadwaySeconds ?? motion.leaderHeadwayForSpeed?.(speed) ?? motion.leaderHeadway;
          const followHorizon = horizon + speed * Math.max(motion.dt, headway);
          const nearest = {};
          const room = roomAhead(occupied, request, front + extra, followHorizon, lateral, nearest);
          const leader = nearest.leader;
          const moving = Number.isFinite(Number(leader?.speed_mps)) && Number.isFinite(leader?.braking_mps2) && !leader.roadside_stop;
          if (room < followHorizon) leaderSafe = moving ?
            leaderBrakingSpeed(room, Number(leader.speed_mps), leader.braking_mps2, entryBraking, motion.dt, headway) :
            Math.sqrt(2 * entryBraking * room);
        }
        // Evaluated in this order; the minimum is Math.min over the same values (ADMISSION_SPACING_TERMS names them).
        const terms = [demand ? Infinity : roomAhead(occupied, request, front + extra, horizon, lateral),
          requiredTransferRoom(request, center),
          transitStopRoom(request, center, this.#tick),
          gateAhead(yellowBehavior ? { ...request, yellowEntry: yellowBehavior } : request, front, horizon, motion, true, undefined, true).gap, // C-R12a
          request.boundaryExternal && receivingSlotsFor(motion, request) === 0 ? Math.max(0, request.route.length - front) : Infinity,
          mergeGuard?.roomAhead(mergeOwners, request, front, horizon, { admission: true }) ?? Infinity,
          mergeGuard?.entryGap(mergeEntries, request, front, horizon) ?? Infinity,
          pathConflictRoom(motion, request, center, horizon, { admission: true })];
        const spacing = Math.min(...terms);
        if (demand) {
          // I1 waits rather than slow; a tie names the leader.
          const stationarySafe = spacing < horizon ? Math.sqrt(2 * entryBraking * spacing) : Infinity;
          if (Math.min(leaderSafe, stationarySafe) < speed - DEMAND_SPEED_TOLERANCE) {
            return this.#blockAdmission(request, leaderSafe <= stationarySafe ? "insertion_leader_speed" : "insertion_stationary_speed");
          }
        } else {
          if (spacing < horizon) speed = Math.sqrt(2 * entryBraking * spacing);
          // A tie names the first listed term.
          if (spacing < horizon) binding = ADMISSION_SPACING_TERMS[terms.indexOf(spacing)];
        }
      }
    } else if (adaptiveEntry && this.#tick > request.tick && request.entrySpeed > 0) {
      speed = queuedEntrySpeed(request, front + extra, motion, this.#scenario.reservedIds !== null, lateral);
      binding = speed < requested ? "adaptive_queued" : "none";
    }
    const cap = (limit, name) => {
      if (limit < speed) binding = name;
      speed = Math.min(speed, limit);
    };
    // I4 has no speed rule at all, so the caps below do not apply to it.
    if (request.offset_m && !oracleEntry) cap(filtering.get(request.start).max_filter_speed_mps, "filter_speed");
    if (speed > 0 && motion.hasFlashingYellow && !oracleEntry) {
      const grip = motionGripAt(motion, poseAt(request.route, center, 0).position_m);
      cap(flashingYellowLimit(request, front, motion, capabilityOf(request, grip, motion.legacy)), "flashing_yellow"); // U5
    }
    if (speed > 0 && !oracleEntry && (motion.roadLimits.size || request.route.has_movement_speed_limits)) {
      const grip = motionGripAt(motion, poseAt(request.route, center, 0).position_m);
      cap(roadIncidentSpeedLimit(motion.roadLimits, request.route, rear, front, speed, capabilityOf(request, grip, motion.legacy), motion.dt), "road_limit"); // U5
    }
    // SUMO removes a vehicle whose given departSpeed exceeds the lane's limit (MSLane.cpp:1188-1206); I1 waits instead.
    if (demand && speed < requested - DEMAND_SPEED_TOLERANCE) return this.#blockAdmission(request, "insertion_speed_limit");
    occupy(occupied, request, rear, front, motion.occupancyFiltering);
    mergeGuard?.reserve(mergeOwners, request, rear, front, rear, events);
    motion.pathConflicts?.reserve(motion.pathOwners, request, center, center);
    this.#agents.push({ ...request, position: rear + length / 2, speed, wait: null,
      ...(speed > 0 && yellowBehavior && { yellowBehavior }) });
    if (request.missedAtEntry) events.push({ type: "missed_exit", agent_id: request.id, requested_exit_lane_id: request.destination,
      continuation_lane_id: request.missedExitDestination, reason: "no_entry_window" });
    this.#onAdmission?.({ tick: this.#tick, agent_id: request.id, request_tick: request.originalRequestTick ?? request.tick,
      requested_mps: requested, admitted_mps: speed, binding });
    return true;
  }

  #queueArrival(request, events) {
    let queue = this.#queues.get(request.start);
    if (!queue) this.#queues.set(request.start, queue = { requests: [], head: 0 });
    queue.requests.push(request);
    this.#pending[request.type]++;
    events?.push({ type: "arrival_requested", agent_id: request.id, agent_type: request.type, ...request.response });
  }

  pendingAt(laneId) {
    const queue = this.#queues?.get(laneId);
    return queue ? queue.requests.length - queue.head : 0;
  }

  #admit(motion, events, incoming) {
    const requests = this.#scenario.requests;
    while (requests[this.#cursor]?.tick === this.#tick) this.#queueArrival(requests[this.#cursor++], events);
    for (const request of incoming) this.#queueArrival(request, events);
    for (const [entrance, queue] of this.#queues) {
      const request = queue.requests[queue.head];
      if (!this.#admitToRoad(request, motion, events)) continue;
      queue.head++;
      if (queue.head === queue.requests.length) this.#queues.delete(entrance);
      else if (queue.head * 2 >= queue.requests.length) {
        queue.requests = queue.requests.slice(queue.head);
        queue.head = 0;
      }
      this.#pending[request.type]--;
      events.push({ type: "spawn", agent_id: request.id, agent_type: request.type,
        request_tick: request.originalRequestTick ?? request.tick, ...request.response,
        ...(request.boundaryExternal && { boundary_external: true }) });
    }
  }

  #mergeEntryRequests(tick, incoming) {
    const heads = new Map();
    for (const [entrance, { requests, head }] of this.#queues) heads.set(entrance, requests[head]);
    const scheduled = this.#scenario.requests;
    for (let index = this.#cursor; scheduled[index]?.tick === tick; index++) {
      const request = scheduled[index];
      if (!heads.has(request.start)) heads.set(request.start, request);
    }
    for (const request of incoming) {
      if (!heads.has(request.start)) heads.set(request.start, request);
    }
    return heads.values();
  }

  stepWithSpeedPolicy(actions, predict) {
    return this.stepWithTrafficPolicy(actions, predict);
  }

  stepWithTrafficPolicy(actions, predict) {
    requireValid(this.#scenario?.boundary && this.#tick < this.#scenario.duration,
      "Traffic policy requires a running synchronous corridor");
    requireValid(typeof predict === "function", "Expected a synchronous traffic policy function");
    const targetTick = this.#tick + 1;
    const { speedCaps, pedestrianSpeedCaps, laneChangeRequests, vehicleFailures, vehicleRepairs, physics } =
      this.#scenario.boundary(actions, targetTick);
    const busy = new Set([...speedCaps.keys(), ...pedestrianSpeedCaps.keys(),
      ...laneChangeRequests.keys(), ...vehicleFailures.keys(), ...vehicleRepairs]);
    for (const rows of [physics?.moving, physics?.disabled, physics?.vehicle_faults, physics?.pedestrians]) {
      if (Array.isArray(rows)) for (const row of rows) busy.add(row?.agent_id);
    }
    const vehicles = [];
    for (const agent of this.#agents) {
      if (busy.has(agent.id) || agent.vehicleFailure) continue;
      const { route, position, profile } = agent;
      const next = route.transitions.find(row => row.movementId !== undefined && row.exit > position);
      const signal = this.#scenario.controls.permitted.get(next?.movementId)?.groupId;
      vehicles.push({ agent_id: agent.id, type: agent.type, destination_lane_id: agent.destination,
        route_lane_ids: [...route.laneIds], route_s_m: position, remaining_route_m: Math.max(0, route.length - position),
        cruise_speed_mps: agent.cruise,
        ...(next && { next_movement_id: next.movementId,
          distance_to_movement_m: Math.max(0, next.entry - position - profile.length / 2) }),
        ...(signal !== undefined && { next_signal_group_id: signal }),
        ...(agent.laneChange && { target_route_lane_ids: [...agent.laneChange.route.laneIds] }),
        ...(this.#scenario.laneChanges && { lane_change_options: this.#scenario.laneChanges.policyOptions(agent) }),
      });
    }
    const pedestrians = (this.#scenario.walkers?.policyInputs() ?? []).filter(row => !busy.has(row.agent_id));
    const pedestrianIds = new Set(pedestrians.map(row => row.agent_id));
    const eligible = new Set([...vehicles.map(row => row.agent_id), ...pedestrianIds]);
    const proposals = predict({ target_tick: targetTick, step_ns: this.#scenario.step,
      observation: structuredClone(this.#observe()), vehicles, pedestrians });
    requireValid(Array.isArray(proposals), "Traffic policy must return a synchronous array");
    const rejected = [];
    const caps = [];
    const walkCaps = [];
    const transfers = [];
    for (const row of proposals) {
      requireValid(isRecord(row) && eligible.delete(row.agent_id), "Traffic policy decision requires a unique eligible agent");
      const { agent_id, max_speed_mps, lane_change_zone_id } = row;
      const pedestrian = pedestrianIds.has(agent_id);
      const requestsTransfer = Object.hasOwn(row, "lane_change_zone_id");
      if (requestsTransfer) {
        if (!pedestrian && isId(lane_change_zone_id)) transfers.push({ agent_id, zone_id: lane_change_zone_id });
        else rejected.push({ agent_id, reason: "invalid_lane_change_zone_id" });
      }
      if (!requestsTransfer || Object.hasOwn(row, "max_speed_mps")) {
        if (Number.isFinite(max_speed_mps) && max_speed_mps >= 0) (pedestrian ? walkCaps : caps).push({ agent_id, max_speed_mps });
        else rejected.push({ agent_id, reason: "invalid_speed_cap" });
      }
    }
    const resolved = caps.length || walkCaps.length || transfers.length ? { ...actions,
      ...(caps.length && { speed_caps: [...(actions.speed_caps ?? []), ...caps] }),
      ...(walkCaps.length && { pedestrian_speed_caps: [...(actions.pedestrian_speed_caps ?? []), ...walkCaps] }),
      ...(transfers.length && { lane_change_requests: [...(actions.lane_change_requests ?? []), ...transfers] }),
    } : actions;
    return { frame: this.step(resolved), actions: resolved, rejected };
  }

  /**
   * C-MZ1 MZ-6 (plan rev 3, 2.2): one step with the arbiter's caps (Map id -> m/s) on their own channel. They are not harness input: no active-vehicle or
   * physics-takeover check, and they never take part in an input comparison. Motion uses ONE map, min(harness speed_caps, arbiter caps), at every consumer of the
   * harness caps; frames report the harness value as requested_speed_cap_mps and the arbiter's as arbiter_speed_cap_mps. A cap for a body that has no longitudinal
   * control this step is ignored and logged (arbitrationIgnoredForTest).
   */
  stepWithArbiterCaps(actions, arbiterCaps, members = null) {
    requireValid(this.#arbiterCaps === null, "stepWithArbiterCaps does not nest");
    requireValid(arbiterCaps instanceof Map && [...arbiterCaps].every(([id, cap]) => typeof id === "string" && typeof cap === "number" && cap >= 0 && !Number.isNaN(cap)),
      "Arbiter caps must be a Map of agent id to a speed >= 0");
    requireValid(members === null || members instanceof Set && [...members].every(id => typeof id === "string"), "Arbiter members must be a Set of agent ids");
    this.#arbiterCaps = arbiterCaps;
    this.#arbiterMembers = members;
    try {
      return this.step(actions);
    } finally {
      this.#arbiterCaps = null;
      this.#arbiterMembers = null;
    }
  }

  /** Test-only (C-MZ1 MZ-6 Stage B, spec 5.7 (4)): the last step's member reads, arbitration.rows_read: [kind, id, lane, rows present, visible_n]. */
  arbitrationRowsReadForTest() {
    return structuredClone(this.#arbitrationRowsRead);
  }

  /** Test-only (C-MZ1 MZ-6): the ignored arbiter caps, [{ agent_id }] in order. */
  arbitrationIgnoredForTest() {
    return structuredClone(this.#arbitrationIgnored);
  }

  step(actions = {}) {
    if (this.#arbitrationSource !== null && this.#arbiterCaps === null) return this.#arbitratedStep(actions);
    return this.#plainStep(actions);
  }

  /**
   * C-MZ1 MZ-6 Stage A (plan rev 3, 2.4): a step of a world with the switch on. The registered arbiter decides from the step-start state (the frozen published
   * observation, this world for its forks, the harness levels of `actions`), then the step runs with its caps on the arbiter channel. A world driven by an outside
   * arbiter (stepWithArbiterCaps: the arbiter's own lookahead forks) never re-enters here. An A14 divergence is an invariant failure (R27): it throws.
   */
  #arbitratedStep(actions) {
    requireValid(mergeArbiterFactory !== null, "closed_loop.merge_arbitration needs the C-MZ1 arbiter: import research/corridor-merge-arbitration.mjs");
    const { effective, config } = this.#arbitrationSource;
    const step = this.#arbitrationStep;
    const levels = parseSpeedCaps(actions.speed_caps ?? [], "speed cap");
    // A6: the arbiter decides at a step whose start has a body on an arbitrated zone's approach or target lane (the frozen copy exists exactly then); otherwise the
    // step has no region problem, and the session only mirrors what an empty arbitration would do (idle: every plan dropped, the levels and despawns recorded)
    const engaged = this.#arbitrationObservation !== null;
    let frame;
    if (engaged) {
      this.#arbitration ??= mergeArbiterFactory.create({ effective, config, previous: this.#arbitrationObservation.agents });
      const { arbiterCaps, members } = this.#arbitration.decide(this, step, levels, actions.arrivals ?? []);
      frame = this.stepWithArbiterCaps(actions, arbiterCaps, members ?? null);
    } else frame = this.stepWithArbiterCaps(actions, new Map());
    this.#arbitrationStep = step + 1;
    const near = this.#nearArbitration(config, frame.observation);
    this.#arbitrationObservation = near ? deepFreeze(structuredClone(frame.observation)) : null;
    if (engaged) {
      // the session reads frozen copies only (S4): the caller holds `frame` and may mutate it. Without a body near a zone the next step is idle and the session's
      // previous observation is replaced before it is read again (idle `next`), so the frame is passed as it is, before the caller has it
      const published = near ? { events: structuredClone(frame.events), done: frame.done, observation: this.#arbitrationObservation } : frame;
      const { divergence } = this.#arbitration.observe(step, near ? deepFreeze(published) : published, levels);
      requireValid(!divergence, `C-MZ1 A14 (R27): the live frame diverged from the committed plan's lookahead at arbitration step ${step}: ${JSON.stringify(divergence)}`);
    } else this.#arbitration?.idle(step, levels, frame.events.filter(event => event.type === "despawn").map(event => event.agent_id), this.#arbitrationObservation?.agents ?? null);
    return frame;
  }

  /** A6: whether a body is on an arbitrated zone's approach or target lane (`config.lanes`). */
  #nearArbitration(config, observation) {
    const lanes = config.lanes;
    return observation.agents.some(agent => lanes.includes(agent.lane_id));
  }

  /** C-MZ1 MZ-6 A6: the route lane ids of every active body (frozen copies, by id), for the arbiter's scene. Read-only; reads no tick. */
  arbiterRouteLaneIds() {
    return new Map(this.#agents.map(agent => [agent.id, Object.freeze([...agent.route.laneIds])]));
  }


  /**
   * C-MZ1 MZ-6 Stage B (B3; spec 5.7 (3), (4) and section 8): the visibility boundary.
   *  1. Each member on the road (no lane change, waiting area or parking) gets its one-step sweep pre-written: [step-start rear, front_1], front_1 = front +
   *     next * dt with next = min(hi, max(lo, cap)) = the free speed min(cruise, v + a dt), the speed braking at capability max(0, v - b dt) and the step's caps
   *     (motion caps, driver response, failure, merge yield), so front_1 = max(min(hi_1, cap), lo_1). Its metadata: the lo_1 speed, the capability as braking,
   *     the step-start offset and width (occupy).
   *  2. Occupancy is packed sorted by (from, owner key): the 1b-AG key of a body (earliest request tick, then the id), after every body (rows without an agent:
   *     by id) (repackRoadOccupancy).
   *  3. `visible_n` per segment is recorded; members read only rows below it (VISIBILITY: roomAhead, the native route query and the batch's VisibleLimit).
   */
  #jacobiBoundary(agents, motion, motionCaps, trackLeader, occupancyFiltering) {
    const { dt, occupied } = motion;
    const members = this.#arbiterMembers;
    for (const agent of agents) {
      if (!members.has(agent.id) || agent.laneChange || agent.waitingArea || agent.parking) continue;
      const braking = capabilityOf(agent, drivingEnvironment(agent, motion, agent.offset_m ?? 0, 0).grip, motion.legacy);
      const lo = Math.max(0, agent.speed - braking * dt);
      const hi = Math.min(agent.cruise, agent.speed + agent.profile.acceleration * dt);
      const cap = Math.min(motionCaps?.get(agent.id) ?? Infinity, this.#driverResponse?.caps?.get(agent.id) ?? Infinity,
        agent.vehicleFailure?.max_speed_mps ?? Infinity, motion.mergeYieldCaps?.get(agent.id) ?? Infinity);
      const next = Math.min(hi, Math.max(lo, cap)), half = agent.profile.length / 2;
      const sweep = { ...agent, speed: lo, profile: { ...agent.profile, braking } };
      occupy(occupied, sweep, agent.position - half, agent.position + half + next * dt, occupancyFiltering, undefined, trackLeader, false, motion.legacy);
    }
    const byId = new Map(agents.map(agent => [agent.id, agent]));
    // the owner key: the 1b-AG request order of a body (compareRequestOrder: earliest request tick, then the id); rows without an agent after the bodies, by id
    repackRoadOccupancy(occupied, (a, b) => {
      if (a.from !== b.from) return a.from - b.from;
      const [ka, kb] = [byId.get(a.id), byId.get(b.id)];
      if (ka && kb) return compareRequestOrder(ka, kb);
      if (ka || kb) return ka ? -1 : 1;
      const [ia, ib] = [String(a.id), String(b.id)];
      return ia < ib ? -1 : Number(ia !== ib);
    });
    const visible = new Map([...occupied].map(([segment, intervals]) => [segment, intervals.length]));
    motion.members = new Map([...members].filter(id => byId.has(id)).map(id => [id, visible]));
    motion.rowsRead = this.#arbitrationRowsRead;
    VISIBILITY.set(occupied, { members: motion.members, rowsRead: this.#arbitrationRowsRead });
  }

  #plainStep(actions) {
    if (this.#controlState === null) return this.#advance(actions);
    // G27 1b D1: the controls are shared with a fork, so this world's single-lane and junction state is loaded for its step and stored after it
    importControlState(this.#scenario.controls, this.#controlState);
    try {
      return this.#advance(actions);
    } finally {
      this.#controlState = exportControlState(this.#scenario.controls);
    }
  }

  #advance(actions) {
    requireValid(this.#scenario && this.#tick < this.#scenario.duration, "Call reset before stepping the corridor");
    const { dt, duration, weather, walkers, crossingMovements, trackedMovements, filtering, reservedIds,
      mergeGuard, leaderHeadway, laneChanges, pathConflicts, queueStart, redEntryBehavior, stopCompliance, yellowCommitment, roadsideStops, projectDisabled,
      projectObject, boundary, emergencyResponse, emergencyPassage, emergencySignalPlan, occupancyFiltering, driverProfiles, driverResponse } = this.#scenario;
    const tick = this.#tick + 1;
    const incoming = [];
    let incomingPedestrians;
    let receivingSlots;
    let receivingByAgent;
    let signalOverrides;
    let speedCaps;
    let pedestrianSpeedCaps;
    let laneChangeRequests;
    let vehicleFailures;
    let vehicleRepairs;
    let update;
    let emergencyUpdates;
    let knownResponderIds;
    let boxCleared = [];
    try {
      let arrivals;
      let pedestrianArrivals = [];
      let pedestrianIncidents = [];
      let physics;
      if (boundary) {
        ({ arrivals, pedestrianArrivals, pedestrianIncidents, receivingSlots, receivingByAgent, signalOverrides, physics, speedCaps, pedestrianSpeedCaps, laneChangeRequests,
          vehicleFailures, vehicleRepairs } = boundary(actions, tick));
        for (const [id, { state }] of signalOverrides) this.#scenario.controls.requireBoundSignal(id, state, true);
        if (speedCaps.size) {
          const active = new Set(this.#agents.map(agent => agent.id));
          for (const id of speedCaps.keys()) requireValid(active.has(id), `Speed cap requires an active traffic vehicle: ${id}`);
        }
        if (pedestrianSpeedCaps.size) {
          const walking = new Set(walkers?.policyInputs().map(row => row.agent_id));
          for (const id of pedestrianSpeedCaps.keys()) requireValid(walking.has(id),
            `Pedestrian speed cap requires an active walking agent: ${id}`);
        }
        if (laneChangeRequests.size) {
          const active = new Set(this.#agents.map(agent => agent.id));
          for (const id of laneChangeRequests.keys()) {
            requireValid(active.has(id) && !vehicleFailures.has(id) && !vehicleRepairs.has(id),
              `Lane-change request requires an active vehicle without a conflicting fault command: ${id}`);
          }
        }
        for (const id of vehicleFailures.keys()) {
          const active = this.#agents.find(agent => agent.id === id);
          requireValid(active && !active.vehicleFailure && !active.parking, `Vehicle failure requires an active traffic vehicle without a pending failure: ${id}`);
        }
        for (const id of vehicleRepairs) {
          const active = this.#agents.find(agent => agent.id === id);
          requireValid(active?.vehicleFailure?.state === "awaiting_recovery", `Vehicle repair requires a stopped faulty traffic vehicle: ${id}`);
        }
      }
      else {
        // AV P2 D1a/D1b: a migrating external-flow world (the hybrid's inner micro world) also accepts speed caps, lane-change
        // requests and physics, with the synchronous boundary's row format and checks. Absent keys leave the old path unchanged.
        const passThrough = reservedIds && this.#scenario.supportsMigration;
        requireValid(isRecord(actions) && (reservedIds ? Object.keys(actions).every(key => key === "arrivals" || key === "receiving_slots" ||
          passThrough && (key === "speed_caps" || key === "lane_change_requests" || key === "physics")) :
          Object.keys(actions).length === 0), reservedIds ? "Invalid external flow actions" : "The rule-controlled corridor requires empty actions");
        ({ arrivals = [], receiving_slots: receivingSlots, physics } = actions);
        // Ruling T0-R4: only obstacle-style physics, whose actors hasPhysicalActors() tracks. Returns, road incidents, surface
        // patches, contacts, faults and pedestrians need state the C-150 guard does not cover; they belong to AV P3 / D2.
        requireValid(physics === undefined || isRecord(physics) && Object.keys(physics).every(key =>
          key === "disabled" || key === "moving" || key === "objects" || key === "cleared" || key === "cleared_objects"),
        "External-flow physics accepts only disabled, moving, objects, cleared and cleared_objects (other keys: AV P3 / D2)");
        // Parse every key before the active checks, in the synchronous boundary's order (corridor-boundary.mjs parse()).
        if (actions.speed_caps !== undefined) speedCaps = parseSpeedCaps(actions.speed_caps, "speed cap");
        if (actions.lane_change_requests !== undefined) laneChangeRequests = parseLaneChangeRequests(actions.lane_change_requests);
        if (speedCaps?.size) {
          const active = new Set(this.#agents.map(agent => agent.id));
          for (const id of speedCaps.keys()) requireValid(active.has(id), `Speed cap requires an active traffic vehicle: ${id}`);
        }
        if (laneChangeRequests?.size) {
          const active = new Set(this.#agents.map(agent => agent.id));
          // No vehicle failure or repair commands exist in this branch, so only the active-vehicle half of the check applies.
          for (const id of laneChangeRequests.keys()) {
            requireValid(active.has(id), `Lane-change request requires an active vehicle without a conflicting fault command: ${id}`);
          }
        }
      }
      requireValid(receivingSlots === undefined || (Number.isSafeInteger(receivingSlots) && receivingSlots >= 0), "Invalid receiving slots");
      if (reservedIds) {
        const ids = indexIds(arrivals, "external arrival");
        for (const row of arrivals) incoming.push(this.#prepareExternalRequest(row, tick));
        const pedestrianIds = indexIds(pedestrianArrivals, "external pedestrian arrival");
        const incidentIds = indexIds(pedestrianIncidents, "external pedestrian incident arrival");
        for (const { id, crossing_visit: visit = 1 } of pedestrianArrivals) {
          const prior = this.#pedestrianVisits?.get(id);
          const validVisit = prior?.cleared ? visit === prior.visit + 1 : visit === 1 && !reservedIds.has(id);
          requireValid(!ids.has(id) && validVisit, `Duplicate external arrival ID or invalid pedestrian visit: ${id}`);
        }
        for (const id of incidentIds) requireValid(!ids.has(id) && !pedestrianIds.has(id) &&
          (!reservedIds.has(id) || this.#pedestrianVisits?.get(id)?.cleared), `Duplicate pedestrian incident arrival: ${id}`);
        if (pedestrianArrivals.length) {
          requireValid(walkers, "Pedestrian boundary arrivals require a crosswalk");
          incomingPedestrians = walkers.prepareBoundaryArrivals(pedestrianArrivals);
        }
        if (emergencyResponse || actions.emergency_signals !== undefined) {
          const knownRoles = new Map();
          const registerRole = ({ id, response }) => { if (response) knownRoles.set(id, response.response_role); };
          this.#agents.forEach(registerRole);
          incoming.forEach(registerRole);
          for (const { requests, head } of this.#queues.values()) {
            for (let index = head; index < requests.length; index++) registerRole(requests[index]);
          }
          const { requests } = this.#scenario;
          for (let index = this.#cursor; index < requests.length && requests[index].tick <= tick; index++) registerRole(requests[index]);
          emergencyUpdates = prepareEmergencyUpdates(actions.emergency_signals, knownRoles, emergencyResponse);
          knownResponderIds = new Set(knownRoles.keys());
        }
        for (const id of receivingByAgent?.keys() ?? []) {
          requireValid(ids.has(id) || reservedIds.has(id), `Unknown receiving group agent: ${id}`);
        }
        // M-3 (1b-AE): a box contact (ruling 1b-AH) has no road row; its incident id is cleared here, and the other ids go to the road incident feed
        if (Array.isArray(physics?.cleared_road_incidents) && this.#boxBlocks.size) {
          boxCleared = physics.cleared_road_incidents.filter(id => this.#boxBlocks.has(id) && !this.#road.rows.has(id));
          if (boxCleared.length) {
            requireValid(new Set(boxCleared).size === boxCleared.length, "Invalid road incident clearance");
            physics = { ...physics, cleared_road_incidents: physics.cleared_road_incidents.filter(id => !boxCleared.includes(id)) };
          }
        }
        if (physics !== undefined || incidentIds.size || [...this.#physicalActors.values()].some(({ actor }) => actor.physics_state === "moving")) {
          update = preparePhysicsFeed(physics === undefined ? {} : physics, { active: this.#agents, prior: this.#physicalActors,
            reserved: reservedIds, incoming: pedestrianIds.size || incidentIds.size ? new Set([...ids, ...pedestrianIds, ...incidentIds]) : ids,
            detached: this.#detached, separatedRiders: this.#separatedRiders,
            surface: this.#surface, road: this.#road, lanes: this.#scenario.laneWidths, buildRoute: this.#scenario.buildRoute,
            roadsideStops, pedestrianAgents: () => walkers?.observe().agents ?? [], pedestrianIncidents, snapshot: agent => snapshot(agent, true),
            project: projectDisabled, projectObject, tick, step: this.#scenario.step, preparePedestrianReturn: actor => walkers.prepareReturn(actor),
            prepareReturn: (row, record, road) => preparePhysicsReturn(row, record,
              trafficAt(this.#scenario, tick, signalOverrides, road.byLane).closed, this.#scenario) });
          for (const id of update.toDisable) knownResponderIds?.delete(id);
          if (speedCaps?.size) {
            for (const id of speedCaps.keys()) requireValid(!update.toDisable.has(id), `Speed cap conflicts with physics takeover: ${id}`);
          }
          for (const id of laneChangeRequests?.keys() ?? []) {
            requireValid(!update.toDisable.has(id), `Lane-change request conflicts with physics takeover: ${id}`);
          }
          for (const id of pedestrianSpeedCaps?.keys() ?? []) {
            requireValid(!update.pedestrianTakeovers.has(id), `Pedestrian speed cap conflicts with physics takeover: ${id}`);
          }
          for (const id of vehicleFailures?.keys() ?? []) {
            requireValid(!update.toDisable.has(id), `Vehicle failure conflicts with physics takeover: ${id}`);
          }
          for (const id of vehicleRepairs ?? []) {
            requireValid(!update.toDisable.has(id), `Vehicle repair conflicts with physics takeover: ${id}`);
          }
          for (const id of update.objectIds) reservedIds.add(id);
          for (const part of update.issued) this.#detached.add(part);
          for (const id of update.newRiders) reservedIds.add(id);
          for (const seat of update.issuedRiders) this.#separatedRiders.add(seat);
        }
        for (const id of ids) reservedIds.add(id);
        if (pedestrianIds.size || incidentIds.size) this.#pedestrianVisits ??= new Map();
        for (const { id, crossing_visit: visit = 1 } of pedestrianArrivals) {
          reservedIds.add(id);
          this.#pedestrianVisits.set(id, { visit, cleared: false });
        }
        for (const id of incidentIds) {
          reservedIds.add(id);
          this.#pedestrianVisits.set(id, { visit: this.#pedestrianVisits.get(id)?.visit ?? 0, cleared: false });
        }
      }
    } catch (error) {
      if (boundary) throw new InvalidBoundaryAction(error.message, { cause: error });
      throw error;
    }
    // C-MZ1 MZ-6 (plan rev 3, 2.2): one motion-cap map, min(harness, arbiter), after validation; every consumer of the harness caps below reads it
    const arbiterCaps = this.#arbiterCaps;
    let motionCaps = speedCaps;
    if (arbiterCaps?.size) {
      const controlled = new Set(this.#agents.filter(agent => !update?.toDisable?.has(agent.id)).map(agent => agent.id));
      motionCaps = new Map(speedCaps ?? []);
      for (const [id, cap] of arbiterCaps) {
        if (!controlled.has(id)) { this.#arbitrationIgnored.push({ agent_id: id }); continue; }
        motionCaps.set(id, Math.min(motionCaps.get(id) ?? Infinity, cap));
      }
    }
    const { permitted, forecastPriorityApproaches, allWayStops, taiwanJunctions, singleLane, railControl,
      hasStopControls, hasFlashingYellow, hasYieldApproachLimit } = this.#scenario.controls;
    const events = update?.events ?? [];
    for (const id of boxCleared) {
      const { movement_ids } = this.#boxBlocks.get(id);
      this.#boxBlocks.delete(id);
      for (const [key, record] of this.#contactIncidents) if (record.incident_id === id) this.#contactIncidents.delete(key);
      events.push({ type: "road_incident_cleared", incident_id: id, kind: "obstruction", lane_ids: [], movement_ids: [...movement_ids] });
    }
    if (update) this.#surface = update.surface;
    let decisionTraffic = this.#traffic;
    if (update && update.road !== this.#road) {
      this.#road = update.road;
      // cleared: the pair may touch again (M-4: a box contact has no road row; its key goes with its box block)
      for (const [key, record] of this.#contactIncidents) if (!this.#road.rows.has(record.incident_id) && !this.#boxBlocks.has(record.incident_id)) this.#contactIncidents.delete(key);
      for (const [id, incidents] of this.#incidentPairs) { // C-58 state ruling: a cleared incident drops its pairs
        for (const incident of incidents) if (!this.#road.rows.has(incident)) incidents.delete(incident);
        if (!incidents.size) this.#incidentPairs.delete(id);
      }
      this.#detours = new WeakMap();
      const { closed } = this.#scenario.controls.at(this.#tick);
      for (const lane of this.#road.byLane.keys()) closed.add(lane);
      // C-IN1 (a): the incident closures come from the same incident state as `closed` (trafficAt sets them only on the next tick's traffic)
      decisionTraffic = { ...this.#traffic, closed, ...(!this.#scenario.legacy && { incidentClosed: this.#road.byLane }) };
    }
    // ruling C-PI3 ("off"): a car-person contact the physics feed confirms is one contact incident and one counted collision of that pair (1b-AK, R24, U8)
    if (update && !this.#scenario.legacy && this.#confirmPersonContacts(update.events, tick, walkers, update.next)) {
      const { closed } = this.#scenario.controls.at(this.#tick);
      for (const lane of this.#road.byLane.keys()) closed.add(lane);
      decisionTraffic = { ...this.#traffic, closed };
    }
    const nextTraffic = trafficAt(this.#scenario, tick, signalOverrides, this.#road.byLane);
    if (update?.changed) {
      for (const agent of this.#agents) if (update.toDisable.has(agent.id)) {
        interruptTransit(agent, "physics_takeover", events);
        if (agent.waitingArea) events.push(waitingAreaEvent("box_interrupted", agent.id, agent.waitingArea, { reason: "physics_takeover" }));
      }
      this.#physicalActors = update.next;
      this.#agents = [...this.#agents.filter(agent => !update.toDisable.has(agent.id)), ...update.returning.values()];
      walkers?.takeOver(update.pedestrianTakeovers);
      walkers?.discardSuspended(update.pedestrianCleared);
    }
    const endpointObstacles = [...this.#physicalActors.values()];
    const physicalObstacles = update?.trafficObstacles ?? endpointObstacles;
    if (walkers && update?.changed) {
      walkers.setDisabledRanges(physicalObstacles.length
        ? (route, { halfWidth, height }) => projectRoadsideStops(route, physicalObstacles, halfWidth, height) : undefined);
    }
    const occupied = beginRoadOccupancy(this.#road.occupied, this.#nativeRoadOccupancy);
    const reservations = new Map();
    if (singleLane) {
      for (const [segment, intervals] of this.#road.occupied) {
        const lane = segment.location.lane_id;
        if (this.#road.byLane.has(lane)) continue;
        for (const interval of intervals) singleLane.reserveLaneObstacle(lane, interval, reservations);
      }
    }
    const stops = physicalObstacles.length ? [...roadsideStops, ...physicalObstacles] : roadsideStops;
    for (const { actor, clearTick, occupied: intervals } of stops) {
      if (clearTick !== undefined && clearTick <= tick) {
        if (clearTick === tick) events.push({ type: "roadside_stop_cleared", agent_id: actor.id, agent_type: actor.type, lane_id: actor.lane_id,
          roadside_stop_kind: actor.roadside_stop_kind });
        continue;
      }
      for (const { segment, interval } of intervals) {
        appendRoadOccupancy(occupied, segment, interval);
        singleLane?.reserveLaneObstacle(segment.location.lane_id, interval, reservations);
      }
    }
    if (!this.#scenario.legacy) this.#projectDivergeBodies(occupied);
    const mergeOwners = mergeGuard && new Map();
    const pathOwners = pathConflicts && new Map();
    mergeGuard?.clearRanks();
    pathConflicts?.clearRanks();
    const motion = { legacy: this.#scenario.legacy, dt, tick: this.#tick, weather, signalSetbackFor: this.#scenario.signalSetbackFor, surface: this.#surface,
      turnRestricted: this.#scenario.turnRestricted,
      roadLimits: effectiveRoadLimits(this.#scenario.postedLimits, this.#road.limits), filtering, traffic: decisionTraffic,
      occupied, permits: permitted, reservations, movementClearances: this.#scenario.movementClearances,
      movementProgress: this.#scenario.movementClearances ? new Map() : undefined,
      followerExitLengths: this.#scenario.controls.hasFollowerExitReservations ? new Map() : undefined,
      followerExitCredits: this.#scenario.controls.hasFollowerExitCredits ? new Map() : undefined,
      trackedMovements, crossingMovements, blockedCrossings: new Set(), receivingSlots, receivingByAgent, mergeGuard, mergeOwners, leaderHeadway,
      leaderHeadwayForSpeed: this.#scenario.leaderHeadwayForSpeed,
      pathConflicts, pathOwners, queueStart, redEntryBehavior, stopCompliance, yellowCommitment, hasStopControls, hasFlashingYellow, hasYieldApproachLimit,
      taiwanJunctions, singleLane,
      railControl, railCrossings: nextTraffic.railCrossings, railOccupants: railControl && new Map(),
      hasRoadsideStops: stops.length > 0 || this.#road.rows.size > 0 };
    motion.occupancyFiltering = occupancyFiltering;
    if (!motion.legacy) this.#prepareYellowGo(motion); // R25
    if (!motion.legacy) Object.assign(motion, { incidentPairs: this.#incidentPairs }); // M-3, C-58 state ruling
    motion.seamFiltering = this.#scenario.seamFiltering;
    motion.emergencyPassageSettings = emergencyPassage;
    motion.waitingAreas = this.#scenario.waitingAreas;
    motion.waitingAreaClaims = motion.waitingAreas?.claims(this.#agents);
    const { buildRoute, network, emergencyPullovers, mergeClearances, laneWidths } = this.#scenario;
    let claimedRefuges;
    const berthFree = (lane, rear, front) => {
      if (claimedRefuges.has(lane)) return false;
      const { segment } = buildRoute([lane]).parts[0];
      if (occupied.get(segment)?.some(row => row.from < front && row.until > rear)) return false;
      return !this.#agents.some(other => {
        const part = routePartAt(other.route, other.position);
        const center = other.position - part.offset;
        const half = other.profile.length / 2;
        return part.segment === segment && center + half > rear && center - half < front;
      });
    };
    const planRefuge = (agent, cap) => {
      claimedRefuges ??= new Set(this.#agents.flatMap(row => row.vehicleFailure?.refuge_lane_id ? [row.vehicleFailure.refuge_lane_id] : []));
      return planVehicleFailure(agent, cap, emergencyPullovers, {
        buildRoute, network, mergeGuard, laneChanges, laneWidths, closed: nextTraffic.closed, dt, legacy: motion.legacy,
        grip: motionGripAt(motion, snapshot(agent).position_m),
        canUseRoute: route => motion.waitingAreas?.supportsRoute(route, agent.type, agent.profile) !== false,
        berthFree, canStopInRefuge: (lane, rear) => rear >= (mergeClearances.get(lane) ?? 0),
      });
    };
    const { congestionRouting, postedLimits } = this.#scenario;
    const blockedQueueLanes = congestionRouting?.delayModel === "scheduled-clearance" &&
      this.#tick % congestionRouting.intervalTicks === 0 ? new Set() : null;
    const laneDelays = congestionRouting && this.#tick % congestionRouting.intervalTicks === 0 ?
      sampleLaneDelays(this.#agents, postedLimits, congestionRouting.headway, blockedQueueLanes) : null;
    const clearanceByLane = blockedQueueLanes && this.#scenario.controls.forecastQueueClearances(laneDelays, blockedQueueLanes,
      decisionTraffic, signalOverrides, this.#tick, dt);
    if (this.#boxBlocks.size) { // cleared: every vehicle of the contact has left (cleared or removed through the rescue and tow flow)
      const present = new Set([...this.#agents.map(agent => agent.id), ...this.#physicalActors.keys()]);
      for (const [id, block] of this.#boxBlocks) if (!block.vehicle_ids.some(vehicle => present.has(vehicle))) {
        this.#boxBlocks.delete(id);
        // M-4: a box contact with no road row loses its dedup key with its block
        for (const [key, record] of this.#contactIncidents) if (record.incident_id === id && !this.#road.rows.has(id)) this.#contactIncidents.delete(key);
      }
    }
    motion.boxBlocked = this.#boxBlocks.size ? new Set([...this.#boxBlocks.values()].flatMap(block => block.movement_ids)) : undefined;
    let agents = this.#agents.map(agent => {
      if (this.#road.occupied.size || agent.roadIncidentIds?.length) {
        const roadIncidentIds = overlappingRoadIncidents(agent, this.#road.occupied);
        const entered = roadIncidentIds.filter(id => !agent.roadIncidentIds?.includes(id));
        if (entered.length) events.push({ type: "road_incident_exposure", agent_id: agent.id, incident_ids: entered });
        if (entered.length && !motion.legacy) this.#recordExposure(agent, entered, events, motion);
        agent = { ...agent, roadIncidentIds };
      }
      if (this.#boxBlocks.size) { // ruling 1b-AH: the vehicles of a box contact are held like vehicles in a road incident (C-58) until it is cleared
        const held = [...this.#boxBlocks].filter(([, block]) => block.vehicle_ids.includes(agent.id)).map(([id]) => id);
        if (held.length) agent = { ...agent, roadIncidentIds: [...new Set([...(agent.roadIncidentIds ?? []), ...held])].sort() };
      }
      if (vehicleFailures?.has(agent.id)) {
        const planned = planRefuge(interruptTransit(agent, "vehicle_failure", events), vehicleFailures.get(agent.id));
        const { vehicleFailure } = planned;
        if (vehicleFailure.refuge_lane_id) claimedRefuges.add(vehicleFailure.refuge_lane_id);
        events.push({ type: "vehicle_failure", agent_id: agent.id, ...failureObservation(vehicleFailure) });
        return planned;
      }
      const failure = agent.vehicleFailure;
      if (failure?.state === "seeking_refuge" && !agent.laneChange) {
        const blockage = findRefugeBlockage(agent, nextTraffic.closed, endpointObstacles, buildRoute);
        if (blockage) {
          if (tick >= (failure.nextRefugeSearchTick ?? 0) || failure.refugeBlockage?.reason !== blockage.reason) {
            const planned = planRefuge(agent, failure.max_speed_mps);
            if (planned.vehicleFailure.refuge_lane_id) {
              claimedRefuges.delete(failure.refuge_lane_id);
              claimedRefuges.add(planned.vehicleFailure.refuge_lane_id);
              events.push({ type: "vehicle_failure_replanned", agent_id: agent.id, previous_pullover_id: failure.pullover_id,
                ...blockage, ...failureObservation(planned.vehicleFailure) });
              return planned;
            }
            return { ...agent, vehicleFailure: { ...failure, refugeBlockage: blockage, nextRefugeSearchTick: tick + Math.ceil(1 / dt) } };
          }
        } else if (failure.refugeBlockage) {
          agent = { ...agent, vehicleFailure: { ...failure, refugeBlockage: undefined, nextRefugeSearchTick: undefined } };
        }
      }
      if (vehicleRepairs?.has(agent.id)) {
        agent = { ...agent, vehicleFailure: { ...agent.vehicleFailure, state: "awaiting_route" } };
        events.push({ type: "vehicle_repair", agent_id: agent.id, ...failureObservation(agent.vehicleFailure) });
      }
      if (agent.vehicleFailure?.state === "awaiting_route") {
        const route = repairContinuation(agent, nextTraffic.closed, this.#scenario);
        if (route) {
          events.push({ type: "vehicle_reentry", agent_id: agent.id, ...recoveryLocation(agent),
            end_lane_id: route.laneIds.at(-1), ...(agent.vehicleFailure.pullover_id && { pullover_id: agent.vehicleFailure.pullover_id }) });
          return { ...agent, route, vehicleFailure: undefined };
        }
      }
      if (agent.vehicleFailure || agent.roadIncidentIds?.length) return agent;
      const routed = reroute(agent, decisionTraffic.closed, this.#scenario, this.#detours, events);
      return laneDelays && routed === agent ? rerouteAroundQueue(agent, this.#scenario, decisionTraffic.closed,
        laneDelays, clearanceByLane, this.#tick, events) : routed;
    });
    agents = chooseWaitingAreaQueues(agents, this.#scenario, motion, events);
    agents = planWaitingTransfers(agents, this.#scenario, motion, stops, events);
    if (emergencyResponse) {
      const actorPoses = agents.map(agent => snapshot(agent));
      const driverVisibility = this.#scenario.driverVisibility;
      const sampled = driverVisibility?.sample({ tick, time_ns: tick * this.#scenario.step, agents: actorPoses,
        physics_objects: endpointObstacles.map(row => row.actor) }, weather ?? undefined) ?? [];
      const visualStatus = new Map(sampled.map(row => [row.agent_id, new Map(row.targets.map(target => [target.target_id, target.status]))]));
      this.#emergency = advanceEmergencyResponse(emergencyResponse, this.#emergency, emergencyUpdates, actorPoses, tick, events, {
        signalIds: knownResponderIds,
        visible: (driver, source) => {
          const status = visualStatus.get(driver.id)?.get(source.id);
          return status === undefined ? (weather?.opticalTransmission(driver.position_m, source.position_m, tick) ?? 1) >= 0.05
            : status === "visible";
        },
      });
      if (emergencyPassage) motion.emergencyPassage = emergencyPassage.plan(agents, {
        closed: nextTraffic.closed, laneChangeOptions: agent => laneChanges?.policyOptions(agent) ?? [],
        signals: this.#emergency.signals, readyByDriver: this.#emergency.readyByDriver,
      });
    }
    const trackLeader = leaderHeadway !== null || laneChanges !== null || driverProfiles !== null;
    const occupyInitial = initialOccupancyBatch(occupied, agents, occupancyFiltering, emergencyPassage != null);
    const reserveInitial = (vehicle, segment, from, until, kind, min, max, center) =>
      reserveOccupancy(occupied, trackLeader, vehicle, segment, from, until, kind, min, max, center, this.#scenario.legacy);
    if (!this.#scenario.legacy && (mergeGuard || pathConflicts)) {
      // Ruling 1b-AF (I-4), "off": a vehicle that took a region by overrunning in an earlier step keeps it (durable); the other co-occupants reserve by the one
      // comparator of ruling 1b-AG (earliest request tick, then lower id), not in processing order.
      const held = new Map(agents.map(agent => [agent.id, agent]));
      const first = [...this.#regionOwners.merge, ...this.#regionOwners.path].map(([, id]) => held.get(id)).filter(Boolean);
      const queue = [...new Set([...first, ...agents.toSorted((a, b) => mergeGuard?.compareContenders(undefined, a, b) ??
        ((a.originalRequestTick ?? a.tick) - (b.originalRequestTick ?? b.tick) || (a.id < b.id ? -1 : Number(a.id !== b.id))))])];
      const rebuild = { rebuild: true };
      const durable = new Set(first.map(agent => agent.id));
      for (const agent of queue) {
        if (agent.waitingArea?.transfer) continue; // reserveWaitingTransfer skips the reservations below for it
        const half = agent.profile.length / 2;
        const mode = durable.has(agent.id) ? { rebuild: true, keep: true } : rebuild; // the owner stays an overrun owner for as long as it is inside the region
        mergeGuard?.reserve(mergeOwners, agent, agent.position - half, agent.position + half, undefined, undefined, mode);
        pathConflicts?.reserve(pathOwners, agent, agent.position, agent.position, mode);
      }
    }
    for (const [order, agent] of agents.entries()) {
      if (reserveWaitingTransfer(occupied, agent)) continue;
      const half = agent.profile.length / 2;
      if (occupyInitial) occupyInitial(order, reserveInitial);
      else if (agent.laneChange) occupyLaneChange(occupied, agent, agent.position, occupancyFiltering, trackLeader, emergencyPassage != null, this.#scenario.legacy);
      else {
        const waitingExtent = waitingAreaExtent(agent.waitingArea, half);
        occupy(occupied, agent, agent.position - waitingExtent, agent.position + waitingExtent, occupancyFiltering, undefined, trackLeader, false, this.#scenario.legacy);
      }
      if (agent.emergencyLateral) reserveEmergencySeam(occupied, agent.emergencyLateral, agent, agent.position, agent.offset_m ?? 0);
      if (agent.seamFiltering) reserveEmergencySeam(occupied, agent.seamFiltering, agent, agent.position, agent.offset_m);
      if (motion.legacy) {
        mergeGuard?.reserve(mergeOwners, agent, agent.position - half, agent.position + half);
        pathConflicts?.reserve(pathOwners, agent, agent.position, agent.position);
      }
      reserveCrossings(agent, agent.position, agent.position, motion);
      recordFollowerExitCredit(agent, motion);
    }
    for (const released of motion.followerExitCredits?.values() ?? []) released.sort((a, b) => a.rear - b.rear);
    if (!motion.legacy) motion.aheadReserve = aheadReserves(agents); // R12, U3: once per tick, start-of-tick positions
    if (!motion.legacy && agents.some(agent => routeBends(agent.route))) { // F2 round 7 (5a): start-of-tick bodies; none on a straight network
      motion.cornerFollowers = cornerFollowers(occupied, agents);
      if (motion.cornerFollowers.size) motion.cornerBodies = new Map(agents.map(agent => [agent.id, agent]));
    }
    const pedestrianPace = pedestrianSpeedCaps?.size ? new Map(Array.from(pedestrianSpeedCaps,
      ([id, requested_speed_cap_mps]) => [id, { requested_speed_cap_mps, distance_m: 0 }])) : undefined;
    if (walkers) {
      const resumed = new Set();
      for (const plan of update?.pedestrianReturns ?? []) {
        const id = plan.walker.pedestrian.id;
        const vehicleMovements = new Set([...reservations].filter(([, owners]) =>
          [...owners].some(owner => owner !== id && !resumed.has(owner))).map(([move]) => move));
        if (walkers.resume(plan, { tick, vehicleMovements, events })) {
          this.#physicalActors.delete(id);
          resumed.add(id);
        }
      }
      // Keep the old body reserved for the road through the transition step, while removing it from the walking column.
      if (resumed.size) {
        const swept = physicalObstacles.filter(({ actor }) => this.#physicalActors.has(actor.id));
        walkers.setDisabledRanges(swept.length ?
          (route, { halfWidth, height }) => projectRoadsideStops(route, swept, halfWidth, height) : undefined);
      }
      const vehicleMovements = resumed.size ? new Set([...reservations].filter(([, owners]) =>
        [...owners].some(owner => !resumed.has(owner))).map(([move]) => move)) : new Set(reservations.keys());
      // P-Q4: the movements whose vehicle's pedestrian_crossing_overrun is recorded and which that vehicle still holds
      for (const [movement, ids] of this.#crossingOverruns) {
        for (const id of ids) if (!reservations.get(movement)?.has(id)) ids.delete(id);
        if (!ids.size) this.#crossingOverruns.delete(movement);
      }
      const beforeWalkers = motion.legacy ? undefined : new Map(walkers.observe().agents.filter(row => row.crosswalk_id !== undefined).map(row => [row.id, row]));
      motion.blockedCrossings = walkers.step({
        tick: this.#tick + 1, dt, signals: this.#traffic.signals, vehicleMovements, events, paceById: pedestrianPace,
        boundaryArrivals: incomingPedestrians, overrunMovements: new Set(this.#crossingOverruns.keys()), vehiclesOf: movement => reservations.get(movement) ?? [],
        gapAccepts: motion.legacy ? undefined : (movement, standing) => walkerGapAccepted(agents, motion, projectObject, movement, standing),
        // C-AK1: the vehicle bodies a walker must not step into (their step-start footprints)
        // review P (C-1 variant): with the movements still ahead of each body (their exit beyond its rear), which a walker it holds does not lock
        vehicleBodies: motion.legacy ? undefined : agents.map(agent => {
          const pose = snapshot(agent), rear = agent.position - agent.profile.length / 2;
          return { body: footprint(pose), z: pose.position_m[2],
            movements: new Set(agent.route.transitions.filter(row => row.exit > rear).map(row => row.movementId)) };
        }),
      });
      motion.walkerApproaches = walkers.approachForecast?.(dt);
      if (!motion.legacy) {
        this.#projectWalkers(walkers, beforeWalkers, occupied, motion, projectObject);
        this.#recordRunnerOnsets(agents, motion);
      }
      if (update?.trafficObstacles) {
        const endpoints = resumed.size ? [...this.#physicalActors.values()] : endpointObstacles;
        walkers.setDisabledRanges(endpoints.length ?
          (route, { halfWidth, height }) => projectRoadsideStops(route, endpoints, halfWidth, height) : undefined);
      }
    }
    // Walker clearance uses projected footprints. Vehicle approaches reserve the movement.
    for (const { actor, occupied: intervals } of physicalObstacles) {
      for (const { segment, interval } of intervals) {
        const movement = segment.location.movement_id;
        if (!trackedMovements.has(movement)) continue;
        recordMovementOwner(reservations, movement, actor.id);
        // A physical footprint can include its swept pose before a return to the route.
        motion.movementProgress?.get(movement)?.delete(actor.id);
        const crossing = permitted.get(movement)?.railCrossing;
        if (crossing) railControl.recordOccupancy(motion.railOccupants, crossing, movement, actor.id, interval.from, interval.until);
      }
    }
    if (railControl) {
      nextTraffic.railDetectorStreaks = railControl.emitChanges(this.#traffic.railCrossings, nextTraffic.railCrossings,
        motion.railOccupants, tick, events, this.#traffic.railDetectorStreaks);
    }
    if (emergencyResponse) {
      const { signals, readyByDriver } = this.#emergency;
      const mission = agent => signals.get(agent.id);
      const hasPhasePriority = movement => emergencySignalPlan?.byMovement.has(movement);
      const canOverrideRed = (agent, transition) => {
        const group = permitted.get(transition.movementId)?.groupId;
        return mission(agent)?.lights === true && !decisionTraffic.signals[group]?.fail_safe_id;
      };
      const plan = planEmergencyJunctions(agents, permitted, {
        lookahead: Math.max(emergencyResponse.auditory_range_m, emergencyResponse.visual_range_m), tolerance: TOLERANCE,
        isActive: agent => mission(agent)?.active && mission(agent).siren && !agent.vehicleFailure && !agent.roadIncidentIds?.length,
        canOverrideRed: (agent, transition) => !hasPhasePriority(transition.movementId) && canOverrideRed(agent, transition),
        canRequest: (agent, transition, front, distance) => {
          const permit = permitted.get(transition.movementId);
          const state = decisionTraffic.signals[permit?.groupId]?.state;
          const signalAllowsRequest = hasPhasePriority(transition.movementId)
            ? (state === "green" || state === "yellow" || isRed(state)) && canOverrideRed(agent, transition)
            : state === "green" || state === PERMISSIVE_GREEN || (isRed(state) && canOverrideRed(agent, transition));
          return signalAllowsRequest && !nextTraffic.closed.has(transition.nextLane) &&
            roomAhead(occupied, agent, front, distance) >= distance - TOLERANCE &&
            canReceive(motion, agent, transition.entry, transition.exit, permit, transition.movementId);
        },
      });
      motion.emergencyJunction = {
        allowsRed: plan.allowsRed,
        holds: (id, movement) => {
          const blocker = plan.blockerFor(id, movement);
          return blocker !== undefined && !hasPhasePriority(blocker.movementId) &&
            (emergencyResponse.signal_preemption || readyByDriver.get(id)?.includes(blocker.agentId));
        },
      };
      if (emergencySignalPlan) {
        const occupiedMovements = new Set(reservations.keys());
        for (const [segment, intervals] of occupied) {
          if (intervals.length && segment.location.movement_id !== undefined) occupiedMovements.add(segment.location.movement_id);
        }
        const before = this.#emergencySignalPriority;
        const requests = plan.signalRequests().filter(request => signals.get(request.agentId)?.lights);
        const priority = emergencySignalPlan.step(before?.states, { tick, requests, signals: decisionTraffic.signals, occupiedMovements,
          blockedCrossings: motion.blockedCrossings, occupiedCrosswalks: walkers?.occupiedCrosswalks() });
        if (priority.overrides.size) {
          const nextSignals = new Map(signalOverrides);
          for (const [group, indication] of priority.overrides) nextSignals.set(group, indication);
          Object.assign(nextTraffic, trafficAt(this.#scenario, tick, nextSignals, this.#road.byLane));
        }
        for (const row of priority.observations) {
          if (before?.states.get(row.controller_id)?.phase !== row.phase) events.push({ type: "emergency_signal_priority_phase", ...row });
        }
        for (const row of before?.observations ?? []) {
          if (!priority.states.has(row.controller_id)) events.push({ type: "emergency_signal_priority_phase", ...row,
            phase: "inactive", phase_started_tick: tick, command_overrides: {} });
        }
        this.#emergencySignalPriority = priority;
      }
      const nextRequests = new Map();
      for (const agent of agents) {
        for (const transition of agent.route.transitions) {
          const request = plan.requestFor(agent.id, transition.movementId);
          if (!request) continue;
          const row = { agent_id: agent.id, movement_id: transition.movementId, phase: request.phase };
          nextRequests.set(agent.id, row);
          const prior = this.#emergencyJunctionRequests.get(agent.id);
          if (prior?.movement_id !== row.movement_id || prior.phase !== row.phase) events.push({ type: "emergency_junction_request", ...row });
          break;
        }
      }
      for (const [id, prior] of this.#emergencyJunctionRequests) {
        if (!nextRequests.has(id)) events.push({ ...prior, type: "emergency_junction_released", phase: "released" });
      }
      this.#emergencyJunctionRequests = nextRequests;
    }
    const canApproach = (agent, transition, front, distance) =>
      !closedGate(motion, transition.nextLane, transition.movementId, agent, transition) &&
      roomAhead(occupied, agent, front, distance) >= distance - TOLERANCE &&
      (mergeGuard?.roomAhead(mergeOwners, agent, front, distance) ?? Infinity) >= distance - TOLERANCE &&
      pathConflictRoom(motion, agent, agent.position, distance + TOLERANCE) > distance + TOLERANCE &&
      canReceive(motion, agent, transition.entry, transition.exit, permitted.get(transition.movementId), transition.movementId);
    singleLane?.plan(agents, reservations, this.#tick, canApproach, events, this.#emergency);
    motion.priorityApproaches = forecastPriorityApproaches(agents, (agent, transition, front, distance) =>
      !stopControlHolds(signalOrSignStop(permitted.get(transition.movementId), agent, motion), agent.stopState, dt) &&
      canApproach(agent, transition, front, distance), TOLERANCE, (agent, transition) => {
      const permit = permitted.get(transition.movementId);
      if (!permit) return true;
      if (permit.groupId !== undefined || permit.yieldRule || permit.junction || permit.railCrossing || permit.singleLane || permit.allWayGroup) return false;
      return ![...permit.conflicts].some(id => {
        const owners = reservations.get(id);
        return owners && (owners.size > 1 || !owners.has(agent.id));
      });
    });
    if (!motion.legacy && motion.priorityApproaches.size) { // ruling 1b-AN: when each priority vehicle clears the conflict zone
      const byId = new Map(agents.map(agent => [agent.id, agent]));
      for (const [movementId, rows] of motion.priorityApproaches) for (const row of rows) {
        const other = byId.get(row.agentId), transition = other?.route.transitions.find(candidate => candidate.movementId === movementId);
        if (transition) row.clearEta = row.eta + (transition.exit - transition.entry + other.profile.length) / Math.max(other.cruise, other.speed, 0.1);
      }
    }
    if (taiwanJunctions) {
      const { decisions, releases } = taiwanJunctions.plan(agents, motion.traffic.activeUnsignalized, canApproach, TOLERANCE);
      motion.junctionDecisions = decisions;
      motion.junctionReleases = releases;
    }
    // R-4 (ruling 1b-AG/AM contenders): a vehicle that cannot enter the seam, because a failure or a road incident holds it or the exit is closed, and does not occupy the exit holds nobody
    const cannotEnterSeam = (agent, entry, nextLane) => agent.roadIncidentIds?.length > 0 || motion.traffic.closed.has(nextLane) ||
      agent.vehicleFailure !== undefined && ((agent.vehicleFailure.max_speed_mps ?? Infinity) <= TOLERANCE || (agent.vehicleFailure.stopFront ?? agent.route.length) <= entry + TOLERANCE);
    // C-AQ4: whether two bodies at these route positions overlap (planar, as the I-5 contact check)
    const bodiesOverlap = (first, at, second, otherAt) => {
      const pose = (agent, position) => snapshot({ ...agent, position, ...(position !== agent.position && { restoredLocalS: undefined }) }); // a restored local s is the step-start pose only
      const a = pose(first, at), b = pose(second, otherAt);
      return Math.abs(a.position_m[2] - b.position_m[2]) < 1.5 && footprintsOverlap(footprint(a), footprint(b));
    };
    if (mergeGuard && !motion.legacy) {
      // C-AQ5: the seam priorities and the clearance points from the step-start snapshot, before the zipper planner forecasts a release
      mergeGuard.planYields(mergeOwners, agents, dt, agent => capabilityOf(agent, drivingEnvironment(agent, motion, agent.offset_m ?? 0, 0).grip, motion.legacy), bodiesOverlap,
        (agent, position) => footprint(snapshot({ ...agent, position, ...(position !== agent.position && { restoredLocalS: undefined }) }))); // C-AQ6c: the planar body at a route position
      // C-AP3: the lone contender that cannot stop, from the step-start snapshot, before the planners nominate
      mergeGuard.planUnstoppable(mergeOwners, agents, dt,
        agent => capabilityOf(agent, drivingEnvironment(agent, motion, agent.offset_m ?? 0, 0).grip, motion.legacy), cannotEnterSeam);
    }
    if (mergeGuard?.planEntries) {
      motion.mergeEntries = mergeGuard.planEntries(mergeOwners, agents, this.#mergeEntryRequests(tick, incoming), dt,
        (agent, front, distance) => roomAhead(occupied, agent, front, distance + TOLERANCE) > distance + TOLERANCE &&
          gateAhead(agent, front, distance + TOLERANCE, motion).gap > distance + TOLERANCE &&
          (receivingSlotsFor(motion, agent) !== 0 || agent.parking || front < agent.route.length - TOLERANCE),
        (request, rear, front) => !nextTraffic.closed.has(request.start) &&
          hasAdmissionSpace(occupied, request, rear, front, admissionLateral(request, rear, front, filtering)),
        agent => capabilityOf(agent, drivingEnvironment(agent, motion, agent.offset_m ?? 0, 0).grip, motion.legacy)); // U5
    }
    if (mergeGuard?.planZipper) {
      const forecast = mergeGuard.planZipper(mergeOwners, agents, dt,
        (agent, front, distance) => roomAhead(occupied, agent, front, distance) >= distance &&
          gateAhead(agent, front, distance, motion).gap >= distance &&
          (receivingSlotsFor(motion, agent) !== 0 || agent.parking || front + distance < agent.route.length - TOLERANCE),
        target => !closedGate(motion, target));
      motion.zipperClearances = forecast.clearances;
      motion.mergeEntries ??= new Map();
      for (const [target, entry] of forecast.entries) motion.mergeEntries.set(target, entry);
    }
    if (!motion.legacy) {
      // Ruling 1b-AF: one reservation owner per region from the step-start snapshot, shared by JS and C++ (the rank numbers are packed into the batch)
      mergeGuard?.planRanks(motion.mergeEntries, agents, dt, cannotEnterSeam,
        agent => capabilityOf(agent, drivingEnvironment(agent, motion, agent.offset_m ?? 0, 0).grip, motion.legacy), mergeOwners, bodiesOverlap); // C-AP2: the yieldCaps capability
      motion.pendingEnters = [];
    }
    if (mergeGuard && !motion.legacy) {
      // Task 7C (Q1): the existing merge yield, decided at the start of the step from one snapshot (JS and C++ read the same caps)
      motion.mergeYieldCaps = mergeGuard.yieldCaps(mergeOwners, motion.mergeEntries, agents, dt,
        agent => capabilityOf(agent, drivingEnvironment(agent, motion, agent.offset_m ?? 0, 0).grip, motion.legacy), cannotEnterSeam);
      // C-AQ6: a taker that can stop neither at its clearance point nor before the contact boundary brakes at capability (a speed cap 0, no position line)
      for (const [id, cap] of mergeGuard.yieldBrakes()) motion.mergeYieldCaps.set(id, Math.min(motion.mergeYieldCaps.get(id) ?? Infinity, cap));
    }
    if (!motion.legacy) {
      // Task 7C, rulings 1b-AM, 1b-AP, 1b-AQ: the same early brake for the later vehicle at a bare junction (nothing controls the seam), from one step-start snapshot; the processing order stays as listed
      const bare = this.#uncontrolledSeams ? { caps: new Map(), sweeps: [] } : bareJunctionPlan(agents, dt, TOLERANCE, agent => capabilityOf(agent, drivingEnvironment(agent, motion, agent.offset_m ?? 0, 0).grip, motion.legacy), {
        // C-MZ1 MZ-6: the seams of arbitrated zones get no bare-junction arbitration (the arbiter decides them); other seams keep it
        covered: target => mergeGuard?.covers(target) === true || this.#scenario.mergeArbitration?.targets.includes(target) === true,
        bare: transition => !this.#scenario.crossingMovements.has(transition.movementId) && !pathConflicts?.controlsMovement(transition.movementId) && // 1b-AR: no yield or priority rule (a declared conflict alone is no rule)
          Object.keys(permitted.get(transition.movementId) ?? {}).every(key => key === "conflicts"),
        cannotEnter: (agent, transition) => cannotEnterSeam(agent, transition.entry, transition.nextLane),
        junction: transition => (this.#scenario.laneFeeders.get(transition.nextLane) ?? 0) > 1,
        // I5: the released body's step-start leader (the body the R-3 sweep prediction below stops at), its rear `raw` ahead of the front, and the body's preferred
        // braking (the solver's stationary-safe term, D15)
        // F2 round 7 (item 2): `headway`, the largest time headway the solver's moving-leader term can apply to the body (its driver headway, else the speed-dependent
        // headway at its top, else the scenario's; null without leader-braking-v1), and the horizon is widened by the distance that headway covers at cruise
        leaderOf: (agent, horizon) => {
          const headway = agent.profile.driverHeadwaySeconds ?? (motion.leaderHeadwayForSpeed ? motion.leaderHeadwayForSpeed(Infinity) : motion.leaderHeadway) ?? null;
          const nearest = {};
          roomAhead(occupied, agent, agent.position + agent.profile.length / 2, horizon + (headway ?? 0) * agent.cruise, undefined, nearest);
          if (nearest.raw === undefined) return undefined;
          const { grip } = drivingEnvironment(agent, motion, agent.offset_m ?? 0, 0);
          return { raw: nearest.raw, id: nearest.leader.id, headway,
            preferred: preferredBrakingOf(agent.profile, comfortTraitAt(agent, motion.legacy, "I5 band"), capabilityOf(agent, grip, motion.legacy), grip) };
        } });
      // C1 supplement to 1b-AP amended (2026-12-03, user decision (a)): one merge_standoff per stand-off episode (it begins when the exit lane and its stationary
      // contenders first stand off; a released, departed or added body ends it)
      const standoffs = new Set();
      for (const { lane_id, agent_ids } of bare.standoffs ?? []) {
        const key = JSON.stringify([lane_id, agent_ids]);
        standoffs.add(key);
        if (!this.#bareStandoffs.has(key)) events.push({ type: "merge_standoff", lane_id, agent_ids: [...agent_ids] });
      }
      this.#bareStandoffs = standoffs;
      if (bare.caps.size) {
        motion.mergeYieldCaps = new Map(motion.mergeYieldCaps ?? []);
        for (const [id, cap] of bare.caps) motion.mergeYieldCaps.set(id, Math.min(motion.mergeYieldCaps.get(id) ?? Infinity, cap));
      }
      // R-3: the held vehicles follow the priority vehicle's step-start predicted sweep, whichever is processed first. C-OR1: the same at a merge point, for the step-start owner of
      // the merge region (mergeGuard.convergenceSweeps), so the convergence step does not depend on which body is written into occupancy first
      const mergeSweeps = mergeGuard?.convergenceSweeps(mergeOwners, agents) ?? [];
      const convergence = new Set(mergeSweeps.map(sweep => sweep.agent.id));
      for (const { agent, entry } of [...bare.sweeps, ...mergeSweeps]) {
        const half = agent.profile.length / 2, front = agent.position + half;
        let next = Math.min(agent.cruise, agent.speed + agent.profile.acceleration * dt);
        let line = Infinity, reachable = 0;
        if (convergence.has(agent.id)) {
          // C-OR2: the merge owner's predicted sweep is bounded by this step's caps (external, driver, failure, merge yield), its gate lines and its entry denial. A line it can
          // stop at bounds the sweep (no new occupancy past the seam); one it cannot stop at even braking at capability leaves the reachable sweep (U9). The full alignment of
          // the prediction with the solver is a 7E inventory item.
          const braking = capabilityOf(agent, drivingEnvironment(agent, motion, agent.offset_m ?? 0, 0).grip, motion.legacy);
          const minSpeed = Math.max(0, agent.speed - braking * dt);
          next = Math.min(next, Math.max(minSpeed, Math.min(motionCaps?.get(agent.id) ?? Infinity, this.#driverResponse?.caps?.get(agent.id) ?? Infinity,
            agent.vehicleFailure?.max_speed_mps ?? Infinity, motion.mergeYieldCaps?.get(agent.id) ?? Infinity)));
          const horizon = next * dt + TOLERANCE;
          line = Math.min(gateAhead(agent, front, horizon, motion).gap, mergeGuard.entryGap(motion.mergeEntries, agent, front, horizon));
          reachable = minSpeed * dt;
        }
        const travel = Math.min(next * dt, roomAhead(occupied, agent, front, next * dt), Math.max(line, reachable));
        if (front + travel > entry + TOLERANCE) occupy(occupied, agent, agent.position - half, agent.position + travel + half, occupancyFiltering, undefined, trackLeader, false, motion.legacy);
      }
    }
    if (pathConflicts) {
      const pathBraking = (agent, comfort) => {
        const { braking, driverComfortBrakingMps2 = braking } = agent.profile; // D14: braking is max_decel_mps2
        const grip = motionGripAt(motion, poseAt(agent.route, agent.position, agent.speed).position_m);
        // U5; min(braking, comfort) * grip through cappedCapabilityOf (the old form for a zero grip)
        return comfort ? cappedCapabilityOf(agent, comfortTraitAt(agent, motion.legacy, "path-conflict comfort") ?? driverComfortBrakingMps2, grip, motion.legacy) :
          capabilityOf(agent, grip, motion.legacy); // D15
      };
      motion.pathEntries = pathConflicts.plan(pathOwners, agents, dt, (agent, distance) => {
        const front = agent.position + agent.profile.length / 2;
        return roomAhead(occupied, agent, front, distance) >= distance - TOLERANCE &&
          targetControlRoom(agent, front, distance, motion) >= distance - TOLERANCE;
      }, pathBraking);
      if (!motion.legacy) {
        pathConflicts.planRanks(motion.pathEntries, agents, dt); // Ruling 1b-AF
        // C-PC1: the restricted hysteresis of a lapsed path hold, from the same step-start snapshot (JS and the C++ batch: packed like a blocked region)
        const { held, memory } = pathConflicts.hysteresis(this.#pathHolds, pathOwners, motion.pathEntries, agents, dt, agent => pathBraking(agent, false));
        if (held.size) motion.pathEntries.held = held;
        this.#pathHolds = memory;
      }
    }
    if (allWayStops) {
      if (emergencyResponse?.unsignalized_all_way_stop_priority) {
        motion.hasAllWayEmergencyPriority = agent => {
          const mission = this.#emergency.signals.get(agent.id);
          return mission?.active && mission.siren && mission.lights && !agent.vehicleFailure && !agent.roadIncidentIds?.length;
        };
      }
      const rollingCandidate = stopCompliance?.allowAllWay ? (agent, front, distance) => {
        if (agent.vehicleFailure || agent.roadIncidentIds?.length || motion.hasAllWayEmergencyPriority?.(agent)) return;
        const braking = capabilityOf(agent, motionGripAt(motion, poseAt(agent.route, agent.position, agent.speed).position_m), motion.legacy); // U5
        const proposal = stopCompliance(agent, front, motion, braking);
        if (!proposal?.control || agent.speed - braking * dt > proposal.rollSpeed + TOLERANCE) return;
        const attainable = Math.min(proposal.rollSpeed, agent.speed + agent.profile.acceleration * dt);
        if (distance < attainable * dt - TOLERANCE) return proposal;
      } : undefined;
      motion.allWayReleases = allWayStops.plan(agents, { dt, hasEmergencyPriority: motion.hasAllWayEmergencyPriority, rollingCandidate,
        canProceed: (agent, transition, front, distance) => {
          const group = allWayStops.byMovement.get(transition.movementId);
          if (group.movementIds.some(id => reservations.has(id))) return false;
          const readyDistance = distance + TOLERANCE;
          return roomAhead(occupied, agent, front, readyDistance) >= readyDistance &&
            pathConflictRoom(motion, agent, agent.position, readyDistance) > readyDistance &&
            targetControlRoom(agent, front, readyDistance, motion) > readyDistance;
        } });
    }
    // Task 7C ("off"): the existing connector exclusion of the waiting areas, from step start (see waitingExitHolds)
    if (motion.waitingAreas && !motion.legacy && agents.some(agent => agent.waitingArea)) {
      motion.waitingExitHolds = waitingExitHolds(agents, exit => motion.permits.get(exit)?.conflicts, agent => !waitsForNextGreen(agent.waitingArea, motion.traffic.signals) && !gateAhead(agent, agent.waitingArea.exitLine, 0, motion).reason,
        (a, b) => (a.originalRequestTick ?? a.tick) - (b.originalRequestTick ?? b.tick) || (a.id < b.id ? -1 : Number(a.id !== b.id)));
    }
    const laneChangeOutcomes = laneChangeRequests?.size ? new Map() : undefined;
    if (laneChanges) {
      const gripAt = point => motionGripAt(motion, point);
      const controlRoom = (target, front, horizon, center) => Math.min(targetControlRoom(target, front, horizon, motion, true),
        pathConflictRoom(motion, target, center, horizon));
      const progressRoom = (routeAgent, front, horizon, center) => Math.min(roomAhead(occupied, routeAgent, front, horizon),
        controlRoom(routeAgent, front, horizon, center));
      agents = agents.map(agent => {
        if (agent.roadIncidentIds?.length || agent.waitingArea || update?.returning.has(agent.id) ||
            agent.vehicleFailure && (agent.vehicleFailure.state !== "seeking_refuge" || !agent.requiredTransfer || agent.vehicleFailure.refugeBlockage)) return agent;
        const requested = laneChangeRequests?.get(agent.id);
        if (agent.emergencyLateral && Math.abs(agent.offset_m ?? 0) > TOLERANCE) {
          if (requested !== undefined) laneChangeOutcomes.set(agent.id, { zone_id: requested, status: "deferred", reason: "emergency_passage" });
          return agent;
        }
        const checks = { gripAt, controlRoom, progressRoom,
          canUseRoute: route => motion.waitingAreas?.supportsRoute(route, agent.type, agent.profile) !== false };
        const planningMotion = requested === undefined ? motion : { ...motion, traffic: { ...motion.traffic,
          closed: nextTraffic.closed, laneChangeRestrictions: nextTraffic.laneChangeRestrictions } };
        let candidate;
        if (requested !== undefined) {
          const proposal = laneChanges.planPolicy(agent, requested, planningMotion, checks, events);
          laneChangeOutcomes.set(agent.id, proposal.reason === undefined ? { zone_id: requested, status: "started" } :
            { zone_id: requested, status: "deferred", reason: proposal.reason });
          if (proposal.reason === undefined) candidate = proposal.agent;
        }
        if (candidate === undefined && requested === undefined && !agent.offset_m) {
          const order = motion.emergencyPassage?.get(agent.id);
          for (const zone of order?.lane_change_zone_ids ?? []) {
            const proposal = laneChanges.planPolicy(agent, zone, { ...motion, traffic: nextTraffic }, checks, events);
            if (proposal.reason !== undefined) continue;
            candidate = proposal.agent;
            events.push({ type: "emergency_yield_lane_change", agent_id: agent.id, emergency_agent_id: order.responder_id, zone_id: zone });
            break;
          }
        }
        candidate ??= laneChanges.plan(agent, motion, checks, events);
        if (candidate.laneChange && !agent.laneChange) occupyLaneChange(occupied, candidate, candidate.position, occupancyFiltering, true, emergencyPassage != null, motion.legacy);
        return candidate;
      });
    }
    const active = [];
    const endpointAdmission = this.#scenario.endpointAdmission && (this.#queues.size || incoming.length ||
      this.#scenario.requests[this.#cursor]?.tick === tick);
    const admissionBodies = endpointAdmission ? [] : null;
    const applied = [];
    if (driverResponse) {
      const drivers = update?.returning.size ? agents.filter(agent => !update.returning.has(agent.id)) : agents;
      this.#driverResponse = driverResponse.advance(this.#driverResponse.states, this.#driverResponseSamples, drivers, this.#tick, events);
    }
    const { leaderOpening } = this.#scenario;
    if (leaderOpening) motion.openingFactors = openingAccelerationFactors(agents, motion, leaderOpening);
    // The start pass reads frame poses before any agent moves, so both execution paths plan from the same observation.
    if (queueStart?.observe) {
      motion.queueStartStates = queueStart.observe(agents, motion, nextTraffic.signals, events, agent => snapshot(agent, false, this.#tick));
    }
    // C-MZ1 MZ-6 Stage B (B3; spec 5.7 (3), (4) and section 8): the visibility boundary of a step with component members. Every motion read and write before it is done
    this.#arbitrationRowsRead = [];
    if (this.#arbiterMembers?.size && !motion.legacy) this.#jacobiBoundary(agents, motion, motionCaps, trackLeader, occupancyFiltering);
    const centeredStep = prepareCenteredRuns(agents, motion, events, motionCaps, this.#driverResponse?.caps, update?.returning);
    // R27: the test-only invariant hook, in "off" worlds only, under JUNCTION_G27_INVARIANTS=record|throw.
    const watchMode = motion.legacy ? "off" : invariantMode();
    motion.invariants = watchMode === "off" ? null : { mode: watchMode, capability: new Map(), step: new Map() };
    motion.overrun = this.#overrun;
    motion.cornerWitness = this.#cornerWitnessHook; // test-only (C-MZ1 containment witness); undefined in every other world
    motion.contactCandidates = new Map();
    motion.crossingOverruns = this.#crossingOverruns;
    motion.crossingOnsets = new Map(); // the onset of each vehicle's pedestrian_crossing_overrun this step (the onset of a car-person contact it leads to)
    motion.regionTakers = new Map(); // I-5: agents that took a merge or path region by overrunning, with the onset of that overrun
    motion.takerStates = new Map(); // C-ON2: agent id -> [position, speed, capability] at this step's start
    motion.onsetFacts = this.#onsetFacts;
    const bodyLanes = new Map();
    if (!motion.legacy) for (const { actor, occupied: intervals } of stops) {
      const lanes = bodyLanes.get(actor.id) ?? new Set();
      for (const { segment } of intervals ?? []) if (segment.location.lane_id !== undefined) lanes.add(segment.location.lane_id);
      bodyLanes.set(actor.id, lanes);
    }
    for (const [id, { occupied: intervals }] of motion.walkerBodies ?? []) { // the walkers' lanes this tick: the next tick's "did this body exist on that lane"
      const lanes = bodyLanes.get(id) ?? new Set();
      for (const { segment } of intervals) if (segment.location.lane_id !== undefined) lanes.add(segment.location.lane_id);
      bodyLanes.set(id, lanes);
    }
    const incidentsNow = motion.legacy ? undefined : activeIncidentIds(this.#road); // C-IN1 (b), C-IN2
    const extentsNow = motion.legacy ? undefined : incidentExtents(this.#road); // C-IN2a, review M-1
    if (!motion.legacy) motion.contactIncidentIds = new Set([...this.#contactIncidents.values()].map(row => row.incident_id));
    const nextFacts = motion.legacy ? null : { closed: new Set(motion.traffic.closed), bodies: bodyLanes, boxBlocked: new Set(motion.boxBlocked ?? []), incidents: incidentsNow, extents: extentsNow,
      slotZero: new Set(motion.receivingSlots === undefined ? [] : agents.filter(agent => !agent.parking && receivingSlotsFor(motion, agent) === 0)
        .map(agent => agent.id)) };
    motion.onsetNow = { bodies: bodyLanes, incidents: incidentsNow, extents: extentsNow };
    if (!motion.legacy) this.#overrun.beginTick(agents.map(agent => agent.id));
    for (const [order, agent] of agents.entries()) {
      const eventMark = events.length;
      const requestedCap = speedCaps?.get(agent.id);
      const arbiterCap = arbiterCaps?.get(agent.id);
      const driverCap = this.#driverResponse?.caps.get(agent.id);
      const requestedZone = laneChangeRequests?.get(agent.id);
      const emergencyOrder = motion.emergencyPassage?.get(agent.id);
      const capReport = { ...(requestedCap !== undefined && { requested_speed_cap_mps: requestedCap }),
        ...(arbiterCap !== undefined && { arbiter_speed_cap_mps: arbiterCap }),
        ...(driverCap !== undefined && { driver_response_speed_cap_mps: driverCap }),
        ...(requestedZone !== undefined && { lane_change_request: laneChangeOutcomes.get(agent.id) ??
          { zone_id: requestedZone, status: "deferred", reason: "unavailable_zone" } }) };
      if (update?.returning.has(agent.id)) {
        active.push(agent);
        admissionBodies?.push(agent);
        applied.push([agent.id, { speed_mps: 0, acceleration_mps2: 0, reason: "physics_return" }]);
        continue;
      }
      if (agent.roadIncidentIds?.length && !agent.waitingArea?.transfer) {
        const stopped = { ...agent, speed: 0, lateral_velocity_mps: 0, wait: "road_failure" };
        finishVehicleFailureStop(stopped, events, tick, dt, true);
        active.push(stopped);
        admissionBodies?.push(stopped);
        applied.push([agent.id, { speed_mps: 0, acceleration_mps2: -agent.speed / dt, reason: "road_failure_hold", ...capReport }]);
        observeInvariant(motion, agent, stopped, events, eventMark); // exempt: roadIncidentContact (Ruling 1b-AA)
        continue;
      }
      const agentMotion = agent.vehicleFailure?.refugeBlockage?.reason === "route_closed" && !agent.laneChange ?
        { ...motion, traffic: { ...motion.traffic, closed: nextTraffic.closed } } : motion;
      const speedLimit = Math.min(motionCaps?.get(agent.id) ?? Infinity, driverCap ?? Infinity, agent.vehicleFailure?.max_speed_mps ?? Infinity); // MZ-6: the motion map
      const transferCap = agent.roadIncidentIds?.length || agent.vehicleFailure ? 0 : Math.min(speedLimit, agent.cruise);
      const centered = centeredStep?.(order, agent);
      const transferCapability = motion.legacy || !agent.waitingArea?.transfer ? undefined : // Task 7D (resolution 6): brake the transfer clock at capability
        capabilityOf(agent, drivingEnvironment(agent, motion, agent.offset_m ?? 0, 0).grip, false);
      const next = centered?.next ?? advanceWaitingTransfer(agent, agentMotion, stops, events, transferCap, transferCapability) ??
        advance(agent, agentMotion, events, speedLimit);
      admissionBodies?.push(next);
      applied.push([agent.id, { speed_mps: next.speed, acceleration_mps2: (next.speed - agent.speed) / dt, ...capReport,
        ...(emergencyOrder && { emergency_passage: { id: emergencyOrder.passage_id, responder_id: emergencyOrder.responder_id,
          action: emergencyOrder.action, lateral_offset_m: next.offset_m ?? 0 } }) }]);
      if (next.vehicleFailure) {
        finishVehicleFailureStop(next, events, tick, dt);
        active.push(next);
      } else if (next.requiredTransfer) active.push(next);
      else if (!agent.parking && motion.receivingSlots !== undefined) {
        const boundaryExit = centered?.boundaryExit ?? (receivingSlotsFor(motion, next) > 0 && !(next.emergencyLateral && next.offset_m) &&
          next.position + agent.profile.length / 2 >= next.route.length - TOLERANCE);
        if (boundaryExit) {
          if (next.boundaryExternal && receivingByAgent) receivingByAgent.get(next.id).slots--;
          else motion.receivingSlots--;
          const boundaryPose = poseAt(next.route, next.route.length, 0);
          events.push({ type: "despawn", agent_id: agent.id, agent_type: agent.type, reason: "boundary_transfer",
            position_m: boundaryPose.position_m, ...agent.response, ...completedDestination(next),
            ...(agent.boundaryExternal && { boundary_external: true, lane_id: boundaryPose.lane_id, s_m: boundaryPose.s_m, speed_mps: next.speed }) });
        } else active.push(next);
      } else if (next.position < next.route.length) active.push(next);
      else events.push({ type: "despawn", agent_id: agent.id, agent_type: agent.type, reason: "route_completed", ...agent.response,
        ...completedDestination(next) });
      // R27: checked last, so the despawn and boundary_transfer events of this tick are in the agent's events (exempt: removal and exit)
      observeInvariant(motion, agent, next, events, eventMark);
    }
    this.#onsetFacts = nextFacts;
    VISIBILITY.delete(occupied); // C-MZ1 MZ-6 B3: the visibility limits hold for motion only
    // Ruling 1b-AF: the merge_zone_enter of a vehicle that took a region by overrunning is reported only if it still owns it at the end of the step
    for (const { target, event } of motion.pendingEnters ?? []) if (mergeOwners.get(target)?.id === event.agent_id) events.push(event);
    if (!motion.legacy) {
      const earlier = new Map([...this.#regionOwners.merge, ...this.#regionOwners.path].map(([, id, onset]) => [id, onset]));
      const onsetOf = id => motion.regionTakers.get(id) ?? earlier.get(id) ?? "";
      this.#regionOwners = {
        merge: [...(mergeOwners ?? [])].filter(([, owner]) => owner.overran).map(([target, owner]) => [target, owner.id, onsetOf(owner.id)]).sort(),
        path: [...(pathOwners ?? [])].filter(([id]) => pathOwners.overran?.get(id)).map(([id]) => [id, pathOwners.agent.get(id), onsetOf(pathOwners.agent.get(id))]).sort() };
    }
    let takers, displaced;
    if (!motion.legacy) {
      takers = new Map([...[...this.#regionOwners.merge, ...this.#regionOwners.path].map(([, id, onset]) => [id, onset || undefined]), ...motion.regionTakers]);
      // C-ON2: each exogenous taker's step-start states since its takeover (a takeover this tick starts a new history); a tick with no recorded state ends it
      const history = new Map();
      displaced = new Set();
      for (const [id, onset] of takers) {
        const state = motion.takerStates.get(id), previous = motion.regionTakers.has(id) ? [] : this.#takerHistory.get(id);
        if (onset === "exogenous" && state && previous) history.set(id, [...previous, state]);
      }
      // C-CD1: a taker displaced from its region (no longer an owner) keeps its history, and stays a taker for the contact check, while its body is still inside a merge or
      // path region of its route; its onset stays the takeover's (exogenous: only an exogenous takeover has a history)
      const { mergeGuard: guard, pathConflicts: paths } = this.#scenario;
      for (const [id, rows] of this.#takerHistory) {
        if (takers.has(id)) continue;
        const agent = active.find(row => row.id === id), state = motion.takerStates.get(id);
        if (!agent || !state) continue;
        const half = agent.profile.length / 2;
        if (guard?.protectsPlacement(agent, agent.position - half, agent.position + half) !== true &&
          paths?.protectsPlacement(agent, agent.position - half, agent.position + half) !== true) continue;
        history.set(id, [...rows, state]);
        takers.set(id, "exogenous");
        displaced.add(id);
      }
      this.#takerHistory = history;
      // Item 4; F2 round 6 (I2): the per-pair onset proof per constraint. A cause of the agent itself (an exogenous mark or open episode, or an exogenous takeover; a tick
      // with no recorded state ends it) starts at the tick it becomes active and lasts while it stays active (#causeStarts); a cause that activates the constraints of the
      // bodies behind the agent (the same, a vehicle failure, or a scenario road incident on it; not a contact's own incident) likewise (#leaderCauseStarts). Each cause
      // tick keeps every agent's dominating step-start state from that tick on (#causeEpochs), so the proof of a pair runs from its own constraint's cause tick
      const causeDt = this.#scenario.dt, causeTick = this.#tick, ownStarts = new Map(), leaderStarts = new Map();
      for (const agent of active) {
        const own = motion.takerStates.has(agent.id) && (motion.overrun.hasExogenousCause(agent.id) || takers.get(agent.id) === "exogenous");
        if (own) ownStarts.set(agent.id, this.#causeStarts.get(agent.id) ?? causeTick);
        if (own || agent.vehicleFailure !== undefined || agent.roadIncidentIds?.some(id => !String(id).startsWith("contact:"))) {
          leaderStarts.set(agent.id, this.#leaderCauseStarts.get(agent.id) ?? causeTick);
        }
      }
      const nextEpochs = new Map();
      for (const at of new Set([...ownStarts.values(), ...leaderStarts.values()])) {
        const previous = this.#causeEpochs.get(at), epoch = new Map();
        for (const agent of active) {
          const kept = previous?.get(agent.id);
          if (kept === null) { epoch.set(agent.id, null); continue; }
          const state = motion.takerStates.get(agent.id), reach = state && unstoppableReach(state, causeDt, TOLERANCE);
          epoch.set(agent.id, reach === undefined ? null : !kept || reach < unstoppableReach(kept, causeDt, TOLERANCE) ? state : kept);
        }
        nextEpochs.set(at, epoch);
      }
      [this.#causeStarts, this.#leaderCauseStarts, this.#causeEpochs] = [ownStarts, leaderStarts, nextEpochs];
      // I2, table 4.8: at the first step after a restore, whether each restored body's constraint was active at the restore (the step start is the restored state): its
      // passage committed (it can no longer stop before the seam its body has not passed: the first route transition past its rear), or standing (at rest). A standing
      // body stays so while every later step start finds it where it stood
      if (this.#restoreLeaders === null) {
        this.#restoreLeaders = new Map([...this.#restoredIds].map(id => {
          const agent = active.find(row => row.id === id), state = motion.takerStates.get(id);
          if (!agent || !state) return [id, [false, null]];
          const [position, speed, braking] = state, half = agent.profile.length / 2;
          const seam = agent.route.transitions.find(transition => transition.entry > position - half + TOLERANCE);
          return [id, [seam !== undefined && !canStopBefore(seam.entry - position - half, speed, braking, causeDt, 0, TOLERANCE), speed <= TOLERANCE ? position : null]];
        }));
      }
      for (const [id, [committed, standing]] of [...this.#restoreLeaders]) {
        const state = motion.takerStates.get(id);
        if (!active.some(row => row.id === id)) this.#restoreLeaders.delete(id);
        else if (standing !== null && (!state || Math.abs(state[0] - standing) > TOLERANCE)) this.#restoreLeaders.set(id, [committed, null]);
      }
      // Item 4, table 4.8: a restored agent's dominating step-start state since the restore; null once it could stop anywhere ahead (it stays null: every later boundary is
      // ahead of that position, so the contact was once avoidable)
      const present = new Set(active.map(agent => agent.id));
      for (const id of [...this.#restoredIds]) {
        if (!present.has(id)) { this.#restoredIds.delete(id); this.#restoreBounds.delete(id); continue; }
        if (this.#restoreBounds.get(id) === null) continue;
        const state = motion.takerStates.get(id), reach = state && unstoppableReach(state, this.#scenario.dt, TOLERANCE);
        if (reach === undefined) { this.#restoreBounds.set(id, null); continue; }
        const kept = this.#restoreBounds.get(id);
        if (!kept || reach < unstoppableReach(kept, this.#scenario.dt, TOLERANCE)) this.#restoreBounds.set(id, state);
      }
    }
    if (!motion.legacy) this.#applyContacts(active, applied, events, motion.contactCandidates, this.#tick + 1,
      takers, new Map(agents.map(agent => [agent.id, agent])), motion.walkerBodies, motion.crossingOnsets, displaced);
    const decision_tick = this.#tick++;
    let closuresChanged = false;
    for (const lane_id of this.#traffic.closed) {
      if (!nextTraffic.closed.has(lane_id)) {
        events.push({ type: "lane_reopened", lane_id });
        closuresChanged = true;
      }
    }
    for (const lane_id of nextTraffic.closed) {
      if (!this.#traffic.closed.has(lane_id)) {
        events.push({ type: "lane_closed", lane_id });
        closuresChanged = true;
      }
    }
    if (closuresChanged) this.#detours = new WeakMap();
    laneChanges?.restrictions?.emitChanges(this.#traffic.laneChangeRestrictions, nextTraffic.laneChangeRestrictions, events);
    this.#scenario.controls.emitSignalFaultChanges?.(this.#traffic.signalFaults, nextTraffic.signalFaults, events);
    this.#scenario.controls.emitSignalFailSafeChanges?.(this.#traffic.signalFailSafes, nextTraffic.signalFailSafes, events);
    this.#traffic = nextTraffic;
    motion.traffic = nextTraffic;
    motion.tick = this.#tick;
    this.#agents = active;
    const { parking } = this.#scenario;
    if (parking) {
      parking.advance(this.#tick, request => this.#admitToRoad(request, motion, events), events);
      this.#agents = this.#agents.filter(agent => {
        if (!agent.parking || agent.speed !== 0 || agent.position + agent.profile.length / 2 < agent.route.length - TOLERANCE) {
          return true;
        }
        const wait = parking.startEntry(agent, this.#tick, events);
        if (!wait) return false;
        agent.wait = wait;
        return true;
      });
    }
    if (admissionBodies) {
      // New arrivals materialize after motion. Keep decision-time sweeps for
      // moving vehicles and conflict owners, but place against final road poses.
      motion.occupied = beginRoadOccupancy(this.#road.occupied, this.#nativeRoadOccupancy);
      for (const { clearTick, occupied: intervals } of stops) {
        if (clearTick !== undefined && clearTick <= tick) continue;
        for (const { segment, interval } of intervals) appendRoadOccupancy(motion.occupied, segment, interval);
      }
      for (const agent of admissionBodies) {
        const half = agent.profile.length / 2;
        occupy(motion.occupied, agent, agent.position - half, agent.position + half, occupancyFiltering, undefined, trackLeader, false, motion.legacy);
      }
    }
    this.#admit(motion, events, incoming);
    for (const [id, pace] of pedestrianPace ?? []) applied.push([id, { ...pace, speed_mps: pace.distance_m / dt }]);
    const done = this.#tick === duration;
    if (this.#pedestrianVisits) for (const event of events) {
      if (event.boundary_external && event.agent_type === "pedestrian" && (event.reason === "crosswalk_cleared" ||
          event.type === "pedestrian_physics_return" && event.source_edge_id !== undefined)) {
        this.#pedestrianVisits.get(event.agent_id).cleared = true;
      }
    }
    if (this.#pendingContactEvents.length) events.unshift(...this.#pendingContactEvents.splice(0));
    const publishedEvents = events.map(event => ({ ...event, decision_tick, tick: this.#tick }));
    return {
      observation: this.#observe(), applied_actions: Object.fromEntries(applied), done,
      end_reason: done ? "duration_reached" : null,
      events: publishedEvents,
      ...(boundary && { boundary: boundaryResult(incoming, publishedEvents, incomingPedestrians) }),
    };
  }
}

// test-only exports (no production importer): the D15 sites and the trait drawer, so tests can drive them with hand-built agents.
export { comfortTraitDrawer, preferredBrakingOf, reserveOccupancy, yieldApproachLimit };
// Task 7D (R25, N4): closedGate for the unit test of its approach parameter (research/corridor-g27-overrun.test.mjs).
export { closedGate as closedGateForTest };
// Task 7D (review M-7, N4): the two non-approach callers (signalEntryPlan's hasSpaceAtGate and the waiting-area exit line's gateAhead) for the N4 test.
export { signalEntryPlan as signalEntryPlanForTest, gateAhead as gateAheadForTest };
// Task 7D (R12, U3): the ahead reserve for its unit test.
export { aheadReserves as aheadReservesForTest, aheadReserveFor as aheadReserveForTest };
// Task 7D (review M-3): the C-58 exposure dedup for its unit test.
export { exposureCovered as exposureCoveredForTest };
