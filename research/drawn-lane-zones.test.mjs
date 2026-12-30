// The zones background cars get with laneChangeZones: "drawn-lines" (research/drawn-lane-zones.mjs), on a made-up road; where the
// line allows a change is tested with the driven car's zones (port/driven-zones.test.mjs), which come from the same function.
import assert from "node:assert/strict";
import test from "node:test";

import { backgroundLaneZones, drawnLaneZones } from "./drawn-lane-zones.mjs";
import { drivenZones } from "../port/driven-zones.mjs";

const road = (extra = {}) => {
  const lane = (index, y) => ({ id: `l${index}`, source_way_id: 7, source_segment_id: "7:0", source_direction: "forward",
    source_lane_index: index, source_lane_count: 2, source_highway: "primary", allowed_types: ["car"], width_m: 3.5, successors: [],
    centerline_m: [[0, y, 0], [200, y, 0]] });
  return { lanes: [lane(0, 1.75), lane(1, -1.75)], movements: [], stop_lines: [], coordinate_frame: { origin: { lat: 25, lon: 121.5 } }, ...extra };
};

test("every background zone needs a slower leader and says the line is assumed", () => {
  const zones = backgroundLaneZones(road(), new Map());
  assert.equal(zones.length, 2);
  for (const zone of zones) {
    assert.equal(zone.trigger, "slower-leader"); // one without a trigger would move cars over for no reason
    assert.equal(zone.gap_policy, "relative-braking-v1");
    assert.deepEqual(zone.drawn_line, { rules: "TW", assumed: true });
  }
  assert.deepEqual(zones.map(zone => zone.source_s_m), drawnLaneZones(road(), new Map(), "drawn").map(zone => zone.source_s_m));
});

test("none on lanes a route restriction touches", () => {
  assert.deepEqual(backgroundLaneZones(road({ route_restrictions: [{ lane_groups: [["l1"]] }] }), new Map()), []);
});

test("the driven car keeps its own zones beside the background's", () => {
  const map = road();
  map.lane_change_zones = backgroundLaneZones(map, new Map());
  assert.equal(drivenZones(map, new Map()).length, 2);
});
