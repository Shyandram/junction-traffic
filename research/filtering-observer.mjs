import { indexIds, isId, isRecord, isVector, requireValid } from "./road-map.mjs";

const TOLERANCE_M = 1e-8;

function compileStrip(settings) {
  requireValid(isRecord(settings), "Expected a filtering observation strip");
  const { centerline_m, width_m, entry_gap_m = 6, vertical_tolerance_m = 0.5,
    min_lateral_clearance_m = 0.05, max_heading_difference_rad = Math.PI / 3 } = settings;
  requireValid(Array.isArray(centerline_m) && centerline_m.length === 2 && isVector(centerline_m[0]) &&
    isVector(centerline_m[1]) && Math.abs(centerline_m[0][2] - centerline_m[1][2]) <= TOLERANCE_M,
  "Expected two points in a planar filtering strip");
  const [[x0, y0, z0], [x1, y1]] = centerline_m;
  const length = Math.hypot(x1 - x0, y1 - y0);
  requireValid(Number.isFinite(length) && length > TOLERANCE_M, "Invalid filtering strip length");
  requireValid(Number.isFinite(width_m) && width_m > 0, "Invalid filtering strip width");
  requireValid(Number.isFinite(entry_gap_m) && entry_gap_m > 0, "Invalid filtering entry gap");
  requireValid(Number.isFinite(vertical_tolerance_m) && vertical_tolerance_m >= 0, "Invalid filtering vertical tolerance");
  requireValid(Number.isFinite(min_lateral_clearance_m) && min_lateral_clearance_m >= 0, "Invalid filtering lateral clearance");
  requireValid(Number.isFinite(max_heading_difference_rad) && max_heading_difference_rad > 0 &&
    max_heading_difference_rad <= Math.PI / 2, "Invalid filtering heading tolerance");

  const forwardX = (x1 - x0) / length;
  const forwardY = (y1 - y0) / length;
  const minHeadingCosine = Math.cos(max_heading_difference_rad);
  const halfWidth = width_m / 2;
  function project({ position_m, yaw_rad, length_m, width_m, velocity_mps }) {
    if (!isVector(position_m) || !Number.isFinite(yaw_rad) || !Number.isFinite(length_m) || length_m <= 0 ||
      !Number.isFinite(width_m) || width_m <= 0 || Math.abs(position_m[2] - z0) > vertical_tolerance_m + TOLERANCE_M) return null;
    const angleX = Math.cos(yaw_rad);
    const angleY = Math.sin(yaw_rad);
    const headingS = angleX * forwardX + angleY * forwardY;
    const speed = isVector(velocity_mps) ? velocity_mps[0] * forwardX + velocity_mps[1] * forwardY : null;
    if (headingS < minHeadingCosine || speed !== null && speed < -TOLERANCE_M) return null;
    const headingD = Math.abs(-angleX * forwardY + angleY * forwardX);
    const [relativeX, relativeY] = [position_m[0] - x0, position_m[1] - y0];
    const s = relativeX * forwardX + relativeY * forwardY;
    const d = -relativeX * forwardY + relativeY * forwardX;
    // Project the oriented body onto the two strip axes, enclosing each corner.
    const extentS = (headingS * length_m + headingD * width_m) / 2;
    const extentD = (headingD * length_m + headingS * width_m) / 2;
    const rear = s - extentS;
    const front = s + extentS;
    const low = d - extentD;
    const high = d + extentD;
    if (![rear, front, low, high].every(Number.isFinite) || rear < -TOLERANCE_M || front > length + TOLERANCE_M ||
      low < -halfWidth - TOLERANCE_M || high > halfWidth + TOLERANCE_M) return null;
    return { rear, front, low, high, speed };
  }
  return { project, entryGap: entry_gap_m, minClearance: min_lateral_clearance_m };
}

function constrainPositive(range, before, after) {
  if (!range || (before <= 0 && after <= 0)) return null;
  const [start, end] = range;
  if (before > 0 && after > 0) return range;
  const root = before / (before - after);
  const lower = before <= 0 ? Math.max(start, root) : start;
  const upper = after <= 0 ? Math.min(end, root) : end;
  return lower < upper ? [lower, upper] : null;
}

function minimumClearance(beforeCar, beforeBike, car, bike) {
  const first = constrainPositive([0, 1], beforeBike.front - beforeCar.rear, bike.front - car.rear);
  const overlap = constrainPositive(first, beforeCar.front - beforeBike.rear, car.front - bike.rear);
  if (!overlap) return null;
  const [left0, left1] = [beforeBike.low - beforeCar.high, bike.low - car.high];
  const [right0, right1] = [beforeCar.low - beforeBike.high, car.low - bike.high];
  const clearance = at => Math.max(left0 * (1 - at) + left1 * at, right0 * (1 - at) + right1 * at);
  const [start, end] = overlap;
  const switchSide = (left0 - right0) / ((left0 - right0) - (left1 - right1));
  const extremes = Math.min(clearance(start), clearance(end));
  return switchSide > start && switchSide < end ? Math.min(extremes, clearance(switchSide)) : extremes;
}

