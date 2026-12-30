// Where a vehicle waits. The core stops a held vehicle with its front at the lane end (route transition entry), so the lane end must
// be a place where a car is clear of every car crossing or turning from another approach. Where it is not, the approach's lanes are
// cut back until it is, all by the same length so the stop line stays square. The longer connectors are built again and checked again.
import { createHash } from "node:crypto";

import { passLaneEnds } from "./map-core.mjs";
import { belowDesignVehicle, CAR_TURN_M, DESIGN_LIMIT_M, junctionPath } from "./site-junction-paths.mjs";

export const CAR = { length: 4.63, width: 1.78 }; // the core's car (native/core/world/profile.h); wider and longer classes are not covered
const RIDER = { length: 1.8, width: 0.7 }; // the core's motorcycle (profile.h)
const RIDER_EDGE_M = 0.1; // the core's room between a filtering rider and the lane's edge (moto_lateral.cpp kEdgeClearance)
const RIDER_ROOM_M = 0.15; // the room the core keeps between a rider and a body beside it (moto_lateral.cpp kLateralClearance)
const SWEEP_STEP_M = 0.1, CUT_STEP_M = 0.1; // sampling and rounding steps, not model values
const SWEEP_FINE_M = 0.001; // how closely a near miss between two samples is followed; still nearer than this counts as touching
const STAND_CLEAR_M = 0.1; // ASSUMED: room left beside a standing car; the core's poses between its steps are not these samples
const STAND_CLEAR_COST_M = 1; // ASSUMED: the most lane that room may cost beyond what keeps the car untouched
const MIN_LANE_M = 0.1; // ASSUMED: what is left of a lane so that it keeps a heading
const TURN_STEP_M = 0.5; // the step of the search for where a lane end opens a turn, not a model value
const TURN_GRID_M = 2;   // the coarse step that says whether it is worth searching
const TURN_CUT_M = 20;   // ASSUMED bound of that search: CAR_TURN_M needs a 16 m set-back from the corner at 141 degrees
const DESIGN_MINIMUM_M = Math.round(CAR_TURN_M * 100) / 100; // as the diagnostic says it
const U_TURN_RAD = 2.5;  // as site-junction-paths.mjs: no other turn is sharper
const reachOf = car => Math.hypot(car.length, car.width); // two boxes with centres further apart cannot touch

const measure = path => path.reduce((sums, p, i) => (sums.push(i ? sums[i - 1] + Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]) : 0), sums), []);
export const laneLength = path => measure(path).at(-1);
const cutStart = (path, metres) => cutEnd(path.toReversed(), metres).toReversed();
const BOUNDARIES = ["left_boundary_m", "right_boundary_m"];

// How far a lane end may be cut. A lane nothing leads into is where routes start: a car that fitted on it stays on it (the importer
// needs 4.5 m to start a route). Elsewhere it may reach back, and the check behind it keeps it out of the junction there.
const cutRoom = (path, start) => { // 1e-6: rounding must not leave such a lane a hair under a car length
  const length = laneLength(path), fitted = length >= CAR.length - 1e-6;
  return Math.max(0, length - (start && fitted ? CAR.length + 1e-6 : MIN_LANE_M));
};

// The path with its last `metres` removed.
export function cutEnd(path, metres) {
  const sums = measure(path), end = sums.at(-1) - metres, i = sums.findIndex(s => s >= end - 1e-9);
  if (!(metres > 0) || i < 1) return path;
  const t = (end - sums[i - 1]) / (sums[i] - sums[i - 1]);
  return [...path.slice(0, i), path[i - 1].map((value, axis) => value + (path[i][axis] - value) * t)];
}

// A car with its centre `station` along lane line `a`, the connector `path` and lane line `b` (the last two may be absent), posed as
// the core poses it (route.cpp pose_at): on the chord; along a lane it heads as the chord does, inside a curved connector the heading
// turns evenly from vertex to vertex (the mean of two chords), from the lane it leaves to the lane it joins. Straight on past either end.
const turn = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const chords = line => line.slice(1).map((p, i) => Math.atan2(p[1] - line[i][1], p[0] - line[i][0]));
function spansOf(line, ends) { // [from, to, heading there, heading at its end]
  const yaws = chords(line), mean = i => yaws[i] + turn(yaws[i], yaws[i + 1]) / 2;
  return yaws.map((yaw, i) => ends ? [line[i], line[i + 1], i ? mean(i - 1) : ends[0], i < yaws.length - 1 ? mean(i) : ends[1]]
    : [line[i], line[i + 1], yaw, yaw]);
}
function posed(a, path, b) {
  const spans = [...spansOf(a), ...(path ? spansOf(path, path.length > 2 && [chords(a).at(-1), chords(b)[0]]) : []), ...(b ? spansOf(b) : [])]
    .filter(([p, q]) => Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-6);
  const ends = measure([spans[0][0], ...spans.map(span => span[1])]);
  const pose = station => {
    let i = 0;
    while (i < spans.length - 1 && ends[i + 1] < station) i++;
    const [p, q, from, to] = spans[i], n = ends[i + 1] - ends[i], t = station - ends[i];
    const yaw = from + turn(from, to) * Math.max(0, Math.min(1, t / n));
    return { x: p[0] + (q[0] - p[0]) / n * t, y: p[1] + (q[1] - p[1]) / n * t, c: Math.cos(yaw), s: Math.sin(yaw) };
  };
  return Object.assign(pose, { vertices: ends });
}

