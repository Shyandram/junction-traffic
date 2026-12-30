// Walkways inferred at a road's edge are not paved (none is mapped there), and neither is what only joins two of them.
import assert from "node:assert/strict";
import test from "node:test";
import { buildScene } from "./scene-builder.js";

const node = (id, x, y) => ({ id, position_m: [x, y, 0] });
const link = (from, to, more = {}) => ({ id: `${from}>${to}`, from_node_id: from, to_node_id: to, ...more });
const size = links => buildScene({ agents: [], map: {
  lanes: [{ id: "a", centerline_m: [[-30, 0, 0], [30, 0, 0]], width_m: 3 }],
  pedestrian_network: { nodes: [node("l0", -4, 8), node("l1", 0, 8), node("r0", -4, 10), node("r1", 0, 10), node("m", 6, 8)], links },
} }).opaque.length;
const edges = [link("l0", "l1", { inferred: "road_edge" }), link("r0", "r1", { inferred: "road_edge" })];

test("the link between the ends of two inferred walkways lays no plate on the median", () => {
  assert.equal(size([...edges, link("l1", "r1")]), size(edges));
});

test("a footway that goes on from an inferred walkway's end is still paved", () => {
  assert.ok(size([...edges, link("l1", "m")]) > size(edges));
});
