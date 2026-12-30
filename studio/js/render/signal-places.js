// Where vehicle signal heads and their posts stand outside Taiwan (tw-signals.js does Taiwan, with the same tools). Map data says which stop lines a
// group controls, not where the posts are, so the program fills them in by each country's rule (signal-styles.js has the sources).
// No post is put in a carriageway: every candidate is tested against lanes, movements and junction paving, and if none is clear the
// head is left out and listed in `gaps`. A post stands on the ground plane, or, beside a high road, on a bracket from the deck edge.
import { drain } from "./deferred.js";
import { inPolygon } from "../country-coarse.js";
import { densify, nearestStation, polylineLength, poseAlong } from "./geometry.js";
import { junctionFill, junctionStrips } from "./junction-paving.js";

const degrees = Math.PI / 180;
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const dot = (p, q, v) => (p[0] - q[0]) * v[0] + (p[1] - q[1]) * v[1];
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const CELL_M = 8;
const HEIGHT_NEAR_M = 2;        // how the road surfaces are filed (only speed)
const MAX_GRADE = 0.12;   // steeper than a drivable road climbs: an import artefact, not the height for a post (assumed)

// Road surfaces by height: lanes, movements and junction paving. Returns clear(point, margin, headroom): no road surface within `margin`
// of the ground point, from 3 m below it to `headroom` above (a post must not stand in a road, nor pass through a deck over it).
// clear.height(point, near): height of the nearest road surface within 3 m of `near`; clear.edge(point): the nearest road edge level with it.
// `mapped`: the mapped carriageway beyond the lanes as { path, width } strips (scenery/carriageway.js).
export const carriageway = (map, laneWidth, mapped = []) => drain(carriagewaySteps(map, laneWidth, mapped));
// The same with a pause after each junction's paving and every few hundred roads, for work spread over frames (deferred.js).
export function* carriagewaySteps(map, laneWidth, mapped = []) {
  const lanes = new Map((map.lanes ?? []).map(lane => [lane.id, lane])), strips = [], rects = [];
  const add = (path, width) => {
    if (path?.length >= 2) strips.push({ path, half: width / 2 });
  };
  for (const lane of map.lanes ?? []) add(lane.centerline_m, laneWidth(lane));
  for (const movement of map.movements ?? []) {
    const lane = lanes.get(movement.incoming_lane_id);
    add(movement.path_m, movement.width_m ?? Math.min(lane ? laneWidth(lane) : 3.25, 4.2));
  }
  for (const strip of mapped) add(strip.path, strip.width);
  for (const { strips: junction, z } of junctionStrips(map, laneWidth).values()) {
    for (const rect of junctionFill(junction)) rects.push({ rect, z });
    yield;
  }
  // Both are filed by the cells they can reach, so that a question looks at what is near it and not at the whole town. A strip is
  // filed segment by segment: a long road's bounding box holds half the map, and walking one from end to end costs as much.
  const cells = new Map(), rectCells = new Map(), cell = v => Math.floor(v / CELL_M), key = (i, j) => i * 100000 + j;
  const file = (index, n, x0, y0, x1, y1) => {
    for (let i = cell(x0); i <= cell(x1); i++) for (let j = cell(y0); j <= cell(y1); j++) {
      const list = index.get(key(i, j));
      if (!list) index.set(key(i, j), [n]); else if (list.at(-1) !== n) list.push(n);
    }
  };
  // Segment by segment: which strip each belongs to and how far along it starts, numbered in the order the roads were added.
  const segments = [];
  for (const [i, strip] of strips.entries()) {
    if (i % 200 === 199) yield;
    const { path, half } = strip, lengths = strip.lengths = [0];
    for (let k = 1; k < path.length; k++) {
      const a = path[k - 1], b = path[k], n = segments.length;
      segments.push({ strip, k, a, b, from: lengths[k - 1] });
      lengths.push(lengths[k - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
      file(cells, n, Math.min(a[0], b[0]) - half, Math.min(a[1], b[1]) - half, Math.max(a[0], b[0]) + half, Math.max(a[1], b[1]) + half);
    }
  }
  rects.forEach(({ rect: [[x0, y0], [x1, y1]] }, n) => file(rectCells, n, x0, y0, x1, y1));
  // In the order they were added: where two are as near, the first still wins.
  const filed = (index, [x, y], reach) => {
    const i0 = cell(x - reach), i1 = cell(x + reach), j0 = cell(y - reach), j1 = cell(y + reach);
    if (i0 === i1 && j0 === j1) return index.get(key(i0, j0)) ?? [];
    const found = new Set();
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (const n of index.get(key(i, j)) ?? []) found.add(n);
    return [...found].sort((a, b) => a - b);
  };
  // Where station s of a strip is, as poseAlong answers it, without walking the strip from its start.
  const positionAt = ({ path, lengths }, s) => {
    let low = 1, high = path.length - 1;
    while (low < high) { const mid = (low + high) >> 1; if (lengths[mid] >= s) high = mid; else low = mid + 1; }
    const a = path[low - 1], b = path[low], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const t = length ? Math.min(1, Math.max(0, (s - lengths[low - 1]) / length)) : 0;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * t];
  };
  // Strips whose edge may be within `reach` of the point, with the distance to their centre line and the height there. The nearest
  // point of a strip that is within reach lies on a segment filed near the point, so only those are measured (as nearestStation).
  const near = function* (point, reach) {
    let strip = null, s = 0, distance = Infinity;
    const found = () => strip && distance < strip.half + reach ? { half: strip.half, s, distance, z: positionAt(strip, s)[2], at: () => positionAt(strip, s) } : null;
    for (const n of filed(cells, point, reach)) {
      const segment = segments[n];
      if (segment.strip !== strip) {
        const held = found();
        if (held) yield held;
        strip = segment.strip; distance = Infinity;
      }
      const { a, b, from } = segment, dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
      const t = length ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (length * length))) : 0;
      const away = Math.hypot(a[0] + dx * t - point[0], a[1] + dy * t - point[1]);
      if (away < distance) { distance = away; s = from + t * length; }
    }
    const last = found();
    if (last) yield last;
  };
  const clear = (point, margin = 0, headroom = 3) => {
    const within = z => z - (point[2] ?? 0) > -3 && z - (point[2] ?? 0) < headroom;
    for (const n of filed(rectCells, point, margin)) {
      const { rect: [[x0, y0], [x1, y1]], z } = rects[n];
      if (within(z) && point[0] > x0 - margin && point[0] < x1 + margin && point[1] > y0 - margin && point[1] < y1 + margin) return false;
    }
    for (const strip of near(point, margin)) if (within(strip.z)) return false;
    return true;
  };
  // Asked at every spot a post is tried at, and nearly always beside a road: looked for close by first. What that search passes over
  // lies farther than it reaches, so a road found nearer than that is the nearest of all.
  clear.height = (point, expected) => {
    for (const reach of [HEIGHT_NEAR_M, 20]) {
      let best = null;
      for (const strip of near(point, reach)) if (Math.abs(strip.z - expected) < 3 && (!best || strip.distance < best.distance)) best = strip;
      if (best && (best.distance < reach || reach === 20)) return best.z;
    }
    return expected;
  };
  clear.edge = point => {
    let best = null;
    for (const strip of near(point, 3)) if (Math.abs(strip.z - point[2]) < 0.6 && (!best || strip.distance - strip.half < best.distance - best.half)) best = strip;
    return best && { distance: best.distance - best.half, point: best.at(), half: best.half };
  };
  return clear;
}

