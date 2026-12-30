// Where road paint stops around a junction: display only, nothing here reaches the simulation.
//
// Site imports cut a road at every signal node, so one signalised junction of a divided road arrives as several nodes joined by
// short lanes: signal node (at the real stop line) - carriageway crossing - carriageway crossing - signal node. Those joining
// lanes lie inside the junction, where 設置規則 K0040014 has no lane, centre or edge lines (§165, §183: 交岔路口除外) and one stop
// line per approach (§170). Mapped crossings (§185) are painted here too, because lines must end in front of them.
import { nearestStation, polylineLength, poseAlong } from "./geometry.js";
import { crosswalkBarSpans, CROSSWALK_WIDTH_M } from "./road-markings.js";

export const ZEBRA_LENGTH_M = 4;     // length of the bars along the road; §185 allows 2-8 m (assumed inside that range)
const INTERIOR_MAX_M = 40;           // joining lanes are shorter than this between their nodes
const NEAR_JUNCTION_M = 30;          // paint between a junction and a crossing this close to it is inside the junction
const LINE_CLEARANCE_M = 0.5;        // lines end this far from the bars (§189-1 and §170 figures leave a gap; assumed)
const STUB_M = 1;
const CELL_M = 8;
const MIN_BAR_M = 2;                 // §185: a crossing is 2 to 8 m along the road (other countries: assumed)
const ARM_SIN = 0.35;                // a road within 20 degrees of an arm's heading is that arm's (assumed)
const EXTEND_M = 14;                 // lane ends are trimmed back at junctions: the carriageway goes on under the crossing

const chord = line => Math.hypot(line.at(-1)[0] - line[0][0], line.at(-1)[1] - line[0][1]);
const headingAt = (line, end) => {
  const [a, b] = end ? [line.at(-2), line.at(-1)] : [line[0], line[1]];
  return Math.atan2(b[1] - a[1], b[0] - a[0]);
};

// 左彎待轉區線 (設置規則 §184, §170): the package's boxes (closed_loop.behaviour.left_wait) as paint. Two white broken lines
// 10 cm wide, dashes and gaps 50 cm, beside the turn's path, and a stop line 35 cm (§170: 30 to 40 cm) across its front.
export function leftWaitMarks(map, boxes) {
  const lanes = new Map((map.lanes ?? []).map(lane => [lane.id, lane]));
  return boxes.flatMap(box => {
    const movement = map.movements.find(row => row.id === box.movement_id);
    if (!movement) return [];
    const half = (lanes.get(movement.incoming_lane_id)?.width_m ?? 3.5) / 2 - 0.25;  // inside the lane (assumed)
    const beside = (s, side) => {
      const { position, yaw } = poseAlong(movement.path_m, s);
      return [position[0] - Math.sin(yaw) * side, position[1] + Math.cos(yaw) * side, position[2] ?? 0];
    };
    const dashes = [-half, half].flatMap(side => Array.from({ length: Math.ceil(box.line_s_m - box.from_s_m) }, (_, i) => box.from_s_m + i)
      .map(s => [s, (s + Math.min(s + 0.5, box.line_s_m)) / 2, Math.min(s + 0.5, box.line_s_m)].map(at => beside(at, side))));
    const front = box.line_s_m + 0.175;
    return [{ dashes, stop: [beside(front, -half - 0.05), beside(front, half + 0.05)] }];
  });
}

// Node -> ids of the road pieces meeting there.
function armsAt(lanes) {
  const arms = new Map();
  for (const lane of lanes) for (const node of [lane.source_start_node, lane.source_end_node]) {
    if (node === undefined) continue;
    if (!arms.has(node)) arms.set(node, new Set());
    arms.get(node).add(lane.source_segment_id);
  }
  return arms;
}

// A test for nodes that are no junction: two road pieces meet, with no signal, rule or stop line, as where a road changes its number
// of lanes. The importer ends the lanes there and joins them by movements, as it does at a junction.
export function runsOnAt(map) {
  const lanes = map.lanes ?? [], arms = armsAt(lanes), held = new Set((map.stop_lines ?? []).map(stop => stop.lane_id));
  const ruled = new Set([...[...map.signal_groups ?? [], ...map.unsignalized_junctions ?? []].map(group => group.source_node_id),
    ...lanes.filter(lane => held.has(lane.id)).map(lane => lane.source_end_node)]);
  return node => arms.get(node)?.size === 2 && !ruled.has(node);
}

