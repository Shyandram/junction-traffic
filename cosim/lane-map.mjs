// Geometric correspondence between SUMO lanes and core lanes.
// Both networks come from the same OSM snapshot and share the ENU frame, so
// each core lane is sampled every metre and matched to the nearest SUMO lane
// that runs in the same direction.

import { createLaneNetwork } from "../research/road-map.mjs";
import { angleDifference, pointAt, polylineLength, project } from "./geometry.mjs";

export const MATCH = { sample_m: 1, max_heading_rad: Math.PI / 6, max_offset_m: 2.0, entry_window_m: 40, exit_window_m: 25 };

const xy = points => points.map(([x, y]) => [x, y]);

/**
 * Index the core map for the bridge. With `half` (zone half size), only source/sink lanes that start/end on the
 * zone edge count as boundary entries/exits; orphan sources and sinks inside the zone are listed in `interior`.
 */
export function indexCoreMap(map, { half = null, edge_tolerance_m = 5 } = {}) {
  const lanes = new Map(map.lanes.map(lane => {
    const centerline = xy(lane.centerline_m);
    return [lane.id, { ...lane, centerline, length: polylineLength(centerline) }];
  }));
  const predecessors = new Map([...lanes.keys()].map(id => [id, 0]));
  for (const lane of lanes.values()) for (const next of lane.successors) predecessors.set(next, predecessors.get(next) + 1);
  const onEdge = ([x, y]) => half === null || half - Math.max(Math.abs(x), Math.abs(y)) <= edge_tolerance_m;
  const sources = [...lanes.values()].filter(lane => predecessors.get(lane.id) === 0 && lane.successors.length > 0);
  const sinks = [...lanes.values()].filter(lane => lane.successors.length === 0 && predecessors.get(lane.id) > 0);
  const entries = sources.filter(lane => onEdge(lane.centerline[0]));
  const exits = sinks.filter(lane => onEdge(lane.centerline.at(-1)));
  const interior = { entries: sources.filter(lane => !entries.includes(lane)).map(lane => lane.id),
    exits: sinks.filter(lane => !exits.includes(lane)).map(lane => lane.id),
    // No predecessor and no successor: neither entry nor exit, so the bridge never sees traffic on them.
    isolated: [...lanes.values()].filter(lane => predecessors.get(lane.id) === 0 && lane.successors.length === 0).map(lane => lane.id) };
  const network = createLaneNetwork(map);
  const routeCache = new Map();
  const route = (start, end, type) => {
    const key = `${start}|${end}|${type}`;
    if (!routeCache.has(key)) routeCache.set(key, network.findRoute(start, end, type));
    return routeCache.get(key);
  };
  const movements = new Map(map.movements.map(movement => [`${movement.incoming_lane_id}>${movement.outgoing_lane_id}`,
    { id: movement.id, length: polylineLength(xy(movement.path_m)) }]));
  const signalized = new Set(map.signal_groups.flatMap(group => group.movement_ids));
  /** Centre-line length of a lane route and the signalized movements on it. */
  const routeInfo = laneIds => {
    let length = 0;
    let signals = 0;
    laneIds.forEach((id, index) => {
      length += lanes.get(id).length;
      if (index === 0) return;
      const movement = movements.get(`${laneIds[index - 1]}>${id}`);
      if (movement) {
        length += movement.length;
        if (signalized.has(movement.id)) signals++;
      }
    });
    return { length, signals };
  };
  return { lanes, entries, exits, interior, route, routeInfo };
}

/** Nearest same-direction SUMO lane for a point with a heading, or null. */
function nearestSumoLane(sumoLanes, point, heading, maxOffset) {
  let best = null;
  for (const lane of sumoLanes) {
    const hit = project(lane.shape, point);
    if (!hit || hit.distance > maxOffset || hit.s < -0.5 || hit.s > lane.shapeLength + 0.5) continue;
    if (angleDifference(hit.heading, heading) > MATCH.max_heading_rad) continue;
    if (!best || hit.distance < best.distance || (hit.distance === best.distance && lane.internal < best.lane.internal)) {
      best = { lane, distance: hit.distance, s: hit.s };
    }
  }
  return best;
}

