import { isDeepStrictEqual } from "node:util";
import { indexIds, isId, isRecord, requireValid } from "./road-map.mjs";

const MINUTE_MS = 60_000;
const LABEL = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}):00(?:\.0+)?(Z|[+-]\d{2}:\d{2})$/;
const METRICS = ["volume", "speed_kph", "occupancy_pct"];
const isVolume = value => Number.isSafeInteger(value) && value >= 0;
const isSpeed = value => Number.isFinite(value) && value >= 0;
const isOccupancy = value => Number.isFinite(value) && value >= 0 && value <= 100;

function minuteOf(timestamp) {
  if (typeof timestamp !== "string") return null;
  const parts = LABEL.exec(timestamp);
  if (!parts) return null;
  const local = Date.parse(`${parts[1]}:00Z`);
  const actual = Date.parse(timestamp);
  if (!Number.isFinite(actual) || !Number.isFinite(local) || new Date(local).toISOString().slice(0, 16) !== parts[1]) return null;
  return actual / MINUTE_MS;
}

function validateStudy(config, inventory) {
  requireValid(isRecord(config), "Expected a detector study configuration");
  const start = minuteOf(config.start_at);
  requireValid(start !== null, "Expected start_at with a time zone and minute precision");
  requireValid(config.timestamp_at === "start" || config.timestamp_at === "end", "Expected timestamp_at to be start or end");
  requireValid(Number.isSafeInteger(config.minutes) && config.minutes >= 1 && config.minutes <= 1440, "Expected 1 to 1440 study minutes");
  requireValid(Array.isArray(inventory), "Expected a static detector inventory");
  requireValid(indexIds(config.detectors, "study detector").size > 0, "Expected at least one study detector");
  const fieldByKey = new Map(inventory.map(row => [JSON.stringify([row.id, row.link_id]), row]));
  const assigned = new Set();
  const detectors = config.detectors.map(detector => {
    const { id, field_detector_id, field_link_id, role, lanes } = detector;
    requireValid(isId(field_detector_id) && isId(field_link_id) && isId(role), `Expected field detector, directional link and role for ${id}`);
    const field = fieldByKey.get(JSON.stringify([field_detector_id, field_link_id]));
    requireValid(field, `Study detector ${id} was not found on link ${field_link_id} in inventory`);
    requireValid(indexIds(lanes, `${id} study lane`).size > 0, `Expected at least one lane for ${id}`);
    for (const { field_lane_id } of lanes) {
      const key = JSON.stringify([field_detector_id, field_link_id, field_lane_id]);
      requireValid(isVolume(field_lane_id) && !assigned.has(key), `Invalid or repeated field lane for ${id}`);
      assigned.add(key);
    }
    return { id, role, field_detector_id, field_link_id, field, lanes: lanes.map(lane => ({ id: lane.id, field_lane_id: lane.field_lane_id })) };
  });
  return { start, detectors };
}

function laneReading(link, fieldLane, row) {
  const base = { id: fieldLane.id, field_lane_id: fieldLane.field_lane_id, volume: null, speed_kph: null, occupancy_pct: null,
    volume_by_class: null };
  if (!row) return { ...base, status: "missing_detector" };
  if (row.status !== 0) return { ...base, status: "detector_status", detector_status: row.status };
  const lanes = row.lanes.filter(reading => reading.link_id === link && reading.id === fieldLane.field_lane_id);
  requireValid(lanes.length <= 1, `Duplicate field lane ${fieldLane.field_lane_id} on link ${link}`);
  const [reading] = lanes;
  if (!reading) return { ...base, status: "missing_lane" };
  const classes = reading.vehicle_classes;
  const hasVolume = Array.isArray(classes) && classes.every(entry => isVolume(entry.count));
  const volume = hasVolume ? classes.reduce((sum, item) => sum + item.count, 0) : null;
  requireValid(volume === null || isVolume(volume), "Unexpected field volume overflow");
  return { ...base, status: volume === null ? "missing_volume" : "observed", volume,
    volume_by_class: hasVolume ? Object.fromEntries(classes.map(item => [item.type, item.count])) : null,
    speed_kph: volume > 0 && isSpeed(reading.speed_kph) ? reading.speed_kph : null,
    occupancy_pct: isOccupancy(reading.occupancy_pct) ? reading.occupancy_pct : null };
}

