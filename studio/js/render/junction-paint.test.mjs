import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { armPieces, arrowTail, clearStopLine, clipPaint, crossingAreas, junctionInterior, leftWaitMarks, offCrossings, separateZebras, outsideBlanks, paintBlanks, zebraPlan, ZEBRA_LENGTH_M } from "./junction-paint.js";
import { polylineLength } from "./geometry.js";
import { buildScene } from "./scene-builder.js";
import { buildScenery, originOf } from "../scenery/osm-scenery.js";
import { planSiteScenario } from "../../../research/site-scenario.mjs";
import { selectSite } from "../../../research/site-selection.mjs";

// A divided road (northbound at x = 8, southbound at x = -8) crossed by a two-way street, cut the way a site import cuts it: signal
// nodes at the mapped stop lines, one crossing node per carriageway.
let serial = 0;
const lane = (segment, direction, from, to, line, extra = {}) => ({ id: `${segment}:${direction}:${serial++}`, source_segment_id: segment, source_direction: direction,
  source_start_node: from, source_end_node: to, centerline_m: line.map(p => [...p, 0]), width_m: 3.25, allowed_types: ["car"], road_class: "road", source_lane_index: 0, ...extra });
function divided() {
  const lanes = [
    lane("n0", "forward", "a", "Sn", [[8, -90], [8, -30]]), lane("n1", "forward", "Sn", "E", [[8, -20], [8, -5]]), lane("n2", "forward", "E", "b", [[8, 5], [8, 90]]),
    lane("s0", "forward", "c", "Ss", [[-8, 90], [-8, 30]]), lane("s1", "forward", "Ss", "W", [[-8, 20], [-8, 5]]), lane("s2", "forward", "W", "d", [[-8, -5], [-8, -90]]),
    lane("m", "forward", "W", "E", [[-3, -1.6], [3, -1.6]]), lane("m", "backward", "E", "W", [[3, 1.6], [-3, 1.6]]),
    lane("e1", "forward", "E", "Se", [[13, -1.6], [20, -1.6]]), lane("e1", "backward", "Se", "E", [[20, 1.6], [13, 1.6]]),
    lane("e0", "forward", "Se", "f", [[30, -1.6], [90, -1.6]]), lane("e0", "backward", "f", "Se", [[90, 1.6], [30, 1.6]]),
    lane("next", "forward", "b", "g", [[8, 100], [8, 160]]),
  ];
  const signals = ["Sn", "E", "Ss", "W", "Se"];
  const incoming = node => lanes.filter(item => item.source_end_node === node);
  return { lanes, movements: [], stop_lines: signals.flatMap(node => incoming(node).map(item => { const [x, y] = item.centerline_m.at(-1); return { id: `stop:${item.id}`, lane_id: item.id, line_m: [[x - 1.6, y, 0], [x + 1.6, y, 0]] }; })),
    signal_groups: signals.map(node => ({ id: `phase:${node}`, source_node_id: node, movement_ids: [], stop_line_ids: incoming(node).map(item => `stop:${item.id}`) })) };
}
const segments = (map, ids) => [...new Set(map.lanes.filter(item => ids.has(item.id)).map(item => item.source_segment_id))].sort();
const geometriesOf = map => new Map(map.lanes.map(item => [item.id, { center: item.centerline_m, width: item.width_m }]));

test("the lanes between the signal nodes of one divided junction are inside it, the approaches and exits are not", () => {
  const map = divided();
  assert.deepEqual(segments(map, junctionInterior(map)), ["e1", "m", "n1", "s1"]);
  assert.equal(junctionInterior({ lanes: map.lanes }).size, 0);
});

test("a one-way ring keeps the signals between its crossings", () => {
  const map = divided();
  for (const item of map.lanes) if (item.source_segment_id === "s1" || item.source_segment_id === "s2") item.centerline_m.forEach(p => { p[1] = -p[1]; });
  assert.ok(!segments(map, junctionInterior(map)).includes("m"));
});

