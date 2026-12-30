// Longitudinal pavement markings for lane edges, after Taiwan's 道路交通標誌標線號誌設置規則 (K0040014, as amended
// 2026-03-11 / 民國115年3月11日), https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040014&flno=<article>:
//   §165 分向限制線: double solid yellow, lines and gap 10 cm each; no crossing.
//   §181 行車分向線: yellow dashed, 4 m dash, 6 m gap, 10 cm wide; on roadways 6 m wide or more, and on 5-6 m ones at
//        crests, curves under 120 m radius or 400+ veh/day. A 5-6 m road gets it where the map says so (see
//        centreLineRuns): a curve is measured from the lane centreline; a crest only when a lane declares
//        `crest: true` (never inferred); volume only when a lane carries `daily_volume_vpd`.
//   §182 車道線: white dashed, 4 m dash, 6 m gap, 10 cm wide.
//   §183 路面邊線: white solid, 15 cm, marks the shoulder or the outer edge of the roadway.
//   §167 禁止變換車道線: both-sided form is double solid white, "線型尺寸與分向限制線同" (10 cm lines and gap).
// Paint colours are rendering choices (no source). Lane-change zones (map.lane_change_zones) are painted on top by
// the scene builder and keep their own styles.
//
// A lane may override the derived lines (sandbox lane extension, drawn only; no engine reads it):
//   left_marking:  a MARKING_SPEC style or "none", or a list [{ style, from_m, to_m }] of runs by station along the
//                  lane centreline. A line between same-direction lanes belongs to the right-hand lane's left edge;
//                  a centre line shared with an opposite lane is painted once, from whichever lane sets it (the
//                  lower id when both do).
//   right_marking: the same, for a right edge that is the roadway edge (no adjacent_right_id).
// Optional §181 inputs for 5-6 m two-way roads (a sandbox lane extension; nothing fills them yet, the road builder's
// compiler will later write daily_volume_vpd):
//   crest:            true on either lane of an opposite pair declares the road a crest along its whole length.
//   daily_volume_vpd: vehicles per day using that lane; the road's volume is the sum over the two opposite lanes.
//                     400 or more draws the line along the whole road.
// Maps imported from OpenStreetMap carry no neighbour links; their lines follow imported-lines.js.
import { busSetbacks } from "./bus-lane-marks.js";
import { nearestStation, poseAlong, polylineLength, slicePolyline } from "./geometry.js";
import { LANE_LINE_BEFORE_STOP_M, SOLID_BEFORE_STOP_M, beforeStop, centreMarking, edgeMarking, importedNeighbours, laneLineMarking, medianLanes, paintRules } from "./imported-lines.js";

