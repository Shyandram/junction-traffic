import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createAnkengModel, parseAnkengMileMarkers } from "./ankeng-corridor.mjs";
import { createAnkengDropFoe } from "./ankeng-drop-foes.mjs";
import { createAnkengHeavyModel } from "./ankeng-heavy-model.mjs";
import { parseFreewayVdInventory } from "./freeway-vd.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const MIDDLE = ["ankeng-before-1", "ankeng-after-drop-1"];
const OUTER = ["ankeng-before-3", "ankeng-after-drop-2"];

test("Ankeng drop detects mixed-vehicle interference across the middle-lane seam", () => {
  const fixtures = new URL("./fixtures/", import.meta.url);
  const read = path => readFileSync(new URL(path, fixtures), "utf8");
  const source = "ankeng-vd/field-map-source/";
  const base = createAnkengModel(JSON.parse(read(source + "corridor.json")),
    parseAnkengMileMarkers(read(source + "mileage-markers.csv")),
    parseFreewayVdInventory(read("ankeng-vd-holdout-20250421/VD.xml")),
    JSON.parse(read(source + "osm-topology.json")), { includeRamps: true });
  const { map } = createAnkengHeavyModel(base);
  const routeFor = compileRoutes(map);
  const { zone, diagnostics } = createAnkengDropFoe(map);

  assert.equal(zone.id, "ankeng-final-drop-foes");
  assert.deepEqual(zone.paths.map(path => path.map(row => row.lane_id)), [MIDDLE, [OUTER[0]]]);
  assert.deepEqual(zone.vehicle_types, [["car", "heavy_vehicle", "articulated_vehicle"],
    ["heavy_vehicle", "articulated_vehicle"]]);
  const [[middleIncoming, middleOutgoing], [outerIncoming]] = zone.paths;
  assert.equal(middleIncoming.end_s_m, routeFor([MIDDLE[0]]).length);
  assert.equal(middleOutgoing.start_s_m, 0);
  assert.equal(outerIncoming.end_s_m, routeFor([OUTER[0]]).length);
  assert(middleIncoming.end_s_m - middleIncoming.start_s_m > 5.7);
  assert(middleOutgoing.end_s_m > 16.4 && middleOutgoing.end_s_m < 16.7);
  assert(outerIncoming.end_s_m - outerIncoming.start_s_m > 5 && outerIncoming.end_s_m - outerIncoming.start_s_m < 5.3);
  assert.equal(diagnostics.no_overlap_outside_windows, true);
  assert.deepEqual(diagnostics.screened_routes.map(row => row.lane_ids), [MIDDLE, OUTER]);
  assert.deepEqual(diagnostics.screened_routes.map(row => row.excluded_vehicle_types), [[], ["car"]]);
});

test("Ankeng drop screening includes a separate conflict well before the seam", () => {
  const lane = (id, points, successor) => ({ id, centerline_m: points.map(([x, y]) => [x, y, 0]),
    allowed_types: ["car", "articulated_vehicle"], successors: successor ? [successor] : [] });
  const map = { lanes: [
    lane(MIDDLE[0], [[0, 0], [150, 0]], MIDDLE[1]),
    lane(MIDDLE[1], [[150, 0], [300, 0]]),
    lane(OUTER[0], [[0, 8], [30, 8], [53, 1], [65, 8], [135, 8], [150, 3.5]], OUTER[1]),
    lane(OUTER[1], [[150, 3.5], [300, 3.5]]),
  ], movements: [] };
  const { zone, diagnostics } = createAnkengDropFoe(map);
  const [[middleIncoming, middleOutgoing], [outerIncoming]] = zone.paths;
  assert(middleIncoming.start_s_m < 50);
  assert(middleOutgoing.end_s_m > 0);
  assert(outerIncoming.start_s_m < 55);
  assert.deepEqual(zone.vehicle_types, [["car", "articulated_vehicle"], ["car", "articulated_vehicle"]]);
  assert.equal(diagnostics.no_overlap_outside_windows, true);
});