// A road this far above the ground plane or less has its posts planted on the ground, with a longer shaft (assumed).
export const PLANTED_MAX_M = 1.5;
// What holds a post whose foot is at `point`: true where its shaft reaches the ground plane; beside a higher road, within 0.5 m more than
// the kerb clearance (assumed), the deck edge its bracket starts from; else false, and the post may not stand there (it would hang in the air).
export function footing(clear, point, groundZ, kerbClear) {
  if (point[2] - groundZ <= PLANTED_MAX_M) return true;
  const edge = clear.edge(point);
  if (!edge || edge.distance > kerbClear + 0.5) return false;
  const [x, y] = edge.point, gap = Math.hypot(point[0] - x, point[1] - y), inner = Math.max(0, edge.half - 0.1) / (gap || 1);
  return [x + (point[0] - x) * inner, y + (point[1] - y) * inner, point[2]];
}

// stops: [{ groupId, stopId, yaw, mid, line, laneId }] -> approaches of one direction, lanes ordered left to right.
export function groupApproaches(stops, roadZ = (point, expected) => expected) {
  const approaches = [];
  for (const stop of stops) {
    const found = approaches.find(item => {
      const u = [Math.cos(item.yaw), Math.sin(item.yaw)], n = [-u[1], u[0]];
      return Math.abs(wrap(item.yaw - stop.yaw)) < 25 * degrees && item.stops.some(other => Math.abs((stop.mid[2] ?? 0) - (other.mid[2] ?? 0)) < 3 && Math.abs(dot(stop.mid, other.mid, u)) < 6 && Math.abs(dot(stop.mid, other.mid, n)) < 14);
    });
    if (found) found.stops.push(stop);
    else approaches.push({ yaw: stop.yaw, stops: [stop] });
  }
  for (const approach of approaches) {
    const u = [Math.cos(approach.yaw), Math.sin(approach.yaw)], n = [-u[1], u[0]];
    const origin = [0, 1, 2].map(k => approach.stops.reduce((sum, stop) => sum + (stop.mid[k] ?? 0), 0) / approach.stops.length);
    const lat = point => dot(point, origin, n), along = point => dot(point, origin, u);
    approach.stops.sort((a, b) => lat(b.mid) - lat(a.mid));
    const grade = approach.stops.reduce((sum, stop) => sum + (stop.grade ?? 0), 0) / approach.stops.length;
    const ends = approach.stops.flatMap(stop => [stop.line[0], stop.line.at(-1)]).map(lat);
    Object.assign(approach, { u, n, origin, lat, along, leftEdge: Math.max(...ends), rightEdge: Math.min(...ends),
      // The height is the road's there, looked for where the approach's own grade leads (a slope or a ramp, not the road above or below),
      // and never farther from the stop line's than a drivable road would climb.
      at: (s, t) => {
        const point = [origin[0] + u[0] * s + n[0] * t, origin[1] + u[1] * s + n[1] * t], climb = 0.3 + MAX_GRADE * Math.hypot(s, t);
        return [...point, clamp(roadZ(point, origin[2] + clamp(grade, -MAX_GRADE, MAX_GRADE) * s), origin[2] - climb, origin[2] + climb)];
      },
      groups: [...Map.groupBy(approach.stops, stop => stop.groupId)].map(([groupId, stops]) => ({ groupId, stops })) });
  }
  return approaches;
}

