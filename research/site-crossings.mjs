// Where a lane ends before a mapped crossing (docs/superpowers/specs/2026-12-24-crossing-stop-lines-design.md). One rule with
// pedestrians on or off: the crossing is where cars stop, so the importer always reads the crossings.
import { inSiteExtent, offsetSiteRoad, roadLength, trimRoad } from "./site-geometry.mjs";
import { CAR, cutEnd, laneLength } from "./site-stop-clearance.mjs";
import { COUNTRIES, countryData } from "../studio/js/countries/index.js";

// Half the length of a painted crossing along the road, as Studio draws it (junction-paint.js ZEBRA_LENGTH_M,
// street-markings.js US_HALF_M and GB_HALF_M).
export const CROSSING_HALF_M = Object.fromEntries(COUNTRIES.map(c => [c.code, c.crossing.half_m]));
const LINE_HALF_M = 0.2;   // a lane end is the middle of its 0.4 m stop line
// Clear road between the stop line and the crossing, metres: [never less than, where the line is moved to] (countries/).
//   TW 道路交通標誌標線號誌設置規則 (K0040014) §170: 2 to 3 m, where site conditions require it not less than 1 m.
//   US MUTCD 11th ed. 3B.19 ¶13: stop and yield lines at least 4 ft before the nearest crosswalk line at controlled intersections.
//   GB signals: Traffic Signs Manual ch.6 11.4.1 recommends 3 m from the stop line to the studs; 18.1.5 (diagram 1001.3) 1.7 m minimum.
//   GB stop and give-way lines stay at the mouth of the major road, never set back for a crossing (ch.3 2.3.1, 3.2.2): no entry.
//   else as Taiwan [assumed].

const BEYOND_EXIT_M = 3.2; // ASSUMED: a lane leaving a junction starts this far past the middle of its crossing
export const CROSSING_REACH_M = 25; // a crossing further from a lane end is a mid-block one with a stop of its own
const RING_CLEAR = 25;       // no crossing moves a lane end this close, along the roads, to a roundabout
export const ENTRY_LANE_M = 6; // no lane nothing leads into is cut shorter: vehicles start on it
const SHORT_LANE_M = 1;      // ASSUMED: what is left of any other lane
const ACROSS_SIN = 0.5;      // ASSUMED: a line at less than 30 degrees to the lane runs along it, not across
const BOUNDARIES = ["left_boundary_m", "right_boundary_m"];

export const stopClear = country => {
  const { half_m: half, stopGap_m: [min, normal] } = countryData(country).crossing;
  return { min: half + LINE_HALF_M + min, normal: half + LINE_HALF_M + normal };
};

const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
// [min x, min y, max x, max y] of a line, a metre wider all round: what lies outside is nowhere near it.
const boxes = new WeakMap();
const boxOf = line => boxes.get(line) ?? boxes.set(line, line.reduce(([x0, y0, x1, y1], [x, y]) =>
  [Math.min(x0, x - 1), Math.min(y0, y - 1), Math.max(x1, x + 1), Math.max(y1, y + 1)], [Infinity, Infinity, -Infinity, -Infinity])).get(line);

// Stations along `line` where it meets the polyline `across` at a real angle, or, at a shallower one, where `across` still
// goes from one kerb to the other of the road: kerbs [right, left], offsets from the line (left positive).
export function crossingStations(line, across, kerbs) {
  const found = [], [left, low, right, high] = boxOf(across);
  const through = (a, ux, uy, length) => {
    const sides = across.map(p => (ux * (p[1] - a[1]) - uy * (p[0] - a[0])) / length);
    return Math.min(...sides) <= kerbs[0] && Math.max(...sides) >= kerbs[1];
  };
  let at = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], ux = b[0] - a[0], uy = b[1] - a[1], length = Math.hypot(ux, uy);
    const apart = a[0] < left && b[0] < left || a[0] > right && b[0] > right || a[1] < low && b[1] < low || a[1] > high && b[1] > high;
    if (!apart) for (let j = 1; j < across.length; j++) {
      const c = across[j - 1], vx = across[j][0] - c[0], vy = across[j][1] - c[1], k = ux * vy - uy * vx;
      if (!k || Math.abs(k) <= ACROSS_SIN * length * Math.hypot(vx, vy) && !(kerbs && through(a, ux, uy, length))) continue;
      const t = ((c[0] - a[0]) * vy - (c[1] - a[1]) * vx) / k, s = ((c[0] - a[0]) * uy - (c[1] - a[1]) * ux) / k;
      if (t >= 0 && t <= 1 && s >= 0 && s <= 1) found.push(at + t * length);
    }
    at += length;
  }
  return found;
}

