import { roadLength } from "./site-geometry.mjs";
import { pathsMeet } from "./site-priority-controls.mjs";
import { CAR } from "./site-stop-clearance.mjs";

export const isOsmPrioritySign = highway => highway === "stop" || highway === "give_way";
const maximumApproachM = 30;
const ACROSS_RAD = Math.PI / 4, OPPOSING_RAD = 150 * Math.PI / 180;  // as site-signal-timing.mjs

// signedTurnYields (approved by the user 2026-12-24): a turner on the priority road that crosses oncoming traffic gives way to it, as a turn
// does at a signal (site-signal-timing.mjs, same gap and look-ahead). Junction nodes less than a car apart count as one junction:
// their priority movements are compared together, and the oncoming is also listed where it enters the piece between the nodes.
function signedTurnYields(priority, lanes, side) {
  const lane = id => lanes.get(id);
  const heading = line => Math.atan2(line[1][1] - line[0][1], line[1][0] - line[0][0]);
  const inHeading = movement => heading(lane(movement.incoming_lane_id).centerline_m.slice(-2));
  const turn = movement => Math.atan2(Math.sin(heading(lane(movement.outgoing_lane_id).centerline_m.slice(0, 2)) - inHeading(movement)),
    Math.cos(heading(lane(movement.outgoing_lane_id).centerline_m.slice(0, 2)) - inHeading(movement)));
  const across = movement => (side === "left" ? -1 : 1) * turn(movement) > ACROSS_RAD;
  const short = id => roadLength(lane(id).centerline_m) < CAR.length;
  const near = new Map(priority.map(row => [row.node, new Set([row.node])]));
  for (const { node, movement } of priority) {
    const end = lane(movement.outgoing_lane_id).source_end_node;
    if (short(movement.outgoing_lane_id) && near.has(end)) near.get(node).add(end), near.get(end).add(node);
  }
  const rules = [];
  for (const { node, movement: turner } of priority) {
    if (!across(turner)) continue;
    const others = priority.filter(row => near.get(node).has(row.node)).map(row => row.movement);
    const oncoming = others.filter(other => !across(other) && Math.abs(Math.atan2(Math.sin(inHeading(other) - inHeading(turner)),
      Math.cos(inHeading(other) - inHeading(turner)))) >= OPPOSING_RAD);
    const crossed = oncoming.filter(other => pathsMeet(turner, other));
    const feeding = oncoming.filter(other => short(other.outgoing_lane_id) && !crossed.includes(other) &&
      crossed.some(next => next.incoming_lane_id === other.outgoing_lane_id));
    const list = [...crossed, ...feeding].map(other => other.id);
    if (list.length) rules.push({ id: `osm-turn-yield:${turner.id}`, movement_id: turner.id, priority_movement_ids: list,
      min_gap_s: 3, priority_lookahead_m: 30 });
  }
  return rules;
}

export function compileSiteSignControls(records, lanes, nodes, stopLineFor, diagnose, { turnAcross } = {}) {
  const stop_controls = [], all_way_stops = [], yield_rules = [];
  const controlledNodes = new Set();
  const laneById = new Map(lanes.map(lane => [lane.id, lane]));
  const minorByNode = new Map(), priorityMovements = [];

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
    // A full stop, and no time beyond it: no source gives one (G27 batch 6, signed 2026-12-09).
    stop_controls.push({ id: `osm-stop:${movement.id}`, movement_id: movement.id,
      stop_line_id: stopLineFor(laneById.get(movement.incoming_lane_id)), min_stop_s: 0, source_osm_sign: source });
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
    priorityMovements.push(...local.filter(row => !minor.has(row.incoming_lane_id)).map(movement => ({ node: nodeId, movement })));
    for (const movement of yielding) yield_rules.push({
      id: `osm-yield:${movement.id}`, movement_id: movement.id, priority_movement_ids: priority,
      min_gap_s: 3, priority_lookahead_m: 30, source_osm_sign: minor.get(movement.incoming_lane_id),
    });
  }
  if (turnAcross) yield_rules.push(...signedTurnYields(priorityMovements, laneById, turnAcross));
  return { stop_controls, all_way_stops, yield_rules, controlledNodes };
}
