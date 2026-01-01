import { capabilityOf } from "./corridor-capability.mjs";
import { advanceEmergencyOffset, validatePassageSpace } from "./corridor-emergency-passage.mjs";
import { requireValid } from "./road-map.mjs";

const EPS = 1e-8;
const identity = station => station;

export function compileSeamFiltering(map, filtering, buildRoute) {
  const zones = new Map(), lanes = new Set();
  const byId = new Map(map.lanes.map(lane => [lane.id, lane]));
  for (const [id, settings] of filtering) {
    if (settings.seam_lane_id === undefined) continue;
    const source = byId.get(id), target = byId.get(settings.seam_lane_id);
    const msg = `Expected aligned adjacent lanes for motorcycle filtering seam ${id}`;
    const reverse = filtering.get(settings.seam_lane_id);
    const reciprocal = reverse?.seam_lane_id === id && reverse.start_s_m === settings.start_s_m &&
      reverse.end_s_m === settings.end_s_m;
    requireValid(target && (!reverse || reciprocal) &&
      (reciprocal || !lanes.has(id) && !lanes.has(target.id)) &&
      target.allowed_types.includes("motorcycle") && Number.isFinite(source.width_m) && Number.isFinite(target.width_m) &&
      source.width_m === settings.width_m && target.width_m > 0 && target.centerline_m.length === 2, msg);
    const [a, b] = source.centerline_m, [u, v] = target.centerline_m;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const dx = (b[0] - a[0]) / length, dy = (b[1] - a[1]) / length;
    const lateral = (u[1] - a[1]) * dx - (u[0] - a[0]) * dy;
    const sign = settings.side === "left" ? 1 : -1;
    requireValid(Math.abs(lateral * sign - (source.width_m + target.width_m) / 2) < EPS &&
      a[2] === u[2] && b[2] === v[2] && Math.abs((u[0] - a[0]) * dx + (u[1] - a[1]) * dy) < EPS &&
      Math.abs(v[0] - b[0] - (u[0] - a[0])) < EPS && Math.abs(v[1] - b[1] - (u[1] - a[1])) < EPS, msg);
    const passageLane = lane => {
      const route = buildRoute([lane.id]);
      return { id: lane.id, width: lane.width_m, route, segment: route.parts[0].segment,
        start: settings.start_s_m, end: settings.end_s_m };
    };
    const home = passageLane(source), adjacent = { ...passageLane(target), across: lateral };
    const seam = { segment: adjacent.segment, lateral_shift_m: -lateral, adjacent_width_m: target.width_m,
      toAdjacent: identity, toSource: identity };
    validatePassageSpace({ id, source: home, adjacent, seam }, map, byId, buildRoute, "Motorcycle seam");
    zones.set(id, { settings, segment: home.segment, lane_end_s_m: settings.end_s_m,
      seam_offset_m: sign * source.width_m / 2, seam });
    lanes.add(id);
    lanes.add(target.id);
  }
  return { zones, lanes };
}

function occupiesOffset(row, offset, half, clearance) {
  return row.min_lateral_m === undefined || row.max_lateral_m === undefined ||
    row.min_lateral_m - clearance < offset + half - EPS && row.max_lateral_m + clearance > offset - half + EPS;
}

export function advanceSeamFiltering(agent, state, { occupied, dt, legacy }, local, clearanceFor, grip, closed) {
  const { settings, seam, segment, seam_offset_m: side } = state;
  const offset = agent.offset_m ?? 0, half = agent.profile.width / 2;
  if (offset === 0 && half + settings.edge_clearance_m > seam.adjacent_width_m) return null;
  const rear = local - agent.profile.length / 2, front = local + agent.profile.length / 2;
  if (offset === 0 && (rear < settings.start_s_m || front >= settings.end_s_m - settings.return_margin_m)) return null;
  const rows = occupied.get(segment) ?? [];
  const peer = occupied.get(seam.segment) ?? [];
  const clearance = settings.lateral_clearance_m;
  const sweepLookahead = Math.max(settings.lookahead_m, agent.speed * dt + agent.speed ** 2 / (2 * capabilityOf(agent, grip, legacy)));
  const obstructed = (row, sideOffset) => row.id !== agent.id && occupiesOffset(row, sideOffset, half, clearance) &&
    row.from < front + sweepLookahead && (row.until > rear ||
      row.filteringFollower && rear - row.until < clearanceFor(row.filteringFollower));
  const pinched = rows.some(row => obstructed(row, side)) || peer.some(row => obstructed(row, side + seam.lateral_shift_m));
  const leader = rows.some(row => row.type === "car" && row.until >= rear && row.from <= front + settings.lookahead_m &&
    row.speed_mps + settings.min_speed_advantage_mps < Math.min(settings.max_filter_speed_mps, agent.cruise));
  const canContinue = !agent.seamRetreat && !agent.requiredTransfer && !agent.vehicleFailure &&
    !pinched && leader && !closed && front < settings.end_s_m - settings.return_margin_m;
  if (!canContinue && offset === 0) return null;
  let target = canContinue ? side : 0;
  if (offset === 0 && agent.speed > settings.max_filter_speed_mps) target = 0;
  if (offset !== 0 && target === 0) {
    const next = Math.sign(offset) * Math.max(0, Math.abs(offset) - settings.max_lateral_speed_mps * dt);
    const unsafe = rows.some(row => row.id !== agent.id && !occupiesOffset(row, offset, half, clearance) &&
      occupiesOffset(row, next, half, clearance) && (row.from >= front ? row.from - front < clearanceFor(agent) - EPS :
        row.filteringFollower && row.until <= rear && rear - row.until < clearanceFor(row.filteringFollower) - EPS));
    if (unsafe) target = offset;
  }
  const decision = advanceEmergencyOffset(agent, { ...state, target_offset_m: target, speed_limit_mps: settings.max_filter_speed_mps },
    { occupied, dt, lateral_speed_mps: settings.max_lateral_speed_mps, lateral_clearance_m: clearance });
  return { ...decision, retreat: offset !== 0 && !canContinue, pinched };
}