// The kerbs of the road a lane belongs to, [right, left] as offsets from its own line: the outer edges of the piece's lanes.
export function roadKerbs(lane, piece) {
  const line = lane.centerline_m, offsets = piece.flatMap(other => {
    const points = other.centerline_m, [a, b] = [points[(points.length - 1) >> 1], points[points.length >> 1]], p = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    let best = null;
    for (let i = 1; i < line.length; i++) {
      const c = line[i - 1], ux = line[i][0] - c[0], uy = line[i][1] - c[1], long = Math.hypot(ux, uy) || 1;
      const t = Math.max(0, Math.min(1, ((p[0] - c[0]) * ux + (p[1] - c[1]) * uy) / (long * long)));
      const away = Math.hypot(p[0] - c[0] - ux * t, p[1] - c[1] - uy * t);
      if (!best || away < best.away) best = { away, side: Math.sign(ux * (p[1] - c[1]) - uy * (p[0] - c[0])) };
    }
    return [best.side * best.away - other.width_m / 2, best.side * best.away + other.width_m / 2];
  });
  return [Math.min(...offsets), Math.max(...offsets)];
}

// "signals", "marked", or null for a crossing whose priority the core has no agreed rule for.
export function crossingKind(...tagSets) {
  const tags = tagSets.filter(Boolean);
  if (tags.some(t => t.crossing === "traffic_signals" || t["crossing:signals"] === "yes")) return "signals";
  if (!tags.some(t => ["zebra", "marked", "uncontrolled"].includes(t.crossing) || t["crossing:markings"] && t["crossing:markings"] !== "no")) return null;
  // "marked" says only that it is painted: with a signal on the road node it crosses, it is that signal's crossing.
  return tags.some(t => t.highway === "traffic_signals") && !tags.some(t => t.crossing === "uncontrolled") ? "signals" : "marked";
}

// Whether there is anything to stop before: a signal, or paint (the map says nothing: painted, as Studio draws it).
const stopsBefore = (kind, tags) => kind === "signals" || tags.crossing !== "unmarked" && !["no", "surface"].includes(tags["crossing:markings"]);

// The mapped crossings of the selection. walk: the parsed snapshot that has the footways (the road snapshot itself, or a second
// one beside it); nodes, ways: the road snapshot. ringed: those on the way into a roundabout, which move no lane end.
export function mappedCrossings({ walk, nodes, roads, project, bound }) {
  const walkNodes = new Map(), walkWays = [];
  for (const element of walk.elements) {
    if (element.type === "node") { if (!walkNodes.has(element.id) || element.tags) walkNodes.set(element.id, element); }
    else if (element.type === "way" && Array.isArray(element.nodes)) walkWays.push(element);
  }
  walkWays.sort((a, b) => a.id - b.id);
  const at = id => project(nodes.get(id) ?? walkNodes.get(id)).slice(0, 2);
  const known = id => nodes.has(id) || walkNodes.has(id);
  const roadsAt = new Map();
  for (const road of roads) for (const id of new Set(road.way.nodes)) roadsAt.set(id, [...roadsAt.get(id) ?? [], road]);
  const tagsOf = id => ({ ...walkNodes.get(id)?.tags, ...nodes.get(id)?.tags });

  const mapped = [], claimed = new Set();
  for (const way of walkWays) {
    const tags = way.tags ?? {};
    if (tags.highway !== "footway" && tags.highway !== "path" && tags.highway !== "cycleway" || tags.footway !== "crossing" && tags.cycleway !== "crossing") continue;
    if (tags.foot === "no") continue; // a crossing for cycles only
    if (!way.nodes.every(known) || tags.layer && tags.layer !== "0") continue;
    const line = way.nodes.map(at);
    if (!line.some(p => inSiteExtent(p, bound))) continue;
    const shared = way.nodes.filter(id => roadsAt.has(id));
    for (const id of shared) claimed.add(id);
    const kind = crossingKind(tags, ...shared.map(tagsOf));
    mapped.push({ id: way.id, way, line, nodeIds: way.nodes, shared, kind, stops: stopsBefore(kind, tags) });
  }
  // A crossing mapped as a node on the road only: a straight walk across the road there.
  for (const [id, own] of roadsAt) {
    if (claimed.has(id) || tagsOf(id).highway !== "crossing" || own.length !== 1) continue;
    const [{ way }] = own, i = way.nodes.indexOf(id), here = at(id);
    if (!inSiteExtent(here, bound)) continue;
    const before = at(way.nodes[Math.max(0, i - 1)]), after = at(way.nodes[Math.min(way.nodes.length - 1, i + 1)]);
    const length = dist(before, after);
    if (!length) continue;
    const nx = -(after[1] - before[1]) / length, ny = (after[0] - before[0]) / length;
    const across = reach => [[here[0] - nx * reach, here[1] - ny * reach], [here[0] + nx * reach, here[1] + ny * reach]];
    const kind = crossingKind(tagsOf(id));
    // `line` is extended to the kerbs by the walkers' leg search; for lane ends it is as wide as any road, of its own way only.
    mapped.push({ id, line: across(2), wide: across(20), wayId: way.id, nodeIds: null, shared: [id], kind, stops: stopsBefore(kind, tagsOf(id)) });
  }

  const fromRing = new Map(roads.filter(road => ["roundabout", "circular"].includes(road.way.tags?.junction))
    .flatMap(road => road.way.nodes).map(id => [id, 0]));
  const open = [...fromRing.keys()];
  while (open.length) {
    const id = open.pop();
    for (const { way } of roadsAt.get(id)) way.nodes.forEach((next, i) => {
      if (way.nodes[i - 1] !== id && way.nodes[i + 1] !== id || !known(next)) return;
      const d = fromRing.get(id) + dist(at(id), at(next));
      if (d <= RING_CLEAR && d < (fromRing.get(next) ?? Infinity)) { fromRing.set(next, d); open.push(next); }
    });
  }
  // A crossing way that shares no node with the road counts as at the road node nearest to it.
  const nearest = ({ line }) => {
    const mid = [(line[0][0] + line.at(-1)[0]) / 2, (line[0][1] + line.at(-1)[1]) / 2];
    return [...roadsAt.keys()].filter(known).reduce((best, id) => dist(at(id), mid) < dist(at(best), mid) ? id : best);
  };
  const ringed = new Set(fromRing.size ? mapped.filter(crossing =>
    (crossing.shared.length ? crossing.shared : [nearest(crossing)]).some(id => fromRing.has(id))) : []);
  return { mapped, ringed, walkNodes, walkWays, at, known, roadsAt, tagsOf };
}