export const MARKING_SPEC = {
  centre_dashed: { color: "yellow", width: 0.10, dash: [4, 6], source: "§181" },
  centre_double: { color: "yellow", width: 0.10, gap: 0.10, dash: null, source: "§165" },
  lane_dashed: { color: "white", width: 0.10, dash: [4, 6], source: "§182" },
  edge: { color: "white", width: 0.15, dash: null, source: "§183" },
  lane_double_solid: { color: "white", width: 0.10, gap: 0.10, dash: null, source: "§167" },
  // A single solid yellow centre line: no article for it was read (§166's one-way no-overtaking line is solid beside
  // dashed), so it has no source; the 10 cm width is assumed from the §165 stroke (needs source).
  centre_solid: { color: "yellow", width: 0.10, dash: null, source: null },
  // Along a median (分向島): single solid yellow on each side, at least 10 cm from the island.
  median_solid: { color: "yellow", width: 0.10, inset: 0.20, dash: null, source: "§165" },
  fast_slow: { color: "white", width: 0.10, dash: null, source: "§183-1" },
  // Great Britain (Traffic Signs Manual ch. 5, diagram numbers) and the United States (MUTCD §3A.04): see imported-lines.js.
  gb_lane: { color: "white", width: 0.10, dash: [1, 5], source: "TSM 1005" },
  gb_lane_fast: { color: "white", width: 0.10, dash: [2, 7], source: "TSM 1005.1" },
  gb_centre: { color: "white", width: 0.10, dash: [2, 4], source: "TSM 1008" },
  gb_centre_fast: { color: "white", width: 0.10, dash: [3, 6], source: "TSM 1008.1" },
  gb_warning: { color: "white", width: 0.10, dash: [4, 2], source: "TSM 1004" },
  gb_warning_fast: { color: "white", width: 0.10, dash: [6, 3], source: "TSM 1004.1" },
  // Bus lane boundary (diagram 1049A): 250 mm, 300 mm where the limit is 40 mph or more (TSM ch.3 9.3.2).
  gb_bus: { color: "white", width: 0.25, dash: null, source: "TSM 1049A" },
  gb_bus_wide: { color: "white", width: 0.30, dash: null, source: "TSM 1049A" },
  us_lane: { color: "white", width: 0.10, dash: [3.05, 9.14], source: "MUTCD 3A.04" },
  // Japan, 標識令 別表第四 and 第六: widths and marks within its ranges (imported-lines.js).
  jp_centre: { color: "white", width: 0.15, dash: null, source: "標識令 205" },
  jp_centre_dashed: { color: "white", width: 0.12, dash: [5, 5], source: "標識令 205" },
  jp_lane: { color: "white", width: 0.12, dash: [5, 5], source: "標識令 206" },
  jp_lane_solid: { color: "white", width: 0.12, dash: null, source: "標識令 109" },
  // §189-1 穿越虛線: white dashed, 0.15 or 0.30 m wide, 1 m dash, 2 m gap, between main-line and merging lanes (used
  // for map.lane_change_zones drawn as dashed merges; the wider of the two permitted widths).
  merge_dashed: { color: "white", width: 0.30, dash: [1, 2], source: "§189-1" },
};
const DOUBLE_STYLES = new Set(["centre_double", "lane_double_solid"]);

// Transverse markings, same regulation (articles at the URL above):
//   §170 停止線: white solid, 0.30-0.40 m wide (應 for lines new or repainted after 2025-06-30); the upper value is used.
export const STOP_LINE = { width: 0.40, source: "§170" };
//   §185 枕木紋行人穿越道: bars 0.40 m wide, gaps 0.40-0.80 m and the same throughout one crossing.
export const CROSSWALK_BAR = { width: 0.40, minGap: 0.40, maxGap: 0.80, source: "§185" };
//   §191 機慢車左(右)轉待轉區: a white rectangle outlined with a 0.15 m line (no fill).
export const TURN_BOX_LINE = { color: "white", width: 0.15, source: "§191" };

// Bar positions [from, to] (m) along a crossing of the given length: 0.40 m bars with equal gaps inside the §185 range,
// half a gap at each end. The pitch aims at a 0.50 m gap (a rendering choice inside the range) and is moved into the
// range when the length forces it (any length of 1.6 m or more fits; shorter ones keep one bar).
export function crosswalkBarSpans(length, bar = CROSSWALK_BAR) {
  const { width, minGap, maxGap } = bar;
  const most = Math.floor(length / (width + minGap));
  const fewest = Math.ceil(length / (width + maxGap));
  const count = Math.max(1, Math.min(most, Math.max(fewest, Math.round(length / (width + 0.5)))));
  const pitch = length / count;
  return Array.from({ length: count }, (_, i) => [(i + 0.5) * pitch - width / 2, (i + 0.5) * pitch + width / 2]);
}

