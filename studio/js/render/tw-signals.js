// Where Taiwanese scenes show their vehicle signals: display only, the simulation reads the signal groups and never these posts.
// Map data says which stop lines a group controls, not where its posts stand, so the posts are filled in by the program from
// 道路交通標誌標線號誌設置規則 §221: a direction has one face at the far side on the left, at least 10 m from the near stop line, and a
// near-side face close to the stop line; more faces only on a very wide road, where the authority finds them necessary. One face per lane
// belongs to lane control signals (車道管制號誌, §220 ¶1(3)), which these are not. One mast arm stands at the kerb of every signalled stop
// line: its front carries the near face, its back is the far-left position of the opposite approach, whose face hangs there. Where no
// opposite approach shares the junction (a T, a one-way road), or a face on its arm would not fit or would be under 10 m on, the far-left faces
// have a post of their own. No post stands inside a mapped building, where the surroundings are loaded.
import { bandLine, farSide, note, signalContext, spot, straightOn } from "./signal-places.js";
import { HORIZONTAL_FACE } from "./signal-lamps.js";
import { densify } from "./geometry.js";
import { countryData, inPolygon, whichCountry } from "../countries/index.js";

const FAR_MIN_M = 10;      // §221 ¶1(1)
const OPPOSITE_M = 15;     // the opposite stop line stands at most this far past the far side of the junction (crossing and setback, assumed)
const LINK_M = 40;         // signal and priority nodes this close on one road piece are one junction (junction-paint.js's joining lanes)
const FACE_STEP_M = 1.4;   // between the faces of two groups on one arm
const STYLE = { kerbClear: 0.9, face: HORIZONTAL_FACE };   // post from the kerb (assumed)
const degrees = Math.PI / 180;

// Taiwan with Penghu, Kinmen and Matsu, from the origin of the map's local frame.
// Whether Taiwan's mast arms and faces stand here.
export const inTaiwan = map => countryData(whichCountry(map).code).mastArms;

const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const armReach = (across, least = 2.6) => Math.min(9, Math.max(least, across * 0.7));
const POLE_SHARE_M = 3;     // poles nearer than this are one (assumed)
const POLE_JOIN_M = 2.5;  // columns nearer than this read as one pole twice: one carries both arms (assumed)
const SIGHT_BACK_M = 2.5;   // a near face no farther before its line than this is ahead of a driver waiting 3 m back (as in GB's test)

// Which junction each approach crosses, from the map's own topology: the nodes of its movements, followed through lanes inside a junction,
// with the controlled nodes a short road piece joins counted as one. Returns approach -> Set of names; empty where the map names none.
function junctions(map, interior) {
  const parent = new Map(), root = node => { while (parent.has(node)) node = parent.get(node); return node; };
  const controlled = new Set([...map.signal_groups ?? [], ...map.unsignalized_junctions ?? []].map(group => group.source_node_id));
  for (const lane of map.lanes ?? []) {
    const { source_start_node: a, source_end_node: b, centerline_m: path } = lane;
    if (!controlled.has(a) || !controlled.has(b) || !(path?.length >= 2) || Math.hypot(path.at(-1)[0] - path[0][0], path.at(-1)[1] - path[0][1]) > LINK_M) continue;
    if (root(a) !== root(b)) parent.set(root(a), root(b));
  }
  const from = Map.groupBy(map.movements ?? [], movement => movement.incoming_lane_id);
  const of = approach => {
    const names = new Set(), seen = new Set(), todo = approach.stops.map(stop => stop.laneId);
    while (todo.length) {
      const lane = todo.pop();
      if (seen.has(lane)) continue;
      seen.add(lane);
      for (const movement of from.get(lane) ?? []) {
        if (movement.source_node_id !== undefined) names.add(movement.source_node_id);
        if (interior.has(movement.outgoing_lane_id)) todo.push(movement.outgoing_lane_id);
      }
    }
    return names;
  };
  of.root = root;
  return of;
}

// How far on the junction's own paths still cross this road: a post nearer than that stands inside the junction.
function extent(map, mine, approach) {
  let far = 0;
  for (const movement of map.movements ?? []) {
    if (!mine.has(movement.source_node_id)) continue;
    for (const point of densify(movement.path_m, 1)) {
      const lat = approach.lat(point);
      if (lat >= approach.rightEdge && lat <= approach.leftEdge && Math.abs((point[2] ?? 0) - approach.origin[2]) < 3) far = Math.max(far, approach.along(point));
    }
  }
  return far;
}