// Cuts lane ends back so that no lane runs onto or past a crossing at its end. All lanes of one direction of a road piece are
// cut alike, the end that stops cars before the start. rule(lane, "tail"|"head"): { min, normal }, the clearance from the
// middle of a crossing to that end (tail), or null to leave that end. An end further than `min` from the crossing stays.
// covers(lane, wayId): whether the lane runs over that way. short: filled with the ends that had less road than the cut takes,
// { segment, direction, end, by } (a tail only where a line is held): `by` metres more would leave a car's length.
export function cutCrossingEnds(lanes, crossings, rule, { covers = (lane, wayId) => wayId === lane.source_way_id, short = [], governed = new Set() } = {}) {
  const groups = Map.groupBy(lanes, lane => `${lane.source_segment_id}:${lane.source_direction}`);
  const starts = new Set(lanes.map(lane => lane.source_start_node)), entered = new Set(lanes.map(lane => lane.source_end_node));
  let moved = 0;
  const pieces = Map.groupBy(lanes, lane => lane.source_segment_id);
  for (const group of groups.values()) {
    let head = 0, tail = 0, least = 0, ruled = false; // least: what keeps the line the minimum clear; ruled: a crossing places the line
    for (const lane of group) {
      if (lane.road_class !== "road") continue;
      const line = lane.centerline_m, length = laneLength(line);
      const atTail = rule(lane, "tail"), atHead = rule(lane, "head");
      if (!atTail && !atHead) continue;
      // The lane's middle and both edges, run on past each end: a skewed crossing reaches one edge first, and one just off
      // an end still needs the clearance.
      const reach = 8, on = (p, q) => [p[0] + (p[0] - q[0]) / dist(p, q) * reach, p[1] + (p[1] - q[1]) / dist(p, q) * reach];
      const long = [on(line[0], line[1]), ...line, on(line.at(-1), line.at(-2))];
      const off = [0, -1, 1].map(side => side * (lane.width_m / 2 - 0.25));
      // An edge lies no further from the middle than twice its offset (offsetSiteRoad), so within the lane's width.
      const [x0, y0, x1, y1] = boxOf(long), by = Math.abs(lane.width_m), clear = ([a, b, c, d]) => a > x1 + by || c < x0 - by || b > y1 + by || d < y0 - by;
      let sides, right, left;
      for (const crossing of crossings) {
        if (crossing.wayId !== undefined && !covers(lane, crossing.wayId) || clear(boxOf(crossing.wide ?? crossing.line))) continue;
        sides ??= off.map(by => by ? offsetSiteRoad(long, by, { preserveVertices: true }) : long);
        if (right === undefined) [right, left] = roadKerbs(lane, pieces.get(lane.source_segment_id));
        const found = sides.flatMap((side, i) => crossingStations(side, crossing.wide ?? crossing.line, [right - off[i], left - off[i]])).map(s => s - reach);
        if (!found.length) continue;
        const first = Math.min(...found), last = Math.max(...found);
        // Its own end: the nearer one, and always the end it is within the clearance of (a lane a few metres long).
        const tailward = atTail && (!atHead || atHead.join && !atTail.path && length - first < CROSSING_REACH_M || length - first <= first || length - first < atTail.min);
        if (tailward) {
          if (length - first < CROSSING_REACH_M && first - length < atTail.min) {
            ruled = true;
            tail = Math.max(tail, length - first + atTail.normal);
            if (!atTail.path) least = Math.max(least, length - first + atTail.min);
          }
        } else if (atHead && last < CROSSING_REACH_M && last > -atHead.min) head = Math.max(head, last + atHead.min);
      }
    }
    if (ruled) for (const lane of group) governed.add(lane.id);
    if (!head && !tail) continue;
    // Where the network just ends (the selection's edge, a dead end) no junction path would take the crossing: not cut.
    if (!entered.has(group[0].source_start_node)) head = 0;
    if (!starts.has(group[0].source_end_node)) tail = least = 0;
    const keep = entered.has(group[0].source_start_node) ? SHORT_LANE_M : ENTRY_LANE_M;
    for (const lane of group) {
      const room = Math.max(0, laneLength(lane.centerline_m) - keep);
      const end = Math.min(tail, room), start = Math.min(head, room - end);
      for (const [at, needed, got] of [["tail", least, end], ["head", head, start]]) if (needed > got + 1e-6) {
        short.push({ segment: lane.source_segment_id, direction: lane.source_direction, end: at, by: head + tail + CAR.length - laneLength(lane.centerline_m) });
      }
      if (!(end > 0 || start > 0)) continue;
      moved++;
      for (const side of ["centerline_m", ...BOUNDARIES]) {
        if (!lane[side]) continue;
        lane[side] = cutEnd(cutEnd(lane[side], end).toReversed(), start).toReversed();
      }
    }
  }
  return moved;
}

