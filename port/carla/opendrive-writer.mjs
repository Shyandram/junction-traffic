// Junction semantic map (scene.map / package map.json: lanes[].centerline_m, movements[].path_m, ENU metres) -> OpenDRIVE 1.4 text.
//
// Mapping (details and approximations are listed in port/carla/README.md and returned in `notes`):
//   - Lanes that share `source_road_id` and are laterally parallel (checked within ROAD_TOL_M) become ONE road: the reference line is
//     the leftmost lane of the first travel direction, laneOffset puts that lane's centre on the reference line, same-direction
//     lanes get ids -1, -2, ..., lanes of the opposite direction get +1, +2, .... Anything that fails the check becomes its own
//     one-lane road, so the lane centrelines are always reproduced.
//   - movements[] become connecting roads of a <junction>; roads whose ends meet a movement are linked to that junction.
//   - lane.successors without a movement are plain road links when the two road ends meet one-to-one, otherwise a short
//     connecting road inside a synthetic junction (fork, merge or lateral mismatch).
//   - every road carries one lane section, constant lane widths, `driving` lanes and simple road marks.
// OpenDRIVE road/junction ids must be integers for CARLA, so ids are numbered; `index` maps Junction ids to them.
import { dedupe, evalPlan, fitPolyline } from "./geometry-fit.mjs";
import { nearestOnPolyline } from "./xodr-sample.mjs";

export const DEFAULT_LANE_WIDTH_M = 3.25; // studio/builder/scenario.mjs DEFAULTS.lane_width_m (same constant as research/site-osm.mjs); no cited norm
export const ROAD_TOL_M = 0.05; // lateral tolerance when merging parallel lanes into one road (same value as SEAM_TOLERANCE_M in research/road-map.mjs)
export const END_MATCH_M = 0.25; // [assumption] road-end reference points further apart than this are linked through a connecting road
export const STUB_M = 0.1; // [assumption] length of the connecting-road stub used where a fork/merge has no gap to bridge
export const MIN_OFFSET_RADIUS_M = 1; // [assumption] smallest radius of a lane edge on a curve before lanes are not merged into one road
const MARK_WIDTH_M = 0.125; // cosmetic road-mark width [assumption]

const fmt = v => { const x = +Number(v).toFixed(9); return Object.is(x, -0) ? "0" : String(x); };
const esc = text => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const attrs = obj => Object.entries(obj).map(([k, v]) => ` ${k}="${typeof v === "number" ? fmt(v) : esc(v)}"`).join("");

function polylineStations(pts) {
  const cum = [0];
  for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
  return cum;
}

// station s and signed lateral offset t (left positive) of point p relative to polyline pts
function project(pts, cum, p) {
  let best = { d: Infinity, s: 0, t: 0 };
  for (let k = 0; k + 1 < pts.length; k++) {
    const ax = pts[k][0], ay = pts[k][1], dx = pts[k + 1][0] - ax, dy = pts[k + 1][1] - ay;
    const len2 = dx * dx + dy * dy;
    const u = Math.min(1, Math.max(0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2));
    const qx = ax + u * dx, qy = ay + u * dy;
    const d = Math.hypot(p[0] - qx, p[1] - qy);
    if (d < best.d) best = { d, s: cum[k] + u * Math.sqrt(len2), t: ((p[0] - ax) * -dy + (p[1] - ay) * dx) / Math.sqrt(len2) };
  }
  return best;
}

function laneWidth(lane, notes) {
  if (Number.isFinite(lane.width_m) && lane.width_m > 0) return lane.width_m;
  const l = lane.left_boundary_m, r = lane.right_boundary_m;
  if (Array.isArray(l) && Array.isArray(r) && l.length && r.length) {
    const m = Math.min(l.length, r.length);
    let sum = 0;
    for (let k = 0; k < m; k++) sum += Math.hypot(l[k][0] - r[k][0], l[k][1] - r[k][1]);
    const w = sum / m;
    if (w > 0.5) return w;
  }
  notes.push({ code: "lane_width_default", lane_id: lane.id, width_m: DEFAULT_LANE_WIDTH_M });
  return DEFAULT_LANE_WIDTH_M;
}

function measure(ref, member, reversed) {
  const pts = reversed ? [...member.pts].reverse() : member.pts;
  let tMin = Infinity, tMax = -Infinity, tSum = 0;
  for (const p of pts) { const q = project(ref.pts, ref.cum, p); tMin = Math.min(tMin, q.t); tMax = Math.max(tMax, q.t); tSum += q.t; }
  const first = project(ref.pts, ref.cum, pts[0]), last = project(ref.pts, ref.cum, pts.at(-1));
  const total = ref.cum.at(-1);
  const covers = first.s <= 0.5 && last.s >= total - 0.5;
  return { t: tSum / pts.length, spread: tMax - tMin, covers };
}