test("§185: bars run with the traffic on a skewed crossing, with equal gaps of 0.4-0.8 m from kerb to kerb", () => {
  const lanes = [0, 3.25, 6.5].map(y => lane("r", "forward", 1, 2, [[-50, y], [50, y]]));
  const plan = zebraPlan([[0, -6, 0], [9, 12, 0]], lanes, geometriesOf({ lanes }));
  assert.equal(plan.length, 1);
  const { bars, width } = plan[0];
  assert.ok(Math.abs(width - 9.75) < 0.25, `width ${width}`);
  const rows = bars.map(bar => bar.map(p => p[1])).map(ys => [Math.min(...ys), Math.max(...ys)]);
  for (const bar of bars) {
    assert.ok(Math.abs(bar[0][1] - bar[1][1]) < 1e-9, "parallel to the lanes");
    assert.ok(Math.abs(Math.hypot(bar[1][0] - bar[0][0], bar[1][1] - bar[0][1]) - ZEBRA_LENGTH_M) < 1e-9);
  }
  const gaps = rows.slice(1).map(([low], i) => low - rows[i][1]);
  assert.ok(gaps.every(gap => gap > 0.4 && gap < 0.8 && Math.abs(gap - gaps[0]) < 1e-6), gaps.join());
});

test("a crossing over the trimmed gap between two lanes is painted, and a road beside it is not", () => {
  const lanes = [lane("r0", "forward", 1, 2, [[-50, 0], [-6, 0]]), lane("r1", "forward", 2, 3, [[6, 0], [50, 0]]), lane("side", "forward", 4, 2, [[0, -60], [0, -4]])];
  const plan = zebraPlan([[0, -6, 0], [0, 6, 0]], lanes, geometriesOf({ lanes }));
  assert.equal(plan.length, 1);
  assert.ok(Math.abs(plan[0].width - 3.25) < 0.25);
});

test("bars go across a road the crossing meets at 25 degrees from one side to the other, not along one beside it", () => {
  const lanes = [lane("a", "forward", 1, 2, [[-30, 0], [30, 0]])], geometries = geometriesOf({ lanes });
  const skewed = zebraPlan([[-8, -4, 0], [8, 4, 0]], lanes, geometries);
  assert.equal(skewed.length, 1);
  assert.ok(Math.abs(skewed[0].yaw) < 1e-6 && skewed[0].width > 3, `${skewed[0].width}`);
  assert.deepEqual(zebraPlan([[-8, -1, 0], [8, 1, 0]], lanes, geometries), []);
});

test("lane lines stop in front of a zebra, and between a junction and its zebra there are none", () => {
  const lanes = [lane("in", "forward", 1, 2, [[-60, 0], [0, 0]]), lane("out", "forward", 2, 3, [[10, 0], [80, 0]]), lane("side", "forward", 4, 2, [[5, -60], [5, -5]])];
  const map = { lanes, movements: [{ incoming_lane_id: lanes[0].id, outgoing_lane_id: lanes[1].id }] }, geometries = geometriesOf(map);
  const zebras = [-10, 20].flatMap(x => zebraPlan([[x, -4, 0], [x, 4, 0]], lanes, geometries));
  const blanks = paintBlanks(map, geometries, new Set(), zebras);
  const left = outsideBlanks(lanes[0].centerline_m, [lanes[0].id], blanks, geometries), right = outsideBlanks(lanes[1].centerline_m, [lanes[1].id], blanks, geometries);
  assert.ok(left.length === 1 && left[0].at(-1)[0] <= -12 && left[0].at(-1)[0] > -13.5);
  assert.ok(right.length === 1 && right[0][0][0] >= 22 && right[0][0][0] < 23.5);
  assert.ok(Math.abs(polylineLength(right[0]) - (80 - right[0][0][0])) < 1e-6);
});

