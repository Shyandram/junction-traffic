import { isDeepStrictEqual } from "node:util";

import { preparePedestrianPhysics } from "./corridor-pedestrian-physics.mjs";
import { compilePhysicsObjects, validateObjectSpawns } from "./corridor-physics-objects.mjs";
import { createPhysicsOccupancy } from "./corridor-physics-return.mjs";
import { prepareRoadIncidents } from "./corridor-road-incidents.mjs";
import { roadsideBody } from "./corridor-roadside-stops.mjs";
import { prepareSurfacePatches } from "./corridor-surface-patches.mjs";
import { indexIds, isId, isRecord, isVector, requireValid } from "./road-map.mjs";
import { validateBodyBounds } from "./vehicle-body-bounds.mjs";

const physicsFields = new Set(["moving", "disabled", "cleared", "contacts", "sustained_contacts", "contact_time_basis", "surface_patches", "cleared_surface_patches",
  "road_incidents", "cleared_road_incidents", "objects", "cleared_objects", "pedestrians", "cleared_pedestrians", "returned_pedestrians",
  "vehicle_faults", "returned"]);
const returnFields = new Set(["agent_id", "lane_id", "s_m"]);
const poseFields = new Set(["agent_id", "position_m", "yaw_rad", "pitch_rad", "roll_rad", "body_bounds_m", "damage", "wheels"]);
const movingFields = new Set([...poseFields, "velocity_mps", "yaw_rate_rad_s", "tow_vehicle_id"]);
const sides = ["front", "rear", "left", "right"];
const levels = new Set(["none", "minor", "moderate", "severe", "critical"]);
const contactKinds = new Set(["rear_end", "head_on", "side", "object", "pedestrian"]);
const impulseFields = ["closing_speed_mps", "normal_impulse_ns", "dissipated_energy_j"];
const contactFields = new Set(["agent_ids", "position_m", "contact_time_ns", "kind", "relative_speed_mps", "normal_xy",
  "severity", "tangent_impulse_ns", "damage", ...impulseFields]);
const sustainedFields = new Set(["agent_ids", "position_m", "dissipated_energy_j", "impulse_magnitude_ns"]);
const bodyDamageFields = new Set(["zone", "crush_m", "energy_j", "delta_v_mps", "disabled", "newly_disabled"]);
const damageFields = new Set(["disabled", "crush_m", "severity", "max_delta_v_mps", "components", ...sides]);
const faultFields = new Set(["agent_id", "fault_id", "component_id", "kind", "source", "sources", "fault_time_ns", "detected_time_ns", "onset_ns"]);
const faultKinds = new Set(["tyre_deflation", "brake_limited", "steer_limited", "telemetry_loss"]);
const faultSources = new Set(["scenario", "collision", "observation"]);
const componentFields = new Set(["id", "kind", "state", "remaining_function", "observed", "fault_ids", "sources"]);
const componentKinds = new Set(["tire", "wheel", "suspension", "steering", "brake", "powertrain", "radiator", "fuel_system", "traction_battery",
  "restraint", "sensor", "lamp", "door", "glazing", "frame", "body_panel", "component"]);
const componentStates = new Set(["intact", "impaired", "failed", "detached", "unknown"]);
const wheelStatus = new Set(["id", "observed", "detached"]);
const wheelRatios = ["pressure_ratio", "brake_capacity", "saturation"];
const wheelFields = new Set([...wheelStatus, ...wheelRatios, "load_n", "force_body_n", "toe_rad", "locked", "brake_observed"]);
const nonnegative = value => Number.isFinite(value) && value >= 0;
const hasOnly = (row, fields) => isRecord(row) && Object.keys(row).every(key => fields.has(key));
const distinctValues = (values, valid) => Array.isArray(values) &&
  new Set(values).size === values.length && Array.from(values).every(valid);