// Ids of the lanes that lie inside a junction.
export function junctionInterior(map) {
  const lanes = (map.lanes ?? []).filter(lane => lane.centerline_m?.length >= 2);
  // Signal nodes, and the junctions without one that the importer gave priority rules.
  const controlled = new Set([...map.signal_groups ?? [], ...map.unsignalized_junctions ?? []]
    .map(group => group.source_node_id).filter(id => id !== undefined && id !== null));
  if (controlled.size < 2) return new Set();
  const arms = armsAt(lanes);   // a two-armed signal node is the mapped stop line of one approach
  const crossing = node => (arms.get(node)?.size ?? 0) > 2, onRoad = node => arms.get(node)?.size === 2;
  const segmentWays = new Map();
  for (const lane of lanes) segmentWays.set(lane.source_segment_id, (segmentWays.get(lane.source_segment_id) ?? new Set()).add(lane.source_direction));
  const interior = new Set();
  for (const lane of lanes) {
    const [from, to] = [lane.source_start_node, lane.source_end_node];
    if (!controlled.has(from) || !controlled.has(to) || from === to || chord(lane.centerline_m) > INTERIOR_MAX_M) continue;
    // Leaving a crossing towards a signal node is only the way out where that signal can belong to the other direction. On a one-way
    // road it is the stop line of the next junction.
    if (onRoad(from) && crossing(to) || crossing(from) && onRoad(to) && segmentWays.get(lane.source_segment_id).size > 1) interior.add(lane.id);
  }
  // Links across the median of a divided road: they join two crossings whose one-way roads run in opposite directions, and one of
  // these has a signal node of its own on another arm. A one-way ring keeps its signals: nothing runs the other way there.
  const oneWay = new Map();
  for (const lane of lanes) {
    if (segmentWays.get(lane.source_segment_id).size > 1) continue;
    for (const [node, end] of [[lane.source_start_node, false], [lane.source_end_node, true]]) oneWay.set(node, [...(oneWay.get(node) ?? []), headingAt(lane.centerline_m, end)]);
  }
  const divided = (from, to) => (oneWay.get(from) ?? []).some(a => (oneWay.get(to) ?? []).some(b => Math.cos(a - b) < -0.82));
  const served = new Set(lanes.filter(lane => interior.has(lane.id)).flatMap(lane => [lane.source_start_node, lane.source_end_node]).filter(crossing));
  // A lane with its own stop line that comes from a junction without signals is an approach of the signal ahead, not a link.
  const held = new Set((map.stop_lines ?? []).map(stop => stop.lane_id));
  const signals = new Set((map.signal_groups ?? []).map(group => group.source_node_id));
  for (const lane of lanes) {
    const [from, to] = [lane.source_start_node, lane.source_end_node];
    if (!(held.has(lane.id) && !signals.has(from)) && from !== to && crossing(from) && crossing(to) && controlled.has(from) && controlled.has(to) && (served.has(from) || served.has(to)) && divided(from, to) &&
      chord(lane.centerline_m) < INTERIOR_MAX_M / 2) interior.add(lane.id);
  }
  return interior;
}