// §188 指向線 (https://law.moj.gov.tw/LawClass/LawGetFile.ashx?FileId=0000286287&lan=C, figures in cm): every arrow is
// 500 cm long with a 20 cm stem; the straight arrow's head is 260 cm long and 90 cm wide (fig. 1). Overall widths:
// curved arrow 120 (fig. 2), through + one turn 165 (fig. 3), left + right 220 (fig. 4), through + both 230 (fig. 5).
// The turn heads are 220 cm long (fig. 2). Simplified outline: the figures' curved turn stems (R200/R120) are drawn as
// a straight head tilted toward the turn, tilted until the overall width matches the figure; the 90 cm head base of
// fig. 1 is reused for the turn heads (the curved figures' head base was not transcribed).
const ARROW = { length: 5.0, stem: 0.20, head: 2.6, headWidth: 0.9, turnHead: 2.2 };
const ARROW_WIDTHS = { "through": 0.90, "left": 1.20, "right": 1.20, "right,through": 1.65, "left,through": 1.65, "left,right": 2.20, "left,right,through": 2.30 };

function arrowAt(turns, tilt) {
  const polygons = [];
  const through = turns.includes("through");
  const base = ARROW.length - ARROW.turnHead * Math.cos(tilt);
  if (through) polygons.push([[ARROW.length - ARROW.head, ARROW.headWidth / 2], [ARROW.length - ARROW.head, -ARROW.headWidth / 2], [ARROW.length, 0]]);
  for (const side of ["left", "right"]) {
    if (!turns.includes(side)) continue;
    const sign = side === "left" ? 1 : -1;
    const normal = [-sign * Math.sin(tilt), Math.cos(tilt)];
    const half = ARROW.headWidth / 2;
    polygons.push([[base + normal[0] * half, normal[1] * half], [base - normal[0] * half, -normal[1] * half],
      [ARROW.length, sign * ARROW.turnHead * Math.sin(tilt)]]);
  }
  const stemTop = through ? ARROW.length - ARROW.head : base;
  return { polygons, stems: [[[0, 0], [stemTop, 0]]], stemWidth: ARROW.stem };
}

function arrowWidth(arrow) {
  const l = [...arrow.polygons.flat().map(point => point[1]), ARROW.stem / 2, -ARROW.stem / 2];
  return Math.max(...l) - Math.min(...l);
}

export const CROSSWALK_WIDTH_M = 3;

// Japan, 標識令 別表第六 進行方向 (204), figure 322 (m): 5 m long, 0.15 stem; the straight head 2.5 long and 0.45 wide (2.2 over a
// turn head); a turn head is a 2.2 m blade reaching 0.6 to its side. Outline read from the figure, as convex pieces.
function jpArrow(turns) {
  const through = turns.includes("through"), sides = ["left", "right"].filter(side => turns.includes(side));
  const half = 0.075, polygons = [];
  if (through) {
    const neck = sides.length ? 2.8 : 2.5;
    polygons.push([[neck, 0.225], [neck, -0.225], [5, 0]]);
  }
  const drop = through ? 2.5 : 0; // under the straight head
  for (const side of sides) {
    const k = side === "left" ? 1 : -1, piece = points => polygons.push(points.map(([s, l]) => [s - drop, k * l]));
    piece([[3.3, half], [3.44, 0.27], [4.12, 0.27], [3.87, -half], [3.3, -half]]);
    piece([[2.8, 0.29], [4.0, 0.61], [3.44, 0.27]]);
    piece([[3.44, 0.27], [4.0, 0.61], [4.12, 0.27]]);
    piece([[4.12, 0.27], [4.0, 0.61], [5.0, 0.26]]);
  }
  const top = through ? (sides.length ? 2.8 : 2.5) : 3.3;
  return { polygons, stems: [[[0, 0], [top, 0]]], stemWidth: 2 * half };
}

// Arrow outline in its own frame ([s along the lane from the arrow's tail, l to the left]) for a set of turns.
export function laneArrow(turns, rules = null) {
  if (rules === "JP") return turns.length ? jpArrow(turns) : null;
  const key = [...new Set(turns)].sort().join(",");
  const target = ARROW_WIDTHS[key];
  if (!target) return null;
  if (key === "through") return arrowAt(["through"], 0);
  let [lo, hi] = [0, Math.PI / 2];
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (arrowWidth(arrowAt(key.split(","), mid)) < target) lo = mid; else hi = mid;
  }
  return arrowAt(key.split(","), (lo + hi) / 2);
}

