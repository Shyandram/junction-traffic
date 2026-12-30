import assert from "node:assert/strict";
import test from "node:test";
import { buildScenery } from "../studio/js/scenery/osm-scenery.js";
import { drawnCarriageway, kerbQueues } from "./site-walk-kerbs.mjs";

// A crosswalk along x from 0 to 10; the carriageway reaches 1.5 m past its start and ends at its far end.
const map = { crosswalks: [{ id: "c", path_m: [[0, 0, 0], [10, 0, 0]] }] };
const road = ([x, y]) => x > -1.5 && x < 10 && Math.abs(y) < 20;

test("a queue stands behind the kerb, however far the drawn road reaches past the path's end", () => {
  const [start, end] = kerbQueues(map, { road, free: p => !road(p) }).crosswalks[0].kerb_room_m;
  assert(start[3] >= 1.5 && start[3] <= 1.6, `start ${start}`);
  assert.deepEqual(start.slice(0, 3), [2.4, 2.4, 2.4]);
  assert(end[3] <= 0.1, `end ${end}`);
});

test("where there is no kerb behind an end they wait at it, in one column", () => {
  const all = () => true;
  assert.deepEqual(kerbQueues(map, { road: all, free: () => false }).crosswalks[0].kerb_room_m, [[0, 0, 0, 0], [0, 0, 0, 0]]);
});

test("Japan's pavements drawn out to their kerb leave the core's input as it was", () => {
  const node = (id, x, y, tags) => ({ type: "node", id, lat: 35 + y / 111320, lon: 139 + x / (111320 * Math.cos(35 * Math.PI / 180)), tags });
  const roads = { elements: [node(1, 0, 0), node(2, 100, 0), node(3, 0, 8), node(4, 100, 8), node(5, 50, 5, { barrier: "kerb" }), node(6, 50, 0), node(7, 50, 8),
    { type: "way", id: 10, nodes: [1, 6, 2], tags: { highway: "residential" } }, { type: "way", id: 11, nodes: [3, 7, 4], tags: { highway: "footway", footway: "sidewalk" } },
    { type: "way", id: 12, nodes: [5, 6], tags: { highway: "footway", footway: "crossing" } }] };
  const origin = { lat: 35, lon: 139, elevation_m: 0 }, map = { coordinate_frame: { origin }, lanes: [], movements: [] };
  assert.ok(Math.abs(buildScenery(roads, origin, { country: "JP" }).sidewalks[0].width - 6) < 0.05, "drawn: 3 m from line to kerb");
  assert.equal(drawnCarriageway(map, origin, roads).road([20, 5.5]), true, "for the walkers: 1.25 m");
});
