// Which traffic signs a real place shows, and why: only what the map or the simulated control says is there. Each sign carries
// its evidence; what has evidence but no sign drawn is counted with the reason. Where each stands is render/sign-places.js.
// Order of evidence: mapped sign and stop/give-way nodes, what the map's restrictions and tags legally need a sign for (turn
// restrictions, one-way streets, changes of speed limit, motorcycle bans, mini roundabouts, street names), and the simulated
// control: a stop or yield the simulation enforces has its sign, and none stands on a simulated road where it does not.
import { countryData } from "../countries/index.js";
import { compass } from "./street-things.js";

const DRIVE = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|busway)(_link)?$/;
const SAME_SIGN_M = 12;   // two pieces of evidence this close for one approach are one sign (assumed)
const DUAL_M = 30;        // a one-way carriageway with its opposite this near is half of a divided road (assumed)
const NAME_M = 45;        // one street-name plate per street and approach heading within this (assumed)
const INSIDE_M = 3;       // a sign at the start of a street stands this far into it (assumed)

const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const street = way => DRIVE.test(way.tags.highway) && way.tags.highway !== "service";
const oneWay = way => way.tags.oneway === "-1" ? -1 : way.tags.oneway === "yes" || way.tags.junction === "roundabout" ? 1 : 0;
const ring = way => way.tags.junction === "roundabout" || way.tags.junction === "circular";

// What buildScenery keeps of the OSM elements for signs: highway ways as points, the nodes that say something, restrictions.
// named: keep the names the map gives junctions too (Japan shows them over the road).
export function signSource({ ways, nodes, relations, point, named = false }) {
  const roads = [];
  for (const way of ways.values()) {
    if (!way.tags?.highway) continue;
    const ids = (way.nodes ?? []).filter(id => point(id));
    if (ids.length > 1) roads.push({ id: way.id, tags: way.tags, ids, line: ids.map(point) });
  }
  const marks = [];
  for (const node of nodes.values()) {
    const tags = node.tags;
    if (tags && (tags.traffic_sign && tags.traffic_sign !== "yellow_globe" || ["stop", "give_way", "mini_roundabout"].includes(tags.highway)) && point(node.id))
      marks.push({ id: node.id, tags, at: point(node.id) });
  }
  const restrictions = [];
  for (const relation of relations) {
    const tags = relation.tags ?? {};
    if (tags.type !== "restriction") continue;
    const role = name => (relation.members ?? []).filter(m => m.role === name);
    restrictions.push({ id: relation.id, tags, from: role("from")[0]?.ref, to: role("to")[0]?.ref, via: role("via").map(m => ({ type: m.type, ref: m.ref })) });
  }
  const junctions = named ? [...nodes.values()].filter(node => (node.tags?.junction === "yes" || node.tags?.highway === "traffic_signals") && node.tags.name && point(node.id))
    .map(node => ({ name: node.tags.name, en: node.tags["name:en"], at: point(node.id) })) : null;
  return { roads, marks, restrictions, ...(junctions && { junctions }) };
}

// Point and heading at `s` metres along a line.
function along(line, s) {
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], length = distance(a, b);
    if (s <= length || i === line.length - 1) {
      const t = length ? Math.max(0, Math.min(1, s / length)) : 0;
      return { at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], yaw: Math.atan2(b[1] - a[1], b[0] - a[0]) };
    }
    s -= length;
  }
}
const nearest = (line, p) => {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], dx = line[i][0] - ax, dy = line[i][1] - ay, t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy));
  }
  return best;
};

