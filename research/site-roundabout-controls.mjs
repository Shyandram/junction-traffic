// outerYields (the setting ringDropOuterYields, approved 2026-12-26: the driving side; absent when it is off): where two ring lanes become one,
// the outer one gives way to the inner one, the direction of the signed rule for two entry lanes (roundabout_entry, inside lane first).
export function compileSiteRoundaboutControls(records, lanes, signs, diagnose, { outerYields } = {}) {
  const ring = new Map(lanes.filter(lane => lane.source_junction === "roundabout").map(lane => [lane.id, lane]));
  const stopNodes = new Set(signs.all_way_stops.map(group => group.source_osm_sign.node_id));
  const signedMovements = new Set(signs.yield_rules.map(row => row.movement_id));
  const controlledNodes = new Set(), yield_rules = [];
  for (const { nodeId, local, usesSignal } of records.values()) {
    if (usesSignal || stopNodes.has(nodeId)) continue;
    const connected = new Set(local.flatMap(row => [row.incoming_lane_id, row.outgoing_lane_id]).filter(id => ring.has(id)));
    if (!connected.size) continue;
    const circulating = local.filter(row => ring.has(row.incoming_lane_id) && ring.has(row.outgoing_lane_id));
    const entering = local.filter(row => !ring.has(row.incoming_lane_id) && ring.has(row.outgoing_lane_id));
    const [priority] = circulating;
    if (local.some(row => ring.has(row.incoming_lane_id) && signedMovements.has(row.id))) continue;
    // A single approach with an exit and a continuation is a split, with no cross traffic to hold.
    if (!entering.length && circulating.length === 1 && local.every(row => row.incoming_lane_id === priority.incoming_lane_id)) {
      controlledNodes.add(nodeId);
      continue;
    }
    const single = circulating.length === 1 && [...connected].every(id => ring.get(id).source_lane_count === 1) &&
      local.every(row => ring.has(row.incoming_lane_id) || ring.has(row.outgoing_lane_id));
    const sources = circulating.map(row => ring.get(row.incoming_lane_id));
    const narrowing = circulating.length === 2 && entering.length > 0 && local.length === circulating.length + entering.length &&
      sources.every(lane => lane.source_lane_count === 2 && lane.source_segment_id === sources[0].source_segment_id &&
        lane.source_direction === sources[0].source_direction) && sources[0].id !== sources[1].id &&
      ring.get(priority.outgoing_lane_id).source_lane_count === 1;
    if ((!single && !narrowing) || [...circulating, ...entering].some(row => row.outgoing_lane_id !== priority.outgoing_lane_id)) {
      diagnose("approximation", "osm_roundabout_entry_unresolved", { node_id: nodeId });
      continue;
    }
    controlledNodes.add(nodeId);
    const conflicts = narrowing ? local : entering;
    for (const row of conflicts) {
      if (conflicts.length > 1) row.conflict_movement_ids = conflicts.filter(other => other !== row).map(other => other.id);
    }
    if (narrowing && outerYields) {
      // inner is toward the ring's middle: the driver's left where one drives on the right, his right where on the left
      const [p, q] = sources[0].centerline_m.slice(-2), [x, y] = sources[1].centerline_m.at(-1);
      const secondIsLeft = (q[0] - p[0]) * (y - q[1]) - (q[1] - p[1]) * (x - q[0]) > 0;
      const [inner, outer] = secondIsLeft === (outerYields === "right") ? [circulating[1], circulating[0]] : circulating;
      yield_rules.push({ id: `osm-ring-drop-yield:${outer.id}`, movement_id: outer.id, priority_movement_ids: [inner.id],
        min_gap_s: 3, priority_lookahead_m: 24, source_osm_ring_drop: { node_id: nodeId } });
    }
    for (const row of entering) {
      const ringSource = ring.get(priority.incoming_lane_id).source_way_id;
      yield_rules.push({ id: `osm-roundabout-yield:${row.id}`, movement_id: row.id, priority_movement_ids: circulating.map(move => move.id),
        min_gap_s: 3, priority_lookahead_m: 24, ...(single && { priority_lookahead_mode: "roundabout" }),
        source_osm_roundabout: { node_id: nodeId, circulating_way_id: ringSource } });
    }
  }
  return { yield_rules, controlledNodes };
}
