// A turn off a last piece of road too short for the car's turning circle. The lane end stands a metre or two from the line of the lane
// it joins, so a path from there swings past it into the lane beside. The turn a driver makes starts before that piece, between the
// stop line and it: one arc of the car's own turning circle, tangent to the approach and to the joined lane, laid through the
// connector before the piece, the piece itself and the turn's connector. Lane ids, lane lengths and stop lines stay.
import { CAR_TURN_M } from "./site-junction-paths.mjs";
import { standsOn } from "./site-priority-controls.mjs";
import { CAR, inRidersWay, riderEdges } from "./site-stop-clearance.mjs";

const STEP_RAD = 3 * Math.PI / 180, MAX_CHORD_M = 1; // sampling of a curve, as site-junction-paths.mjs
const BACK_STEP_M = 0.1; // the step the piece is moved back by, as the cuts of site-stop-clearance.mjs
const TURNS_RAD = 0.6, U_TURN_RAD = 2.5; // as site-priority-controls.mjs and site-osm.mjs: what counts as a turn
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const heading = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const length = line => line.slice(1).reduce((sum, point, i) => sum + distance(line[i], point), 0);
const along = (point, origin, h) => (point[0] - origin[0]) * Math.cos(h) + (point[1] - origin[1]) * Math.sin(h);

// The points of the curve at distance `s` from its start: straight `lead`, an arc of `theta`, straight to `end`.
function curve(start, h, lead, theta, end) {
  const R = CAR_TURN_M, side = Math.sign(theta), arc = R * Math.abs(theta);
  const tangent = [start[0] + lead * Math.cos(h), start[1] + lead * Math.sin(h)];
  const onArc = phi => [tangent[0] + R * side * (Math.sin(h + side * phi) - Math.sin(h)),
    tangent[1] - R * side * (Math.cos(h + side * phi) - Math.cos(h))];
  const exit = onArc(Math.abs(theta)), tail = distance(exit, end), total = lead + arc + tail;
  const at = s => s <= lead ? [start[0] + s * Math.cos(h), start[1] + s * Math.sin(h)]
    : s <= lead + arc ? onArc((s - lead) / R)
      : [exit[0] + (end[0] - exit[0]) * (s - lead - arc) / tail, exit[1] + (end[1] - exit[1]) * (s - lead - arc) / tail];
  // the line between two stations: its ends, and enough points between for the arc and the straights
  const slice = (from, to) => {
    const marks = [from, ...[lead, lead + arc].filter(s => s > from && s < to), to], stations = [from];
    for (let i = 1; i < marks.length; i++) {
      const a = marks[i - 1], b = marks[i], turning = (a + b) / 2 > lead && (a + b) / 2 < lead + arc;
      const steps = Math.max(1, Math.ceil((b - a) / (turning ? R * STEP_RAD : MAX_CHORD_M)));
      for (let k = 1; k <= steps; k++) stations.push(a + (b - a) * k / steps);
    }
    return stations.map(at);
  };
  return { total, slice, at };
}

const heights = (points, from, to) => points.map((point, i) => [point[0], point[1], from + (to - from) * i / (points.length - 1)]);