// Whether two mast arms as drawn meet: crossing in plan, or nearer than their two radii (0.075 m each), at heights within that.
function crosses(a, b) {
  if (Math.abs(a.base[2] - b.base[2]) >= 0.3) return false;
  // Arms of one column meet at it; elsewhere they may still cross.
  const root = arm => arm.column ?? arm.base, joined = Math.hypot(root(a)[0] - root(b)[0], root(a)[1] - root(b)[1]) < 0.01;
  const drawn = ({ base, yaw, reach, column, elbow }) => { const end = [base[0] - Math.sin(yaw) * (reach + 0.75), base[1] + Math.cos(yaw) * (reach + 0.75)];
    return column ? [[column, elbow], [elbow, end]] : [[base, end]]; };
  const turn = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const off = (v, from, to) => { const dx = to[0] - from[0], dy = to[1] - from[1], k = Math.max(0, Math.min(1, ((v[0] - from[0]) * dx + (v[1] - from[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(v[0] - from[0] - k * dx, v[1] - from[1] - k * dy); };
  return drawn(a).some(([p, q]) => drawn(b).some(([r, t]) => turn(p, q, r) * turn(p, q, t) < 0 && turn(r, t, p) * turn(r, t, q) < 0 ||
    !joined && Math.min(off(p, r, t), off(q, r, t), off(r, p, q), off(t, p, q)) < 0.15));
}

// The pipe of an arm as drawn: at the height of its heads, in line with them, ending at the case of the outermost one. It rises
// from the post in a quarter bend, or is clamped straight to a post that other arms share or whose first head leaves no room to bend.
// Photographs show both. [假設] the bend's radius. Where another arm's head is in the way it runs over that and comes down to its own
// [假設]. -> { path: [[x, y, z]], bent, raised, post: height of the post's top over the base, free: the straight stretch before the
// first head }
const HALF_CASE_M = HORIZONTAL_FACE.housing[1] / 2, BEND_M = 0.9, RAISE_M = 0.5, DROP_M = 0.6;
// Whether the level line from a to b at the heads' height runs through one of these heads, visors and pipe radius included.
function throughHead(a, b, faces) {
  const [deep] = HORIZONTAL_FACE.housing, front = -HORIZONTAL_FACE.depth - HORIZONTAL_FACE.hood[1] - 0.1;
  return faces.some(({ base, yaw }) => Math.abs(base[2] + HORIZONTAL_FACE.height - a[2]) < 0.4 && Array.from({ length: 101 }, (_, n) => [0, 1].map(k => a[k] + (b[k] - a[k]) * n / 100 - base[k])).some(([x, y]) => {
    const forward = x * Math.cos(yaw) + y * Math.sin(yaw), left = -x * Math.sin(yaw) + y * Math.cos(yaw);
    return forward > front && forward < deep / 2 + 0.1 && Math.abs(left) < HALF_CASE_M + 0.1;
  }));
}
export function armPipe(arm, arms) {
  const { base, yaw, reach, column } = arm, height = HORIZONTAL_FACE.height, out = [-Math.sin(yaw), Math.cos(yaw)];
  const at = (left, up) => [base[0] + out[0] * left, base[1] + out[1] * left, base[2] + up];
  // One head a place: of two back to back the one squarer to the arm. A head turned to its own approach takes the pipe in at its end all the same.
  const heads = [];
  for (const face of arm.faces) {
    const left = (face.base[0] - base[0]) * out[0] + (face.base[1] - base[1]) * out[1], along = Math.cos((face.yaw ?? yaw) - yaw), sign = Math.sign(along) || 1;
    const head = { left, square: Math.abs(along), end: way => [face.base[0] - Math.sin(face.yaw ?? yaw) * sign * way, face.base[1] + Math.cos(face.yaw ?? yaw) * sign * way, base[2] + height] };
    const same = heads.findIndex(other => Math.abs(other.left - left) < 0.5);
    if (same < 0) heads.push(head); else if (head.square > heads[same].square) heads[same] = head;
  }
  heads.sort((a, b) => a.left - b.left);
  const inner = 0.03 - HALF_CASE_M, room = (heads[0]?.left ?? reach) + inner;
  const ends = heads.length ? heads.flatMap((head, i) => i + 1 < heads.length ? [head.end(inner), head.end(-inner)] : [head.end(inner)]) : [at(reach, height)];
  const root = column ? [column[0], column[1], column[2] + height] : at(0, height);
  // A head planned in the very place of one of its own cannot be passed over.
  const others = arms.filter(other => other !== arm).flatMap(other => other.faces).filter(face => !arm.faces.some(own => Math.hypot(own.base[0] - face.base[0], own.base[1] - face.base[1]) < 0.9));
  const long = Math.hypot(ends[0][0] - root[0], ends[0][1] - root[1]), raised = long > 2 * DROP_M && throughHead(root, ends[0], others), up = raised ? RAISE_M : 0;
  const lift = ([x, y, z]) => [x, y, z + up], down = raised ? [lift(ends[0].map((v, k) => v + (root[k] - v) * DROP_M / long))] : [];
  const free = from => raised ? [ends[0], ends[0]] : [from, ends[0]];   // no name plate on a raised one
  if (column || room < 0.35 || arms.some(other => other.column === base)) return { path: [lift(root), ...down, ...ends], bent: false, raised, post: height + up + 0.35, free: free(root) };
  const r = Math.min(BEND_M, room - 0.05 - (raised ? DROP_M : 0)), bend = Array.from({ length: 9 }, (_, k) => k / 8 * Math.PI / 2);
  return { path: [...bend.map(a => at(r - r * Math.cos(a), height + up - r + r * Math.sin(a))), ...down, ...ends], bent: true, raised, post: height + up - r, free: free(at(r, height)) };
}

// stops: every signalled stop line, as in signal-places.js groupApproaches -> { arms: [{ base, yaw, reach, bracket?, faces: [{ groupId, stopId,
// base, yaw, line, position: "near" | "far-left" }] }], gaps, fallbacks }. One face per signal group and position, however many lanes it has.
// buildings: [{ footprint: [[x, y]], min_height? }] of the surroundings (osm-scenery.js), or none.
export function planTaiwan(map, stops, { laneWidth, interior, groundZ, buildings, mapped }) {
  const plan = { arms: [], gaps: [], fallbacks: [] };
  if (!stops.length) return plan;
  const { approaches, context } = signalContext(map, stops, { style: STYLE, laneWidth, interior, groundZ, mapped });
  const junction = junctions(map, interior), names = new Map(approaches.map(approach => [approach, junction(approach)]));
  // A corner has one pole: an arm that would stand beside another's hangs from that one, so much longer (to the 9 m of armReach),
  // where its faces still do there what they should (`fits`).
  const addArm = (place, yaw, reach, fits, own) => {
    const make = (at, long) => ({ base: at.base ?? at.point, yaw, reach: long, faces: [], ...(at.bracket && { bracket: at.bracket }), ...(own && { approach: own }) });
    const apart = arm => Math.hypot(arm.base[0] - place.point[0], arm.base[1] - place.point[1]);
    const shared = plan.arms.filter(arm => apart(arm) < POLE_SHARE_M && Math.abs(arm.base[2] - place.point[2]) < 0.3)
      .map(pole => make(pole, Math.min(9, reach + apart(pole)))).find(arm => fits(arm) && !plan.arms.some(other => crosses(arm, other)));
    const arm = shared ?? make(place, reach);
    plan.arms.push(arm);
    return arm;
  };
  // Faces side by side from the arm's tip towards its post, in the order of their lanes. An arm that points to the driver's right (a far
  // face, or a near one from the left kerb) has its tip rightmost, so it is filled from the rightmost group. base: null where the arm is full.
  const slots = (arm, approach, position, rightward = position !== "near") => {
    const taken = arm.faces?.filter(face => face.position === position).length ?? 0;
    return (rightward ? approach.groups.toReversed() : approach.groups).map((group, i) => {
      const left = arm.reach - FACE_STEP_M * (taken + i);
      return { group, base: left < 0.9 ? null : [arm.base[0] - Math.sin(arm.yaw) * left, arm.base[1] + Math.cos(arm.yaw) * left, arm.base[2] ?? 0] };
    });
  };
  // §221 ¶1(1) is about the face, which hangs out along its arm and on a skewed one comes nearer than the post: metres on from each stop line.
  const farEnough = (approach, base) => approach.stops.every(stop => (base[0] - stop.mid[0]) * Math.cos(stop.yaw) + (base[1] - stop.mid[1]) * Math.sin(stop.yaw) > FAR_MIN_M - 0.05);
  const hang = (arm, approach, position, rightward) => {
    for (const { group, base } of slots(arm, approach, position, rightward)) {
      const why = !base ? "no room on the arm" : position !== "near" && !farEnough(approach, base) && "under 10 m on";
      if (why) { plan.gaps.push({ approach: group.stops[0].stopId, head: position, why }); continue; }
      arm.faces.push({ groupId: group.groupId, stopId: group.stops[0].stopId, base, yaw: approach.yaw, line: position === "near" ? bandLine(approach, group) : null, position });
    }
  };
  // A building part raised over the whole head does not stand in the post's way.
  const walls = (buildings ?? []).filter(building => !(building.min_height > context.headroom)).map(({ footprint }) => ({ footprint,
    x0: Math.min(...footprint.map(p => p[0])), x1: Math.max(...footprint.map(p => p[0])), y0: Math.min(...footprint.map(p => p[1])), y1: Math.max(...footprint.map(p => p[1])) }));
  const open = ([x, y]) => !walls.some(w => x >= w.x0 && x <= w.x1 && y >= w.y0 && y <= w.y1 && inPolygon(x, y, w.footprint));
  // Nor does a face hang inside one, where a post clear of it may reach in with its arm.
  const faced = (arm, approach, position, rightward) => slots(arm, approach, position, rightward).every(slot => !slot.base || open(slot.base));
  // Spots whose arm would cross one already standing are passed over, unless there is no other.
  const uncrossed = find => {
    const free = find(arm => !plan.arms.some(other => crosses(arm, other)));
    if (free) return free;
    const place = find(() => true);
    return place && { ...place, meets: true };
  };
  // §221 ¶2: close to the stop line, on either kerb. At or just past the line on the right; else the nearest spot by spot()'s cost within
  // SIGHT_BACK_M before it, on the right kerb and then on the left one with the arm reaching back. Only where neither has one does the post
  // step farther back, station by station on either kerb, out of a waiting driver's sight. (The order is assumed.)
  const inSight = [0, -0.5, -1, -1.5, -2, -SIGHT_BACK_M], farBack = [-3, -3.5, -4, -5, -6];
  for (const approach of approaches) {
    let strict = true;
    const kerb = (start, side, alongs, yaw, reach, fits) => {
      const clear = (point, lat) => open(point) && (!strict || faced({ base: point, yaw, reach: reach(lat) }, approach, "near", side > 0));
      const place = spot(context, approach, alongs, start, side, 8, (point, lat) => clear(point, lat) && fits({ base: point, yaw, reach: reach(lat) }));
      return place && { ...place, yaw, reach: reach(place.lat), rightward: side > 0 };
    };
    const right = [approach.rightEdge, -1], left = [approach.leftEdge, 1];
    const onRight = (alongs, fits) => kerb(...right, alongs, approach.yaw, lat => armReach(approach.leftEdge - lat), fits);
    const onLeft = (alongs, fits) => kerb(...left, alongs, wrap(approach.yaw + Math.PI), lat => armReach(lat - approach.rightEdge), fits);
    const search = () => uncrossed(fits => onRight([0, 0.5, 1], fits) ?? onRight(inSight, fits) ?? onLeft([0, 0.5, 1, ...inSight.slice(1)], fits)
      ?? farBack.reduce((found, along) => found ?? onRight([along], fits) ?? onLeft([along], fits), null));
    let place = search();
    if (!place) { strict = false; place = search(); }
    if (!place) { note(plan.gaps, approach, "near"); continue; }
    if (Math.abs(place.along) > 1) note(plan.fallbacks, approach, "near", `no clear kerb at the stop line: post ${Math.abs(place.along)} m before it`);
    if (place.meets) note(plan.fallbacks, approach, "near", "arm meets another: no other spot");
    if (place.rightward) note(plan.fallbacks, approach, "near", "no clear right kerb: post on the left");
    // A near face stays in a waiting driver's sight, no farther back than its own spot would be.
    const sighted = arm => approach.along(arm.base) >= Math.min(place.along, 0) - 0.5 && approach.along(arm.base) <= 1.5 && slots(arm, approach, "near", place.rightward).every(slot => slot.base) && faced(arm, approach, "near", place.rightward);
    hang(addArm(place, place.yaw, place.reach, sighted, !place.rightward && approach), approach, "near", place.rightward);
  }
  const near = plan.arms.filter(arm => arm.approach);
  for (const approach of approaches) {
    const found = farSide(map, approach, interior, context.clear) ?? FAR_MIN_M, mine = names.get(approach), roots = new Set([...mine].map(junction.root));
    const edge = Math.max(found, extent(map, mine, approach));
    // An opposite arm faces a road that goes straight on into it: none across the stem of a T.
    const straight = straightOn(map, approach.yaw), through = approach.stops.some(stop => straight(stop.laneId));
    let best = null, nearest = Infinity;
    for (const other of near) {
      if (other.approach === approach || Math.abs(wrap(other.yaw - approach.yaw - Math.PI)) > 35 * degrees || Math.abs(other.approach.origin[2] - approach.origin[2]) > 3) continue;
      const ahead = approach.along(other.base), left = approach.lat(other.base) - approach.leftEdge;
      if (ahead <= 0 || left < 0 || left > 45 || ahead + left * 0.2 >= nearest) continue;
      // A node in common proves the junction however far the arm is; a short link between nodes, or no names at all, needs the distance too.
      const theirs = [...names.get(other.approach)], shared = theirs.some(name => mine.has(name));
      if (mine.size && (!through || !theirs.some(name => roots.has(junction.root(name))))) continue;
      if (!shared && ahead > edge + OPPOSITE_M) continue;
      nearest = ahead + left * 0.2;
      best = other;
    }
    // Only the nearest opposite arm is the far side of this junction: a farther one is another junction's. It takes all the faces or none,
    // so that they keep the order of their lanes.
    const takes = arm => slots(arm, approach, "far-left").every(slot => slot.base && farEnough(approach, slot.base) && open(slot.base));
    if (best && takes(best)) { hang(best, approach, "far-left"); continue; }
    // A post of its own is as far on for every face it can hold; more groups than the longest arm holds leave the rest recorded.
    let strict = true;
    const clears = arm => slots(arm, approach, "far-left").every(slot => !slot.base || farEnough(approach, slot.base) && (!strict || open(slot.base)));
    const from = Math.max(FAR_MIN_M, edge);
    // Seen from the other side of the junction: the arm reaches back towards this driver's right, no farther than its faces need where no
    // oncoming road lies between.
    const yaw = wrap(approach.yaw + Math.PI), reach = lat => armReach(lat - approach.leftEdge, 1.2 + FACE_STEP_M * (approach.groups.length - 1));
    const search = () => uncrossed(fits => spot(context, approach, Array.from({ length: 9 }, (_, i) => from + i), approach.leftEdge, 1, 30, (point, lat) => open(point) && clears({ base: point, yaw, reach: reach(lat) }) && fits({ base: point, yaw, reach: reach(lat) })));
    let place = search();
    if (!place) { strict = false; place = search(); }
    if (place?.meets) note(plan.fallbacks, approach, "far-left", "arm meets another: no other spot");
    const far = arm => clears(arm) && slots(arm, approach, "far-left").every(slot => slot.base) && approach.along(arm.base) < 60;
    if (place) hang(addArm(place, yaw, reach(place.lat), far), approach, "far-left");
    // No post of its own: what fits on the opposite arm and is far enough, the rest recorded.
    else if (best) hang(best, approach, "far-left");
    else note(plan.gaps, approach, "far-left");
  }
  // Only the column is shared: every arm and face stays where it was planned, so what made it legal holds.
  const columns = [];
  for (const arm of plan.arms) {
    const inner = Math.min(arm.reach + 0.75, ...arm.faces.map(face => Math.hypot(face.base[0] - arm.base[0], face.base[1] - arm.base[1])));
    const elbow = [arm.base[0] - Math.sin(arm.yaw) * inner, arm.base[1] + Math.cos(arm.yaw) * inner, arm.base[2]];
    // Not where the arm from that column would run into another arm.
    const column = columns.find(base => Math.hypot(arm.base[0] - base[0], arm.base[1] - base[1]) < POLE_JOIN_M && Math.abs(arm.base[2] - base[2]) < 0.3 &&
      !plan.arms.some(other => other !== arm && crosses({ ...arm, column: base, elbow }, other)));
    if (column) Object.assign(arm, { column, elbow });
    else columns.push(arm.base);
  }
  return plan;
}
