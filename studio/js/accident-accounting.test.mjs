import assert from "node:assert/strict";
import test from "node:test";

import { createAccidentLog, hotspotGeometry, hotspots, HOTSPOT_NOTE } from "./accident-accounting.js";

const car = (id, extra = {}) => ({ id, type: "car", lane_id: "a", yaw_rad: 0, velocity_mps: [8, 0, 0], ...extra });
const frame = (tick, agents, events = []) => ({ observation: { tick, agents }, events });

test("numbers before the first accident stay apart from those with it; a later hit on a wreck is not a second sign", () => {
  const log = createAccidentLog({ stepS: 1 });
  log.observe(frame(1, [car("1"), car("2"), car("3")], ["1", "2", "3"].map(id => ({ type: "spawn", agent_id: id }))));
  log.observe(frame(11, [car("2"), car("3")], [{ type: "despawn", agent_id: "1", reason: "route_completed" }]));
  const wreck = id => car(id, { velocity_mps: [0, 0, 0], physics_state: "settled", blocked_lane_ids: ["a"] });
  log.observe(frame(21, [wreck("2"), wreck("3")], [{ type: "contact", agent_ids: ["2", "3"], normal_xy: [1, 0] }]));
  log.observe(frame(31, [wreck("2"), wreck("3"), car("4", { velocity_mps: [0, 0, 0] })]));
  log.observe(frame(41, [wreck("2"), wreck("3")], [{ type: "contact", agent_ids: ["4", "3"] }]));
  log.observe(frame(51, [], [{ type: "despawn", agent_id: "2", reason: "removed_by_recovery" }]));
  const row = log.result();
  assert.equal(row.first_accident_s, 21);
  assert.deepEqual([row.before_first_accident.seconds, row.before_first_accident.served, row.with_accidents.served], [11, 1, 1]);
  assert.deepEqual([row.with_accidents.blocked_lane_s, row.before_first_accident.blocked_lane_s, row.removed_by_recovery], [30, 0, 1]);
  assert.deepEqual(row.encounters.map(item => [item.type, item.secondary]), [["rear_end", false], ["rear_end", true]]);
  const spots = hotspots([row, row], undefined);
  assert.deepEqual([spots[0].spots, spots[0].count, spots[0].vehicles_through, spots[0].per_1000], [["a"], 2, 8, 250]);
  assert(spots[0].per_1000_95[0] < 250 && spots[0].per_1000_95[1] > 250);
});

test("a wreck inside a junction blocks the path it was on", () => {
  const log = createAccidentLog({ stepS: 1 });
  log.observe(frame(1, [car("1", { lane_id: undefined, movement_id: "turn" })]));
  log.observe(frame(11, [car("1", { lane_id: undefined, velocity_mps: [0, 0, 0], physics_state: "settled", blocked_lane_ids: [] })]));
  const row = log.result().with_accidents;
  assert.deepEqual([row.blocked_lane_s, row.blocked_time_share > 0], [10, true]);
});

test("a scripted walker moved by the physics side is no accident until hit", () => {
  const log = createAccidentLog({ stepS: 1 }), walker = { id: "person", type: "pedestrian", lane_id: "a", velocity_mps: [0, 1, 0], physics_state: "moving" };
  log.observe(frame(1, [car("1"), walker]));
  log.observe(frame(2, [car("1", { physics_state: "moving" }), walker], [{ type: "contact", agent_ids: ["person", "1"] }]));
  const run = log.result();
  assert.deepEqual([run.first_accident_s, run.before_first_accident.seconds, run.encounters[0].secondary], [2, 1, false]);
  assert.deepEqual(hotspots([run], undefined, { least: 1 }).map(row => [row.type, row.count]), [["person", 1]]);
});

test("a hotspot's place is held against the country's figures, and nothing unusual is said so", () => {
  const lane = (id, width) => ({ id, width_m: width, centerline_m: [[0, 0, 0], [20, 0, 0]] });
  const map = { import_metadata: { area: { origin: { lat: 25, lon: 121.3 } } }, lanes: [lane("narrow", 2.6), lane("wide", 3.2)], movements: [] };
  assert.match(hotspotGeometry(map, ["narrow"]).findings[0], /2\.60 m 小於 3 m/);
  assert.match(hotspotGeometry(map, ["wide"]).findings[0], /No design threshold exceeded/);
  assert.match(HOTSPOT_NOTE, /cannot establish real crash risk/);
});
