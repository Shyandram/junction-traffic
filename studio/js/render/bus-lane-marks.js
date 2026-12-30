// A lane the map keeps for buses, painted as its country paints it: where the dividing line stops, and the words and diamonds on
// the lane. Display only; the dividing line itself is in imported-lines.js. Imported maps of Taiwan and Great Britain only.
//
// Taiwan, 道路交通標誌標線號誌設置規則 (K0040014):
//   §174 車種專用車道線: white diamonds 250 cm long, 100 cm wide, line 15 cm, from the start of the lane, one every 30-60 m and
//     after every junction, the lane's name written along the lane between two of them. Its figure for the bus lane: diamond,
//     8 m, 13 m of lettering, 8 m, diamond (31.5 m from one to the next).
//   §175 公車專用: characters 100 cm wide, 250 cm long, 100 cm apart. They read from far to near (read off the §174 figure).
//   No colour is given for a bus lane's surface (§174 colours motorcycle and bicycle lanes), so it is left as asphalt.
// Great Britain:
//   Diagram 1048 "BUS LANE" (Traffic Signs Manual ch.3 9.3.8): 1600 mm letters, 2800 mm above 40 mph, at the start of the lane;
//     figure 9-1 shows it again after each side road. Tile widths of the letters: ch.5 table 11-2. BUS lies farther than LANE.
//     The gap between the two words is read off figure 9-4 (0.64 of the letter height).
//   Set-back (ch.3 9.3.10): the line stops short of signals by 2 x the minimum green in seconds, 7 s being the shortest normally
//     used (ch.6 6.11.3); the lane may reach the stop line where it goes on beyond and nothing turns across it (9.3.10 d). Before
//     a side road a nearside lane's line ends about 10 m short (9.3.13, figure 9-1: no line in the gap); where the road only goes
//     on as another way, the line runs to the end of the lane (9.3.9).
// Not sourced: the shapes of the letters (Noto Sans TC and Overpass, not the official ones), how far in from the lane's start
// and the stop line the first and last items lie.
import { countryData } from "../countries/index.js";
import { nearestStation, poseAlong, polylineLength } from "./geometry.js";
import { importedNeighbours, isBusLane, lineRules } from "./imported-lines.js";
import { CJK, LATIN } from "./sign-faces.js";
import { countryOf } from "./signal-styles.js";

const START_M = 1, END_GAP_M = 0.5, STEP_M = 0.5, TOUCH_M = 1;
const DIAMOND = { length: 2.5, width: 1, line: 0.15, pitch: 31.5, toText: 8 };
const HAN = { text: "公車專用", length: 2.5, width: 1, gap: 1 };
const TILE_M = { B: 0.588, U: 0.616, S: 0.548, L: 0.428, A: 0.544, N: 0.672, E: 0.528 };
const GB_ROW_GAP = 0.64, FAST_MPS = 40 * 0.44704 + 0.1;
const GB_SIGNAL_SETBACK_M = 2 * 7, GB_JUNCTION_SETBACK_M = 10;
const TURN_RAD = Math.PI / 4;

const imported = lane => lane.source_segment_id !== undefined && lane.source_lane_index !== undefined;
const touches = (a, b) => Math.hypot(a.centerline_m.at(-1)[0] - b.centerline_m[0][0], a.centerline_m.at(-1)[1] - b.centerline_m[0][1]) <= TOUCH_M;

// The bus lanes as stretches between junctions: lanes that run straight on into one another, first to last. A mouth no other road
// reaches (class "a" of lines-through.js junctionMouths) is no junction for this lane.
function blocks(lanes, mouths = []) {
  const byId = new Map(lanes.map(lane => [lane.id, lane])), bus = lanes.filter(lane => imported(lane) && isBusLane(lane));
  const bare = new Map(mouths.filter(mouth => mouth.kind === "a").map(mouth => [mouth.from, mouth.to]));
  const bussed = other => other && imported(other) && isBusLane(other);
  const next = lane => (lane.successors ?? []).map(id => byId.get(id)).find(other => bussed(other) && touches(lane, other))
    ?? [byId.get(bare.get(lane.id))].find(bussed);
  const fed = new Set(bus.map(lane => next(lane)?.id));
  return bus.filter(lane => !fed.has(lane.id)).map(head => {
    const list = [head];
    for (let after = next(head); after && !list.includes(after); after = next(after)) list.push(after);
    return list;
  });
}