// A mapped crossing as bars: [{ corners, laneIds }] per carriageway plus the band each carriageway's bars cover.
// Bars run with the traffic (§185 平行行車方向), whatever angle the walking path has, and their gaps are equal from kerb to kerb.
// `paint`: another country's crossing as [across from, across to, along from, along to] (street-markings.js crossingPaint).
export const twBars = (width, bar) => crosswalkBarSpans(width, bar).map(([from, to]) => [from, to, -ZEBRA_LENGTH_M / 2, ZEBRA_LENGTH_M / 2]);
// `mapped`: the carriageway beyond the lanes as { path, width } strips; bars run on over it to the kerbs, under a lane's heading
// where there is a lane.
// `yaw`: the heading of the one arm this stretch of crossing goes over (armPieces): no other road is painted for it.
const acrossRoad = (line, pose, half) => {
  const sides = [line[0], line.at(-1)].map(p => Math.cos(pose.yaw) * (p[1] - pose.position[1]) - Math.sin(pose.yaw) * (p[0] - pose.position[0]));
  return Math.min(...sides) <= 0.3 - half && Math.max(...sides) >= half - 0.3;
};
export function zebraPlan(line, lanes, geometries, paint = twBars, mapped = [], arm = null) {
  const total = polylineLength(line), step = 0.1, count = Math.max(1, Math.round(total / step));
  const roads = [];
  const middle = poseAlong(line, total / 2).position;
  for (const lane of lanes) {
    const center = geometries.get(lane.id)?.center;
    if (!center || nearestStation(center, middle).distance > total / 2 + EXTEND_M + 4) continue;
    const [h0, h1] = [headingAt(center, false), headingAt(center, true)], a = center[0], b = center.at(-1);
    roads.push({ id: lane.id, half: (geometries.get(lane.id).width ?? 3.25) / 2, points: [[a[0] - Math.cos(h0) * EXTEND_M, a[1] - Math.sin(h0) * EXTEND_M, a[2] ?? 0],
      ...center, [b[0] + Math.cos(h1) * EXTEND_M, b[1] + Math.sin(h1) * EXTEND_M, b[2] ?? 0]] });
  }
  // Outside a line's bounding box by more than `reach` it is farther than that: a test without the walk along the line.
  const boxes = new Map(), far = (points, p, reach) => {
    let box = boxes.get(points);
    if (!box) boxes.set(points, box = points.reduce(([x0, y0, x1, y1], [x, y]) => [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)], [Infinity, Infinity, -Infinity, -Infinity]));
    return p[0] < box[0] - reach || p[1] < box[1] - reach || p[0] > box[2] + reach || p[1] > box[3] + reach;
  };
  for (const { path, width } of mapped) if (!far(path, middle, total / 2 + 4) && nearestStation(path, middle).distance <= total / 2 + 4) {
    // Only the stretch a sample can reach (all lie within total / 2 of the middle): a mapped road runs for hundreds of metres.
    const reach = total / 2 + width / 2 + 0.1, near = path.flatMap((b, i) => i && nearestStation([path[i - 1], b], middle).distance <= reach ? [i] : []);
    if (near.length) roads.push({ id: null, half: width / 2, points: path.slice(near[0] - 1, near.at(-1) + 1) });
  }
  const samples = [];
  for (let i = 0; i <= count; i++) {
    const { position: p, yaw: across } = poseAlong(line, total * i / count);
    let hit = null;
    for (const road of roads) {
      if (far(road.points, p, road.half + 0.05)) continue;
      const { s, distance } = nearestStation(road.points, p);
      // A simulated lane outranks a mapped strip.
      if (distance > road.half + 0.05 || hit && (hit.id && !road.id || Boolean(hit.id) === Boolean(road.id) && hit.distance <= distance)) continue;
      const pose = poseAlong(road.points, s);
      // Under 40 degrees it is the road beside the crossing, unless the crossing goes from one side of it to the other.
      if (Math.abs(Math.sin(pose.yaw - across)) < 0.64 && !acrossRoad(line, pose, road.half)) continue;
      if (arm !== null && Math.abs(Math.sin(pose.yaw - arm)) > ARM_SIN) continue;
      hit = { id: road.id, distance, yaw: pose.yaw, z: pose.position[2] ?? 0, square: Math.abs(Math.sin(pose.yaw - across)) };
    }
    samples.push({ p, hit });
  }
  const spans = [];
  let open = null, gap = 0;
  for (const sample of samples) {
    if (sample.hit) { (open ??= []).push(sample); gap = 0; }
    else if (open && (gap += step) > 0.8) { spans.push(open); open = null; }
  }
  if (open) spans.push(open);
  return spans.flatMap(span => {
    // The middle sample's road gives the heading, unless it meets the line 20 degrees less squarely than another of the span
    // does: a lane that bends under a crossing turns the bars with whatever part of it the middle sample fell on.
    const middle = span[span.length >> 1].hit;
    const squarest = span.reduce((best, { hit }) => hit && hit.square > best.square ? hit : best, middle);
    const mid = Math.asin(Math.min(1, squarest.square)) - Math.asin(Math.min(1, middle.square)) > 0.35 ? squarest : middle;
    const f = [Math.cos(mid.yaw), Math.sin(mid.yaw)], n = [-f[1], f[0]];
    const across = span.map(({ p }) => p[0] * n[0] + p[1] * n[1]);
    if (across.at(-1) < across[0]) { across.reverse(); span.reverse(); }
    const [u0, width] = [across[0], across.at(-1) - across[0]];
    if (width < 1.6) return [];
    const at = u => { let i = 1; while (i < across.length - 1 && across[i] < u) i++; const t = Math.max(0, Math.min(1, (u - across[i - 1]) / (across[i] - across[i - 1] || 1)));
      const [a, b] = [span[i - 1], span[i]]; return [a.p[0] + (b.p[0] - a.p[0]) * t, a.p[1] + (b.p[1] - a.p[1]) * t, (a.hit ?? b.hit ?? mid).z]; };
    const bars = paint(width).map(([from, to, s0, s1]) => {
      const c = at(u0 + (from + to) / 2), w = (to - from) / 2;
      return [[s0, -w], [s1, -w], [s1, w], [s0, w]].map(([x, y]) => [c[0] + f[0] * x + n[0] * y, c[1] + f[1] * x + n[1] * y, c[2]]);
    });
    return [{ bars, yaw: mid.yaw, width, laneIds: [...new Set(span.map(({ hit }) => hit?.id).filter(Boolean))], line: [span[0].p, ...span.slice(1, -1).filter((_, i) => i % 5 === 0).map(({ p }) => p), span.at(-1).p] }];
  });
}