// Separating axes of two cars (the form of the core's check_obb_overlap): a car reaches l |n . u| + w |n . v| along an axis n. The
// widest gap along any of them, negative when the two overlap; no point of either car is nearer the other than this.
function separation(a, b, body = CAR, car = CAR) { // `a` is a car; `b` a car or another body
  const dx = b.x - a.x, dy = b.y - a.y;
  const along = Math.abs(a.c * b.c + a.s * b.s), across = Math.abs(a.c * b.s - a.s * b.c), l = car.length / 2, w = car.width / 2;
  const L = body.length / 2, W = body.width / 2;
  return Math.max(Math.abs(dx * a.c + dy * a.s) - (l + L * along + W * across), Math.abs(dy * a.c - dx * a.s) - (w + L * across + W * along),
    Math.abs(dx * b.c + dy * b.s) - (L + l * along + w * across), Math.abs(dy * b.c - dx * b.s) - (W + l * across + w * along));
}

// How far a point of the car can get from where it was between two poses: its centre's way and half its diagonal times the turn.
const travel = (a, b, car = CAR) => Math.hypot(b.x - a.x, b.y - a.y) + reachOf(car) / 2 * Math.acos(Math.min(1, a.c * b.c + a.s * b.s));

// Whether `stand` is touched on the way from a pose (station `from`, gap `gapA`) to another (`to`, `gapB`), neither overlapping it.
// Samples alone step over a graze (a 14 mm one at Oxford): where the two gaps do not add up to what the car moves between them, the
// middle is looked at.
function grazes(gapTo, pose, a, from, gapA, b, to, gapB, moved, car) {
  if (gapA + gapB >= moved) return false;
  if (to - from <= SWEEP_FINE_M) return Math.min(gapA, gapB) < SWEEP_FINE_M;
  const mid = (from + to) / 2, m = pose(mid), gap = gapTo(m);
  return gap < 0 || grazes(gapTo, pose, a, from, gapA, m, mid, gap, travel(a, m, car), car) ||
    grazes(gapTo, pose, m, mid, gap, b, to, gapB, travel(m, b, car), car);
}

// The connector from the end of lane line `a` to the start of `b`, and the car's poses along it: from its front at the lane end until
// its centre is `past` metres beyond the connector. Sampled along the line and at every vertex, where a tight curve turns.
// Both are kept by the two lines themselves (a cut makes a new array), as building them is most of a large import.
function laneEndGeometry(headingOf, fitsAt) {
  const built = new WeakMap();
  const of = (a, b) => {
    const row = built.get(a) ?? built.set(a, new WeakMap()).get(a);
    return row.get(b) ?? row.set(b, { swept: new Map() }).get(b);
  };
  const junction = (a, b) => of(a, b).junction ??= junctionPath("lane-ends", a.at(-1), headingOf(a, true), b[0], headingOf(b, false), fitsAt?.(a, b));
  const connector = (a, b) => Math.hypot(b[0][0] - a.at(-1)[0], b[0][1] - a.at(-1)[1]) > 1e-4 ? junction(a, b).path_m : [a.at(-1), b[0]];
  const swept = (a, b, past, car = CAR) => {
    const key = `${past} ${car.length} ${car.width}`;
    return of(a, b).swept.get(key) ?? of(a, b).swept.set(key, sample(a, connector(a, b), b, past, car)).get(key);
  };
  // Whether junction(a, b) is tighter than a car can follow, for ends that are only tried: nothing is built or kept.
  const triedTight = (a, b) => Math.hypot(b[0][0] - a.at(-1)[0], b[0][1] - a.at(-1)[1]) > 1e-4 &&
    belowDesignVehicle(a.at(-1), headingOf(a, true), b[0], headingOf(b, false), fitsAt?.(a, b));
  // What was built for two lines, and to put it there (map-core.mjs).
  const kept = (a, b) => built.get(a)?.get(b)?.junction, keep = (a, b, path) => { of(a, b).junction = path; };
  return { junction, connector, swept, triedTight, kept, keep };
}
function sample(a, path, b, past, car = CAR) {
  const pose = posed(a, path, b), from = laneLength(a);
  const first = from - car.length / 2, last = from + laneLength(path) + past, stations = pose.vertices.filter(s => s > first && s < last);
  for (let s = first; s <= last; s += SWEEP_STEP_M) stations.push(s);
  stations.sort((x, y) => x - y);
  const boxes = stations.map(pose), xs = boxes.map(row => row.x), ys = boxes.map(row => row.y);
  const moved = boxes.map((box, i) => i ? travel(boxes[i - 1], box, car) : 0);
  return Object.assign(boxes, { pose, stations, moved, body: car, min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)] });
}
// The same way ridden by a motorcycle `aside` metres to the right of the path.
function ridden(sweep, aside, car = CAR) {
  const pose = station => { const at = sweep.pose(station); return { ...at, x: at.x + at.s * aside, y: at.y - at.c * aside }; };
  const boxes = sweep.stations.map(pose), xs = boxes.map(row => row.x), ys = boxes.map(row => row.y);
  const moved = boxes.map((box, i) => i ? travel(boxes[i - 1], box, car) : 0);
  return Object.assign(boxes, { pose, stations: sweep.stations, moved, body: RIDER,
    min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)] });
}
// The core gives a lane a filtering zone only along a straight run of 15 m or more, and a rider leaves the lane off its middle only
// where that run reaches the lane's end (moto_lateral.cpp: min_run_m, straight_tolerance_m).
const ZONE_RUN_M = 15, ZONE_STRAIGHT_M = 0.05;
function zonedToItsEnd(line) {
  const end = line.at(-1);
  let first = line.length - 1;
  while (first > 0 && line.slice(first, -1).every(p => {
    const q = line[first - 1], long = Math.hypot(end[0] - q[0], end[1] - q[1]) || 1;
    return Math.abs((end[0] - q[0]) * (p[1] - q[1]) - (end[1] - q[1]) * (p[0] - q[0])) / long <= ZONE_STRAIGHT_M;
  })) first--;
  return Math.hypot(end[0] - line[first][0], end[1] - line[first][1]) >= ZONE_RUN_M;
}