// lane id -> its movement straight on (exit within 35 degrees of `yaw`), if any.
export function straightOn(map, yaw) {
  const lanes = new Map((map.lanes ?? []).map(lane => [lane.id, lane])), from = Map.groupBy(map.movements ?? [], movement => movement.incoming_lane_id);
  const heading = path => Math.atan2(path.at(-1)[1] - path.at(-2)[1], path.at(-1)[0] - path.at(-2)[0]);
  const straight = lane => (from.get(lane) ?? []).find(movement => {
    const out = lanes.get(movement.outgoing_lane_id);
    return out?.centerline_m?.length >= 2 && Math.abs(wrap(heading(out.centerline_m.slice(0, 2)) - yaw)) < 35 * degrees;
  });
  return straight;
}

// How far beyond the stop line the far side of the junction is: where the through movement reaches its exit road, or, where there is
// no through movement (the stem of a T), where a march straight ahead leaves the road. null if neither is found within 80 m.
export function farSide(map, approach, interior, clear) {
  const lanes = new Map((map.lanes ?? []).map(lane => [lane.id, lane])), straight = straightOn(map, approach.yaw);
  const exits = [];
  for (const stop of approach.stops) {
    let movement = straight(stop.laneId), out = null;
    for (let hops = 0; movement && hops < 8; hops++) {
      out = lanes.get(movement.outgoing_lane_id);
      if (!interior.has(out.id)) break;
      movement = straight(out.id);
    }
    if (movement && out) exits.push(approach.along(out.centerline_m[0]));
  }
  if (exits.length) return Math.max(...exits);
  let last = null;
  for (let s = 0.5; s <= 80; s += 0.5) {
    if (!clear(approach.at(s, 0))) last = s;
    else if (last >= 4 && s - last >= 2) return last;   // road ending under 4 m ahead is the lane's own end, not a crossing road (assumed)
  }
  return null;
}

