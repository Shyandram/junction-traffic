function sharedNode(a, b) {
  const bNodes = new Set(b.nodes);
  const shared = [...new Set(a.nodes.filter(node => bNodes.has(node)))];
  return shared.length === 1 ? shared[0] : null;
}

export function compileViaRestriction({ id, kind, wayIds, scope }, ways, lanes, withinNodes, junctionOf = new Map()) {
  const chain = wayIds.map(way => ways.get(way));
  if (new Set(wayIds).size !== wayIds.length || chain.some(way => !Array.isArray(way?.nodes))) return null;
  const joints = chain.slice(1).map((way, i) => sharedNode(chain[i], way));
  if (joints.some(node => node === null)) return null;
  if (!withinNodes.has(joints[0])) return false;
  // Via ways wholly inside one merged junction carry no lanes: the rule holds from the lane in to the lane out.
  const inside = new Set(chain.slice(1, -1).flatMap(way => way.nodes).map(node => junctionOf.get(node)));
  if (inside.size === 1 && !inside.has(undefined)) {
    const [junction] = inside;
    const ends = [lanes.filter(lane => lane.source_way_id === wayIds[0] && lane.source_end_node === junction),
      lanes.filter(lane => lane.source_way_id === wayIds.at(-1) && lane.source_start_node === junction)].map(group => group.map(lane => lane.id));
    if (ends.every(group => group.length)) return { id: `osm-restriction:${id}`, source_relation_id: id, kind, lane_groups: ends, ...scope };
  }
  const from = lanes.filter(lane => lane.source_way_id === wayIds[0] && lane.source_end_node === joints[0]);
  const lane_groups = [from.map(lane => lane.id)];
  for (let i = 1; i < chain.length - 1; i++) {
    const { id: way, nodes } = chain[i];
    const begin = joints[i - 1], end = joints[i];
    const destination = nodes.indexOf(end);
    const direction = Math.sign(destination - nodes.indexOf(begin));
    if (!direction || new Set(nodes).size !== nodes.length) return null;
    let cursor = begin;
    while (cursor !== end) {
      const position = nodes.indexOf(cursor);
      const candidates = lanes.filter(lane => {
        if (lane.source_way_id !== way || lane.source_start_node !== cursor) return false;
        const next = nodes.indexOf(lane.source_end_node);
        return next >= 0 && (next - position) * direction > 0 && (destination - next) * direction >= 0;
      });
      if (!candidates.length || new Set(candidates.map(lane => lane.source_end_node)).size !== 1) return null;
      lane_groups.push(candidates.map(lane => lane.id));
      cursor = candidates[0].source_end_node;
    }
  }
  lane_groups.push(lanes.filter(lane => lane.source_way_id === wayIds.at(-1) && lane.source_start_node === joints.at(-1))
    .map(lane => lane.id));
  if (lane_groups.some(group => group.length === 0)) return null;
  return { id: `osm-restriction:${id}`, source_relation_id: id, kind, lane_groups, ...scope };
}
