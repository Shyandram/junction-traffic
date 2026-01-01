import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { indexIds, isVector, requireValid } from "./road-map.mjs";

const SECOND_NS = 1e9;
const EPSILON_M = 1e-8;
const defaultVehicle = agent => agent.type === "car" || agent.type === "motorcycle";

export function crosswalkRectangle(path, width, verticalTolerance = 0.5) {
  requireValid(Array.isArray(path) && path.length === 2 && path.every(isVector) && path[0][2] === path[1][2] &&
    Number.isFinite(width) && width > 0 && Number.isFinite(verticalTolerance) && verticalTolerance >= 0,
  "Expected a horizontal crosswalk path, positive width and valid elevation tolerance");
  const [[x0, y0, z0], [x1, y1]] = path;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const length = Math.hypot(dx, dy);
  requireValid(Number.isFinite(length) && length > EPSILON_M, "Expected distinct crosswalk endpoints");
  const ux = dx / length;
  const uy = dy / length;
  const halfWidth = width / 2;
  return ([x, y, z]) => {
    const longitudinal = (x - x0) * ux + (y - y0) * uy;
    const lateral = (y - y0) * ux - (x - x0) * uy;
    return longitudinal >= -EPSILON_M && longitudinal <= length + EPSILON_M &&
      Math.abs(lateral) <= halfWidth + EPSILON_M && Math.abs(z - z0) <= verticalTolerance + EPSILON_M;
  };
}

function actorFootprint(agent) {
  const { length_m, width_m, yaw_rad } = agent;
  return Number.isFinite(length_m) && length_m > 0 && Number.isFinite(width_m) && width_m > 0 &&
    Number.isFinite(yaw_rad) ? footprint(agent) : null;
}

const compareId = (a, b) => a < b ? -1 : Number(a > b);

/**
 * Count same-frame pedestrian and vehicle center membership in a closed crosswalk rectangle.
 * Proximity uses planar center distance. Body overlap uses positive-area oriented rectangles.
 * Omitted frames and missing dimensions never provide geometric evidence.
 */