function fieldTotals(bins, detectors) {
  return detectors.map(({ id, role }, at) => {
    let complete_minutes = 0;
    let measured_volume = 0;
    let speed_vehicle_count = 0;
    let weightedSpeed = 0;
    let occupiedLaneMinutes = 0;
    let sumOccupancy = 0;
    const volumeByClass = new Map();
    for (const bin of bins) {
      const lanes = bin.detectors[at].lanes;
      if (lanes.every(lane => lane.volume !== null)) complete_minutes++;
      for (const lane of lanes) {
        if (lane.volume !== null) measured_volume += lane.volume;
        if (lane.speed_kph !== null) {
          speed_vehicle_count += lane.volume;
          weightedSpeed += lane.speed_kph * lane.volume;
        }
        if (lane.occupancy_pct !== null) {
          occupiedLaneMinutes++;
          sumOccupancy += lane.occupancy_pct;
        }
        for (const [type, count] of Object.entries(lane.volume_by_class ?? {})) {
          volumeByClass.set(type, (volumeByClass.get(type) ?? 0) + count);
        }
      }
    }
    return { id, role, complete_minutes, measured_volume, volume_by_class: Object.fromEntries(volumeByClass), speed_vehicle_count,
      weighted_speed_kph: speed_vehicle_count ? weightedSpeed / speed_vehicle_count : null,
      occupancy_lane_minutes: occupiedLaneMinutes, mean_occupancy_pct: occupiedLaneMinutes ? sumOccupancy / occupiedLaneMinutes : null };
  });
}

function stationSpeed(lanes) {
  if (lanes.some(lane => lane.volume === null || (lane.volume > 0 && lane.speed_kph === null))) return null;
  const volume = lanes.reduce((count, lane) => count + lane.volume, 0);
  return volume ? lanes.reduce((sum, lane) => sum + (lane.speed_kph ?? 0) * lane.volume, 0) / volume : null;
}

function fieldSlowdown(bins, detectors, settings) {
  requireValid(isRecord(settings) && Number.isFinite(settings.speed_below_kph) && settings.speed_below_kph > 0 &&
    Number.isSafeInteger(settings.min_consecutive_minutes) && settings.min_consecutive_minutes >= 1,
  "Invalid slowdown threshold or consecutive-minute requirement");
  const { speed_below_kph, min_consecutive_minutes } = settings;
  const speeds = detectors.map(({ id }, at) => {
    const rows = bins.map(bin => stationSpeed(bin.detectors[at].lanes));
    const isLow = speed => speed !== null && speed !== undefined && speed < speed_below_kph;
    const isHigh = speed => speed !== null && speed !== undefined && speed >= speed_below_kph;
    const episodes = [];
    let start = null;
    for (let minute = 0; minute <= rows.length; minute++) {
      if (isLow(rows[minute])) {
        if (start === null) start = minute;
      } else if (start !== null) {
        if (minute - start >= min_consecutive_minutes) episodes.push({ start_minute: start, end_minute: minute - 1,
          duration_minutes: minute - start, onset_observed: isHigh(rows[start - 1]), recovery_observed: isHigh(rows[minute]) });
        start = null;
      }
    }
    return { id, comparable_minutes: rows.filter(speed => speed !== null).length, low_speed_minutes: rows.filter(isLow).length, episodes };
  });
  return { speed_below_kph, min_consecutive_minutes, detectors: speeds };
}

