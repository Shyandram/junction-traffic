// Who waits for whom: reads the core's JUNCTION_WAIT_GRAPH trace (one line a second for every standing vehicle) and finds the
// rings of vehicles that wait on each other, and what each long-standing vehicle is in the end waiting on.
const NAMED = { merge_queue: "merge", path_conflict: "path", queue: "leader", disabled_vehicle: "leader" };
const NEVER_NAMES = new Set(["signal", "stop_sign", "junction_stop", "queue_start_response"]); // resolve by themselves

export function parseWaitLine(line) {
  const [tag, tick, id, wait, gateReason, gateGap, gate, leaderRoom, leader, position, merge, path] = line.split(" ");
  if (tag !== "W") return null;
  const name = value => value === "-" ? null : value;
  return { tick: Number(tick), id, wait: name(wait), gateReason: name(gateReason), gateGap: Number(gateGap),
    gate: name(gate), leader: name(leader), leaderRoom: Number(leaderRoom), position: Number(position), merge: name(merge), path: name(path) };
}

// The one vehicle this one is held by, or null where it waits on nobody (a red light, a walker) or the core names nobody.
export function blockerOf(row) {
  const wait = row.wait ?? row.gateReason;
  if (NEVER_NAMES.has(wait)) return null;
  const named = row[NAMED[wait] ?? "gate"];
  // A creeping or unnamed hold: whatever stands closest ahead.
  return named ?? (row.gateReason === wait ? row.gate : null) ?? (row.leaderRoom >= 0 && row.leaderRoom < 3 ? row.leader : null) ?? row.merge ?? row.path;
}

// rows: the standing vehicles of one second. Returns each ring once, its members in waiting order, smallest id first.
export function findRings(rows) {
  const next = new Map(rows.map(row => [row.id, blockerOf(row)]));
  const done = new Set(), rings = [];
  for (const start of next.keys()) {
    const path = [], on = new Map();
    let id = start;
    while (id && next.has(id) && !done.has(id) && !on.has(id)) {
      on.set(id, path.length);
      path.push(id);
      id = next.get(id);
    }
    if (id && on.has(id)) {
      const ring = path.slice(on.get(id));
      const first = ring.indexOf([...ring].sort()[0]);
      rings.push([...ring.slice(first), ...ring.slice(0, first)]);
    }
    for (const member of path) done.add(member);
  }
  return rings;
}

// A vehicle that waits at a red light and was held by another one the last time it could have gone still waits for that one:
// otherwise no ring through a signal is ever seen. `held` maps id -> that last hold; feed it every second in order.
export function rememberHolds(held, rows) {
  const kept = new Map();
  const out = rows.map(row => {
    const red = NEVER_NAMES.has(row.wait), last = held.get(row.id);
    if (!red && blockerOf(row)) kept.set(row.id, row);
    else if (last) kept.set(row.id, last);
    return red && last ? { ...last, tick: row.tick, position: row.position } : row;
  });
  return { held: kept, rows: out };
}

// Where the chain from `id` ends: a ring, or a vehicle that waits on nobody the graph knows.
export function rootOf(rows, id) {
  const byId = new Map(rows.map(row => [row.id, row]));
  const seen = [];
  while (byId.has(id)) {
    if (seen.includes(id)) return { ring: seen.slice(seen.indexOf(id)).sort() };
    seen.push(id);
    const next = blockerOf(byId.get(id));
    if (!next || !byId.has(next)) return { end: id, reason: byId.get(id).wait ?? byId.get(id).gateReason ?? "none", on: next };
    id = next;
  }
  return { end: id, reason: "moving", on: null };
}

// Feed it every second's standing vehicles; `held` is how long a ring must last before it counts (longer than a signal cycle).
export function createRingLog(heldTicks = 1200) {
  const open = new Map();
  let first = null;
  return {
    observe(rows, describe) {
      if (!rows.length) return;
      const tick = rows[0].tick, live = new Set();
      for (const ring of findRings(rows)) {
        const key = ring.join(" ");
        live.add(key);
        if (!open.has(key)) open.set(key, { since: tick, members: ring.map(id => describe(rows.find(row => row.id === id))) });
        const known = open.get(key);
        if (tick - known.since >= heldTicks && (!first || known.since < first.since)) first = { since: known.since, members: known.members };
      }
      for (const key of open.keys()) if (!live.has(key)) open.delete(key);
    },
    first: () => first,
  };
}

const reasonOf = row => row.wait ?? row.gateReason ?? "none";

// From `start` up the queue: on to the leader while it stands and is what one is behind, not the gate. Null where the trace has no
// row for `start`: the core's trace and the frames do not agree on who stands.
export function queueHead(rows, start) {
  const seen = new Set();
  let row = rows.get(start);
  if (!row) return null;
  while (row.leader && rows.has(row.leader) && !seen.has(row.id) &&
    (["none", "queue"].includes(reasonOf(row)) || (row.leaderRoom >= 0 && (row.gateGap < 0 || row.leaderRoom < row.gateGap)))) {
    seen.add(row.id);
    row = rows.get(row.leader);
  }
  return { row, ring: seen.has(row.id) };
}

// What holds the head `row`, in words; `deep` also follows a standing full exit to what holds that. agents: id -> { lane,
// movement, still, wreck } of one frame; approachOf gives the lane an agent came from.
export function holdCause(rows, agents, row, ring, approachOf, deep = true) {
  if (ring) return "ring of queues";
  const agent = agents.get(row.id), reason = reasonOf(row);
  if (agent?.wreck || reason === "disabled_vehicle" || reason === "waiting_for_recovery") return "accident";
  if (reason === "signal") return "red or yellow light";
  if (reason === "queue_start_response") return "start-up after standing";
  if (reason === "yield") return "giving way";
  if (reason === "downstream_queue" || reason === "conflict") {
    const other = agents.get(row.gate);
    if (other?.wreck) return "accident";
    if (other?.movement && approachOf(other) === agent.lane) return `${reason}: one of its own approach on the connector, ${other.still ? "standing" : "moving"}`;
    if (reason === "conflict") return "conflict: crossing vehicle holds the path";
    if (!other) return "downstream_queue: nobody named";
    if (other.movement) return "downstream_queue: other approach's vehicle on the connector";
    if (!other.still) return "downstream_queue: exit taken by a moving vehicle";
    if (!deep) return "full exit";
    const up = queueHead(rows, row.gate);
    if (!up) return "full exit, its holder not in the trace";
    return `full exit, itself held by ${holdCause(rows, agents, up.row, up.ring, approachOf, false)}`;
  }
  if (reason === "queue" || reason === "none") return row.leader && !rows.has(row.leader) ? "leader moving" : `queue, leader ${row.leader ? "unknown" : "none"}`;
  return reason;
}