const signalled = map => {
  const lines = new Set((map.signal_groups ?? []).flatMap(group => group.stop_line_ids ?? []));
  return new Set((map.stop_lines ?? []).filter(stop => lines.has(stop.id)).map(stop => stop.lane_id));
};

// Does a general lane of the same road turn across the bus lane (towards `side`: 1 left, -1 right)?
function turnedAcross(map, byId, siblings, side) {
  const from = new Set(siblings.map(lane => lane.id));
  return (map.movements ?? []).some(movement => {
    if (!from.has(movement.incoming_lane_id)) return false;
    const into = byId.get(movement.incoming_lane_id), out = byId.get(movement.outgoing_lane_id);
    if (!out) return false;
    const a = poseAlong(into.centerline_m, polylineLength(into.centerline_m)).yaw, b = poseAlong(out.centerline_m, polylineLength(out.centerline_m) / 2).yaw;
    return Math.atan2(Math.sin(b - a), Math.cos(b - a)) * side > TURN_RAD;
  });
}

// Does another road join or leave where these lanes end? Not where they all go on into one way that nothing else feeds.
function junctionAt(map, byId, lanes) {
  const from = new Set(lanes.map(lane => lane.id)), own = new Set(lanes.map(lane => lane.source_way_id));
  const outs = new Set((map.movements ?? []).filter(movement => from.has(movement.incoming_lane_id)).map(movement => movement.outgoing_lane_id));
  const ways = new Set([...outs].map(id => byId.get(id)?.source_way_id));
  return ways.size > 1 || (map.movements ?? []).some(movement => outs.has(movement.outgoing_lane_id) && !own.has(byId.get(movement.incoming_lane_id)?.source_way_id));
}

// Britain: metres at the end of each bus lane that its dividing line stays out of. Lane id -> metres.
export function busSetbacks(map, geometries) {
  const out = new Map(), lanes = (map.lanes ?? []).filter(lane => geometries.has(lane.id));
  const byId = new Map(lanes.map(lane => [lane.id, lane])), atSignals = signalled(map);
  const leftHand = map.import_metadata?.driving_side === "left", neighbours = importedNeighbours(lanes, geometries);
  for (const list of blocks(lanes)) {
    const last = list.at(-1), beyond = (last.successors ?? []).map(id => byId.get(id)).filter(Boolean);
    const road = lanes.filter(lane => lane.source_segment_id === last.source_segment_id && lane.source_direction === last.source_direction);
    const siblings = road.filter(lane => !isBusLane(lane));
    const nearside = !neighbours.get(last.id)?.[leftHand ? "left" : "right"];
    let back = 0;
    if (atSignals.has(last.id)) back = beyond.some(isBusLane) && !turnedAcross(map, byId, siblings, nearside === leftHand ? 1 : -1) ? 0 : GB_SIGNAL_SETBACK_M;
    else if (nearside && junctionAt(map, byId, road)) back = GB_JUNCTION_SETBACK_M;
    for (const lane of [...list].reverse()) {
      out.set(lane.id, Math.max(0, back));
      back -= polylineLength(lane.centerline_m);
    }
  }
  return out;
}

// A glyph of sign-faces.js as closed outlines, curves cut into pieces.
function outlines(path) {
  const out = [];
  let ring = [];
  for (const [, command, rest] of path.matchAll(/([MLCZ])([^MLCZ]*)/g)) {
    const v = (rest.match(/-?[\d.]+/g) ?? []).map(Number);
    if (command === "M") { if (ring.length > 2) out.push(ring); ring = [[v[0], v[1]]]; for (let i = 2; i < v.length; i += 2) ring.push([v[i], v[i + 1]]); }
    else if (command === "L") for (let i = 0; i < v.length; i += 2) ring.push([v[i], v[i + 1]]);
    else if (command === "C") for (let i = 0; i < v.length; i += 6) {
      const [x0, y0] = ring.at(-1);
      for (const t of [0.25, 0.5, 0.75, 1]) {
        const u = 1 - t, at = (p0, p1, p2, p3) => u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
        ring.push([at(x0, v[i], v[i + 2], v[i + 4]), at(y0, v[i + 1], v[i + 3], v[i + 5])]);
      }
    }
    else { if (ring.length > 2) out.push(ring); ring = []; }
  }
  if (ring.length > 2) out.push(ring);
  return out;
}

