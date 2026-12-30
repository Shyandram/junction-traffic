// Where a lane may be changed for another by the line between them, for imported places: two lanes of one road piece (for the
// driven car, of consecutive pieces too) and direction, and only where the line the Studio draws between them is broken (the functions the Studio paints with:
// imported-lines.js and the junction blanks). A solid stretch before a stop line is so left out where the country's drawn
// line is solid there. A way whose change tags say otherwise is left to the map's own lane_change_zones, which the importer
// makes from those tags. Two users: the car named by --driven (port/driven-zones.mjs) and, only when asked for
// (laneChangeZones: "drawn-lines"), background cars (site-scenario.mjs).
import { compileLaneChangeGeometry } from "./corridor-lane-change-geometry.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { polylineLength } from "../studio/js/render/geometry.js";
import { LANE_LINE_BEFORE_STOP_M, SOLID_BEFORE_STOP_M, beforeStop, importedNeighbours, laneLineMarking, lineRules } from "../studio/js/render/imported-lines.js";
import { junctionInterior, paintBlanks } from "../studio/js/render/junction-paint.js";
import { MARKING_SPEC } from "../studio/js/render/road-markings.js";
import { laneGeometry } from "../studio/js/render/scene-builder.js";

const END_MARGIN_M = 5, MIN_CAR_WINDOW_M = 3 * 8 + 5; // the importer's own (research/site-lane-changes.mjs)

const tagged = (tags, key) => Object.keys(tags).some(name => name === key || name.startsWith(`${key}:`));

// Intervals [from, to] minus the blank runs.
function without(intervals, blanks) {
  return blanks.reduce((rows, [from, to]) => rows.flatMap(([a, b]) =>
    [[a, Math.min(b, from)], [Math.max(a, to), b]].filter(([x, y]) => y - x > 0)), intervals);
}

// Node tags and highway ways that stand at a joint between two pieces and so end a run: a signal, a sign, or another road.
const HELD = new Set(["traffic_signals", "stop", "give_way"]);
const NOT_A_ROAD = new Set(["footway", "path", "cycleway", "steps", "pedestrian", "bridleway", "corridor", "platform", "proposed", "construction"]);
// The broken line of two pieces counts as one over their joint when it reaches this near both ends.
const JOINT_M = 0.5;

function jointNodes(elements) {
  const tags = new Map(), roads = new Map();
  for (const row of elements) {
    if (row.type === "node" && row.tags) tags.set(row.id, row.tags);
    if (row.type !== "way" || !row.tags?.highway || NOT_A_ROAD.has(row.tags.highway)) continue;
    for (const node of row.nodes ?? []) roads.set(node, (roads.get(node) ?? new Set()).add(row.id));
  }
  return { tags, roads };
}

// Both routes are built of the same pieces and joints: the station on `other` beside station s of `one`, piece by piece.
function beside(one, other, s) {
  const i = one.parts.findIndex(part => s <= part.end);
  const from = one.parts[i < 0 ? one.parts.length - 1 : i], to = other.parts[i < 0 ? other.parts.length - 1 : i];
  return to.offset + (s - from.offset) * (to.end - to.offset) / (from.end - from.offset);
}