test("where a road only changes its number of lanes the lines run on from the zebra, unless a signal stands there", () => {
  const lanes = [lane("two", "forward", 1, 2, [[-30, 0], [0, 0]]), lane("three", "forward", 2, 3, [[10, 0], [80, 0]])];
  const map = { lanes, movements: [{ incoming_lane_id: lanes[0].id, outgoing_lane_id: lanes[1].id }] }, geometries = geometriesOf(map);
  const zebras = zebraPlan([[-20, -4, 0], [-20, 4, 0]], lanes, geometries), id = lanes[0].id;
  const left = where => outsideBlanks(lanes[0].centerline_m, [id], paintBlanks(where, geometries, new Set(), zebras), geometries).map(line => [line[0][0], line.at(-1)[0]]);
  assert.equal(left(map).length, 2);
  assert.ok(left(map)[1][0] < -17 && left(map)[1][1] === 0, JSON.stringify(left(map)));
  assert.equal(left({ ...map, signal_groups: [{ id: "g", source_node_id: 2 }] }).length, 1);
  assert.equal(left({ ...map, stop_lines: [{ id: "s", lane_id: id, line_m: [[0, -1.6, 0], [0, 1.6, 0]] }] }).length, 1);
});

test("between a change of lanes and a junction, a zebra goes with the nearer: the line is kept from a zebra at the lane's start", () => {
  const lanes = [lane("two", "forward", 1, 2, [[-30, 0], [0, 0]]), lane("three", "forward", 2, 3, [[10, 0], [38, 0]]), lane("on", "forward", 3, 4, [[48, 0], [90, 0]]), lane("off", "forward", 3, 5, [[43, 5], [43, 50]])];
  const join = (a, b) => ({ incoming_lane_id: lanes[a].id, outgoing_lane_id: lanes[b].id }), id = lanes[1].id;
  const map = { lanes, movements: [join(0, 1), join(1, 2), join(1, 3)] }, geometries = geometriesOf(map);
  const kept = x => outsideBlanks(lanes[1].centerline_m, [id], paintBlanks(map, geometries, new Set(), zebraPlan([[x, -4, 0], [x, 4, 0]], [lanes[1]], geometries)), geometries).map(line => [line[0][0], line.at(-1)[0]]);
  const early = kept(14), late = kept(32);
  assert.ok(early.at(-1)[0] < 18 && early.at(-1)[1] === 38, JSON.stringify(early));
  assert.ok(late.length === 1 && late[0][0] === 10 && late[0][1] > 28 && late[0][1] < 31, JSON.stringify(late));
});

test("on a one-way road the lane from one junction to the next signal keeps that signal's stop line", () => {
  const map = divided();
  // n2 leaves the crossing E northbound (one-way) and ends at the signal node of the next junction, 25 m on.
  for (const item of map.lanes) if (item.source_segment_id === "n2") { item.source_end_node = "b"; item.centerline_m[1][1] = 30; }
  for (const item of map.lanes) if (item.source_segment_id === "next") item.centerline_m.forEach((p, i) => { p[1] = 40 + i * 50; });
  map.signal_groups.push({ id: "phase:b", source_node_id: "b", movement_ids: [], stop_line_ids: [] });
  assert.deepEqual(segments(map, junctionInterior(map)), ["e1", "m", "n1", "s1"]);
});

test("a lane drawn with one point is ignored", () => {
  const map = divided();
  map.lanes.push(lane("dot", "forward", "E", "Se", [[0, 0]]));
  assert.equal(junctionInterior(map).size, 6);
});

test("a stop line on a crossing is painted 1 m clear in front of it, not dropped (§170)", () => {
  const center = [[-40, 0, 0], [0, 0, 0]], line = [[0, 1.6, 0], [0, -1.6, 0]], zebras = [{ line: [[-1, -4, 0], [-1, 4, 0]] }];
  const moved = clearStopLine(line, center, zebras, 0.4);
  assert.ok(Math.abs(moved[0][0] - -4.2) < 0.11 && moved[0][1] === 1.6, JSON.stringify(moved));
  assert.equal(clearStopLine(line, center, [{ line: [[-9, -4, 0], [-9, 4, 0]] }], 0.4), line);
  assert.equal(clearStopLine(line, [[-2, 0, 0], [0, 0, 0]], zebras, 0.4), null);
});

