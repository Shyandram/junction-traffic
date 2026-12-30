// The lines of a road past the mouth of another. An imported lane stops at every junction node and is crossed by movements, so its
// lines stop there too. Where the road has the way they are painted on along the connector:
//   TW 道路交通標誌標線號誌設置規則: the double centre line (§165) stops at a junction, the edge line and the 快慢車道分隔線 may (§183,
//   §183-1); §181 and §182 say nothing of junctions, so dashed centre and lane lines carry on [假設].
//   GB Traffic Signs Manual ch. 5 2.5.8: no edge line across the mouth of a side road.
//   US MUTCD 2009 §3B.06, §3B.08: no edge line through an intersection (dotted extensions are optional).
// So: a solid line is carried only where no turning path crosses it, a dashed one always, and nothing at a signal, at a stop line of
// the road's own, or where the map does not say which road has the way.
import { LINE_LANES, MARKING_SPEC } from "./road-markings.js";
import { densify, offsetPolyline } from "./geometry.js";
import { outsideBlanks } from "./junction-paint.js";

const STRAIGHT = Math.cos(25 * Math.PI / 180);   // [假設] a connector turning less than this goes straight on
const MAX_GAP_M = 60, END_M = 0.6;              // the longest mouth; how near a planned line's end is to a lane edge's end
const CLASS = { motorway: 7, trunk: 6, primary: 5, secondary: 4, tertiary: 3, unclassified: 2, residential: 2, living_street: 1, service: 0 };
const classOf = lane => CLASS[lane.source_highway?.replace(/_link$/, "")] ?? null;

const heading = (lane, atEnd) => {
  const c = lane.centerline_m, [a, b] = atEnd ? [c.at(-2), c.at(-1)] : [c[0], c[1]], n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / n, (b[1] - a[1]) / n];
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const carriage = lane => `${lane.source_way_id}|${lane.source_direction}`;

// Whether segments ab and cd cross (ends included).
function meet(a, b, c, d) {
  const turn = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0 &&
    Math.min(a[0], b[0]) <= Math.max(c[0], d[0]) && Math.min(c[0], d[0]) <= Math.max(a[0], b[0]) &&
    Math.min(a[1], b[1]) <= Math.max(c[1], d[1]) && Math.min(c[1], d[1]) <= Math.max(a[1], b[1]);
}
const cross = (one, two) => one.slice(1).some((q, i) => two.slice(1).some((s, j) => meet(one[i], q, two[j], s)));

