// Lines of a road past a mouth: which mouths they cross (junctionMouths) and the lines joined there (carryThrough).
import test from "node:test";
import assert from "node:assert/strict";
import { carryThrough, junctionMouths, linesPast } from "./lines-through.js";
import { LINE_LANES } from "./road-markings.js";

// A two-lane eastbound road (lane 0 at y=1.75, lane 1 at y=-1.75; 3.5 m wide) cut between x=50 and x=60 at node n, and a side
// road that comes in from the south (turns cross the south edge only) or from the north.
const lane = (id, path, extra = {}) => ({ id, centerline_m: path, width_m: 3.5, source_way_id: "main", source_name: "Main", source_direction: "forward",
  source_highway: "primary", source_start_node: path[0][0] < 55 ? "w" : "n", source_end_node: path[0][0] < 55 ? "n" : "e", ...extra });
const main = () => [lane("a0", [[0, 1.75, 0], [50, 1.75, 0]]), lane("a1", [[0, -1.75, 0], [50, -1.75, 0]]),
  lane("b0", [[60, 1.75, 0], [110, 1.75, 0]]), lane("b1", [[60, -1.75, 0], [110, -1.75, 0]])];
const side = (from = -20, extra = {}) => [
  lane("s", [[55, from, 0], [55, from < 0 ? -8 : 8, 0]], { source_way_id: "side", source_name: "Side", source_highway: "residential", source_start_node: "s", source_end_node: "n", ...extra })];
const move = (lanes, id, from, to) => { const a = lanes.find(l => l.id === from).centerline_m.at(-1), b = lanes.find(l => l.id === to).centerline_m[0];
  return { id, incoming_lane_id: from, outgoing_lane_id: to, path_m: [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0], b] }; };
const world = ({ lanes = [...main(), ...side()], turns = [["s", "b1"]], ...rest } = {}) => ({ lanes,
  movements: [["a0", "b0"], ["a1", "b1"], ...turns].map(([f, t], i) => move(lanes, `m${i}`, f, t)), stop_lines: [], signal_groups: [], unsignalized_junctions: [], ...rest });
const geometries = map => new Map(map.lanes.map(l => { const c = l.centerline_m, yaw = Math.atan2(c.at(-1)[1] - c[0][1], c.at(-1)[0] - c[0][0]);
  const shift = d => c.map(([x, y, z]) => [x - Math.sin(yaw) * d, y + Math.cos(yaw) * d, z]);
  return [l.id, { center: c, left: shift(l.width_m / 2), right: shift(-l.width_m / 2), width: l.width_m }]; }));
const piece = (y, style, x0, x1, lanes) => ({ points: [[x0, y, 0], [x1, y, 0]], style, offset: 0, [LINE_LANES]: lanes });
const painted = () => [0, 60].flatMap(x => { const [p, q] = x ? ["b0", "b1"] : ["a0", "a1"];
  return [piece(0, "lane_dashed", x, x + 50, [p, q]), piece(3.5, "edge", x, x + 50, [p]), piece(-3.5, "edge", x, x + 50, [q])]; });
const run = (map, lines = painted()) => { const g = geometries(map), mouths = junctionMouths(map, g);
  return { mouths, kinds: [...new Set(mouths.map(m => m.kind))], lines: carryThrough(lines, map, g, mouths) }; };
// The stretches of x painted at lateral y.
const spans = (lines, y) => lines.filter(l => Math.abs(l.points[0][1] + (l.offset ?? 0) - y) < 0.3).map(l => [Math.min(...l.points.map(p => p[0])), Math.max(...l.points.map(p => p[0]))]).sort((a, b) => a[0] - b[0]);

test("a main road past a minor side road keeps its lane line; the edge line opens on that side only", () => {
  const { kinds, lines } = run(world());
  assert.deepEqual(kinds, ["b"]);
  assert.deepEqual(spans(lines, 0), [[0, 110]], "lane line carried on, once");
  assert.deepEqual(spans(lines, -3.5), [[0, 50], [60, 110]], "edge line open at the mouth");
  assert.deepEqual(spans(lines, 3.5), [[0, 110]], "nothing joins across the far edge");
  assert.equal(lines.length, 4);
});

test("a carriageway the side road does not reach carries on as if there were no junction", () => {
  const lanes = [...main(), ...side(20), lane("c", [[110, 9, 0], [60, 9, 0]], { source_direction: "backward", source_start_node: "e", source_end_node: "n" }),
    lane("d", [[50, 9, 0], [0, 9, 0]], { source_direction: "backward", source_start_node: "n", source_end_node: "w" })];
  const map = world({ lanes, turns: [["c", "d"], ["s", "d"]] });
  map.movements.splice(2, 0);
  const { mouths, lines } = run(map);
  assert.equal(mouths.find(m => m.from === "a0").kind, "a");
  for (const y of [3.5, 0, -3.5]) assert.deepEqual(spans(lines, y), [[0, 110]], `line at ${y}`);
});

test("signals and stop lines keep the lines broken", () => {
  for (const rest of [{ signal_groups: [{ source_node_id: "n", movement_ids: [], stop_line_ids: [] }] }, { stop_lines: [{ id: "x", lane_id: "a0", line_m: [[49, 0], [49, 3.5]] }] }]) {
    const { kinds, lines } = run(world(rest));
    assert.deepEqual(kinds, ["c"]);
    assert.deepEqual(lines, painted());
  }
});

