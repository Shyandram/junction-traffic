import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadFreewayVdStudy } from "./freeway-vd-input.mjs";
import { requireValid } from "./road-map.mjs";

const fixture = fileURLToPath(new URL("./fixtures/wugu-vd/", import.meta.url));
const windows = ["am", "pm"];

function minuteStation(lanes) {
  if (!lanes.length || lanes.some(lane => lane.volume === null)) return null;
  const volume = lanes.reduce((total, lane) => total + lane.volume, 0);
  const speed = volume > 0 && lanes.every(lane => lane.volume === 0 || lane.speed_kph !== null);
  return { volume, speed_kph: speed ? lanes.reduce((total, lane) => total + lane.volume * (lane.speed_kph ?? 0), 0) / volume : null };
}

function compareMinutes(before, after, speedThreshold) {
  const volumes = before.flatMap((row, index) => row && after[index] ? [[row, after[index]]] : []);
  const speeds = volumes.filter(pair => pair.every(row => row.speed_kph !== null));
  function measure(side) {
    const volume = volumes.reduce((total, pair) => total + pair[side].volume, 0);
    const speedVolume = speeds.reduce((total, pair) => total + pair[side].volume, 0);
    return { volume: volumes.length ? volume : null,
      weighted_speed_kph: speedVolume ? speeds.reduce((total, pair) => {
        const row = pair[side];
        return total + row.speed_kph * row.volume;
      }, 0) / speedVolume : null,
      below_threshold_minutes: speeds.length ? speeds.filter(pair => pair[side].speed_kph < speedThreshold).length : null };
  }
  return { paired_volume_minutes: volumes.length, paired_speed_minutes: speeds.length, before: measure(0), after: measure(1) };
}

function detectorMinutes(field, detectorId) {
  return field.bins.map(bin => bin.detectors.find(row => row.id === detectorId).lanes);
}

function sameLane(first, second) {
  return first.id === second.id && first.field_lane_id === second.field_lane_id;
}

function unpairedLanes(lanes, otherLanes, minutes) {
  return lanes.filter(lane => !otherLanes.some(other => sameLane(lane, other))).map(({ id }) => {
    const volume = minutes.map(rows => rows.find(row => row.id === id).volume).filter(value => value !== null);
    return { id, observed_minutes: volume.length, positive_volume_minutes: volume.filter(value => value > 0).length,
      volume: volume.length ? volume.reduce((sum, value) => sum + value, 0) : null };
  });
}

function compareWindow(before, after, period) {
  requireValid(before.minutes === after.minutes && before.start_at.slice(10) === after.start_at.slice(10) &&
    before.timestamp_at === after.timestamp_at && before.slowdown.speed_below_kph === after.slowdown.speed_below_kph &&
    before.detectors.length === after.detectors.length, "Expected equally timed windows and matching detector sets");
  const threshold = before.slowdown.speed_below_kph;
  return { period, before_start_at: before.start_at, after_start_at: after.start_at, minutes: before.minutes, speed_threshold_kph: threshold,
    stations: before.detectors.map(detector => {
      const next = after.detectors.find(row => row.id === detector.id);
      requireValid(next?.field_detector_id === detector.field_detector_id && next.field_link_id === detector.field_link_id,
        `Detector binding changed for ${detector.id}`);
      const earlier = detectorMinutes(before, detector.id);
      const later = detectorMinutes(after, detector.id);
      const common = detector.lanes.filter(lane => next.lanes.some(row => sameLane(lane, row)));
      return { id: detector.id, role: detector.role, field_detector_id: detector.field_detector_id, field_link_id: detector.field_link_id,
        before_inventory_lanes: detector.field.lane_count, after_inventory_lanes: next.field.lane_count,
        station: compareMinutes(earlier.map(minuteStation), later.map(minuteStation), threshold),
        common_lanes: common.map(({ id }) => ({ id, ...compareMinutes(
          earlier.map(rows => minuteStation(rows.filter(row => row.id === id))),
          later.map(rows => minuteStation(rows.filter(row => row.id === id))), threshold) })),
        before_only_lanes: unpairedLanes(detector.lanes, next.lanes, earlier),
        after_only_lanes: unpairedLanes(next.lanes, detector.lanes, later) };
    }) };
}

export async function runWuguVdStudy(directory = fixture) {
  const load = (date, period) => {
    const day = join(directory, date);
    const folder = join(day, period);
    return loadFreewayVdStudy(join(folder, "study.json"), join(day, "VD.xml"), folder);
  };
  return { site: "wugu-freeway-1-north-exit", windows: await Promise.all(windows.map(async period => {
    const [before, after] = await Promise.all([load("20260506", period), load("20260513", period)]);
    return compareWindow(before.field, after.field, period);
  })) };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await runWuguVdStudy(process.argv[2]), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