// -> { signs: [{ code, evidence, at: [x, y, z?], travel, node?, value?, names?, side?, except_cycles?, time?, fixed? }], omitted: { why: n } }
// travel is the heading of the traffic that reads the sign. map may be null or lack controls; source may be null (no scenery).
export function signsFor(map, source, country) {
  const own = countryData(country).signs ?? {}; // countries/: which signs this country's map tags get
  const signs = [], omitted = {};
  const skip = why => omitted[why] = (omitted[why] ?? 0) + 1;
  const add = sign => {
    const twin = signs.find(s => s.code === sign.code && distance(s.at, sign.at) < SAME_SIGN_M && Math.abs(wrap(s.travel - sign.travel)) < 0.8 && s.value === sign.value);
    if (!twin) signs.push(sign);
    return !twin;
  };

  // --- the simulated control ---------------------------------------------------------------------
  const lanes = new Map((map?.lanes ?? []).map(lane => [lane.id, lane]));
  const movements = new Map((map?.movements ?? []).map(m => [m.id, m]));
  const stops = new Map((map?.stop_lines ?? []).map(stop => [stop.id, stop]));
  const allWay = new Set((map?.all_way_stops ?? []).flatMap(group => group.movement_ids));
  const approaches = new Map(); // code and road end -> the lanes of one approach
  const control = (code, movementId, stopId, evidence) => {
    const lane = lanes.get(movements.get(movementId)?.incoming_lane_id);
    if (!lane) return;
    const key = `${code}|${lane.source_way_id ?? lane.id}|${lane.source_direction}|${lane.source_end_node ?? lane.id}`;
    const entry = approaches.get(key) ?? approaches.set(key, { code, evidence, lanes: new Map(), all_way: false }).get(key);
    const line = stops.get(stopId)?.line_m, end = lane.centerline_m.at(-1);
    entry.lanes.set(lane.id, { lane, at: line ? [(line[0][0] + line.at(-1)[0]) / 2, (line[0][1] + line.at(-1)[1]) / 2, ((line[0][2] ?? 0) + (line.at(-1)[2] ?? 0)) / 2] : end });
    entry.all_way ||= allWay.has(movementId);
  };
  for (const row of map?.stop_controls ?? []) control("stop", row.movement_id, row.stop_line_id, "simulated stop");
  for (const rule of map?.yield_rules ?? []) {
    if (/^osm-(yield|roundabout-yield):/.test(rule.id)) control("give_way", rule.movement_id, null, rule.id.startsWith("osm-roundabout") ? "simulated give way at a roundabout" : "simulated give way");
    else skip("give way between lanes that merge (no sign)");
  }
  for (const { code, evidence, lanes: group, all_way } of approaches.values()) {
    const rows = [...group.values()], mean = k => rows.reduce((sum, row) => sum + (row.at[k] ?? 0), 0) / rows.length;
    const [a, b] = rows[0].lane.centerline_m.slice(-2);
    signs.push({ code, evidence, at: [mean(0), mean(1), mean(2)], travel: Math.atan2(b[1] - a[1], b[0] - a[0]), ...(all_way && { all_way }) });
  }
  // Japan, 横断歩道 (407-A) at a crossing without signals, one for each direction that drives over it.
  if (own.crossingSigns) for (const crossing of map?.crosswalks ?? []) {
    if (crossing.signal_group_id || crossing.painted === false || !(crossing.path_m?.length >= 2)) continue;
    const mid = [0, 1].map(k => (crossing.path_m[0][k] + crossing.path_m.at(-1)[k]) / 2);
    for (const lane of lanes.values()) {
      if (nearest(lane.centerline_m, mid) > 1.5) continue;
      let best = 1;
      for (let i = 2; i < lane.centerline_m.length; i++) if (nearest([lane.centerline_m[i - 1], lane.centerline_m[i]], mid) < nearest([lane.centerline_m[best - 1], lane.centerline_m[best]], mid)) best = i;
      const [a, b] = [lane.centerline_m[best - 1], lane.centerline_m[best]], travel = Math.atan2(b[1] - a[1], b[0] - a[0]);
      add({ code: "crossing", evidence: "simulated crossing without signals", at: [mid[0], mid[1], a[2] ?? 0], travel });
    }
  }
  if (!source) return { signs, omitted };

  // --- the map ------------------------------------------------------------------------------------
  const { roads, marks, restrictions } = source;
  const byId = new Map(roads.map(road => [road.id, road]));
  const at = new Map(); // node -> [{ road, i }]
  for (const road of roads) road.ids.forEach((id, i) => (at.get(id) ?? at.set(id, []).get(id)).push({ road, i }));
  // Heading of the way at its node i, along the way (+1) or against it (-1).
  const heading = (road, i, dir) => {
    const j = Math.max(0, Math.min(road.line.length - 2, dir > 0 ? i : i - 1)), a = road.line[j], b = road.line[j + 1];
    return wrap(Math.atan2(b[1] - a[1], b[0] - a[0]) + (dir > 0 ? 0 : Math.PI));
  };
  const simulated = new Map(); // way -> its simulated lane lines
  for (const lane of lanes.values()) (simulated.get(lane.source_way_id) ?? simulated.set(lane.source_way_id, []).get(lane.source_way_id)).push(lane.centerline_m);
  const onSimulated = (road, p) => (simulated.get(road.id) ?? []).some(line => nearest(line, p) < 12);

  // The arms whose traffic arrives at a node, with its heading.
  const arriving = (node, on) => on.flatMap(({ road, i }) => [1, -1]
    .filter(dir => oneWay(road) !== -dir && (dir > 0 ? i > 0 : i < road.line.length - 1))
    .map(dir => heading(road, i - dir, dir)));
  const back = (p, travel, by) => [p[0] - Math.cos(travel) * by, p[1] - Math.sin(travel) * by];

  // Stop and give-way nodes, direction signs and the mini roundabout.
  for (const mark of marks) {
    const { tags } = mark, on = (at.get(mark.id) ?? []).filter(e => DRIVE.test(e.road.tags.highway));
    const kind = tags.highway === "stop" ? "stop" : tags.highway === "give_way" ? "give_way" : null;
    if (kind) {
      if (!on.length) { skip("stop or give way on a path or cycle track (a road marking)"); continue; }
      const { road, i } = on[0];
      const all = kind === "stop" && tags.stop === "all";
      if (onSimulated(road, mark.at)) {
        // Signed already only if the control holds this very direction of traffic.
        const given = tags[`${kind}:direction`] ?? tags.direction;
        const facing = given === "forward" ? heading(road, i, 1) : given === "backward" ? heading(road, i, -1) : null;
        if (!signs.some(s => s.code === kind && distance(s.at, mark.at) < 30 && (facing === null || Math.abs(wrap(s.travel - facing)) < 1.2))) skip(`mapped ${kind.replace("_", " ")} the simulation does not enforce`);
        continue;
      }
      // All-way stop mapped once, at the junction: every arm has its sign.
      if (all && new Set(on.flatMap(e => [e.i > 0 && `${e.road.id}-`, e.i < e.road.line.length - 1 && `${e.road.id}+`]).filter(Boolean)).size > 2) {
        for (const travel of arriving(mark.id, on)) add({ code: kind, evidence: "mapped node", at: back(mark.at, travel, 6), travel, node: mark.id, all_way: true });
        continue;
      }
      const given = tags[`${kind}:direction`] ?? tags.direction;
      const dir = given === "forward" ? 1 : given === "backward" ? -1 : oneWay(road) || (i >= (road.line.length - 1) / 2 ? 1 : -1);
      add({ code: kind, evidence: "mapped node", at: mark.at, travel: heading(road, i, dir), node: mark.id, ...(all && { all_way: true }) });
      continue;
    }
    if (tags.highway === "mini_roundabout") {
      if (!own.miniRoundabout) { skip("mini roundabout outside Britain"); continue; }
      for (const travel of arriving(mark.id, on)) add({ code: "mini_roundabout", evidence: "mapped mini roundabout", at: back(mark.at, travel, 6), travel, node: mark.id });
      continue;
    }
    const code = own.osmCodes?.[tags.traffic_sign];
    if (!code) { skip(`traffic sign ${tags.traffic_sign}: no face drawn`); continue; }
    const faces = compass(tags.direction); // the way the sign's face looks, where mapped as a bearing
    if (on.length) {
      const { road, i } = on[0];
      const dir = tags.direction === "forward" ? 1 : tags.direction === "backward" ? -1 : code === "no_entry" ? -oneWay(road) : oneWay(road);
      if (!dir) { skip(`traffic sign ${tags.traffic_sign} on a two-way road without a direction`); continue; }
      add({ code, evidence: "mapped sign", at: mark.at, travel: heading(road, i, dir), node: mark.id });
    } else {
      const road = roads.filter(r => DRIVE.test(r.tags.highway)).map(r => ({ r, d: nearest(r.line, mark.at) })).sort((a, b) => a.d - b.d)[0];
      if (faces === null && !(road?.d < 15)) { skip(`traffic sign ${tags.traffic_sign} with no road and no direction`); continue; }
      let travel = faces === null ? null : wrap(faces + Math.PI);
      if (travel === null) { const [a, b] = road.r.line; travel = Math.atan2(b[1] - a[1], b[0] - a[0]); }
      add({ code, evidence: "mapped sign", at: mark.at, travel, node: mark.id, fixed: true });
    }
  }

  // Turn restrictions: the sign stands on the approach the restriction starts from.
  for (const { tags, from, via } of restrictions) {
    const conditional = tags["restriction:conditional"];
    const [, kind, time] = /^\s*(\w+)\s*(?:@\s*\(?([^)]*)\)?)?/.exec(tags.restriction ?? conditional ?? "") ?? [];
    const code = { no_left_turn: "no_left", no_right_turn: "no_right", only_straight_on: "ahead_only", no_u_turn: "no_u_turn" }[kind];
    if (!code) { skip(`turn restriction ${kind ?? "of unknown kind"}: no sign drawn`); continue; }
    if (code === "ahead_only" && !own.aheadOnly || code === "no_u_turn" && !own.noUTurn) { skip(`turn restriction ${kind}: no face drawn for this country`); continue; }
    const road = byId.get(from);
    const viaNodes = via.flatMap(v => v.type === "node" ? [v.ref] : byId.get(v.ref)?.ids ?? []);
    const i = road?.ids.findIndex(id => viaNodes.includes(id));
    if (!road || i < 0) { skip("turn restriction whose from road or via is outside the map"); continue; }
    const dir = oneWay(road) || (i >= (road.ids.length - 1) / 2 ? 1 : -1);
    const travel = heading(road, i - dir, dir), p = road.line[i];
    if (!add({ code, evidence: "turn restriction", at: back(p, travel, 6), travel, node: road.ids[i], ...(conditional && !tags.restriction && { time }) }))
      skip("turn restriction sharing one sign with another");
  }

  // One-way streets: where one-way travel begins, and the far end where nobody may turn in.
  const named = road => road.tags.name ?? road.tags.ref ?? null;
  const divided = road => {
    const { at: mid, yaw } = along(road.line, road.line.reduce((s, p, i) => i ? s + distance(p, road.line[i - 1]) : 0, 0) / 2), dir = oneWay(road);
    return roads.some(other => other !== road && street(other) && oneWay(other) && named(other) && named(other) === named(road) && nearest(other.line, mid) < DUAL_M &&
      other.line.slice(1).some((b, i) => Math.cos(Math.atan2(b[1] - other.line[i][1], b[0] - other.line[i][0]) + (oneWay(other) < 0 ? Math.PI : 0) - yaw - (dir < 0 ? Math.PI : 0)) < -0.8 &&
        nearest([other.line[i], b], mid) < DUAL_M));
  };
  // The other roads at a node; `carries`: the same street runs on one-way there, so nothing begins or ends.
  const others = (road, node) => (at.get(node) ?? []).filter(e => e.road !== road && DRIVE.test(e.road.tags.highway));
  const carries = (road, node, starting) => others(road, node).some(({ road: o, i }) => oneWay(o) && !ring(o) && (named(o) === named(road)) &&
    i === ((oneWay(o) > 0) === starting ? o.ids.length - 1 : 0));
  for (const road of roads) {
    const dir = oneWay(road);
    if (!dir || !street(road)) continue;
    if (ring(road) || road.tags.highway.endsWith("_link")) { skip("one-way roundabout or slip road (no one-way sign)"); continue; }
    if (divided(road)) { skip("half of a divided road (no one-way sign)"); continue; }
    const n = road.ids.length, first = dir > 0 ? 0 : n - 1, last = dir > 0 ? n - 1 : 0;
    const except = road.tags["oneway:bicycle"] === "no" && { except_cycles: true };
    const length = road.line.reduce((s, p, i) => i ? s + distance(p, road.line[i - 1]) : 0, 0);
    const line = dir > 0 ? road.line : [...road.line].reverse();
    const inside = (from, travelBack) => { const p = along(line, travelBack ? length - from : from); return { at: p.at, travel: wrap(p.yaw + (travelBack ? Math.PI : 0)) }; };
    const joins = node => others(road, node).some(e => street(e.road));
    if (joins(road.ids[first]) && !carries(road, road.ids[first], true) && own.onewayAtStart !== false)
      add({ code: "oneway", evidence: "one-way street begins", ...inside(Math.min(INSIDE_M + 2, length / 2), false), node: road.ids[first], ...except });
    if (joins(road.ids[last]) && !carries(road, road.ids[last], false))
      add({ code: "no_entry", evidence: "one-way street ends", ...inside(Math.min(INSIDE_M, length / 2), true), node: road.ids[last], ...except });
    if (!own.onewayFacesCross) continue;
    // United States: ONE WAY faces every approach that meets the street (MUTCD 2B.40).
    for (let i = 0; i < n; i++) for (const { road: cross, i: j } of others(road, road.ids[i])) {
      if (!street(cross) || named(cross) === named(road)) continue;
      for (const d of [1, -1]) {
        if (oneWay(cross) === -d || (d > 0 ? j === 0 : j === cross.line.length - 1)) continue;
        const travel = heading(cross, j - d, d), flow = heading(road, i === last ? i - dir : i, dir);
        const turn = Math.sin(flow - travel);
        if (Math.abs(turn) < 0.5) continue;
        add({ code: turn > 0 ? "oneway_left" : "oneway_right", evidence: "one-way street crossed", node: road.ids[i], travel,
          at: [road.line[i][0] - Math.cos(travel) * 7, road.line[i][1] - Math.sin(travel) * 7] });
      }
    }
  }

  // Changes of speed limit, and roads closed to motorcycles: a sign where traffic passes from a road that differs.
  const limit = road => { const m = /^(\d+)( mph)?$/.exec(road.tags.maxspeed ?? ""); return m ? `${m[1]}${m[2] ?? ""}` : null; };
  // A slip road takes a sign only where it carries a street's own name on (its limit is otherwise the junction's).
  const link = road => road.tags.highway.endsWith("_link");
  const unsigned = new Set();
  for (const road of roads) if (!street(road)) {
    if (limit(road) && road.tags.highway === "service") unsigned.add("speed limit on a service road (no sign)");
    if (own.motorcycleBan && road.tags.motorcycle === "no") unsigned.add("motorcycle=no on a service road or path (no sign)");
  }
  for (const why of unsigned) skip(why);
  for (const [node, entries] of at) {
    const drive = entries.filter(e => street(e.road) && !ring(e.road));
    if (drive.length < 2) continue;
    for (const { road, i } of drive) for (const dir of [1, -1]) {
      // traffic leaving this node going `dir` along road
      if (oneWay(road) === -dir || (dir > 0 ? i === road.line.length - 1 : i === 0)) continue;
      const arrive = drive.filter(e => e.road !== road && (oneWay(e.road) === 0 || (oneWay(e.road) > 0 ? e.i > 0 : e.i < e.road.line.length - 1)) &&
        (!link(e.road) && !link(road) || named(e.road) === named(road)));
      const same = arrive.filter(e => named(e.road) === named(road)), from = same.length ? same : arrive;
      const start = () => { const travel = heading(road, i, dir); return { travel, at: [road.line[i][0] + Math.cos(travel) * INSIDE_M * 2, road.line[i][1] + Math.sin(travel) * INSIDE_M * 2], node }; };
      const value = limit(road);
      if (value && from.length && from.every(e => limit(e.road) && limit(e.road) !== value))
        add({ code: "speed", value: parseInt(value, 10), evidence: "speed limit changes", ...start() });
      if (own.motorcycleBan && road.tags.motorcycle === "no" && arrive.length && arrive.every(e => e.road.tags.motorcycle !== "no"))
        add({ code: "no_motorcycle", evidence: "motorcycle=no begins", ...start() });
    }
  }

  // Street names at junctions of differently named streets (one junction per cluster of nodes).
  const junctions = [];
  for (const [node, entries] of at) {
    const drive = entries.filter(e => street(e.road) && e.road.tags.name && !ring(e.road));
    if (new Set(drive.map(e => e.road.tags.name)).size < 2) continue;
    const p = drive[0].road.line[drive[0].i];
    let junction = junctions.find(j => distance(j.at, p) < 25);
    if (!junction) junctions.push(junction = { node, at: p, arms: [] });
    for (const { road, i } of drive) for (const step of [1, -1]) {
      if (step > 0 ? i === road.line.length - 1 : i === 0) continue;
      const out = heading(road, i, step);
      if (!junction.arms.some(a => a.name === road.tags.name && Math.abs(wrap(a.out - out)) < 0.7))
        junction.arms.push({ name: road.tags.name, en: road.tags["name:en"], out, arrives: oneWay(road) !== step, at: road.line[i] });
    }
  }
  // Japan: the names the map gives junctions, one of each (nodes of a name within 60 m are one junction, assumed).
  const spots = [];
  for (const item of own.streetNames === "intersection" ? source.junctions ?? [] : []) {
    if (spots.some(spot => spot.name === item.name && distance(spot.at, item.at) < 60)) continue;
    spots.push(item);
    signs.push({ code: "junction_name", evidence: "junction name", at: item.at, travel: 0, names: [{ name: item.name, ...(item.en && { en: item.en }) }] });
  }
  for (const junction of junctions) {
    const label = arm => ({ name: arm.name, ...(arm.en && { en: arm.en }) });
    if (own.streetNames === "wall") {
      for (const arm of junction.arms) add({ code: "wall_name", evidence: "street name", at: arm.at, travel: arm.out, node: junction.node, names: [label(arm)] });
    } else if (own.streetNames === "blades") {
      const names = junction.arms.filter((arm, i) => junction.arms.findIndex(a => a.name === arm.name) === i);
      const arm = junction.arms.find(a => a.arrives) ?? junction.arms[0], travel = wrap(arm.out + Math.PI);
      signs.push({ code: "blades", evidence: "street name", at: [arm.at[0] - Math.cos(travel) * 7, arm.at[1] - Math.sin(travel) * 7], travel, node: junction.node,
        names: names.slice(0, 2).map(a => ({ ...label(a), yaw: a.out })) });
    } else if (own.streetNames === "intersection") {
      // 道路の通称名 (119): the main roads' own names, one for each way a road is driven, not nearer than 150 m to the last (assumed).
      for (const arm of junction.arms) {
        const main = roads.some(road => road.tags.name === arm.name && /^(trunk|primary|secondary)$/.test(road.tags.highway));
        const travel = wrap(arm.out + Math.PI), name = arm.name.split(";")[0];
        if (!main || !arm.arrives || signs.some(s => s.code === "road_name" && s.names[0].name === name && Math.abs(wrap(s.travel - travel)) < 0.8 && distance(s.at, arm.at) < 150)) continue;
        add({ code: "road_name", evidence: "street name", at: [arm.at[0] - Math.cos(travel) * 8, arm.at[1] - Math.sin(travel) * 8], travel, node: junction.node, names: [{ name, ...(arm.en && { en: arm.en }) }] });
      }
    } else {
      for (const arm of junction.arms) {
        if (!arm.arrives) continue;
        const cross = junction.arms.find(a => a.name !== arm.name), travel = wrap(arm.out + Math.PI);
        // Both halves of a divided road meet the same street: one plate for each way it is approached.
        if (cross && !signs.some(s => s.code === "name" && s.names[0].name === cross.name && Math.abs(wrap(s.travel - travel)) < 0.8 && distance(s.at, arm.at) < NAME_M))
          add({ code: "name", evidence: "street name", at: [arm.at[0] - Math.cos(travel) * 8, arm.at[1] - Math.sin(travel) * 8], travel, node: junction.node, names: [label(cross)] });
      }
    }
  }
  return { signs, omitted };
}
