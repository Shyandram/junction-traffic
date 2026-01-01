import { createHash } from "node:crypto";
import { isId, isRecord, requireValid } from "./road-map.mjs";

const MINUTE_NS = 60e9;
const VEHICLE_TYPES = new Map([["S", "car"], ["M", "motorcycle"], ["L", "car"], ["T", "car"]]);
export const MEASURED_VD_CLASSES = "measured";
const MEASURED_VEHICLE_TYPES = new Map([...VEHICLE_TYPES, ["L", "heavy_vehicle"], ["T", "articulated_vehicle"]]);
const laneKey = (detectorId, laneId) => JSON.stringify([detectorId, laneId]);
const validCount = value => Number.isSafeInteger(value) && value >= 0;

function bindRoutes(observed, routes) {
  requireValid(Array.isArray(routes) && routes.length > 0, "Expected at least one VD boundary route");
  const detectors = new Map(observed.detectors.map(detector => [detector.id, detector]));
  const seen = new Set();
  return routes.map(route => {
    requireValid(isRecord(route), "Expected a VD boundary route");
    const { detector_id, lane_id, start_lane_id, end_lane_id } = route;
    requireValid([detector_id, lane_id, start_lane_id, end_lane_id].every(isId), "Invalid VD boundary route IDs");
    const detector = detectors.get(detector_id);
    const lane = detector?.lanes.find(row => row.id === lane_id);
    requireValid(lane, `Unknown VD boundary lane ${detector_id}/${lane_id}`);
    const key = laneKey(detector_id, lane_id);
    requireValid(!seen.has(key), `Repeated VD boundary lane ${detector_id}/${lane_id}`);
    seen.add(key);
    return { detector_id, lane_id, start_lane_id, end_lane_id, field_detector_id: detector.field_detector_id,
      field_link_id: detector.field_link_id, field_lane_id: lane.field_lane_id };
  });
}

function orderedVehicles(reading, vehicleTypes) {
  requireValid(validCount(reading.volume) && isRecord(reading.volume_by_class), "Invalid measured VD boundary volume");
  const counts = new Map(Object.entries(reading.volume_by_class));
  for (const [vehicleClass, count] of counts) {
    requireValid(vehicleTypes.has(vehicleClass), `Unsupported VD boundary vehicle class ${vehicleClass}`);
    requireValid(validCount(count), `Invalid measured VD boundary count for ${vehicleClass}`);
  }
  requireValid([...counts.values()].reduce((total, count) => total + count, 0) === reading.volume,
    "VD boundary class counts do not match the measured lane total");

  const slots = [];
  // Distribute each class throughout the minute. Stable sort breaks phase ties in type order.
  for (const [vehicle_class, type] of vehicleTypes) {
    const count = counts.get(vehicle_class) ?? 0;
    for (let index = 0; index < count; index++) {
      slots.push({ type, vehicle_class, class_ordinal: index + 1, phase: (index + 0.5) / count });
    }
  }
  return slots.sort((a, b) => a.phase - b.phase);
}

