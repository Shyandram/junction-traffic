// Pedestrians of an imported place (docs/superpowers/specs/2026-12-23-place-pedestrians-design.md). Only used when a
// level is asked for; without one the importer's path is unchanged. The walking network is the mapped footways and
// crossings, plus paths beside roads that have none mapped (marked inferred). Nothing here decides how people or drivers
// behave: a crossing is bound only where the core's existing rules cover it.
import { requireValid } from "./road-map.mjs";
import { offsetSiteRoad, clipSiteRoad, inSiteExtent } from "./site-geometry.mjs";
import { laneLength } from "./site-stop-clearance.mjs";
import { mappedCrossings } from "./site-crossings.mjs";

// People per hour over the whole place. ASSUMED: there is no count for any of these places.
export const WALKER_RATES = { none: 0, few: 200, some: 600, many: 1800 };
// The rates are for a place up to the largest built-in one, 300 m square. A larger selection gets them in proportion to its
// area, so that its streets are as busy as theirs, at most four times over (ASSUMED).
const RATE_AREA_M2 = 300 * 300, RATE_SCALE_MAX = 4;
export const walkerScale = ([[x0, y0], [x1, y1]]) => Math.min(RATE_SCALE_MAX, Math.max(1, (x1 - x0) * (y1 - y0) / RATE_AREA_M2));
// closed_loop.pedestrian_crowd with the values of the v0.7 register K-124 to K-129 (V7-01: not signed off).
export const WALKER_CROWD = { version: "social-force-v1", tau_s: 0.5, ped_a: 25, ped_b: 0.08, wall_a: 10, wall_b: 0.1,
  veh_a: 0.93, veh_b: 1.54, body_radius_m: 0.3 };
// The engine's desired speed, uniform 1.1 to 1.6 m/s (register K-133; Helbing and Molnar 1995 measured 1.34 +- 0.26 m/s).
export const WALKER_SPEED_MPS = [1.1, 0.5];

// All ASSUMED geometry, metres.
const BODY = 0.25;            // half the core's walker box
const BEHIND_KERB = 0.75;     // a crossing's end, where people wait, beyond the carriageway
const ISLAND_MIN = 1.5;       // carriageway-free stretch of a crossing that people can stand on
const SPLIT_FROM = 25;        // a crossing further than this from both ends of its road piece splits the road there
const EDGE = BODY + 0.1;      // a walking line beside a road without a pavement, from the carriageway edge
const PAVEMENT = 1.0;         // a tagged but unmapped pavement, from the carriageway edge
const MAPPED_NEAR = 10;       // a footway mapped this far out, along the same side, is that side's footway: nothing is inferred
const BUILT_NEAR = 20;        // an unmapped line is only assumed where there are buildings
const JOIN_M = 4, JOIN_CROSSING_M = 7, MIN_TRIP_M = 15;
const ROOM_M = 0.8;  // [assumption] a walker strays no farther than this from a footway line, however wide the pavement

const SIDE_ROADS = new Set(["primary", "secondary", "tertiary", "unclassified", "residential", "living_street"]);
const WALK_WAYS = new Set(["footway", "pedestrian", "path"]);
const PUBLIC = new Set([undefined, "yes", "designated", "permissive", "official"]);

