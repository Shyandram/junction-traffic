import { indexIds, isId, isVector, requireValid } from "./road-map.mjs";

const TOLERANCE_M = 1e-8;
const KNOWN_SIGNALS = new Set(["red", "yellow", "green"]);

const isXY = value => Array.isArray(value) && value.length === 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]);

/**
 * A directed line segment. `bounded: false` (default true) drops the along-segment bound, so a crossing anywhere on the
 * line's infinite extension counts and its fraction is clamped to the segment's end (G15 I3 insertion line, plan R18: the
 * insertion set is defined by distance to the stop line, not by lateral position).
 */
export function compileDirectedLine({ id, line_m, direction_xy, signal_group_id, vertical_tolerance_m = 0.5, bounded = true }) {
  requireValid(Array.isArray(line_m) && line_m.length === 2 && isVector(line_m[0]) && isVector(line_m[1]),
    `Invalid directed line geometry for ${id}`);
  const [[x0, y0, z0], [x1, y1, z1]] = line_m;
  const length = Math.hypot(x1 - x0, y1 - y0);
  requireValid(Number.isFinite(length) && length > TOLERANCE_M, `Invalid directed line length for ${id}`);
  requireValid(isXY(direction_xy), `Invalid directed line direction for ${id}`);
  const [dx, dy] = direction_xy;
  const directionLength = Math.hypot(dx, dy);
  const tx = (x1 - x0) / length;
  const ty = (y1 - y0) / length;
  const alignment = -ty * (dx / directionLength) + tx * (dy / directionLength);
  requireValid(Number.isFinite(directionLength) && Number.isFinite(alignment) && Math.abs(alignment) > 1e-8,
    `Directed line direction must cross ${id}`);
  requireValid(signal_group_id === undefined || isId(signal_group_id), `Invalid directed line signal group for ${id}`);
  requireValid(Number.isFinite(vertical_tolerance_m) && vertical_tolerance_m >= 0, `Invalid directed line vertical tolerance for ${id}`);
  requireValid(typeof bounded === "boolean", `Invalid directed line bounded setting for ${id}`);
  const orientation = Math.sign(alignment);
  return { id, signal_group_id, length, z0, z1, vertical_tolerance_m, bounded, crossings: new Map(),
    project([x, y, z]) {
      const rx = x - x0;
      const ry = y - y0;
      const distance = (-rx * ty + ry * tx) * orientation;
      return { along: rx * tx + ry * ty, distance: Math.abs(distance) <= TOLERANCE_M ? 0 : distance, z };
    },
  };
}

export function inferredFront(agent) {
  const { position_m, length_m, yaw_rad } = agent;
  if (!isVector(position_m) || !Number.isFinite(yaw_rad) || !Number.isFinite(length_m) || length_m <= 0) return null;
  return [position_m[0] + Math.cos(yaw_rad) * length_m / 2, position_m[1] + Math.sin(yaw_rad) * length_m / 2];
}

export function directedLineCrossing(before, after, line) {
  const first = line.project(before);
  const second = line.project(after);
  if (!Number.isFinite(first.distance) || !Number.isFinite(second.distance) || first.distance > 0 || second.distance <= 0) return null;
  const interval = second.distance - first.distance;
  const ratio = Number.isFinite(interval) ? -first.distance / interval : (-first.distance / 2) / (second.distance / 2 - first.distance / 2);
  const along = first.along * (1 - ratio) + second.along * ratio;
  if (!Number.isFinite(along) || (line.bounded !== false && (along < -TOLERANCE_M || along > line.length + TOLERANCE_M))) return null;
  const lineRatio = Math.max(0, Math.min(1, along / line.length));
  const elevation = first.z * (1 - ratio) + second.z * ratio;
  const lineElevation = line.z0 * (1 - lineRatio) + line.z1 * lineRatio;
  return Math.abs(elevation - lineElevation) <= line.vertical_tolerance_m + TOLERANCE_M ? { ratio, lineRatio } : null;
}