// A crossing way that bends round a corner goes over several arms: its line shared out between them, halfway from one to the next.
// arms: [{ at, yaw }], where each arm is crossed and its road's heading there.
export function armPieces(line, arms) {
  const found = arms.map(arm => ({ ...arm, s: nearestStation(line, arm.at).s })).sort((a, b) => a.s - b.s), total = polylineLength(line);
  return found.map((arm, i) => {
    const from = i ? (found[i - 1].s + arm.s) / 2 : 0, to = i + 1 < found.length ? (arm.s + found[i + 1].s) / 2 : total;
    let at = 0;
    const inner = line.filter((p, k) => { at += k ? Math.hypot(p[0] - line[k - 1][0], p[1] - line[k - 1][1]) : 0; return at > from + 1e-3 && at < to - 1e-3; });
    return { yaw: arm.yaw, line: [poseAlong(line, from).position, ...inner, poseAlong(line, to).position] };
  });
}

// Whether two bars share area (more than 0.15 m deep): no axis of either separates them.
const barsMeet = (a, b) => [a, b].every(bar => bar.every((p, i) => {
  const q = bar[(i + 1) % bar.length], length = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
  const along = corners => corners.map(c => (c[0] * (p[1] - q[1]) + c[1] * (q[0] - p[0])) / length);
  const u = along(a), v = along(b);
  return Math.min(Math.max(...u), Math.max(...v)) - Math.max(Math.min(...u), Math.min(...v)) > 0.15;
}));

// The longest stretch of a bar clear of the bars already laid, along the road (corners 0 to 1); null if under MIN_BAR_M.
function clearBar(bar, laid) {
  const near = laid.filter(other => barsMeet(bar, other));
  if (!near.length) return bar;
  const count = Math.ceil(Math.hypot(bar[1][0] - bar[0][0], bar[1][1] - bar[0][1]) / 0.2);
  const at = (a, b, i) => a.map((v, k) => v + (b[k] - v) * i / count), slice = (from, to) => [at(bar[0], bar[1], from), at(bar[0], bar[1], to), at(bar[3], bar[2], to), at(bar[3], bar[2], from)];
  let best = [0, 0], from = 0;
  for (let i = 0; i < count; i++) {
    if (near.some(other => barsMeet(slice(i, i + 1), other))) from = i + 1;
    else if (i + 1 - from > best[1] - best[0]) best = [from, i + 1];
  }
  const kept = slice(...best);
  return Math.hypot(kept[1][0] - kept[0][0], kept[1][1] - kept[0][1]) >= MIN_BAR_M - 1e-6 ? kept : null;
}