function vehicleDamage(value, moving) {
  requireValid(hasOnly(value, damageFields) && (value.disabled === true || moving && value.disabled === false) &&
    sides.every(key => value[key] === undefined ||
    nonnegative(value[key]) && value[key] <= 1) && (value.severity === undefined || levels.has(value.severity)) &&
    (value.max_delta_v_mps === undefined || nonnegative(value.max_delta_v_mps)), "Invalid disabled vehicle damage record");
  const { crush_m: crush } = value;
  requireValid(crush === undefined || isRecord(crush) && Object.entries(crush).every(([key, depth]) => sides.includes(key) && nonnegative(depth)),
    "Invalid disabled vehicle crush depths");
  if (value.components !== undefined) {
    indexIds(value.components, "vehicle component");
    for (const part of value.components) {
      requireValid(hasOnly(part, componentFields) && componentKinds.has(part.kind) && componentStates.has(part.state) &&
        (part.observed === undefined || typeof part.observed === "boolean") &&
        (part.observed === false) === (part.state === "unknown") &&
        (part.remaining_function === undefined || part.observed !== false && nonnegative(part.remaining_function) && part.remaining_function <= 1) &&
        (part.fault_ids === undefined || distinctValues(part.fault_ids, isId)) &&
        (part.sources === undefined || distinctValues(part.sources, source => faultSources.has(source))),
      `Invalid vehicle component state for ${part.id}`);
    }
  }
  return structuredClone(value);
}

function wheelTelemetry(wheels) {
  indexIds(wheels, "vehicle wheel telemetry");
  for (const row of wheels) {
    const { load_n: load, force_body_n: force, toe_rad: toe, locked, brake_observed: brakeObserved } = row;
    const absent = row.observed === false || row.detached === true;
    requireValid(hasOnly(row, absent ? wheelStatus : wheelFields) &&
      [row.observed, row.detached, locked, brakeObserved].every(flag => flag === undefined || typeof flag === "boolean") &&
      wheelRatios.every(key => row[key] === undefined || nonnegative(row[key]) && row[key] <= 1) &&
      (brakeObserved !== false || row.brake_capacity === undefined) &&
      (load === undefined || nonnegative(load)) &&
      (force === undefined || Array.isArray(force) && force.length === 2 && Array.from(force).every(Number.isFinite)) &&
      (toe === undefined || Number.isFinite(toe)), `Invalid vehicle wheel telemetry for ${row.id}`);
  }
  return structuredClone(wheels);
}

function validPair(ids, known) {
  return Array.isArray(ids) && ids.length === 2 && Array.from(ids).every(isId) && ids[0] !== ids[1] && ids.some(id => known.has(id));
}

function contactEvent(row, known, pedestrians, from, until) {
  requireValid(hasOnly(row, contactFields), "Invalid external physics contact fields");
  const { agent_ids: ids, kind, position_m, contact_time_ns: time, relative_speed_mps: speed, normal_xy: normal, damage, severity } = row;
  requireValid(validPair(ids, known) &&
    contactKinds.has(kind) && (kind !== "pedestrian" || ids.some(id => pedestrians.has(id))) &&
    isVector(position_m) && Number.isSafeInteger(time) && from <= time && time <= until && nonnegative(speed),
  "Invalid external physics contact participants, pose, speed or preceding time interval");
  requireValid((severity === undefined || levels.has(severity)) &&
    (normal === undefined || Array.isArray(normal) && normal.length === 2 && Array.from(normal).every(Number.isFinite) &&
      Math.abs(Math.hypot(...normal) - 1) <= 1e-5) &&
    impulseFields.every(key => row[key] === undefined || nonnegative(row[key])) &&
    (row.tangent_impulse_ns === undefined || Number.isFinite(row.tangent_impulse_ns)), "Invalid external physics contact magnitudes");
  requireValid(damage === undefined || Array.isArray(damage) && damage.length === 2 && Array.from(damage).every((part, index) => part === null ||
    !pedestrians.has(ids[index]) && hasOnly(part, bodyDamageFields) && sides.includes(part.zone) && [part.crush_m, part.energy_j, part.delta_v_mps].every(nonnegative) &&
    typeof part.disabled === "boolean" && (part.newly_disabled === undefined || typeof part.newly_disabled === "boolean")),
  "Invalid external physics contact damage");
  return { ...structuredClone(row), type: "contact", source: "external_physics" };
}