// Every straight-on connector with a gap: [{ node, movement, from, to, kind, turns, open }]. kind: "a" no other road reaches this
// carriageway; "b" one does and gives way; "c" signalled, or this road stops or gives way; "unclear" the map does not say.
// turns: the other movements at the node, whose paths break solid lines. open: the sides ("left", "right") a side road comes in on,
// where the edge line stops.
export function junctionMouths(map, geometries, interior = new Set()) {
  const lanes = new Map((map.lanes ?? []).filter(lane => lane.centerline_m?.length >= 2 && geometries.has(lane.id)).map(lane => [lane.id, lane]));
  const movements = (map.movements ?? []).filter(m => lanes.has(m.incoming_lane_id) && lanes.has(m.outgoing_lane_id) && m.path_m?.length >= 2);
  const nodes = Map.groupBy(movements, m => m.source_node_id ?? lanes.get(m.incoming_lane_id).source_end_node);
  const signals = new Set((map.signal_groups ?? []).map(group => group.source_node_id));
  const stopped = new Set((map.stop_lines ?? []).map(stop => stop.lane_id));
  const unsignalised = new Map((map.unsignalized_junctions ?? []).map(item => [item.source_node_id, item]));
  const out = [];
  for (const [node, list] of nodes) {
    const straight = list.filter(m => {
      const a = lanes.get(m.incoming_lane_id), b = lanes.get(m.outgoing_lane_id), [from, to] = [a.centerline_m.at(-1), b.centerline_m[0]];
      const gap = Math.hypot(to[0] - from[0], to[1] - from[1]);
      return node !== undefined && gap > 0.5 && gap < MAX_GAP_M && dot(heading(a, true), heading(b, false)) > STRAIGHT;
    });
    for (const movement of straight) {
      const a = lanes.get(movement.incoming_lane_id), b = lanes.get(movement.outgoing_lane_id), axis = heading(a, true);
      const along = v => Math.abs(dot(v, axis)) > STRAIGHT;
      const turns = list.filter(m => !along(heading(lanes.get(m.incoming_lane_id), true)) || !along(heading(lanes.get(m.outgoing_lane_id), false)));
      // Which side of this carriageway each side road that uses it lies on, told from the side lane's far end: a side road's own
      // stub may already reach inside the edge line, so that no turning path crosses it.
      const open = new Set();
      for (const turn of turns) {
        const ids = [turn.incoming_lane_id, turn.outgoing_lane_id];
        if (!ids.some(id => [carriage(a), carriage(b)].includes(carriage(lanes.get(id))))) continue;
        for (const [id, atEnd] of [[ids[0], false], [ids[1], true]]) {
          const side = lanes.get(id);
          if (along(heading(side, !atEnd))) continue;
          const far = atEnd ? side.centerline_m.at(-1) : side.centerline_m[0], from = a.centerline_m.at(-1);
          open.add(axis[0] * (far[1] - from[1]) - axis[1] * (far[0] - from[0]) > 0 ? "left" : "right");
        }
      }
      const add = kind => out.push({ node, movement: movement.id, from: a.id, to: b.id, kind, open: [...open], turns: list.filter(m => m !== movement) });
      const mine = list.map(m => lanes.get(m.incoming_lane_id)).filter(lane => dot(heading(lane, true), axis) > STRAIGHT);
      if (signals.has(node) || interior.has(a.id) || interior.has(b.id) || mine.some(lane => stopped.has(lane.id))) { add("c"); continue; }
      const own = straight.filter(m => carriage(lanes.get(m.incoming_lane_id)) === carriage(a));
      const reaches = turns.some(m => [m.incoming_lane_id, m.outgoing_lane_id].some(id => [carriage(a), carriage(b)].includes(carriage(lanes.get(id))))
        || own.some(o => cross(m.path_m, o.path_m)));
      if (!reaches) { add("a"); continue; }
      // The side roads' approaches: lanes coming in across this road's line.
      const sides = list.map(m => lanes.get(m.incoming_lane_id)).filter(lane => !along(heading(lane, true)));
      const ranks = unsignalised.get(node)?.approaches ?? [];
      const rank = id => ranks.find(item => item.lane_ids.includes(id))?.road_rank;
      const my = rank(a.id), theirs = sides.map(lane => rank(lane.id));
      if (my !== undefined && theirs.every(value => value !== undefined) && theirs.length) {
        add(theirs.every(value => value < my) ? "b" : theirs.some(value => value > my) ? "c" : "unclear");
        continue;
      }
      // No ranks: the side road stops, or is of a lower class in the map; else, where nothing comes out of it, the way is this road's.
      const others = turns.flatMap(m => [m.incoming_lane_id, m.outgoing_lane_id]).map(id => lanes.get(id)).filter(lane => !along(heading(lane, false)) || !along(heading(lane, true)));
      const lower = lane => stopped.has(lane.id) || classOf(lane) !== null && classOf(a) !== null && classOf(lane) < classOf(a);
      add(others.length && others.every(lower) ? "b" : "unclear");
    }
  }
  return out;
}

// The connector's line `from` metres to the left of its path at the start and `to` metres at the end.
function beside(path, from, to) {
  const points = densify(path, 2), lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  const { left } = offsetPolyline(points, 1, -1), total = lengths.at(-1) || 1;
  return points.map((p, i) => {
    const d = from + (to - from) * lengths[i] / total;
    return p.map((v, k) => k < 2 ? v + (left[i][k] - v) * d : v);
  });
}

// A line that may carry on as another: the same, or both between lanes or in the middle and of one colour.
const alike = (one, two) => one === two || one !== "edge" && two !== "edge" && MARKING_SPEC[one].color === MARKING_SPEC[two].color;

