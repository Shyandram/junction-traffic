// Paint and street hardware of the mapped crossings and road marks outside Taiwan's lane rules. Display only: no stop line,
// lane or signal the simulation uses moves. Britain: Traffic Signs Manual ch.3, ch.5, ch.6 and TSRGD 2016 (S9, S14).
// United States: MUTCD 11th edition part 3, read in its Texas adoption (TMUTCD 2025). Sizes marked assumed have no source.
import { countryData } from "../countries/index.js";
import { nearestStation, polylineLength, poseAlong } from "./geometry.js";
import { arrowTail, controlledAreas, touches } from "./junction-paint.js";
import { FAST_MPS } from "./imported-lines.js";
import { junctionMouths } from "./lines-through.js";
import { crosswalkBarSpans, laneArrowTurns } from "./road-markings.js";

// A crossing as rectangles [across from, across to, along from, along to]; across runs from one kerb, along is about the middle.
const GB_HALF_M = 1.4;       // 2.8 m long crossing: within 2.4-10 m (TSM ch.6 16.2.8, stripes; 11.5, studs); the value is assumed
const US_HALF_M = 1.5;       // 3 m wide crosswalk: at least 6 ft (MUTCD 3C.03); the value is assumed
const STUD_M = 0.1, STUD_PITCH_M = 0.5;                 // TSM ch.6 15.9.2: 95-110 mm, centres 250-720 mm
const US_LINE_M = 0.3, US_BAR_M = 0.45, US_GAP_M = 0.9; // 3C.03 (6-24 in), 3C.06 (bars 12-24 in, gaps to 2.5 bar widths)
const studs = width => [-GB_HALF_M, GB_HALF_M - STUD_M].flatMap(l =>
  Array.from({ length: Math.floor((width - 0.4) / STUD_PITCH_M) + 1 }, (_, i) => [0.2 + i * STUD_PITCH_M, 0.2 + i * STUD_PITCH_M + STUD_M, l, l + STUD_M]));
// TSM ch.6 16.2.9: black next to the kerbs (at most 1.3 m), equal stripes of 500-715 mm (0.6 assumed).
function stripes(width) {
  const n = Math.max(1, Math.floor((width / 0.6 - 1) / 2)), edge = (width - (2 * n - 1) * 0.6) / 2;
  return Array.from({ length: n }, (_, i) => [edge + i * 1.2, edge + i * 1.2 + 0.6, -GB_HALF_M, GB_HALF_M]);
}
const lines = width => [[0, width, -US_HALF_M, -US_HALF_M + US_LINE_M], [0, width, US_HALF_M - US_LINE_M, US_HALF_M]];
function bars(width) {
  const n = Math.max(3, Math.floor((width + US_GAP_M) / (US_BAR_M + US_GAP_M))), edge = (width - n * US_BAR_M - (n - 1) * US_GAP_M) / 2;
  return Array.from({ length: n }, (_, i) => [edge + i * (US_BAR_M + US_GAP_M), edge + i * (US_BAR_M + US_GAP_M) + US_BAR_M, -US_HALF_M, US_HALF_M]);
}
const PAINT = { zebra: stripes, studs, lines, bars, ladder: width => [...bars(width), ...lines(width)] };
// Stations of a crossing's bars for zebraPlan; `style` undefined keeps the Taiwanese §185 bars.
export const crossingPaint = style => PAINT[style];

// TSRGD S14 Part 2 item 52, TSM ch.6 figures 15-3 and 16-2: give-way line 200 mm with 500 mm marks and gaps, 1.1 m or more from
// the stripes; zig-zags 100 mm wide, 2 m marks over 500 mm, 150 mm gaps, 8 to 18 marks a line (8 drawn).
// Diagram 1001.3 and TSM ch.6 figure 15-3: marks 100 mm wide between guide lines 500 mm apart, 2 m long on the slant (1.979 m
// along the road), 150 mm apart, the first 150 mm past the give way or stop line, a 600 x 200 mm terminal line 150 mm past the
// last; 250 mm from the kerb. `lead` is the give way line's distance from the crossing (1.1-3 m, 16.2.11).
const ZIG = { mark: 1.979, gap: 0.15, guides: 0.5, width: 0.1, terminal: [0.2, 0.6], kerb: 0.25, marks: 8, most: 18, lead: 1.1 };
// Table 15-2: the marked controlled area's length (from the line's near edge, the terminal line included) up to which there are
// 2, 3 .. 7 marks; a length on a boundary takes the lower number.
const ZIG_STEPS = [4.5, 6.5, 9, 11, 13, 15.5], ZIG_LEAST_M = 2.75, ZIG_STANDARD_M = 17.585;

const WHITE = "#e7e3d3";
const SYMBOL_WIDTH_M = 1.1, SYMBOL_LENGTH_M = 1.7;  // TSM ch.5 11.1 and figure 12-13 (1057); its shape here is simplified

// A frame at p heading yaw: (s forward, l left) to scene coordinates.
const frame = (p, yaw) => (s, l) => [p[0] + Math.cos(yaw) * s - Math.sin(yaw) * l, p[1] + Math.sin(yaw) * s + Math.cos(yaw) * l, p[2] ?? 0];
const rect = (at, s0, s1, l0, l1) => [at(s0, l0), at(s1, l0), at(s1, l1), at(s0, l1)];
// A painted stroke between two (s, l) points.
function stroke(at, a, b, width) {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, n = [-(b[1] - a[1]) / d * width / 2, (b[0] - a[0]) / d * width / 2];
  return [at(a[0] - n[0], a[1] - n[1]), at(b[0] - n[0], b[1] - n[1]), at(b[0] + n[0], b[1] + n[1]), at(a[0] + n[0], a[1] + n[1])];
}

