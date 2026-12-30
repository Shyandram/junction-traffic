// The waits at the lines of named movements (measurement only). A line is the movement's incoming lane and the lanes that lead only
// to it, with the connectors between them. longest_s: from a vehicle's first stop there to being past, queue included. at_line_s: the longest unbroken time one stands
// there held by something other than the vehicle ahead (the one at the front). Both count those still there at the end.
export function lineWatch(map, ids) {
  const rows = ids.map(id => {
    const move = map.movements.find(row => row.id === id), chain = new Set([move.incoming_lane_id]);
    for (const lane of chain) for (const before of map.lanes) {
      if (before.successors.length === 1 && before.successors[0] === lane) chain.add(before.id);
    }
    for (const before of map.movements) if (chain.has(before.incoming_lane_id) && chain.has(before.outgoing_lane_id)) chain.add(before.id);
    return { id, chain, waiting: new Map(), head: new Map(), why: {}, longest: 0, atLine: 0, passed: 0 };
  });
  return {
    see(agent, still, seconds) {
      for (const row of rows) {
        const at = agent.lane_id ?? agent.movement_id; // on a connector an agent has no lane
        if (row.chain.has(at)) {
          if (still && !row.waiting.has(agent.id)) row.waiting.set(agent.id, seconds);
          if (row.waiting.has(agent.id)) row.longest = Math.max(row.longest, seconds - row.waiting.get(agent.id));
          if (!still || !agent.wait_reason || agent.wait_reason === "queue") row.head.delete(agent.id);
          else {
            row.why[agent.wait_reason] = (row.why[agent.wait_reason] ?? 0) + 1;
            if (!row.head.has(agent.id)) row.head.set(agent.id, seconds);
            row.atLine = Math.max(row.atLine, seconds - row.head.get(agent.id));
          }
        } else if (at && row.waiting.delete(agent.id)) { row.passed++; row.head.delete(agent.id); }
      }
    },
    rows: () => rows.map(row => ({ movement: row.id, longest_s: Math.round(row.longest), at_line_s: Math.round(row.atLine),
      passed_after_stop: row.passed, waiting_at_end: row.waiting.size,
      at_line_waits: row.why })),   // samples (one a second) of a still one there, by the reason the core gives
  };
}
