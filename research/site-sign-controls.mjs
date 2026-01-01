import { roadLength } from "./site-geometry.mjs";

export const isOsmPrioritySign = highway => highway === "stop" || highway === "give_way";
const maximumApproachM = 30;

export function compileSiteSignControls(records, lanes, nodes, stopLineFor, diagnose) {
  const stop_controls = [], all_way_stops = [], yield_rules = [];
  const controlledNodes = new Set();
  const laneById = new Map(lanes.map(lane => [lane.id, lane]));
  const minorByNode = new Map();

  function downstreamJunction(start) {
    const visited = new Set();
    let lane = laneById.get(start), length = 0;
    while (lane && !visited.has(lane.id)) {
      visited.add(lane.id);
      length += roadLength(lane.centerline_m);
      if (length > maximumApproachM) return null;
      const record = records.get(lane.source_end_node);
      if (record?.intersection) return { record, lane };
      if (lane.successors.length !== 1) return null;
      lane = laneById.get(lane.successors[0]);
    }
    return null;
  }

  function stop(movement, source) {
    stop_controls.push({ id: `osm-stop:${movement.id}`, movement_id: movement.id,
      stop_line_id: stopLineFor(laneById.get(movement.incoming_lane_id)), min_stop_s: 0.6, source_osm_sign: source });
  }

  for (const [nodeId, record] of records) {
    const tags = nodes.get(nodeId)?.tags ?? {};
    const { highway: kind } = tags;
    if (!isOsmPrioritySign(kind)) continue;
    const source = { node_id: nodeId, kind };
    const directionKey = `${kind}:direction`;
    const direction = tags[directionKey] ?? tags.direction;
    const unresolved = () => diagnose("approximation", "osm_priority_sign_unresolved", source);
    if (tags.except !== undefined || Object.keys(tags).some(key => key.endsWith(":conditional")) ||
      (tags[directionKey] !== undefined && tags.direction !== undefined && tags[directionKey] !== tags.direction)) {
      unresolved();
      continue;
    }
    if (kind === "stop" && tags.stop === "all" && record.intersection && !record.usesSignal &&
      (direction === undefined || direction === "both") && new Set(record.local.map(row => row.incoming_lane_id)).size >= 2) {
      const movement_ids = record.local.map(movement => {
        stop(movement, source);
        return movement.id;
      });
      all_way_stops.push({ id: `osm-all-way-stop:${nodeId}`, movement_ids, source_osm_sign: source });
      controlledNodes.add(nodeId);
      continue;
    }
    const ways = new Set(record.approaches.map(({ lane }) => lane.source_way_id));
    const oneWay = record.approaches.every(({ segment }) => !segment.road.bidirectional);
    if (record.intersection || tags.stop === "all" || ways.size !== 1 ||
      (!["forward", "backward"].includes(direction) && !(direction === undefined && oneWay))) {
      unresolved();
      continue;
    }
    const signed = record.local.filter(movement => {
      const lane = laneById.get(movement.incoming_lane_id);
      return direction === undefined || direction === lane.source_direction;
    });
    if (!signed.length || new Set(signed.map(row => row.incoming_lane_id)).size !== signed.length) {
      unresolved();
      continue;
    }
    controlledNodes.add(nodeId);
    for (const movement of signed) {
      if (kind === "stop") stop(movement, source);
      const downstream = downstreamJunction(movement.outgoing_lane_id);
      if (!downstream || downstream.record.usesSignal) {
        diagnose("approximation", "osm_priority_junction_unresolved", source);
        continue;
      }
      const { nodeId: junctionId } = downstream.record;
      if (!minorByNode.has(junctionId)) minorByNode.set(junctionId, new Map());
      minorByNode.get(junctionId).set(downstream.lane.id, source);
    }
  }

  for (const [nodeId, minor] of minorByNode) {
    if (controlledNodes.has(nodeId)) continue;
    const { local } = records.get(nodeId);
    const priority = local.filter(row => !minor.has(row.incoming_lane_id)).map(row => row.id);
    const yielding = local.filter(row => minor.has(row.incoming_lane_id));
    if (!priority.length || !yielding.length) {
      diagnose("approximation", "osm_priority_junction_unresolved", { node_id: nodeId });
      continue;
    }
    controlledNodes.add(nodeId);
    for (const movement of yielding) yield_rules.push({
      id: `osm-yield:${movement.id}`, movement_id: movement.id, priority_movement_ids: priority,
      min_gap_s: 3, priority_lookahead_m: 30, source_osm_sign: minor.get(movement.incoming_lane_id),
    });
  }
  return { stop_controls, all_way_stops, yield_rules, controlledNodes };
}
