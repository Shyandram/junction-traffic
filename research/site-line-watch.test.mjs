import assert from "node:assert/strict";
import test from "node:test";
import { lineWatch } from "./site-line-watch.mjs";

// lane a leads only to lane b (through connector a>b), and the movement watched leaves b
const map = { lanes: [{ id: "a", successors: ["b"] }, { id: "b", successors: ["c"] }, { id: "c", successors: [] }],
  movements: [{ id: "a>b", incoming_lane_id: "a", outgoing_lane_id: "b" }, { id: "b>c", incoming_lane_id: "b", outgoing_lane_id: "c" }] };

test("a vehicle standing on a connector before the line is seen, and one on the watched movement has passed", () => {
  const watch = lineWatch({ ...map, lanes: map.lanes.map(l => l.id === "b" ? { ...l, successors: ["c", "d"] } : l) }, ["b>c"]);
  for (let s = 0; s <= 5; s++) watch.see({ id: "v", movement_id: "a>b", wait_reason: "yield" }, true, s);
  let [row] = watch.rows();
  assert.deepEqual([row.longest_s, row.at_line_s, row.waiting_at_end, row.at_line_waits.yield], [5, 5, 1, 6]);
  watch.see({ id: "v", movement_id: "b>c" }, false, 6);
  [row] = watch.rows();
  assert.deepEqual([row.passed_after_stop, row.waiting_at_end], [1, 0]);
});