function groupLanes(lanes) {
  const bySource = new Map();
  for (const lane of lanes) {
    const key = lane.source_road_id ?? `__solo:${lane.id}`;
    if (!bySource.has(key)) bySource.set(key, []);
    bySource.get(key).push(lane);
  }
  const roads = [];
  for (const members of bySource.values()) {
    members.sort((a, b) => (a.source_lane_index ?? 0) - (b.source_lane_index ?? 0));
    const pending = [...members];
    while (pending.length) {
      const dir = pending[0].source_direction ?? "forward";
      let ref = pending.find(l => (l.source_direction ?? "forward") === dir);
      let result = null;
      for (let attempt = 0; attempt < 2 && !result; attempt++) {
        const measured = pending.filter(l => l !== ref).map(l => {
          const reversed = (l.source_direction ?? "forward") !== dir;
          return { lane: l, reversed, ...measure(ref, l, reversed) };
        }).filter(m => m.spread <= ROAD_TOL_M && m.covers);
        const leftOfRef = measured.filter(m => !m.reversed && m.t > ROAD_TOL_M).sort((a, b) => b.t - a.t)[0];
        if (leftOfRef && attempt === 0) { ref = leftOfRef.lane; continue; }
        result = measured;
      }
      if (!result) result = [];
      const primary = [{ lane: ref, t: 0 }];
      for (const m of result.filter(m => !m.reversed).sort((a, b) => b.t - a.t)) {
        const prev = primary.at(-1);
        if (m.t > ROAD_TOL_M || Math.abs((prev.t - m.t) - (prev.lane.width + m.lane.width) / 2) > ROAD_TOL_M) break;
        primary.push({ lane: m.lane, t: m.t });
      }
      const secondary = [];
      const centreT = ref.width / 2;
      for (const m of result.filter(m => m.reversed).sort((a, b) => a.t - b.t)) {
        const prevEdge = secondary.length ? secondary.at(-1).t + secondary.at(-1).lane.width / 2 : centreT;
        if (Math.abs((m.t - m.lane.width / 2) - prevEdge) > ROAD_TOL_M) break;
        secondary.push({ lane: m.lane, t: m.t });
      }
      const used = new Set([...primary, ...secondary].map(x => x.lane));
      roads.push({ ref, primary: primary.map(x => x.lane), secondary: secondary.map(x => x.lane) });
      for (let k = pending.length - 1; k >= 0; k--) if (used.has(pending[k])) pending.splice(k, 1);
    }
  }
  return roads;
}

// does the lane polyline of `lane` lie within ROAD_TOL_M of the lane centre curve implied by the fitted reference curve at lateral offset t (left positive)?
function memberFits(fit, lane, tCentreOfLane) {
  // the offset curve of an arc must keep a usable radius at both lane edges (no fold over the arc centre)
  for (const g of fit.geometries) {
    if (g.type !== "arc") continue;
    for (const te of [tCentreOfLane - lane.width / 2, tCentreOfLane + lane.width / 2]) if (1 / Math.abs(g.curvature) - Math.sign(g.curvature) * te < MIN_OFFSET_RADIUS_M) return false;
  }
  const stations = [];
  const n = Math.max(2, Math.ceil(fit.length / 0.5));
  for (let k = 0; k <= n; k++) stations.push(fit.length * k / n);
  const curve = stations.map(s => { const p = evalPlan(fit.geometries, s); return { x: p.x - tCentreOfLane * Math.sin(p.hdg), y: p.y + tCentreOfLane * Math.cos(p.hdg), width: 0 }; });
  const pts = lane.pts;
  return pts.every(p => nearestOnPolyline(curve, p).d <= ROAD_TOL_M);
}

class Dsu {
  constructor() { this.p = new Map(); }
  find(x) { if (!this.p.has(x)) this.p.set(x, x); let r = x; while (this.p.get(r) !== r) r = this.p.get(r); this.p.set(x, r); return r; }
  union(a, b) { this.p.set(this.find(a), this.find(b)); }
}