// The cycle seen from the side, stretched along the road so a driver reads it: two wheels and a diamond frame.
export function cycleSymbol(at) {
  const k = SYMBOL_LENGTH_M / SYMBOL_WIDTH_M * 0.95, r = 0.25, out = [];
  // (x across the road, y "up" the picture) -> (s, l); driver's right is picture right
  const p = (x, y) => [(y - 0.45) * k, -x];
  for (const cx of [-0.3, 0.3]) for (let i = 0; i < 16; i++) {
    const a = i * Math.PI / 8, b = (i + 1) * Math.PI / 8;
    out.push(stroke(at, p(cx + r * Math.cos(a), 0.25 + r * Math.sin(a)), p(cx + r * Math.cos(b), 0.25 + r * Math.sin(b)), 0.07));
  }
  for (const [a, b] of [[[-0.3, 0.25], [0.02, 0.25]], [[0.02, 0.25], [-0.13, 0.66]], [[-0.3, 0.25], [-0.13, 0.66]], [[-0.13, 0.66], [0.17, 0.66]],
    [[0.02, 0.25], [0.17, 0.66]], [[0.3, 0.25], [0.14, 0.8]], [[0.14, 0.8], [0.25, 0.82]], [[-0.21, 0.73], [-0.06, 0.73]]]) out.push(stroke(at, p(...a), p(...b), 0.07));
  return out;
}

// A cycle crossing over the road. Taiwan, 道路交通標誌標線號誌設置規則 §186-1 (自行車穿越道線): two white solid lines 10 cm wide,
// at least 1.2 m apart, and a cycle symbol where it is entered and left. Britain, at signals only (TSM ch.6 12.7, diagram 1055.3):
// squares of 250 to 400 mm (0.4 used), 400 mm apart, along both sides, 1.5 to 5 m over all. The mapped width is used where given.
// -> { bars, symbols, line: the part on the road } for the crossing { line, rule, width }; onRoad(point) keeps paint on the road.
export function cycleCrossingMarks({ line, rule, width = 0 }, onRoad) {
  const style = countryData(rule).cycleMarks, total = polylineLength(line);
  // Half the distance between the two rows' centres; GB's width is over all, Taiwan's between the lines.
  const half = style.overAll ? (Math.min(5, Math.max(1.5, width)) - style.line) / 2 : (Math.max(style.apart, width) + style.line) / 2;
  const on = [];
  for (let s = 0; s <= total; s += 0.1) if (onRoad(poseAlong(line, s).position)) on.push(s);
  if (!on.length) return { bars: [], symbols: [], line: [] };
  const [from, to] = [on[0], on.at(-1)], bars = [];
  for (let s = from; s + style.dash <= to + 1e-6; s += style.step) {
    const [a, b] = [poseAlong(line, s), poseAlong(line, s + style.dash)];
    for (const side of [-half, half]) {
      const n = [-Math.sin(a.yaw) * side, Math.cos(a.yaw) * side];
      const bar = stroke(frame(a.position, a.yaw), [0, side], [Math.hypot(b.position[0] - a.position[0], b.position[1] - a.position[1]), side], style.line);
      if (onRoad([(a.position[0] + b.position[0]) / 2 + n[0], (a.position[1] + b.position[1]) / 2 + n[1]])) bars.push(bar);
    }
  }
  // The symbol is 1.7 m long: its middle 1.2 m inside each end, facing the rider who comes on there.
  const symbols = style.symbols && to - from > 4 ? [[from + 1.2, 0], [to - 1.2, Math.PI]].flatMap(([s, turn]) => {
    const { position, yaw } = poseAlong(line, s);
    return cycleSymbol(frame(position, yaw + turn));
  }) : [];
  return { bars, symbols, line: [from, ...Array.from({ length: Math.floor((to - from) / 1) }, (_, i) => from + i + 1), to].map(s => poseAlong(line, s).position) };
}

// US shared-lane marking: two chevrons ahead of the cycle (MUTCD 9E; sizes assumed, about 2.8 m by 1 m).
export function sharrow(at) {
  const chevrons = [1.05, 1.6].flatMap(s => [-0.5, 0.5].map(l => stroke(at, [s, l], [s + 0.4, 0], 0.13)));
  return [...chevrons, ...cycleSymbol((s, l) => at(s - 0.3, l))];
}

// Where a lane passes a point heading much as `yaw` (lane ends are trimmed back at junctions, so ends are carried on 8 m).
function passing(lanes, geometries, position, yaw, reach) {
  const found = [];
  for (const lane of lanes) {
    const line = geometries.get(lane.id)?.center;
    if (!(line?.length >= 2)) continue;
    const a = line.at(-2), b = line.at(-1), h = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const carried = [...line, [b[0] + Math.cos(h) * 8, b[1] + Math.sin(h) * 8, b[2] ?? 0]];
    const { s, distance } = nearestStation(carried, position);
    const pose = poseAlong(carried, s);
    if (distance <= reach && Math.cos(pose.yaw - yaw) > 0.75) found.push({ lane, pose, s, distance, width: geometries.get(lane.id).width });
  }
  return found;
}

