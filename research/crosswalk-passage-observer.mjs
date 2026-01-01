import { createDirectedLineObserver } from "./directed-line-observer.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { indexIds, isVector, requireValid } from "./road-map.mjs";

const SECOND_NS = 1e9;
const EPSILON_M = 1e-8;
const MOVING_SPEED_MPS = 0.05;
const directions = ["a_to_b", "b_to_a"];
const inRange = (value, lower, upper) => value >= lower - EPSILON_M && value <= upper + EPSILON_M;

function quantile(sorted, fraction) {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * fraction;
  const lower = Math.floor(index);
  return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
}

function summarize(entries, exits, pairs, durationS) {
  const durations = pairs.map(pair => pair.duration_s).sort((a, b) => a - b);
  const speeds = pairs.map(pair => pair.mean_speed_mps).sort((a, b) => a - b);
  const perMinute = count => durationS > 0 ? count * 60 / durationS : null;
  return { entries: entries.length, exits, completed: pairs.length, censored: entries.length - pairs.length,
    exit_without_earlier_entry: exits - pairs.length, entries_per_minute: perMinute(entries.length),
    exits_per_minute: perMinute(exits), completions_per_minute: perMinute(pairs.length),
    duration_p50_s: quantile(durations, 0.5), duration_p90_s: quantile(durations, 0.9),
    mean_speed_p50_mps: quantile(speeds, 0.5), mean_speed_p90_mps: quantile(speeds, 0.9) };
}

function compileCrosswalk(path, width_m, verticalTolerance) {
  requireValid(Array.isArray(path) && path.length === 2 && path.every(isVector) && Number.isFinite(width_m) && width_m > EPSILON_M &&
    Number.isFinite(verticalTolerance) && verticalTolerance >= 0, "Expected two crosswalk endpoints, positive width and valid elevation tolerance");
  const [[x0, y0, z0], [x1, y1, z1]] = path;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dz = z1 - z0;
  const length = Math.hypot(dx, dy);
  const distance = Math.hypot(dx, dy, dz);
  requireValid(Number.isFinite(distance) && length > EPSILON_M, "Expected distinct horizontal crosswalk endpoints");
  const ux = dx / length;
  const uy = dy / length;
  const halfWidth = width_m / 2;
  const gate = ([x, y, z], sign, id) => ({ id, line_m: [[x - uy * halfWidth, y + ux * halfWidth, z],
    [x + uy * halfWidth, y - ux * halfWidth, z]], direction_xy: [ux * sign, uy * sign], vertical_tolerance_m: verticalTolerance });
  const lines = [
    gate(path[0], 1, "a_to_b:entry"), gate(path[1], 1, "a_to_b:exit"),
    gate(path[1], -1, "b_to_a:entry"), gate(path[0], -1, "b_to_a:exit"),
  ];
  const region = footprint({ position_m: [x0 + dx / 2, y0 + dy / 2], yaw_rad: Math.atan2(dy, dx),
    length_m: length, width_m });

  function locate([x, y, z]) {
    const station = (x - x0) * ux + (y - y0) * uy;
    const lateral = -(x - x0) * uy + (y - y0) * ux;
    const surface = z0 + Math.max(0, Math.min(1, station / length)) * dz;
    const sameLevel = Math.abs(z - surface) <= verticalTolerance + EPSILON_M;
    const inside = sameLevel && inRange(station, 0, length) && inRange(lateral, -halfWidth, halfWidth);
    return { station, lateral, sameLevel, inside, progress: Math.max(0, Math.min(1, station / length)) };
  }

  function bodyInside(agent, { station, lateral, sameLevel }) {
    const { length_m, width_m: bodyWidth, yaw_rad } = agent;
    if (!Number.isFinite(length_m) || length_m <= 0 || !Number.isFinite(bodyWidth) || bodyWidth <= 0 || !Number.isFinite(yaw_rad)) {
      return undefined;
    }
    const body = footprint(agent);
    if (!sameLevel || !footprintsOverlap(region, body)) return { partial_or_full: false, full: false };
    const along = Math.abs(ux * body.ux + uy * body.uy);
    const across = Math.abs(ux * body.uy - uy * body.ux);
    const lengthExtent = along * body.halfLength + across * body.halfWidth;
    const widthExtent = across * body.halfLength + along * body.halfWidth;
    return { partial_or_full: true, full: inRange(station, lengthExtent, length - lengthExtent) &&
      inRange(lateral, widthExtent - halfWidth, halfWidth - widthExtent) };
  }
  return { lines, distance, locate, bodyInside, axis: [ux, uy] };
}

/**
 * Observe first directional center passages in each contiguous, valid pedestrian fragment.
 * Body occupancy uses shared oriented rectangles and counts only the observed snapshots.
 */
