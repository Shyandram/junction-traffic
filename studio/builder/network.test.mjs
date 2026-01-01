import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { validateMap } from "../../research/road-map.mjs";
import { distance2, minRadius } from "./geometry.mjs";
import { buildNetwork } from "./network.mjs";
import { validateScenario } from "./scenario.mjs";

const load = change => {
  const scenario = JSON.parse(readFileSync(new URL("./fixtures/crossing.scenario.json", import.meta.url), "utf8"));
  change?.(scenario);
  const result = validateScenario(scenario);
  assert.ok(result.ok, JSON.stringify(result.issues));
  return result.scenario;
};
const mapOf = network => ({ topology_version: "connected-3d-v1", lanes: network.lanes, movements: network.movements, stop_lines: [], signal_groups: [] });

test("crossing: 8 lanes, 12 movements, all end points on lane ends, validateMap passes", () => {
  const network = buildNetwork(load());
  assert.equal(network.lanes.length, 8);
  assert.equal(network.movements.length, 12);
  const byId = new Map(network.lanes.map(lane => [lane.id, lane]));
  for (const movement of network.movements) {
    const start = byId.get(movement.incoming_lane_id).centerline_m.at(-1);
    const end = byId.get(movement.outgoing_lane_id).centerline_m[0];
    assert.equal(distance2(movement.path_m[0], start), 0, `${movement.id} start`);
    assert.equal(distance2(movement.path_m.at(-1), end), 0, `${movement.id} end`);
    assert.equal(movement.path_m[0][2], start[2]);
  }
  validateMap(mapOf(network));
  assert.deepEqual(network.diagnostics, []);
});

test("right-hand traffic: the westbound-to-east lane sits south of the road line", () => {
  const network = buildNetwork(load());
  const lane = network.lanes.find(row => row.id === "rw:b0"); // road rw runs c -> w; backward is w -> c, i.e. eastbound
  assert.ok(lane.centerline_m[0][0] < lane.centerline_m.at(-1)[0], "travels east");
  assert.ok(Math.abs(lane.centerline_m[0][1] + 1.625) < 1e-9, "1.625 m south of the centre line");
});

test("right turn: arc tangent to both lane centre lines, radius as configured", () => {
  const network = buildNetwork(load());
  const right = network.movements.find(m => m._meta.turn === "right" && m.incoming_lane_id === "rw:b0");
  assert.equal(right.outgoing_lane_id, "rs:f0");
  assert.equal(right._meta.kind, "arc");
  const { radius, centre, tangent } = right._meta.arc;
  assert.equal(radius, 10);
  // lane centre lines: y = -1.625 (incoming) and x = -1.625 (outgoing)
  const [arcStart] = right.path_m.filter(p => Math.abs(distance2(p, centre) - radius) < 1e-9);
  assert.ok(Math.abs(arcStart[1] + 1.625) < 1e-3, "arc starts on the incoming line");
  const onArc = right.path_m.filter(p => Math.abs(distance2(p, centre) - radius) < 1e-9);
  assert.ok(onArc.length >= 8);
  assert.ok(Math.abs(onArc.at(-1)[0] + 1.625) < 1e-3, "arc ends on the outgoing line");
  assert.ok(Math.abs(tangent - 10) < 1e-9);
  assert.ok(Math.abs(minRadius(right.path_m) - radius) < 0.1);
  // tangency: the radius at each end of the arc is perpendicular to the lane line (< 1 mm over the radius)
  assert.ok(Math.abs(arcStart[0] - centre[0]) < 1e-3, "arc start is directly above the centre, so its tangent is along the incoming line");
  assert.ok(Math.abs(onArc.at(-1)[1] - centre[1]) < 1e-3, "arc end is level with the centre, so its tangent is along the outgoing line");
});

test("left turns and through movements", () => {
  const network = buildNetwork(load());
  const left = network.movements.find(m => m._meta.turn === "left" && m.incoming_lane_id === "rw:b0");
  assert.equal(left.outgoing_lane_id, "rn:f0");
  assert.equal(left._meta.kind, "arc");
  const through = network.movements.find(m => m._meta.turn === "through" && m.incoming_lane_id === "rw:b0");
  assert.equal(through.path_m.length, 2);
  assert.equal(through._meta.kind, "straight");
});

test("a larger radius pushes the lane ends back instead of failing", () => {
  const small = buildNetwork(load());
  const large = buildNetwork(load(s => { s.junctions[0].corner_radius_m = 20; }));
  assert.ok(large.setbacks.get("rw:from") > small.setbacks.get("rw:from") + 9);
  assert.ok(large.movements.every(m => m._meta.kind !== "fallback"));
  validateMap(mapOf(large));
});

test("per-corner radius overrides the junction default", () => {
  const network = buildNetwork(load(s => { s.junctions[0].corner_radii = { "rw|rs": 6 }; }));
  const right = network.movements.find(m => m.incoming_lane_id === "rw:b0" && m.outgoing_lane_id === "rs:f0");
  assert.equal(right._meta.radius, 6);
  const other = network.movements.find(m => m.incoming_lane_id === "rs:b0" && m.outgoing_lane_id === "re:f0");
  assert.equal(other._meta.radius, 10);
});

test("an arc that cannot fit falls back to a straight line and says so", () => {
  // radius 100 m needs a ~100 m setback; a corner may use at most 40 % of a 120 m road, so the arcs are refused
  const network = buildNetwork(load(s => { s.junctions[0].corner_radius_m = 100; }));
  const fallbacks = network.movements.filter(m => m._meta.kind === "fallback");
  assert.equal(fallbacks.length, 8, "all four left and four right turns");
  for (const movement of fallbacks) assert.equal(movement.path_m.length, 2);
  assert.ok(network.movements.filter(m => m._meta.turn === "through").every(m => m._meta.kind === "straight"));
  const diagnostic = network.diagnostics.find(row => row.code === "corner_fallback_straight");
  assert.ok(diagnostic && diagnostic.flag === "red");
});

test("a road too short for its junction setback is blocked", () => {
  const network = buildNetwork(load(s => { s.nodes[1].y = 6; }));
  assert.ok(network.diagnostics.some(row => row.code === "road_too_short" && row.level === "block"));
});

test("multi-lane roads: dual left turns map lane by lane and turns can be restricted", () => {
  const network = buildNetwork(load(s => {
    for (const road of s.roads.slice(0, 2)) road.lanes = { forward: 2, backward: 2 };
    s.roads[1].turns = { backward: [["left"], ["through", "right"]] };
  }));
  // road rs runs c -> s; backward lanes enter the junction from the south
  const fromSouth = network.movements.filter(m => m.incoming_lane_id.startsWith("rs:b"));
  assert.deepEqual(fromSouth.map(m => `${m.incoming_lane_id}>${m.outgoing_lane_id}`).sort(), ["rs:b0>rw:f0", "rs:b1>re:f0", "rs:b1>rn:f1"].sort());
  assert.ok(fromSouth.some(m => m.incoming_lane_id === "rs:b0" && m._meta.turn === "left"));
  assert.ok(fromSouth.every(m => m.incoming_lane_id !== "rs:b0" || m._meta.turn === "left"), "lane 0 only turns left");
  assert.ok(fromSouth.some(m => m.incoming_lane_id === "rs:b1" && m._meta.turn === "right"));
  validateMap(mapOf(network));
});

test("compiling twice gives identical output", () => {
  const a = buildNetwork(load()), b = buildNetwork(load());
  assert.equal(JSON.stringify(a.lanes), JSON.stringify(b.lanes));
  assert.equal(JSON.stringify(a.movements), JSON.stringify(b.movements));
});
