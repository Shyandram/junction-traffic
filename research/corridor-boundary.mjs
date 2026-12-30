import { isId, isRecord, isVector, requireValid } from "./road-map.mjs";
import { PERMISSIVE_GREEN } from "./signal-timeline.mjs";

export const SYNCHRONOUS_BOUNDARY = "synchronous-v1";
export class InvalidBoundaryAction extends Error {}

export const SYNCHRONOUS_ACTION_FIELDS = Object.freeze([
  "target_tick", "arrivals", "receiving_slots", "receiving_groups", "signals", "physics", "speed_caps", "pedestrian_speed_caps",
  "lane_change_requests", "vehicle_failures", "vehicle_repairs", "emergency_signals", "pedestrian_arrivals", "pedestrian_incident_arrivals",
]);
const inputFields = new Set(SYNCHRONOUS_ACTION_FIELDS);
const arrivalFields = new Set(["id", "type", "variant", "tick", "original_request_tick", "start_lane_id", "end_lane_id", "route_lane_ids",
  "desired_mps", "entry_front_s_m", "entry_speed_mps", "entry_lateral_offset_m", "length_m", "width_m", "height_m",
  "response_role", "response_to", "missed_exit_end_lane_id", "red_entry", "transit_stop_ids"]);
const signalStates = new Set(["red", "red_yellow", "yellow", "green", PERMISSIVE_GREEN, "unknown"]);

export function validateBoundaryArrivals(arrivals) {
  requireValid(Array.isArray(arrivals) && Array.from(arrivals).every(row => isRecord(row) &&
    Object.keys(row).every(key => arrivalFields.has(key)) && Number.isFinite(row.entry_front_s_m)),
  "Expected boundary arrivals with a finite entry_front_s_m and supported fields");
}

export function parseSpeedCaps(rows, label) {
  requireValid(Array.isArray(rows), `Expected a ${label} array`);
  const caps = new Map();
  for (const row of rows) {
    requireValid(isRecord(row) && Object.keys(row).length === 2 && isId(row.agent_id) &&
      Number.isFinite(row.max_speed_mps) && row.max_speed_mps >= 0 && !caps.has(row.agent_id),
    `Invalid or duplicate ${label}`);
    caps.set(row.agent_id, row.max_speed_mps);
  }
  return caps;
}

function parseVehicleRepairs(rows) {
  requireValid(Array.isArray(rows), "Expected a vehicle repair array");
  const repairs = new Set();
  for (const row of rows) {
    requireValid(isRecord(row) && Object.keys(row).length === 1 && isId(row.agent_id) && !repairs.has(row.agent_id),
      "Invalid or duplicate vehicle repair");
    repairs.add(row.agent_id);
  }
  return repairs;
}

export function parseLaneChangeRequests(rows) {
  requireValid(Array.isArray(rows), "Expected a lane-change request array");
  const requests = new Map();
  for (const row of rows) {
    requireValid(isRecord(row) && Object.keys(row).length === 2 && isId(row.agent_id) &&
      isId(row.zone_id) && !requests.has(row.agent_id), "Invalid or duplicate lane-change request");
    requests.set(row.agent_id, row.zone_id);
  }
  return requests;
}

function parseReceivingGroups(rows) {
  if (rows === undefined) return undefined;
  requireValid(Array.isArray(rows), "Expected a receiving groups array");
  const groups = new Set(), byAgent = new Map();
  for (const row of rows) {
    requireValid(isRecord(row) && Object.keys(row).length === 3 && isId(row.id) && !groups.has(row.id) &&
      Number.isSafeInteger(row.slots) && row.slots >= 0 && Array.isArray(row.agent_ids) && row.agent_ids.length > 0,
    "Invalid or duplicate receiving group");
    groups.add(row.id);
    const capacity = { slots: row.slots };
    for (const id of row.agent_ids) {
      requireValid(isId(id) && !byAgent.has(id), "Invalid or duplicate receiving group agent");
      byAgent.set(id, capacity);
    }
  }
  return byAgent;
}