// The filled area of the outlines (non-zero winding, as a font is filled) cut into trapezoids between their corner heights.
function trapezoids(rings) {
  const edges = rings.flatMap(ring => ring.map((a, i) => [a, ring[(i + 1) % ring.length]])).filter(([a, b]) => a[1] !== b[1]);
  const ys = [...new Set(rings.flatMap(ring => ring.map(p => p[1])))].sort((a, b) => a - b), out = [];
  const x = ([a, b], y) => a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]);
  for (let i = 1; i < ys.length; i++) {
    const top = ys[i - 1], foot = ys[i], mid = (top + foot) / 2;
    const cut = edges.filter(([a, b]) => Math.min(a[1], b[1]) < mid && Math.max(a[1], b[1]) > mid).sort((p, q) => x(p, mid) - x(q, mid));
    let winding = 0, left = null;
    for (const edge of cut) {
      const before = winding;
      winding += edge[1][1] > edge[0][1] ? 1 : -1;
      if (before === 0) left = edge;
      else if (winding === 0) out.push([[x(left, top), top], [x(edge, top), top], [x(edge, foot), foot], [x(left, foot), foot]]);
    }
  }
  return out;
}

const heights = path => outlines(path).flat().map(p => p[1]);
const extent = path => [Math.min(...heights(path)), Math.max(...heights(path))];
let cap, han;

// One character as polygons in [along, across] metres of the lane (across to the left): `length` long from `from`, its foot at
// the near end, its em-advance spread over `width` centred on `centre`.
function character(char, from, length, centre, width) {
  const [advance, path] = LATIN[char] ?? CJK[char], [top, foot] = LATIN[char] ? cap ??= extent(LATIN.H[1]) : han ??= extent(CJK["停"][1]);
  return trapezoids(outlines(path)).map(shape => shape.map(([u, v]) => [from + (foot - v) / (foot - top) * length, centre + (0.5 - u / advance) * width]));
}

function diamond(from) {
  const a = DIAMOND.length / 2, b = DIAMOND.width / 2, inner = 1 - DIAMOND.line * Math.hypot(a, b) / (a * b), middle = from + a;
  const ring = k => [[middle - a * k, 0], [middle, b * k], [middle + a * k, 0], [middle, -b * k]];
  const outer = ring(1), hole = ring(inner);
  return outer.map((p, i) => [p, outer[(i + 1) % 4], hole[(i + 1) % 4], hole[i]]);
}

function hanWord(from) {
  const glyphs = [...HAN.text].reverse().map((char, i) => ({ char, polygons: character(char, from + i * (HAN.length + HAN.gap), HAN.length, 0, HAN.width) }));
  return { kind: "text", text: HAN.text, from, to: from + 4 * HAN.length + 3 * HAN.gap, glyphs };
}

// "LANE" at `from`, "BUS" beyond it.
function busLaneWords(from, height, laneWidth) {
  const glyphs = [];
  ["LANE", "BUS"].forEach((word, row) => {
    const full = [...word].reduce((sum, char) => sum + TILE_M[char], 0), k = Math.min(1, laneWidth * 0.9 / full);
    let left = full * k / 2;
    for (const char of word) {
      glyphs.push({ char, polygons: character(char, from + row * height * (1 + GB_ROW_GAP), height, left - TILE_M[char] * k / 2, TILE_M[char] * k) });
      left -= TILE_M[char] * k;
    }
  });
  return { kind: "text", text: "BUS LANE", from, to: from + height * (2 + GB_ROW_GAP), glyphs };
}