/** Schedule measured, already-realized flow within a contiguous slice of observed minutes. */
export function buildVdBoundaryDemand(observed, routes, {
  step_ns, start_minute_index = 0, minutes = observed?.minutes - start_minute_index, fallback_desired_mps = 5, vehicle_classes = "legacy",
  arrival_timing,
} = {}) {
  requireValid(isRecord(observed) && Array.isArray(observed.detectors) && Array.isArray(observed.bins) &&
    observed.minutes === observed.bins.length, "Expected a measured VD series");
  requireValid(validCount(start_minute_index) && validCount(minutes) && minutes > 0 &&
    start_minute_index + minutes <= observed.minutes && Number.isSafeInteger(minutes * MINUTE_NS),
  "Invalid VD boundary study slice");
  requireValid(Number.isSafeInteger(step_ns) && step_ns > 0, "Expected a positive integer VD boundary step_ns");
  requireValid(Number.isFinite(fallback_desired_mps) && fallback_desired_mps > 0,
    "Expected a positive fallback_desired_mps for VD boundary demand");
  requireValid(vehicle_classes === "legacy" || vehicle_classes === MEASURED_VD_CLASSES, "Unknown VD vehicle class policy");
  const vehicleTypes = vehicle_classes === MEASURED_VD_CLASSES ? MEASURED_VEHICLE_TYPES : VEHICLE_TYPES;
  const bindings = bindRoutes(observed, routes);
  let retimed;
  if (arrival_timing !== undefined) {
    const knownDetectors = new Set(bindings.map(row => row.detector_id));
    const { seed, detector_ids } = arrival_timing ?? {};
    requireValid(isRecord(arrival_timing) && Number.isSafeInteger(seed) && seed >= 0 &&
      Array.isArray(detector_ids) && detector_ids.length > 0 && new Set(detector_ids).size === detector_ids.length &&
      detector_ids.every(id => knownDetectors.has(id)), "Invalid stratified VD arrival timing");
    retimed = new Set(detector_ids);
  }
  const arrivals = [];
  const missing_minutes = [];
  const coverageMinutes = [];
  for (let offset = 0; offset < minutes; offset++) {
    const minuteIndex = start_minute_index + offset;
    const { minute_index, label_utc, detectors } = observed.bins[minuteIndex];
    requireValid(minute_index === minuteIndex && isId(label_utc), "Invalid measured VD minute label or index");
    const detectorsById = new Map(detectors.map(detector => [detector.id, detector]));
    const startNs = offset * MINUTE_NS;
    const firstTick = Math.max(1, Math.ceil(startNs / step_ns));
    const lastTick = Math.ceil((startNs + MINUTE_NS) / step_ns) - 1;
    const lanes = [];
    let known_volume = null;
    let complete = true;

    for (const { start_lane_id, end_lane_id, ...origin } of bindings) {
      const { detector_id, lane_id } = origin;
      const detector = detectorsById.get(detector_id);
      const reading = detector?.lanes.find(lane => lane.id === lane_id);
      const status = reading?.status ?? (detector ? "missing_lane" : "missing_detector");
      const volume = status === "observed" ? reading.volume : null;
      const speed_kph = status === "observed" ? reading.speed_kph : null;
      lanes.push({ detector_id, lane_id, status, volume, speed_kph,
        ...(reading?.detector_status === undefined ? {} : { detector_status: reading.detector_status }) });
      if (volume === null) {
        complete = false;
        continue;
      }

      const slots = orderedVehicles(reading, vehicleTypes);
      known_volume = (known_volume ?? 0) + volume;
      if (volume === 0) continue;
      requireValid(firstTick <= lastTick, `No positive simulator tick in measured VD minute ${minute_index}`);
      requireValid(speed_kph === null || (Number.isFinite(speed_kph) && speed_kph >= 0), "Invalid measured VD boundary speed");
      const entry_speed_mps = (speed_kph ?? 0) / 3.6;
      const desired_mps = entry_speed_mps || fallback_desired_mps;
      for (const [index, { vehicle_class, class_ordinal, type }] of slots.entries()) {
        const id = `vd:${JSON.stringify([detector_id, lane_id, label_utc, vehicle_class, class_ordinal])}`;
        const fraction = retimed?.has(detector_id) ?
          createHash("sha256").update(JSON.stringify([arrival_timing.seed, id])).digest().readUInt32BE(0) / 2 ** 32 : 0.5;
        const timeNs = startNs + ((index + fraction) / volume) * MINUTE_NS;
        const tick = Math.max(firstTick, Math.min(lastTick, Math.floor(timeNs / step_ns)));
        arrivals.push({ id, tick, type, start_lane_id, end_lane_id, desired_mps, entry_speed_mps,
          vd_origin: { ...origin, minute_index, label_utc, vehicle_class, class_ordinal, speed_kph,
            car_proxy: type === "car" && (vehicle_class === "L" || vehicle_class === "T"),
            fallback_desired_speed: entry_speed_mps === 0 } });
      }
    }
    if (!complete) missing_minutes.push(minute_index);
    coverageMinutes.push({ minute_index, label_utc, complete, measured_volume: complete ? known_volume : null, known_volume, lanes });
  }

  arrivals.sort((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : Number(a.id > b.id)));
  return { arrivals, coverage: { start_minute_index, minute_count: minutes, minutes: coverageMinutes, missing_minutes } };
}
