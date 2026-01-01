// G12 F1-R10, protected-only fixed-time terminal fixtures.
import { densifyAlignment } from './freeway-geometry.mjs';
import { CROSSING_GAP_M, GEOMETRY_EPSILON, filletConnector, findCrossings, reverseConnector } from './freeway-interchange-geometry.mjs';
import { indexIds, isVector } from './road-map.mjs';

const SECOND_NS = 1_000_000_000;
const finite = Number.isFinite;
const cross = ([x, y], [a, b]) => x * b - y * a;

function lanePose(lane, incoming, label) {
  const points = lane?.centerline_m;
  if (!Array.isArray(points) || points.length < 2) throw new Error(`${label}: invalid lane geometry`);
  const [before, after] = incoming ? points.slice(-2) : points.slice(0, 2);
  if (!isVector(before) || !isVector(after) || Math.hypot(after[0] - before[0], after[1] - before[1]) <= GEOMETRY_EPSILON) {
    throw new Error(`${label}: lane ${lane.id} needs a nonzero horizontal endpoint tangent`);
  }
  const [x, y, z] = incoming ? after : before;
  const heading_rad = lane.centerline_profile?.heading_rad.at(incoming ? -1 : 0) ??
    Math.atan2(after[1] - before[1], after[0] - before[0]);
  return { x, y, z, heading_rad };
}

function terminalPath(id, start, end, halfWidth) {
  const incoming = [Math.cos(start.heading_rad), Math.sin(start.heading_rad)];
  const outgoing = [Math.cos(end.heading_rad), Math.sin(end.heading_rad)];
  const delta = [end.x - start.x, end.y - start.y];
  const angle = Math.atan2(cross(incoming, outgoing), Math.cos(end.heading_rad - start.heading_rad));
  let elements;
  if (Math.abs(angle) <= GEOMETRY_EPSILON) {
    const span = incoming[0] * delta[0] + incoming[1] * delta[1];
    const offset = Math.abs(cross(incoming, delta));
    if (span <= GEOMETRY_EPSILON || span < offset) throw new Error(`${id}: parallel movement tangents do not fit`);
    // The radius comes from the two endpoint poses. A straight path has no curvature.
    elements = offset <= GEOMETRY_EPSILON ? [{ kind: 'line', length_m: span }]
      : reverseConnector(id, start, end, { radius_m: (span ** 2 + offset ** 2) / (4 * offset), spiral_length_m: 0 }).elements;
  } else {
    const det = cross(incoming, outgoing);
    const tangent = Math.min(cross(delta, outgoing) / det, cross(incoming, delta) / det);
    const radius = tangent / Math.tan(Math.abs(angle) / 2);
    if (Math.abs(det) <= GEOMETRY_EPSILON || !(radius > GEOMETRY_EPSILON)) {
      throw new Error(`${id}: movement tangents do not admit a fillet`);
    }
    const turn = angle > 0 ? 'left' : 'right';
    elements = filletConnector(id, start, end, { radius_m: radius, spiral_length_m: 0, turn }).elements;
  }
  const length = elements.reduce((sum, element) => sum + element.length_m, 0);
  const { centerline_m: path } = densifyAlignment(start, elements, {
    max_outward_offset_m: halfWidth, grade_pct: () => 100 * (end.z - start.z) / length
  });
  path[0] = [start.x, start.y, start.z];
  path[path.length - 1] = [end.x, end.y, end.z];
  return path;
}

function program(id, plan, movements) {
  const label = `terminal ${id}`;
  if (!plan) throw new Error(`${label}: plan is required`);
  const { cycle_s, offset_s, phases } = plan;
  if (!finite(offset_s) || !Array.isArray(phases) || !phases.length) throw new Error(`${label}: invalid fixed-time plan`);
  const byId = new Map(movements.map(movement => [movement.id, movement]));
  const served = new Set();
  const spans = [];
  let elapsed = 0;
  const timingError = () => new Error(`${label}: cycle_s must equal the sum of its phases and be a multiple of the step`);
  for (const [index, phase] of phases.entries()) {
    const { movement_ids, green_s, yellow_s, all_red_s } = phase ?? {};
    if (!Array.isArray(movement_ids) || new Set(movement_ids).size !== movement_ids.length ||
        movement_ids.some(id => !byId.has(id))) throw new Error(`${label}: invalid movement ids in phase ${index + 1}`);
    if (![green_s, yellow_s, all_red_s].every(value => finite(value) && value >= 0) ||
        (movement_ids.length && green_s === 0)) throw new Error(`${label}: invalid duration in phase ${index + 1}`);
    const active = new Set(movement_ids);
    for (const a of active) {
      for (const b of byId.get(a).conflict_movement_ids) {
        if (active.has(b)) throw new Error(`${label}: movements ${a} and ${b} conflict and share phase ${index + 1}; F1 terminals are protected-only`);
      }
      served.add(a);
    }
    for (const [state, seconds] of [['green',green_s],['yellow',yellow_s],['red',all_red_s]]) {
      spans.push({ start: elapsed, end: elapsed + seconds, state, active });
      elapsed += seconds;
    }
  }
  const sameTime = (a, b) => Math.abs(a - b) <= Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)) * spans.length;
  if (!(finite(cycle_s) && cycle_s > 0 && sameTime(elapsed, cycle_s))) throw timingError();
  for (const { id } of movements) if (!served.has(id)) throw new Error(`${label}: movement ${id} never gets green`);
  return (duration_ticks, step_ns) => {
    const limit = duration_ticks + 1;
    if (!Number.isSafeInteger(limit) || duration_ticks < 0 || !Number.isSafeInteger(step_ns) || step_ns <= 0) {
      throw new Error(`${label}: invalid duration_ticks or step_ns`);
    }
    const ratio = cycle_s * SECOND_NS / step_ns;
    const cycle = Math.round(ratio);
    if (!Number.isSafeInteger(cycle) || cycle <= 0 || !sameTime(cycle, ratio)) throw timingError();
    const offset = Math.round((offset_s % cycle_s) * SECOND_NS / step_ns);
    const firstCycle = -((offset % cycle + cycle) % cycle);
    const windows = spans.map(({ start, end, ...span }) => ({
      ...span, tick: Math.round(start * SECOND_NS / step_ns), until_tick: Math.round(end * SECOND_NS / step_ns)
    })).filter(row => row.until_tick > row.tick);
    return movements.flatMap(({ id: movementId }) => {
      if (!windows.some(row => row.state === 'green' && row.active.has(movementId))) throw new Error(`${label}: movement ${movementId} never gets green`);
      const rows = [];
      for (let base = firstCycle; base < limit; base += cycle) {
        for (const window of windows) {
          const tick = Math.max(0, base + window.tick);
          const until_tick = Math.min(limit, base + window.until_tick);
          if (tick >= until_tick) continue;
          const state = window.active.has(movementId) ? window.state : 'red';
          const last = rows.at(-1);
          if (last?.state === state && last.until_tick === tick) last.until_tick = until_tick;
          else rows.push({ signal_group_id: groupId(id, movementId), state, tick, until_tick, source: 'template plan' });
        }
      }
      return rows;
    });
  };
}