// What the scene draws, read back from its mesh: vertices of one colour whose plan position lies in a box.
const MARKING_AT = (built, [x0, y0, x1, y1]) => { let count = 0; const d = built.opaque;
  for (let o = 0; o < d.length; o += 10) if (d[o] >= x0 && d[o] <= x1 && d[o + 1] >= y0 && d[o + 1] <= y1 && Math.min(d[o + 6], d[o + 7], d[o + 8]) > 0.7 && d[o + 2] > 0.02 && d[o + 2] < 0.06) count++;
  return count; };
const TAIPEI = { origin: { lat: 25.0, lon: 121.5, elevation_m: 0 } };

test("a built scene paints stop lines, arrows and posts on the approaches only, and lane lines nowhere inside the junction", () => {
  const map = { ...divided(), coordinate_frame: TAIPEI };
  for (const from of map.lanes) for (const to of map.lanes) if (from.source_end_node === to.source_start_node && from !== to) map.movements.push({ id: `${from.id}>${to.id}`, incoming_lane_id: from.id, outgoing_lane_id: to.id, path_m: [from.centerline_m.at(-1), to.centerline_m[0]] });
  const built = buildScene({ map }), inside = built.interior;
  const outer = map.stop_lines.filter(stop => !inside.has(stop.lane_id)).map(stop => stop.id).sort();
  assert.deepEqual(built.stopLines.map(stop => stop.id).sort(), outer);
  assert.ok(outer.length === 3 && inside.size === 6);
  assert.ok(built.laneArrows.length > 0 && built.laneArrows.every(arrow => !inside.has(arrow.laneId)));
  assert.ok(built.signalHeads.length >= 3 && built.signalHeads.every(head => !head.stopId || outer.includes(head.stopId)));
  const last = [6, -19, 10, -6];   // between the stop line of the northbound road and the crossing
  assert.equal(MARKING_AT(built, last), 0);
  assert.ok(MARKING_AT(buildScene({ map: { ...map, signal_groups: [], stop_lines: [] } }), last) > 0, "the same road outside a junction has its lines");
});

test("the horizontal signal faces hang from a mast arm", () => {
  const map = { ...divided(), coordinate_frame: TAIPEI };
  const high = built => { let count = 0; for (let o = 0; o < built.opaque.length; o += 10) if (built.opaque[o + 2] > 4) count++; return count; };
  assert.ok(high(buildScene({ map })) > high(buildScene({ map: { ...map, signal_groups: [] } })) + 24);
});

test("mapped crossings reach the mesh as bars, and unmarked ones do not", () => {
  const map = divided(), zebra = { zebra: true, line: [[2, -14, 0], [14, -14, 0]] }, plain = { zebra: false, line: [[2, 14, 0], [14, 14, 0]] };
  const none = buildScene({ map }), built = buildScene({ map }, { crossings: [zebra, plain] });
  assert.equal(built.zebras.length, 1);
  const box = [2, -16.1, 14, -11.9];
  assert.ok(MARKING_AT(built, box) - MARKING_AT(none, box) >= built.zebras[0].bars.length * 4);
  assert.equal(MARKING_AT(built, [2, 11.9, 14, 16.1]), MARKING_AT(none, [2, 11.9, 14, 16.1]));
});