function interpolate(before, after, ratio) {
  return Number.isFinite(before) && Number.isFinite(after) ? before * (1 - ratio) + after * ratio : null;
}

function compareIds(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Observe front passage inside finite line segments using consecutive, valid samples only. */
export function createDirectedLineObserver(lines, { include = () => true, identity = agent => agent.id, front = inferredFront,
  captureLineFraction = false } = {}) {
  indexIds(lines, "directed line");
  requireValid(lines.length > 0, "Expected at least one directed line");
  requireValid([include, identity, front].every(callback => typeof callback === "function"), "Invalid directed line observer callbacks");
  requireValid(typeof captureLineFraction === "boolean", "Invalid directed line position capture setting");
  const compiled = lines.map(compileDirectedLine);
  let previous = new Map();
  let previousSignals = new Map();
  let previousTick = -1;
  let previousTime = -1;

  function observe({ tick, time_ns, agents, signals }) {
    requireValid(Number.isSafeInteger(tick) && tick > previousTick, "Expected increasing directed line observation ticks");
    requireValid(Number.isSafeInteger(time_ns) && time_ns > previousTime, "Expected increasing directed line observation time_ns");
    indexIds(agents, "directed line agent");
    const consecutive = tick === previousTick + 1;
    const current = new Map();
    const currentSignals = new Map(compiled.map(line => [line.id, signals?.[line.signal_group_id]?.state]));

    for (const agent of agents) {
      if (agent.valid !== true || !include(agent)) continue;
      const xy = front(agent);
      const z = agent.position_m?.[2];
      if (!isXY(xy) || !Number.isFinite(z)) continue;
      const key = identity(agent);
      requireValid(isId(key), `Invalid directed line identity for ${agent.id}`);
      const type = isId(agent.type) ? agent.type : null;
      const point = [xy[0], xy[1], z];
      const speed = isVector(agent.velocity_mps) ? Math.hypot(...agent.velocity_mps) : null;
      const length = Number.isFinite(agent.length_m) && agent.length_m > 0 ? agent.length_m : null;
      current.set(agent.id, { point, key, type, speed, length });
      const prior = consecutive ? previous.get(agent.id) : null;
      if (!prior || prior.key !== key || prior.type !== type) continue;

      for (const line of compiled) {
        const earlier = line.crossings.get(key);
        if (earlier && earlier.tick < previousTick) continue;
        const pass = directedLineCrossing(prior.point, point, line);
        if (pass === null) continue;
        const { ratio, lineRatio } = pass;
        const passageTick = previousTick + ratio;
        if (earlier && (earlier.tick < passageTick || (earlier.tick === passageTick && earlier.agent_id <= agent.id))) continue;
        const signal = currentSignals.get(line.id);
        line.crossings.set(key, {
          line_id: line.id,
          agent_id: agent.id,
          source_track_id: isId(agent.source_track_id) ? agent.source_track_id : agent.id,
          type,
          tick: passageTick,
          time_ns: previousTime + Math.round(ratio * (time_ns - previousTime)),
          speed_mps: interpolate(prior.speed, speed, ratio),
          length_m: interpolate(prior.length, length, ratio),
          signal_state: signal === previousSignals.get(line.id) && KNOWN_SIGNALS.has(signal) ? signal : null,
          ...(captureLineFraction ? { line_fraction: lineRatio } : {}),
        });
      }
    }
    previous = current;
    previousSignals = currentSignals;
    previousTick = tick;
    previousTime = time_ns;
  }

  function result() {
    const crossed = compiled.flatMap(line => [...line.crossings.values()]);
    return crossed.toSorted((a, b) => a.time_ns - b.time_ns || a.tick - b.tick ||
      compareIds(a.line_id, b.line_id) || compareIds(a.agent_id, b.agent_id)).map(event => ({ ...event }));
  }

  return { observe, result };
}