// How far to the right of its middle a rider keeps on a lane with no lane of its own direction to its right (the core derives a
// filtering zone along that edge); 0 elsewhere: between two lanes a rider is farther from whatever stands beside the road.
export function riderEdges(lanes) {
  const groups = Map.groupBy(lanes, lane => `${lane.source_segment_id}:${lane.source_direction}`);
  return new Map(lanes.map(lane => {
    const [p, q] = lane.centerline_m.slice(-2), long = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, rx = (q[1] - p[1]) / long, ry = -(q[0] - p[0]) / long;
    const beside = groups.get(`${lane.source_segment_id}:${lane.source_direction}`).some(other => other !== lane &&
      Math.hypot(other.centerline_m.at(-1)[0] - q[0], other.centerline_m.at(-1)[1] - q[1]) < 2 * (lane.width_m ?? 0) &&
      (other.centerline_m.at(-1)[0] - q[0]) * rx + (other.centerline_m.at(-1)[1] - q[1]) * ry > 0.5 * (lane.width_m ?? 0));
    const edge = lane.allowed_types?.includes("motorcycle") && !beside && zonedToItsEnd(lane.centerline_m) ? (lane.width_m ?? 0) / 2 - RIDER_EDGE_M - RIDER.width / 2 : 0;
    return [lane.id, Math.max(0, edge)];
  }));
}
// The furthest the middle gets, and the most `moved` says, from one pose of a sweep to the next.
const strides = sweep => sweep.strides ??= sweep.reduce((most, box, i) => i ? [Math.max(most[0], Math.hypot(box.x - sweep[i - 1].x, box.y - sweep[i - 1].y)),
  Math.max(most[1], sweep.moved[i])] : most, [0, 0]);
// Nearer than `room` counts as touched.
function hits(stand, sweep, room = 0, car = CAR) {
  const across = reachOf(car), reach = across + room;
  if (!(stand.x > sweep.min[0] - reach && stand.x < sweep.max[0] + reach && stand.y > sweep.min[1] - reach && stand.y < sweep.max[1] + reach)) return false;
  const gapTo = pose => separation(stand, pose, sweep.body, car) - room;
  const [stride, most] = strides(sweep), safe = across + (most + room) + 1e-6;
  let at = -1, gap; // the last pose whose gap was worked out
  for (let i = 1; i < sweep.length; i++) {
    const moved = sweep.moved[i], a = sweep[i - 1], off = (stand.x - a.x) ** 2 + (stand.y - a.y) ** 2;
    if (off >= (across + (moved + room)) ** 2) { // too far to be touched between these two poses
      // and on to where the sweep, at its longest stride, could be near enough
      if (off > safe * safe) i += Math.max(0, Math.floor((Math.sqrt(off) - safe) / (stride + 1e-9)) - 1);
      continue;
    }
    const before = at === i - 1 ? gap : gapTo(sweep[i - 1]);
    gap = gapTo(sweep[i]);
    at = i;
    if (before < 0 || gap < 0 || grazes(gapTo, sweep.pose, sweep[i - 1], sweep.stations[i - 1], before, sweep[i], sweep.stations[i], gap, moved, car)) return true;
  }
  return false;
}

