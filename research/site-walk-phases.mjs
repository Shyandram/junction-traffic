// Walking with the parallel stream (the pedestrian rule "parallel_walk"): which motor greens a signalled crosswalk may walk in,
// and where a turning vehicle waits before it. Countries that let turning vehicles cross a green walk and give way there: Taiwan
// (道路交通安全規則 art. 103 para. 2, 道路交通管理處罰條例 art. 44 para. 2) and the United States (MUTCD 4I.06). Britain: no traffic may
// cross a green man, so only a green no movement of which crosses the crosswalk (Traffic Signs Manual ch. 6, 11.16). Elsewhere the
// law was not read: the separate walk stage stays [assumption].
const TURN_DEG = 30;  // [assumption] a movement turning more than this is a turning movement, not the straight stream
// Front of a waiting vehicle from the crosswalk's line: Taiwan's police take a driver within about 3 m of a walker as not
// giving way (警政署 enforcement practice, not law).
import { COUNTRIES } from "../studio/js/countries/index.js";

export const WAIT_SHORT_M = 3;
// The walk's clearance ends this long before the green beside it, so turning vehicles held by walkers get away [assumption;
// MUTCD 4I.06 allows the green to outlast the pedestrian clearance for them, without a figure].
export const TURNER_TAIL_S = 5;
// Each country's rule for the walk beside a green (countries/): TW art. 231 item 5, US MUTCD 4I.06, GB TSM ch. 6, 11.7.1.
export const PARALLEL_WALK = Object.fromEntries(COUNTRIES.filter(c => c.walk).map(c => [c.code, c.walk]));

export function isTurn({ path_m }) {
  const heading = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
  const change = heading(path_m.at(-2), path_m.at(-1)) - heading(path_m[0], path_m[1]);
  return Math.abs(Math.atan2(Math.sin(change), Math.cos(change))) > TURN_DEG * Math.PI / 180;
}

// Metres along `path` to its first crossing of the segment a-b, or undefined.
export function stationOnPath(path, [a, b]) {
  let done = 0;
  for (let i = 1; i < path.length; i++) {
    const p = path[i - 1], q = path[i];
    const r = [q[0] - p[0], q[1] - p[1]], s = [b[0] - a[0], b[1] - a[1]], cross = r[0] * s[1] - r[1] * s[0];
    const length = Math.hypot(...r);
    if (Math.abs(cross) > 1e-9) {
      const t = ((a[0] - p[0]) * s[1] - (a[1] - p[1]) * s[0]) / cross, u = ((a[0] - p[0]) * r[1] - (a[1] - p[1]) * r[0]) / cross;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return done + t * length;
    }
    done += length;
  }
  return undefined;
}

// Where a turner may wait inside the junction (the last CAR_M before the stop): not within two car widths' centres [assumption
// 2.4 m] of a movement from another lane that either does not cross its own (the core knows of no conflict there and drives
// through the standing body) or has green with it (the core holds it, but it would lose its green).
const PASS_M = 2.4, CAR_M = 6;
const pointToPath = (p, path) => Math.min(...path.slice(1).map((b, i) => {
  const a = path[i], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}));
const pointAlong = (path, station) => {
  for (let i = 1; i < path.length; i++) {
    const length = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    if (station <= length) return [0, 1].map(k => path[i - 1][k] + (path[i][k] - path[i - 1][k]) * (length ? station / length : 0));
    station -= length;
  }
  return path.at(-1);
};
const crosses = (a, b) => a.slice(1).some((q, i) => stationOnPath(b, [a[i], q]) !== undefined);
export function standsClear(movement, stop, movements, together = () => true) {
  const others = movements.filter(other => other.incoming_lane_id !== movement.incoming_lane_id &&
    (!crosses(movement.path_m, other.path_m) || together(movement, other)));
  for (let s = Math.max(0, stop - CAR_M); s <= stop; s += 0.5) {
    const p = pointAlong(movement.path_m, s);
    if (others.some(other => pointToPath(p, other.path_m) < PASS_M)) return false;
  }
  return true;
}

// (a, b) => do the two movements ever have green at once under `plans` (site-scenario's: [{ phases: [{ group, start, end }] }])?
// A movement with no light, or of another controller, may.
export function greenTogether(map, plans) {
  const greens = new Map();
  for (const [plan, { phases }] of plans.entries()) for (const { group, start, end } of phases)
    for (const id of group.movement_ids ?? []) greens.set(id, [...greens.get(id) ?? [], { plan, start, end }]);
  return (a, b) => !greens.has(a.id) || !greens.has(b.id) ||
    greens.get(a.id).some(p => greens.get(b.id).some(q => p.plan !== q.plan || (p.start < q.end && q.start < p.end)));
}

// The map with, on each signalled crosswalk, where every turning movement across it waits (core: walker_priority.h).
export function addMovementWaits(map, together) {
  const movements = new Map(map.movements.map(row => [row.id, row]));
  return { ...map, crosswalks: map.crosswalks.map(row => {
    if (!row.signal_group_id) return row;
    const waits = row.conflict_movement_ids.flatMap(id => {
      const movement = movements.get(id), station = movement && isTurn(movement) ? stationOnPath(movement.path_m, row.path_m) : undefined;
      const wait = station - WAIT_SHORT_M;
      return wait > 0 && standsClear(movement, wait, map.movements, together) ? [{ movement_id: id, wait_s_m: Math.round(wait * 100) / 100 }] : [];
    });
    return waits.length ? { ...row, movement_waits: waits } : row;
  }) };
}

// How far behind its path's end the last walker of a kerb queue starts (walker_footway.cpp kerb_place: the setback to the kerb and
// the rows 0.6 m apart that fit behind it), at the worse end; 0 without kerb queues (rule "avoid"). The clearance time counts it.
export function queueBackM({ kerb_room_m }) {
  return Math.max(0, ...(kerb_room_m ?? []).map(([, , behind, setback]) => setback + 0.6 * Math.floor(behind / 0.6)));
}

// The first slot and last slot of the longest run of motor greens `crosswalk` may walk in, or undefined. `slots[i]` holds the
// movement ids green in slot i (every approach's i-th group, and roads green all through).
export function walkRun(crosswalk, slots, movements, rule) {
  const conflicts = new Set(crosswalk.conflict_movement_ids);
  const open = slots.map(ids => ids.every(id => !conflicts.has(id) || (rule.turnsGiveWay && isTurn(movements.get(id)))));
  let best;
  for (let i = 0; i < open.length; i++) {
    if (!open[i] || open[i - 1]) continue;
    let end = i;
    while (open[end + 1]) end++;
    if (!best || end - i > best.last - best.first) best = { first: i, last: end };
  }
  return best;
}
