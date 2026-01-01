import assert from "node:assert/strict";
import test from "node:test";
import { sceneMatches } from "./scenario-library.js";
import { eventMarkerGroups } from "./timeline-markers.js";

test("the scenario library filters text and retains a sandbox within its topic", () => {
  const scene = { id: "crash", label: "追撞與事故閃避", description: "事故清場對照", group: "碰撞與損壞", sandbox: {} };
  assert(sceneMatches(scene, "事故 CRASH", "碰撞與損壞"));
  assert(sceneMatches(scene, "清場", "sandbox"));
  assert(!sceneMatches(scene, "清場", "道路與號誌"));
  assert(!sceneMatches(scene, "天候", ""));
  assert(sceneMatches(scene, "追撞", "incident"));
  assert(sceneMatches({ group: "道路事件" }, "", "incident"));
  assert(!sceneMatches({ group: "道路與號誌" }, "", "incident"));
});

test("timeline marker clusters keep impact and clearance independently reachable", () => {
  const event = (type, time) => ({ time, raw: { type } });
  const events = [event("vehicle_disabled", 3), event("contact", 2), event("vehicle_cleared", 4),
    event("spawn", 1), event("contact", -1), event("lane_closed", 1_001)];
  const groups = eventMarkerGroups(events, 0, 1_000);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].event.raw.type, "contact");
  assert.equal(groups[0].band, 0);
  assert.equal(groups[1].event.raw.type, "vehicle_cleared");
  assert.equal(groups[1].count, 2);
});

test("timeline recognizes recorded signal faults, road incidents, and sandbox clearance", () => {
  const types = ["signal_fault_started", "signal_fault_cleared", "road_incident_applied", "road_incident_cleared", "wreck_cleared"];
  const events = types.map((type, index) => ({ time: 10 * index, raw: { type } }));
  assert.deepEqual(eventMarkerGroups(events, 0, 50).map(row => row.event.raw.type), types);
});
