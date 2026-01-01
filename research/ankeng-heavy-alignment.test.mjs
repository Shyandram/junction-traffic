import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createAnkengModel, parseAnkengMileMarkers } from "./ankeng-corridor.mjs";
import { hasSweptOverlap, sweptAnkengFootprints } from "./ankeng-drop-hold.mjs";
import { smoothAnkengHeavyAlignment } from "./ankeng-heavy-alignment.mjs";
import { screenMixedMerge } from "./ankeng-heavy-model.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { parseFreewayVdInventory } from "./freeway-vd.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const fixtures = new URL("./fixtures/ankeng-vd/", import.meta.url);
const read = name => readFileSync(new URL(name, fixtures), "utf8");
const source = JSON.parse(read("field-map-source/corridor.json"));
const topology = JSON.parse(read("field-map-source/osm-topology.json"));
const markers = parseAnkengMileMarkers(read("field-map-source/mileage-markers.csv"));
const inventory = parseFreewayVdInventory(read("VD.xml"));
const original = createAnkengModel(source, markers, inventory, topology, { includeRamps: true });

test("local alignment preserves lane widths, seams and detector tangent anchors", () => {
  const { map, diagnostics } = smoothAnkengHeavyAlignment(original.map, original.detectorBindings);
  assert(diagnostics.max_planar_displacement_m > 0 && diagnostics.max_planar_displacement_m < 0.75);
  assert.deepEqual(map.merge_zones, original.map.merge_zones);
  for (const [index, lane] of map.lanes.entries()) {
    const prior = original.map.lanes[index];
    assert.equal(lane.width_m, prior.width_m);
    assert.deepEqual(lane.centerline_m[0], prior.centerline_m[0]);
    assert.deepEqual(lane.centerline_m.at(-1), prior.centerline_m.at(-1));
  }
  const adjusted = new Set(diagnostics.lanes.map(row => row.lane_id));
  for (const { lane_id, direction_xy: [dx, dy], line_m: [a, b] } of original.detectorBindings.flatMap(row => row.lanes)) {
    if (!adjusted.has(lane_id)) continue;
    const points = map.lanes.find(lane => lane.id === lane_id).centerline_m;
    const anchor = a.map((value, index) => (value + b[index]) / 2);
    const index = points.findIndex(point => point.every((value, axis) => value === anchor[axis]));
    assert(index > 0 && index < points.length - 1);
    const [[x1, y1], [x2, y2]] = [points[index - 1], points[index + 1]];
    assert(Math.abs((x2 - x1) * dy - (y2 - y1) * dx) < 1e-8);
    assert((x2 - x1) * dx + (y2 - y1) * dy > 0);
  }
});

test("a shared downstream reference keeps parallel lanes clear for the padded articulated footprint", () => {
  const { map, diagnostics } = smoothAnkengHeavyAlignment(original.map, original.detectorBindings);
  const routeFor = compileRoutes(map);
  const shape = corridorVehicleFootprint("articulated_vehicle");
  const sweeps = (section, lane) => sweptAnkengFootprints(routeFor([`ankeng-${section}-${lane}`]), shape);
  for (const [first, second] of [["after-drop", "after-drop"], ["tunnel", "tunnel"], ["after-drop", "tunnel"], ["tunnel", "after-drop"]]) {
    for (const left of [0, 1]) {
      assert(!hasSweptOverlap(sweeps(first, left), sweeps(second, left + 1)),
        `${first} lane ${left} overlaps ${second} lane ${left + 1}`);
    }
  }
  assert(diagnostics.downstream.max_certified_planar_displacement_m <= 0.75);
});

test("corrected alignment holds mixed envelopes clear without an upstream artificial bottleneck", () => {
  const { map } = smoothAnkengHeavyAlignment(original.map, original.detectorBindings);
  const footprints = ["car", "heavy_vehicle", "articulated_vehicle"].map(corridorVehicleFootprint);
  for (const [zone, limit] of map.merge_zones.map((zone, index) => [zone, [15, 40, 30][index]])) {
    const screen = screenMixedMerge(map, zone, footprints);
    assert(screen.testIncoming(limit), `Long-distance overlap remains upstream of ${zone.target_lane_id}`);
    assert(screen.testOutlet(9), `Protected outlet remains too short beyond ${zone.target_lane_id}`);
  }
});