// Arms a few metres from their junction, or one arm mapped twice: no two zebras share paint. The zebra with more bars is laid
// first, a later bar over one already laid is shortened, and left out under MIN_BAR_M; with under 2 bars left the zebra goes.
export function separateZebras(zebras) {
  const laid = [], kept = new Map();
  for (const zebra of zebras.toSorted((a, b) => b.bars.length - a.bars.length)) {
    const bars = zebra.bars.map(bar => clearBar(bar, laid)).filter(Boolean);
    if (bars.length < 2 && zebra.bars.length >= 2) continue;
    laid.push(...bars);
    kept.set(zebra, bars.length === zebra.bars.length && bars.every((bar, i) => bar === zebra.bars[i]) ? zebra : { ...zebra, bars });
  }
  return zebras.flatMap(zebra => kept.get(zebra) ?? []);
}

// Where a stop line is painted: at its own place, or, when it would run through the bars of a crossing, 1 m clear in front of them
// (§170), on the same lane. Null when the lane is too short for that.
export function clearStopLine(line, center, zebras, lineWidth) {
  const samples = [0.1, 0.5, 0.9].map(t => line[0].map((v, i) => v + (line.at(-1)[i] - v) * t));
  const reach = ZEBRA_LENGTH_M / 2 + lineWidth / 2;
  const hits = zebras.filter(zebra => samples.some(p => nearestStation(zebra.line, p).distance < reach));
  if (!hits.length) return line;
  if (!(center?.length >= 2)) return null;
  const middle = samples[1], at = nearestStation(center, middle).s;
  for (let s = at; s >= lineWidth; s -= 0.1) {
    const from = poseAlong(center, at), to = poseAlong(center, s);
    const moved = line.map(p => p.map((v, i) => v + (to.position[i] ?? 0) - (from.position[i] ?? 0)));
    if ([0, 0.5, 1].every(t => hits.every(zebra => nearestStation(zebra.line, moved[0].map((v, i) => v + (moved.at(-1)[i] - v) * t)).distance >= reach + 1))) return moved;
  }
  return null;
}

// A test for plan points on a painted crossing (within `margin` of it): the zebras' bars with their gaps, and the map's crosswalks.
export function crossingAreas(zebras, crosswalks = []) {
  const bands = [...zebras.filter(zebra => zebra.bars?.length).map(zebra => ({ path: zebra.line, half: Math.max(...zebra.bars.flat().map(p => nearestStation(zebra.line, p).distance)) })),
    ...crosswalks.filter(item => item.painted !== false && item.path_m?.length >= 2).map(item => ({ path: item.path_m, half: CROSSWALK_WIDTH_M / 2 }))];
  const rings = crosswalks.filter(item => item.painted !== false && item.polygon_m?.length >= 3).map(item => item.polygon_m);
  for (const band of bands) band.box = band.path.reduce(([x0, y0, x1, y1], [x, y]) => [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)], [Infinity, Infinity, -Infinity, -Infinity]);
  const inside = ([x, y], ring) => ring.reduce((hit, [ax, ay], i) => { const [bx, by] = ring.at(i - 1); return (ay > y) !== (by > y) && x < ax + (y - ay) / (by - ay) * (bx - ax) ? !hit : hit; }, false);
  // Within the width of a band, not round its ends.
  const lengths = new Map();
  const near = (path, p, reach, margin) => {
    const { s, distance } = nearestStation(path, p);
    if (distance >= reach) return false;
    if (s > 1e-6 && s < (lengths.get(path) ?? lengths.set(path, polylineLength(path)).get(path)) - 1e-6) return true;
    const [a, b] = s > 1e-6 ? [path.at(-2), path.at(-1)] : [path[1], path[0]];
    return ((p[0] - b[0]) * (b[0] - a[0]) + (p[1] - b[1]) * (b[1] - a[1])) / Math.hypot(b[0] - a[0], b[1] - a[1]) < margin;
  };
  const boxes = [...bands.map(({ box, half }) => [box, half]), ...rings.map(ring => [ring.reduce(([x0, y0, x1, y1], [x, y]) => [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)], [Infinity, Infinity, -Infinity, -Infinity]), 0])];
  // Cells of CELL_M that any crossing reaches into (with 2 m round it): most points and paint lie in none.
  const cells = new Set(), cell = v => Math.floor(v / CELL_M), key = (i, j) => (i + 32768) * 65536 + j;
  for (const [[x0, y0, x1, y1], half] of boxes) {
    for (let i = cell(x0 - half - 2); i <= cell(x1 + half + 2); i++) for (let j = cell(y0 - half - 2); j <= cell(y1 + half + 2); j++) cells.add(key(i, j));
  }
  const crossed = (p, margin = 0) => cells.has(key(cell(p[0]), cell(p[1]))) && (rings.some(ring => inside(p, ring) || margin > 0 && nearestStation([...ring, ring[0]], p).distance < margin) ||
    bands.some(({ path, half, box }) => {
      const reach = half + margin;
      return p[0] > box[0] - reach && p[1] > box[1] - reach && p[0] < box[2] + reach && p[1] < box[3] + reach && near(path, p, reach, margin);
    }));
  // Whether any segment of a line comes near a crossing at all: the rest of the road paint is not walked.
  crossed.near = points => points.some((b, k) => {
    if (!k) return false;
    const a = points[k - 1];
    for (let i = cell(Math.min(a[0], b[0])); i <= cell(Math.max(a[0], b[0])); i++) for (let j = cell(Math.min(a[1], b[1])); j <= cell(Math.max(a[1], b[1])); j++) if (cells.has(key(i, j))) return true;
    return false;
  });
  return crossed;
}

