// Where each sign of scenery/street-signs.js stands, its size and its face. Posts go on the driver's side, beyond the kerb of the
// carriageway as laid (scenery/carriageway.js) by the legal clearance, off every lane, crossing and building, clear of lamps,
// signal columns, doors and street things, with no lamp or tree between the driver and the face; a sign with no such spot is left
// out and counted. Sizes are each country's for urban speeds (studio/assets/SIGNS.md has the tables they come from).
import { countryData } from "../countries/index.js";
import { drain } from "./deferred.js";
import { storeyLayout } from "./wall-looks.js";
import { faceRatio, textWidth, bladeName } from "./sign-art.js";
import { Occupancy, footwayLift } from "./props.js";
import { carriagewaySteps } from "./signal-places.js";
import { laneWidth } from "./scene-builder.js";

// Lower edge of the lowest plate: TW 設置規則 1.2-2.1 m, TSM ch.1 1.9.1 at least 2.1 m over footways, MUTCD 2A 7 ft. All 2.1 m.
export const CLEAR_M = 2.1;
const GAP_M = 0.03;
const KERB_M = 0.35;       // from a lane, or a footway's edge, to a post where no carriageway is laid (assumed)
const LAMP_M = 1, DOOR_M = 1.5;        // a post keeps this from a lamp column and a door (assumed)
const EYE_M = 1.2, SIGHT_M = [10, 20, 35]; // a driver's eye height and the distances a sign is read from (assumed for urban speeds)
const SHARE_M = 2.5;       // signs whose posts would stand this close share one
const JUNCTION_M = 40;      // how far from a junction's named node its own heads hang (assumed)
const WALL_NAME_Z_M = 2.6; // a London street name plate's foot on a wall (assumed)
// Over a shop front it stands between the fascia board, which building-abroad.js draws from the lower of 3 m and half a
// metre under the first floor, 0.55 m high, and the first floor's windows, whose sills are 0.85 m up (wall-looks.js).
const aboveShop = b => Math.min(storeyLayout(b.levels, b.height ?? 0).floorH - 0.5, 3) + 0.57;
const SHOP_KINDS = new Set(["retail", "supermarket", "commercial", "kiosk"]); // as building-abroad.js SHOPS

// Faces and widths per country are in countries/ (signs.plates). A circle's or square's height follows its drawing.
// Top to bottom on a post: 設置規則 asks regulatory above guide signs; US blades sit on top of the post.
const segment = ([x, y], [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
};
const RANK = { blades: -1, stop: 0, give_way: 0, mini_roundabout: 0, no_entry: 1, no_left: 2, no_right: 2, no_u_turn: 2, ahead_only: 2, no_motorcycle: 3,
  no_cycling: 3, gb_625_1: 3, speed: 4, crossing: 4, oneway: 5, oneway_left: 5, oneway_right: 5, name: 9, road_name: 9 };

const plate = (spec, w, h, more) => ({ spec, w, h, ...more });
// The plates one sign is made of, top to bottom; null where the country has no face for it.
export function platesFor(sign, country) {
  const lettered = (kind, height, text, extra = {}, least = height * 3) => {
    const w = Math.max(least, textWidth(kind === "us" ? bladeName(text) : text, height * 0.46) + height * 0.6);
    return plate({ name: kind, text, ratio: height / w, ...extra }, w, height);
  };
  if (sign.code === "road_name") {
    const [{ name, en }] = sign.names; // 119: 80 by 24 cm (figure 068)
    return [plate({ name: "jp_road", text: name, ...(en && { en }), ratio: 0.3 }, 0.8, 0.24)];
  }
  if (sign.code === "name") {
    const [{ name, en }] = sign.names, height = en ? 0.36 : 0.28;
    return [lettered("tw", height, name, en ? { en } : {}, Math.max(0.9, en ? textWidth(en, height * 0.15) / 0.72 : 0))];
  }
  if (sign.code === "blades") return sign.names.map(n => ({ ...lettered("us", 0.23, n.name), yaw: n.yaw + Math.PI / 2, double: true }));
  const own = countryData(country).signs, row = own?.plates[sign.code];
  if (!row) return null;
  const [face, w] = row, value = sign.value;
  let spec = { face };
  if (sign.code === "speed") spec = own.speedFaces[value] ? { face: own.speedFaces[value] } : { face, value };
  if (sign.code === "oneway_left") spec.mirror = true;
  const out = [plate(spec, w, w * faceRatio(spec.face))];
  if (sign.code === "stop" && sign.all_way && own.allWayPlate) out.push(plate({ plate: "all_way" }, 0.45, 0.225)); // R1-3P
  if (sign.except_cycles && own.exceptCyclesPlate) out.push(plate({ plate: "except_cycles" }, 0.6, 0.2));
  if (sign.time && own.timePlate) out.push(plate({ plate: "time", text: sign.time.replace(/^[A-Za-z, -]+ /, "").replace(/, ?/g, "  ") }, 0.65, 0.217));
  return out;
}

const inside = ([x, y], ring) => {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) within = !within;
  }
  return within;
};

