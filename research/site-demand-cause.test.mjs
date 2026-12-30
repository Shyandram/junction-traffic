import assert from "node:assert/strict";
import { test } from "node:test";
import { CAUSES, passing } from "./site-demand-cause.mjs";

const movement = (id, out, path, conflicts) => ({ id, outgoing_lane_id: out, path_m: path, conflict_movement_ids: conflicts });

test("only opposed movements that never cross pass each other", () => {
  const map = { movements: [
    movement("east", "e", [[0, 0], [10, 0]], ["west", "turn"]),
    movement("west", "w", [[10, 3], [0, 3]], ["east"]),
    movement("turn", "s", [[10, 3], [5, 3], [5, -5]], ["east"]),
  ] };
  assert.equal(passing(map.movements[0], map.movements[1]), true);
  assert.equal(passing(map.movements[0], map.movements[2]), false);
  for (const [index, row] of map.movements.entries()) Object.assign(row, { incoming_lane_id: `in${index}`, source_node_id: 1 });
  assert.deepEqual(CAUSES["split-node"]({ movements: map.movements.slice(0, 2) }), { nodes: [1], removed: 2 });
});

test("a signalled movement is one of a signal group, as the package says it", () => {
  const map = { movements: [movement("left", "n", [[0, 0], [5, 5]]), movement("side", "s", [[0, 0], [5, -5]])],
    signal_groups: [{ id: "a", movement_ids: ["left"] }],
    yield_rules: [{ movement_id: "left", priority_movement_ids: ["x"] }, { movement_id: "side", priority_movement_ids: ["x"] }] };
  assert.deepEqual(CAUSES["left-yields"](map), { removed: 1 });
  assert.deepEqual(map.yield_rules.map(rule => rule.movement_id), ["side"]);
});