const groupId = (terminalId, movementId) => `${terminalId}-signal-${movementId}`;

export function buildSignalTerminal(spec, lanes) {
  const { id, at, legs, movements: routes, plan } = spec ?? {};
  const label = `terminal ${id}`;
  if (typeof id !== 'string' || !id.trim() || !at || ![at.x, at.y, at.z].every(finite) ||
      !Array.isArray(legs) || !legs.length || !Array.isArray(routes) || !routes.length) throw new Error(`${label}: invalid terminal spec`);
  if (!plan) throw new Error(`${label}: plan is required`);
  indexIds(legs, `${label} leg`);
  indexIds(routes, `${label} movement`);
  const byLane = new Map(lanes.map(lane => [lane.id, lane]));
  const byLeg = new Map(legs.map(leg => {
    if (!finite(leg.heading_rad) || [leg.in_lane, leg.out_lane].some(lane => lane !== null && !byLane.has(lane))) {
      throw new Error(`${label}: invalid lane or heading for leg ${leg.id}`);
    }
    return [leg.id, leg];
  }));
  const stopLines = new Map();
  const pairs = new Set();
  const movements = routes.map(({ id: movementId, from_leg, to_leg }) => {
    const incoming = byLane.get(byLeg.get(from_leg)?.in_lane);
    const outgoing = byLane.get(byLeg.get(to_leg)?.out_lane);
    if (!incoming || !outgoing || incoming.id === outgoing.id) throw new Error(`${label}: invalid legs for movement ${movementId}`);
    const pair = JSON.stringify([incoming.id, outgoing.id]);
    if (pairs.has(pair)) throw new Error(`${label}: duplicate movement lane pair for ${movementId}`);
    pairs.add(pair);
    const start = lanePose(incoming, true, label);
    const end = lanePose(outgoing, false, label);
    const halfWidth = incoming.width_m / 2;
    if (!(finite(halfWidth) && halfWidth > 0)) throw new Error(`${label}: lane ${incoming.id} needs a positive width`);
    if (!stopLines.has(incoming.id)) {
      const dx = -Math.sin(start.heading_rad) * halfWidth;
      const dy = Math.cos(start.heading_rad) * halfWidth;
      stopLines.set(incoming.id, { id: `${id}-stop-${incoming.id}`, lane_id: incoming.id,
        line_m: [[start.x - dx,start.y - dy,start.z],[start.x + dx,start.y + dy,start.z]] });
    }
    return { id: movementId, terminal_id: id, incoming_lane_id: incoming.id, outgoing_lane_id: outgoing.id,
      path_m: terminalPath(`${label} movement ${movementId}`, start, end, halfWidth), conflict_movement_ids: [] };
  });
  const conflicts = [];
  for (const [index, a] of movements.entries()) {
    for (const b of movements.slice(index + 1)) {
      if (a.incoming_lane_id === b.incoming_lane_id) continue;
      if (a.outgoing_lane_id !== b.outgoing_lane_id &&
          !findCrossings({ lanes: [], movements: [a,b] }).some(row => row.dz_m <= CROSSING_GAP_M)) continue;
      conflicts.push([a.id,b.id]);
      a.conflict_movement_ids.push(b.id);
      b.conflict_movement_ids.push(a.id);
    }
  }
  const signal_groups = movements.map(movement => ({
    id: groupId(id, movement.id), movement_ids: [movement.id], stop_line_ids: [stopLines.get(movement.incoming_lane_id).id]
  }));
  return { movements, stop_lines: [...stopLines.values()], signal_groups, conflicts, intervals: program(id, plan, movements) };
}