export function compileBoundaryExchange(config, map) {
  const { boundary_exchange: protocol, external_signal_group_ids: ids = [] } = config;
  if (protocol === undefined) {
    requireValid(config.external_signal_group_ids === undefined, "External signals require a synchronous boundary");
    return null;
  }
  requireValid(protocol === SYNCHRONOUS_BOUNDARY && config.external_flow === true, "Invalid synchronous corridor boundary configuration");
  const known = new Set(map.signal_groups.map(group => group.id));
  requireValid(Array.isArray(ids) && new Set(ids).size === ids.length && Array.from(ids).every(id => known.has(id)),
    "Invalid external signal group IDs");
  const externalIds = [...ids];

  return function parse(actions, tick) {
    requireValid(isRecord(actions) && Object.keys(actions).every(key => inputFields.has(key)), "Invalid synchronous boundary fields");
    const { target_tick: target, arrivals = [], receiving_slots: receivingSlots = Number.MAX_SAFE_INTEGER,
      receiving_groups: receivingGroups, signals = {}, physics,
      speed_caps: speedCaps = [], pedestrian_speed_caps: pedestrianSpeedCaps = [], lane_change_requests: laneChangeRequests = [],
      vehicle_failures: vehicleFailures = [], vehicle_repairs: vehicleRepairs = [], pedestrian_arrivals: pedestrianArrivals = [],
      pedestrian_incident_arrivals: pedestrianIncidents = [] } = actions;
    requireValid(target === tick, `Expected synchronous boundary target_tick ${tick}`);
    validateBoundaryArrivals(arrivals);
    requireValid(Array.isArray(pedestrianArrivals) && Array.from(pedestrianArrivals).every(row => isRecord(row) &&
      Object.keys(row).length === (Object.hasOwn(row, "crossing_visit") ? 5 : 4) &&
      (!Object.hasOwn(row, "crossing_visit") || Number.isSafeInteger(row.crossing_visit) && row.crossing_visit >= 1) &&
      isId(row.id) && isId(row.crosswalk_id) && (row.direction === 1 || row.direction === -1) &&
      Number.isFinite(row.speed_mps) && row.speed_mps > 0), "Invalid pedestrian boundary arrivals");
    requireValid(Array.isArray(pedestrianIncidents) && Array.from(pedestrianIncidents).every(row => isRecord(row) &&
      Object.keys(row).length === 4 && isId(row.id) && isId(row.source_edge_id) && isVector(row.position_m) && Number.isFinite(row.yaw_rad)),
    "Invalid pedestrian incident boundary arrivals");
    requireValid(receivingGroups === undefined || !Object.hasOwn(actions, "receiving_slots"),
      "Use either receiving slots or receiving groups");
    requireValid(isRecord(signals) && Object.keys(signals).length === externalIds.length &&
      externalIds.every(id => Object.hasOwn(signals, id) && signalStates.has(signals[id])), "Expected one valid state for each external signal group");
    return { arrivals, pedestrianArrivals, pedestrianIncidents, receivingSlots, receivingByAgent: parseReceivingGroups(receivingGroups), physics,
      speedCaps: parseSpeedCaps(speedCaps, "speed cap"),
      pedestrianSpeedCaps: parseSpeedCaps(pedestrianSpeedCaps, "pedestrian speed cap"),
      laneChangeRequests: parseLaneChangeRequests(laneChangeRequests),
      vehicleFailures: parseSpeedCaps(vehicleFailures, "vehicle failure"), vehicleRepairs: parseVehicleRepairs(vehicleRepairs),
      signalOverrides: new Map(externalIds.map(id => [id,
      { state: signals[id], source: "external", tick, until_tick: tick + 1 }])) };
  };
}