// Whether a car standing at `stand` is in the way of a rider who comes along `lane`, the connector `path` and `exit`, `aside` metres
// to the right of that line.
export const inRidersWay = (stand, lane, path, exit, aside) =>
  hits(stand, ridden(sample(lane.centerline_m, path, exit.centerline_m, CAR.length), aside), RIDER_ROOM_M);

// Whether a car following `points` across a junction stays where it may drive. roads: [{ points, half }], the carriageways
// that meet there as mapped. Its middle stays on one of them and its corners within half its width of one (ASSUMED: a real
// kerb corner is rounded, which the strips of the mapped roads are not). stands: cars waiting at the lines of the other
// approaches, the opposing ones among them.
const BODY_STEP_M = 0.5; // sampling of the path, not a model value
export function carriageway(roads, stands) {
  const on = (x, y, beyond) => roads.some(road => {
    const reach = road.half + beyond;
    return road.points.some((q, i) => {
      if (!i) return false;
      const p = road.points[i - 1], ux = q[0] - p[0], uy = q[1] - p[1];
      const t = Math.max(0, Math.min(1, ((x - p[0]) * ux + (y - p[1]) * uy) / (ux * ux + uy * uy || 1)));
      return (x - p[0] - ux * t) ** 2 + (y - p[1] - uy * t) ** 2 <= reach * reach;
    });
  });
  return points => {
    let due = 0;
    for (let i = 1; i < points.length; i++) {
      const [p, q] = [points[i - 1], points[i]], long = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const c = (q[0] - p[0]) / long, s = (q[1] - p[1]) / long;
      for (; due <= long; due += BODY_STEP_M) {
        const pose = { x: p[0] + c * due, y: p[1] + s * due, c, s };
        if (!on(pose.x, pose.y, 0)) return false;
        for (const [along, aside] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
          if (!on(pose.x + along * c * CAR.length / 2 - aside * s * CAR.width / 2, pose.y + along * s * CAR.length / 2 + aside * c * CAR.width / 2, CAR.width / 2)) return false;
        }
        if (stands.some(stand => separation(stand, pose) < 0)) return false;
      }
      due -= long;
    }
    return true;
  };
}

// Two nodes of one junction a few metres apart leave a piece between them shorter than a car. Where a turn of under a right angle
// has its exit starting behind that piece's end, its connector runs on and back on itself (radius near zero: St Albans, 0.00008 m),
// which is a broken line and not a tight turn. The piece is cut back to what keeps its heading, so that the turn starts at the
// first node. Only a piece with three roads or more joined at both ends: it lies inside the junction, where no line is painted.
function openBrokenTurns(lanes, pairs, headingOf, left) {
  const byId = new Map(lanes.map(lane => [lane.id, lane]));
  const groups = Map.groupBy(lanes, lane => `${lane.source_segment_id}:${lane.source_direction}`);
  const at = Map.groupBy(pairs, pair => pair.node), road = id => byId.get(id).source_segment_id;
  const joined = node => new Set((at.get(node) ?? []).flatMap(row => [road(row.from), road(row.to)])).size > 2;
  for (const pair of pairs) {
    const from = byId.get(pair.from), to = byId.get(pair.to), a = from.centerline_m, b = to.centerline_m;
    if (road(from.id) === road(to.id) || laneLength(a) >= CAR.length || !joined(from.source_start_node) || !joined(pair.node)) continue;
    const h0 = headingOf(a, true), [p, q] = [a.at(-1), b[0]];
    // 1e-2: an end a hair past the exit is not a broken line
    if (Math.cos(headingOf(b, false) - h0) <= 0 || (q[0] - p[0]) * Math.cos(h0) + (q[1] - p[1]) * Math.sin(h0) > -1e-2) continue;
    const group = groups.get(`${from.source_segment_id}:${from.source_direction}`);
    const metres = Math.min(...group.map(lane => Math.max(0, Math.min(laneLength(lane.centerline_m) - MIN_LANE_M, left(lane)))));
    if (metres > 0) for (const lane of group) for (const side of ["centerline_m", ...BOUNDARIES]) if (lane[side]) lane[side] = cutEnd(lane[side], metres);
  }
}

