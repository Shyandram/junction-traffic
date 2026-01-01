import { isVector, requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const EPS = 1e-6;
const sectionKey = ({ lane_id: lane, movement_id: movement, from_lane_id: from, to_lane_id: to }) =>
  JSON.stringify(movement ? ["movement", movement] : lane ? ["lane", lane] : from && to ? ["link", from, to] : null);
const positive = value => Number.isFinite(value) && value > 0;

function groupEvents(episodes, maxClearTicks) {
  const events = [];
  for (const episode of episodes) {
    const activeTicks = episode.end_tick_exclusive - episode.start_tick;
    const previous = events.at(-1);
    if (!previous || previous.right_censored || episode.left_censored ||
        episode.start_tick - previous.end_tick_exclusive > maxClearTicks) {
      events.push({ ...episode, active_ticks: activeTicks });
      continue;
    }
    previous.end_tick_exclusive = episode.end_tick_exclusive;
    previous.right_censored = episode.right_censored;
    previous.active_ticks += activeTicks;
    previous.peak_mainline_extent_m = Math.max(previous.peak_mainline_extent_m, episode.peak_mainline_extent_m);
    previous.peak_queue_vehicles = Math.max(previous.peak_queue_vehicles, episode.peak_queue_vehicles);
    previous.upstream_censored ||= episode.upstream_censored;
  }
  return events;
}

export function createRampQueueObserver(map, config) {
  const { lane_ids: laneIds, stop_s_m: stop, max_gap_m: maxGap, max_speed_mps: maxSpeed, step_ns: stepNs,
    bridge_gap_ticks: maxClearTicks = 0 } = config;
  requireValid(Array.isArray(laneIds) && laneIds.length >= 2 && new Set(laneIds).size === laneIds.length,
    "Expected distinct lane IDs from the mainline through the ramp stop line");
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  requireValid(laneIds.every((id, index) => lanes.has(id) && (index === 0 || lanes.get(laneIds[index - 1]).successors.includes(id))),
    "Queue path lanes must exist and connect in order");
  requireValid(positive(maxGap) && Number.isFinite(maxSpeed) && maxSpeed >= 0 && Number.isSafeInteger(stepNs) && stepNs > 0 &&
    Number.isSafeInteger(maxClearTicks) && maxClearTicks >= 0, "Invalid queue gap, speed, step clock or allowed clear ticks");
  const { parts } = compileRoutes(map)(laneIds);
  const mainlineEnd = parts[0].end;
  const terminal = parts.at(-1);
  const stopStation = stop ?? terminal.segment.length;
  requireValid(positive(stopStation) && stopStation <= terminal.segment.length, "Invalid ramp stop-line station");
  const stopAlongPath = terminal.offset + stopStation;
  const sections = new Map(parts.map(part => [sectionKey(part.segment.location), part]));

  let firstTick = null, lastTick = null, previousSpillback = null, current = null;
  let usable = 0, unknown = 0, spillback = 0;
  const episodes = [];

  function measure(agents) {
    const vehicles = [];
    for (const agent of agents) {
      if (agent.type === "pedestrian") continue;
      const key = sectionKey(agent);
      const part = sections.get(key);
      if ((!part && key === "null") || (part && (agent.valid !== true || !Number.isFinite(agent.s_m) ||
        agent.s_m < -EPS || agent.s_m > part.segment.length + EPS || !positive(agent.length_m) ||
        !isVector(agent.velocity_mps)))) return null;
      if (!part) continue;
      const center = part.offset + agent.s_m;
      if (center >= stopAlongPath) continue;
      vehicles.push({ front: Math.min(stopAlongPath, center + agent.length_m / 2),
        rear: Math.max(0, center - agent.length_m / 2), speed: Math.hypot(...agent.velocity_mps) });
    }
    vehicles.sort((a, b) => b.front - a.front || b.rear - a.rear);
    let tail = stopAlongPath, count = 0;
    for (const { front, rear, speed } of vehicles) {
      if (front < tail - maxGap - EPS || speed > maxSpeed + EPS) break;
      tail = Math.min(tail, rear);
      count++;
    }
    return { queued_vehicles: count, queue_length_m: stopAlongPath - tail, mainline_extent_m: Math.max(0, mainlineEnd - tail),
      upstream_censored: tail <= EPS };
  }

  function close(end, censored) {
    if (current) episodes.push({ ...current, end_tick_exclusive: end, right_censored: censored });
    current = null;
  }

  return {
    step({ tick, agents, coverage_complete: covered = true }) {
      requireValid(Number.isSafeInteger(tick) && tick >= 0 && tick < Number.MAX_SAFE_INTEGER &&
        (lastTick === null || tick > lastTick) && Array.isArray(agents) && typeof covered === "boolean", "Invalid queue observation or clock");
      firstTick ??= tick;
      if (lastTick !== null && tick > lastTick + 1) {
        close(lastTick + 1, true);
        unknown += tick - lastTick - 1;
        previousSpillback = null;
      }
      lastTick = tick;
      const sample = covered ? measure(agents) : null;
      if (sample === null) {
        unknown++;
        close(tick, true);
        previousSpillback = null;
      } else {
        usable++;
        if (sample.mainline_extent_m > EPS) {
          spillback++;
          current ??= { start_tick: tick, left_censored: previousSpillback === null, peak_mainline_extent_m: 0,
            peak_queue_vehicles: 0, upstream_censored: false };
          current.peak_mainline_extent_m = Math.max(current.peak_mainline_extent_m, sample.mainline_extent_m);
          current.peak_queue_vehicles = Math.max(current.peak_queue_vehicles, sample.queued_vehicles);
          current.upstream_censored ||= sample.upstream_censored;
        } else close(tick, false);
        previousSpillback = sample.mainline_extent_m > EPS;
      }
      return sample;
    },
    result() {
      const end = lastTick === null ? null : lastTick + 1;
      const rows = episodes.map(episode => ({ ...episode }));
      if (current) rows.push({ ...current, end_tick_exclusive: end, right_censored: true });
      return {
        lane_ids: [...laneIds], stop_s_m: stopStation, max_gap_m: maxGap, max_speed_mps: maxSpeed, step_ns: stepNs, bridge_gap_ticks: maxClearTicks,
        start_tick: firstTick, end_tick_exclusive: end, usable_ticks: usable, unknown_ticks: unknown, spillback_ticks: spillback,
        spillback_share_of_usable_ticks: usable ? spillback / usable : null,
        episodes: rows, events: groupEvents(rows, maxClearTicks),
      };
    },
  };
}
