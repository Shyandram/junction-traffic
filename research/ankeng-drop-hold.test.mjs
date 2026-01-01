import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createAnkengModel, parseAnkengMileMarkers } from "./ankeng-corridor.mjs";
import { createAnkengDropFootprintAudit, screenAnkengDropHold } from "./ankeng-drop-hold.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { parseFreewayVdInventory } from "./freeway-vd.mjs";

const fixture = new URL("./fixtures/", import.meta.url);
const local = path => readFileSync(new URL(path, fixture), "utf8");

function ankengMap() {
  const source = "ankeng-vd/field-map-source/";
  return createAnkengModel(JSON.parse(local(`${source}corridor.json`)), parseAnkengMileMarkers(local(`${source}mileage-markers.csv`)),
    parseFreewayVdInventory(local("ankeng-vd-holdout-20250414/VD.xml")), JSON.parse(local(`${source}osm-topology.json`)),
    { includeRamps: true }).map;
}

test("screens both waiting directions and rejects the narrower hold before freezing the Ankeng candidate", () => {
  const result = screenAnkengDropHold(ankengMap());
  assert.equal(result.baseline_hold_m, 15);
  assert.equal(result.recommended_hold_m, 9);
  assert.equal(result.candidates.find(row => row.hold_distance_m === 8).pass, false);
  assert.equal(result.candidates.find(row => row.hold_distance_m === 9).pass, true);
  assert.equal(result.outlet_clearance_pass, true);
});

test("a crossing well upstream of the guard prevents a recommendation", () => {
  const map = ankengMap();
  const approach = map.lanes.find(lane => lane.id === "ankeng-before-3");
  const rival = map.lanes.find(lane => lane.id === "ankeng-before-2");
  approach.centerline_m.splice(3, 0, rival.centerline_m[15]);
  assert.equal(screenAnkengDropHold(map).recommended_hold_m, null);
});

test("drop footprint audit also catches a departing vehicle against an incoming vehicle", () => {
  const map = ankengMap();
  const center = map.lanes.find(lane => lane.id === "ankeng-after-drop-2").centerline_m[0];
  const audit = createAnkengDropFootprintAudit(map);
  const car = (id, lane_id) => ({ id, lane_id, position_m: center, yaw_rad: 0, ...corridorVehicleFootprint("car"), valid: true });
  audit.step([car("a", "ankeng-before-3"), car("b", "ankeng-after-drop-2")]);
  assert.deepEqual(audit.result(), { radius_m: 50, frames_checked: 1, overlapping_frames: 1, unique_vehicle_pairs: 1 });
});