// The rule of an imported place. control(lane): what holds the end node: "stop" (signal or stop sign), "priority" (any other
// junction) or null (no junction). walking: pedestrians are on, and every crossing by a lane end must lie on a junction path
// (the core stops a car for a walker only there), so an end the law leaves alone is cut there too.
// join(lane): its start node holds nothing and splits no road for walkers, so a crossing near it belongs to the junction ahead.
export function crossingRule(country, control, { walking = false, join = () => false } = {}) {
  const stop = stopClear(country), onPath = { min: BEYOND_EXIT_M, normal: BEYOND_EXIT_M, path: true }; // path: walkers only, no line
  return (lane, end) => {
    const held = control(lane, end);
    if (end === "head") return held || walking ? { ...onPath, join: !held && join(lane) } : null;
    if (held === "stop" || held === "priority" && countryData(country).crossing.stopAtGiveWay) return stop;
    return walking ? onPath : null;
  };
}

// A road split into pieces (an OSM way changes where a tag does) can leave one whose lanes are shorter than a car
// (isShort), a crumb between two joints. Such a piece joins the longer neighbour where nothing separates them: two pieces only meet there, free(node) says
// nothing is held, tagged or walked there, and the road goes on the same: lanes each way, vehicles, class, speed and level.
// held(piece): something keeps a reference to it (a merged junction to its arms): that one is kept and takes in the other,
// and two held pieces stay apart. replaced(gone, kept, node, far) tells the holder. -> whether any was joined; the caller then
// lays the lanes again and asks once more.
export function joinShortPieces(segments, isShort, free, held = () => false, replaced = () => {}) {
  const before = segments.length;
  const arms = new Map(), at = (id, piece) => arms.set(id, [...arms.get(id) ?? [], piece]);
  for (const piece of segments) { at(piece.first, piece); at(piece.last, piece); }
  const drive = road => JSON.stringify([road.roadClass, road.layer, road.allowed?.forward, road.allowed?.backward, road.tags?.highway, road.tags?.junction, road.speed_mps]);
  const counts = (road, flipped) => String(flipped ? [road.backward, road.forward] : [road.forward, road.backward]);
  for (let joined = true; joined;) {
    joined = false;
    for (const short of segments.filter(isShort)) {
      const found = [short.first, short.last].flatMap(node => {
        const others = arms.get(node)?.filter(piece => piece !== short) ?? [];
        if (arms.get(node)?.length !== 2 || others.length !== 1 || !free(node)) return [];
        const [other] = others, flipped = (other.first === node) === (short.first === node);
        const plain = piece => !piece.profile && !piece.road.crossSection;
        return !(held(short) && held(other)) && plain(short) && plain(other) && other.first !== other.last && drive(other.road) === drive(short.road)
          && counts(other.road, false) === counts(short.road, flipped) ? [{ node, other }] : [];
      });
      if (!found.length) continue;
      const { node, other } = found.reduce((a, b) => roadLength(a.other.points) >= roadLength(b.other.points) ? a : b);
      const [kept, gone] = held(short) ? [short, other] : [other, short];
      const far = gone.first === node ? gone.last : gone.first;
      if (far === (kept.first === node ? kept.last : kept.first)) continue;   // that would close a ring
      const tail = gone.first === node ? gone.points : gone.points.toReversed();   // from the node outwards
      if (kept.last === node) { kept.points = [...kept.points, ...tail.slice(1)]; kept.last = far; }
      else { kept.points = [...tail.toReversed(), ...kept.points.slice(1)]; kept.first = far; }
      kept.covers = new Set([...kept.covers ?? [kept.road.way.id], ...gone.covers ?? [gone.road.way.id]]);
      segments.splice(segments.indexOf(gone), 1);
      arms.delete(node);
      arms.set(far, arms.get(far).map(piece => piece === gone ? kept : piece));
      replaced(gone, kept, node, far);
      joined = true;
      break;
    }
  }
  return segments.length < before;
}