// lines: planLaneMarkings'. Where a line ends at the edge of a lane and one of the same style begins at the edge of the lane straight
// on, the two become one through the connector. Joined lines have their offset in their points.
export function carryThrough(lines, map, geometries, mouths) {
  const movements = new Map((map.movements ?? []).map(m => [m.id, m]));
  const classes = new Map((map.lanes ?? []).map(lane => [lane.id, lane.road_class]));
  const placed = lines.map(line => ({ ...line, points: line.offset ? offsetPolyline(line.points, line.offset, line.offset).left : line.points, source: line }));
  const live = new Set(placed);
  // How far left of the lane edge's end a line's end is, seen along the lane.
  const lateral = (p, q, h) => (p[1] - q[1]) * h[0] - (p[0] - q[0]) * h[1];
  const ends = (q, h) => [...live].flatMap(line => [0, 1].flatMap(end => {
    const p = end ? line.points.at(-1) : line.points[0];
    return Math.hypot(p[0] - q[0], p[1] - q[1]) < END_M && Math.abs((p[2] ?? 0) - (q[2] ?? 0)) < 1 ? [{ line, end, lat: lateral(p, q, h) }] : [];
  }));
  const tangent = c => { const [a, b] = c, n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / n, (b[1] - a[1]) / n]; };
  for (const mouth of mouths) {
    if (mouth.kind !== "a" && mouth.kind !== "b") continue;
    const path = movements.get(mouth.movement).path_m;
    const a = geometries.get(mouth.from), b = geometries.get(mouth.to);
    // A deck's paint is drawn with its deck.
    if ([mouth.from, mouth.to].some(id => ["bridge", "tunnel"].includes(classes.get(id)))) continue;
    const ha = tangent(a.center.slice(-2)), hb = tangent(b.center.slice(0, 2));
    for (const side of ["left", "right"]) {
      const qa = a[side].at(-1), qb = b[side][0];
      const onto = ends(qb, hb);
      for (const start of ends(qa, ha)) {
        if (!live.has(start.line)) continue;
        // The same line on the far side; else one of the same colour there, between the same lanes (a line turns solid before a stop).
        const near = onto.filter(o => live.has(o.line) && o.line !== start.line && alike(o.line.style, start.line.style) && Math.abs(o.lat - start.lat) < 0.3)
          .sort((x, y) => (y.line.style === start.line.style) - (x.line.style === start.line.style) || Math.abs(x.lat - start.lat) - Math.abs(y.lat - start.lat));
        const match = near[0];
        if (!match) continue;
        const same = match.line.style === start.line.style;
        // Of two kinds, the dashed one runs on up to the other.
        const [run, other] = same || MARKING_SPEC[start.line.style].dash || !MARKING_SPEC[match.line.style].dash ? [start, match] : [match, start];
        const half = a.width / 2 * (side === "left" ? 1 : -1), far = b.width / 2 * (side === "left" ? 1 : -1);
        const bridge = beside(path, half + start.lat, far + match.lat);
        // Past a side road (b): no edge line on its side (§183, TSM 2.5.8, MUTCD §3B.06) and no double centre line (§165).
        const style = run.line.style;
        if (mouth.kind === "b" && (style === "centre_double" || style === "edge" && mouth.open.includes(side))) continue;
        if (!MARKING_SPEC[style].dash && mouth.turns.some(turn => cross(turn.path_m, bridge))) continue;
        const across = run === start ? bridge : bridge.toReversed();
        const head = run.end ? run.line.points : run.line.points.toReversed();
        const tail = !same ? [other.end ? other.line.points.at(-1) : other.line.points[0]] : other.end ? other.line.points.toReversed() : other.line.points;
        const joined = { ...run.line, offset: 0, source: null, points: [...head, ...across.slice(1, -1), ...tail],
          [LINE_LANES]: [...new Set([...run.line[LINE_LANES], ...other.line[LINE_LANES]])] };
        live.delete(run.line); live.add(joined);
        if (same) live.delete(other.line);
      }
    }
  }
  // What was not joined stays as planned.
  return [...live].map(line => line.source ?? line);
}

// The planned lines as they are to be painted: first without what is blanked on their own lanes (junction-paint.js outsideBlanks,
// which reads a point beyond a lane's end as standing at it), then carried past the mouths.
export function linesPast(lines, blanks, map, geometries, mouths) {
  const pieces = lines.flatMap(line => outsideBlanks(line.points, line[LINE_LANES], blanks, geometries).map(points => ({ ...line, points })));
  return carryThrough(pieces, map, geometries, mouths);
}