// First clear spot with a footing from lateral `start`, stepping sideways (side +1 = the driver's left), over `alongs` (preferred first);
// `allow(point, lat)` refuses spots the caller has its own reason against.
export function spot(context, approach, alongs, start, side, reach = 40, allow = () => true) {
  const { clear, style, groundZ, headroom } = context;
  let best = null;
  for (const along of alongs) {
    for (let out = 0; out <= reach && (!best || out + Math.abs(along - alongs[0]) * 0.5 < best.cost); out += 0.25) {
      const lat = start + side * (style.kerbClear + out), point = approach.at(along, lat);
      if (!clear(point, style.kerbClear - 0.05, headroom) || !allow(point, lat)) continue;
      const foot = footing(clear, point, groundZ, style.kerbClear);
      if (!foot) continue;
      best = { point, along, lat, cost: out + Math.abs(along - alongs[0]) * 0.5, ...(foot !== true && { bracket: foot }) };
      break;
    }
  }
  return best;
}

// A post on the kerb at the first of `alongs`. Where the stop line is at the junction mouth, stepping sideways there runs down the
// crossing road, so more than 8 m out counts as no kerb and the post moves back to the line or before it (stations assumed; recorded in
// `fallbacks`). Off-side posts and far poles may stand up to 14 m out, past two oncoming lanes (assumed).
export const kerbSpot = (context, approach, alongs, start, side, allow) =>
  spot(context, approach, alongs, start, side, 8, allow) ?? spot(context, approach, [1, 0, -1, -2.5, -4, -6], start, side, 8, allow);

// Faces for the groups of one approach on one post: side by side, stepping away from the road (side as in spot), in the order of
// their lanes: on a left kerb the leftmost group is the farthest out.
function kerbPost(plan, approach, place, side, style, band, low = false) {
  const post = { base: place.point, bracket: place.bracket, yaw: approach.yaw, low, faces: approach.groups.map((group, i) => {
    const out = side > 0 ? approach.groups.length - 1 - i : i;
    const [x, y] = approach.at(place.along, place.lat + side * out * ((style.board?.width ?? style.face.case[1]) + 0.04));
    return { groupId: group.groupId, stopId: group.stops[0].stopId, base: [x, y, place.point[2]], line: band ? bandLine(approach, group) : null };
  }) };
  plan.posts.push(post);
  return post;
}

