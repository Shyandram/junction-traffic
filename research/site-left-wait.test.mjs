// Where the importer puts a left-turn waiting box. Synthetic junction, driving on the right.
import assert from "node:assert/strict";
import test from "node:test";

import { centreWaitBoxes, leftWaitBoxes } from "./site-left-wait.mjs";

const lane = (id, from, to) => ({ id, centerline_m: [[...from, 0], [...to, 0]] });
const move = (id, from, to, path) => ({ id, incoming_lane_id: from, outgoing_lane_id: to, path_m: path.map(p => [...p, 0]) });
const map = {
  lanes: [lane("wl", [-80, -1.75], [-15, -1.75]), lane("wt", [-80, -5.25], [-15, -5.25]), lane("ew", [80, 5.25], [15, 5.25]),
    lane("nl", [1.75, 15], [1.75, 80]), lane("et", [15, -5.25], [80, -5.25]), lane("we", [-15, 5.25], [-80, 5.25])],
  movements: [move("left", "wl", "nl", [[-15, -1.75], [-3, -1.75], [0.5, 1], [1.75, 5], [1.75, 15]]),
    move("through", "wt", "et", [[-15, -5.25], [15, -5.25]]), move("opposing", "ew", "we", [[15, 5.25], [-15, 5.25]])],
  crosswalks: [{ path_m: [[-13, -8, 0], [-13, 8, 0]] }],
};
const group = (id, ids) => ({ id, movement_ids: ids, source_node_id: 7 });
const plans = (from, to) => [{ cycle: 900, phases: [{ group: group("t", ["through", "opposing"]), start: 0, end: 300 }, { group: group("l", ["left"]), start: from, end: to }] }];

test("a box from past the crossing to short of the centre, where the arrow follows the through green", () => {
  const [box, ...more] = leftWaitBoxes(map, plans(350, 500));
  assert.equal(more.length, 0);
  assert.equal(box.movement_id, "left");
  assert.equal(box.through_signal_group_id, "t");
  assert.ok(box.from_s_m > 4 && box.from_s_m < 4.8, `past the crossing: ${box.from_s_m}`);
  assert.ok(box.line_s_m > 11 && box.line_s_m < 13, `3 m short of the centre: ${box.line_s_m}`);
});

test("none for a leading arrow, a switched-off junction, or a lane shared with through traffic", () => {
  assert.deepEqual(leftWaitBoxes(map, [{ cycle: 900, phases: [{ group: group("l", ["left"]), start: 0, end: 150 }, { group: group("t", ["through", "opposing"]), start: 200, end: 500 }] }]), []);
  assert.deepEqual(leftWaitBoxes(map, plans(350, 500), { off: [7] }), []);
  const shared = { ...map, movements: [...map.movements, move("straight", "wl", "et", [[-15, -1.75], [15, -5.25]])] };
  assert.deepEqual(leftWaitBoxes(shared, plans(350, 500)), []);
});

test("waiting short of the centre: a left turn that gives way under a light, from a shared lane too", () => {
  const node = 7;
  const movements = [...map.movements, move("straight", "wl", "et", [[-15, -1.75], [15, -5.25]])].map(row => ({ ...row, source_node_id: node }));
  const shared = { ...map, movements, signal_groups: [{ id: "g", movement_ids: movements.map(row => row.id) }],
    yield_rules: [{ movement_id: "left", priority_movement_ids: ["opposing"] }] };
  const [box, ...more] = centreWaitBoxes(shared);
  assert.equal(more.length, 0);
  assert.equal(box.movement_id, "left");
  assert.ok(box.from_s_m > 4 && box.line_s_m > 11 && box.line_s_m < 13, JSON.stringify(box));
  assert.deepEqual(centreWaitBoxes({ ...shared, yield_rules: [] }), [], "one with its own phase gives way to nobody");
  assert.deepEqual(centreWaitBoxes(shared, { off: [node] }), []);
});
