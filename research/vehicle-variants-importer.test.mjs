// The importer's stopped-vehicle checks with the largest models of closed_loop.vehicle_variants: nothing given, nothing changes.
import assert from "node:assert/strict";
import test from "node:test";

import { designBody, pathsMeet } from "./site-priority-controls.mjs";
import { moveLaneEnds } from "./site-stop-clearance.mjs";

const move = (id, into, path_m) => ({ incoming_lane_id: id, outgoing_lane_id: into, path_m });

test("a wider car makes two ways meet that pass each other otherwise", () => {
  const a = move("a", "x", [[0, 0, 0], [20, 0, 0]]), b = move("b", "y", [[0, 2.2, 0], [20, 2.2, 0]]);
  assert.equal(pathsMeet(a, b), false);
  assert.equal(pathsMeet(a, b, designBody({ length: 4.63, width: 1.78 })), false, "the core's own car");
  assert.equal(pathsMeet(a, b, designBody({ length: 6.2, width: 2.4 })), true);
  assert.equal(pathsMeet(a, b), false, "the sweeps of the two bodies are kept apart");
});

test("a smaller table never shrinks the body", () => {
  assert.deepEqual(designBody({ length: 3, width: 1.4 }), designBody(undefined));
});

// South to north across the end of the eastbound lane "a", as in site-stop-clearance.test.mjs.
function frontOfA(car) {
  const lane = (id, line) => ({ id, source_segment_id: id, source_direction: "forward", source_end_node: 1, source_start_node: 0, centerline_m: line, allowed_types: ["car"] });
  const heading = (line, end) => { const [p, q] = end ? line.slice(-2) : line.slice(0, 2); return Math.atan2(q[1] - p[1], q[0] - p[0]); };
  const lanes = [lane("a", [[-30, 0], [-0.5, 0]]), lane("b", [[6, 0], [40, 0]]), lane("c", [[0, -30], [0, -6]]), lane("d", [[0, 6], [0, 40]])];
  moveLaneEnds(lanes, [{ node: 1, from: "a", to: "b" }, { node: 1, from: "c", to: "d" }], heading, () => {}, { car });
  return lanes[0].centerline_m.at(-1)[0];
}

test("a wider car makes a waiting car stand farther back", () => {
  const plain = frontOfA(), wide = frontOfA({ length: 4.63, width: 2.6 });
  assert.ok(wide < plain - 0.2, `${wide} against ${plain}`);
  assert.equal(frontOfA({ length: 3, width: 1.4 }), plain, "a smaller table changes nothing");
  assert.equal(frontOfA(), plain, "the kept result of one size is not used for another");
});