// Whether a head at `point` stands behind one of `posts` for a driver of the approach waiting 3 m back: within 0.5 m of the line of
// sight, a case and its post (assumed). Only heads within 30 degrees ahead are looked for (TSM ch.6 §3.4.2).
const BEHIND_M = 0.5;
function behind(approach, point, posts) {
  return approach.stops.some(stop => {
    const eye = approach.at(approach.along(stop.mid) - 3, approach.lat(stop.mid)), to = [point[0] - eye[0], point[1] - eye[1]], d = Math.hypot(...to);
    if ((to[0] * approach.u[0] + to[1] * approach.u[1]) / d < Math.cos(30 * degrees)) return false;
    return posts.some(post => {
      const v = [post.base[0] - eye[0], post.base[1] - eye[1]], along = (v[0] * to[0] + v[1] * to[1]) / d;
      return Math.hypot(post.base[0] - point[0], post.base[1] - point[1]) > 1 && along > 2 && along < d - 1 && Math.abs(v[0] * to[1] - v[1] * to[0]) / d < BEHIND_M;
    });
  });
}
export const bandLine = (approach, group) => {
  const ends = group.stops.flatMap(stop => [stop.line[0], stop.line.at(-1)]).sort((a, b) => approach.lat(a) - approach.lat(b));
  return [ends[0], ends.at(-1)];
};

export const note = (list, approach, head, why) => list.push({ approach: approach.stops[0].stopId, head, ...(why && { why }) });

// The way a group's lanes go: straight on where any does, else the side its movements turn to.
function turnOf(map, lanes, group, yaw) {
  if (group.stops.some(stop => straightOn(map, yaw)(stop.laneId))) return "through";
  const turns = (map.movements ?? []).filter(movement => group.stops.some(stop => stop.laneId === movement.incoming_lane_id))
    .map(movement => lanes.get(movement.outgoing_lane_id)?.centerline_m).filter(line => line?.length >= 2)
    .map(line => wrap(Math.atan2(line[1][1] - line[0][1], line[1][0] - line[0][0]) - yaw));
  return turns.filter(turn => turn > 0).length * 2 >= turns.length ? "left" : "right";
}
// Which lamp an arrow hangs under.
const ARROW_UNDER = { left: "green", through: "yellow", right: "red" };