// Lane ends cut too close to a sharp bend, or past each other, leave connectors in which a body swings right round: a connector that
// ends behind where it starts, or the two directions of one road running into each other where neither is told to wait. The ends at
// that node are cut back, all by the same length and by the least that opens them; where no length does, the pair is reported. Where
// three roads or more meet the junction declares the two turns and holds one, so a cut for them takes no room a waiting car needs and
// their overlap is not reported (cutting short links for it: Chicago Pilsen, 3.4 -> 2.0 m, three times the contacts).
function openFoldedTurns(lanes, pairs, headingOf, { connector, swept }, left, diagnose) {
  const byId = new Map(lanes.map(lane => [lane.id, lane]));
  const groups = Map.groupBy(lanes, lane => `${lane.source_segment_id}:${lane.source_direction}`);
  const groupOf = id => groups.get(`${byId.get(id).source_segment_id}:${byId.get(id).source_direction}`);
  const road = id => byId.get(id).source_segment_id;
  const entered = new Set(pairs.map(pair => pair.to)), roomOf = lane => cutRoom(lane.centerline_m, !entered.has(lane.id));
  const at = Map.groupBy(pairs, pair => pair.node);
  const backwards = (a, b) => {
    const h0 = headingOf(a, true), h1 = headingOf(b, false), dx = b[0][0] - a.at(-1)[0], dy = b[0][1] - a.at(-1)[1];
    return Math.hypot(dx, dy) > 1e-4 && Math.cos(h1 - h0) > 0 && dx * Math.cos(h0) + dy * Math.sin(h0) < 0 && dx * Math.cos(h1) + dy * Math.sin(h1) < 0;
  };
  const trimmed = new WeakMap(); // a line cut the same way again is the same array, so its connectors and sweeps are kept
  const again = (line, cut, metres) => {
    const made = trimmed.get(line) ?? trimmed.set(line, new Map()).get(line), key = `${cut === cutEnd} ${metres}`;
    return made.get(key) ?? made.set(key, cut(line, metres)).get(key);
  };
  const shape = (row, d) => {
    const line = (id, cut) => { const lane = byId.get(id); return d ? again(lane.centerline_m, cut, Math.min(d, spare(lane, row.node), cut === cutEnd ? left(lane) : Infinity)) : lane.centerline_m; };
    const a = line(row.from, cutEnd), b = line(row.to, cutStart);
    return { backwards: backwards(a, b), get sweep() { return swept(a, b, CAR.length / 2); } };
  };
  const joined = node => new Set(at.get(node).flatMap(row => [road(row.from), road(row.to)])).size > 2;
  const reverseOf = pair => at.get(pair.node).filter(row => road(row.from) === road(pair.to) && road(row.to) === road(pair.from));
  const spare = (lane, node) => joined(node) ? Math.max(0, laneLength(lane.centerline_m) - CAR.length - 1e-6) : roomOf(lane);
  const clear = (pair, reverse, d) => {
    const mine = shape(pair, d);
    return !mine.backwards && reverse.every(row => { const theirs = shape(row, d).sweep; return !mine.sweep.some(one => hits(one, theirs)); });
  };
  const turns = pairs.filter(pair => road(pair.from) !== road(pair.to)); // a U-turn is left as it is
  for (const pair of turns) {
    const reverse = reverseOf(pair);
    if (clear(pair, reverse, 0)) continue;
    const ends = new Map(); // lane id -> which of its ends lies at this node
    for (const row of [pair, ...reverse]) {
      for (const lane of groupOf(row.from)) ends.set(`${lane.id} end`, [lane, "end"]);
      for (const lane of groupOf(row.to)) ends.set(`${lane.id} start`, [lane, "start"]);
    }
    // ASSUMED bound: a car length. A pair that needs more is reported; searching whole lanes is most of the cost of a large import.
    const most = Math.min(CAR.length, Math.max(...[...ends.values()].map(([lane]) => spare(lane, pair.node))));
    let d = CUT_STEP_M;
    while (d < most + CUT_STEP_M && !clear(pair, reverse, d)) d = Math.round((d + CUT_STEP_M) * 10) / 10;
    if (d >= most + CUT_STEP_M) continue;
    for (const [lane, end] of ends.values()) {
      const metres = Math.min(d, spare(lane, pair.node), end === "end" ? left(lane) : Infinity), cut = end === "end" ? cutEnd : cutStart;
      for (const side of ["centerline_m", ...BOUNDARIES]) if (lane[side]) lane[side] = cut(lane[side], metres);
    }
  }
  // To be reported once every pass has cut: a later cut moves a short piece that an earlier node was judged on.
  return () => {
    const folded = turns.filter(pair => !clear(pair, joined(pair.node) ? [] : reverseOf(pair), 0)).map(pair => `join:${pair.from}>${pair.to}`);
    if (folded.length) diagnose("approximation", "junction_path_folded", { movement_ids: folded });
  };
}

