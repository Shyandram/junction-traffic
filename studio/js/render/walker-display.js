// How walkers are drawn between the core's positions; the simulation is not touched. The core poses every waiting walker on
// the crossing's entry point and turns a walker at once at a path corner. Here the waiting stand in rows behind the entry,
// and a figure turns and closes up to its place at walking pace, so the walk cycle (driven by the drawn distance) does not slide.
// ASSUMED spacing of people waiting; each stands a little off the grid and looks a little aside, by a number from the id.
const PER_ROW = [0, 0.75, -0.75], ROW_M = 0.75, OFF_M = 0.07, ASIDE_RAD = 0.35;
const ISLAND_M = 6;   // two legs of one mapped crossing ending this close meet on an island, which has no room for rows
const CATCH_UP_MPS = 1.2, TURN_RAD_PER_S = 5;    // ASSUMED, display only

const walker = agent => agent.type === "pedestrian" && (agent.walk_link_id || agent.crosswalk_id) && !agent.joints && !agent.segments?.length && !agent.handover;

const jitter = (id, salt) => { let h = 2166136261; for (const c of salt + id) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0) / 2 ** 31 - 1; };

// The crossing ends that stand on an island.
function islandEnds(crosswalks) {
  const ends = crosswalks.flatMap(row => (row.path_m ?? []).map(at => ({ way: row.id.split(":")[1], id: row.id, at })));
  return ends.filter(a => ends.some(b => b.id !== a.id && b.way === a.way && Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]) < ISLAND_M));
}

export function createWalkerDisplay() {
  let known = null, islands = [];
  const shown = new Map(); // id -> { x, y, yaw, slot, crossing, timeNs }
  return function apply(agents, timeNs, crosswalks = []) {
    if (crosswalks !== known) [known, islands] = [crosswalks, islandEnds(crosswalks)];
    const queue = agent => `${agent.crosswalk_id}@${Math.round(agent.position_m[0])},${Math.round(agent.position_m[1])}`; // one end
    if (!agents.some(walker)) { shown.clear(); return agents; }
    const taken = new Map(), present = new Set();
    for (const agent of agents) {
      const state = walker(agent) && agent.wait_reason && shown.get(agent.id);
      if (state && state.slot !== null && state.queue === queue(agent)) (taken.get(state.queue) ?? taken.set(state.queue, new Set()).get(state.queue)).add(state.slot);
    }
    const out = agents.map(agent => {
      if (!walker(agent)) return agent;
      present.add(agent.id);
      const before = shown.get(agent.id), dt = before ? (timeNs - before.timeNs) / 1e9 : NaN;
      const fresh = !(dt >= 0 && dt <= 1); // first sight, or the replay was moved
      let [x, y] = agent.position_m, yaw = agent.yaw_rad ?? 0, slot = null;
      // A core that queues the waiting itself (pedestrian rule "avoid") poses them off the crossing's end: drawn as posed.
      // The JS sandbox gives each walker its own lateral offset on a polygon, without a path_m.
      const crossing = crosswalks.find(row => row.id === agent.crosswalk_id);
      const stacked = !crossing || crossing.path_m?.some(end => Math.hypot(end[0] - x, end[1] - y) < 0.05);
      if (agent.wait_reason && agent.crosswalk_id && stacked) {
        const used = taken.get(queue(agent)) ?? taken.set(queue(agent), new Set()).get(queue(agent));
        slot = !fresh && before.queue === queue(agent) ? before.slot : null;
        if (slot === null) { slot = 0; while (used.has(slot)) slot++; used.add(slot); }
        const island = islands.some(end => end.id === agent.crosswalk_id && Math.hypot(end.at[0] - x, end.at[1] - y) < 1);
        // On an island: one line across the crossing's width and beyond, never back towards the other carriageway.
        const back = (island ? 0 : Math.floor(slot / PER_ROW.length) * ROW_M) + jitter(agent.id, "b") * OFF_M;
        const side = (island ? Math.ceil(slot / 2) * (slot % 2 ? 0.75 : -0.75) : PER_ROW[slot % PER_ROW.length]) + jitter(agent.id, "s") * OFF_M;
        x += -Math.cos(yaw) * back - Math.sin(yaw) * side;
        y += -Math.sin(yaw) * back + Math.cos(yaw) * side;
        yaw += jitter(agent.id, "y") * ASIDE_RAD;
      }
      let speed = 0, vx = 0, vy = 0;
      if (!fresh) {
        const dx = x - before.x, dy = y - before.y, gap = Math.hypot(dx, dy);
        const step = Math.min(gap, (Math.hypot(...agent.velocity_mps ?? [0, 0]) + CATCH_UP_MPS) * dt);
        const to = gap ? step / gap : 0;
        x = before.x + dx * to;
        y = before.y + dy * to;
        speed = dt ? step / dt : before.speed;
        if (step > 1e-3) [vx, vy] = [dx / gap * speed, dy / gap * speed];
        // Face the way walked; standing, face the crossing.
        const aim = speed > 0.15 && step > 1e-3 ? Math.atan2(dy, dx) : yaw;
        const turn = Math.atan2(Math.sin(aim - before.yaw), Math.cos(aim - before.yaw));
        yaw = before.yaw + Math.max(-TURN_RAD_PER_S * dt, Math.min(TURN_RAD_PER_S * dt, turn));
        if (!dt) { yaw = before.yaw; [vx, vy] = before.velocity; speed = before.speed; }
      } else [vx, vy, speed] = [agent.velocity_mps?.[0] ?? 0, agent.velocity_mps?.[1] ?? 0, Math.hypot(...agent.velocity_mps ?? [0, 0])];
      shown.set(agent.id, { x, y, yaw, slot, queue: slot === null ? null : queue(agent), timeNs, speed, velocity: [vx, vy] });
      return { ...agent, position_m: [x, y, agent.position_m[2]], yaw_rad: yaw, speed, velocity_mps: [vx, vy, 0] };
    });
    for (const id of shown.keys()) if (!present.has(id)) shown.delete(id);
    return out;
  };
}
