// A junction with no mapped signal and no mapped sign: no signal is invented (user, 2026-12-23). The side road gives way to the main road
// (OSM road class stands in for it), then each country's rule, carried by the core's own controls.
//   TW   道路交通安全規則 art. 102 para. 1 item 2 (law.moj.gov.tw K0040013, read 2026-12-23): side road stops for main; then fewer lanes for
//        more; turning for straight; left for right; take turns in congestion.
//   US   side road by class gives way (user); equal roads left gives way to right (UVC 11-401, 625 ILCS 5/11-901(a)) and a left turn
//        to oncoming (UVC 11-402, 625 ILCS 5/11-902). [not checked against the official text: ilga.gov did not answer 2026-12-23]
//   GB   no priority law at unmarked junctions (Highway Code r.146); side roads give way (r.170-172); equal roads take turns.
//   else [assumed] as the Taiwanese class rule (stop), equal roads take turns.
// The law's congestion clause (stop at the line and alternate) has no switch of its own: the core's alternation engages on two stopped cars per
// arm and released a turning vehicle into one still approaching (review 2026-12-23), and no sourced definition of congestion is at hand.
// Where no rule orders two crossing paths (equal roads, two oncoming turns) both yield (take_turns): they stop and the core releases
// the older request first. Nobody stops at an empty junction and no stop line or sign is added.
import { countryForPoint } from "../studio/js/country-coarse.js";
import { countryData } from "../studio/js/countries/index.js";

// The gap and look-ahead of signed give-way junctions (site-sign-controls.mjs).
const MIN_GAP_S = 3, LOOKAHEAD_M = 30;
// Two paths conflict when the car bodies driving them can overlap (a centre-line distance misses the corners of a turning car). Length: library
// car.sedan (Altis 4630 mm); width: the engine car's 1.85 m; [assumed] 0.1 m clear each side. Buses and trucks sweep more: not covered.
const BODY_L = 4.63, BODY_W = 1.85 + 0.2, BODY_STEP_M = 0.5;
const BODY = { length: BODY_L, width: BODY_W };
// With closed_loop.vehicle_variants, the body is no smaller than its largest car (vehicle-variants.mjs largestOfClass) and the margin.
export const designBody = car => car ? { length: Math.max(BODY_L, car.length), width: Math.max(BODY_W, car.width + 0.2) } : BODY;
// [assumed] a movement turns when its heading changes by more than this.
const TURN_RAD = Math.PI / 4;
// OSM road classes; a _link is its parent's. unclassified and residential count as equal, service and living_street below them.
const CLASS_RANK = { motorway: 6, trunk: 5, primary: 4, secondary: 3, tertiary: 2, unclassified: 1, residential: 1, road: 1 };
const RING_RANK = 9; // circulating traffic of a mapped roundabout the roundabout rules could not resolve goes first

export const priorityCountry = origin => countryForPoint(origin.lat, origin.lon);

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
// Body poses [x, y, z, ux, uy] along a path: centre on the path, heading along it (the core's pose). The movement holds the junction from nose
// in to tail out, so the centre runs from half a length short of the path to half a length past it, straight along the lanes.
const sweeps = new WeakMap();
function bodies(path, body) {
  const built = sweeps.get(path) ?? sweeps.set(path, new Map()).get(path);
  if (built.has(body.length)) return built.get(body.length);
  const beyond = (end, inner) => { const by = body.length / 2 / Math.hypot(end[0] - inner[0], end[1] - inner[1]);
    return [end[0] + (end[0] - inner[0]) * by, end[1] + (end[1] - inner[1]) * by, end[2]]; };
  const line = [beyond(path[0], path[1]), ...path, beyond(path.at(-1), path.at(-2))], poses = [];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!length) continue;
    for (let k = 0, n = Math.ceil(length / BODY_STEP_M); k <= n; k++) poses.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n,
      a[2] + (b[2] - a[2]) * k / n, (b[0] - a[0]) / length, (b[1] - a[1]) / length]);
  }
  built.set(body.length, poses);
  return poses;
}
// Two bodies overlap unless one of their four side directions separates them.
function overlap(a, b, { length, width }) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (dx * dx + dy * dy > length ** 2 + width ** 2 || Math.abs(a[2] - b[2]) >= 2) return false;
  const apart = (x, y) => !(Math.abs(dx * x + dy * y) <= (length * Math.abs(a[3] * x + a[4] * y) + width * Math.abs(a[3] * y - a[4] * x)) / 2 +
    (length * Math.abs(b[3] * x + b[4] * y) + width * Math.abs(b[3] * y - b[4] * x)) / 2);
  return !apart(a[3], a[4]) && !apart(-a[4], a[3]) && !apart(b[3], b[4]) && !apart(-b[4], b[3]);
}
const boxes = new WeakMap(); // poses -> [min x, min y, max x, max y]
const boxOf = poses => boxes.get(poses) ?? boxes.set(poses, poses.reduce((box, [x, y]) =>
  [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)], [Infinity, Infinity, -Infinity, -Infinity])).get(poses);
