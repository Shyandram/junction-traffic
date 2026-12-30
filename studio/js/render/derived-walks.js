// Pedestrian signals of a scene simulated without pedestrians: display only, derived from the vehicle signals. The map says which
// crossings are signalled, but the package then has no walk groups. A walker is shown the walking man only while a green runs beside
// the crossing and every signal that lets traffic over it is red; turning traffic that must give way to him may have green. When a real
// walk would end before that green does is not known, so no clearance and no countdown is shown. A crossing for which this cannot be
// said gets no head and is listed with the reason.
import { nearestStation, polylineLength, poseAlong } from "./geometry.js";

const TURN = 30 * Math.PI / 180;     // a path turned by more than this is a turn (as research/site-walk-phases.mjs)
const BESIDE = 45 * Math.PI / 180;   // traffic heading within this of the crossing's line runs beside it [assumed]
const FED_M = 25;                    // a lane that reaches the crossing within this of its start carries what the junction let in [assumed]
const SAME_M = 5;                    // a crossing this near one with a walk group of its own is that one
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const heading = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);

// Where a path first meets a line: { s, yaw } along the path, or null.
function meeting(path, line) {
  let done = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1], ux = path[i][0] - ax, uy = path[i][1] - ay, length = Math.hypot(ux, uy);
    let best = null;
    for (let k = 1; k < line.length; k++) {
      const [cx, cy] = line[k - 1], vx = line[k][0] - cx, vy = line[k][1] - cy, cross = ux * vy - uy * vx;
      const t = ((cx - ax) * vy - (cy - ay) * vx) / cross, w = ((cx - ax) * uy - (cy - ay) * ux) / cross;
      if (cross && t >= 0 && t <= 1 && w >= 0 && w <= 1 && (best === null || t < best)) best = t;
    }
    if (best !== null) return { s: done + best * length, yaw: Math.atan2(uy, ux) };
    done += length;
  }
  return null;
}

// crossings: [{ id, line, signals }] of the surroundings. givesWay: turning traffic gives way to walkers here.
// -> { heads: [{ id, path_m, blocks: [group id], beside: [group id] }], left: [{ crossing, why }] }
export function deriveWalks(map, crossings, givesWay) {
  const heads = [], left = [], lanes = new Map((map.lanes ?? []).map(lane => [lane.id, lane]));
  const movements = (map.movements ?? []).filter(movement => movement.path_m?.length >= 2), into = Map.groupBy(movements, movement => movement.outgoing_lane_id);
  const groups = (map.signal_groups ?? []).filter(group => !group.crossing_role), groupOf = new Map(groups.flatMap(group => (group.movement_ids ?? []).map(id => [id, group])));
  const start = movement => heading(movement.path_m[0], movement.path_m[1]);
  const turns = movement => Math.abs(wrap(heading(movement.path_m.at(-2), movement.path_m.at(-1)) - start(movement))) > TURN;
  const own = new Map(groups.map(group => [group, movements.filter(movement => groupOf.get(movement.id) === group)]));
  // An arrow of its own: only turns, while another group lets the same approach go straight on. Nobody walks across that.
  const arrow = group => own.get(group).every(turns) && groups.some(other => other !== group && own.get(other).some(ahead => !turns(ahead) &&
    own.get(group).some(turn => Math.abs(wrap(start(ahead) - start(turn))) < TURN && Math.hypot(ahead.path_m[0][0] - turn.path_m[0][0], ahead.path_m[0][1] - turn.path_m[0][1]) < 15)));
  // The signalled movements that feed a lane; null where some of its traffic passed no signal.
  const feeding = (id, seen = new Set()) => {
    if (seen.has(id)) return [];
    seen.add(id);
    const found = into.get(id);
    if (!found) return null;
    const lists = found.map(movement => groupOf.has(movement.id) ? [movement] : feeding(movement.incoming_lane_id, seen));
    return lists.includes(null) ? null : lists.flat();
  };
  const walks = (map.crosswalks ?? []).filter(item => item.signal_group_id && item.path_m?.length >= 2);
  for (const { id, line, signals } of crossings ?? []) {
    if (!signals || !(line?.length >= 2)) continue;
    const middle = poseAlong(line, polylineLength(line) / 2), level = z => Math.abs((z ?? 0) - (middle.position[2] ?? 0)) < 3;
    if (walks.some(item => nearestStation(item.path_m, middle.position).distance < SAME_M)) continue;
    const blocks = new Set(), nodes = new Set(), over = [];
    let why = null;
    for (const movement of movements) {
      const at = level(movement.path_m[0][2]) && meeting(movement.path_m, line);
      if (!at) continue;
      const fed = groupOf.has(movement.id) ? [movement] : feeding(movement.incoming_lane_id);
      if (!fed) { why = "traffic without a signal crosses it"; break; }
      // It has turned before it reaches the crossing: that is the road it turns into, not the one it comes from.
      for (const from of fed) over.push([from, (from !== movement || Math.abs(wrap(at.yaw - start(movement))) > TURN) && (turns(from) || turns(movement))]);
    }
    for (const lane of why ? [] : lanes.values()) {
      const at = lane.centerline_m?.length >= 2 && level(lane.centerline_m[0][2]) && meeting(lane.centerline_m, line);
      if (!at) continue;
      const fed = at.s <= FED_M ? feeding(lane.id) : null;
      if (!fed) { why = at.s > FED_M ? "not at the junction's signals" : "traffic without a signal crosses it"; break; }
      for (const from of fed) over.push([from, turns(from)]);
    }
    if (!why && !over.length) why = "no simulated road under it";
    for (const [movement, turned] of over) {
      const group = groupOf.get(movement.id);
      nodes.add(group.source_node_id);
      if (!(givesWay && turned && !arrow(group))) blocks.add(group.id);
    }
    const running = groups.filter(group => nodes.has(group.source_node_id) && own.get(group).some(movement => Math.abs(Math.sin(start(movement) - middle.yaw)) < Math.sin(BESIDE)));
    const beside = running.filter(group => !blocks.has(group.id) && !arrow(group)).map(group => group.id);
    if (!why && !beside.length) why = "no green runs beside it alone";
    // Signals of one road mostly run together, and the map does not say when they do not: such a walk might never come.
    if (!why && running.some(group => blocks.has(group.id))) why = "a signal beside it lets traffic over it";
    if (why) left.push({ crossing: id, why });
    else heads.push({ id: `derived:${id}`, path_m: line, blocks: [...blocks], beside });
  }
  return { heads, left };
}

// The state such a head shows, from the vehicle groups' own states (stateOf(id)): "green", "red", or "unknown" (dark) where a signal
// is off or flashing.
export function derivedWalkState({ blocks, beside }, stateOf) {
  const plain = new Set(["red", "red_yellow", "yellow", "green", "permissive_green"]);
  if (![...blocks, ...beside].every(id => plain.has(stateOf(id)))) return "unknown";
  return blocks.every(id => stateOf(id) === "red") && beside.some(id => ["green", "permissive_green"].includes(stateOf(id))) ? "green" : "red";
}