// Turns an incoming lane with a stop line may take, from the heading change of each of its movements (right-hand
// traffic: right is clockwise). Lanes without a stop line or movements get none.
export function laneArrowTurns(map, laneId) {
  if (!(map.stop_lines ?? []).some(stop => stop.lane_id === laneId)) return [];
  const lanes = new Map((map.lanes ?? []).map(lane => [lane.id, lane]));
  const end = line => Math.atan2(line.at(-1)[1] - line.at(-2)[1], line.at(-1)[0] - line.at(-2)[0]);
  const start = line => Math.atan2(line[1][1] - line[0][1], line[1][0] - line[0][0]);
  const turns = new Set();
  for (const movement of map.movements ?? []) {
    if (movement.incoming_lane_id !== laneId) continue;
    const a = lanes.get(laneId)?.centerline_m;
    const b = lanes.get(movement.outgoing_lane_id)?.centerline_m;
    if (!(a?.length >= 2 && b?.length >= 2)) continue;
    const delta = Math.atan2(Math.sin(start(b) - end(a)), Math.cos(start(b) - end(a)));
    turns.add(Math.abs(delta) < Math.PI / 4 ? "through" : delta < 0 ? "right" : "left");
  }
  return [...turns].sort();
}
// §181: a 行車分向線 is required from this roadway width.
export const CENTRE_LINE_MIN_ROAD_WIDTH_M = 6;

// §181 conditions that let a 5-6 m roadway carry the line.
export const CENTRE_LINE_NARROW_MIN_ROAD_WIDTH_M = 5;
export const CENTRE_LINE_CURVE_RADIUS_M = 120;
export const CENTRE_LINE_VOLUME_VPD = 400;
// 假設 (no source): curvature is read from the centreline after dropping vertices closer than this to the last kept one,
// so a densely sampled or jittery polyline does not read as a tight curve. A tessellated arc with chords of at least
// this length is measured exactly (radius = chord / (2 sin(turn / 2))).
const CURVE_MIN_SPACING_M = 8;

// Station runs [{ from_m, to_m }] along a polyline (horizontal arc length) where the radius at a vertex is under
// maxRadius. A vertex's run spans from the middle of the segment before it to the middle of the segment after it.
export function curveRuns(points, maxRadius = CENTRE_LINE_CURVE_RADIUS_M) {
  if (!(points?.length >= 3)) return [];
  const kept = [{ p: points[0], s: 0 }];
  let s = 0;
  for (let i = 1; i < points.length; i++) {
    s += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    const last = kept.at(-1);
    if (s - last.s >= CURVE_MIN_SPACING_M) kept.push({ p: points[i], s });
  }
  // The end point always closes the line; a closing segment shorter than the spacing replaces the vertex before it.
  if (kept.at(-1).s < s) {
    if (s - kept.at(-1).s < CURVE_MIN_SPACING_M && kept.length > 1) kept.pop();
    kept.push({ p: points.at(-1), s });
  }
  const spans = [];
  for (let i = 1; i < kept.length - 1; i++) {
    const [a, b, c] = [kept[i - 1], kept[i], kept[i + 1]];
    const [ux, uy] = [b.p[0] - a.p[0], b.p[1] - a.p[1]];
    const [vx, vy] = [c.p[0] - b.p[0], c.p[1] - b.p[1]];
    const [lu, lv] = [Math.hypot(ux, uy), Math.hypot(vx, vy)];
    if (!(lu > 0 && lv > 0)) continue;
    const turn = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const radius = Math.min(lu, lv) / (2 * Math.sin(Math.abs(turn) / 2));
    if (radius < maxRadius) spans.push([(a.s + b.s) / 2, (b.s + c.s) / 2]);
  }
  const out = [];
  for (const [from, to] of spans) {
    if (out.length && from <= out.at(-1).to_m + 1e-9) out.at(-1).to_m = Math.max(out.at(-1).to_m, to);
    else out.push({ from_m: from, to_m: to });
  }
  return out;
}

