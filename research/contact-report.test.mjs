import assert from "node:assert/strict";
import test from "node:test";

import { contactReport, format } from "./contact-report.mjs";

const movement = (from, to, conflicts) => ({ id: `join:${from}>${to}`, conflict_movement_ids: conflicts });
// a movement that crosses nothing has no conflict_movement_ids in an imported map
const map = { movements: [movement("a", "b"), movement("c", "d", ["join:a>b"])] };
const arrivals = [{ id: "one", route_lane_ids: ["a", "b"] }, { id: "two", route_lane_ids: ["c", "d"] }, { id: "three", route_lane_ids: ["a"] }];
const agent = (id, wait) => ({ id, type: "car", lane_id: "a", s_m: 1, position_m: [0, 0, 0], yaw_rad: 0, velocity_mps: [3, 4, 0], wait_reason: wait });
const contact = (tick, ids) => ({ type: "contact", tick, agent_ids: ids, position_m: [1, 2, 0], kind: "side", closing_speed_mps: 0.5 });
const frame = (tick, events = []) => ({ observation: { tick, agents: [agent("one", tick < 3 ? null : "path_conflict"), agent("two"), agent("three")] }, events });

test("a pair is reported once, with its states, reasons and declared conflicts; a later party is secondary", () => {
  const frames = [frame(1), frame(2), frame(3), frame(4, [contact(4, ["one", "two"])]), frame(5, [contact(5, ["one", "two"]), contact(5, ["two", "three"])])];
  const [first, second, ...rest] = contactReport({ map, arrivals }, frames);
  assert.equal(rest.length, 0);
  assert.deepEqual([first.secondary, second.secondary], [false, true]);
  assert.deepEqual(first.declared_conflicts, []);
  assert.deepEqual(contactReport({ map: { movements: [movement("a", "b", ["join:c>d"]), map.movements[1]] }, arrivals }, frames)[0].declared_conflicts, [["join:a>b", "join:c>d"]]);
  assert.deepEqual(first.parties[0].states.map(s => [s.tick, s.wait, s.speed_mps]), [[1, null, 5], [3, "path_conflict", 5], [4, "path_conflict", 5]]);
  assert.match(format([first]), /declared conflicts: none/);
});
