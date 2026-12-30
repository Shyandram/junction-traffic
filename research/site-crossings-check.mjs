// What is wrong between the stop lines of an imported map and the crossings of its snapshot, for the tests of site-crossings.mjs.
import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { CROSSING_REACH_M, crossingStations, mappedCrossings, roadKerbs, stopClear } from "./site-crossings.mjs";
import { siteExtent } from "./site-geometry.mjs";
import { priorityCountry } from "./site-priority-controls.mjs";
import { laneLength } from "./site-stop-clearance.mjs";

const DRIVE = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|busway)(_link)?$/;
const FAR_M = 10; // a stop line further than this before its crossing is listed
const round = v => Math.round(v * 10) / 10;

// roads: the parsed road snapshot; walk: the one with the footways (the same for a single file).
// -> { past: [...], far: [...], internal: [...] }, each a list of "way:piece:start:direction:lane metres".
export function stopLineFaults(map, roads, walk, area) {
  const project = createWgs84EnuProjector(area.origin), country = priorityCountry(area.origin);
  const nodes = new Map(roads.elements.filter(row => row.type === "node").map(row => [row.id, row]));
  const ways = roads.elements.filter(row => row.type === "way" && DRIVE.test(row.tags?.highway) && row.nodes.every(id => nodes.has(id)));
  const { mapped, ringed } = mappedCrossings({ walk, nodes, roads: ways.map(way => ({ way })), project, // A crossing just outside the selection still belongs to the junction inside it.
    bound: siteExtent({ ...area, half_size_m: area.half_size_m + CROSSING_REACH_M }, project) });
  const crossings = mapped.filter(row => row.stops && !ringed.has(row));
  const degree = new Map(); // road arms at each node: up to two is no junction, only one way following another
  for (const way of ways) way.nodes.forEach((id, i) => degree.set(id, (degree.get(id) ?? 0) + (i > 0) + (i < way.nodes.length - 1)));
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const before = Map.groupBy(map.movements, move => move.outgoing_lane_id);
  const signalled = new Set(map.signal_groups?.filter(group => !group.crossing_role).map(group => group.source_node_id));
  const found = { past: [], far: [], internal: [] }, { min } = stopClear(country);
  for (const stop of map.stop_lines ?? []) {
    const lane = lanes.get(stop.lane_id), name = lane.id.replace(/^osm:/, "");
    if (lane.road_class !== "road") continue;
    const length = laneLength(lane.centerline_m);
    // The road from node to node, not the lane, whose ends are moved back for its lines and turns.
    const [from, to] = [lane.source_start_node, lane.source_end_node].map(id => nodes.has(id) && project(nodes.get(id)));
    if (from && to && Math.hypot(to[0] - from[0], to[1] - from[1]) < 30 && lane.source_start_node !== lane.source_end_node && signalled.has(lane.source_start_node) && signalled.has(lane.source_end_node)) {
      found.internal.push(name);
    }
    // The lane, run on past its end, and what leads into it, up to the reach of a crossing before the line.
    let path = lane.centerline_m, at = length, head = lane;
    for (let seen = new Set(); before.get(head.id)?.length === 1 && !seen.has(head.id) && (degree.get(before.get(head.id)[0].source_node_id) ?? 0) <= 2;) {
      seen.add(head.id);
      const move = before.get(head.id)[0];
      head = lanes.get(move.incoming_lane_id);
      at += laneLength(head.centerline_m) + laneLength(move.path_m);
      path = [...head.centerline_m, ...move.path_m, ...path];
    }
    const [a, b] = lane.centerline_m.slice(-2), step = Math.hypot(b[0] - a[0], b[1] - a[1]);
    path = [...path, [b[0] + (b[0] - a[0]) / step * CROSSING_REACH_M, b[1] + (b[1] - a[1]) / step * CROSSING_REACH_M]];
    // Where the selection cut the road off, what lies behind the lane is this line's too.
    const entry = !before.get(head.id)?.length, [c, d] = path, first = Math.hypot(d[0] - c[0], d[1] - c[1]);
    if (entry) path = [[c[0] - (d[0] - c[0]) / first * CROSSING_REACH_M, c[1] - (d[1] - c[1]) / first * CROSSING_REACH_M], ...path];
    const end = laneLength(path) - CROSSING_REACH_M;
    const kerbs = roadKerbs(lane, map.lanes.filter(other => other.source_segment_id === lane.source_segment_id));
    const gaps = crossings.filter(row => row.wayId === undefined || row.wayId === lane.source_way_id)
      .flatMap(row => crossingStations(path, row.wide ?? row.line, kerbs)).map(s => s - end)
      // A crossing upstream is this line's when it is nearer this end of the road between junctions, or right behind the line.
      .filter(s => s > -(entry ? CROSSING_REACH_M : Math.min(CROSSING_REACH_M, Math.max(at / 2, min))) && s < CROSSING_REACH_M);
    if (!gaps.length) continue;
    // Positive: the crossing's middle is this far past the line.
    const wrong = gaps.filter(gap => gap < min - 0.05);
    if (wrong.length) found.past.push(`${name} ${round(Math.max(...wrong))}`);
    else if (Math.min(...gaps) > min + FAR_M) found.far.push(`${name} ${round(Math.min(...gaps))}`);
  }
  return found;
}