function meeting(first, second, body) {
  const reach = Math.hypot(body.length, body.width) + 1e-6, [x0, y0, x1, y1] = boxOf(second); // no two bodies further apart overlap
  for (const a of first) {
    if (a[0] < x0 - reach || a[0] > x1 + reach || a[1] < y0 - reach || a[1] > y1 + reach) continue;
    for (let i = 0; i < second.length; i++) {
      const b = second[i], off = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
      // The poses of a path are BODY_STEP_M apart at most, so the next ones that could be near enough are further on.
      if (off > reach * reach) i += Math.max(0, Math.floor((Math.sqrt(off) - reach) / (BODY_STEP_M + 1e-9)) - 1);
      else if (overlap(a, b, body)) return true;
    }
  }
  return false;
}
// Asked of the same two paths many times over, in either order (it is the same answer): kept by the two paths.
const known = new WeakMap();
function near(first, second, body) {
  const row = known.get(first)?.get(second) ?? known.get(second)?.get(first);
  const key = `${body.length} ${body.width}`;
  if (row?.has(key)) return row.get(key);
  const found = meeting(bodies(first, body), bodies(second, body), body);
  if (row) row.set(key, found);
  else (known.get(first) ?? known.set(first, new WeakMap()).get(first)).set(second, new Map([[key, found]]));
  return found;
}

// Whether a car standing at `pose` ([x, y, z, ux, uy], its centre) lies where one on `path` passes.
export const standsOn = (pose, path, car = BODY) => bodies(path, car).some(other => overlap(pose, other, car));

function turnOf(input, output) {
  const [a, b] = input.centerline_m.slice(-2), [c, d] = output.centerline_m;
  const before = sub(b, a), after = sub(d, c);
  const angle = Math.atan2(cross(before, after), before[0] * after[0] + before[1] * after[1]);
  return Math.abs(angle) <= TURN_RAD ? "through" : angle > 0 ? "left" : "right";
}

// At a signal or a sign, what two movements exclude each other: those off one lane (as before), and those whose bodies can meet.
// Movements that never meet (both ways of a road, two lanes of one approach) are not held for each other.
export const excludes = (a, b, body) => a.incoming_lane_id === b.incoming_lane_id || pathsMeet(a, b, body);

// Two movements from different lanes meet where they share an exit lane or pass too close.
export const pathsMeet = (a, b, body = BODY) => a.incoming_lane_id !== b.incoming_lane_id &&
  (a.outgoing_lane_id === b.outgoing_lane_id || near(a.path_m, b.path_m, body));

// record: one junction of connections() in site-osm.mjs. Returns null where nothing crosses or merges from two arms.
export function compileSitePriorityControls({ nodeId, local, byLane, movementArms }, lanes, country, body) {
  if (movementArms.size < 2) return null;
  const laneById = new Map(lanes.map(lane => [lane.id, lane]));
  let conflicts = 0;
  for (const movement of local) {
    const ids = local.filter(other => pathsMeet(movement, other, body)).map(other => other.id);
    if (ids.length) movement.conflict_movement_ids = ids;
    conflicts += ids.length;
  }
  if (!conflicts) return null;
  const approaches = [...movementArms.values()].map(group => {
    const laneIds = [...new Set(group.map(movement => movement.incoming_lane_id))];
    const ranks = laneIds.map(id => byLane.get(id)).map(lane => lane.source_junction === "roundabout" ? RING_RANK :
      CLASS_RANK[lane.source_highway?.replace(/_link$/, "")] ?? 0);
    return { lane_ids: laneIds, road_rank: Math.max(...ranks) };
  });
  const ring = approaches.some(row => row.road_rank === RING_RANK);
  const classed = approaches.some(row => row.road_rank !== approaches[0].road_rank);
  // A country's own priority law (countries/); without one, the side road by class stops or gives way, and equal roads give way.
  const own = countryData(country).priority;
  const rule = ring ? "give_way_by_class" : own.law ?? (classed ? own.byClass : "give_way_by_class");
  return { basis: { rule, country: country ?? "unknown", ...(country === null && { assumed: true }) },
    junction: { id: `priority:${nodeId}`, rule, source_node_id: nodeId, min_gap_s: MIN_GAP_S, priority_lookahead_m: LOOKAHEAD_M,
      take_turns: true, approaches,
      movements: local.map(movement => ({ movement_id: movement.id,
        turn: turnOf(byLane.get(movement.incoming_lane_id), laneById.get(movement.outgoing_lane_id)) })) } };
}