// map: the package's map; wayTags: OSM way id -> its tags. Returns the zones, in the order of the map's lanes.
// elements (the driven car's zones only): the OSM elements. With them a zone runs on over consecutive pieces of one road where
// both lanes simply carry on (design 2026-12-25-drive-real-places-design.md §7).
export function drawnLaneZones(map, wayTags, prefix, elements) {
  const geometries = new Map(map.lanes.map(lane => [lane.id, laneGeometry(lane)]).filter(([, geometry]) => geometry));
  const lanes = new Map(map.lanes.filter(lane => geometries.has(lane.id)).map(lane => [lane.id, lane]));
  const neighbours = importedNeighbours([...lanes.values()], geometries);
  const rules = lineRules(map);
  const tails = { stop: beforeStop([...lanes.values()], map.stop_lines, SOLID_BEFORE_STOP_M),
    slow: beforeStop([...lanes.values()], map.stop_lines, LANE_LINE_BEFORE_STOP_M) };
  const blanks = paintBlanks(map, geometries, junctionInterior(map), []);
  const buildRoute = compileRoutes(map);
  const fixed = [...(map.movements ?? []), ...(map.stop_lines ?? [])].map(row => ({ id: row.id, points: row.path_m ?? row.line_m }));
  const paths = [...lanes.values()].map(lane => ({ id: lane.id, points: lane.centerline_m }));
  // A pair the map already lets change on its own tags is left to that zone.
  const taken = new Set((map.lane_change_zones ?? []).filter(zone => !zone.trigger)
    .map(zone => `${zone.source_lane_id}>${zone.target_lane_id}`));
  const usable = (from, to) => from.allowed_types?.includes("car") && to.allowed_types?.includes("car") && !taken.has(`${from.id}>${to.id}`) &&
    [from, to].every(lane => { const tags = wayTags.get(lane.source_way_id) ?? {}; return !tagged(tags, "change") && tags.lane_markings !== "no"; });

  // The broken stretches of the line between `right` and its left neighbour, in the right lane's stations. ahead: metres of road
  // beyond this lane up to a stop line, so that the solid stretch before it reaches back over a joint.
  const brokenStretches = (right, left, ahead) => {
    const length = polylineLength(geometries.get(right.id).center);
    const near = ahead === undefined ? tails : Object.fromEntries(Object.entries({ stop: SOLID_BEFORE_STOP_M, slow: LANE_LINE_BEFORE_STOP_M })
      .map(([key, reach]) => [key, new Map(tails[key]).set(right.id, Math.max(tails[key].get(right.id) ?? 0, reach - ahead))]));
    const marking = right.left_marking ?? laneLineMarking(rules, right, left, near, length);
    const runs = Array.isArray(marking) ? marking : [{ style: marking, from_m: 0, to_m: length }];
    // Runs that touch are one stretch.
    const broken = [];
    for (const { style, from_m: from, to_m: to } of runs) {
      if (!MARKING_SPEC[style]?.dash) continue;
      if (broken.length && from - broken.at(-1)[1] < 1e-6) broken.at(-1)[1] = to;
      else broken.push([from, to]);
    }
    return without(broken, [...(blanks.get(right.id) ?? []), ...(blanks.get(left.id) ?? [])]);
  };

  // What a pair of side-by-side lanes carries on into: one successor each and one way into it, side by side the same way round,
  // one road, and at the joint no stop line, signal, sign or other road.
  const osm = elements && jointNodes(elements);
  const joins = new Map((map.movements ?? []).map(row => [`${row.incoming_lane_id}>${row.outgoing_lane_id}`, row]));
  const feeders = new Map();
  for (const lane of map.lanes) for (const id of lane.successors ?? []) feeders.set(id, (feeders.get(id) ?? 0) + 1);
  const side = (a, b) => neighbours.get(a.id)?.left === b.id ? "left" : neighbours.get(a.id)?.right === b.id ? "right" : null;
  const stopped = new Set((map.stop_lines ?? []).map(row => row.lane_id));
  const name = lane => wayTags.get(lane.source_way_id)?.name;
  const carriesOn = ([from, to]) => {
    const next = [from, to].map(lane => lane.successors?.length === 1 && !stopped.has(lane.id) ? lanes.get(lane.successors[0]) : null);
    if (next.some(lane => !lane || feeders.get(lane.id) !== 1) || side(...next) !== side(from, to) || !usable(...next)) return null;
    for (const [i, lane] of [from, to].entries()) {
      if (lane.source_way_id !== next[i].source_way_id && (name(lane) === undefined || name(lane) !== name(next[i]))) return null;
      const join = joins.get(`${lane.id}>${next[i].id}`), node = Number(join?.source_node_id);
      if (!join || join.conflict_movement_ids?.length) return null;
      const tags = osm.tags.get(node) ?? {};
      if (HELD.has(tags.highway) || tags.crossing === "traffic_signals") return null;
      if ([...osm.roads.get(node) ?? []].some(way => way !== lane.source_way_id && way !== next[i].source_way_id)) return null;
    }
    return next;
  };
  const before = new Map(); // "from>to" -> the pair that carries on into it
  if (osm) for (const from of lanes.values()) for (const id of Object.values(neighbours.get(from.id) ?? {})) {
    const to = lanes.get(id);
    if (!to || !usable(from, to)) continue;
    const next = carriesOn([from, to]);
    if (next) before.set(`${next[0].id}>${next[1].id}`, [from, to]);
  }

  // The pair and all it carries on into.
  const onward = pair => {
    const run = [pair];
    for (let next = carriesOn(pair); next && !run.some(row => row[0] === next[0]); next = carriesOn(next)) run.push(next);
    return run;
  };

  // The window of a change started on the first pair of `run` and finished on any of them, or null.
  const windowOver = run => {
    const [from, to] = run[0];
    const right = side(from, to) === "left" ? 0 : 1; // which of the pair is the right-hand lane, whose line it is
    const routes = [0, 1].map(i => buildRoute(run.map(pair => pair[i].id)));
    if (routes[0].parts.length !== routes[1].parts.length) return null;
    const ids = run.map(pair => pair[right].id);
    const offsets = ids.map(id => routes[right].parts.find(part => part.segment.location.lane_id === id).offset);
    const lengths = ids.map(id => polylineLength(geometries.get(id).center));
    // The solid stretch before the stop line at the far end of the road, if it has one.
    const whole = onward(run[0]), ends = whole.at(-1).some(lane => stopped.has(lane.id));
    const wholeLength = buildRoute(whole.map(pair => pair[right].id)).length;
    let stretch = null;
    for (let k = 0; k < run.length; k++) {
      const end = offsets[k] + lengths[k];
      const rows = brokenStretches(run[k][right], run[k][1 - right], ends ? wholeLength - end : undefined);
      if (k === 0) {
        const row = rows.find(([, b]) => b >= lengths[0] - JOINT_M);
        if (!row) return null;
        stretch = [row[0], end];
        continue;
      }
      const row = rows.find(([a]) => a <= JOINT_M);
      if (!row) break;
      stretch[1] = offsets[k] + row[1];
      if (row[1] < lengths[k] - JOINT_M) break;
    }
    const lo = Math.max(stretch[0], before.has(`${from.id}>${to.id}`) ? 0 : END_MARGIN_M);
    const hi = Math.min(stretch[1], routes[right].length - END_MARGIN_M);
    // Worth making only if it reaches past the first piece.
    if (!(hi > lengths[0]) || hi - lo < MIN_CAR_WINDOW_M) return null;
    const source = right === 0 ? [lo, hi] : [lo, hi].map(s => beside(routes[right], routes[0], s));
    return { routes, source };
  };

  // A zone over the longest run from (from, to) that the geometry takes.
  const over = (from, to) => {
    if (!osm) return null;
    const run = onward([from, to]);
    for (let n = run.length; n > 1; n--) {
      const part = run.slice(0, n), window = windowOver(part);
      if (!window) continue;
      const { routes, source: [lo, hi] } = window;
      const at = s => beside(routes[0], routes[1], s);
      const own = new Set(part.flatMap(pair => pair.map(lane => lane.id)));
      const joined = new Set(part.slice(1).flatMap((pair, k) => pair.map((lane, i) => joins.get(`${part[k][i].id}>${lane.id}`).id)));
      const others = [...paths.filter(row => !own.has(row.id)), ...fixed.filter(row => !joined.has(row.id))];
      const zone = { source_lane_id: from.id, target_lane_id: to.id, source_s_m: [lo, hi], target_s_m: [at(lo), at(hi)],
        source_then: part.slice(1).map(pair => pair[0].id), target_then: part.slice(1).map(pair => pair[1].id) };
      // Straight if it is; else station pairs, one at each joint, as the core takes a curved zone.
      const curved = { ...zone, station_pairs_m: [lo, ...routes[0].parts.map(piece => piece.end).filter(s => s > lo + 1e-3 && s < hi - 1e-3), hi]
        .map(s => [s, at(s)]) };
      for (const row of [zone, curved]) {
        try {
          const { width } = compileLaneChangeGeometry({ id: `${prefix}:${from.id}`, ...row }, buildRoute, others);
          if (hi - lo < width * 8 + 5) continue;
        } catch { continue; }
        return row;
      }
    }
    return null;
  };

  const zones = [];
  for (const lane of lanes.values()) {
    const left = lanes.get(neighbours.get(lane.id)?.left);
    if (!left) continue;
    const broken = brokenStretches(lane, left);
    const end = Math.min(buildRoute([lane.id]).length, buildRoute([left.id]).length) - END_MARGIN_M;
    const windows = broken.map(([a, b]) => [Math.max(a, END_MARGIN_M), Math.min(b, end)]).filter(([a, b]) => b - a >= MIN_CAR_WINDOW_M);
    for (const [from, to] of [[lane, left], [left, lane]]) {
      if (!usable(from, to)) continue;
      const source = `broken lane line as the Studio draws it (${rules} rules)`;
      const made = [];
      windows.forEach((window, index) => {
        const zone = { id: `${prefix}:${from.id}:${to.source_lane_index}${index ? `:${index}` : ""}`, source_lane_id: from.id,
          target_lane_id: to.id, source_s_m: [...window], target_s_m: [...window], allowed_types: ["car"], source };
        try {
          const { width } = compileLaneChangeGeometry(zone, buildRoute, [...paths.filter(row => row.id !== from.id && row.id !== to.id), ...fixed]);
          if (window[1] - window[0] >= width * 8 + 5) made.push(zone);
        } catch { /* no usable geometry there: no change offered, as the importer does */ }
      });
      const long = over(from, to);
      if (long) {
        // It takes the place of the single piece's zones that it covers (the core rejects two zones over the same stations).
        const covered = made.filter(zone => zone.source_s_m[1] > long.source_s_m[0]);
        made.splice(0, made.length, ...made.filter(zone => !covered.includes(zone)), { id: covered[0]?.id ??
          `${prefix}:${from.id}:${to.source_lane_index}:over`, ...long, allowed_types: ["car"], source });
      }
      zones.push(...made);
    }
  }
  return zones;
}

// The zones background cars get with laneChangeZones: "drawn-lines". The core's existing rules decide why: a slower leader and a
// better lane (trigger "slower-leader"), with the gap by relative braking. No zone without a trigger is made: such a zone moves
// every car over whose way out the other lane also reaches. The lines are drawn by our reading of each country's rules, not
// from map data, and each zone says so.
export function backgroundLaneZones(map, wayTags) {
  const affected = new Set((map.route_restrictions ?? []).flatMap(rule => rule.lane_groups.flat()));
  const rules = lineRules(map);
  return drawnLaneZones(map, wayTags, "drawn")
    .filter(zone => !affected.has(zone.source_lane_id) && !affected.has(zone.target_lane_id))
    .map(zone => ({ ...zone, trigger: "slower-leader", gap_policy: "relative-braking-v1", drawn_line: { rules, assumed: true } }));
}