// left_marking runs that paint the §181 line on a 5-6 m road, or null when nothing in the map calls for it. `lane` is
// the lane that paints the shared centre line, `partner` its opposite lane (or null), length the lane's length (m).
export function centreLineRuns(lane, partner, length) {
  const style = "centre_dashed";
  const volume = [lane, partner].reduce((sum, item) => sum + (Number.isFinite(item?.daily_volume_vpd) ? item.daily_volume_vpd : 0), 0);
  if (lane.crest === true || partner?.crest === true || volume >= CENTRE_LINE_VOLUME_VPD) return [{ style, from_m: 0, to_m: length }];
  const curves = curveRuns(lane.centerline_m, CENTRE_LINE_CURVE_RADIUS_M).map(run => ({ style, ...run }));
  return curves.length ? curves : null;
}

// Two edges are one painted line when they lie within this distance and run opposite ways.
const SHARED_EDGE_M = 0.35;
const CELL_M = 6;

function heading(points, i) {
  const a = points[Math.max(0, i - 1)];
  const b = points[Math.min(points.length - 1, i + 1)];
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
}

// Split a polyline into consecutive runs by a per-point label; neighbouring runs share their boundary point.
function runs(points, labels) {
  const out = [];
  let start = 0;
  for (let i = 1; i <= points.length; i++) {
    if (i < points.length && labels[i] === labels[start]) continue;
    const end = Math.min(points.length - 1, i);
    if (end > start) out.push({ label: labels[start], points: points.slice(start, end + 1) });
    start = i;
  }
  return out;
}

// For each lane, the lane whose left edge runs along its own left edge in the opposite direction, point by point.
// `side`: which edge faces oncoming traffic ("right" where traffic keeps left).
function oppositeLeftEdges(lanes, geometries, side = "left") {
  const grid = new Map();
  const key = (x, y) => `${Math.floor(x / CELL_M)},${Math.floor(y / CELL_M)}`;
  for (const lane of lanes) {
    const left = geometries.get(lane.id)?.[side];
    if (!left) continue;
    left.forEach(point => {
      const cell = key(point[0], point[1]);
      if (!grid.has(cell)) grid.set(cell, new Set());
      grid.get(cell).add(lane.id);
    });
  }
  const result = new Map();
  for (const lane of lanes) {
    const left = geometries.get(lane.id)?.[side];
    if (!left) continue;
    const labels = left.map((point, i) => {
      const [cx, cy] = [Math.floor(point[0] / CELL_M), Math.floor(point[1] / CELL_M)];
      const direction = heading(left, i);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const otherId of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (otherId === lane.id) continue;
          const other = geometries.get(otherId)[side];
          const near = nearestStation(other, point);
          if (near.distance > SHARED_EDGE_M) continue;
          const pose = poseAlong(other, near.s);
          if (Math.abs(pose.position[2] - (point[2] ?? 0)) > 1) continue;
          const otherDirection = [Math.cos(pose.yaw), Math.sin(pose.yaw)];
          if (direction[0] * otherDirection[0] + direction[1] * otherDirection[1] < -0.8) return otherId;
        }
      }
      return null;
    });
    // A single unmatched point between matched ones (a sampling gap at a joint) belongs to the shared edge.
    for (let i = 1; i < labels.length - 1; i++) if (labels[i] === null && labels[i - 1] !== null && labels[i + 1] !== null) labels[i] = labels[i - 1];
    result.set(lane.id, labels);
  }
  return result;
}

// Roadway width across a pair of opposite lanes: both lanes plus their shoulders.
const roadWidth = (a, b, geometries) =>
  geometries.get(a.id).width + geometries.get(b.id).width + (a.shoulder_right_m ?? 0) + (b.shoulder_right_m ?? 0);