// A car path tighter than the design vehicle can follow (CAR_TURN_M) is opened by moving its lane ends back, the exit's start
// before the approach's end, by the least in all that does it, each approach and each exit cut alike so that they stay square,
// and no lane left shorter than a car. An approach's line goes back no further than left() says, and not at all where a marking
// rule places it (`ruled`). A roundabout's junctions are left as mapped (ASSUMED, as for crossings: its entries give way
// where they are). -> the report of what stays tight, each with what keeps it so, to be made once every pass has cut.
function widenTurns(lanes, pairs, { junction, triedTight }, ruled, left, diagnose) {
  const byId = new Map(lanes.map(lane => [lane.id, lane]));
  const groups = Map.groupBy(lanes, lane => `${lane.source_segment_id}:${lane.source_direction}`);
  const groupOf = id => groups.get(`${byId.get(id).source_segment_id}:${byId.get(id).source_direction}`);
  const car = id => byId.get(id).allowed_types?.includes("car") ?? true;
  const turns = pairs.filter(pair => car(pair.from) && car(pair.to));
  const rings = new Set(pairs.filter(pair => [pair.from, pair.to].some(id => byId.get(id).source_junction)).map(pair => pair.node));
  const heading = (line, end) => { const [p, q] = end ? line.slice(-2) : line.slice(0, 2); return Math.atan2(q[1] - p[1], q[0] - p[0]); };
  const uTurns = pair => byId.get(pair.from).source_segment_id === byId.get(pair.to).source_segment_id ||
    Math.abs(turn(heading(byId.get(pair.from).centerline_m, true), heading(byId.get(pair.to).centerline_m, false))) > U_TURN_RAD;
  const tight = (a, b) => Math.hypot(b[0][0] - a.at(-1)[0], b[0][1] - a.at(-1)[1]) > 1e-4 && (junction(a, b).min_radius_m ?? Infinity) < DESIGN_LIMIT_M;
  const room = id => Math.min(TURN_CUT_M, ...groupOf(id).map(lane => Math.max(0, laneLength(lane.centerline_m) - CAR.length - 1e-6)));
  const approachRoom = id => ruled.has(id) ? 0 : Math.min(room(id), ...groupOf(id).map(left));
  // The cut [of the approach, of the exit] of least total that opens a pair, within what each may give.
  const least = (pair, most) => {
    const a = byId.get(pair.from).centerline_m, b = byId.get(pair.to).centerline_m;
    const opens = (back, on) => !triedTight(cutEnd(a, back), cutStart(b, on));
    // A pair that no cut of a coarse grid opens is not searched step by step: most are hopeless, and the full search costs
    // minutes over a town. Cutting more does not always help, so the grid covers the cuts between, not only the longest.
    const coarse = longest => [...Array.from({ length: Math.ceil(longest / TURN_GRID_M) }, (_, i) => i * TURN_GRID_M), longest];
    if (!coarse(most[0]).some(back => coarse(most[1]).some(on => opens(back, on)))) return null;
    for (let sum = TURN_STEP_M; sum <= most[0] + most[1] + TURN_STEP_M - 1e-9; sum += TURN_STEP_M) {
      for (let back = 0; back <= Math.min(sum, most[0] + TURN_STEP_M - 1e-9); back += TURN_STEP_M) {
        const cut = [Math.min(back, most[0]), Math.min(sum - back, most[1])];
        if (opens(...cut)) return cut;
      }
    }
    return null;
  };
  const isTight = pair => !rings.has(pair.node) && tight(byId.get(pair.from).centerline_m, byId.get(pair.to).centerline_m);
  for (let round = 0, moved = true; moved && round < 4; round++) {
    moved = false;
    for (const pair of turns) {
      if (uTurns(pair) || !isTight(pair)) continue;
      const found = least(pair, [approachRoom(pair.from), room(pair.to)]);
      if (!found) continue;
      [[pair.from, cutEnd, found[0]], [pair.to, cutStart, found[1]]].forEach(([id, cut, metres]) => {
        if (metres > 0) for (const lane of groupOf(id)) for (const side of ["centerline_m", ...BOUNDARIES]) if (lane[side]) lane[side] = cut(lane[side], metres);
      });
      moved = true;
    }
  }
  return () => {
    const tightStill = turns.filter(pair => tight(byId.get(pair.from).centerline_m, byId.get(pair.to).centerline_m));
    if (!tightStill.length) return;
    const why = pair => uTurns(pair) ? "u_turn" : rings.has(pair.node) ? "roundabout"
      : approachRoom(pair.from) < room(pair.from) && least(pair, [room(pair.from), room(pair.to)]) ? "stop_line"
      : room(pair.from) < TURN_STEP_M && room(pair.to) < TURN_STEP_M ? "short_lanes" : "no_room";
    diagnose("approximation", "junction_turn_below_design_vehicle", { minimum_m: DESIGN_MINIMUM_M,
      movement_ids: tightStill.map(pair => `join:${pair.from}>${pair.to}`), reasons: tightStill.map(why) });
  };
}