const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
function segmentDistance([x, y], a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l)) : 0;
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
}
const lineDistance = (p, line) => line.slice(1).reduce((best, b, i) => Math.min(best, segmentDistance(p, line[i], b)), Infinity);
const meets = (a, b, c, d) => {
  const ux = b[0] - a[0], uy = b[1] - a[1], vx = d[0] - c[0], vy = d[1] - c[1], k = ux * vy - uy * vx;
  if (Math.abs(k) < 1e-9) return null;
  const t = ((c[0] - a[0]) * vy - (c[1] - a[1]) * vx) / k, s = ((c[0] - a[0]) * uy - (c[1] - a[1]) * ux) / k;
  return t >= 0 && t <= 1 && s >= 0 && s <= 1 ? t : null;
};
// Station along `line` where it first crosses `chord`, or null.
function crossingStation(line, chord) {
  let at = 0;
  for (let i = 1; i < line.length; i++) {
    const length = dist(line[i - 1], line[i]);
    const t = meets(line[i - 1], line[i], chord[0], chord.at(-1));
    if (t !== null) return at + t * length;
    at += length;
  }
  return null;
}
// Point at station s; straight on past either end.
function pointAt(line, s) {
  let at = 0;
  for (let i = 1; i < line.length; i++) {
    const length = dist(line[i - 1], line[i]);
    if (s <= at + length || i === line.length - 1) return lerp(line[i - 1], line[i], length ? (s - at) / length : 0);
    at += length;
  }
  return line[0];
}
const stationsOf = line => line.reduce((sums, p, i) => (sums.push(i ? sums[i - 1] + dist(line[i - 1], p) : 0), sums), []);
function insidePolygon([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

// Before the road is cut into pieces: the mapped crossings, and which of their road nodes must split the road.
// context: { walk: parsed walk snapshot, ways, nodes (road snapshot), roads, project, bound, diagnose }.
export function prepareSiteWalkers({ walk, nodes, roads, project, bound, diagnose }) {
  const { mapped, ringed: ringedAll, walkNodes, walkWays, at, known, roadsAt, tagsOf } = mappedCrossings({ walk, nodes, roads, project, bound });
  const bindable = [];
  for (const crossing of mapped) {
    if (crossing.kind) bindable.push(crossing);
    else diagnose("approximation", "walk_crossing_unmarked_unbound", { way_id: crossing.id });
  }
  // A roundabout and the forks leading to it are junctions a few metres apart. Cutting a lane back behind a crossing there
  // lengthens the paths through them and vehicles then meet on the ring (measured at Oxford, The Plain): left unbound.
  const ringed = new Set(bindable.filter(crossing => ringedAll.has(crossing)));

  // A road node splits the road when the crossing there is far from both ends of its piece, or has a signal of its own.
  const splitNodes = new Set(), controls = new Map();
  const cut = id => (roadsAt.get(id)?.length ?? 0) > 1 || ["traffic_signals", "stop", "give_way"].includes(tagsOf(id).highway);
  for (const crossing of bindable) for (const id of crossing.shared) {
    const [{ way }] = roadsAt.get(id), i = way.nodes.indexOf(id);
    const run = step => {
      let length = 0;
      for (let k = i; k + step >= 0 && k + step < way.nodes.length; k += step) {
        if (!inSiteExtent(at(way.nodes[k + step]), bound)) break; // the selection's edge ends the road too
        length += dist(at(way.nodes[k]), at(way.nodes[k + step]));
        if (cut(way.nodes[k + step])) return { length, signal: tagsOf(way.nodes[k + step]).highway === "traffic_signals" };
      }
      return { length, signal: false };
    };
    const back = run(-1), forward = run(1);
    if (ringed.has(crossing) || back.length <= SPLIT_FROM || forward.length <= SPLIT_FROM || !nodes.has(id)) continue;
    splitNodes.add(id);
    if (crossing.kind === "signals" && tagsOf(id).highway !== "traffic_signals" && !back.signal && !forward.signal) {
      controls.set(id, { wayId: crossing.id, parts: [{ node: id }], controllers: [id] });
    }
  }
  for (const crossing of ringed) diagnose("approximation", "walk_crossing_unbound", { way_id: crossing.id, reason: "roundabout_approach" });
  return { walkNodes, walkWays, crossings: bindable.filter(crossing => !ringed.has(crossing)),
    splitNodes, controls, at, known, diagnose, project, bound, roads, scale: walkerScale(bound) };
}

// The carriageway as covered by lanes and junction paths.
function envelopeOf(lanes, movements) {
  const width = new Map(lanes.map(lane => [lane.id, lane.width_m]));
  const cells = new Map(), CELL = 10;
  const add = (line, half) => line.slice(1).forEach((b, i) => {
    const a = line[i];
    for (let x = Math.floor((Math.min(a[0], b[0]) - half - 1) / CELL); x <= Math.floor((Math.max(a[0], b[0]) + half + 1) / CELL); x++) {
      for (let y = Math.floor((Math.min(a[1], b[1]) - half - 1) / CELL); y <= Math.floor((Math.max(a[1], b[1]) + half + 1) / CELL); y++) {
        const key = `${x},${y}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push([a, b, half]);
      }
    }
  });
  for (const lane of lanes) add(lane.centerline_m, lane.width_m / 2);
  for (const move of movements) add(move.path_m, Math.max(width.get(move.incoming_lane_id), width.get(move.outgoing_lane_id)) / 2);
  return (p, margin = 0) => (cells.get(`${Math.floor(p[0] / CELL)},${Math.floor(p[1] / CELL)}`) ?? [])
    .some(([a, b, half]) => segmentDistance(p, a, b) <= half + margin);
}

// The stretches [from, to] of a crossing line that lie on the carriageway, islands of ISLAND_MIN or more between them.
function legsOf(line, onRoad) {
  const length = stationsOf(line).at(-1), STEP = 0.1, REACH = 30, inside = [];
  for (let s = -REACH; s <= length + REACH; s += STEP) if (onRoad(pointAt(line, s))) inside.push(s);
  const runs = [];
  for (const s of inside) {
    if (runs.length && s - runs.at(-1)[1] < ISLAND_MIN) runs.at(-1)[1] = s;
    else runs.push([s, s]);
  }
  // Only the carriageway the mapped line itself crosses, not another road further along its extension.
  return runs.filter(([a, b]) => b > 0 && a < length).map(([a, b]) => [a - BEHIND_KERB, b + BEHIND_KERB]);
}

// After the road network: crosswalks with their signal groups, the walking graph, and where trips may start and end.
export function buildSiteWalkers(prepared, lanes, network, level, { rooms = false } = {}) {
  const { walkNodes, walkWays, crossings, at, known, diagnose, project, bound, roads } = prepared;
  const onRoad = envelopeOf(lanes, network.movements);
  const z = lanes[0]?.centerline_m[0][2] ?? 0;
  const point = p => [p[0], p[1], z];
  const graph = { nodes: new Map(), links: [] };
  const node = (id, p, source) => {
    if (!graph.nodes.has(id)) graph.nodes.set(id, { id, position_m: point(p), ...(source && { source_osm_node_id: source }) });
    return id;
  };
  const link = (from, to, extra = {}) => {
    if (from === to || dist(graph.nodes.get(from).position_m, graph.nodes.get(to).position_m) < 1e-3) return;
    const key = `walk:${from}>${to}`;
    if (graph.links.some(row => row.id === key)) return;
    graph.links.push({ id: key, from_node_id: from, to_node_id: to, ...extra }, { id: `walk:${to}>${from}`, from_node_id: to, to_node_id: from, ...extra });
  };
  // A walking line that may not enter the carriageway: its stretches between consecutive points that stay off it.
  const offRoad = (a, b, margin = BODY) => {
    const steps = Math.max(1, Math.ceil(dist(a, b) / 0.25));
    for (let i = 0; i <= steps; i++) if (onRoad(lerp(a, b, i / steps), margin - 0.01)) return false;
    return true;
  };

  const crosswalks = [], groups = [], ends = [];
  const claimed = [];
  for (const crossing of crossings) {
    const stations = stationsOf(crossing.line);
    const legs = legsOf(crossing.line, p => onRoad(p));
    const made = [];
    let reason = legs.length ? null : "not_on_carriageway";
    for (const [from, to] of legs) {
      const a = pointAt(crossing.line, from), b = pointAt(crossing.line, to);
      if (!inSiteExtent(a, bound) || !inSiteExtent(b, bound)) { reason = "outside_selection"; break; }
      if (lanes.some(lane => crossingStation(lane.centerline_m, [a, b]) !== null)) { reason = "crosses_a_lane"; break; }
      if (onRoad(a, BODY) || onRoad(b, BODY)) { reason = "no_footing"; break; }
      const conflicts = network.movements.filter(move => crossingStation(move.path_m, [a, b]) !== null).map(move => move.id);
      if (!conflicts.length) { reason = "no_junction_path"; break; }
      // The same stretch of road already has a crosswalk (two ways or a node and a way mapping one crossing).
      const middle = lerp(a, b, 0.5);
      if (claimed.some(other => dist(other, middle) < 3)) { reason = "duplicate"; break; }
      let controller;
      if (crossing.kind === "signals") {
        const own = new Set(conflicts);
        const found = (network.signal_groups ?? []).filter(group => group.movement_ids.some(id => own.has(id)));
        controller = found.length ? Math.min(...found.map(group => group.source_node_id)) : undefined;
        if (controller === undefined) { reason = "signal_not_modelled"; break; }
      }
      made.push({ from, to, a, b, conflicts, controller, middle });
    }
    if (reason) { diagnose("approximation", "walk_crossing_unbound", { way_id: crossing.id, reason }); continue; }
    for (const [index, leg] of made.entries()) {
      claimed.push(leg.middle);
      const id = `walk-crossing:${crossing.id}:${index}`;
      const first = node(`${id}:a`, leg.a), second = node(`${id}:b`, leg.b);
      let signal;
      if (leg.controller !== undefined) {
        signal = `phase:walk:${crossing.id}:${index}`;
        groups.push({ id: signal, source_node_id: leg.controller, movement_ids: [], stop_line_ids: [], crossing_role: "pedestrian" });
      }
      crosswalks.push({ id, path_m: [point(leg.a), point(leg.b)], conflict_movement_ids: leg.conflicts,
        ...(crossing.way ? { source_osm_way_id: crossing.id } : { source_osm_node_id: crossing.id }),
        ...(signal && { signal_group_id: signal, source_signal_controller_node_id: leg.controller }) });
      graph.links.push({ id: `${id}:forward`, from_node_id: first, to_node_id: second, crosswalk_id: id },
        { id: `${id}:reverse`, from_node_id: second, to_node_id: first, crosswalk_id: id });
    }
    made.forEach((leg, index) => {
      const id = `walk-crossing:${crossing.id}:${index}`;
      ends.push(`${id}:a`, `${id}:b`);
    });
    // The rest of the mapped line: from its ends and across islands to the crosswalk ends.
    const chain = [];
    const vertex = (s, id) => chain.push({ s, id });
    crossing.nodeIds?.forEach((osm, i) => {
      if (made.some(leg => stations[i] >= leg.from - 0.05 && stations[i] <= leg.to + 0.05)) {
        // A mapped end within the kerb margin keeps its connections, through the nearer crosswalk end.
        const leg = made.find(row => stations[i] >= row.from - 0.05 && stations[i] <= row.to + 0.05);
        if ((i === 0 || i === crossing.nodeIds.length - 1) && !onRoad(crossing.line[i], BODY)) {
          node(`osm-walk:${osm}`, crossing.line[i], osm);
          link(`osm-walk:${osm}`, `walk-crossing:${crossing.id}:${made.indexOf(leg)}:${i === 0 ? "a" : "b"}`);
        } else if (i === 0 || i === crossing.nodeIds.length - 1) {
          graph.alias ??= new Map();
          graph.alias.set(osm, `walk-crossing:${crossing.id}:${made.indexOf(leg)}:${i === 0 ? "a" : "b"}`);
        }
        return;
      }
      vertex(stations[i], node(`osm-walk:${osm}`, crossing.line[i], osm));
    });
    made.forEach((leg, index) => {
      vertex(leg.from, `walk-crossing:${crossing.id}:${index}:a`);
      vertex(leg.to, `walk-crossing:${crossing.id}:${index}:b`);
    });
    chain.sort((x, y) => x.s - y.s);
    for (let i = 1; i < chain.length; i++) {
      const a = graph.nodes.get(chain[i - 1].id).position_m, b = graph.nodes.get(chain[i].id).position_m;
      if (offRoad(a, b)) link(chain[i - 1].id, chain[i].id);
    }
  }

  // Mapped footways. A stretch that enters the carriageway and is no crossing is left out: nobody is sent to jaywalk.
  const mappedLines = [];   // every footway the map has, the omitted stretches too
  let cutStretches = 0;
  for (const way of walkWays) {
    const tags = way.tags ?? {};
    if (!WALK_WAYS.has(tags.highway) || tags.footway === "crossing" || tags.area === "yes" || !way.nodes.every(known)) continue;
    if (tags.highway === "path" && !["yes", "designated"].includes(tags.foot)) continue;
    if (!PUBLIC.has(tags.foot ?? tags.access) || [tags.layer, tags.level].some(v => v !== undefined && v !== "0") ||
        [tags.bridge, tags.tunnel].some(v => v !== undefined && v !== "no")) continue;
    for (let i = 1; i < way.nodes.length; i++) {
      // Cut to the selection, not dropped: a block's footway is often one long segment that leaves it.
      const [piece] = clipSiteRoad([way.nodes[i - 1], way.nodes[i]].map(id => ({ id, point: at(id) })), bound);
      if (!piece) continue;
      const pair = piece.map(v => v.id), line = piece.map(v => v.point.slice(0, 2));
      mappedLines.push(line);
      if (!offRoad(line[0], line[1])) { cutStretches++; continue; }
      const [from, to] = pair.map((osm, k) => osm === null ? node(`walk-edge:${way.id}:${i}:${k}`, line[k])
        : graph.alias?.get(osm) ?? node(`osm-walk:${osm}`, line[k], osm));
      link(from, to);
    }
  }
  if (cutStretches) diagnose("approximation", "walk_way_on_carriageway_omitted", { count: cutStretches });

  // Roads without a mapped footway beside them.
  const buildings = walkWays.filter(way => (way.tags?.building || way.tags?.["building:part"]) && way.nodes.length > 3 && way.nodes.every(known))
    .map(way => way.nodes.map(at)).map(ring => ({ ring, x: ring.map(p => p[0]), y: ring.map(p => p[1]) }))
    .map(({ ring, x, y }) => ({ ring, min: [Math.min(...x), Math.min(...y)], max: [Math.max(...x), Math.max(...y)] }));
  const nearBuilding = (p, reach) => buildings.filter(b => p[0] >= b.min[0] - reach && p[0] <= b.max[0] + reach && p[1] >= b.min[1] - reach && p[1] <= b.max[1] + reach);
  const inBuilding = p => nearBuilding(p, BODY).some(b => insidePolygon(p, b.ring) || lineDistance(p, b.ring) < BODY);
  const built = p => nearBuilding(p, BUILT_NEAR).some(b => insidePolygon(p, b.ring) || lineDistance(p, b.ring) <= BUILT_NEAR);
  // Whether a footway runs alongside at p: parallel to the walking line, close, and not across the road from it.
  const alongside = (p, along, out) => mappedLines.some(([a, b]) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
    if (!length || Math.abs(dx * along[0] + dy * along[1]) < 0.9 * length) return false;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (length * length)));
    const ex = a[0] + t * dx - p[0], ey = a[1] + t * dy - p[1];
    return Math.hypot(ex, ey) < MAPPED_NEAR && ex * out[0] + ey * out[1] > -EDGE - 1;
  });
  const byWay = Map.groupBy(lanes, lane => lane.source_way_id);
  const inferredMetres = { road_edge: 0, tagged_pavement: 0 };
  const chainEnds = [];
  for (const { way } of [...roads].sort((a, b) => a.way.id - b.way.id)) {
    const tags = way.tags ?? {};
    if (!SIDE_ROADS.has(tags.highway) || !byWay.has(way.id) || [tags.bridge, tags.tunnel].some(v => v && v !== "no")) continue;
    const vertices = way.nodes.map(id => ({ id, point: point(at(id)) }));
    const half = Math.max(...byWay.get(way.id).map(lane => {
      const middle = pointAt(lane.centerline_m, laneLength(lane.centerline_m) / 2);
      return lineDistance(middle, vertices.map(v => v.point)) + lane.width_m / 2;
    }));
    for (const [side, sign] of [["left", 1], ["right", -1]]) {
      const value = tags[`sidewalk:${side}`] ?? tags["sidewalk:both"] ??
        (tags.sidewalk === undefined ? undefined : ["both", side, "yes"].includes(tags.sidewalk) ? "yes" : tags.sidewalk === "separate" ? "separate" : "no");
      if (value === "separate" || tags.foot === "no") continue;
      const source = value === "yes" ? "tagged_pavement" : "road_edge";
      const offset = half + (value === "yes" ? PAVEMENT : EDGE);
      for (const [part, piece] of clipSiteRoad(vertices, bound).entries()) {
        const line = offsetSiteRoad(piece.map(v => v.point), sign * offset);
        if (line.length < 2) continue;
        const length = stationsOf(line).at(-1), STEP = 2;
        let run = [];
        const finish = () => {
          if (run.length > 2) {
            const ids = run.map((p, i) => node(`walk:${way.id}:${side}:${part}:${p.s}`, p.p));
            for (let i = 1; i < ids.length; i++) link(ids[i - 1], ids[i], { inferred: source });
            chainEnds.push(ids[0], ids.at(-1));
            inferredMetres[source] += dist(run[0].p, run.at(-1).p);
          }
          run = [];
        };
        for (let s = 0; s <= length; s = s < length && s + STEP > length ? length : s + STEP) {
          const p = pointAt(line, s), ahead = pointAt(line, Math.min(length, s + 1)), back = pointAt(line, Math.max(0, s - 1));
          const size = dist(back, ahead) || 1, along = [(ahead[0] - back[0]) / size, (ahead[1] - back[1]) / size];
          const out = [-sign * along[1], sign * along[0]];
          const usable = inSiteExtent(p, bound) && !onRoad(p, BODY - 0.01) && !inBuilding(p) && (value === "yes" || built(p)) &&
            !alongside(p, along, out) &&
            (!run.length || offRoad(run.at(-1).p, p) );
          if (usable) run.push({ s: Math.round(s * 10) / 10, p });
          else finish();
        }
        finish();
      }
    }
  }
  if (inferredMetres.road_edge + inferredMetres.tagged_pavement > 0) diagnose("approximation", "walk_paths_inferred",
    { road_edge_m: Math.round(inferredMetres.road_edge), tagged_pavement_m: Math.round(inferredMetres.tagged_pavement) });

  // Loose ends (an inferred line's ends, crosswalk ends, dead ends of footways) join the nearest other line where the
  // step between them stays off the carriageway and out of buildings.
  const degree = () => {
    const near = new Map([...graph.nodes.keys()].map(id => [id, new Set()]));
    for (const row of graph.links) { near.get(row.from_node_id).add(row.to_node_id); near.get(row.to_node_id).add(row.from_node_id); }
    return near;
  };
  const component = new Map();
  const root = id => { while (component.has(id)) id = component.get(id); return id; };
  const unite = (a, b) => { const [x, y] = [root(a), root(b)]; if (x !== y) component.set(y, x); };
  for (const row of graph.links) unite(row.from_node_id, row.to_node_id);
  const near = degree();
  const loose = [...new Set([...ends, ...chainEnds, ...[...near].filter(([, to]) => to.size <= 1).map(([id]) => id)])];
  for (const id of loose) {
    const here = graph.nodes.get(id).position_m, reach = ends.includes(id) ? JOIN_CROSSING_M : JOIN_M;
    let best, bestDistance = reach;
    for (const other of graph.nodes.values()) {
      if (other.id === id || root(other.id) === root(id)) continue;
      const d = dist(here, other.position_m);
      if (d < bestDistance && offRoad(here, other.position_m) && !inBuilding(lerp(here, other.position_m, 0.5))) [best, bestDistance] = [other.id, d];
    }
    if (best) { link(id, best); unite(id, best); }
  }

  // Trips start and end where a line stops (the selection's edge, a dead end), at bus stops and at mapped entrances.
  const linked = degree();
  const usable = [...linked].filter(([, to]) => to.size > 0).map(([id]) => id);
  const terminals = new Set(usable.filter(id => linked.get(id).size === 1));
  for (const element of walkNodes.values()) {
    const tags = element.tags ?? {};
    if (tags.highway !== "bus_stop" && !tags.entrance) continue;
    const p = project(element).slice(0, 2);
    let best, bestDistance = tags.entrance ? 5 : 10;
    for (const id of usable) {
      const d = dist(p, graph.nodes.get(id).position_m);
      if (d < bestDistance) [best, bestDistance] = [id, d];
    }
    if (best) terminals.add(best);
  }
  // A road stopped for a crossing that was not bound has no one to stop for.
  const walked = new Set(groups.map(group => group.source_node_id));
  network.signal_groups = [...(network.signal_groups ?? []).filter(group => group.crossing_role !== "motor" || walked.has(group.source_node_id)),
    ...groups];
  const used = new Set(graph.links.flatMap(row => [row.from_node_id, row.to_node_id]));
  const nodesOut = [...graph.nodes.values()].filter(row => used.has(row.id));
  // The footway rule "avoid": how far a walker's centre may step left and right of each line, short of carriageway and walls.
  if (rooms) for (const row of graph.links) {
    if (row.crosswalk_id) continue;
    const [a, b] = [row.from_node_id, row.to_node_id].map(id => graph.nodes.get(id).position_m), length = dist(a, b);
    const free = side => {
      const n = length ? [side * (a[1] - b[1]) / length, side * (b[0] - a[0]) / length] : [0, 0];
      const moved = (p, r) => [p[0] + n[0] * r, p[1] + n[1] * r];
      let room = 0;
      while (room < ROOM_M && offRoad(moved(a, room + 0.2), moved(b, room + 0.2)) && !inBuilding(moved(lerp(a, b, 0.5), room + 0.2))) room += 0.2;
      return Math.round(room * 10) / 10;
    };
    [row.room_left_m, row.room_right_m] = [free(1), free(-1)];
  }
  diagnose("approximation", "walkers_assumed_demand", { level, people_per_hour: Math.round(WALKER_RATES[level] * prepared.scale) });
  return { pedestrianNetwork: graph.links.length ? { nodes: nodesOut, links: graph.links } : undefined, crosswalks, scale: prepared.scale,
    terminals: [...terminals].sort().map(id => ({ id, position_m: graph.nodes.get(id).position_m, component: root(id) })) };
}

// Trips over the whole run at the level's rate, between two terminals of one connected part of the walking network.
export function siteWalkerTrips(walkers, level, seed, durationTicks, stepHz = 10) {
  requireValid(Object.hasOwn(WALKER_RATES, level), "Unknown pedestrian level");
  const parts = Map.groupBy(walkers.terminals, row => row.component);
  const starts = walkers.terminals.filter(row => parts.get(row.component).some(other => dist(row.position_m, other.position_m) >= MIN_TRIP_M));
  const count = starts.length ? Math.round(WALKER_RATES[level] * (walkers.scale ?? 1) * durationTicks / stepHz / 3600) : 0;
  let state = (seed ^ 0x9e3779b9) >>> 0;
  const random = () => { // mulberry32
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ state >>> 15, 1 | state);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  const trips = [];
  for (let i = 0; i < count; i++) {
    const origin = starts[Math.floor(random() * starts.length)];
    const others = parts.get(origin.component).filter(row => dist(origin.position_m, row.position_m) >= MIN_TRIP_M);
    const destination = others[Math.floor(random() * others.length)];
    trips.push({ tick: 1 + Math.floor(random() * durationTicks), origin_node_id: origin.id, destination_node_id: destination.id,
      speed_mps: Math.round((WALKER_SPEED_MPS[0] + WALKER_SPEED_MPS[1] * random()) * 1000) / 1000 });
  }
  return trips.sort((a, b) => a.tick - b.tick).map((trip, i) => ({ id: `walker-${i + 1}`, ...trip }));
}
