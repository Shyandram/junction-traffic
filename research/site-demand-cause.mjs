// One suspected cause taken out of a built package, to see whether a lock-up goes with it (site-demand-measure.mjs --without).
// An experiment only: nothing here is what an import does.
import { pathsMeet } from "./site-priority-controls.mjs";
const heading = path => { const [a, b] = path; return Math.atan2(b[1] - a[1], b[0] - a[0]); };
const side = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
const crosses = (a, b) => a.slice(1).some((q, i) => b.slice(1).some((s, j) =>
  side(a[i], q, b[j]) * side(a[i], q, s) < 0 && side(b[j], s, a[i]) * side(b[j], s, q) < 0));

// Two movements that come at each other side by side: opposed, to different lanes, their lines never crossing.
export const passing = (a, b) => a.outgoing_lane_id !== b.outgoing_lane_id && !crosses(a.path_m, b.path_m) &&
  Math.abs(Math.atan2(Math.sin(heading(a.path_m) - heading(b.path_m)), Math.cos(heading(a.path_m) - heading(b.path_m)))) > 150 * Math.PI / 180;

const drop = (map, kept) => {
  let removed = 0;
  for (const movement of map.movements) if (movement.conflict_movement_ids) {
    const left = movement.conflict_movement_ids.filter(other => kept(movement, other));
    removed += movement.conflict_movement_ids.length - left.length;
    movement.conflict_movement_ids = left;
  }
  // The core takes a conflict only between controlled movements: an exclusion kept on one side is kept on the other.
  const byId = new Map(map.movements.map(movement => [movement.id, movement]));
  for (const movement of map.movements) for (const id of movement.conflict_movement_ids ?? []) {
    const other = byId.get(id);
    if (other && !other.conflict_movement_ids?.includes(movement.id)) other.conflict_movement_ids = [...other.conflict_movement_ids ?? [], movement.id];
  }
  for (const rule of map.yield_rules ?? []) {
    const movement = map.movements.find(row => row.id === rule.movement_id);
    rule.priority_movement_ids = rule.priority_movement_ids.filter(other => kept(movement, other));
  }
  if (map.yield_rules) map.yield_rules = map.yield_rules.filter(rule => rule.priority_movement_ids.length);
  return { removed };
};

// A package says which movements a signal holds in its signal groups, not on the movement.
const signalledMovements = map => new Set((map.signal_groups ?? []).flatMap(group => group.movement_ids));

// Each takes the package's map and manifest and changes them in place.
export const CAUSES = {
  // Turns across the opposing stream give way to it (the permissive left of the demand signal plans): without that rule.
  "left-yields": map => {
    const signalled = signalledMovements(map);
    const before = map.yield_rules?.length ?? 0;
    if (map.yield_rules) map.yield_rules = map.yield_rules.filter(rule => !signalled.has(rule.movement_id));
    return { removed: before - (map.yield_rules?.length ?? 0) };
  },
  // Every movement of a signalled or signed junction excludes every other, also the next lane's and others it never meets.
  "all-exclusive": map => {
    const byId = new Map(map.movements.map(movement => [movement.id, movement]));
    return drop(map, (movement, other) => !byId.has(other) || pathsMeet(movement, byId.get(other)));
  },
  // Motorcycles keep to the middle of their lane: no filtering, no riding abreast.
  "moto-lateral": (map, manifest) => {
    manifest.closed_loop.motorcycle_lateral = "off";
    return {};
  },
  // Every movement of a signed junction excludes every other, also two that never meet (both ways of the main road).
  "signed-exclusive": map => {
    const signalled = signalledMovements(map);
    const byId = new Map(map.movements.map(movement => [movement.id, movement]));
    return drop(map, (movement, other) => signalled.has(movement.id) || !byId.has(other) || pathsMeet(movement, byId.get(other)));
  },
  // A node where the two ways of a road part into two one-way roads is a give-way junction: the lines leave it closer than a body's
  // width. Run it with --contacts none, or the two then touch.
  "split-node": map => {
    const splits = [...Map.groupBy(map.movements, movement => movement.source_node_id)]
      .filter(([, list]) => list.length === 2 && passing(...list));
    const nodes = new Set(splits.map(([node]) => node));
    if (map.unsignalized_junctions) map.unsignalized_junctions = map.unsignalized_junctions.filter(row => !nodes.has(row.source_node_id));
    const pairs = new Set(splits.flatMap(([, [a, b]]) => [`${a.id} ${b.id}`, `${b.id} ${a.id}`]));
    return { nodes: [...nodes], ...drop(map, (movement, other) => !pairs.has(`${movement.id} ${other}`)) };
  },
};