test("a crossroads of two roads of one rank cannot be told: kept as it was", () => {
  const lanes = [...main(), ...side(-20), lane("t", [[55, 8, 0], [55, 20, 0]], { source_way_id: "side", source_name: "Side", source_highway: "residential", source_start_node: "n", source_end_node: "t" })];
  lanes.find(l => l.id === "s").source_highway = "primary";
  const map = world({ lanes, turns: [["s", "t"]], unsignalized_junctions: [{ source_node_id: "n", approaches: [{ lane_ids: ["a0", "a1"], road_rank: 1 }, { lane_ids: ["s"], road_rank: 1 }] }] });
  const { mouths, lines } = run(map);
  assert.equal(mouths.find(m => m.from === "a0").kind, "unclear");
  assert.deepEqual(lines, painted());
  map.unsignalized_junctions[0].approaches[0].road_rank = 3;
  assert.equal(run(map).mouths.find(m => m.from === "a0").kind, "b", "the bigger road has the way");
});

test("a solid line is not carried across a turn that crosses it, a dashed lane line is", () => {
  const lines = () => [...painted(), piece(3.3, "centre_solid", 0, 50, ["a0"]), piece(3.3, "centre_solid", 60, 110, ["b0"])];
  const through = map => spans(run(map, lines()).lines.filter(l => l.style === "centre_solid"), 3.3);
  assert.deepEqual(through(world()), [[0, 110]]);
  const map = world({ lanes: [...main(), ...side(20)], turns: [["s", "b1"]] });
  assert.deepEqual(through(map), [[0, 50], [60, 110]]);
  assert.deepEqual(spans(run(map, lines()).lines, 0), [[0, 110]]);
});

test("a side road whose end lies inside the edge line still opens it (its turns never cross it)", () => {
  const lanes = [...main(), lane("s", [[55, -20, 0], [55, -2.5, 0]], { source_way_id: "side", source_name: "Side", source_highway: "residential", source_start_node: "s", source_end_node: "n" })];
  const { kinds, lines } = run(world({ lanes }));
  assert.deepEqual(kinds, ["b"]);
  assert.deepEqual(spans(lines, -3.5), [[0, 50], [60, 110]]);
  assert.deepEqual(spans(lines, 3.5), [[0, 110]]);
});

test("Taiwan's double centre line stops where a side road comes in, and runs on where none reaches it (§165)", () => {
  const lines = () => [...painted(), piece(3.3, "centre_double", 0, 50, ["a0"]), piece(3.3, "centre_double", 60, 110, ["b0"])];
  const through = map => spans(run(map, lines()).lines.filter(l => l.style === "centre_double"), 3.3);
  assert.deepEqual(through(world()), [[0, 50], [60, 110]]);
  const lanes = [...main(), ...side(20), lane("d", [[50, 9, 0], [0, 9, 0]], { source_direction: "backward", source_start_node: "n", source_end_node: "w" })];
  assert.deepEqual(through(world({ lanes, turns: [["s", "d"]] })), [[0, 110]]);
});

test("a fork leaving at a small angle breaks a solid line it crosses", () => {
  const lanes = [...main(), lane("f", [[62, 8, 0], [110, 20, 0]], { source_way_id: "fork", source_name: "Main", source_start_node: "n", source_end_node: "f" })];
  const map = world({ lanes, turns: [["a1", "f"]] });
  const lines = [piece(0, "centre_solid", 0, 50, ["a0"]), piece(0, "centre_solid", 60, 110, ["b0"])];
  assert.deepEqual(spans(run(map, lines).lines, 0), [[0, 50], [60, 110]]);
});

test("paint blanked at a lane's end blanks nothing beyond the mouth", () => {
  const map = world(), g = geometries(map);
  const blanks = new Map([["a0", [[46, 50]]], ["a1", [[46, 50]]]]);
  const out = linesPast(painted(), blanks, map, g, junctionMouths(map, g)).filter(l => Math.abs(l.points[0][1]) < 0.3);
  assert.deepEqual(out.map(l => [Math.round(Math.min(...l.points.map(p => p[0]))), Math.round(Math.max(...l.points.map(p => p[0])))]).sort((x, y) => x[0] - y[0]),
    [[0, 46], [60, 110]]);
});

test("no line is joined onto a bridge: its paint is drawn with its deck", () => {
  const map = world();
  for (const id of ["b0", "b1"]) map.lanes.find(l => l.id === id).road_class = "bridge";
  assert.deepEqual(run(map).lines, painted());
});

test("dashes run on: one polyline through the mouth, along the connector", () => {
  const { lines } = run(world());
  const lanes = lines.filter(l => l.style === "lane_dashed");
  assert.equal(lanes.length, 1);
  assert.ok(lanes[0].points.every((p, i) => !i || p[0] >= lanes[0].points[i - 1][0]), "points in order");
});

test("where the line beyond the mouth is of another kind of the same colour, the dashed one runs on up to it", () => {
  const lines = painted().map(l => l.style === "lane_dashed" && l.points[0][0] ? { ...l, style: "lane_double_solid" } : l);
  const out = run(world(), lines).lines.filter(l => Math.abs(l.points[0][1]) < 0.3);
  assert.deepEqual(out.map(l => [l.style, Math.min(...l.points.map(p => p[0])), Math.max(...l.points.map(p => p[0]))]).sort(),
    [["lane_dashed", 0, 60], ["lane_double_solid", 60, 110]]);
});