// Stretches [from, to] of the lane that other paint lies on.
function covered(line, half, polygons, crossed, end) {
  const out = [];
  for (const polygon of polygons) {
    const points = polygon.map(point => {
      const { s } = nearestStation(line, point), { position, yaw } = poseAlong(line, s), dx = point[0] - position[0], dy = point[1] - position[1];
      return [s + Math.cos(yaw) * dx + Math.sin(yaw) * dy, Math.cos(yaw) * dy - Math.sin(yaw) * dx];
    });
    const across = points.map(p => p[1]), along = points.map(p => p[0]);
    if (Math.min(...across) < half && Math.max(...across) > -half) out.push([Math.min(...along) - END_GAP_M, Math.max(...along) + END_GAP_M]);
  }
  for (let s = 0; crossed && s <= end; s += 0.25) {
    const { position: [x, y], yaw } = poseAlong(line, s);
    if ([-0.6, 0, 0.6].some(k => crossed([x - Math.sin(yaw) * half * k, y + Math.cos(yaw) * half * k]))) out.push([s - 0.25, s + 0.25]);
  }
  return out;
}

// The diamonds and words of the map's bus lanes: [{ laneId, kind: "diamond" | "text", text, from, to, polygons, glyphs }],
// from and to in metres along the stretch, polygons in map coordinates. `avoid` (polygons) and `crossed` (point -> boolean)
// are the paint already there, `held` (point -> boolean) a crossing's controlled areas: an item that would lie on either
// moves on, whole, or is left out.
export function busLaneSymbols(map, geometries, { avoid = [], crossed = null, held = null, interior = new Set(), mouths = [] } = {}) {
  const lanes = (map.lanes ?? []).filter(lane => geometries.has(lane.id)), rules = lineRules(map);
  if (rules !== "GB" && !countryData(countryOf(map)).busLanes) return [];
  const neighbours = importedNeighbours(lanes, geometries), byId = new Map(lanes.map(lane => [lane.id, lane])), out = [];
  const stops = new Set((map.stop_lines ?? []).map(stop => stop.lane_id));
  for (const list of blocks(lanes, mouths)) {
    const head = list[0];
    if (interior.has(head.id)) continue;
    // "BUS LANE" is a lane beside others; a whole road of buses is marked otherwise (diagram 1048.5 and signs).
    if (rules === "GB" && !list.some(lane => Object.values(neighbours.get(lane.id) ?? {}).some(id => !isBusLane(byId.get(id))))) continue;
    const line = list.flatMap((lane, i) => geometries.get(lane.id).center.slice(i && touches(list[i - 1], lane) ? 1 : 0)), length = polylineLength(line), width = geometries.get(head.id).width;
    const end = length - (stops.has(list.at(-1).id) ? END_GAP_M : 0);
    const goesOn = (list.at(-1).successors ?? []).some(id => isBusLane(byId.get(id)));
    const blocked = covered(line, width / 2, avoid, crossed || held ? p => crossed?.(p) || held?.(p) : null, end);
    const clear = (from, to) => to <= end + 1e-9 && !blocked.some(([a, b]) => from < b && to > a);
    const first = (from, size) => { for (let s = from; s + size <= end + 1e-9; s += STEP_M) if (clear(s, s + size)) return s; return null; };
    const items = [];
    if (rules === "GB") {
      const height = head.source_speed_mps > FAST_MPS ? 2.8 : 1.6, s = first(START_M, height * (2 + GB_ROW_GAP));
      if (s !== null) items.push(busLaneWords(s, height, width));
    } else for (let s = first(START_M, DIAMOND.length); s !== null;) {
      items.push({ kind: "diamond", from: s, to: s + DIAMOND.length, polygons: diamond(s) });
      const next = first(s + DIAMOND.pitch, DIAMOND.length), word = s + DIAMOND.length + DIAMOND.toText;
      // Between two diamonds: the second may be the one after the junction, where the lane goes on there.
      if ((next !== null || goesOn) && clear(word, word + 13)) items.push(hanWord(word));
      s = next;
    }
    const place = ([along, across]) => {
      const { position, yaw } = poseAlong(line, along);
      return [position[0] - Math.sin(yaw) * across, position[1] + Math.cos(yaw) * across, position[2] ?? 0];
    };
    for (const item of items) {
      const glyphs = item.glyphs?.map(glyph => ({ char: glyph.char, polygons: glyph.polygons.map(points => points.map(place)) }));
      out.push({ laneId: head.id, ...item, ...(glyphs && { glyphs }), polygons: glyphs ? glyphs.flatMap(glyph => glyph.polygons) : item.polygons.map(points => points.map(place)) });
    }
  }
  return out;
}