// lanes: the imported lanes, cut in place. pairs: [{ node, from, to }] of lane ids, one per junction movement. headingOf(line, atEnd).
function clearStopPositions(lanes, pairs, { connector, swept }, left, diagnose, car) {
  const byId = new Map(lanes.map(lane => [lane.id, lane]));
  const approach = id => `${byId.get(id).source_segment_id}:${byId.get(id).source_direction}`;
  const original = new Map(lanes.map(lane => [lane.id, lane.centerline_m]));
  const into = Map.groupBy(pairs, pair => pair.to), from = Map.groupBy(pairs, pair => pair.from), at = Map.groupBy(pairs, pair => pair.node);
  const approaches = Map.groupBy([...new Set(pairs.map(pair => pair.from))], approach);
  const cuts = new Map(), spare = new Map(lanes.map(lane => [lane.id, left(lane)]));
  const pathOf = pair => connector(byId.get(pair.from).centerline_m, byId.get(pair.to).centerline_m);
  // Poses of a car from its front at the lane end until its tail has left the connector, and a length more.
  const sweptBy = pair => swept(byId.get(pair.from).centerline_m, byId.get(pair.to).centerline_m, car.length, car);
  // A car standing `cut` short of the lane's original end, after each way of having got there (a short lane leaves it on a connector).
  const standing = (id, cut) => {
    const lane = cutEnd(original.get(id), cut);
    const ways = (into.get(id) ?? []).map(pair => [byId.get(pair.from).centerline_m, pathOf(pair), lane]);
    return (ways.length ? ways : [[lane]]).map(way => { const pose = posed(...way); return pose(pose.vertices.at(-1) - car.length / 2); });
  };
  const edges = riderEdges(lanes), rides = new WeakMap(); // a sweep -> the rider's along it
  const riderOf = pair => { const sweep = sweptBy(pair); return rides.get(sweep) ?? rides.set(sweep, ridden(sweep, edges.get(pair.from), car)).get(sweep); };
  let unclear = [], unridden = [];
  for (let round = 0, moved = true; moved && round < 10; round++) { // cuts only grow; the cap ends a pair that chases itself
    moved = false;
    unclear = [];
    unridden = [];
    const meets = (boxes, others, spare = 0) => others.some(pair => boxes.some(stand => hits(stand, sweptBy(pair), spare, car)));
    const met = (boxes, others, spare = 0) => others.some(pair => edges.get(pair.from) > 0 && boxes.some(stand => hits(stand, riderOf(pair), spare, car)));
    for (const [key, ids] of approaches) {
      const have = cuts.get(key) ?? 0;
      // left() is from where the line stands before this pass moves it: `original`.
      const room = Math.min(...ids.map(id => Math.min(cutRoom(original.get(id), !into.has(id)), spare.get(id))));
      let want = have;
      for (const id of ids) {
        // The junction at the lane end, and the one after it: a short piece does not keep that one's turns away. The cars on the next road
        // are ahead in this one's queue only where the lane leads nowhere else; where it forks, one of them turns past a car waiting to go
        // the other way (two junctions 7 m apart at 60 degrees).
        const mine = from.get(id), node = mine[0].node;
        const exits = new Set(mine.map(pair => approach(pair.to))), own = new Set([key, ...exits.size > 1 ? [] : exits]);
        const nodes = new Set([node, ...mine.flatMap(pair => from.get(pair.to)?.[0].node ?? [])]);
        const others = [...nodes].flatMap(next => at.get(next)).filter(pair => !own.has(approach(pair.from)));
        if (!meets(standing(id, have), others, STAND_CLEAR_M) && !met(standing(id, have), others, RIDER_ROOM_M)) continue;
        // Behind it the car must not be put into the junction the lane comes from either: then it has nowhere to stand.
        const start = byId.get(id).source_start_node, feeding = new Set((into.get(id) ?? []).map(pair => approach(pair.from)));
        const behind = (at.get(start) ?? []).filter(pair => start !== node && pair.to !== id && !feeding.has(approach(pair.from)));
        // With room to spare where the lane allows it cheaply, else at least not touched: a turn that runs beside the lane would take
        // the line metres back for those centimetres.
        const clearAt = spare => {
          let cut = have;
          do cut = Math.round((cut + CUT_STEP_M) * 10) / 10;
          while (cut <= room && meets(standing(id, cut), others, spare));
          return cut <= room && !meets(standing(id, cut), behind) ? cut : undefined;
        };
        const near = meets(standing(id, have), others, STAND_CLEAR_M); // else only a rider brought us here
        const least = meets(standing(id, have), others) ? clearAt(0) : have, spared = near ? clearAt(STAND_CLEAR_M) : have;
        let cut = spared !== undefined && spared - least <= STAND_CLEAR_COST_M + 1e-9 ? spared : least;
        if (cut !== undefined && met(standing(id, cut), others, RIDER_ROOM_M)) {
          // Farther back until the riders pass too. Where the lane has not that much to give, the cars' cut stands and is listed.
          let back = cut;
          do back = Math.round((back + CUT_STEP_M) * 10) / 10;
          while (back <= room && (met(standing(id, back), others, RIDER_ROOM_M) || meets(standing(id, back), others)));
          if (back <= room && !meets(standing(id, back), behind)) cut = back;
          else unridden.push(id);
        }
        if (cut === undefined) unclear.push(id);
        else want = Math.max(want, cut);
      }
      if (want > have) {
        cuts.set(key, want);
        for (const id of ids) byId.get(id).centerline_m = cutEnd(original.get(id), want);
        moved = true;
      }
    }
  }
  if (unclear.length) diagnose("approximation", "stop_position_not_clear", { lane_ids: unclear });
  if (unridden.length) diagnose("approximation", "stop_position_not_clear_of_riders", { lane_ids: unridden });
  for (const [key, cut] of cuts) for (const id of approaches.get(key)) for (const side of BOUNDARIES) {
    const lane = byId.get(id);
    if (lane[side]) lane[side] = cutEnd(lane[side], cut);
  }
}

