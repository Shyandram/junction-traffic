// The setting ringDropOuterYields (on; rule sheet question 9): where two lanes of a roundabout's ring become one,
// the outer one gives way to the inner one. Approved by the user 2026-12-26.
import assert from "node:assert/strict";
import test from "node:test";
import { selectSite } from "../research/site-selection.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "../research/site-scenario.mjs";

const LAT = 51.75, LON = -1.25, M = 111_195, R = 30;
const at = (id, x, y) => ({ type: "node", id, lat: LAT + y / M, lon: LON + x / M / Math.cos(LAT * Math.PI / 180) });
// A ring of 16 nodes about the middle, two lanes on the first half (from the south round to the north), one on the second; a road
// comes in where the two become one, and one leaves at the south.
function ring(drivingSide) {
  const sense = drivingSide === "left" ? -1 : 1;   // clockwise on the left
  const elements = Array.from({ length: 16 }, (_, i) => { const a = -Math.PI / 2 + sense * i * Math.PI / 8; return at(i + 1, R * Math.cos(a), R * Math.sin(a)); });
  const way = (id, nodes, tags) => ({ type: "way", id, nodes, tags: { oneway: "yes", ...tags } });
  const circle = { highway: "primary", junction: "roundabout" };
  elements.push(at(21, sense * 60, R + 50), at(22, 0, -90),
    way(10, [1, 2, 3, 4, 5, 6, 7, 8, 9], { ...circle, lanes: "2" }), way(11, [9, 10, 11, 12, 13, 14, 15, 16, 1], { ...circle, lanes: "1" }),
    way(12, [21, 9], { highway: "residential" }), way(13, [1, 22], { highway: "residential" }));
  return new TextEncoder().encode(JSON.stringify({ version: 0.6, elements }));
}
const build = (drivingSide, settings = {}) => createApproximateSiteScenario(planSiteScenario(ring(drivingSide), selectSite(`${LAT},${LON}`, 150).area,
  { trafficProfile: "mixed", demand: "quiet", drivingSide, ...settings }), { seed: 1, durationSeconds: 60 });

const fromRing = scenario => {
  const moves = new Map(scenario.map.movements.map(move => [move.id, move])), lanes = new Map(scenario.map.lanes.map(lane => [lane.id, lane]));
  // metres from the ring's middle of the end of the lane a movement comes from (the made map is centred on the selection)
  const radius = id => Math.hypot(...lanes.get(moves.get(id).incoming_lane_id).centerline_m.at(-1).slice(0, 2));
  return (scenario.map.yield_rules ?? []).filter(rule => lanes.get(moves.get(rule.movement_id).incoming_lane_id).source_way_id === 10)
    .map(rule => ({ own: radius(rule.movement_id), other: rule.priority_movement_ids.map(radius) }));
};

for (const side of ["left", "right"]) test(`driving on the ${side}: the outer ring lane gives way to the inner; switched off, there is no give-way`, () => {
  const off = build(side, { ringDropOuterYields: false }), on = build(side);
  assert.deepEqual(fromRing(off), []);
  const rows = fromRing(on);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0].other.length, 1);
  assert.ok(rows[0].own > rows[0].other[0], JSON.stringify(rows));
  assert.deepEqual(on.arrivals, off.arrivals);
  assert.deepEqual(on.manifest, off.manifest);
  assert.deepEqual({ ...on.map, yield_rules: 0 }, { ...off.map, yield_rules: 0 });
});