// The core stops some cars past a mapped crossing: its stop line stays, and the arrow goes back behind the bars (§188 on the road
// before the crossing, never on it).
const crossedApproach = (length, frame = TAIPEI) => {
  const lanes = [lane("in", "forward", "a", "S", [[-length, 0], [0, 0]], { source_way_id: 40 }), lane("out", "forward", "S", "b", [[10, 0], [80, 0]])];
  return { coordinate_frame: frame, lanes, movements: [{ id: "m", incoming_lane_id: lanes[0].id, outgoing_lane_id: lanes[1].id, turn: "through", path_m: [[0, 0, 0], [10, 0, 0]] }],
    stop_lines: [{ id: "stop", lane_id: lanes[0].id, line_m: [[0, 1.6, 0], [0, -1.6, 0]] }], signal_groups: [{ id: "g", source_node_id: "S", movement_ids: [], stop_line_ids: ["stop"] }] };
};
const acrossAt = x => [{ line: [[x, -4, 0], [x, 4, 0]], id: 1, zebra: true }];

test("an arrow lies before the stop line and behind a crossing that lies before it, and is left out where there is no room", () => {
  const long = buildScene({ map: crossedApproach(60) }, { crossings: acrossAt(-8) });
  assert.equal(long.stopLines.length, 1);
  assert.equal(long.laneArrows.length, 1);
  // The bars cover x = -10 to -6; the 5 m arrow ends 5 m short of them.
  assert.ok(Math.abs(long.laneArrows[0].tail[0] + 5 + 5 + 10) < 1.5, `${long.laneArrows[0].tail}`);
  assert.equal(buildScene({ map: crossedApproach(16) }, { crossings: acrossAt(-8) }).laneArrows.length, 0);
});

test("the mapped arrows of Britain keep off a crossing too", () => {
  const map = { ...crossedApproach(60, { origin: { lat: 51.5, lon: -0.12, elevation_m: 0 } }), import_metadata: { driving_side: "left" } }, marks = { turn_lanes: [{ id: 40, tags: { "turn:lanes": "through" } }] };
  const built = buildScene({ map }, { crossings: acrossAt(-15), marks });
  assert.equal(built.laneArrows.length, 1);
  assert.ok(built.laneArrows[0].tail[0] + 4 <= -17, `${built.laneArrows[0].tail}`);
  assert.equal(arrowTail([[0, 0, 0], [12, 0, 0]], 12, { length: 4, setback: 15, least: 2 }, crossingAreas(acrossAt(7).map(z => ({ line: z.line, bars: [[[5, -1, 0], [9, -1, 0], [9, 1, 0], [5, 1, 0]]] })))), null);
});

test("road paint is cut where a crossing is painted", () => {
  const zebra = { line: [[0, -4, 0], [0, 4, 0]], bars: [[[-2, -1, 0], [2, -1, 0], [2, -0.6, 0], [-2, -0.6, 0]]] };
  const quad = { color: "yellow", points: [[-10, -0.05], [10, -0.05], [10, 0.05], [-10, 0.05]] }, aside = { color: "white", points: [[-10, 8], [10, 8], [10, 8.1], [-10, 8.1]] };
  const cut = clipPaint([quad, aside], crossingAreas([zebra]));
  assert.equal(cut.length, 3);
  assert.equal(cut[2], aside);
  assert.ok(cut.slice(0, 2).every(piece => piece.color === "yellow" && piece.points.every(p => Math.abs(p[0]) >= 2)), JSON.stringify(cut));
});

test("a line is cut at a painted crossing, and only across it: nothing beyond the ends of its bars", () => {
  const crossed = crossingAreas([{ line: [[-30, -4, 0], [-30, 1.4, 0]], bars: [[[-32, -1, 0], [-28, -1, 0], [-28, -0.6, 0], [-32, -0.6, 0]]] }]);
  const pieces = offCrossings([[-60, 0, 0], [0, 0, 0]], crossed);
  assert.equal(pieces.length, 2);
  assert.ok(pieces[0].at(-1)[0] < -32 && pieces[1][0][0] > -28);
  assert.equal(offCrossings([[-60, 2.6, 0], [0, 2.6, 0]], crossed).length, 1);
});