function sustainedEvents(rows, known, from, until) {
  const pairs = new Set();
  return Array.from(rows, row => {
    requireValid(hasOnly(row, sustainedFields) && validPair(row.agent_ids, known) && isVector(row.position_m) &&
      nonnegative(row.dissipated_energy_j) && nonnegative(row.impulse_magnitude_ns) && Number.isSafeInteger(until) && from < until,
    "Invalid external physics sustained contact");
    const pair = JSON.stringify([...row.agent_ids].sort());
    requireValid(!pairs.has(pair), "Duplicate sustained contact pair in one physics interval");
    pairs.add(pair);
    return { ...structuredClone(row), type: "contact_sustained", source: "external_physics", start_time_ns: from, end_time_ns: until };
  });
}

function faultEvents(rows, active, prior, from, until) {
  const seen = new Set();
  return Array.from(rows, row => {
    requireValid(hasOnly(row, faultFields), "Invalid external vehicle fault fields");
    const { agent_id: agent, fault_id: id, component_id: component, kind, source, sources,
      fault_time_ns: time, detected_time_ns: detected, onset_ns: onset } = row;
    const priorVehicle = prior.has(agent) && !["object", "pedestrian"].includes(prior.get(agent).actor.type);
    requireValid([agent, id, component].every(isId) && (active.has(agent) || priorVehicle) &&
      faultKinds.has(kind) && faultSources.has(source) &&
      (sources === undefined || distinctValues(sources, value => faultSources.has(value)) && sources.includes(source)) &&
      Number.isSafeInteger(time) && from <= time && time <= until &&
      (detected === undefined || Number.isSafeInteger(detected) && time <= detected && detected <= until) &&
      Number.isSafeInteger(onset) && onset >= 0, "Invalid external vehicle fault, participant or time interval");
    const key = JSON.stringify([agent, id, source, time]);
    requireValid(!seen.has(key), "Duplicate external vehicle fault in one physics interval");
    seen.add(key);
    return { ...structuredClone(row), type: "vehicle_fault" };
  }).sort((a, b) => a.fault_time_ns - b.fault_time_ns);
}

function actorFromPhysics(row, { id, type, profile, requestTick, previous, components, moving, response, tick }) {
  const { position_m, yaw_rad, pitch_rad = 0, roll_rad = 0, velocity_mps = [0, 0, 0], yaw_rate_rad_s } = row;
  const damage = row.damage === undefined ? { ...previous?.damage, disabled: moving ? previous?.damage.disabled ?? true : true } : row.damage;
  const knownComponents = previous?.damage?.components ?? components;
  const damageWithComponents = isRecord(damage) && damage.components === undefined && knownComponents !== undefined ?
    { ...damage, components: knownComponents } : damage;
  requireValid(isVector(position_m) && [yaw_rad, pitch_rad, roll_rad].every(Number.isFinite) && Math.abs(pitch_rad) <= Math.PI / 2,
    `Invalid external physics pose for ${id}`);
  requireValid(!moving || (isVector(row.velocity_mps) && (yaw_rate_rad_s === undefined || Number.isFinite(yaw_rate_rad_s))),
    `Invalid moving physics velocity for ${id}`);
  const bounds = row.body_bounds_m === undefined ? previous?.body_bounds_m : validateBodyBounds(row.body_bounds_m, id);
  return { id, source_track_id: id, type, valid: true, position_m: [...position_m], yaw_rad, pitch_rad, roll_rad,
    length_m: profile.length, width_m: profile.width, height_m: profile.height ?? (type === "motorcycle" ? 1.65 : 1.5),
    ...(bounds !== undefined && { body_bounds_m: { min: [...bounds.min], max: [...bounds.max] } }),
    velocity_mps: [...velocity_mps], ...(yaw_rate_rad_s !== undefined && { yaw_rate_rad_s }),
    request_tick: requestTick, wait_reason: moving ? null : "vehicle_disabled", ...response,
    physics_state: moving ? "moving" : "settled",
    damage: vehicleDamage(damageWithComponents, moving),
    ...(row.wheels !== undefined && { wheels: wheelTelemetry(row.wheels), wheel_telemetry_tick: tick }) };
}

function reportComponentChanges(actor, previous, events) {
  if (!actor.damage.components?.length) return;
  const earlier = new Map(previous?.damage?.components?.map(part => [part.id, part]));
  for (const part of actor.damage.components) {
    if (isDeepStrictEqual(earlier.get(part.id), part)) continue;
    const { id, ...state } = structuredClone(part);
    events.push({ type: "vehicle_component_state", agent_id: actor.id, component_id: id, ...state });
  }
}