function readActors(agents, project, include, identity) {
  const cars = new Map();
  const bikes = new Map();
  for (const agent of agents) {
    if (agent.valid !== true || (agent.type !== "car" && agent.type !== "motorcycle") || !include(agent)) continue;
    const footprint = project(agent);
    if (!footprint) continue;
    const key = identity(agent);
    requireValid(isId(key), `Invalid filtering identity for ${agent.id}`);
    const group = agent.type === "car" ? cars : bikes;
    group.set(key, group.has(key) ? null : { id: agent.id, key, ...footprint });
  }
  return { cars, bikes };
}

function compareIds(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function lateralGap(car, bike, side) {
  return side === "left" ? bike.low - car.high : car.low - bike.high;
}

function observeReturn(pair, car, bike, tick, time, lastTick, lastTime, settings) {
  const { end_time_ns: passed } = pair.event;
  if (tick !== lastTick + 1 || car?.id !== pair.car.id || bike?.id !== pair.bike.id) {
    return { outcome: "censored", reason: "continuity_lost", observed_s: (lastTime - passed) / 1e9 };
  }
  const before = lateralGap(pair.car, pair.bike, pair.returnSide);
  const after = lateralGap(car, bike, pair.returnSide);
  const threshold = settings.lateral_clearance_m;
  if (after <= threshold) {
    const fraction = (before - threshold) / (before - after);
    const rejoined = lastTime + fraction * (time - lastTime);
    if (rejoined - passed <= settings.window_s * 1e9) {
      const interpolate = (a, b) => a === null || b === null ? null : a + (b - a) * fraction;
      const gap = interpolate(pair.bike.rear - pair.car.front, bike.rear - car.front);
      if (gap < -TOLERANCE_M) return { outcome: "lost_longitudinal_order", observed_s: (rejoined - passed) / 1e9 };
      return { outcome: "rejoined", elapsed_since_pass_s: (rejoined - passed) / 1e9, rear_gap_m: Math.max(0, gap),
        car_speed_mps: interpolate(pair.car.speed, car.speed), rider_speed_mps: interpolate(pair.bike.speed, bike.speed) };
    }
  }
  if (time - passed >= settings.window_s * 1e9) return { outcome: "still_separated", observed_s: settings.window_s };
  if (bike.rear < car.front - TOLERANCE_M) return { outcome: "lost_longitudinal_order", observed_s: (time - passed) / 1e9 };
  pair.car = car;
  pair.bike = bike;
  return null;
}

/** Observe one car–motorcycle encounter per source pair in a straight, planar strip. */
export function createFilteringObserver(settings, {
  include = () => true, identity = agent => agent.source_track_id ?? agent.id, includeKinematics = false, returnObservation,
} = {}) {
  requireValid(typeof include === "function" && typeof identity === "function", "Invalid filtering observer callbacks");
  requireValid(returnObservation === undefined ||
    Number.isFinite(returnObservation?.window_s) && returnObservation.window_s > 0 &&
    Number.isFinite(returnObservation.lateral_clearance_m) && returnObservation.lateral_clearance_m >= 0,
  "Invalid post-pass observation settings");
  const { project, entryGap, minClearance } = compileStrip(settings);
  const returning = new Set();
  const encounters = new Map();
  const active = new Set();
  let lastTick = -1;
  let lastTime = -1;

  function finish(pair, outcome, reason, tick, time_ns) {
    pair.event = { ...pair.event, outcome, reason, end_tick: tick, end_time_ns: time_ns, min_lateral_clearance_m: pair.minClearance };
    active.delete(pair);
  }

  function observe({ tick, time_ns, agents }) {
    requireValid(Number.isSafeInteger(tick) && tick > lastTick, "Expected increasing filtering observation ticks");
    requireValid(Number.isSafeInteger(time_ns) && time_ns > lastTime, "Expected increasing filtering observation time_ns");
    indexIds(agents, "filtering agent");
    const { cars, bikes } = readActors(agents, project, include, identity);
    for (const pair of returning) {
      const result = observeReturn(pair, cars.get(pair.event.car_id), bikes.get(pair.event.motorcycle_id),
        tick, time_ns, lastTick, lastTime, returnObservation);
      if (result) {
        pair.event.return = result;
        returning.delete(pair);
      }
    }
    for (const pair of active) {
      if (tick !== lastTick + 1) {
        finish(pair, "censored", "frame_gap", lastTick, lastTime);
        continue;
      }
      const car = cars.get(pair.event.car_id);
      const bike = bikes.get(pair.event.motorcycle_id);
      if (car?.id !== pair.car.id || bike?.id !== pair.bike.id) {
        finish(pair, "censored", "actor_unobserved_or_outside", lastTick, lastTime);
        continue;
      }
      const clearance = minimumClearance(pair.car, pair.bike, car, bike);
      if (clearance !== null) pair.minClearance = Math.min(pair.minClearance ?? Infinity, clearance);
      const alongside = bike.front - car.rear > TOLERANCE_M && car.front - bike.rear > TOLERANCE_M;
      pair.sampledOverlap ||= alongside;
      if (alongside && includeKinematics) {
        const motion = pair.event.kinematics;
        motion.side_at_first_overlap ??= bike.low + bike.high > car.low + car.high ? "left" : "right";
        if (bike.speed !== null) motion.peak_rider_alongside_mps = Math.max(motion.peak_rider_alongside_mps ?? 0, bike.speed);
        if (car.speed !== null) motion.peak_car_alongside_mps = Math.max(motion.peak_car_alongside_mps ?? 0, car.speed);
      }
      if (bike.rear >= car.front - TOLERANCE_M) {
        if (!pair.sampledOverlap) finish(pair, "censored", "unsampled_longitudinal_overlap", tick, time_ns);
        else if (pair.minClearance > TOLERANCE_M && pair.minClearance + TOLERANCE_M >= minClearance) {
          finish(pair, "pass", "clearance_observed", tick, time_ns);
          if (returnObservation) {
            const side = bike.low + bike.high > car.low + car.high ? "left" : "right";
            if (lateralGap(car, bike, side) <= returnObservation.lateral_clearance_m) {
              pair.event.return = { outcome: "already_within_threshold", observed_s: 0 };
            } else {
              pair.car = car;
              pair.bike = bike;
              pair.returnSide = side;
              returning.add(pair);
            }
          }
        } else finish(pair, "uncertain_clearance", "lateral_clearance_below_threshold", tick, time_ns);
      } else if (car.rear - bike.front > entryGap + TOLERANCE_M) {
        finish(pair, "nonpass", "separated_behind", tick, time_ns);
      } else {
        pair.car = car;
        pair.bike = bike;
      }
    }

    const byRear = [...cars.values()].filter(Boolean).sort((a, b) => a.rear - b.rear || compareIds(a.key, b.key));
    const byFront = [...bikes.values()].filter(Boolean).sort((a, b) => a.front - b.front || compareIds(a.key, b.key));
    let start = 0;
    for (const car of byRear) {
      while (byFront[start]?.front < car.rear - entryGap - TOLERANCE_M) start++;
      for (let index = start; index < byFront.length && byFront[index].front < car.rear - TOLERANCE_M; index++) {
        const bike = byFront[index];
        const key = JSON.stringify([car.key, bike.key]);
        if (encounters.has(key)) continue;
        const event = { car_id: car.key, motorcycle_id: bike.key, start_tick: tick, start_time_ns: time_ns,
          ...(includeKinematics && { kinematics: { car_at_approach_mps: car.speed, rider_at_approach_mps: bike.speed,
            side_at_first_overlap: null, peak_rider_alongside_mps: null, peak_car_alongside_mps: null } }) };
        const pair = { event, car, bike, minClearance: null, sampledOverlap: false };
        encounters.set(key, pair);
        active.add(pair);
      }
    }
    lastTick = tick;
    lastTime = time_ns;
  }

  function result() {
    const totals = { opportunities: encounters.size, passes: 0, nonpasses: 0, censored: 0, uncertain_clearance: 0,
      min_lateral_clearance_m: null };
    const events = [];
    for (const pair of encounters.values()) {
      const event = active.has(pair) ? { ...pair.event, outcome: "censored", reason: "end_of_observation",
        end_tick: lastTick, end_time_ns: lastTime, min_lateral_clearance_m: pair.minClearance } : { ...pair.event };
      if (includeKinematics) event.kinematics = { ...event.kinematics };
      if (returning.has(pair)) event.return = { outcome: "censored", reason: "end_of_observation",
        observed_s: (lastTime - pair.event.end_time_ns) / 1e9 };
      else if (event.return) event.return = { ...event.return };
      events.push(event);
      switch (event.outcome) {
        case "pass":
          totals.passes++;
          totals.min_lateral_clearance_m = Math.min(totals.min_lateral_clearance_m ?? Infinity, event.min_lateral_clearance_m);
          break;
        case "nonpass": totals.nonpasses++; break;
        case "censored": totals.censored++; break;
        case "uncertain_clearance": totals.uncertain_clearance++; break;
      }
    }
    return { ...totals, events };
  }

  return { observe, result };
}