// Both passes over the lane ends, then the report on the turns. The Studio imports the same snapshot again for every change of a
// preview setting, so the last result is kept (the passes are most of the cost of a large import).
let last;
// `car`: the largest car of the package's closed_loop.vehicle_variants (vehicle-variants.mjs largestOfClass), for where a car may wait;
// no smaller than CAR. The turns are still built for CAR.
export function moveLaneEnds(lanes, pairs, headingOf, diagnose, { ruled = new Set(), limits = new Map(), junctions = new Map(), car } = {}) {
  const standing = car ? { length: Math.max(CAR.length, car.length), width: Math.max(CAR.width, car.width) } : CAR;
  const lines = ["centerline_m", ...BOUNDARIES];
  const ids = new Map(lanes.map(lane => [lane.id, lane]));
  const ends = new Map(lanes.map(lane => [lane.id, lane.centerline_m.at(-1)]));
  // How much farther back the end of a lane with a limit may still go.
  const left = lane => limits.has(lane.id) ? Math.max(0, limits.get(lane.id) - Math.hypot(lane.centerline_m.at(-1)[0] - ends.get(lane.id)[0], lane.centerline_m.at(-1)[1] - ends.get(lane.id)[1])) : Infinity;
  const at = Map.groupBy(pairs.filter(pair => junctions.has(pair.node)), pair => pair.node);
  // The junction a connector crosses: the one with a node nearest its middle.
  const fitsAt = (a, b) => {
    const x = (a.at(-1)[0] + b[0][0]) / 2, y = (a.at(-1)[1] + b[0][1]) / 2;
    let node, best = Infinity;
    for (const id of at.keys()) for (const p of junctions.get(id).at) {
      const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
      if (d < best) [node, best] = [id, d];
    }
    if (node === undefined) return undefined;
    let fits;
    const froms = [...new Set(at.get(node).map(pair => pair.from))];
    // The approach the path starts from: its lanes are not opposing ones.
    const own = froms.filter(id => Math.hypot(ids.get(id).centerline_m.at(-1)[0] - a.at(-1)[0], ids.get(id).centerline_m.at(-1)[1] - a.at(-1)[1]) < 1)
      .map(id => `${ids.get(id).source_segment_id}:${ids.get(id).source_direction}`);
    return points => (fits ??= carriageway(junctions.get(node).roads, froms.flatMap(id => {
      const line = ids.get(id).centerline_m, [p, q] = line.slice(-2), long = Math.hypot(q[0] - p[0], q[1] - p[1]), c = (q[0] - p[0]) / long, s = (q[1] - p[1]) / long;
      return own.includes(`${ids.get(id).source_segment_id}:${ids.get(id).source_direction}`) ? [] : [{ x: q[0] - c * CAR.length / 2, y: q[1] - s * CAR.length / 2, c, s }];
    })))(points);
  };
  const plain = laneEndGeometry(headingOf), geometry = junctions.size ? laneEndGeometry(headingOf, fitsAt) : plain;
  const key = createHash("sha256").update(JSON.stringify([standing, pairs, [...ruled], [...limits], [...junctions], lanes.map(lane => [lane.id, lane.width_m, lane.allowed_types, ...lines.map(side => lane[side])])])).digest("hex");
  if (last?.key !== key) {
    const found = [], keep = (...row) => found.push(row);
    passLaneEnds({ lanes, pairs, headingOf, options: { ruled, limits, junctions, standing }, geometry, keep, minimum_m: DESIGN_MINIMUM_M }, (tell = keep) => {
      openBrokenTurns(lanes, pairs, headingOf, left);
      const reportFolded = openFoldedTurns(lanes, pairs, headingOf, plain, left, tell);
      // Moving the lane ends back first: the arcs, which swing out, are for what that leaves tight.
      widenTurns(lanes, pairs, plain, ruled, left, tell);
      const reportTight = widenTurns(lanes, pairs, geometry, ruled, left, tell);
      clearStopPositions(lanes, pairs, geometry, left, tell, standing);
      reportTight();
      reportFolded();
    });
    last = { key, found: structuredClone(found), lanes: new Map(lanes.map(lane =>
      [lane.id, structuredClone(Object.fromEntries(lines.filter(side => lane[side]).map(side => [side, lane[side]])))])) };
  } else for (const lane of lanes) Object.assign(lane, structuredClone(last.lanes.get(lane.id)));
  for (const row of structuredClone(last.found)) diagnose(...row);
  return geometry;
}