const BUILDERS = {
  // Generic stand-in: one post per approach on the kerb of the side traffic drives on.
  other(plan, approach, context) {
    const { style, left } = context;
    const side = left ? 1 : -1;
    const place = kerbSpot(context, approach, [0, 1, 2.5], left ? approach.leftEdge : approach.rightEdge, side);
    if (place) kerbPost(plan, approach, place, side, style, true);
    else note(plan.gaps, approach, "kerb");
    if (place && place.along < 0) note(plan.fallbacks, approach, "kerb", "before the stop line");
  },
  GB(plan, approach, context) {
    const { style, clear, map, interior } = context;
    // No head goes inside a mapped building. An approach left without a primary by that takes the nearest free kerb on either
    // side, up to 20 m along from the stop line (the reach is assumed).
    const free = point => !context.walls.some(ring => inPolygon(point[0], point[1], ring));
    const first = (allow = free) => kerbSpot(context, approach, [2.5, 1.5, 3.5, 4.5], approach.leftEdge, 1, allow);
    const alongs = [2.5, ...Array.from({ length: 41 }, (_, i) => (i % 2 ? -1 : 1) * Math.ceil(i / 2))];
    const atKerb = first(), primary = atKerb ?? spot(context, approach, alongs, approach.leftEdge, 1, 14, free) ?? spot(context, approach, alongs, approach.rightEdge, -1, 14, free);
    if (primary) Object.assign(kerbPost(plan, approach, primary, 1, style, true), { again: first, approach, side: 1 });
    else note(plan.gaps, approach, "primary");
    if (primary && !atKerb) note(plan.fallbacks, approach, "primary", "no free nearside kerb at the stop line: the nearest free kerb spot (reach assumed)");
    if (primary && primary.along < 1.5) note(plan.fallbacks, approach, "primary", "less than 1.5 m past the stop line (§3.1.2)");
    // §3.1.3 and §3.4.2: the second head on the right, far side where it stays within 50 m and 30 degrees of a driver waiting 3 m back.
    const far = farSide(map, approach, interior, clear);
    const inSight = place => Math.hypot(place.along, place.lat) <= 50 && Math.abs(Math.atan2(place.lat, place.along + 3)) <= 30 * degrees;
    const onFar = (allow = free) => far === null || far > 49 ? null : spot(context, approach, [far + 1, far + 3, far + 5], approach.rightEdge, -1, 14, allow);
    const offside = (allow = free) => spot(context, approach, [2.5, 1.5, 3.5, 4.5], approach.rightEdge, -1, 14, allow) ?? spot(context, approach, [1, 0, -1, -2.5, -4, -6], approach.rightEdge, -1, 14, allow);
    const beyond = onFar();
    let second = beyond && inSight(beyond) ? beyond : null;
    // §3.1.4: otherwise a duplicate primary on the off side: beyond the oncoming lanes where there is no island.
    if (!second) {
      second = offside();
      if (second && second.along < 1.5) note(plan.fallbacks, approach, "second", "duplicate primary less than 1.5 m past the stop line");
      // No kerb within reach on the off side: keep the far-side head although it is off the line of sight.
      if (!second && beyond && Math.hypot(beyond.along, beyond.lat) <= 50) { second = beyond; note(plan.fallbacks, approach, "second", "far side outside 30 degrees (§3.1.6)"); }
    }
    if (second && (!primary || Math.hypot(second.point[0] - primary.point[0], second.point[1] - primary.point[1]) > 1)) {
      const again = allow => { const other = onFar(allow); return other && inSight(other) ? other : offside(allow); };
      Object.assign(kerbPost(plan, approach, second, -1, style, !primary), { again, approach, side: -1 });
    }
    else note(plan.gaps, approach, "second");
  },
  // Japan: one three-lamp head an approach, over the road beyond the junction on an arm from the far kerb of the side traffic drives
  // on (up to 70 m off, assumed), and one on a short arm at the near kerb (where each stands is assumed). A group with no way straight on beside one that has
  // it is a turn or ahead phase of its own: an arrow lamp under the head (施行規則 別表第一の二), lit only while that group is green
  // and the round lamps are not, since a round green already lets every way go (施行令 art. 2).
  JP(plan, approach, context) {
    const { style, clear, map, interior, left } = context;
    const side = left ? 1 : -1, edge = left ? approach.leftEdge : approach.rightEdge, far = farSide(map, approach, interior, clear);
    const straight = straightOn(map, approach.yaw), lanes = new Map((map.lanes ?? []).map(lane => [lane.id, lane]));
    const head = approach.groups.find(group => group.stops.some(stop => straight(stop.laneId)))
      ?? approach.groups.reduce((a, b) => b.stops.length > a.stops.length ? b : a);
    const arrows = approach.groups.filter(group => group !== head).map(group => ({ group, arrow: turnOf(map, lanes, group, approach.yaw) }));
    const face = lamps => ({ groupId: lamps.group.groupId, stopId: lamps.group.stops[0].stopId });
    const put = (place, into, line) => {
      // Over the road from the kerb: far enough to hang over the near lane, never past the other edge.
      const reach = Math.min(into, Math.max(1, Math.abs(approach.leftEdge - approach.rightEdge) - 0.5));
      const lat = place.lat - side * (reach + style.kerbClear);
      const base = [...approach.at(place.along, lat).slice(0, 2), place.point[2]];
      const faces = [{ ...face({ group: head }), base, line: line ? bandLine(approach, head) : null }];
      for (const { group, arrow } of arrows) {
        const [, offset, height] = style.face.lamps.find(([lamp]) => lamp === ARROW_UNDER[arrow]);
        faces.push({ ...face({ group }), roundGroupId: head.groupId, base, line: line ? bandLine(approach, group) : null,
          face: { ...style.face, arrow, case: [style.face.case[0], 0.36, 0.36], lamps: [["green", offset, height - style.arrowDrop_m]] } });
      }
      plan.posts.push({ base: place.point, bracket: place.bracket, yaw: approach.yaw, arm: lat - place.lat, faces });
    };
    const near = kerbSpot(context, approach, [0.5, 1.5, -1], edge, side);
    const beyond = far === null || far > 70 ? null : spot(context, approach, [far + 1.5, far + 3, far + 5, far], edge, side, 14);
    if (beyond) put(beyond, 2.2, !near);
    else note(plan.gaps, approach, "far");
    if (near) put(near, 0.7, true);
    else note(plan.gaps, approach, "near");
  },
  // §4D: a mast arm on the far side. §4D.05 ¶1 A: two faces for the through movement, or where the approach has none, for its major turn
  // (taken as the group with the most lanes: assumed); not one per lane. Only from 45 mph does ¶7 with table 4D-1 recommend as many as
  // through lanes, from three lanes on. Any other group (a turn with its own phase) has one face. At least 8 ft apart (§4D.07).
  US(plan, approach, context) {
    const { style, clear, map, interior } = context;
    const found = farSide(map, approach, interior, clear);
    // Where no far side is found (a road that ends), or it is nearer than 40 ft (a mid-block crossing), the faces go to 40 ft.
    // Beyond 180 ft they stay at 180 ft and a near-side face is added on a post at the kerb (§4D.08 ¶1 A2).
    const along = clamp(found ?? style.farMin, style.farMin, style.farMax);
    if (found === null) note(plan.fallbacks, approach, "far", "no far side found: faces at 40 ft");
    if (found !== null && found > style.farMax) note(plan.fallbacks, approach, "far", "far side beyond 180 ft: near-side face added");
    const faces = [], straight = straightOn(map, approach.yaw), lanes = new Map((map.lanes ?? []).map(lane => [lane.id, lane]));
    const through = approach.groups.filter(group => group.stops.some(stop => straight(stop.laneId)));
    const main = through.length ? through : [approach.groups.reduce((a, b) => b.stops.length > a.stops.length ? b : a)];
    const mid = main.flatMap(group => group.stops.map(stop => approach.lat(stop.mid))), wide = [Math.max(...mid), Math.min(...mid)];
    // Table 4D-1 counts through lanes: a turn-only lane in the through movement's group adds no face.
    const throughLanes = main.flatMap(group => group.stops).filter(stop => !through.length || straight(stop.laneId)).length;
    const count = Math.max(2, main.length, approach.stops.some(stop => lanes.get(stop.laneId)?.speed_limit_mps >= 20.1) ? throughLanes : 0);   // 45 mph
    const gap = Math.max(style.faceSpacing, (wide[0] - wide[1]) / (count - 1)), first = (wide[0] + wide[1]) / 2 + gap * (count - 1) / 2;
    for (const group of approach.groups) {
      const at = main.indexOf(group);
      const lats = at < 0 ? [group.stops.reduce((sum, stop) => sum + approach.lat(stop.mid), 0) / group.stops.length]
        : Array.from({ length: count }, (_, i) => i).filter(i => Math.min(main.length - 1, Math.floor(i * main.length / count)) === at).map(i => first - i * gap);
      faces.push(...lats.map((lat, i) => ({ group, lat, first: i === 0 })));
    }
    faces.sort((a, b) => b.lat - a.lat);
    for (let i = 1; i < faces.length; i++) faces[i].lat = Math.min(faces[i].lat, faces[i - 1].lat - style.faceSpacing);
    // The pole on the far right; where that has no clear spot, on the far left with the arm reaching back. Every station from 40 to 180 ft
    // is tried, those from the far side outwards first. Only then the arm goes to the near side, so that the two faces are never lost.
    const stations = [along], nearby = [0.5, 1.5, 2.5, -1, -3];
    for (let s = along + 1; s <= style.farMax; s++) stations.push(s);
    for (let s = along - 1; s >= style.farMin; s--) stations.push(s);
    const right = Math.min(approach.rightEdge, faces.at(-1).lat), leftmost = Math.max(approach.leftEdge, faces[0].lat);
    let pole = null, side = 0, isNear = false;
    for (const [alongs, start, towards] of [[stations, right, -1], [stations, leftmost, 1], [nearby, right, -1], [nearby, leftmost, 1]]) {
      pole = spot(context, approach, alongs, start, towards, 14);
      if (pole) { side = towards; isNear = alongs === nearby; break; }
    }
    if (pole) {
      const lats = faces.map(face => face.lat);
      plan.posts.push({ base: pole.point, bracket: pole.bracket, yaw: approach.yaw, arm: (side < 0 ? Math.max(...lats) : Math.min(...lats)) - pole.lat,
        faces: faces.map(face => ({ groupId: face.group.groupId, stopId: face.group.stops[0].stopId, base: [...approach.at(pole.along, face.lat).slice(0, 2), pole.point[2]], line: face.first ? bandLine(approach, face.group) : null })) });
      if (isNear) note(plan.fallbacks, approach, "far", "no clear pole spot 40-180 ft on: mast arm on the near side, against §4D.08");
    } else note(plan.gaps, approach, "far");
    if (pole && !isNear && found !== null && found > style.farMax) {
      const near = spot(context, approach, [0.5, 1.5, -1, -3], approach.rightEdge, -1);
      if (near) kerbPost(plan, approach, near, -1, style, false, true);
      else note(plan.gaps, approach, "near");
    }
  },
};