// station ranges of the tangent fillet arcs that round polyline kinks (used by yaw-conform.mjs); nothing when the road has none
const filletZones = fit => {
  const fillets = fit.geometries.filter(g => g.fillet).map(g => ({ s0: +g.s.toFixed(6), s1: +(g.s + g.length).toFixed(6) }));
  return fillets.length ? { fillets } : {};
};

export function buildOpenDrive(map, options = {}) {
  const notes = [];
  const lanes = map.lanes.map(l => ({ ...l, pts: dedupe(l.centerline_m), width: 0 }));
  for (const l of lanes) { l.width = laneWidth(l, notes); l.cum = polylineStations(l.pts); }
  const laneById = new Map(lanes.map(l => [l.id, l]));
  // lanes that looked parallel by vertex distance are re-checked against the FITTED reference curve; failures leave the road alone
  const groups = [];
  const queue = groupLanes(lanes);
  while (queue.length) {
    const g = queue.shift();
    const fit = fitPolyline(g.ref.pts);
    const keep = (side, sign) => {
      let t = g.ref.width / 2, index = 0;
      for (const lane of side) {
        const t0 = t + sign * lane.width / 2;
        if (!(index === 0 && sign < 0 && lane === g.ref) && !memberFits(fit, lane, t0)) return side.indexOf(lane);
        t += sign * lane.width; index++;
      }
      return side.length;
    };
    const kp = keep(g.primary, -1), ks = keep(g.secondary, 1);
    const dropped = [...g.primary.slice(Math.max(kp, 1)), ...g.secondary.slice(ks)];
    if (dropped.length) {
      g.primary = g.primary.slice(0, Math.max(kp, 1)); g.secondary = g.secondary.slice(0, ks);
      for (const lane of dropped) queue.push({ ref: lane, primary: [lane], secondary: [] });
      notes.push({ code: "lanes_split_after_fit", lanes: dropped.map(l => l.id) });
    }
    groups.push(g);
  }
  groups.sort((a, b) => lanes.indexOf(a.ref) - lanes.indexOf(b.ref));

  // ---- roads ----
  const roads = groups.map((g, k) => ({ id: k + 1, ...g, junction: "-1", link: {} }));
  const place = new Map(); // junction lane id -> { road, id (signed), primary }
  for (const road of roads) {
    road.primary.forEach((l, k) => place.set(l.id, { road, id: -(k + 1), primary: true }));
    road.secondary.forEach((l, k) => place.set(l.id, { road, id: k + 1, primary: false }));
    road.pts = road.ref.pts; road.cum = road.ref.cum;
    road.fit = fitPolyline(road.pts);
  }
  const exitEnd = lane => place.get(lane.id).primary ? "end" : "start";
  const entryEnd = lane => place.get(lane.id).primary ? "start" : "end";
  const endKey = (road, end) => `${road.id}:${end}`;
  const refPoint = (road, end) => end === "start" ? road.pts[0] : road.pts.at(-1);

  // ---- connections ----
  const mvPairs = new Set();
  const connections = []; // { kind: "movement"|"synthetic", inLane, outLane, path, id }
  for (const mv of map.movements ?? []) {
    const a = laneById.get(mv.incoming_lane_id), b = laneById.get(mv.outgoing_lane_id);
    if (!a || !b) continue;
    mvPairs.add(`${a.id}>${b.id}`);
    connections.push({ kind: "movement", id: mv.id, inLane: a, outLane: b, path: mv.path_m });
  }
  const dsu = new Dsu();
  const junctionEnds = new Set();
  for (const c of connections) {
    const ea = endKey(place.get(c.inLane.id).road, exitEnd(c.inLane)), eb = endKey(place.get(c.outLane.id).road, entryEnd(c.outLane));
    dsu.union(ea, eb); junctionEnds.add(ea); junctionEnds.add(eb);
  }
  const direct = [];
  for (const l of lanes) for (const sid of l.successors ?? []) {
    const m = laneById.get(sid);
    if (m && !mvPairs.has(`${l.id}>${sid}`)) direct.push({ a: l, b: m });
  }
  const peers = new Map();
  const addPeer = (x, y) => { if (!peers.has(x)) peers.set(x, new Set()); peers.get(x).add(y); };
  for (const d of direct) {
    d.ea = endKey(place.get(d.a.id).road, exitEnd(d.a)); d.eb = endKey(place.get(d.b.id).road, entryEnd(d.b));
    addPeer(d.ea, d.eb); addPeer(d.eb, d.ea);
  }
  const roadById = new Map(roads.map(r => [r.id, r]));
  const parse = key => { const [id, end] = key.split(":"); return { road: roadById.get(Number(id)), end }; };
  const roadLinks = []; // { ea, eb, pairs }
  const linkedEnds = new Map();
  for (const d of direct) {
    const pa = parse(d.ea), pb = parse(d.eb);
    const near = Math.hypot(...refPoint(pa.road, pa.end).slice(0, 2).map((v, i) => v - refPoint(pb.road, pb.end)[i])) <= END_MATCH_M;
    const clean = !junctionEnds.has(d.ea) && !junctionEnds.has(d.eb) && peers.get(d.ea).size === 1 && peers.get(d.eb).size === 1 &&
      near && d.ea !== d.eb;
    d.clean = clean;
  }
  for (const d of direct) if (!d.clean) { junctionEnds.add(d.ea); junctionEnds.add(d.eb); }
  // a clean pair whose end became a junction end through an unclean sibling stays unclean
  for (let again = true; again;) {
    again = false;
    for (const d of direct) if (d.clean && (junctionEnds.has(d.ea) || junctionEnds.has(d.eb))) { d.clean = false; junctionEnds.add(d.ea); junctionEnds.add(d.eb); again = true; }
  }
  for (const d of direct) {
    if (d.clean) {
      const key = `${d.ea}|${d.eb}`;
      if (!linkedEnds.has(key)) { const row = { ea: d.ea, eb: d.eb, pairs: [] }; linkedEnds.set(key, row); roadLinks.push(row); }
      linkedEnds.get(key).pairs.push(d);
    } else {
      const ea = exitEnd(d.a);
      const end = ea === "end" ? d.a.pts.at(-1) : d.a.pts[0];
      const target = entryEnd(d.b) === "start" ? d.b.pts[0] : d.b.pts.at(-1);
      let path = [end, target];
      const gap = Math.hypot(end[0] - target[0], end[1] - target[1]);
      if (gap < 0.05) {
        const q = d.a.pts.at(-2), tail = d.a.pts.at(-1);
        const dx = tail[0] - q[0], dy = tail[1] - q[1], n = Math.hypot(dx, dy);
        path = [tail, [tail[0] + STUB_M * dx / n, tail[1] + STUB_M * dy / n, tail[2]]];
        notes.push({ code: "synthetic_stub", from: d.a.id, to: d.b.id, stub_m: STUB_M });
      } else notes.push({ code: "synthetic_connection", from: d.a.id, to: d.b.id, gap_m: gap });
      dsu.union(d.ea, d.eb);
      connections.push({ kind: "synthetic", id: `syn:${d.a.id}>${d.b.id}`, inLane: d.a, outLane: d.b, path });
    }
  }

  // ---- junction clusters ----
  const junctionIds = new Map(); // dsu root -> number
  let nextJunction = 1;
  const roadSeq = { next: roads.length + 1 };
  for (const c of connections) {
    const root = dsu.find(endKey(place.get(c.inLane.id).road, exitEnd(c.inLane)));
    if (!junctionIds.has(root)) junctionIds.set(root, nextJunction++);
    c.junction = junctionIds.get(root);
    c.roadId = roadSeq.next++;
    c.fit = fitPolyline(c.path);
  }
  const junctionOfEnd = new Map();
  for (const end of junctionEnds) junctionOfEnd.set(end, junctionIds.get(dsu.find(end)));

  // ---- road-level links ----
  const laneLinks = new Map(); // road -> lane id (signed) -> { predecessor, successor }
  const setLaneLink = (road, laneId, which, target) => {
    if (!laneLinks.has(road.id)) laneLinks.set(road.id, new Map());
    const m = laneLinks.get(road.id);
    if (!m.has(laneId)) m.set(laneId, {});
    m.get(laneId)[which] = target;
  };
  for (const row of roadLinks) {
    const A = parse(row.ea), B = parse(row.eb);
    A.road.link[A.end === "end" ? "successor" : "predecessor"] = { elementType: "road", elementId: B.road.id, contactPoint: B.end };
    B.road.link[B.end === "end" ? "successor" : "predecessor"] = { elementType: "road", elementId: A.road.id, contactPoint: A.end };
    for (const d of row.pairs) {
      const pa = place.get(d.a.id), pb = place.get(d.b.id);
      setLaneLink(A.road, pa.id, A.end === "end" ? "successor" : "predecessor", pb.id);
      setLaneLink(B.road, pb.id, B.end === "end" ? "successor" : "predecessor", pa.id);
    }
  }
  for (const [end, j] of junctionOfEnd) {
    const { road, end: e } = parse(end);
    road.link[e === "end" ? "successor" : "predecessor"] = { elementType: "junction", elementId: j };
  }

  // ---- XML ----
  const out = [];
  const w = (depth, text) => out.push(`${"  ".repeat(depth)}${text}`);
  w(0, `<?xml version="1.0" encoding="UTF-8"?>`);
  w(0, `<OpenDRIVE>`);
  w(1, `<header${attrs({ revMajor: 1, revMinor: 4, name: options.name ?? "junction-export", version: "1.00", date: "1970-01-01T00:00:00", vendor: "Junction" })}/>`);

  const emitLink = (depth, link) => {
    if (!link.predecessor && !link.successor) return;
    w(depth, `<link>`);
    for (const which of ["predecessor", "successor"]) {
      const l = link[which];
      if (!l) continue;
      w(depth + 1, `<${which}${attrs({ elementType: l.elementType, elementId: l.elementId, ...(l.contactPoint ? { contactPoint: l.contactPoint } : {}) })}/>`);
    }
    w(depth, `</link>`);
  };
  const emitPlan = (fit) => {
    w(2, `<planView>`);
    for (const g of fit.geometries) {
      w(3, `<geometry${attrs({ s: g.s, x: g.x, y: g.y, hdg: g.hdg, length: g.length })}>`);
      if (g.type === "line") w(4, `<line/>`);
      else if (g.type === "arc") w(4, `<arc${attrs({ curvature: g.curvature })}/>`);
      else w(4, `<paramPoly3${attrs({ aU: g.aU, bU: g.bU, cU: g.cU, dU: g.dU, aV: g.aV, bV: g.bV, cV: g.cV, dV: g.dV, pRange: "normalized" })}/>`);
      w(3, `</geometry>`);
    }
    w(2, `</planView>`);
    w(2, `<elevationProfile>`);
    for (const e of fit.elevation) w(3, `<elevation${attrs({ s: e.s, a: e.a, b: e.b, c: 0, d: 0 })}/>`);
    w(2, `</elevationProfile>`);
    w(2, `<lateralProfile/>`);
  };
  const emitLane = (id, width, linkRow, mark) => {
    w(5, `<lane${attrs({ id, type: "driving", level: "false" })}>`);
    if (linkRow && (linkRow.predecessor !== undefined || linkRow.successor !== undefined)) {
      w(6, `<link>`);
      if (linkRow.predecessor !== undefined) w(7, `<predecessor${attrs({ id: linkRow.predecessor })}/>`);
      if (linkRow.successor !== undefined) w(7, `<successor${attrs({ id: linkRow.successor })}/>`);
      w(6, `</link>`);
    }
    w(6, `<width${attrs({ sOffset: 0, a: width.a, b: width.b, c: 0, d: 0 })}/>`);
    w(6, `<roadMark${attrs({ sOffset: 0, type: mark.type, weight: "standard", color: mark.color, width: MARK_WIDTH_M })}/>`);
    w(5, `</lane>`);
  };

  const speedOf = ls => { const v = ls.map(l => l.speed_limit_mps).filter(Number.isFinite); return v.length ? Math.min(...v) : null; };
  const emitRoad = (spec) => {
    w(1, `<road${attrs({ name: spec.name, length: spec.fit.length, id: spec.id, junction: spec.junction, rule: "RHT" })}>`);
    emitLink(2, spec.link);
    if (spec.speed !== null) {
      w(2, `<type${attrs({ s: 0, type: "town" })}>`);
      w(3, `<speed${attrs({ max: spec.speed, unit: "m/s" })}/>`);
      w(2, `</type>`);
    } else w(2, `<type${attrs({ s: 0, type: "town" })}/>`);
    emitPlan(spec.fit);
    w(2, `<lanes>`);
    w(3, `<laneOffset${attrs({ s: 0, a: spec.offset.a, b: spec.offset.b, c: 0, d: 0 })}/>`);
    w(3, `<laneSection${attrs({ s: 0 })}>`);
    if (spec.left.length) {
      w(4, `<left>`);
      [...spec.left].reverse().forEach(l => emitLane(l.id, l.width, l.link, l.mark));
      w(4, `</left>`);
    }
    w(4, `<center>`);
    w(5, `<lane${attrs({ id: 0, type: "none", level: "false" })}>`);
    w(6, `<roadMark${attrs({ sOffset: 0, type: spec.centreMark.type, weight: "standard", color: spec.centreMark.color, width: MARK_WIDTH_M })}/>`);
    w(5, `</lane>`);
    w(4, `</center>`);
    if (spec.right.length) {
      w(4, `<right>`);
      spec.right.forEach(l => emitLane(l.id, l.width, l.link, l.mark));
      w(4, `</right>`);
    }
    w(3, `</laneSection>`);
    w(2, `</lanes>`);
    w(1, `</road>`);
  };

  const index = { lanes: {}, roads: {}, junctions: {}, movements: {} };
  for (const road of roads) {
    const ll = laneLinks.get(road.id) ?? new Map();
    const lane = (l, id, outer) => ({
      id, width: { a: l.width, b: 0 }, link: ll.get(id),
      mark: outer ? { type: "solid", color: "white" } : { type: "broken", color: "white" },
    });
    const right = road.primary.map((l, k) => lane(l, -(k + 1), k === road.primary.length - 1));
    const left = road.secondary.map((l, k) => lane(l, k + 1, k === road.secondary.length - 1));
    emitRoad({
      id: road.id, name: `${road.ref.source_road_id ?? road.ref.id}`, junction: "-1", link: road.link, fit: road.fit,
      speed: speedOf([...road.primary, ...road.secondary]), offset: { a: road.ref.width / 2, b: 0 }, left, right,
      centreMark: road.secondary.length ? { type: "solid", color: "yellow" } : { type: "none", color: "white" },
    });
    index.roads[road.id] = { reference_lane_id: road.ref.id, length_m: road.fit.length, geometry: road.fit.counts, ...filletZones(road.fit) };
    for (const l of road.primary) index.lanes[l.id] = { road: road.id, lane: place.get(l.id).id };
    for (const l of road.secondary) index.lanes[l.id] = { road: road.id, lane: place.get(l.id).id };
  }
  for (const c of connections) {
    const a = c.inLane, b = c.outLane, pa = place.get(a.id), pb = place.get(b.id);
    const L = c.fit.length;
    const link = {
      predecessor: { elementType: "road", elementId: pa.road.id, contactPoint: exitEnd(a) },
      successor: { elementType: "road", elementId: pb.road.id, contactPoint: entryEnd(b) },
    };
    emitRoad({
      id: c.roadId, name: c.id, junction: c.junction, link, fit: c.fit, speed: speedOf([a, b]),
      offset: { a: a.width / 2, b: (b.width - a.width) / (2 * L) }, left: [],
      right: [{ id: -1, width: { a: a.width, b: (b.width - a.width) / L }, link: { predecessor: pa.id, successor: pb.id }, mark: { type: "none", color: "white" } }],
      centreMark: { type: "none", color: "white" },
    });
    index.movements[c.id] = { road: c.roadId, junction: c.junction, kind: c.kind, geometry: c.fit.counts, length_m: L, ...filletZones(c.fit) };
  }
  for (const j of junctionIds.values()) {
    w(1, `<junction${attrs({ id: j, name: `junction_${j}`, type: "default" })}>`);
    let cid = 0;
    for (const c of connections.filter(x => x.junction === j)) {
      const pa = place.get(c.inLane.id);
      w(2, `<connection${attrs({ id: cid++, incomingRoad: pa.road.id, connectingRoad: c.roadId, contactPoint: "start" })}>`);
      w(3, `<laneLink${attrs({ from: pa.id, to: -1 })}/>`);
      w(2, `</connection>`);
    }
    w(1, `</junction>`);
    index.junctions[j] = { connections: connections.filter(x => x.junction === j).length };
  }
  w(0, `</OpenDRIVE>`);
  for (const road of roads) for (const n of road.fit.notes) notes.push({ ...n, road: road.id });
  for (const c of connections) for (const n of c.fit.notes) notes.push({ ...n, movement: c.id });
  const counts = { line: 0, arc: 0, paramPoly3: 0 };
  for (const spec of [...roads.map(r => r.fit), ...connections.map(c => c.fit)]) for (const k of Object.keys(counts)) counts[k] += spec.counts[k];
  const summary = {
    roads: roads.length, connecting_roads: connections.length, junctions: junctionIds.size, lanes: lanes.length,
    geometry_elements: counts, max_fillet_deviation_m: +Math.max(0, ...[...roads.map(r => r.fit), ...connections.map(c => c.fit)].map(f => f.maxDeviation ?? 0)).toFixed(4), direct_road_links: roadLinks.length,
    multi_lane_roads: roads.filter(r => r.primary.length + r.secondary.length > 1).length,
  };
  return { xml: `${out.join("\n")}\n`, index, summary, notes, internal: { roads, connections, place } };
}