export function createCrosswalkPassageObserver({ path_m, width_m, vertical_tolerance_m = 0.5, include = () => true } = {}) {
  requireValid(typeof include === "function", "Expected crosswalk passage filter");
  const { lines, distance, locate, bodyInside, axis: [ux, uy] } = compileCrosswalk(path_m, width_m, vertical_tolerance_m);
  const gateObserver = createDirectedLineObserver(lines, { front: agent => agent.position_m.slice(0, 2) });
  const recent = new Map();
  const fragments = new Map();
  const occupiedCounts = [];
  const occupancy = { occupied_frames: 0, peak_partial_or_full: 0, peak_fully_inside: 0, peak_center_inside: 0,
    center_inside_samples_without_body: 0, mixed_direction_frames: 0, peak_moving_a_to_b: 0, peak_moving_b_to_a: 0 };
  let firstTime;
  let lastTime = -1;
  let lastTick = -1;

  return {
    observe({ tick, time_ns, agents }) {
      requireValid(Number.isSafeInteger(tick) && tick > lastTick && Number.isSafeInteger(time_ns) && time_ns > lastTime,
        "Expected increasing crosswalk observation ticks and time");
      indexIds(agents, "crosswalk observation agent");
      firstTime ??= time_ns;
      const eligible = [];
      let partial = 0;
      let full = 0;
      let centers = 0;
      let forward = 0;
      let reverse = 0;
      for (const agent of agents) {
        if (agent.type !== "pedestrian" || agent.valid !== true || !isVector(agent.position_m) || !include(agent)) continue;
        const { station, inside, progress, ...position } = locate(agent.position_m);
        const previous = recent.get(agent.id);
        const continuous = previous?.tick === tick - 1;
        let fragment = previous?.fragment;
        if (!continuous) {
          fragment = { id: JSON.stringify([agent.id, tick]), agent_id: agent.id, progress: [] };
          fragments.set(fragment.id, fragment);
        }
        recent.set(agent.id, { tick, time: time_ns, station, fragment });
        const velocity = agent.velocity_mps;
        eligible.push({ ...agent, id: fragment.id,
          velocity_mps: isVector(velocity) ? [ux * velocity[0] + uy * velocity[1], 0, 0] : undefined });
        if (inside) {
          centers++;
          fragment.progress.push({ time: time_ns, fraction: progress });
        }
        const body = bodyInside(agent, { station, ...position });
        if (inside && !body) occupancy.center_inside_samples_without_body++;
        if (!body?.partial_or_full) continue;
        partial++;
        if (body.full) full++;
        if (continuous) {
          const speed = (station - previous.station) * SECOND_NS / (time_ns - previous.time);
          if (speed > MOVING_SPEED_MPS) forward++;
          if (speed < -MOVING_SPEED_MPS) reverse++;
        }
      }
      gateObserver.observe({ tick, time_ns, agents: eligible });
      occupiedCounts.push(partial);
      if (partial) occupancy.occupied_frames++;
      if (forward && reverse) occupancy.mixed_direction_frames++;
      occupancy.peak_partial_or_full = Math.max(occupancy.peak_partial_or_full, partial);
      occupancy.peak_fully_inside = Math.max(occupancy.peak_fully_inside, full);
      occupancy.peak_center_inside = Math.max(occupancy.peak_center_inside, centers);
      occupancy.peak_moving_a_to_b = Math.max(occupancy.peak_moving_a_to_b, forward);
      occupancy.peak_moving_b_to_a = Math.max(occupancy.peak_moving_b_to_a, reverse);
      lastTick = tick;
      lastTime = time_ns;
    },
    result() {
      const entries = [];
      const pairs = [];
      const censored = [];
      const exitByDirection = { a_to_b: new Map(), b_to_a: new Map() };
      const crossings = gateObserver.result();
      for (const { line_id, agent_id, time_ns } of crossings) {
        const [direction, gate] = line_id.split(":");
        if (gate === "exit") exitByDirection[direction].set(agent_id, time_ns);
      }
      for (const { line_id, agent_id: fragmentId, time_ns, speed_mps } of crossings) {
        const [direction, gate] = line_id.split(":");
        if (gate !== "entry") continue;
        const fragment = fragments.get(fragmentId);
        const { agent_id } = fragment;
        const id = `${direction}:${fragmentId}`;
        const entry = { id, agent_id, time_ns, direction };
        entries.push(entry);
        const exit_time_ns = exitByDirection[direction].get(fragment.id);
        if (exit_time_ns > time_ns) {
          const duration_s = (exit_time_ns - time_ns) / SECOND_NS;
          pairs.push({ id, agent_id, direction, entry_time_ns: time_ns, exit_time_ns, duration_s,
            entry_speed_mps: speed_mps, mean_speed_mps: distance / duration_s });
        } else {
          const max_progress_fraction = fragment.progress.reduce((furthest, sample) => sample.time < time_ns ? furthest :
            Math.max(furthest, direction === "a_to_b" ? sample.fraction : 1 - sample.fraction), 0);
          censored.push({ ...entry, max_progress_fraction });
        }
      }
      const duration_s = firstTime === undefined ? 0 : (lastTime - firstTime) / SECOND_NS;
      const by_direction = Object.fromEntries(directions.map(direction => [direction,
        summarize(entries.filter(row => row.direction === direction), exitByDirection[direction].size,
          pairs.filter(row => row.direction === direction), duration_s)]));
      const frames_observed = occupiedCounts.length;
      const sorted = occupiedCounts.toSorted((a, b) => a - b);
      const p95_partial_or_full = sorted[Math.ceil(0.95 * frames_observed) - 1] ?? null;
      return { method: "crosswalk-center-passage-v1", distance_m: distance, duration_s, entries, pairs, censored, by_direction,
        overall: summarize(entries, exitByDirection.a_to_b.size + exitByDirection.b_to_a.size, pairs, duration_s),
        occupancy: { ...occupancy, frames_observed, p95_partial_or_full,
          occupied_frame_fraction: frames_observed ? occupancy.occupied_frames / frames_observed : null,
          moving_speed_threshold_mps: MOVING_SPEED_MPS } };
    },
  };
}
