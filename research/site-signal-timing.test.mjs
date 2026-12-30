import assert from "node:assert/strict";
import test from "node:test";

import { publishedJunction } from "./site-signal-published.mjs";
import { planJunction, signalStages } from "./site-signal-timing.mjs";

const lane = (id, from, to, extra) => ({ id, centerline_m: [from, to], source_segment_id: id, width_m: 3.25, source_speed_mps: 50 / 3.6, ...extra });
const move = (id, a, b, path, others) => ({ id, incoming_lane_id: a, outgoing_lane_id: b, path_m: path, conflict_movement_ids: others });
// A crossroads with a 24 m box: eastbound and westbound opposite, northbound alone; eastbound also turns left.
function crossroads(side = "right") {
  const lanes = [lane("e", [-50, -2, 0], [-12, -2, 0]), lane("ex", [12, -2, 0], [50, -2, 0]), lane("w", [50, 2, 0], [12, 2, 0]),
    lane("wx", [-12, 2, 0], [-50, 2, 0]), lane("n", [2, -50, 0], [2, -12, 0]), lane("nx", [2, 12, 0], [2, 50, 0]), lane("lx", [2, 12, 0], [2, 50, 0])];
  const movements = [move("e>", "e", "ex", [[-12, -2, 0], [12, -2, 0]], ["el", "w>", "n>"]),
    move("el", "e", "lx", [[-12, -2, 0], [0, -2, 0], [2, 12, 0]], ["e>", "w>", "n>"]),
    move("w>", "w", "wx", [[12, 2, 0], [-12, 2, 0]], ["e>", "el", "n>"]),
    move("n>", "n", "nx", [[2, -12, 0], [2, 12, 0]], ["e>", "el", "w>"])];
  const group = (id, ids) => ({ id, source_node_id: 1, movement_ids: ids });
  return { lanes, movements, signal_groups: [group("E", ["e>", "el"]), group("W", ["w>"]), group("N", ["n>"])],
    import_metadata: { driving_side: side, area: { origin: { lat: 25, lon: 121.5 } } } };
}

test("opposing approaches share a stage, the turn across gives way and the throughs no longer exclude each other", () => {
  const { stages, map } = signalStages(crossroads());
  assert.deepEqual(stages.get(1).map(stage => stage.map(group => group.id)), [["E", "W"], ["N"]]);
  const movement = id => map.movements.find(row => row.id === id);
  assert.deepEqual(movement("e>").conflict_movement_ids, ["el", "n>"]);
  assert.deepEqual(movement("el").conflict_movement_ids, ["e>", "w>", "n>"]);
  assert.deepEqual(map.yield_rules.map(rule => [rule.movement_id, rule.priority_movement_ids]), [["el", ["w>"]]]);
});

test("all-red from width and speed by country, greens by demand over a minimum", () => {
  const map = crossroads(), { stages } = signalStages(map);
  const plan = (country, flows, walkBeside = false) => planJunction(map, { stages: stages.get(1), country, flows: new Map(flows),
    redYellowS: country === "GB" ? 2 : 0, yellowS: () => 3, walkBeside });
  // TW: (24 m + 6 m) / (50 km/h) = 2.16 s, rounded up
  const tw = plan("TW", [["e>", 900], ["w>", 300], ["n>", 300]]);
  assert.deepEqual(tw.change.map(row => row.allRed), [3, 3]);
  assert.ok(tw.greens[0] > tw.greens[1] * 2);
  // GB: the collision points are within 9 m of each other in distance, so 5 s between greens, of which amber and red-amber
  assert.deepEqual(plan("GB", [["e>", 300]]).change.map(row => row.yellow + row.allRed + 2), [5, 5]);
  assert.equal(plan("US", []).greens[0], 7);
  // walking 1.0 m/s across the 3.25 m road after a 7 s walk
  assert.equal(plan("TW", [], true).greens[0], 10.25);
  assert.equal(plan("TW", [["e>", 3000], ["n>", 3000]]).over_capacity, true);
});

test("a city's published plan replaces the computed one at its junction, a direction in two phases staying green", () => {
  const map = crossroads(); // centred on the origin
  map.import_metadata.area.origin = { lat: 25.05795, lon: 121.533134 };
  const plan = publishedJunction(map, map.signal_groups, 11);
  assert.equal(plan.cycle_s, 150);
  const green = id => plan.phases.filter(row => row.group.id === id).map(row => [row.start_s, row.end_s])[0];
  // E travels east: the first phase; W the second; N the third
  assert.deepEqual([green("E"), green("W"), green("N")], [[0, 40], [45, 81], [88, 132]]);
  assert.equal(publishedJunction(map, map.signal_groups, 3), null);
  const elsewhere = crossroads();
  elsewhere.import_metadata.area.origin = { lat: 25, lon: 121.5 };
  assert.equal(publishedJunction(elsewhere, elsewhere.signal_groups, 11), null);
});

test("a heavy left with its own lane turns on an arrow after the through stage, and Taiwan names the pair", () => {
  const map = crossroads(); // the left moves to a lane of its own beside e
  map.lanes.push(lane("e2", [-50, -1, 0], [-12, -1, 0]));
  map.movements[1].incoming_lane_id = "e2";
  map.signal_groups[0].stop_line_ids = ["stop:e", "stop:e2"];
  const flows = new Map([["el", 200], ["w>", 400]]);
  const { stages, map: out } = signalStages(map, { flows });
  assert.deepEqual(stages.get(1).map(stage => stage.map(group => group.id)), [["E", "W"], ["E:left"], ["N"]]);
  assert.deepEqual(out.signal_groups.map(group => [group.id, group.movement_ids, group.stop_line_ids]),
    [["E", ["e>"], ["stop:e"]], ["E:left", ["el"], ["stop:e2"]], ["W", ["w>"], undefined], ["N", ["n>"], undefined]]);
  assert.equal(out.yield_rules, undefined);
  assert.deepEqual(out.import_metadata.left_wait, [{ through_stage: "E", left_stage: "E:left", incoming_lane_ids: ["e2"] }]);
  assert.equal(signalStages(map, { flows: new Map([["el", 100], ["w>", 400]]) }).stages.get(1).length, 2);
});