// signs: signsFor().signs. drawn: the laid carriageway; signalPosts, armPosts, pipes (twArms): of the built scene; lamps, doors: [x, y]; trees:
// [{ x, y, r, foot }], crown radius and the height of its lowest leaves; blockers: [x, y] of street things. -> { posts: [{ base, yaw, own, plates: [{ spec, w, h, z, yaw, double? }] }], walls: [{ position, yaw, spec, w, h }],
// counts: { code: n }, omitted: { why: n } }. yaw: the heading of the traffic reading the plate (its face looks back).
export const placeSigns = input => drain(placeSignsSteps(input));
// The same with a pause after each sign, for work spread over frames (deferred.js).
export function* placeSignsSteps({ signs, map, scenery, country, groundZ, drawn = null, arms = [], signalPosts = [], armPosts = [], pipes = [], lamps = [], trees = [], doors = [], blockers = [] }) {
  const omitted = {}, counts = {}, posts = [], walls = [], placed = [];
  const skip = why => omitted[why] = (omitted[why] ?? 0) + 1;
  const count = code => counts[code] = (counts[code] ?? 0) + 1;
  const own = countryData(country).signs, left = countryData(country).side === "left" || map?.import_metadata?.driving_side === "left";
  const road = map?.lanes?.length ? yield* carriagewaySteps(map, laneWidth) : null;
  yield;
  const lift = footwayLift(scenery), mapped = new Occupancy(16), crossings = new Occupancy(16);
  for (const way of scenery?.roads ?? []) mapped.addPolyline(way.line, way.half);
  for (const crossing of scenery?.crossings ?? []) crossings.addPolyline(crossing.line, 2);
  for (const crossing of map?.crosswalks ?? []) if (crossing.path_m?.length >= 2) crossings.addPolyline(crossing.path_m, 2);
  const buildings = (scenery?.buildings ?? []).filter(b => (b.min_height ?? 0) < 0.5);
  const water = (scenery?.water ?? []).filter(w => w.polygon);
  // Each outline behind its box: a town has thousands, and a spot lies in the box of a few.
  const within = (items, ring) => {
    const boxed = items.map(item => { const points = ring(item); return { points, x0: Math.min(...points.map(p => p[0])), x1: Math.max(...points.map(p => p[0])), y0: Math.min(...points.map(p => p[1])), y1: Math.max(...points.map(p => p[1])) }; });
    return p => boxed.some(b => p[0] >= b.x0 && p[0] <= b.x1 && p[1] >= b.y0 && p[1] <= b.y1 && inside(p, b.points));
  };
  const inBuilding = within(buildings, b => b.footprint), inWater = within(water, w => w.polygon);
  const surfaceZ = p => {
    let z = groundZ + lift(p[0], p[1]);
    if (road) { const under = road.height([p[0], p[1], p[2] ?? groundZ], p[2] ?? groundZ); if (under > groundZ + 0.7) z = under; }
    return z;
  };
  // Within `margin` of the road as drawn: the ribbons, turning heads and asphalt areas.
  const asphalt = (drawn?.areas ?? []).filter(a => a.surface === "asphalt");
  const onRoad = (x, y, margin) => Boolean(drawn) && (drawn.contains([x, y], margin) || (drawn.discs ?? []).some(d => Math.hypot(d.x - x, d.y - y) <= d.r + margin)
    || asphalt.some(a => inside([x, y], a.polygon)));
  // What can hide a face: [x, y, radius below the foot, radius above it, foot]; a lamp or signal column is thin all the way up.
  const upright = [...trees.map(t => [t.x, t.y, 0.3, t.r, t.foot]), ...[...lamps, ...signalPosts].map(([x, y]) => [x, y, 0.15, 0.15, 0])];
  let around = []; // those near the sign being placed
  // Does a driver on the approach see the whole way to a post at (x, y), from each reading distance?
  const inView = (x, y, sign) => {
    const c = Math.cos(sign.travel), s = Math.sin(sign.travel);
    // The driver stays in the lane of sign.at (at least 1.5 m from the post), however far out the post is.
    const across = (x - sign.at[0]) * s - (y - sign.at[1]) * c, off = Math.sign(across) * Math.max(1.5, Math.abs(across));
    return SIGHT_M.every(distance => {
      const ex = x - c * distance - s * off, ey = y - s * distance + c * off, dx = x - ex, dy = y - ey;
      return around.every(([ox, oy, stem, crown, foot]) => {
        const t = ((ox - ex) * dx + (oy - ey) * dy) / (dx * dx + dy * dy);
        if (t <= 0.05 || t >= 0.99) return true;
        const radius = EYE_M + (CLEAR_M + 0.3 - EYE_M) * t >= foot ? crown : stem;
        return Math.hypot(ox - ex - dx * t, oy - ey - dy * t) >= radius + 0.15;
      });
    });
  };
  const nearer = (list, x, y, reach) => list.some(([px, py]) => Math.hypot(px - x, py - y) < reach);
  // Is (x, y) free for a post of this sign, carrying plates up to `half` metres either side of it?
  const free = (x, y, z, half, sign) => {
    const yaw = sign.travel, ends = [[x, y], [x + Math.sin(yaw) * half, y - Math.cos(yaw) * half], [x - Math.sin(yaw) * half, y + Math.cos(yaw) * half]];
    return (!road || road([x, y, z], half + KERB_M, 3.8)) && (drawn ? !onRoad(x, y, half + (own?.kerbClear_m ?? 0.5)) : !mapped.blocked(x, y, half + 0.15))
      && !crossings.blocked(x, y, 0.3) && !ends.some(p => inBuilding(p) || inWater(p))
      && !nearer(blockers, x, y, 0.7) && !nearer(signalPosts, x, y, 0.9) && !nearer(lamps, x, y, LAMP_M) && !nearer(doors, x, y, DOOR_M)
      && !trees.some(t => Math.hypot(t.x - x, t.y - y) < 1) && inView(x, y, sign);
  };
  // The nearest free spot on the given side of the point, at it or a little before it. Where the junction fills all of that
  // (a street mouth: "before" a no-entry sign is the cross street), a stop or give way goes further back along its approach,
  // any other sign on into the street it speaks about.
  // These are generators with a pause at each station tried: one crowded corner can cost a frame's worth and more.
  function* spot(sign, side, half) {
    return (yield* spotAt(sign, side, half, [0, 1, 2, 3.5, 5, 7]))
      ?? (yield* spotAt(sign, side, half, /^(stop|give_way)$/.test(sign.code) ? [9, 12, 15] : [-2, -4, -6, -9, -12]));
  }
  function* spotAt(sign, side, half, backs) {
    const c = Math.cos(sign.travel), s = Math.sin(sign.travel), n = [s * side, -c * side];
    let best = null;
    for (const back of backs) {
      yield;
      const from = [sign.at[0] - c * back, sign.at[1] - s * back];
      for (let d = 0.3; d < 16 && (!best || d + Math.abs(back) * 0.5 < best.cost); d += 0.2) {
        const x = from[0] + n[0] * d, y = from[1] + n[1] * d;
        if (!free(x, y, surfaceZ([x, y, sign.at[2]]), half, sign)) continue;
        best = { x, y, cost: d + Math.abs(back) * 0.5 };
        break;
      }
    }
    return best;
  }
  // A mapped footway shows where the kerb is (the road is drawn to it, well past the simulated lanes): the post stands on the one
  // along the traveller's side, by its kerb edge. With none, it stands beside a simulated lane; off those there is no street drawn
  // to put it beside.
  const walks = (scenery?.sidewalks ?? []).flatMap(w => w.line.slice(1).map((b, i) => [w.line[i], b, w.width ?? 2]));
  const simulated = p => !map?.lanes?.length || map.lanes.some(lane => lane.centerline_m.some((b, i, line) => i && segment(p, line[i - 1], b) < 15));
  function* footwaySpot(sign, side, half) {
    const c = Math.cos(sign.travel), s = Math.sin(sign.travel), n = [s * side, -c * side];
    let found = false;
    for (const back of [0, 2, 4, 6, 9, 12]) {
      yield;
      const from = [sign.at[0] - c * back, sign.at[1] - s * back];
      const crossed = walks.map(([a, b, width]) => {
        const e = [b[0] - a[0], b[1] - a[1]], cross = n[0] * e[1] - n[1] * e[0];
        if (Math.abs(cross) < 0.7 * Math.hypot(e[0], e[1])) return null; // a path running across, not along the street
        const d = ((a[0] - from[0]) * e[1] - (a[1] - from[1]) * e[0]) / cross, u = ((a[0] - from[0]) * n[1] - (a[1] - from[1]) * n[0]) / cross;
        return u >= 0 && u <= 1 && d > 1 && d < 16 ? { d, inner: Math.max(0, width / 2 - KERB_M) } : null;
      }).filter(Boolean).sort((a, b) => a.d - b.d);
      found ||= crossed.length > 0;
      // The nearest footway first, by its kerb edge, then across its width; then the next one out.
      for (const { d, inner } of crossed) for (const shift of [1, 0.5, 0, -0.5, -1]) {
        const x = from[0] + n[0] * (d - inner * shift), y = from[1] + n[1] * (d - inner * shift);
        if (free(x, y, surfaceZ([x, y, sign.at[2]]), half, sign)) return { x, y };
      }
    }
    return { found };
  }
  // Where a road is drawn at the sign, the first free spot out from it is just beyond the kerb; elsewhere a mapped footway, then
  // the side of a simulated lane.
  function* stand(sign, plates, side) {
    const half = Math.max(...plates.map(p => p.w / 2));
    const lanes = simulated(sign.at), laid = Boolean(drawn?.contains([sign.at[0], sign.at[1]], 6));
    around = upright.filter(o => Math.hypot(o[0] - sign.at[0], o[1] - sign.at[1]) < 60);
    const [x, y] = sign.at;
    // A mapped sign stands where it is mapped, unless that is in the road as drawn.
    let at = sign.fixed && (!road || road([x, y, surfaceZ(sign.at)], 0.1, 3.8)) && !onRoad(x, y, half + 0.1) ? { x, y } : null;
    if (!at && laid) at = yield* spot(sign, side, half);
    else if (!at) {
      at = yield* footwaySpot(sign, side, half);
      if (at.x === undefined && lanes) at = yield* spot(sign, side, half);
    }
    if (at?.x === undefined) {
      skip(`${sign.code}: ${lanes || laid || sign.fixed ? "no spot clear of roads, buildings and posts with the face in view"
        : `outside the simulated map, ${at.found ? "its side's footway has no clear spot" : "no road or mapped footway drawn there"}`}`);
      return false;
    }
    const z = surfaceZ([at.x, at.y, sign.at[2]]);
    if (sign.at[2] !== undefined && sign.at[2] - z < -1) { skip(`${sign.code}: in a cutting or tunnel`); return false; }
    placed.push({ sign, plates: plates.map(p => ({ ...p, yaw: p.yaw ?? sign.travel, rank: RANK[sign.code] ?? 8 })), x: at.x, y: at.y, z, control: sign.evidence.startsWith("simulated") });
    return true;
  }

  // Regulatory signs first, so that guide signs fit themselves round them.
  yield;
  for (const sign of [...signs].sort((a, b) => (RANK[a.code] === -1 ? 8 : RANK[a.code] ?? 8) - (RANK[b.code] === -1 ? 8 : RANK[b.code] ?? 8))) {
    yield;
    if (sign.code === "wall_name") { wallName(sign); continue; }
    if (sign.code === "junction_name") { junctionName(sign); continue; }
    const plates = platesFor(sign, country);
    if (!plates) { skip(`${sign.code}: no face for this country`); continue; }
    const side = left ? -1 : 1;
    if (!(yield* stand(sign, plates, side))) continue;
    count(sign.code);
    // Britain marks the start of a speed limit on both sides (TSM ch.3 table 8-1, terminal signs).
    if (own?.speedBothSides && sign.code === "speed") yield* stand(sign, plates, -side);
  }

  yield;
  // Signs whose posts would stand together share one: plates stacked, the whole from CLEAR_M up.
  const groups = [], widest = item => Math.max(...item.plates.map(p => p.w));
  for (const item of placed) {
    const group = groups.find(g => Math.hypot(g.x - item.x, g.y - item.y) < SHARE_M && Math.abs(g.z - item.z) < 0.6 &&
      g.plates.length + item.plates.length <= 5);
    if (group) group.control ||= item.control;
    // The post stands where the widest of its plates was found clear.
    if (group && widest(item) > widest(group)) Object.assign(group, { x: item.x, y: item.y, z: item.z });
    if (group) group.plates.push(...item.plates.filter(p => !group.plates.some(q => JSON.stringify(q.spec) === JSON.stringify(p.spec) && Math.cos(q.yaw - p.yaw) > 0.8)));
    else groups.push({ x: item.x, y: item.y, z: item.z, control: item.control, plates: [...item.plates] });
  }
  // Beside a Taiwanese mast arm the plates go on its pole (a street-name plate from a little further off), and all that share a
  // pole are stacked together, or they would cut through each other.
  // A name that the traffic towards such an arm reads hangs on the arm itself, beside the first head (5 of 8 photographs),
  // where there is room; from up to 12 m off [assumed].
  const named = new Set();
  const onPipe = (group, plate) => {
    const arm = pipes.find(item => !named.has(item) && Math.hypot(item.base[0] - group.x, item.base[1] - group.y) < 12 && Math.abs(item.base[2] - group.z) < 1 && Math.abs(Math.sin(item.yaw - plate.yaw)) < 0.42);
    if (!arm) return false;
    const [from, to] = arm.free, span = Math.hypot(to[0] - from[0], to[1] - from[1]), way = Math.cos(arm.yaw - plate.yaw) > 0 ? 0 : Math.PI;
    if (span < plate.w + 0.25) return false;
    const t = (span - plate.w / 2 - 0.12) / span;
    // In front of the pipe, for whoever reads it.
    const before = [-Math.cos(arm.yaw + way) * 0.1, -Math.sin(arm.yaw + way) * 0.1, 0];
    walls.push({ position: from.map((v, i) => v + (to[i] - v) * t + before[i]), yaw: arm.yaw + way, spec: plate.spec, w: plate.w, h: plate.h, back: true });
    return named.add(arm);
  };
  const mounts = [];
  for (const group of groups) {
    group.plates = group.plates.filter(p => p.spec.name !== "tw" || !onPipe(group, p));
    if (!group.plates.length) continue;
    const reach = group.plates.every(p => p.spec.name) ? 8 : 3;
    const arm = group.plates.every(p => p.w < 1.2) ? armPosts.find(b => Math.hypot(b[0] - group.x, b[1] - group.y) < reach && !onRoad(b[0], b[1], 0)) : undefined;
    const held = arm && mounts.find(m => m.arm === arm);
    if (held) { held.plates.push(...group.plates); held.control ||= group.control; } else mounts.push({ ...group, arm });
  }
  for (const { arm, plates, control, x, y, z } of mounts) {
    plates.sort((a, b) => a.rank - b.rank);
    let top = CLEAR_M + plates.reduce((sum, p) => sum + p.h + GAP_M, -GAP_M);
    for (const p of plates) { p.z = top - p.h / 2; top -= p.h + GAP_M; delete p.rank; }
    posts.push({ base: arm ? [arm[0], arm[1], z] : [x, y, z], yaw: plates[0].yaw, own: !arm, control, plates });
  }
  return { posts, walls, counts, omitted };

  // Japan, 主要地点 (114の2): the junction's name hangs from each arm that carries a head over the road beyond it, between the pole
  // and the head; 1.1 by 0.45 m and where it hangs are assumed.
  function junctionName(sign) {
    const [{ name, en }] = sign.names, h = 0.45, w = 1.1;
    let hung = 0;
    for (const { pole, head, yaw } of arms) {
      // One plate an arm: the junction whose node is nearest the head.
      const near = signs.filter(other => other.code === "junction_name").sort((a, b) => Math.hypot(head[0] - a.at[0], head[1] - a.at[1]) - Math.hypot(head[0] - b.at[0], head[1] - b.at[1]))[0];
      if (near !== sign) continue;
      const dx = head[0] - sign.at[0], dy = head[1] - sign.at[1];
      if (Math.hypot(dx, dy) > JUNCTION_M || dx * Math.cos(yaw) + dy * Math.sin(yaw) <= 0) continue;
      const span = Math.hypot(head[0] - pole[0], head[1] - pole[1]), t = Math.min(0.5, Math.max(w / 2 + 0.15, span - 0.55 - w / 2 - 0.1) / span);
      walls.push({ position: [pole[0] + (head[0] - pole[0]) * t, pole[1] + (head[1] - pole[1]) * t, pole[2] + 5.3], yaw, spec: { name: "jp_junction", text: name, ...(en && { en }), ratio: h / w }, w, h, back: true });
      hung++;
    }
    if (hung) count("junction_name");
    else skip("junction name: no signal arm over the road beyond it");
  }

  // A name plate flat on a building wall beside the street, facing it, within reach of the corner (GB).
  function wallName(sign) {
    const c = Math.cos(sign.travel), s = Math.sin(sign.travel), text = sign.names[0].name;
    const h = 0.23, w = textWidth(text.toUpperCase(), h * 0.44) + h * 0.8;
    let best = null;
    for (const b of buildings) {
      const ring = b.footprint;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], d = ring[(i + 1) % ring.length], length = Math.hypot(d[0] - a[0], d[1] - a[1]);
        if (length < w + 0.2) continue;
        // Footprints run counter-clockwise: the outside is to the right of each edge.
        const u = [(d[0] - a[0]) / length, (d[1] - a[1]) / length], out = [u[1], -u[0]];
        // the wall runs along the street and looks at it
        if (Math.abs(u[0] * c + u[1] * s) < 0.8) continue;
        const t = Math.max(w / 2 + 0.1, Math.min(length - w / 2 - 0.1, (sign.at[0] + c * 9 - a[0]) * u[0] + (sign.at[1] + s * 9 - a[1]) * u[1]));
        const p = [a[0] + u[0] * t, a[1] + u[1] * t];
        const alongStreet = (p[0] - sign.at[0]) * c + (p[1] - sign.at[1]) * s, across = -(p[0] - sign.at[0]) * s + (p[1] - sign.at[1]) * c;
        if (alongStreet < 2 || alongStreet > 25 || Math.abs(across) > 16 || (out[0] * -s + out[1] * c) * across > 0) continue;
        const probe = [p[0] + out[0] * 0.3, p[1] + out[1] * 0.3];
        if (buildings.some(other => inside(probe, other.footprint))) continue;
        const cost = alongStreet + Math.abs(across);
        // A shop front: the building is one, or a mapped shop trades behind this stretch of wall (within 8 m, assumed).
        const shop = b.shop || SHOP_KINDS.has(b.kind) || (scenery.shops ?? []).some(item => Math.hypot(item.position[0] - p[0], item.position[1] - p[1]) < 8);
        const foot = shop ? aboveShop(b) : WALL_NAME_Z_M;
        if (shop && (b.height ?? 0) < foot + h) continue;
        if (!best || cost < best.cost) best = { p: [p[0] + out[0] * 0.04, p[1] + out[1] * 0.04], out, cost, foot };
      }
    }
    if (!best) { skip("street name: no wall faces the street near the corner"); return; }
    if (walls.some(o => o.spec.text === text && Math.hypot(o.position[0] - best.p[0], o.position[1] - best.p[1]) < 8)) return;
    walls.push({ position: [best.p[0], best.p[1], groundZ + lift(best.p[0], best.p[1]) + best.foot + h / 2],
      yaw: Math.atan2(-best.out[1], -best.out[0]), spec: { name: "gb", text, ratio: h / w }, w, h });
    count("wall_name");
  }
}