/**
 * Returns a lane table:
 *   core[coreLaneId] = { samples, matched, mean_offset_m, max_offset_m, sumo_lanes: [{ id, from_s, to_s }] }
 *   bySumoLane[sumoLaneId] = Set(coreLaneId)
 *   entryBySumoLane[sumoLaneId] = [coreEntryLaneId]   (SUMO lanes covering the first entry_window_m)
 *   exitBySumoEdge[sumoEdgeId] = [coreExitLaneId]     (SUMO edges covering the last exit_window_m)
 */
export function matchLanes(core, sumo, { half = null } = {}) {
  const sumoLanes = [...sumo.lanes.values()].filter(lane => lane.shape.length >= 2 && lane.shapeLength > 0);
  const table = { core: {}, bySumoLane: new Map(), entryBySumoLane: new Map(), exitBySumoEdge: new Map(),
    entryConnectorByVia: new Map() };
  const add = (map, key, value) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(value);
  };
  for (const lane of core.lanes.values()) {
    const maxOffset = Math.max(MATCH.max_offset_m, lane.width_m / 2 + 0.4);
    const samples = Math.max(2, Math.ceil(lane.length / MATCH.sample_m) + 1);
    const runs = [];
    const offsets = [];
    const junctionExits = []; // [internal lane id, edge it leads to] seen in the exit window
    for (let index = 0; index < samples; index++) {
      const s = Math.min(lane.length, index * lane.length / (samples - 1));
      const { point, heading } = pointAt(lane.centerline, s);
      const hit = nearestSumoLane(sumoLanes, point, heading, maxOffset);
      if (!hit) continue;
      offsets.push(hit.distance);
      const last = runs.at(-1);
      if (last?.id === hit.lane.id) last.to_s = s;
      else runs.push({ id: hit.lane.id, edge: hit.lane.edge, internal: hit.lane.internal, from_s: s, to_s: s });
      add(table.bySumoLane, hit.lane.id, lane.id);
      if (s <= MATCH.entry_window_m) add(table.entryBySumoLane, hit.lane.id, lane.id);
      if (lane.length - s <= MATCH.exit_window_m) {
        // Routes list normal edges only; a junction lane counts for the edge it leads to (checked below).
        if (!hit.lane.internal) add(table.exitBySumoEdge, hit.lane.edge, lane.id);
        else if (sumo.internalExit.has(hit.lane.id)) junctionExits.push(hit.lane.id);
      }
    }
    // A junction lane under the exit leads to several edges; keep it only when it starts from an edge this core lane
    // already runs on, or when the core lane lies wholly inside the junction (no normal edge to check against).
    const normalEdges = new Set(runs.filter(run => !run.internal).map(run => run.edge));
    for (const id of junctionExits) {
      if (!normalEdges.size || normalEdges.has(sumo.internalFrom?.get(id))) add(table.exitBySumoEdge, sumo.internalExit.get(id), lane.id);
    }
    table.core[lane.id] = { length_m: lane.length, samples, matched: offsets.length,
      mean_offset_m: offsets.length ? offsets.reduce((a, b) => a + b, 0) / offsets.length : null,
      max_offset_m: offsets.length ? Math.max(...offsets) : null, sumo_lanes: runs };
  }
  const entryIds = new Set(core.entries.map(lane => lane.id));
  const exitIds = new Set(core.exits.map(lane => lane.id));
  for (const [key, ids] of table.entryBySumoLane) {
    const entries = [...ids].filter(id => entryIds.has(id));
    if (entries.length) table.entryBySumoLane.set(key, entries.sort());
    else table.entryBySumoLane.delete(key);
  }
  for (const [key, ids] of table.exitBySumoEdge) {
    const exits = [...ids].filter(id => exitIds.has(id));
    if (exits.length) table.exitBySumoEdge.set(key, exits.sort());
    else table.exitBySumoEdge.delete(key);
  }
  if (half !== null) addEntryConnectors(core, sumo, table, half);
  return table;
}