// A road cut so short that its line has nowhere to go: where it meets the next piece is moved along the road, past the node
// (the node keeps its roads; only where the pieces end changes). piece: the short one; node: its end to move; by: metres.
// The pieces behind the node, as many as it takes, give up those metres between them, each in proportion to its length.
// passable(node): nothing is held, tagged or walked there. Returns false, changing nothing, where they cannot give the length
// and leave a car's length. piece.covers: the ways whose road it took.
export function slideCut(arms, piece, node, by, passable) {
  // The same travel directions. How many lanes may differ: the layout of the short piece then runs those metres further.
  const directions = (segment, flipped) => { const open = [segment.road.forward > 0, segment.road.backward > 0]; return String(flipped ? open.reverse() : open); };
  // Pieces outwards from the node, each with whether it is stored pointing away from the short one.
  const chain = [], want = directions(piece, piece.last === node);
  let at = node, from = piece, total = 0;
  while (total < by + CAR.length) {
    const next = arms.get(at)?.find(segment => segment !== from);
    if (!passable(at) || arms.get(at)?.length !== 2 || !next || next === piece || chain.length > 5) return false; // ASSUMED: 6 pieces
    const away = next.first === at; // digitised from the node outwards
    if (next.road.roadClass !== piece.road.roadClass || next.road.layer !== piece.road.layer || next.profile || piece.profile ||
      next.road.crossSection || piece.road.crossSection || directions(next, away) !== want) return false;
    chain.push({ segment: next, away });
    total += roadLength(next.points);
    from = next;
    at = away ? next.last : next.first;
  }
  // One line from the far end of the last piece to the far end of the short one, and where the pieces end along it.
  const own = piece.first === node ? piece.points : piece.points.toReversed();
  const parts = [...chain.toReversed().map(({ segment, away }) => away ? segment.points.toReversed() : segment.points), own];
  const line = parts.flatMap((points, i) => i ? points.slice(1) : points), length = roadLength(line);
  const ends = parts.reduce((sums, points) => [...sums, sums.at(-1) + roadLength(points)], [0]);
  const cut = (a, b) => trimRoad(line, a, length - b), kept = (ends[chain.length] - by) / ends[chain.length];
  chain.toReversed().forEach(({ segment, away }, i) => {
    const points = cut(ends[i] * kept, ends[i + 1] * kept);
    segment.points = away ? points.toReversed() : points;
  });
  const grown = cut(ends[chain.length] - by, length);
  piece.points = piece.first === node ? grown : grown.toReversed();
  piece.covers = new Set([piece.road.way.id, ...chain.map(({ segment }) => segment.road.way.id)]);
  return true;
}