// Changes `lanes` and `movements` in place; returns the ids of the turns mended. `lined` names the lanes a stop line is on.
export function mendShortTurns(lanes, movements, lined) {
  const byId = new Map(lanes.map(lane => [lane.id, lane]));
  const from = Map.groupBy(movements, move => move.incoming_lane_id), into = Map.groupBy(movements, move => move.outgoing_lane_id);
  const mended = [], edges = riderEdges(lanes);
  for (const turn of movements) {
    const piece = byId.get(turn.incoming_lane_id), exit = byId.get(turn.outgoing_lane_id);
    // Only where the piece and what is before it lead nowhere else: a shared piece cannot bend for one of its ways out.
    if (from.get(piece.id).length !== 1 || into.get(piece.id)?.length !== 1 || lined.has(piece.id)) continue;
    const [before] = into.get(piece.id);
    if (from.get(before.incoming_lane_id).length !== 1) continue;
    const approach = byId.get(before.incoming_lane_id).centerline_m, stop = approach.at(-1), h = heading(approach.at(-2), stop);
    const [start, next] = exit.centerline_m, k = heading(start, next), theta = wrap(k - h);
    if (Math.abs(theta) <= TURNS_RAD || Math.abs(theta) > U_TURN_RAD) continue;
    const line = piece.centerline_m;
    if (Math.abs(wrap(heading(line[0], line.at(-1)) - h)) > 2 * STEP_RAD) continue;
    // how far the path now goes beyond the joined lane's line, away from where it comes from
    const past = Math.max(...turn.path_m.map(point => -Math.sign(theta) * (-(point[0] - start[0]) * Math.sin(k) + (point[1] - start[1]) * Math.cos(k))));
    if (past <= exit.width_m / 2) continue;
    // the corner of the two lines, and where an arc of the car's circle leaves the one and meets the other
    const toCorner = ((start[0] - stop[0]) * Math.sin(k) - (start[1] - stop[1]) * Math.cos(k)) / Math.sin(theta);
    const corner = [stop[0] + toCorner * Math.cos(h), stop[1] + toCorner * Math.sin(h)];
    const tangent = CAR_TURN_M * Math.tan(Math.abs(theta) / 2);
    const lead = toCorner - tangent;
    if (lead < 0 || along(start, corner, k) < tangent) continue; // the stop line or the exit stands too near for any such arc
    const path = curve(stop, h, lead, theta, start);
    // the piece keeps its length, and starts where the car is as far along the approach as the piece started before
    const x = along(line[0], stop, h);
    const matched = x <= lead ? x : x - lead < CAR_TURN_M * Math.sin(Math.min(Math.abs(theta), Math.PI / 2))
      ? lead + CAR_TURN_M * Math.asin((x - lead) / CAR_TURN_M) : NaN;
    // A car held at the piece's end (its front there) must stand where no other approach passes, nor a rider who keeps to that
    // approach's edge: the piece moves back until it does.
    const others = movements.filter(move => move.source_node_id === turn.source_node_id && move.incoming_lane_id !== piece.id);
    const clear = end => {
      const c = path.at(end - CAR.length / 2), ahead = path.at(end - CAR.length / 2 + 0.01);
      const pose = [c[0], c[1], line.at(-1)[2], (ahead[0] - c[0]) / distance(c, ahead), (ahead[1] - c[1]) / distance(c, ahead)];
      const stand = { x: pose[0], y: pose[1], c: pose[3], s: pose[4] };
      return !others.some(move => standsOn(pose, move.path_m) || (edges.get(move.incoming_lane_id) > 0 &&
        inRidersWay(stand, byId.get(move.incoming_lane_id), move.path_m, byId.get(move.outgoing_lane_id), edges.get(move.incoming_lane_id))));
    };
    let s0 = matched;
    while (s0 > 0 && !clear(s0 + length(line))) s0 -= BACK_STEP_M;
    const s1 = s0 + length(line);
    if (!(s0 > 0 && s1 < path.total)) continue;
    const bent = heights(path.slice(s0, s1), line[0][2], line.at(-1)[2]);
    before.path_m = heights(path.slice(0, s0), stop[2], line[0][2]);
    turn.path_m = heights(path.slice(s1, path.total), line.at(-1)[2], start[2]);
    before.path_m[0] = [...stop];
    before.path_m[before.path_m.length - 1] = [...bent[0]];
    turn.path_m[0] = [...bent.at(-1)];
    turn.path_m[turn.path_m.length - 1] = [...start];
    piece.centerline_m = bent;
    for (const move of [before, turn]) move.curve_min_radius_m = CAR_TURN_M;
    mended.push(turn.id);
  }
  return mended;
}