// What every country's rule works with: the approaches of `stops` (as in groupApproaches) and the context of spot() and farSide().
export function signalContext(map, stops, { style, laneWidth, interior, groundZ, mapped, buildings }) {
  const clear = carriageway(map, laneWidth, mapped), lanes = new Map((map.lanes ?? []).map(lane => [lane.id, lane]));
  const headroom = Math.max(...style.face.lamps.map(lamp => lamp[2])) + 1.5;   // head, arm and a deck's thickness above the foot
  // Each lane's grade over its last 10 m.
  const graded = stops.map(stop => {
    const path = lanes.get(stop.laneId)?.centerline_m;
    if (!(path?.length >= 2)) return stop;
    const length = polylineLength(path), back = Math.min(10, length);
    return { ...stop, grade: back > 0 ? ((path.at(-1)[2] ?? 0) - (poseAlong(path, length - back).position[2] ?? 0)) / back : 0 };
  });
  return { approaches: groupApproaches(graded, clear.height),
    context: { map, style, interior, clear, groundZ, headroom, walls: (buildings ?? []).filter(building => !(building.min_height > headroom)).map(building => building.footprint), left: map.import_metadata?.driving_side === "left" } };
}

// stops as in groupApproaches -> { posts: [{ base, yaw, arm?, faces: [{ groupId, stopId, base, line }] }], gaps, fallbacks }.
// gaps: heads left out; fallbacks: heads placed where the country's rule could not be followed.
// arm: signed metres the post's arm reaches towards the driver's left (negative: right).
export function planSignals(map, stops, { country, ...options }) {
  const plan = { posts: [], gaps: [], fallbacks: [] };
  if (!stops.length) return plan;
  const { approaches, context } = signalContext(map, stops, options);
  for (const approach of approaches) (BUILDERS[country] ?? BUILDERS.other)(plan, approach, context);
  // A head another post stands before is moved, once every post is in, to the next spot of its own rule that is seen and hides none.
  for (const post of plan.posts.filter(item => item.again)) {
    const others = plan.posts.filter(item => item !== post);
    if (!post.faces.some(face => behind(post.approach, face.base, others))) continue;
    const place = post.again(point => !context.walls.some(ring => inPolygon(point[0], point[1], ring)) && !behind(post.approach, point, others) && others.every(item => !item.approach || !behind(item.approach, item.base, [{ base: point }])));
    if (!place) { note(plan.fallbacks, post.approach, post.side > 0 ? "primary" : "second", "stands behind another post"); continue; }
    const moved = kerbPost({ posts: [] }, post.approach, place, post.side, context.style, post.faces.some(face => face.line));
    Object.assign(post, { base: moved.base, bracket: moved.bracket, faces: moved.faces });
  }
  for (const post of plan.posts) { delete post.again; delete post.approach; delete post.side; }
  return plan;
}