// TSM ch.3: 1003A two broken lines 200 mm wide, 300 mm apart, 600 mm marks, 300 mm gaps; 1023A triangle 1.25 m by 3.75 m with a
// 600 mm base and 150 mm sides, its leading edge 2.1-2.75 m before the line (dimensions on the TSRGD S9 diagrams).
function giveWay(at, width) {
  const out = [];
  for (const s of [0, -0.5]) for (let l = -width / 2; l < width / 2 - 0.05; l += 0.9) out.push(rect(at, s - 0.2, s, l, Math.min(width / 2, l + 0.6)));
  const base = -0.5 - 0.2 - 2.4, apex = base - 3.75, half = 0.625;
  out.push(rect(at, base - 0.6, base, -half * (1 - 0.6 / 3.75), half * (1 - 0.6 / 3.75)));
  for (const side of [-1, 1]) out.push([at(base, side * half), at(apex, 0), at(apex + 0.9, 0), at(base, side * (half - 0.15))]);
  return out;
}

// Is a point on a lane or a junction path? A crossing's line is carried past trimmed lane ends, which on a curve leaves the road.
export function onCarriageway(map, geometries, mapped = []) {
  const lanes = [...geometries.values()].map(g => [g.center, (g.width ?? 3.25) / 2]);
  const paths = (map.movements ?? []).filter(m => m.path_m?.length >= 2).map(m => [m.path_m, (m.width_m ?? 3.25) / 2]);
  // Each line with its box: a mapped town has thousands of them and only the near ones need the distance.
  const lines = [...lanes, ...paths, ...mapped.map(strip => [strip.path, strip.width / 2])].map(([line, half]) => ({ line, half,
    x0: Math.min(...line.map(q => q[0])) - half - 0.4, x1: Math.max(...line.map(q => q[0])) + half + 0.4,
    y0: Math.min(...line.map(q => q[1])) - half - 0.4, y1: Math.max(...line.map(q => q[1])) + half + 0.4 }));
  return p => lines.some(({ line, half, x0, x1, y0, y1 }) => {
    if (p[0] < x0 || p[0] > x1 || p[1] < y0 || p[1] > y1) return false;
    const { s, distance } = nearestStation(line, p), pose = poseAlong(line, s);
    // Within half the width beside the line, not merely near one of its ends.
    return distance <= half + 0.06 && Math.abs((p[0] - pose.position[0]) * Math.cos(pose.yaw) + (p[1] - pose.position[1]) * Math.sin(pose.yaw)) < 0.3;
  });
}

// Zig-zag rows on one side of a zebra, each given by its guide line furthest right (`l`, the other 500 mm to the left) and the
// way its terminal line reaches past them (`over`). `from` is where the first mark begins. A row ends 1 m short of a stop line
// (TSM ch.6 15.8.12) and where the lanes end (a junction mouth). Shortened, it has the number of equal marks table 15-2 gives
// (15.8.10); rows with unequal room keep their own numbers (15.8.13). A zebra can be mapped wider than the lanes: a row with
// no road under it is left out. Returns the marks and how far the longest row reaches.
function zigZags(road, way, rows, onLane, stopsAhead, from = GB_HALF_M + ZIG.lead + 0.35, mouth = () => false) {
  // The room of `n` whole marks, the terminal line and the 150 mm before it.
  const room = n => n * ZIG.mark + (n - 1) * ZIG.gap + ZIG.gap + ZIG.terminal[0];
  // A controlled area that would end between a side road's kerb lines goes on to the far one (TSM ch.6 15.8.11), with up to
  // 18 marks.
  let full = from + room(ZIG.marks);
  const most = from + room(ZIG.most);
  while (full < most && rows.some(({ l }) => mouth(road(way * full, l)))) full = Math.min(most, full + 0.25);
  const limit = Math.min(full, ...stopsAhead.map(s => s - 1));
  const quad = (s0, l0, s1, l1, width) => {
    const [a, b] = way > 0 ? [[way * s0, l0], [way * s1, l1]] : [[way * s1, l1], [way * s0, l0]];
    return [road(a[0], a[1]), road(b[0], b[1]), road(b[0], b[1] + width), road(a[0], a[1] + width)];
  };
  let reach = 0;
  const strokes = rows.flatMap(({ l, over = 0 }) => {
    let end = from;
    while (end < limit && [l, l + ZIG.guides].every(y => onLane(road(way * Math.min(limit, end + 0.25), y)))) end = Math.min(limit, end + 0.25);
    // The marked length of table 15-2: the give way or stop line (200 mm) and the 150 mm past it, then the rest.
    const length = end - from + 0.2 + ZIG.gap;
    if (length < ZIG_LEAST_M - 1e-6) return [];
    const n = length <= ZIG_STANDARD_M + 1e-6 ? 2 + ZIG_STEPS.filter(step => length > step + 1e-6).length
      : Math.min(ZIG.most, Math.round((end - from - ZIG.terminal[0]) / (ZIG.mark + ZIG.gap)));
    const mark = Math.min(ZIG.mark, (end - from - ZIG.terminal[0] - n * ZIG.gap) / n);
    const last = from + n * (mark + ZIG.gap) + ZIG.terminal[0];
    reach = Math.max(reach, last);
    const right = l - (over < 0 ? ZIG.terminal[1] - ZIG.guides : over > 0 ? 0 : (ZIG.terminal[1] - ZIG.guides) / 2);
    return [...Array.from({ length: n }, (_, i) => {
      const s = from + i * (mark + ZIG.gap), swing = ZIG.guides - ZIG.width;
      return quad(s, l + (i % 2) * swing, s + mark, l + (1 - i % 2) * swing, ZIG.width);
    }), quad(last - ZIG.terminal[0], right, last, right, ZIG.terminal[1])];
  });
  return { strokes, reach };
}