test("a mapped crossing that ends short of the kerb is painted to it, and no farther", () => {
  const map = { coordinate_frame: TAIPEI, lanes: [0, 3.25, 6.5].map(y => lane("r", "forward", "a", "b", [[-50, y], [50, y]])), movements: [] };
  const [zebra] = buildScene({ map }, { crossings: [{ line: [[0, 0.4, 0], [0, 6, 0]], id: 3, zebra: true }] }).zebras;
  assert.ok(Math.abs(zebra.width - 9.75) < 0.3, `${zebra.width}`);
});

test("cutting a line at a crossing leaves no stubs", () => {
  const crossed = crossingAreas([{ line: [[0, -4, 0], [0, 4, 0]], bars: [[[-2, -1, 0], [2, -1, 0], [2, -0.6, 0], [-2, -0.6, 0]]] }]);
  assert.equal(offCrossings([[-20, 0, 0], [2.8, 0, 0]], crossed).length, 1);
});

test("two crossings that meet end to end are not lengthened into one another", () => {
  const map = { coordinate_frame: TAIPEI, lanes: [0, 3.25, 6.5].map(y => lane("r", "forward", "a", "b", [[-50, y], [50, y]])), movements: [] };
  const zebras = buildScene({ map }, { crossings: [{ line: [[0, -1.6, 0], [0, 3, 0]], id: 4, zebra: true }, { line: [[0.2, 3, 0], [0.2, 8, 0]], id: 5, zebra: true }] }).zebras;
  const spans = zebras.map(zebra => zebra.bars.flat().map(p => p[1])).map(ys => [Math.min(...ys), Math.max(...ys)]).sort((a, b) => a[0] - b[0]);
  assert.ok(spans.length === 2 && spans[0][1] <= spans[1][0] + 0.05, JSON.stringify(spans));
});

test("the lengthened part of a crossing is painted only on the drawn road, not under a lane's trimmed end", () => {
  const map = { coordinate_frame: TAIPEI, lanes: [lane("r", "forward", "a", "b", [[-50, 0], [50, 0]]), lane("s", "forward", "c", "d", [[-50, 3.25], [-4, 3.25]])], movements: [] };
  // The second lane ends 4 m short of the crossing: nothing is drawn where its course would go on, so the lengthening stays off it.
  const [zebra] = buildScene({ map }, { crossings: [{ line: [[0, -1.6, 0], [0, 1.6, 0]], id: 6, zebra: true }] }).zebras;
  assert.ok(zebra.bars.every(bar => Math.abs((bar[0][1] + bar[2][1]) / 2) <= 1.9), JSON.stringify(zebra.bars.map(bar => (bar[0][1] + bar[2][1]) / 2)));
});

test("a lane line cut at a crossing leaves no speck beyond it", () => {
  const lanes = [lane("in", "forward", 1, 2, [[-60, 0], [0, 0]])], geometries = geometriesOf({ lanes });
  assert.equal(outsideBlanks(lanes[0].centerline_m, [lanes[0].id], new Map([[lanes[0].id, [[20, 59.6]]]]), geometries).length, 1);
});

test("a rebuild of the same map and streets reuses the carriageway laid for them", () => {
  const map = { coordinate_frame: TAIPEI, lanes: [lane("r", "forward", "a", "b", [[-50, 0], [50, 0]])], movements: [] };
  const streets = { streets: [{ id: 1, nodes: [1, 2], line: [[-80, 0], [80, 0]], tags: { highway: "residential" } }] };
  const [first, again] = [1, 2].map(() => buildScene({ map }, { streets }).carriageway);
  assert.equal(again.roads, first.roads);
  assert.notEqual(buildScene({ map: { ...map } }, { streets }).carriageway.roads, first.roads);
});