// Where the tail of a lane arrow of `length` goes: its tip `setback` m (at least `least`) before the stop line at station `stopAt`, or
// before the near edge of any crossing that lies between, since §188 puts arrows on the lane, never on a crossing. null: no room.
export function arrowTail(center, stopAt, { length, setback, least = setback }, crossed) {
  for (let at = stopAt; ;) {
    const back = Math.min(setback, at - length);
    if (back < least) return null;
    const tail = at - back - length;
    let hit = null;
    for (let s = tail; s <= at + 1e-6 && hit === null; s += 0.25) if (crossed(poseAlong(center, s).position, 1)) hit = s;
    if (hit === null) return tail;
    at = hit - 0.25;
  }
}

// The parts of a line off the crossings (`margin` clear of them).
export function offCrossings(points, crossed, margin = 0.3) {
  if (!crossed.near(points)) return [points];
  const out = [];
  let run = null, cut = false;
  const take = p => { if (!crossed(p, margin)) (run ??= []).push(p); else { cut = true; if (run) { out.push(run); run = null; } } };
  // Segment by segment: one that comes near no crossing keeps its ends, the others are sampled every 0.25 m.
  take(points[0]);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const count = crossed.near([a, b]) ? Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.25)) : 1;
    for (let k = 1; k <= count; k++) take(k === count ? b : a.map((v, j) => v + (b[j] - v) * k / count));
  }
  if (run) out.push(run);
  // What is left shorter than STUB_M reads as a speck of paint (assumed).
  return cut ? out.filter(piece => piece.length >= 2 && polylineLength(piece) >= STUB_M) : [points];
}

// Is a point in one of the controlled areas of streetMarks? Shaped like crossingAreas, for offCrossings.
export function controlledAreas(areas) {
  const boxes = areas.map(({ mid: [x, y], yaw, reach, half }) => ({ x, y, c: Math.cos(yaw), s: Math.sin(yaw), reach, half: half + 0.1, far: Math.hypot(reach, half + 0.1) }));
  const held = ([x, y]) => boxes.some(b => { const dx = x - b.x, dy = y - b.y, along = dx * b.c + dy * b.s; return along >= 0 && along <= b.reach && Math.abs(dy * b.c - dx * b.s) <= b.half; });
  held.near = points => {
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return boxes.some(b => x0 <= b.x + b.far && x1 >= b.x - b.far && y0 <= b.y + b.far && y1 >= b.y - b.far);
  };
  return held;
}

// Does any of a dash lie where `held` says? It is looked at every 0.25 m.
export function touches(points, held) {
  return points.length > 1 && held.near(points) && points.some((b, i) => {
    if (!i) return held(b);
    const a = points[i - 1], count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.25));
    return Array.from({ length: count }, (_, k) => (k + 1) / count).some(t => held([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]));
  });
}

// Road paint quads ([a-left, b-left, b-right, a-right]) with the stretches over a crossing cut out.
export function clipPaint(quads, crossed) {
  return quads.flatMap(quad => {
    const [p, q, r, s] = quad.points;
    if (quad.points.length !== 4) return [quad];
    const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t), a = mix(p, s, 0.5), b = mix(q, r, 0.5);
    const pieces = offCrossings([a, b], crossed);
    if (pieces.length === 1 && pieces[0][0] === a) return [quad];
    const along = v => Math.hypot(v[0] - a[0], v[1] - a[1]) / Math.hypot(b[0] - a[0], b[1] - a[1]);
    return pieces.map(piece => { const [t0, t1] = [along(piece[0]), along(piece.at(-1))];
      return { ...quad, points: [mix(p, q, t0), mix(p, q, t1), mix(s, r, t1), mix(s, r, t0)] }; });
  });
}