// Returns { lines: [{ points, style, offset }], shoulders: [{ laneId, width }] }. style is a MARKING_SPEC key; offset
// (m, positive to the left of the points' direction) places each line of a double line.
// Lanes a planned line belongs to (a symbol key: it is not part of the plan's plain data).
export const LINE_LANES = Symbol("lanes of a line");

// unmarkedWays: Set of source way ids mapped without lane lines.
export function planLaneMarkings(map, geometries, { unmarkedWays = null } = {}) {
  const lanes = (map.lanes ?? []).filter(lane => geometries.has(lane.id));
  const byId = new Map(lanes.map(lane => [lane.id, lane]));
  const imported = lanes.some(lane => lane.source_segment_id !== undefined && lane.source_lane_index !== undefined);
  const leftHand = map.import_metadata?.driving_side === "left", rules = imported ? paintRules(map) : null;
  const neighbours = imported ? importedNeighbours(lanes, geometries) : new Map();
  const medians = imported ? medianLanes(lanes, neighbours, geometries, leftHand ? "right" : "left") : new Set();
  const tails = imported ? { stop: beforeStop(lanes, map.stop_lines, SOLID_BEFORE_STOP_M), slow: beforeStop(lanes, map.stop_lines, LANE_LINE_BEFORE_STOP_M),
    bus: rules === "GB" ? busSetbacks(map, geometries) : null } : null;
  const isImported = lane => imported && lane.source_segment_id !== undefined && lane.source_lane_index !== undefined;
  const opposite = oppositeLeftEdges(lanes, geometries, leftHand && imported ? "right" : "left");
  const lines = [];
  const shoulders = [];
  let laneIds = []; // lanes the lines being added belong to
  const centre = (points, style) => {
    if (DOUBLE_STYLES.has(style)) {
      const half = (MARKING_SPEC[style].width + MARKING_SPEC[style].gap) / 2;
      lines.push({ points, style, offset: half, [LINE_LANES]: laneIds }, { points, style, offset: -half, [LINE_LANES]: laneIds });
    } else if (MARKING_SPEC[style]) lines.push({ points, style, offset: MARKING_SPEC[style].inset ? (leftHand ? 1 : -1) * MARKING_SPEC[style].inset : 0, [LINE_LANES]: laneIds });
  };
  // An override on part (`piece`) of one of a lane's edges (`edge`); list runs are by centreline station, mapped to the
  // edge through the nearest edge point and clipped to the piece.
  const paint = (marking, piece, edge, geometry) => {
    if (!Array.isArray(marking)) { centre(piece, marking); return; }
    const station = s => nearestStation(edge, poseAlong(geometry.center, s).position).s;
    const [lo, hi] = [nearestStation(edge, piece[0]).s, nearestStation(edge, piece.at(-1)).s];
    for (const run of marking) {
      const [s0, s1] = [Math.max(lo, station(run.from_m)), Math.min(hi, station(run.to_m))];
      if (s1 > s0 + 1e-6) centre(slicePolyline(edge, s0, s1), run.style);
    }
  };
  // An imported lane: the line toward its left neighbour, the centre line where an opposite lane touches, the roadway edges.
  const importedLines = (lane, geometry) => {
    // lane_markings=no in the map: no lane or centre lines; the edge lines stay.
    const near = neighbours.get(lane.id) ?? {}, length = polylineLength(geometry.center), bare = unmarkedWays?.has(lane.source_way_id);
    const [innerSide, outerSide] = leftHand ? ["right", "left"] : ["left", "right"];
    if (near.left && !bare) {
      laneIds = [lane.id, near.left];
      paint(lane.left_marking ?? laneLineMarking(rules, lane, byId.get(near.left), tails, length), geometry.left, geometry.left, geometry);
    }
    if (!near[innerSide]) for (const run of runs(geometry[innerSide], opposite.get(lane.id))) {
      const other = run.label === null ? null : byId.get(run.label);
      laneIds = other ? [lane.id, other.id] : [lane.id];
      if (!other) paint(edgeMarking(rules, lane, medians.has(lane.id)), run.points, geometry[innerSide], geometry);
      else if (lane.id < other.id && !bare) paint(centreMarking(rules, lane, other, tails, length, Math.max(lane.source_lane_count ?? 1, other.source_lane_count ?? 1), roadWidth(lane, other, geometries)), run.points, geometry[innerSide], geometry);
    }
    laneIds = [lane.id];
    if (!near[outerSide]) {
      paint(edgeMarking(rules, lane, false), geometry[outerSide], geometry[outerSide], geometry);
      if (lane.shoulder_right_m > 0) shoulders.push({ laneId: lane.id, width: lane.shoulder_right_m });
    }
  };
  for (const lane of lanes) {
    const geometry = geometries.get(lane.id);
    laneIds = [lane.id];
    if (isImported(lane)) { importedLines(lane, geometry); continue; }
    // Left edge: centre line where an opposite lane shares it (painted once, by the lower id), a lane line toward a
    // same-direction neighbour, otherwise the roadway edge.
    if (lane.adjacent_left_id && byId.has(lane.adjacent_left_id)) {
      laneIds = [lane.id, lane.adjacent_left_id];
      if (lane.left_marking !== undefined) paint(lane.left_marking, geometry.left, geometry.left, geometry);
      else lines.push({ points: geometry.left, style: "lane_dashed", offset: 0, [LINE_LANES]: laneIds });
    } else {
      for (const run of runs(geometry.left, opposite.get(lane.id))) {
        laneIds = run.label === null ? [lane.id] : [lane.id, run.label];
        if (run.label === null) {
          if (lane.left_marking !== undefined) paint(lane.left_marking, run.points, geometry.left, geometry);
          else lines.push({ points: run.points, style: "edge", offset: 0, [LINE_LANES]: laneIds });
          continue;
        }
        const other = byId.get(run.label);
        if (lane.left_marking !== undefined || other.left_marking !== undefined) {
          // Painted by the lane that sets the override (the lower id when both do).
          if (lane.left_marking !== undefined && (other.left_marking === undefined || lane.id < run.label)) {
            paint(lane.left_marking, run.points, geometry.left, geometry);
          }
          continue;
        }
        if (lane.id > run.label) continue;
        // Sandbox two-way roads declare their opposite lane: drivers may cross the centre to pass, so it is the
        // dashed 行車分向線 where the road is wide enough. Opposite lanes that merely meet (junction approaches,
        // imported maps) are never crossed by the engines: double yellow.
        const declared = byId.get(lane.opposite_lane_id) ?? byId.get(other.opposite_lane_id);
        if (!declared) { centre(run.points, "centre_double"); continue; }
        const pair = declared === other ? lane : byId.get(declared.opposite_lane_id) ?? lane;
        const width = roadWidth(pair, declared, geometries);
        if (width >= CENTRE_LINE_MIN_ROAD_WIDTH_M) { centre(run.points, "centre_dashed"); continue; }
        // 5-6 m: only where a crest, a curve under 120 m radius or the volume is described (§181).
        if (width < CENTRE_LINE_NARROW_MIN_ROAD_WIDTH_M) continue;
        const runs181 = centreLineRuns(lane, other, polylineLength(geometry.center));
        if (runs181) paint(runs181, run.points, geometry.left, geometry);
      }
    }
    // Right edge: shared with a same-direction neighbour (painted from its side), otherwise the roadway edge, with
    // the shoulder beyond it when the lane has one.
    laneIds = [lane.id];
    if (lane.adjacent_right_id && byId.has(lane.adjacent_right_id)) continue;
    if (lane.right_marking !== undefined) paint(lane.right_marking, geometry.right, geometry.right, geometry);
    else lines.push({ points: geometry.right, style: "edge", offset: 0, [LINE_LANES]: laneIds });
    if (lane.shoulder_right_m > 0) shoulders.push({ laneId: lane.id, width: lane.shoulder_right_m });
  }
  return { lines, shoulders };
}