test("a crossing bent round a corner is shared out between the arms it goes over, and each arm's zebra runs with its own road", () => {
  // Arms west and north of a junction at the origin; the walking path goes over both, round the corner.
  const lanes = [lane("w", "forward", 1, 2, [[-40, 0], [-6, 0]]), lane("n", "forward", 2, 3, [[0, 6], [0, 40]])];
  const line = [[-6, -3, 0], [-6, 6, 0], [3, 6, 0]], arms = [{ at: [-6, 0], yaw: 0 }, { at: [0, 6], yaw: Math.PI / 2 }];
  const pieces = armPieces(line, arms);
  assert.equal(pieces.length, 2);
  const plans = pieces.map(piece => zebraPlan(piece.line, lanes, geometriesOf({ lanes }), undefined, [], piece.yaw));
  assert.deepEqual(plans.map(plan => plan.map(zebra => zebra.laneIds)), [[[lanes[0].id]], [[lanes[1].id]]]);
  // One arm only: a lane run on through the junction across the line is not that arm's road.
  assert.deepEqual(zebraPlan([[-2, -3, 0], [-2, 3, 0]], lanes, geometriesOf({ lanes }), undefined, [], Math.PI / 2), []);
});

test("no two zebras share paint: a later bar is shortened, to no less than 2 m, and a zebra with hardly any left goes", () => {
  const bars = (x, ys) => ({ bars: ys.map(y => [[x - 2, y], [x + 2, y], [x + 2, y + 0.4], [x - 2, y + 0.4]]) });
  const lengths = zebra => zebra.bars.map(bar => Math.round((bar[1][0] - bar[0][0]) * 5) / 5);
  const kept = separateZebras([bars(0, [0, 1, 2, 3, 4]), bars(3, [4, 5, 6]), bars(1, [0, 1])]);
  assert.deepEqual(kept.map(lengths), [[4, 4, 4, 4, 4], [3, 4, 4]]);
});

test("Hsinchu: the path round the 大同橋 corner goes over four arms, the straight one over the bridge, and no bars overlap", () => {
  const bytes = readFileSync(new URL("../../fixtures/hsinchu-station-800x600.json", import.meta.url));
  const { map } = planSiteScenario(bytes, selectSite("24.8017991,120.9708961", 150).area, {});
  const data = buildScenery(JSON.parse(bytes), originOf({ map }));
  const arms = id => data.crossings.find(c => c.id === id).arms;
  assert.equal(arms(935726633).length, 4);
  assert.deepEqual(arms(676355702).map(arm => arm.bridge), [true]);
  const { zebras } = buildScene({ map }, { crossings: data.crossings, streets: data.road_data });
  const node = data.crossings.find(c => c.id === 676355702).line[0];
  const corner = zebras.filter(zebra => Math.hypot(zebra.line[0][0] - node[0], zebra.line[0][1] - node[1]) < 12);
  const bridge = corner.filter(zebra => zebra.mapped === data.crossings.find(c => c.id === 676355702).line);
  assert.equal(bridge.length, 1);
  assert.ok(Math.abs(Math.sin(bridge[0].yaw - arms(676355702)[0].yaw)) < 0.35, "bars run along the bridge, not along the road across the junction");
  assert.equal(corner.length, 4, "one zebra for each of the four arms with room: the service road beside 大同路 has none");
  assert.equal(separateZebras(corner).every((zebra, i) => zebra === corner[i]), true);
});

test("a left-turn waiting box: broken lines 50 cm on and off along both sides, and the stop line at its front", () => {
  const map = { lanes: [{ id: "l", width_m: 3 }], movements: [{ id: "m", incoming_lane_id: "l", path_m: [[0, 0, 0], [20, 0, 0]] }] };
  const [{ dashes, stop }] = leftWaitMarks(map, [{ movement_id: "m", from_s_m: 2, line_s_m: 12 }]);
  assert.equal(dashes.length, 20);
  assert.deepEqual(dashes[0].map(p => p[0]), [2, 2.25, 2.5]);
  assert.deepEqual(dashes[1][0].slice(0, 2), [3, -1.25]);
  assert.ok(Math.abs(stop[0][0] - 12.175) < 1e-9 && Math.abs(stop[1][1] - 1.3) < 1e-9);
});