function addEntryConnectors(core, sumo, table, half) {
  const roots = sumo.connections.filter(row => !row.from.startsWith(":") && !row.to.startsWith(":") && row.via);
  const sourceId = row => `${row.from}_${row.fromLane}`;
  const sourceByVia = new Map(roots.map(row => [row.via, sourceId(row)]));
  const nextVia = Map.groupBy(sumo.connections.filter(row => row.from.startsWith(":") && row.via), sourceId);
  const lanesBySource = new Map();
  for (const [id, entries] of table.entryBySumoLane) {
    const source = sourceByVia.get(id) ?? id;
    const set = lanesBySource.get(source) ?? new Set();
    for (const entry of entries) set.add(entry);
    lanesBySource.set(source, set);
  }
  for (const row of roots) {
    const source = sourceId(row);
    const approach = sumo.lanes.get(source);
    const last = approach?.shape.at(-1);
    if (!last || Math.max(Math.abs(last[0]), Math.abs(last[1])) <= half || !lanesBySource.has(source)) continue;
    // Direct geometric matching already covers this connector.
    if (table.entryBySumoLane.has(row.via)) continue;
    const receiving = `${row.to}_${row.toLane}`;
    if (!sumo.lanes.has(receiving)) continue;
    const successors = new Set([...lanesBySource.get(source)].flatMap(id => core.lanes.get(id).successors)
      .filter(id => table.core[id].sumo_lanes.some(run => run.id === receiving && run.from_s <= 15 && run.to_s > run.from_s)));
    if (successors.size !== 1) continue;
    const via_chain = new Set([row.via]);
    let current = row.via;
    while (nextVia.get(current)?.length === 1) {
      const via = nextVia.get(current)[0].via;
      if (via_chain.has(via)) break;
      via_chain.add(via);
      current = via;
    }
    table.entryConnectorByVia.set(row.via, { id: row.via, from_lane: source, to_lane: receiving, via_chain,
      core_lane: [...successors][0] });
  }
}

export function summarizeMatch(core, table) {
  const rows = Object.entries(table.core);
  const fully = rows.filter(([, row]) => row.matched === row.samples).length;
  const unmatched = rows.filter(([, row]) => row.matched === 0).map(([id]) => id);
  const offsets = rows.flatMap(([, row]) => row.mean_offset_m === null ? [] : [row.mean_offset_m]);
  const coveredEntries = new Set([...table.entryBySumoLane.values()].flat());
  const coveredExits = new Set([...table.exitBySumoEdge.values()].flat());
  return {
    core_lanes: rows.length, fully_matched: fully, unmatched,
    partly_matched: rows.filter(([, row]) => row.matched > 0 && row.matched < row.samples)
      .map(([id, row]) => ({ id, matched: row.matched, samples: row.samples })),
    mean_offset_m: offsets.reduce((a, b) => a + b, 0) / Math.max(1, offsets.length),
    worst_lane_mean_offset_m: Math.max(0, ...offsets),
    entries: core.entries.length, entries_covered: core.entries.filter(lane => coveredEntries.has(lane.id)).length,
    entries_uncovered: core.entries.filter(lane => !coveredEntries.has(lane.id)).map(lane => lane.id),
    exits: core.exits.length, exits_covered: core.exits.filter(lane => coveredExits.has(lane.id)).length,
    exits_uncovered: core.exits.filter(lane => !coveredExits.has(lane.id)).map(lane => lane.id),
  };
}

/** Serializable lane table for the run folder. */
export function laneTableJson(table) {
  return {
    core: table.core,
    entry_by_sumo_lane: Object.fromEntries([...table.entryBySumoLane].sort(([a], [b]) => a.localeCompare(b))),
    entry_connectors: [...table.entryConnectorByVia?.values() ?? []].map(row => ({ ...row, via_chain: [...row.via_chain] })),
    exit_by_sumo_edge: Object.fromEntries([...table.exitBySumoEdge].sort(([a], [b]) => a.localeCompare(b))),
  };
}