// British lane arrows, TSM ch.5 figure 9-1 (diagram 1038): 4 m long for 40 mph or less; 750 mm over a turn arrow, 850 mm over
// ahead-and-turn, 1200 mm over left-and-right, 500 mm head and 300 mm stem straight ahead. Head lengths and curves assumed
// (the working drawings were not read). The United States gets the same outline (assumed: SHS sheets not obtained).
// Convex pieces in the arrow's frame: [s from the tail, l to the left].
function mappedArrow(turns) {
  const through = turns.includes("through"), sides = [["left", 1], ["right", -1]].filter(([side]) => turns.includes(side));
  const out = through ? [[[0, -0.15], [2.4, -0.075], [2.4, 0.075], [0, 0.15]], [[2.4, -0.25], [4, 0], [2.4, 0.25]]] : [[[0, -0.125], [2.5, -0.06], [2.5, 0.06], [0, 0.125]]];
  for (const [, k] of sides) {
    if (through) out.push([[0.8, 0], [1.6, k * 0.3], [2.2, k * 0.3], [1.3, 0]], [[1.2, k * 0.3], [3, k * 0.3], [2.1, k * 0.6]]);
    else if (sides.length === 2) out.push([[2.4, -k * 0.06], [3.2, k * 0.3], [2.8, k * 0.3], [2.4, k * 0.06]], [[2.2, k * 0.3], [4, k * 0.3], [3.1, k * 0.6]]);
    else out.push([[2.5, -k * 0.06], [3.2, k * 0.3], [2.8, k * 0.3], [2.5, k * 0.06]], [[2.2, k * 0.3], [4, k * 0.3], [3.1, k * 0.625]]);
  }
  return out;
}
// TSM ch.5 table 9-1: the first arrow 15 m or more back (the nearer end of the range); shorter lanes get it closer (assumed).

// The arrows the map records (turn:lanes, listed left to right in the direction of travel), matched to the simulated lanes by
// where they lie across the road. Nothing is derived from movements: a disagreement is listed, the movements are left alone.
export function mappedArrows(map, geometries, turnLanes, { country, stops = map.stop_lines ?? [], interior = new Set(), crossed = () => false }) {
  const tagged = new Map(turnLanes.map(way => [way.id, way.tags])), lanes = (map.lanes ?? []).filter(lane => geometries.has(lane.id));
  const polygons = [], arrows = [], unplaced = [], seen = new Set();
  const note = (kind, id, why) => { if (!unplaced.some(u => u.kind === kind && u.id === id && u.why === why)) unplaced.push({ kind, id, why }); };
  for (const stop of stops) {
    const lane = lanes.find(item => item.id === stop.lane_id), way = lane?.source_way_id, tags = tagged.get(way);
    if (!tags || !(stop.line_m?.length >= 2) || interior.has(lane.id)) continue;
    seen.add(way);
    const value = tags[`turn:lanes:${lane.source_direction}`] ?? tags["turn:lanes"];
    if (value === undefined) continue;
    const centre = geometries.get(lane.id).center, end = centre.at(-1), yaw = poseAlong(centre, polylineLength(centre)).yaw;
    const offset = item => { const p = geometries.get(item.id).center.at(-1), x = p[0] - end[0], y = p[1] - end[1];
      return { along: x * Math.cos(yaw) + y * Math.sin(yaw), left: y * Math.cos(yaw) - x * Math.sin(yaw) }; };
    const across = lanes.filter(item => item.source_way_id === way && item.source_direction === lane.source_direction && Math.abs(offset(item).along) < 5)
      .sort((a, b) => offset(b).left - offset(a).left);
    const entries = value.split("|");
    if (entries.length !== across.length) { note("arrow", way, `turn:lanes gives ${entries.length} lanes, ${across.length} simulated`); continue; }
    const turns = entries[across.indexOf(lane)].split(";").filter(turn => turn && turn !== "none").sort();
    if (!turns.length) continue;
    const simulated = laneArrowTurns(map, lane.id);
    if (simulated.length && simulated.join() !== turns.join()) note("arrow_conflict", way, `mapped ${turns.join(";")}, simulated ${simulated.join(";")}`);
    const odd = turns.find(turn => !["left", "through", "right"].includes(turn));
    if (odd) { note("arrow", way, `no diagram 1038 arrow for ${odd}`); continue; }
    const mid = poseAlong(stop.line_m, polylineLength(stop.line_m) / 2).position, at = nearestStation(centre, mid).s;
    const tail = arrowTail(centre, at, { length: 4, setback: countryData(country).arrowSetback_m, least: 2 }, crossed);
    if (tail === null) { note("arrow", way, "the lane is too short"); continue; }
    const pose = poseAlong(centre, tail), place = frame(pose.position, pose.yaw);
    polygons.push(...mappedArrow(turns).map(shape => shape.map(([s, l]) => place(s, l))));
    arrows.push({ laneId: lane.id, turns, tail: place(0, 0) });
  }
  for (const way of tagged.keys()) if (!seen.has(way)) note("arrow", way, "no simulated stop line");
  return { polygons, arrows, unplaced };
}

