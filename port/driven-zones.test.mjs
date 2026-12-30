// Where the driven car may change lane (port/driven-zones.mjs): a made-up two-lane road, then the same road tagged or unmarked.
import assert from "node:assert/strict";
import test from "node:test";

import { drivenZones } from "./driven-zones.mjs";

// Two 200 m lanes of one road side by side, going east; a stop line at the end of both (Taiwan: solid for the last 30 m).
const road = (extra = {}) => {
  const lane = (index, y) => ({ id: `l${index}`, source_way_id: 7, source_segment_id: "7:0", source_direction: "forward",
    source_lane_index: index, source_lane_count: 2, source_highway: "primary", allowed_types: ["car"], width_m: 3.5, successors: [],
    centerline_m: [[0, y, 0], [200, y, 0]] });
  return { lanes: [lane(0, 1.75), lane(1, -1.75)], movements: [], stop_lines: [0, 1].map(index => ({ id: `s${index}`, lane_id: `l${index}`,
    line_m: [[200, 1.75 - 3.5 * index - 1.75, 0], [200, 1.75 - 3.5 * index + 1.75, 0]] })), coordinate_frame: { origin: { lat: 25, lon: 121.5 } }, ...extra };
};

test("both ways across a broken line, up to the solid stretch before the stop line", () => {
  const zones = drivenZones(road(), new Map());
  assert.deepEqual(zones.map(zone => [zone.source_lane_id, zone.target_lane_id]).sort(), [["l0", "l1"], ["l1", "l0"]]);
  for (const zone of zones) {
    assert.deepEqual(zone.source_s_m, zone.target_s_m);
    assert.ok(zone.source_s_m[0] >= 5 && zone.source_s_m[1] <= 170 + 1e-6, `${zone.source_s_m}`);
    assert.ok(zone.source_s_m[1] > 160);
    assert.deepEqual(zone.allowed_types, ["car"]);
  }
});

test("none on a road whose change tags the map carries, nor where no line is drawn", () => {
  assert.deepEqual(drivenZones(road(), new Map([[7, { change: "no" }]])), []);
  assert.deepEqual(drivenZones(road(), new Map([[7, { "change:lanes": "yes|yes" }]])), []);
  assert.deepEqual(drivenZones(road(), new Map([[7, { lane_markings: "no" }]])), []);
});

test("none for a lane a car may not use, and none across a solid line", () => {
  const bus = road();
  bus.lanes[1].allowed_types = ["bus"];
  assert.deepEqual(drivenZones(bus, new Map()), []);
  const solid = road();
  solid.lanes[1].left_marking = "lane_double_solid";
  solid.lanes[0].left_marking = "lane_double_solid";
  assert.deepEqual(drivenZones(solid, new Map()), []);
});
