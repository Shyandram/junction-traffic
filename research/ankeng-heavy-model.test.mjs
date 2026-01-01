import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createAnkengModel, parseAnkengMileMarkers } from "./ankeng-corridor.mjs";
import { createAnkengHeavyModel, screenAnkengClassHolds, screenAnkengOutletClearances, screenMixedMerge } from "./ankeng-heavy-model.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { parseFreewayVdInventory } from "./freeway-vd.mjs";

const fixture = new URL("./fixtures/", import.meta.url);
const local = path => readFileSync(new URL(path, fixture), "utf8");

function model() {
  const source = "ankeng-vd/field-map-source/";
  return createAnkengModel(JSON.parse(local(`${source}corridor.json`)), parseAnkengMileMarkers(local(`${source}mileage-markers.csv`)),
    parseFreewayVdInventory(local("ankeng-vd-holdout-20250421/VD.xml")), JSON.parse(local(`${source}osm-topology.json`)),
    { includeRamps: true });
}

test("a safe passenger-car hold can fail for a wider or longer mixed envelope", () => {
  const { map } = model();
  const zone = map.merge_zones[0];
  const passengerCars = [corridorVehicleFootprint("car")];
  const wider = [...passengerCars, { length_m: 7, width_m: 2.55 }];
  assert.equal(screenMixedMerge(map, zone, passengerCars).testHold(9), true);
  assert.equal(screenMixedMerge(map, zone, wider).testHold(9), false);
  const mixed = screenMixedMerge(map, zone, wider);
  assert.equal(mixed.testHold(mixed.maxHold), true);
});

test("heavy trials preserve topology and each observed lane while checking all three holds", () => {
  const original = model();
  const candidate = createAnkengHeavyModel(original);
  const structure = lanes => lanes.map(({ id, successors, centerline_m }) =>
    ({ id, successors, endpoints: [centerline_m[0], centerline_m.at(-1)] }));
  assert.deepEqual(structure(candidate.map.lanes), structure(original.map.lanes));
  assert(candidate.map.lanes.every(lane => lane.allowed_types.includes("articulated_vehicle")));
  assert(original.map.lanes.every(lane => lane.allowed_types.length === 1 && lane.allowed_types[0] === "car"));
  assert.equal(candidate.diagnostics.zones.length, 3);
  assert.equal(candidate.diagnostics.drop_hold_9_pass, false);
  const { alignment } = candidate.diagnostics;
  assert(alignment.downstream.max_certified_planar_displacement_m <= 0.75);
  assert(alignment.lanes.filter(lane => /^ankeng-(before-|ramp-connector-)/.test(lane.lane_id))
    .every(lane => lane.max_planar_displacement_m <= 0.5));
  assert(candidate.diagnostics.zones.every(zone => zone.certified && zone.chosen_hold_m >= zone.original_hold_m));
});

test("each class-specific wait line clears the full opposing fleet and preserves outlet clearance", () => {
  const { map } = createAnkengHeavyModel(model(), { alignEs: true });
  const rows = screenAnkengClassHolds(map);
  assert.equal(rows.length, 3);
  // Screened in 1 m steps from the corridor footprints. The heavy vehicle on main lane 2 needs 14 m with the sourced
  // 11.105 m single-unit truck (13 m with the former 10 m one); every other entry is unchanged.
  assert.deepEqual(rows[0].approach_hold_by_type_m, {
    "ankeng-before-2": { car: 11, heavy_vehicle: 14, articulated_vehicle: 14 },
    "ankeng-before-3": { car: 12, heavy_vehicle: 12, articulated_vehicle: 9 },
  });
  assert.deepEqual(rows.map(row => row.outlet_clearance_m), [9, 9, 9]);
});

test("Ankeng clearances can use the reachable follower envelope for all mixed vehicle pairs", () => {
  const { map } = createAnkengHeavyModel(model(), { alignEs: true });
  const result = screenAnkengOutletClearances(map);
  assert.equal(result.bin_m, 0.25);
  assert.equal(result.zones.length, 3);
  for (const row of result.zones) {
    assert.equal(row.baseline_m, 9);
    assert.equal(row.screened_m, 0.25);
    assert.equal(row.blocked_bins, 0);
  }
  assert.throws(() => screenAnkengOutletClearances({ ...map, lane_change_zones: [{}] }), /fixed/i);
});