// Road paint kept out of the controlled areas: a dash goes whole, a longer stretch of line (over 6 m) is cut.
export function outsideAreas(quads, held) {
  return quads.flatMap(quad => {
    const [p, q, r, s] = quad.points, mix = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (quad.points.length !== 4) return touches(quad.points, held) ? [] : [quad];
    const line = [mix(p, s), mix(q, r)];
    return !touches(line, held) ? [quad] : Math.hypot(line[1][0] - line[0][0], line[1][1] - line[0][1]) > 6 ? clipPaint([quad], held) : [];
  });
}

// Lane id -> stations [from, to] along its centreline without longitudinal lines.
export function paintBlanks(map, geometries, interior, zebras) {
  const blanks = new Map();
  const add = (id, from, to) => { if (to > from) blanks.set(id, [...(blanks.get(id) ?? []), [from, to]]); };
  const runsOn = runsOnAt(map), endNode = new Map((map.lanes ?? []).map(lane => [lane.id, lane.source_end_node]));
  const joins = (map.movements ?? []).filter(movement => !runsOn(endNode.get(movement.incoming_lane_id)));
  const starts = new Set(joins.map(movement => movement.outgoing_lane_id)), ends = new Set(joins.map(movement => movement.incoming_lane_id));
  const entered = new Set((map.movements ?? []).map(movement => movement.outgoing_lane_id));
  const half = ZEBRA_LENGTH_M / 2 + LINE_CLEARANCE_M;
  for (const lane of map.lanes ?? []) {
    const center = geometries.get(lane.id)?.center;
    if (!center) continue;
    const length = polylineLength(center);
    if (interior.has(lane.id)) { add(lane.id, 0, length); continue; }
    for (const zebra of zebras) {
      if (!zebra.laneIds.includes(lane.id)) continue;
      let best = null;
      const total = polylineLength(zebra.line);
      for (let s = 0; s <= total; s += 0.25) {
        const hit = nearestStation(center, poseAlong(zebra.line, s).position);
        if (!best || hit.distance < best.distance) best = hit;
      }
      // Beyond a trimmed lane end the bars lie past the lane: nothing to blank except paint that reaches them.
      const [from, to] = [best.s - half, best.s + half];
      const past = best.distance;
      if (past > 1 && best.s < 0.01) { add(lane.id, 0, half - past); continue; }
      if (past > 1 && best.s > length - 0.01) { add(lane.id, length - (half - past), length); continue; }
      // A zebra goes with the junction the lane leaves; where the road only runs on into the lane, with its nearer end.
      const atStart = starts.has(lane.id) ? best.s < NEAR_JUNCTION_M : entered.has(lane.id) && best.s < length - best.s;
      add(lane.id, starts.has(lane.id) && atStart ? 0 : Math.max(0, from),
        ends.has(lane.id) && length - best.s < NEAR_JUNCTION_M && !atStart ? length : Math.min(length, to));
    }
  }
  return blanks;
}

// The parts of a line left after the blanks of the lanes it belongs to.
export function outsideBlanks(points, laneIds, blanks, geometries) {
  const rules = laneIds.filter(id => blanks.has(id)).map(id => ({ center: geometries.get(id).center, runs: blanks.get(id) }));
  if (!rules.length) return [points];
  const total = polylineLength(points), count = Math.max(1, Math.ceil(total / 0.25)), out = [];
  let run = null;
  for (let i = 0; i <= count; i++) {
    const p = poseAlong(points, total * i / count).position;
    const hidden = rules.some(({ center, runs }) => { const { s } = nearestStation(center, p); return runs.some(([a, b]) => s >= a - 1e-6 && s <= b + 1e-6); });
    if (!hidden) (run ??= []).push(p);
    else if (run) { out.push(run); run = null; }
  }
  if (run) out.push(run);
  return out.filter(piece => piece.length >= 2 && (polylineLength(piece) >= STUB_M || total < STUB_M));
}