// Where the lines between lanes cross a crossing, to the left of its middle. `centre`: the centre line, between the nearest
// lanes of the two directions, or else between the lanes of one direction nearest the middle; null on a single lane.
// `lanes`: the lines between neighbouring lanes of one direction.
function acrossLines(lanes, geometries, mid, yaw, half) {
  const at = lanes.flatMap(lane => {
    const { center, width } = geometries.get(lane.id), hit = nearestStation(center, mid);
    if (hit.distance > half + 0.5) return [];
    const pose = poseAlong(center, hit.s), along = Math.cos(pose.yaw - yaw);
    if (Math.abs(along) < Math.SQRT1_2) return [];
    return [{ l: (pose.position[1] - mid[1]) * Math.cos(yaw) - (pose.position[0] - mid[0]) * Math.sin(yaw), width, way: Math.sign(along), fast: lane.source_speed_mps > FAST_MPS }];
  }).sort((a, b) => a.l - b.l);
  const pairs = at.slice(1).map((left, i) => [at[i], left]).filter(([a, b]) => b.l - a.l > 0.5)
    .map(([a, b]) => ({ across: (a.l + a.width / 2 + b.l - b.width / 2) / 2, twoWay: a.way !== b.way, fast: a.fast || b.fast, beside: b.l - a.l < (a.width + b.width) / 2 + 0.5 }))
    .filter(pair => Math.abs(pair.across) < half - 1)
    .sort((a, b) => b.twoWay - a.twoWay || Math.abs(a.across) - Math.abs(b.across));
  return { centre: pairs[0] ?? null, lanes: pairs.filter(pair => !pair.twoWay && pair.beside) };
}

// A mapped road no lane runs on: the centre line painted on it (white, along the road, within 1.2 m of the middle of the
// crossing and 30 m of it) is what the warning line replaces. Null where there is none.
function paintedCentre(paint, mid, yaw) {
  const c = Math.cos(yaw), s = Math.sin(yaw), at = [];
  for (const { points, color } of paint) {
    if (color !== "white" || points.length !== 4) continue;
    const along = points.map(p => (p[0] - mid[0]) * c + (p[1] - mid[1]) * s), across = points.map(p => (p[1] - mid[1]) * c - (p[0] - mid[0]) * s);
    const long = Math.max(...along) - Math.min(...along), wide = Math.max(...across) - Math.min(...across), l = across.reduce((sum, v) => sum + v, 0) / 4;
    if (long >= 1 && wide <= 0.3 && Math.abs(l) < 1.2 && Math.min(...along.map(Math.abs)) < 30) at.push(l);
  }
  return at.length ? { across: at.reduce((sum, v) => sum + v, 0) / at.length, twoWay: true, fast: false } : null;
}