export function createCrosswalkEncounterObserver({ path_m, width_m, vertical_tolerance_m = 0.5,
  includePedestrian = () => true, includeVehicle = defaultVehicle, near_m = 2 } = {}) {
  requireValid(typeof includePedestrian === "function" && typeof includeVehicle === "function" &&
    Number.isFinite(near_m) && near_m >= 0, "Expected crosswalk actor filters and a nonnegative proximity threshold");
  const inside = crosswalkRectangle(path_m, width_m, vertical_tolerance_m);
  const pedestrians = new Map();
  const pairs = new Map();
  const counts = { frames_observed: 0, missing_ticks: 0,
    frames_with_pedestrian: 0, frames_with_vehicle: 0, shared_frames: 0, near_frames: 0,
    body_comparable_frames: 0, body_overlap_frames: 0 };
  let firstTick = null;
  let lastTick = null;
  let lastTime = -1;
  let consecutiveTime = 0;

  return {
    observe({ tick, time_ns, agents }) {
      requireValid(Number.isSafeInteger(tick) && tick >= 0 && (lastTick === null || tick > lastTick) &&
        Number.isSafeInteger(time_ns) && time_ns >= 0 && time_ns > lastTime,
      "Expected increasing crosswalk encounter ticks and times");
      indexIds(agents, "crosswalk encounter agent");
      const walkers = [];
      const vehicles = [];
      for (const agent of agents) {
        if (agent.valid !== true || !isVector(agent.position_m) || !inside(agent.position_m)) continue;
        if (agent.type === "pedestrian") {
          if (includePedestrian(agent)) walkers.push({ agent, body: actorFootprint(agent) });
        } else if (includeVehicle(agent)) vehicles.push({ agent, body: actorFootprint(agent) });
      }
      if (lastTick !== null) {
        counts.missing_ticks += tick - lastTick - 1;
        if (tick === lastTick + 1) consecutiveTime += time_ns - lastTime;
      }
      firstTick ??= tick;
      lastTick = tick;
      lastTime = time_ns;
      counts.frames_observed++;
      counts.frames_with_pedestrian += Number(walkers.length > 0);
      counts.frames_with_vehicle += Number(vehicles.length > 0);
      counts.shared_frames += Number(walkers.length > 0 && vehicles.length > 0);
      let frameNear = false;
      let frameComparable = false;
      let frameOverlap = false;

      for (const { agent: pedestrian, body: pedestrianBody } of walkers) {
        const { id } = pedestrian;
        if (!pedestrians.has(id)) pedestrians.set(id, { id, frames_in_region: 0, frames_with_vehicle: 0, near_frames: 0,
          body_comparable_frames: 0, body_overlap_frames: 0, first_in_region_tick: tick, last_in_region_tick: tick,
          first_with_vehicle_tick: null, first_near_tick: null, first_body_overlap_tick: null });
        const person = pedestrians.get(id);
        person.frames_in_region++;
        person.last_in_region_tick = tick;
        if (vehicles.length === 0) continue;
        person.frames_with_vehicle++;
        person.first_with_vehicle_tick ??= tick;
        let nearVehicle = false;
        let comparableVehicle = false;
        let overlappingVehicle = false;
        for (const { agent: vehicle, body: vehicleBody } of vehicles) {
          const key = JSON.stringify([id, vehicle.id]);
          if (!pairs.has(key)) pairs.set(key, { pedestrian_id: id, vehicle_id: vehicle.id, shared_frames: 0,
            near_frames: 0, body_comparable_frames: 0, body_overlap_frames: 0, min_center_distance_m: Infinity,
            first_shared_tick: tick, last_shared_tick: tick, first_near_tick: null, first_body_overlap_tick: null });
          const pair = pairs.get(key);
          const distance = Math.hypot(pedestrian.position_m[0] - vehicle.position_m[0], pedestrian.position_m[1] - vehicle.position_m[1]);
          pair.shared_frames++;
          pair.last_shared_tick = tick;
          pair.min_center_distance_m = Math.min(pair.min_center_distance_m, distance);
          if (distance <= near_m + EPSILON_M) {
            pair.near_frames++;
            pair.first_near_tick ??= tick;
            nearVehicle = true;
          }
          if (pedestrianBody && vehicleBody) {
            pair.body_comparable_frames++;
            comparableVehicle = true;
            if (footprintsOverlap(pedestrianBody, vehicleBody)) {
              pair.body_overlap_frames++;
              pair.first_body_overlap_tick ??= tick;
              overlappingVehicle = true;
            }
          }
        }
        person.near_frames += Number(nearVehicle);
        person.body_comparable_frames += Number(comparableVehicle);
        person.body_overlap_frames += Number(overlappingVehicle);
        if (nearVehicle) person.first_near_tick ??= tick;
        if (overlappingVehicle) person.first_body_overlap_tick ??= tick;
        frameNear ||= nearVehicle;
        frameComparable ||= comparableVehicle;
        frameOverlap ||= overlappingVehicle;
      }
      counts.near_frames += Number(frameNear);
      counts.body_comparable_frames += Number(frameComparable);
      counts.body_overlap_frames += Number(frameOverlap);
    },
    result() {
      const people = [...pedestrians.values()].sort((a, b) => compareId(a.id, b.id));
      const joint = [...pairs.values()].sort((a, b) =>
        compareId(a.pedestrian_id, b.pedestrian_id) || compareId(a.vehicle_id, b.vehicle_id));
      const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
      const nonzero = (rows, key) => rows.filter(row => row[key] > 0).length;
      const exposure = { ...counts, first_tick: firstTick, last_tick: lastTick, consecutive_observed_s: consecutiveTime / SECOND_NS,
        unique_pedestrians: people.length, pedestrians_with_vehicle: nonzero(people, "frames_with_vehicle"),
        pedestrians_with_near_vehicle: nonzero(people, "near_frames"),
        pedestrians_with_body_overlap: nonzero(people, "body_overlap_frames"),
        pedestrian_frames_in_region: sum(people, "frames_in_region"), pedestrian_frames_with_vehicle: sum(people, "frames_with_vehicle"),
        near_pedestrian_frames: sum(people, "near_frames"), body_comparable_pedestrian_frames: sum(people, "body_comparable_frames"),
        body_overlap_pedestrian_frames: sum(people, "body_overlap_frames"),
        distinct_pairs: joint.length, distinct_near_pairs: nonzero(joint, "near_frames"),
        distinct_body_comparable_pairs: nonzero(joint, "body_comparable_frames"),
        distinct_body_overlap_pairs: nonzero(joint, "body_overlap_frames"), shared_pair_frames: sum(joint, "shared_frames"),
        near_pair_frames: sum(joint, "near_frames"), body_comparable_pair_frames: sum(joint, "body_comparable_frames"),
        body_overlap_pair_frames: sum(joint, "body_overlap_frames") };
      return { method: "crosswalk-encounter-v1", near_m, vertical_tolerance_m, exposure,
        pedestrians: people.map(row => ({ ...row })), pairs: joint.map(row => ({ ...row })) };
    },
  };
}
