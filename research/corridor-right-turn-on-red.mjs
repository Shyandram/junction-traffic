import { EMERGENCY_SIGNAL_SOURCE } from "./corridor-emergency-signal-plan.mjs";
import { indexIds, requireValid } from "./road-map.mjs";
import { intervalAt, sortIntervals, isRed } from "./signal-timeline.mjs";

const MIN_TURN_RAD = Math.PI / 12;
const MAX_TURN_RAD = Math.PI - MIN_TURN_RAD;

function isRightTurn(incoming, outgoing) {
  const [a, b] = incoming.centerline_m.slice(-2);
  const [c, d] = outgoing.centerline_m;
  const x1 = b[0] - a[0], y1 = b[1] - a[1];
  const x2 = d[0] - c[0], y2 = d[1] - c[1];
  const angle = Math.atan2(x1 * y2 - y1 * x2, x1 * x2 + y1 * y2);
  return angle <= -MIN_TURN_RAD && angle >= -MAX_TURN_RAD;
}

export function compileRightTurnOnRed(map, lanes, movements, permits) {
  const redDisplays = new Map();
  for (const { id, red_display: display } of map.signal_groups) {
    if (display === undefined) continue;
    requireValid(display === "circular" || display === "arrow", `Invalid red_display for ${id}`);
    redDisplays.set(id, display);
  }
  const rows = map.right_turn_on_red === undefined ? [] : map.right_turn_on_red;
  indexIds(rows, "right turn on red");
  const priorityRows = [];
  for (const row of rows) {
    const { id, movement_id: movementId, regional_prohibition: regional = false, prohibited_intervals: intervals = [],
      priority_movement_ids: priorities, min_gap_s, priority_lookahead_m } = row;
    const permit = permits.get(movementId);
    const movement = movements.get(movementId);
    requireValid(movement && permit?.groupId !== undefined && !permit.rightTurnOnRed,
      `Right turn on red ${id} requires a unique signal-controlled movement`);
    requireValid(redDisplays.has(permit.groupId), `Right turn on red ${id} requires an explicit circular or arrow display`);
    requireValid(isRightTurn(lanes.get(movement.incoming_lane_id), lanes.get(movement.outgoing_lane_id)),
      `Right turn on red ${id} requires a right-turn movement`);
    requireValid(typeof regional === "boolean" && Array.isArray(intervals) && Array.isArray(priorities),
      `Invalid right turn on red policy ${id}`);
    const prohibited = intervals.map(row => {
      const { tick, until_tick } = row ?? {};
      requireValid(Number.isSafeInteger(tick) && tick >= 0 && Number.isSafeInteger(until_tick) && until_tick > tick,
        `Invalid prohibited interval for right turn on red ${id}`);
      return { tick, until_tick };
    });
    sortIntervals(prohibited, "Right turn on red prohibition", id);
    permit.rightTurnOnRed = { id, movementId, prohibited, regional,
      stop: { id: `right-turn-on-red:${id}`, stopId: permit.stopId, signalGroupId: permit.groupId, minStopSeconds: 0, rightTurnOnRed: true } };
    if (priorities.length) priorityRows.push({ id, movement_id: movementId, priority_movement_ids: priorities, min_gap_s, priority_lookahead_m });
  }
  return { redDisplays, priorityRows, hasTurns: rows.length > 0 };
}

export function activeRightTurnOnRed(permit, signals, tick) {
  const turn = permit?.rightTurnOnRed;
  if (!turn || turn.regional) return;
  const signal = signals[permit.groupId];
  if (!isRed(signal.state) || signal.red_display !== "circular" || signal.source === EMERGENCY_SIGNAL_SOURCE ||
      signal.source === "rail_signal_preemption" || signal.source === "signal_fault" || signal.source === "signal_fail_safe") return;
  if (!intervalAt(turn.prohibited, tick)) return turn;
}