export function boundaryProfile({ id, length_m: length = undefined, width_m: width = undefined, height_m: height = undefined }, base) {
  requireValid([length, width, height].every(value => value === undefined || Number.isFinite(value) && value > 0),
    `Invalid external vehicle dimensions: ${id}`);
  if (length === undefined && width === undefined && height === undefined) return base;
  return { ...base, length: length ?? base.length, width: width ?? base.width, height: height ?? base.height,
    longVehicle: base.longVehicle || length > base.length };
}

export function boundaryResult(incoming, events, incomingPedestrians = []) {
  const entered = [];
  const exited = [];
  const removed = [];
  const pedestrianEntered = [], pedestrianExited = [], pedestrianTakenOver = [], pedestrianCaptured = [], pedestrianResumed = [], pedestrianRemoved = [];
  for (const event of events) {
    if (!event.boundary_external) continue;
    if (event.agent_type === "pedestrian") {
      if (event.type === "spawn") pedestrianEntered.push(event.agent_id);
      else if (event.reason === "crosswalk_cleared") {
        const { agent_id: id, tick, crosswalk_id, direction, position_m } = event;
        pedestrianExited.push({ id, tick, crosswalk_id, direction, position_m });
      } else if (event.takeover && (event.type === "pedestrian_physics_motion" || event.type === "pedestrian_physics_settled")) {
        const { agent_id: id, tick, crosswalk_id, position_m } = event;
        pedestrianTakenOver.push({ id, tick, crosswalk_id, position_m });
      } else if (event.type === "pedestrian_incident_admitted") {
        const { agent_id: id, tick, source_edge_id, position_m } = event;
        pedestrianCaptured.push({ id, tick, source_edge_id, position_m });
      } else if (event.type === "pedestrian_physics_return") {
        const { agent_id: id, tick, crosswalk_id, source_edge_id, position_m } = event;
        pedestrianResumed.push({ id, tick, ...(crosswalk_id !== undefined && { crosswalk_id }),
          ...(source_edge_id !== undefined && { source_edge_id }), position_m });
      } else if (event.reason === "pedestrian_physics_cleared") {
        const { agent_id: id, tick, crosswalk_id, source_edge_id, reason } = event;
        pedestrianRemoved.push({ id, tick, ...(crosswalk_id !== undefined && { crosswalk_id }),
          ...(source_edge_id !== undefined && { source_edge_id }), reason });
      }
      continue;
    }
    if (event.type === "spawn") entered.push(event.agent_id);
    else if (event.reason === "boundary_transfer") {
      const { agent_id: id, tick, lane_id, s_m, speed_mps, position_m } = event;
      exited.push({ id, tick, lane_id, s_m, speed_mps, position_m });
    } else if (event.reason === "disabled_vehicle_cleared") {
      removed.push({ id: event.agent_id, tick: event.tick, reason: event.reason });
    }
  }
  const admitted = new Set(entered);
  const pedestrianAdmitted = new Set(pedestrianEntered);
  return { requested: incoming.map(({ id }) => ({ id, status: admitted.has(id) ? "entered" : "queued" })), entered, exited,
    ...(removed.length > 0 && { removed }),
    ...((incomingPedestrians.length || pedestrianEntered.length || pedestrianExited.length ||
      pedestrianTakenOver.length || pedestrianCaptured.length || pedestrianResumed.length || pedestrianRemoved.length) && { pedestrians: {
      requested: incomingPedestrians.map(({ id }) => ({ id, status: pedestrianAdmitted.has(id) ? "entered" : "queued" })),
      entered: pedestrianEntered, exited: pedestrianExited,
      ...(pedestrianTakenOver.length && { taken_over: pedestrianTakenOver }),
      ...(pedestrianCaptured.length && { captured: pedestrianCaptured }),
      ...(pedestrianResumed.length && { resumed: pedestrianResumed }),
      ...(pedestrianRemoved.length && { removed: pedestrianRemoved }),
    } }) };
}
