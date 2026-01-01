import { indexIds, isRecord, requireValid } from "./road-map.mjs";
import { visitRouteSections } from "./route-geometry.mjs";

const kinds = new Set(["bridge_failure", "surface_failure", "obstruction", "landslide", "slope_movement", "rockfall", "debris_flow"]);
const effects = new Set(["reported", "restricted", "closed"]);
const fields = new Set(["id", "kind", "lane_ids", "lane_ranges", "effect", "speed_limit_mps", "measurements"]);
const rangeFields = new Set(["lane_id", "from_s_m", "to_s_m"]);
const measurementFields = new Set(["debris_depth_m", "debris_volume_m3", "remaining_width_m", "slope_displacement_m", "surface_offset_m"]);

export function emptyRoadIncidents() {
  return { rows: new Map(), byLane: new Map(), occupied: new Map(), limits: new Map() };
}

function validateRanges(ranges, id, laneIds, buildRoute) {
  if (ranges === undefined) return;
  const error = `Invalid road incident range for ${id}`;
  requireValid(Array.isArray(ranges) && ranges.length > 0, error);
  const listed = new Set();
  for (const range of ranges) {
    requireValid(isRecord(range) && Object.keys(range).every(key => rangeFields.has(key)), error);
    const { lane_id: lane, from_s_m: from, to_s_m: to } = range;
    requireValid(laneIds.includes(lane) && !listed.has(lane) && Number.isFinite(from) && Number.isFinite(to) &&
      0 <= from && from < to && to <= buildRoute([lane]).parts[0].segment.length, error);
    listed.add(lane);
  }
}

export function prepareRoadIncidents(current, rows, cleared, lanes, buildRoute, events) {
  const ids = indexIds(rows, "road incident");
  requireValid(Array.isArray(cleared) && new Set(cleared).size === cleared.length &&
    Array.from(cleared).every(id => current.rows.has(id) && !ids.has(id)), "Invalid road incident clearance");
  if (!rows.length && !cleared.length) return current;
  const next = emptyRoadIncidents();
  next.rows = new Map(current.rows);
  for (const row of rows) {
    const { id, kind, lane_ids, lane_ranges, effect = "closed", speed_limit_mps: limit, measurements } = row;
    requireValid(Object.keys(row).every(key => fields.has(key)) && kinds.has(kind) && effects.has(effect) &&
      Array.isArray(lane_ids) && lane_ids.length > 0 && new Set(lane_ids).size === lane_ids.length &&
      Array.from(lane_ids).every(lane => lanes.has(lane)) &&
      (effect === "restricted" ? Number.isFinite(limit) && limit > 0 : limit === undefined) &&
      (measurements === undefined || isRecord(measurements) && Object.entries(measurements).every(([key, value]) =>
        measurementFields.has(key) && Number.isFinite(value) && value >= 0)), `Invalid road incident ${id}`);
    validateRanges(lane_ranges, id, lane_ids, buildRoute);
    events.push({ type: "road_incident_applied", incident_id: id, kind, effect, lane_ids: [...lane_ids], updated: next.rows.has(id),
      ...(lane_ranges && { lane_ranges: structuredClone(lane_ranges) }),
      ...(limit !== undefined && { speed_limit_mps: limit }) });
    next.rows.set(id, { id, kind, lane_ids: [...lane_ids], ...(lane_ranges && { lane_ranges: structuredClone(lane_ranges) }),
      ...(row.effect !== undefined && { effect }),
      ...(limit !== undefined && { speed_limit_mps: limit }), ...(measurements !== undefined && { measurements: { ...measurements } }) });
  }
  for (const id of cleared) {
    const { kind, lane_ids, lane_ranges } = next.rows.get(id);
    next.rows.delete(id);
    events.push({ type: "road_incident_cleared", incident_id: id, kind, lane_ids: [...lane_ids],
      ...(lane_ranges && { lane_ranges: structuredClone(lane_ranges) }) });
  }
  for (const { id, lane_ids, lane_ranges = [], effect = "closed", speed_limit_mps: cap } of next.rows.values()) {
    if (effect === "reported") continue;
    const ranges = new Map(lane_ranges.map(row => [row.lane_id, row]));
    for (const lane of lane_ids) {
      const { segment } = buildRoute([lane]).parts[0];
      const { from_s_m: from = 0, to_s_m: until = segment.length } = ranges.get(lane) ?? {};
      if (effect === "restricted") {
        if (!next.limits.has(lane)) next.limits.set(lane, []);
        next.limits.get(lane).push({ from, until, cap });
        continue;
      }
      if (from === 0 && until === segment.length) {
        if (!next.byLane.has(lane)) next.byLane.set(lane, []);
        next.byLane.get(lane).push(id);
      }
      if (!next.occupied.has(segment)) next.occupied.set(segment, []);
      next.occupied.get(segment).push({ id: null, from, until, road_incident: true, incident_id: id });
    }
  }
  return next;
}

export function roadIncidentSpeedLimit(limits, route, rear, front, cruise, braking, dt) {
  if (!limits.size && !route.has_movement_speed_limits) return Infinity;
  const brakingStep = braking * dt;
  const horizon = cruise * dt + cruise ** 2 / (2 * braking);
  let result = Infinity;
  visitRouteSections(route, rear, front + horizon, ({ segment, offset, end }) => {
    for (const { from, until, cap } of limits.get(segment.location.lane_id) ?? segment.speed_limits ?? []) {
      const start = offset + from;
      if (cap >= cruise || Math.min(end, offset + until) <= rear || start > front + horizon) continue;
      const gap = Math.max(0, start - front);
      const approach = Math.hypot(brakingStep, cap, Math.sqrt(2 * braking * gap)) - brakingStep;
      result = Math.min(result, Math.max(cap, approach));
    }
  });
  return result;
}