function blockedLanes(occupied) {
  return [...new Set(occupied.map(row => row.segment.location.lane_id).filter(isId))];
}

function validateTows(revisions, prior, activeById, cleared) {
  const priorTrucks = new Set();
  for (const [id, { actor }] of prior) {
    if (!actor.tow_vehicle_id) continue;
    priorTrucks.add(actor.tow_vehicle_id);
    if (cleared.has(id)) requireValid(prior.get(id).occupied.length === 0, `Towed vehicle ${id} still occupies a road or movement`);
  }
  for (const truck of priorTrucks) {
    if (cleared.has(truck)) requireValid(prior.get(truck)?.occupied.length === 0, `Tow vehicle ${truck} still occupies a road or movement`);
  }
  const trucks = new Set();
  for (const [id, revision] of revisions) {
    const truck = revision.towVehicle;
    if (truck === undefined) continue;
    const carrier = revisions.get(truck);
    const response = activeById.get(truck)?.response ?? prior.get(truck)?.response;
    requireValid(truck !== id && carrier?.moving && carrier.towVehicle === undefined &&
      !trucks.has(truck) && response?.response_role === "tow_truck",
    `Tow for ${id} requires a distinct tow truck's moving pose and one load per truck`);
    trucks.add(truck);
  }
}

export function preparePhysicsFeed(input, { active, prior, reserved, incoming, detached, separatedRiders, surface, road, lanes, buildRoute,
  roadsideStops, pedestrianAgents, pedestrianIncidents = [], snapshot, project, projectObject, prepareReturn, preparePedestrianReturn, tick, step }) {
  requireValid(hasOnly(input, physicsFields), "Invalid external physics input");
  const { moving: movingRows = [], disabled = [], cleared = [], contacts = [], sustained_contacts: sustained = [], vehicle_faults: faults = [],
    contact_time_basis: basis = "prior-step", returned = [],
    objects: objectRows = [], cleared_objects: clearedObjects = [], pedestrians: people = [], cleared_pedestrians: clearedPeople = [],
    returned_pedestrians: returnedPeople = [] } = input;
  requireValid([movingRows, disabled, cleared, contacts, sustained].every(Array.isArray), "Expected external physics input arrays");
  requireValid(Array.isArray(faults), "Expected external vehicle faults array");
  requireValid(basis === "prior-step" || basis === "target-step", "Invalid external physics contact time basis");
  const activeById = new Map(active.map(agent => [agent.id, agent]));
  const clearIds = new Set(cleared);
  requireValid(clearIds.size === cleared.length && Array.from(cleared).every(id => prior.has(id) &&
    !["object", "pedestrian"].includes(prior.get(id).actor.type)),
    "Invalid or duplicate disabled vehicle clearance");
  requireValid(Array.isArray(returned), "Expected physics return array");
  const returnIds = new Set();
  for (const row of returned) {
    requireValid(hasOnly(row, returnFields) && isId(row.agent_id) && isId(row.lane_id) && nonnegative(row.s_m) &&
      !returnIds.has(row.agent_id) && !clearIds.has(row.agent_id), "Invalid or conflicting physics return");
    const record = prior.get(row.agent_id);
    requireValid(record?.actor.physics_state === "settled" && record.trip && !record.actor.tow_vehicle_id,
      `Physics return requires a settled, uncoupled traffic vehicle: ${row.agent_id}`);
    returnIds.add(row.agent_id);
  }
  const objects = compilePhysicsObjects(objectRows, clearedObjects, prior, reserved, incoming);
  const objectClearIds = new Set(clearedObjects);
  const pedestrians = pedestrianAgents();
  const revisions = new Map();
  for (const [rows, moving] of [[movingRows, true], [disabled, false]]) {
    for (const row of rows) {
      requireValid(hasOnly(row, moving ? movingFields : poseFields), "Invalid external physics pose fields");
      const id = row.agent_id;
      requireValid(!returnIds.has(id), `Physics return conflicts with a pose update: ${id}`);
      const previous = prior.get(id)?.actor;
      const towVehicle = moving ? row.tow_vehicle_id ?? previous?.tow_vehicle_id : undefined;
      const attaching = moving && row.tow_vehicle_id !== undefined && previous?.physics_state === "settled";
      requireValid(row.tow_vehicle_id === undefined || isId(row.tow_vehicle_id) &&
        (attaching || previous?.tow_vehicle_id === row.tow_vehicle_id), `Invalid tow initiation or carrier change for ${id}`);
      requireValid(!["object", "pedestrian"].includes(previous?.type) &&
        (activeById.has(id) || previous?.physics_state === "moving" || attaching) &&
        !revisions.has(id) && !clearIds.has(id), "Unknown, settled or duplicate vehicle in external physics input");
      revisions.set(id, { row, moving, towVehicle, attaching });
    }
  }
  validateTows(revisions, prior, activeById, clearIds);
  const pedestrianPhysics = preparePedestrianPhysics(people, clearedPeople, returnedPeople, pedestrians, pedestrianIncidents, prior, {
    reserved, incoming, objectIds: objects.ids, separatedRiders,
    canSeparate(id) {
      const vehicle = revisions.get(id);
      const type = activeById.get(id)?.type ?? prior.get(id)?.actor.type;
      return vehicle && !vehicle.attaching && vehicle.towVehicle === undefined && (type === "motorcycle" || type === "bicycle");
    },
  });
  const pedestrianReturns = [];
  for (const id of pedestrianPhysics.returnIds) {
    requireValid(!incoming.has(id) && ![...contacts, ...sustained].some(row => row?.agent_ids?.includes(id)),
      `Pedestrian physics return conflicts with another action: ${id}`);
    const { actor } = prior.get(id);
    if (actor.crosswalk_id) pedestrianReturns.push(preparePedestrianReturn(actor));
  }
  for (const [id, record] of prior) {
    const updated = record.actor.type === "object" ? objects.ids.has(id) || objectClearIds.has(id) :
      record.actor.type === "pedestrian" ? pedestrianPhysics.revisions.has(id) || pedestrianPhysics.clearIds.has(id) : revisions.has(id) || clearIds.has(id);
    requireValid(record.actor.physics_state !== "moving" || updated, `Missing moving physics pose for ${id}`);
  }
  const until = (basis === "target-step" ? tick : tick - 1) * step;
  const known = new Set([...activeById.keys(), ...prior.keys(), ...pedestrians.map(row => row.id),
    ...roadsideStops.filter(row => row.clearTick === undefined || row.clearTick >= tick).map(row => row.actor.id)]);
  const { newRiders } = pedestrianPhysics;
  if (basis === "target-step") {
    for (const id of objects.ids) known.add(id);
    for (const id of newRiders) known.add(id);
    for (const { id } of pedestrianIncidents) known.add(id);
  }
  const riderIds = new Set(newRiders);
  const pedestrianIds = new Set([...pedestrians.map(row => row.id), ...pedestrianIncidents.map(row => row.id), ...newRiders]);
  for (const { actor } of prior.values()) {
    if (actor.type === "pedestrian") pedestrianIds.add(actor.id);
    if (actor.source_vehicle_id !== undefined) riderIds.add(actor.id);
  }
  if (newRiders.size && basis !== "target-step") {
    for (const row of [...contacts, ...sustained]) requireValid(!Array.isArray(row?.agent_ids) ||
      !row.agent_ids.some(id => newRiders.has(id)), "A new rider contact requires target-step timing");
  }
  if (riderIds.size) {
    for (const row of contacts) requireValid(row?.kind === "pedestrian" || !Array.isArray(row?.agent_ids) ||
      !row.agent_ids.some(id => riderIds.has(id)), "A rider contact must use the pedestrian contact kind");
  }
  const from = Math.max(0, until - step);
  const events = Array.from(contacts, row => contactEvent(row, known, pedestrianIds, from, until))
    .sort((a, b) => a.contact_time_ns - b.contact_time_ns);
  events.push(...faultEvents(faults, activeById, prior, from, until));
  events.push(...sustainedEvents(sustained, known, from, until));
  const next = new Map(prior);
  const sweeps = new Map();
  for (const id of clearedObjects) {
    events.push({ type: "physics_object_cleared", object_id: id, position_m: [...next.get(id).actor.position_m] });
    next.delete(id);
  }
  for (const id of pedestrianPhysics.clearIds) {
    const { position_m, crosswalk_id, source_vehicle_id, rider_role, boundary_external, source_edge_id } = next.get(id).actor;
    const provenance = source_vehicle_id === undefined ? {} : { source_vehicle_id, rider_role };
    events.push({ type: "pedestrian_physics_cleared", agent_id: id, position_m: [...position_m], crosswalk_id, ...provenance },
      { type: "despawn", agent_id: id, agent_type: "pedestrian", reason: "pedestrian_physics_cleared", crosswalk_id, ...provenance,
        ...(boundary_external && { boundary_external }), ...(source_edge_id !== undefined && { source_edge_id }) });
    next.delete(id);
  }
  for (const id of cleared) {
    const { actor, boundaryExternal, response } = next.get(id);
    next.delete(id);
    if (actor.tow_vehicle_id) events.push({ type: "vehicle_tow_released", agent_id: id, tow_vehicle_id: actor.tow_vehicle_id, reason: "cleared" });
    events.push({ type: "vehicle_cleared", agent_id: id, position_m: [...actor.position_m], blocked_lane_ids: [...actor.blocked_lane_ids] },
      { type: "despawn", agent_id: id, agent_type: actor.type, reason: "disabled_vehicle_cleared", ...response,
        ...(boundaryExternal && { boundary_external: true }) });
  }
  if (revisions.size || objects.actors.length || pedestrianPhysics.revisions.size) {
    const walking = pedestrians.filter(person => !pedestrianPhysics.takeovers.has(person.id));
    const otherActors = [...active.filter(agent => !revisions.has(agent.id)).map(snapshot), ...walking]
      .map(actor => ({ id: actor.id, ...roadsideBody(actor) }));
    const occupancy = createPhysicsOccupancy(otherActors);
    for (const [id, { row, moving, towVehicle, attaching }] of revisions) {
      const agent = activeById.get(id);
      const previous = prior.get(id);
      const profile = agent?.profile ?? previous.profile;
      const response = agent?.response ?? previous?.response;
      const requestTick = agent ? agent.originalRequestTick ?? agent.tick : previous.actor.request_tick;
      const actor = actorFromPhysics(row, { id, type: agent?.type ?? previous.actor.type, profile, requestTick,
        previous: previous?.actor, components: agent?.damage?.components, moving, response, tick });
      if (towVehicle !== undefined) actor.tow_vehicle_id = towVehicle;
      const from = previous?.actor ?? (moving ? snapshot(agent) : undefined);
      const { sweep, ...wreck } = project(actor, profile, from);
      const overlap = otherActors[occupancy.findOverlap(wreck)];
      requireValid(!overlap, `Physics pose for ${id} overlaps active actor ${overlap?.id}`);
      actor.blocked_lane_ids = blockedLanes(wreck.occupied);
      if (actor.blocked_lane_ids.length) actor.lane_id = actor.blocked_lane_ids[0];
      const trip = previous?.trip ?? (agent && !agent.parking ? {
        tick: agent.tick, originalRequestTick: agent.originalRequestTick, cruise: agent.cruise, destination: agent.destination,
        destinationGroup: agent.destinationGroup,
        // Ruling 1b-K: the D15 comfort trait is drawn once at admission; a physics return carries the same value, never a redraw
        // (absent under "pre-g27", where no agent has one).
        ...(agent.comfortDecelMps2 !== undefined && { comfortDecelMps2: agent.comfortDecelMps2 }),
      } : undefined);
      next.set(id, { ...wreck, profile, response, trip, boundaryExternal: agent?.boundaryExternal ?? previous?.boundaryExternal });
      if (sweep) sweeps.set(id, sweep);
      if (attaching) events.push({ type: "vehicle_tow_attached", agent_id: id, tow_vehicle_id: towVehicle });
      if (!moving && previous?.actor.tow_vehicle_id) events.push({
        type: "vehicle_tow_released", agent_id: id, tow_vehicle_id: previous.actor.tow_vehicle_id, reason: "settled",
      });
      reportComponentChanges(actor, previous?.actor ?? agent, events);
      events.push({ type: moving ? "vehicle_physics_motion" : "vehicle_disabled", agent_id: id, agent_type: actor.type,
        ...response,
        ...(towVehicle !== undefined && { tow_vehicle_id: towVehicle }),
        position_m: [...actor.position_m], ...(actor.lane_id && { lane_id: actor.lane_id }), blocked_lane_ids: [...actor.blocked_lane_ids],
        ...(moving && { velocity_mps: [...actor.velocity_mps], takeover: previous === undefined }),
        ...(sweep && { swept_blocked_lane_ids: blockedLanes(sweep.occupied) }) });
    }
    for (const actor of objects.actors) {
      const { id, position_m, physics_object_kind } = actor;
      const previous = prior.get(id)?.actor;
      const { sweep, ...object } = projectObject(actor, previous);
      const overlap = otherActors[occupancy.findOverlap(object)];
      requireValid(!overlap, `Physics object ${id} overlaps active actor ${overlap?.id}`);
      actor.blocked_lane_ids = blockedLanes(object.occupied);
      next.set(id, object);
      if (sweep) sweeps.set(id, sweep);
      events.push({ type: previous ? "physics_object_motion" : "physics_object_spawned", object_id: id,
        kind: physics_object_kind, physics_state: actor.physics_state, position_m: [...position_m],
        blocked_lane_ids: [...actor.blocked_lane_ids], ...(sweep && { swept_blocked_lane_ids: blockedLanes(sweep.occupied) }),
        ...(actor.source_agent_id !== undefined && { source_agent_id: actor.source_agent_id, source_component_id: actor.source_component_id }) });
    }
    for (const { actor, from, takeover, separated, incident } of pedestrianPhysics.revisions.values()) {
      const { id, physics_state, position_m, crosswalk_id, source_vehicle_id, rider_role, boundary_external } = actor;
      const { sweep, ...shape } = projectObject(actor, from);
      const overlap = otherActors[occupancy.findOverlap(shape)];
      requireValid(!overlap, `Physics pedestrian ${id} overlaps active actor ${overlap?.id}`);
      actor.blocked_lane_ids = blockedLanes(shape.occupied);
      const incidentOrigin = incident ? { ...incident, position_m: [...incident.position_m] } : prior.get(id)?.incidentOrigin;
      next.set(id, incidentOrigin ? { ...shape, incidentOrigin } : shape);
      if (sweep) sweeps.set(id, sweep);
      const provenance = source_vehicle_id === undefined ? {} : { source_vehicle_id, rider_role };
      if (separated) events.push({ type: "rider_separated", agent_id: id, agent_type: "pedestrian", position_m: [...position_m], ...provenance });
      if (incident) events.push({ type: "pedestrian_incident_admitted", agent_id: id, agent_type: "pedestrian", boundary_external: true,
        source_edge_id: incident.source_edge_id, position_m: [...incident.position_m] });
      events.push({ type: physics_state === "moving" ? "pedestrian_physics_motion" : "pedestrian_physics_settled",
        agent_id: id, agent_type: "pedestrian", crosswalk_id, takeover, position_m: [...position_m],
        ...(boundary_external && { boundary_external }),
        blocked_lane_ids: [...actor.blocked_lane_ids], ...(sweep && { swept_blocked_lane_ids: blockedLanes(sweep.occupied) }), ...provenance });
    }
  }
  const issued = validateObjectSpawns(objects.actors, prior, next, detached);
  const nextSurface = prepareSurfacePatches(surface, input.surface_patches === undefined ? [] : input.surface_patches,
    input.cleared_surface_patches === undefined ? [] : input.cleared_surface_patches, events);
  const nextRoad = prepareRoadIncidents(road, input.road_incidents === undefined ? [] : input.road_incidents,
    input.cleared_road_incidents === undefined ? [] : input.cleared_road_incidents, lanes, buildRoute, events);
  const departingPedestrians = [];
  for (const id of pedestrianPhysics.returnIds) {
    const record = next.get(id);
    const { actor, incidentOrigin } = record;
    if (!incidentOrigin) continue;
    const { position_m, yaw_rad, source_edge_id } = incidentOrigin;
    const delta = actor.yaw_rad - yaw_rad;
    requireValid(Math.hypot(...actor.position_m.map((value, axis) => value - position_m[axis])) <= 0.15 &&
      Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) <= 0.08 &&
      Math.abs(actor.pitch_rad) <= 0.08 && Math.abs(actor.roll_rad) <= 0.08,
    `Pedestrian return requires an upright pose at the original walking location: ${id}`);
    const placement = projectObject({ ...actor, position_m, yaw_rad, pitch_rad: 0, roll_rad: 0 });
    const others = [...active.filter(agent => !revisions.has(agent.id)).map(snapshot), ...pedestrians.filter(person =>
      !pedestrianPhysics.takeovers.has(person.id)), ...roadsideStops.filter(row => row.clearTick === undefined || row.clearTick > tick).map(row => row.actor)]
      .map(roadsideBody);
    for (const [otherId, other] of next) if (otherId !== id) others.push(...(sweeps.get(otherId)?.footprints ?? [other]));
    others.push(...departingPedestrians);
    requireValid(createPhysicsOccupancy(others).findOverlap(placement) === -1 && !placement.occupied.some(({ segment, interval }) =>
      nextRoad.occupied.get(segment)?.some(other => other.from < interval.until && other.until > interval.from)),
    `Pedestrian return location is occupied: ${id}`);
    departingPedestrians.push(record);
    next.delete(id);
    events.push({ type: "pedestrian_physics_return", agent_id: id, agent_type: "pedestrian", boundary_external: true,
      source_edge_id, position_m: [...position_m] });
  }
  const returning = new Map();
  if (returned.length) {
    requireValid(![...contacts, ...sustained].some(row => row.agent_ids.some(id => returnIds.has(id))) &&
      !faults.some(row => returnIds.has(row.agent_id)), "Physics return conflicts with a contact or fault");
    const others = [...active.filter(agent => !revisions.has(agent.id)).map(snapshot), ...pedestrians.filter(person =>
      !pedestrianPhysics.takeovers.has(person.id))].map(roadsideBody);
    for (const { clearTick, actor } of roadsideStops) if (clearTick === undefined || clearTick > tick) others.push(roadsideBody(actor));
    for (const [id, record] of next) {
      if (!returnIds.has(id)) others.push(...(sweeps.get(id)?.footprints ?? [record]));
    }
    others.push(...departingPedestrians);
    const occupancy = createPhysicsOccupancy(others, returned.length);
    for (const row of returned) {
      const record = next.get(row.agent_id);
      const { agent, pose } = prepareReturn(row, record, nextRoad);
      const { body_bounds_m, ...nominal } = record.actor;
      const placement = project({ ...nominal, ...pose, roll_rad: 0 }, agent.profile);
      requireValid(placement.occupied.length > 0 && placement.occupied.every(({ segment, interval }) =>
        segment.location.lane_id === row.lane_id && !nextRoad.occupied.get(segment)?.some(other => other.from < interval.until && other.until > interval.from)),
      `Physics return footprint overlaps another road or closed space: ${agent.id}`);
      requireValid(occupancy.findOverlap(placement) === -1,
        `Physics return footprint overlaps another actor: ${agent.id}`);
      occupancy.add(placement);
      returning.set(agent.id, agent);
      next.delete(agent.id);
      events.push({ type: "vehicle_physics_return", agent_id: agent.id, lane_id: row.lane_id, s_m: row.s_m,
        position_m: pose.position_m, end_lane_id: agent.route.laneIds.at(-1) });
    }
  }
  const trafficObstacles = sweeps.size || departingPedestrians.length ?
    [...[...next].map(([id, blocked]) => sweeps.get(id) ?? blocked), ...departingPedestrians] : undefined;
  return { toDisable: revisions, returning, next, surface: nextSurface, road: nextRoad, events, trafficObstacles, issued, objectIds: objects.ids,
    pedestrianTakeovers: pedestrianPhysics.takeovers, pedestrianReturns, pedestrianCleared: pedestrianPhysics.clearIds,
    newRiders, issuedRiders: pedestrianPhysics.issuedRiders,
    changed: revisions.size > 0 || returning.size > 0 || cleared.length > 0 || objects.ids.size > 0 || clearedObjects.length > 0 ||
      pedestrianPhysics.revisions.size > 0 || pedestrianPhysics.clearIds.size > 0 || departingPedestrians.length > 0 };
}