export function buildObservedVdSeries(config, inventory, snapshots) {
  const { start, detectors } = validateStudy(config, inventory);
  const labelStart = start + Number(config.timestamp_at === "end");
  const observed = new Map();
  const byStation = new Map();
  for (const detector of detectors) {
    const key = detector.field_detector_id;
    if (!byStation.has(key)) byStation.set(key, []);
    byStation.get(key).push(detector);
  }
  for (const snapshot of snapshots) {
    requireValid(snapshot.interval_s === 60 && Array.isArray(snapshot.detectors), "Expected one-minute detector observations");
    for (const row of snapshot.detectors) {
      const bindings = byStation.get(row.id);
      const minute = minuteOf(row.collected_at);
      if (!bindings || minute === null || minute < labelStart || minute >= labelStart + config.minutes) continue;
      for (const { id, field_link_id, lanes } of bindings) {
        const key = JSON.stringify([minute, id]);
        const selected = lanes.map(lane => laneReading(field_link_id, lane, row));
        const previous = observed.get(key);
        requireValid(previous === undefined || isDeepStrictEqual(previous, selected), `Conflicting field observation for ${id} at ${row.collected_at}`);
        observed.set(key, selected);
      }
    }
  }
  const bins = Array.from({ length: config.minutes }, (_, minute_index) => {
    const minute = labelStart + minute_index;
    return { minute_index, label_utc: new Date(minute * MINUTE_MS).toISOString(), detectors: detectors.map(({ id, field_link_id, lanes }) => ({
      id, lanes: observed.get(JSON.stringify([minute, id])) ?? lanes.map(lane => laneReading(field_link_id, lane, null)),
    })) };
  });
  return { start_at: config.start_at, timestamp_at: config.timestamp_at, minutes: config.minutes, detectors, bins,
    totals: fieldTotals(bins, detectors), ...(config.slowdown === undefined ? {} : { slowdown: fieldSlowdown(bins, detectors, config.slowdown) }) };
}

function pairedMetric(pairs) {
  let paired = 0;
  let field_only = 0;
  let sim_only = 0;
  let neither = 0;
  let sum = 0;
  let absSum = 0;
  let squareSum = 0;
  for (const [field, sim] of pairs) {
    if (field === null && sim === null) neither++;
    else if (field === null) sim_only++;
    else if (sim === null) field_only++;
    else {
      const error = sim - field;
      paired++;
      sum += error;
      absSum += Math.abs(error);
      squareSum += error ** 2;
    }
  }
  return { paired, field_only, sim_only, neither, mae: paired ? absSum / paired : null,
    rmse: paired ? Math.sqrt(squareSum / paired) : null, bias: paired ? sum / paired : null };
}

export function compareVdSeries(observed, simulated) {
  const byBin = new Map();
  for (const { minute_index, detectors } of simulated) {
    requireValid(isVolume(minute_index) && !byBin.has(minute_index), "Invalid or duplicate simulated detector minute");
    indexIds(detectors, "simulated detector");
    const detectorMap = new Map(detectors.map(({ id, lanes }) => {
      indexIds(lanes, "simulated detector lane");
      for (const lane of lanes) requireValid((lane.volume === null || isVolume(lane.volume)) &&
        (lane.speed_kph === null || isSpeed(lane.speed_kph)) && (lane.occupancy_pct === null || isOccupancy(lane.occupancy_pct)),
      `Invalid simulated detector metrics for ${id}/${lane.id}`);
      return [id, new Map(lanes.map(lane => [lane.id, lane]))];
    }));
    byBin.set(minute_index, detectorMap);
  }
  return { detectors: observed.detectors.map(({ id, role, lanes }, detectorIndex) => ({
    id, role, lanes: lanes.map((lane, laneIndex) => ({ id: lane.id, metrics: Object.fromEntries(METRICS.map(metric => [metric,
      pairedMetric(observed.bins.map(({ minute_index, detectors }) => [detectors[detectorIndex].lanes[laneIndex][metric],
        byBin.get(minute_index)?.get(id)?.get(lane.id)?.[metric] ?? null])),
    ])) })),
  })) };
}