// marks: scenery.marks. zebras: the crossings zebraPlan laid out, each with its style. stops: the simulated stop lines as painted.
// controlled: each side's controlled area, from the crossing ([x, y] mid, heading yaw away from it) to the end of the rows drawn,
// kerb to kerb: no other marking stands in it (TSM ch.6 15.8.17).
// Returns { polygons: [{ points, color }], beacons: [[x, y, z]], unplaced: [{ kind, id, why }], controlled: [{ mid, yaw, reach, half }] }.
export function streetMarks(map, geometries, marks = {}, { country = null, zebras = [], stops = map.stop_lines ?? [], interior = new Set(), mapped = [], centrePaint = [], groundZ = 0 } = {}) {
  const lanes = (map.lanes ?? []).filter(lane => geometries.has(lane.id));
  const polygons = [], beacons = [], unplaced = [], controlled = [];
  const onLane = onCarriageway({ lanes: map.lanes }, geometries), onRoad = onCarriageway({ lanes: map.lanes }, geometries, mapped);
  const add = list => { for (const points of list) polygons.push({ points, color: WHITE }); };
  const symbols = [];

  // One mark a lane position: lane pieces follow one another and two mapped nodes can stand at one mouth.
  const gaveWay = [];
  for (const node of marks.give_way ?? []) {
    const hits = passing(lanes, geometries, node.position, node.yaw, 4).sort((a, b) => a.distance - b.distance);
    if (!hits.length) unplaced.push({ kind: "give_way", id: node.id, why: "no simulated lane here" });
    for (const { pose, width } of hits) {
      if (gaveWay.some(p => Math.hypot(p[0] - pose.position[0], p[1] - pose.position[1]) < 2.5)) continue;
      gaveWay.push(pose.position);
      // The triangle goes whole or not at all: a short lane has no room for it.
      const shapes = giveWay(frame(pose.position, pose.yaw), width), triangle = shapes.splice(-3);
      add(shapes);
      if (triangle.every(shape => shape.every(onLane))) add(triangle);
      else unplaced.push({ kind: "give_way_triangle", id: node.id, why: "the lane behind the line is too short" });
    }
  }

  // Advanced stop line: the simulated stop line is the motor vehicles' first line; the mapped node marks the cycles' line ahead of
  // it. TSM ch.6 12.14.5: the two 4 to 7.5 m apart. 200 mm lines (urban). Approach lane and gate are not recorded: diagram 1001.2B.
  for (const node of marks.asl ?? []) {
    const boxes = [];
    for (const stop of stops) {
      const lane = lanes.find(item => item.id === stop.lane_id), line = stop.line_m;
      if (!lane || !(line?.length >= 2)) continue;
      const mid = [(line[0][0] + line.at(-1)[0]) / 2, (line[0][1] + line.at(-1)[1]) / 2, (line[0][2] ?? 0)];
      const centre = geometries.get(lane.id).center, yaw = poseAlong(centre, nearestStation(centre, mid).s).yaw;
      const ahead = (node.position[0] - mid[0]) * Math.cos(yaw) + (node.position[1] - mid[1]) * Math.sin(yaw);
      const aside = Math.abs((node.position[1] - mid[1]) * Math.cos(yaw) - (node.position[0] - mid[0]) * Math.sin(yaw));
      if (ahead >= 4 && ahead <= 7.5 && aside <= 8) boxes.push({ mid, yaw, ahead, width: geometries.get(lane.id).width });
    }
    if (!boxes.length) { unplaced.push({ kind: "asl", id: node.id, why: "no simulated stop line 4-7.5 m behind it" }); continue; }
    for (const { mid, yaw, ahead, width } of boxes) add([rect(frame(mid, yaw), ahead - 0.1, ahead + 0.1, -width / 2, width / 2)]);
    // One symbol an approach, in the box of the kerb-side (left-most) lane.
    const left = b => b.mid[1] * Math.cos(boxes[0].yaw) - b.mid[0] * Math.sin(boxes[0].yaw);
    const kerb = boxes.reduce((a, b) => left(b) > left(a) ? b : a);
    symbols.push(cycleSymbol(frame(frame(kerb.mid, kerb.yaw)(kerb.ahead / 2, 0), kerb.yaw)));
  }

  // Shared lanes: one symbol a way, direction and lane position (lane pieces follow one another). A lane ending at a stop
  // line keeps it 16 m back, clear of the arrows; elsewhere it needs only its own length (position within the lane assumed).
  // Japan: blue chevrons every 10 m along the kerb side of a mapped shared lane (矢羽根; 0.75 by 1.5 m, spacing assumed).
  const chevrons = countryData(country).cycleLane.symbol === "chevron";
  if (chevrons) for (const lane of lanes) {
    if (!(marks.shared_ways ?? []).includes(lane.source_way_id) || interior.has(lane.id)) continue;
    const { center, width } = geometries.get(lane.id), length = polylineLength(center), middle = poseAlong(center, length / 2);
    // Only the lane at the kerb: none of the same road, driven the same way, lies to its left.
    if (lanes.some(other => {
      if (other === lane || other.source_way_id !== lane.source_way_id) return false;
      const hit = nearestStation(geometries.get(other.id).center, middle.position);
      if (hit.distance < 1 || hit.distance > 12) return false;
      const { position, yaw } = poseAlong(geometries.get(other.id).center, hit.s);
      return Math.cos(yaw - middle.yaw) > 0 && Math.cos(middle.yaw) * (position[1] - middle.position[1]) - Math.sin(middle.yaw) * (position[0] - middle.position[0]) > 0;
    })) continue;
    for (let s = 3; s + 1.5 <= length - 3; s += 10) {
      const { position, yaw } = poseAlong(center, s), at = frame(position, yaw), l = width / 2 - 0.55;
      for (const side of [-1, 1]) polygons.push({ color: "#3b7dd8", points: [at(0, l + side * 0.375), at(0.55, l + side * 0.375), at(1.5, l), at(0.95, l)] });
    }
  }
  // Japan, 210: two diamonds in each lane before a crossing without signals, 5 m long and 1.5 m wide, 0.25 m lines.
  if (countryData(country).warnDiamonds) for (const crossing of map.crosswalks ?? []) {
    if (crossing.signal_group_id || crossing.painted === false || !(crossing.path_m?.length >= 2)) continue;
    const mid = [0, 1].map(k => (crossing.path_m[0][k] + crossing.path_m.at(-1)[k]) / 2);
    for (const lane of lanes) {
      const { center } = geometries.get(lane.id), hit = nearestStation(center, mid);
      if (hit.distance > 1.5) continue;
      for (const back of [30, 50]) {
        if (hit.s < back + 5) continue;
        const { position, yaw } = poseAlong(center, hit.s - back - 5), at = frame(position, yaw);
        const ring = [[0, 0], [2.5, 0.75], [5, 0], [2.5, -0.75]];
        ring.forEach((a, i) => add([stroke(at, a, ring[(i + 1) % 4], 0.25)]));
      }
    }
  }

  const stopped = new Set(stops.map(stop => stop.lane_id)), sharrows = countryData(country).cycleLane.symbol === "sharrow", symbolM = sharrows ? 2.8 : SYMBOL_LENGTH_M;
  const crossed = zebras.filter(zebra => zebra.line?.length >= 2).map(zebra => poseAlong(zebra.line, polylineLength(zebra.line) / 2).position);
  for (const way of chevrons ? [] : marks.shared_ways ?? []) {
    const own = lanes.filter(lane => lane.source_way_id === way), placed = [];
    if (!own.length) { unplaced.push({ kind: "shared_lane", id: way, why: "no simulated lane" }); continue; }
    const size = lane => polylineLength(geometries.get(lane.id).center);
    for (const lane of own.sort((a, b) => size(b) - size(a))) {
      const centre = geometries.get(lane.id).center, length = size(lane), stop = stopped.has(lane.id);
      if (interior.has(lane.id) || length < (stop ? 20 : symbolM + 1)) continue;
      const { position, yaw } = poseAlong(centre, stop ? length - 16 : length / 2);
      if (crossed.some(p => Math.hypot(p[0] - position[0], p[1] - position[1]) < 4)) continue;
      if (placed.some(q => Math.cos(q.yaw - yaw) > 0.7 && Math.abs((position[1] - q.position[1]) * Math.cos(q.yaw) - (position[0] - q.position[0]) * Math.sin(q.yaw)) < 1.5)) continue;
      placed.push({ position, yaw });
      symbols.push((sharrows ? sharrow : cycleSymbol)(frame(position, yaw)));
    }
    if (!placed.length) unplaced.push({ kind: "shared_lane", id: way, why: "no lane long enough" });
  }

  // The controlled area runs on across the mouth of a side road (TSM ch.6 15.8.11: classes "a" and "b" of junctionMouths) and
  // ends where its own road does, at a signal or a stop or give way line of its own.
  const past = new Set(junctionMouths(map, geometries, interior).filter(mouth => mouth.kind === "a" || mouth.kind === "b").map(mouth => mouth.movement));
  const onRow = onCarriageway({ movements: (map.movements ?? []).filter(move => past.has(move.id)) }, geometries, mapped);
  // A road this one ends in, or crosses, is one running across it (45 degrees or more: the angle is assumed, the text gives none)
  // that goes on to both sides; the far kerb of a side road on one side is passed.
  const ways = [...[...geometries.values()].map(g => [g.center, (g.width ?? 3.25) / 2]), ...[...(map.movements ?? []).map(m => [m.path_m, (m.width_m ?? 3.25) / 2])],
    ...mapped.map(strip => [strip.path, strip.width / 2])];
  // Each piece of those ways in the cells its box reaches: a row asks every 25 cm, and a town has thousands of pieces.
  const CELL_M = 20, cells = new Map();
  for (const [line, half] of ways) for (let i = 1; i < (line?.length ?? 0); i++) {
    const a = line[i - 1], b = line[i], dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
    if (!(length > 0)) continue;
    const piece = { a, dx, dy, length, half };
    for (let x = Math.floor((Math.min(a[0], b[0]) - half) / CELL_M); x <= Math.floor((Math.max(a[0], b[0]) + half) / CELL_M); x++)
      for (let y = Math.floor((Math.min(a[1], b[1]) - half) / CELL_M); y <= Math.floor((Math.max(a[1], b[1]) + half) / CELL_M); y++) {
        const key = x * 1048576 + y;
        (cells.get(key) ?? cells.set(key, []).get(key)).push(piece);
      }
  }
  const acrossAt = ([x, y], yaw) => (cells.get(Math.floor(x / CELL_M) * 1048576 + Math.floor(y / CELL_M)) ?? []).some(({ a, dx, dy, length, half }) => {
    if (Math.abs(dx * Math.cos(yaw) + dy * Math.sin(yaw)) > length * Math.SQRT1_2) return false;
    const t = ((x - a[0]) * dx + (y - a[1]) * dy) / (length * length);
    return t >= 0 && t <= 1 && Math.abs((x - a[0]) * dy - (y - a[1]) * dx) / length <= half;
  });
  const crossways = (p, yaw, mid, half) => {
    if (!acrossAt(p, yaw)) return false;
    const n = [-Math.sin(yaw), Math.cos(yaw)], d = (p[0] - mid[0]) * n[0] + (p[1] - mid[1]) * n[1];
    return [-1, 1].every(side => { const k = side * (half + 3) - d; return acrossAt([p[0] + n[0] * k, p[1] + n[1] * k], yaw); });
  };
  for (const zebra of zebras) {
    // "zebra", or "signal": a stand-alone crossing under signals, which has the zig-zags only (15.8.1).
    const lit = zebra.style === "signal";
    if (zebra.style !== "zebra" && !lit) continue;
    const mid = poseAlong(zebra.line, polylineLength(zebra.line) / 2).position, road = frame(mid, zebra.yaw);
    const half = zebra.width / 2;
    // Give-way lines (1001.5) across each lane on its approach side.
    for (const id of lit ? [] : zebra.laneIds) {
      const { center, width } = geometries.get(id), { s } = nearestStation(center, mid), pose = poseAlong(center, s), at = frame(pose.position, pose.yaw);
      // From the crossing, not from the lane's end: a lane may stop short of it. Only a lane that runs up to it (8 m and a
      // metre to the side, both assumed).
      const dx = mid[0] - pose.position[0], dy = mid[1] - pose.position[1];
      const to = dx * Math.cos(pose.yaw) + dy * Math.sin(pose.yaw), aside = Math.abs(dy * Math.cos(pose.yaw) - dx * Math.sin(pose.yaw));
      const line = to - (GB_HALF_M + ZIG.lead);
      if (s + line < 0 || Math.abs(to) > 8 || aside > width / 2 + 1) continue;
      for (let l = -width / 2 + 0.25; l < width / 2 - 0.1; l += 1) add([rect(at, line - 0.2, line, l, Math.min(width / 2, l + 0.5))]);
    }
    // Zig-zags along both kerbs, and down the middle of a road over 6 m wide (TSM ch.6 15.8.3), where its centre line would be.
    const lines = acrossLines(lanes, geometries, mid, zebra.yaw, half), middle = lines.centre ?? paintedCentre(centrePaint, mid, zebra.yaw);
    const rows = [{ l: -half + ZIG.kerb, over: 1 }, { l: half - ZIG.kerb - ZIG.guides, over: -1 },
      ...(zebra.width > 6 ? [{ l: (middle?.across ?? 0) - ZIG.guides / 2 }] : []),
      // On a multi-lane approach the lane lines are zig-zags too (15.8.3).
      ...lines.lanes.filter(line => !(zebra.width > 6 && line === middle)).map(line => ({ l: line.across - ZIG.guides / 2 }))];
    for (const way of [-1, 1]) {
      // How far along the road from this zebra a point lies on this side of it; null behind it or on another road.
      const along = ([px, py]) => { const x = px - mid[0], y = py - mid[1], s = way * (x * Math.cos(zebra.yaw) + y * Math.sin(zebra.yaw));
        return s > 0 && Math.abs(y * Math.cos(zebra.yaw) - x * Math.sin(zebra.yaw)) <= half + 0.5 ? s : null; };
      const stopsAt = stops.filter(stop => stop.line_m?.length >= 2).map(stop => along([(stop.line_m[0][0] + stop.line_m.at(-1)[0]) / 2, (stop.line_m[0][1] + stop.line_m.at(-1)[1]) / 2]));
      // A signalled crossing's own stop line (within 10 m, assumed) begins its approach; other lines end a row.
      const own = lit ? Math.max(0, ...stopsAt.filter(s => s !== null && s < 10)) : 0;
      const ahead = stopsAt.filter(s => !lit || s >= 10);
      // Two crossings close together keep their zig-zags apart: between two zebras each takes half, before a studded crossing
      // they end 1.5 m short of it (lengths of the split assumed).
      const near = zebras.filter(other => other !== zebra).map(other => { const s = along(poseAlong(other.line, polylineLength(other.line) / 2).position);
        return s === null ? null : other.style === "zebra" ? s / 2 + 0.5 : s - 1.5; });
      const open = zebra.laneIds?.length ? onRow : onRoad;
      const { strokes, reach } = zigZags(road, way, rows, p => open(p) && !crossways(p, zebra.yaw, mid, half), [...ahead, ...near].filter(s => s !== null),
        lit ? (own ? own + 0.25 : GB_HALF_M + 0.35) : undefined, p => acrossAt(p, zebra.yaw));
      add(strokes);
      // Up to 6 m a warning line may stand for the middle row (15.8.3): diagram 1004, 4 m marks 2 m apart, 6 and 3 m over
      // 40 mph (1004.1). Whole marks only, on a two-way road.
      if (zebra.width <= 6 && middle?.twoWay && reach) {
        const [mark, gap] = middle.fast ? [6, 3] : [4, 2];
        for (let s = lit ? (own ? own + 0.25 : GB_HALF_M + 0.35) : GB_HALF_M + ZIG.lead + 0.35; s + mark <= reach; s += mark + gap)
          add([rect(road, ...[way * s, way * (s + mark)].sort((a, b) => a - b), middle.across - 0.05, middle.across + 0.05)]);
      }
      if (reach) controlled.push({ mid: mid.slice(0, 2), yaw: way < 0 ? zebra.yaw + Math.PI : zebra.yaw, reach, half });
    }
    if (lit) continue;
    // A yellow globe at each end (TSM ch.6 16.2.3): 0.5 m behind the kerb, on the near side of the approach (place assumed).
    // Where the map records the beacons, those stand instead.
    if (!(marks.belisha ?? []).some(p => Math.hypot(p[0] - mid[0], p[1] - mid[1]) < half + 4)) {
      for (const side of [-1, 1]) beacons.push(road(side * GB_HALF_M * 0.8, side * (half + 0.55)));
    }
  }
  for (const [x, y] of marks.belisha ?? []) {
    if (onRoad([x, y])) unplaced.push({ kind: "belisha", id: `${x.toFixed(1)},${y.toFixed(1)}`, why: "in a simulated lane" });
    else beacons.push([x, y, null]); // on the ground
  }
  // TSM ch.5 6.3, diagram 1003.4 (size 1): a white disc 1-2.4 m across and three arrows on a 3.5-7 m circle, each about 3 m,
  // clockwise. Disc 1.6 m and circle 5 m are chosen within the ranges; the arrows' shape is simplified (assumed).
  for (const [x, y] of marks.mini_roundabout ?? []) {
    // At the height of a lane that passes, else on the ground.
    const under = lanes.map(lane => nearestStation(geometries.get(lane.id).center, [x, y]))
      .map((hit, i) => ({ ...hit, z: poseAlong(geometries.get(lanes[i].id).center, hit.s).position[2] ?? 0 })).filter(hit => hit.distance < 8).sort((a, b) => a.distance - b.distance)[0];
    const at = (r, a) => [x + r * Math.cos(a), y + r * Math.sin(a), under?.z ?? groundZ];
    for (let i = 0; i < 16; i++) add([[at(0, 0), at(0.8, i * Math.PI / 8), at(0.8, (i + 1) * Math.PI / 8)]]);
    for (let k = 0; k < 3; k++) {
      // Clockwise: the angle falls from the tail to the head; 3 m of a 2.5 m radius circle.
      const tail = k * 2 * Math.PI / 3, neck = tail - 0.95, head = tail - 1.2;
      for (let i = 0; i < 6; i++) {
        const a = tail + (neck - tail) * i / 6, b = tail + (neck - tail) * (i + 1) / 6;
        add([[at(2.36, a), at(2.36, b), at(2.64, b), at(2.64, a)]]);
      }
      add([[at(2.05, neck), at(2.5, head), at(2.95, neck)]]);
    }
  }
  // A symbol with any part in a controlled area is left out whole (15.8.17).
  const held = controlledAreas(controlled);
  for (const symbol of symbols) if (!symbol.some(points => touches([...points, points[0]], held))) add(symbol);
  return { polygons, beacons, unplaced, controlled };
}
