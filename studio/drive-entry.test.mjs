// Which ways in the drive offers: the core's own rule (native/core/world/scenario.cpp, "Controlled corridor entrance shorter than
// vehicle"): at a place with signal groups the first segment of the route, the whole entry lane measured in three dimensions, is
// not shorter than the car.
import assert from "node:assert/strict";
import test from "node:test";

import { crossingPair, describeEnds, enterable, streetEntries } from "./drive-entry.mjs";

const lane = (...centerline_m) => ({ centerline_m });
const lights = { signal_groups: [{}] };

test("at a place with lights an entry lane must hold the car, by the core's length", () => {
  assert.equal(enterable(lights, lane([0, 0, 0], [4.63, 0, 0])), true, "the car's own length is enough");
  assert.equal(enterable(lights, lane([0, 0, 0], [4.62, 0, 0])), false);
  assert.equal(enterable(lights, lane([0, 0, 0], [5.2, 0, 0])), true, "no margin beyond what the core asks");
  assert.equal(enterable(lights, lane([0, 0, 0], [4.5, 0, 1.2])), true, "a slope counts, as in the core");
  assert.equal(enterable(lights, lane([0, 0], [3, 0], [3, 2])), true, "along the line, not end to end");
  assert.equal(enterable({ signal_groups: [] }, lane([0, 0, 0], [1, 0, 0])), true, "without lights the core asks nothing");
  assert.equal(enterable({}, lane([0, 0, 0], [1, 0, 0])), true);
});

// A cross of four short roads; each approach leads to the three other ways out, and back out on its own side.
const road = (id, way, from, to, successors = []) => ({ id, source_way_id: way, centerline_m: [from, to], successors,
  width_m: 3.5, speed_limit_mps: 13.9, allowed_types: ["car"] });
const cross = () => ({ lanes: [
  road("w-in", 1, [-100, -2, 0], [-10, -2, 0], ["w-out", "e-out", "n-out"]), road("w-out", 1, [-10, 2, 0], [-100, 2, 0]),
  road("e-out", 2, [10, -2, 0], [100, -2, 0]), road("n-out", 3, [2, 10, 0], [2, 60, 0]),
], movements: [], stop_lines: [], signal_groups: [], lane_change_zones: [] });

// Routes along successors; these cases are about what is said, not about routing.
const routes = map => ({ findRoute(from, to, _type, { excludedLanes } = {}) {
  const queue = [[from]];
  while (queue.length) {
    const path = queue.shift();
    if (path.at(-1) === to) return path;
    for (const next of map.lanes.find(lane => lane.id === path.at(-1)).successors) {
      if (!path.includes(next) && !excludedLanes?.has(next)) queue.push([...path, next]);
    }
  }
  return null;
} });

test("an unnamed road is named by where it lies and which way it goes", () => {
  const rows = describeEnds(cross(), new Map([["2", "中正路"]]), { entries: ["w-in"], exits: ["w-out", "e-out", "n-out"] }, [], routes(cross()));
  const label = id => [...rows.entries, ...rows.exits].find(row => row.id === id).label;
  assert.equal(label("w-in"), "西側無名道路，往東");
  assert.equal(label("w-out"), "西側無名道路，往西");
  assert.equal(label("n-out"), "北側無名道路，往北");
  assert.equal(label("e-out"), "中正路（往東側離開）");
});

test("each row says on which side of the place it is, and each pair whether a lane change is possible on the way", () => {
  const zones = [{ id: "z", source_lane_id: "w-in", target_lane_id: "w-in-2" }];
  const map = cross();
  map.lanes.push(road("w-in-2", 1, [-100, -5, 0], [-10, -5, 0], ["e-out"]));
  const rows = describeEnds(map, new Map(), { entries: ["w-in"], exits: ["w-out", "e-out", "n-out"] }, zones, routes(map));
  assert.equal(rows.entries[0].side, rows.exits.find(row => row.id === "w-out").side);
  assert.notEqual(rows.entries[0].side, rows.exits.find(row => row.id === "e-out").side);
  // Only the way out that the other lane reaches too.
  assert.deepEqual(rows.changes, { "w-in": ["e-out"] });
});

test("the default way crosses the place: past the middle and to the far side, not the longest way round", () => {
  const map = cross();
  map.lanes.push(road("s-out", 4, [-60, -10, 0], [-60, -400, 0]));
  map.lanes[0].successors.push("s-out");
  assert.deepEqual(crossingPair(map, ["w-in"], { "w-in": ["w-out", "e-out", "n-out", "s-out"] }, routes(map)), { entry: "w-in", exit: "e-out" });
  assert.deepEqual(crossingPair(map, ["w-in"], { "w-in": ["w-out"] }, routes(map)), { entry: "w-in", exit: "w-out" });
});

test("a drive does not begin in a parking aisle or a driveway, unless there is no street to begin on", () => {
  const lanes = new Map([["a", { source_way_id: 1 }], ["b", { source_way_id: 2 }], ["c", { source_way_id: 3 }], ["d", { source_way_id: 4 }]]);
  const tags = new Map([[1, { highway: "residential" }], [2, { highway: "service", service: "parking_aisle" }], [3, { highway: "service", service: "driveway" }], [4, { highway: "service", service: "alley" }]]);
  assert.deepEqual(streetEntries(["a", "b", "c", "d"], lanes, tags), ["a", "d"]);
  assert.deepEqual(streetEntries(["b", "c"], lanes, tags), ["b", "c"]);
});
