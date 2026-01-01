import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createAnkengModel, parseAnkengMileMarkers } from "./ankeng-corridor.mjs";
import { alignAnkengEsRamp } from "./ankeng-es-alignment.mjs";
import { smoothAnkengHeavyAlignment } from "./ankeng-heavy-alignment.mjs";
import { parseFreewayVdInventory } from "./freeway-vd.mjs";

const fixtures = new URL("./fixtures/", import.meta.url);
const read = path => readFileSync(new URL(path, fixtures), "utf8");
const source = "ankeng-vd/field-map-source/";
const original = createAnkengModel(JSON.parse(read(source + "corridor.json")),
  parseAnkengMileMarkers(read(source + "mileage-markers.csv")),
  parseFreewayVdInventory(read("ankeng-vd-holdout-20250421/VD.xml")),
  JSON.parse(read(source + "osm-topology.json")), { includeRamps: true });
const { map } = smoothAnkengHeavyAlignment(original.map, original.detectorBindings);

test("ES alignment retains both detector directions and exact topological seams", () => {
  const prior = JSON.stringify({ map, bindings: original.detectorBindings });
  const { map: aligned } = alignAnkengEsRamp(map, original.detectorBindings);
  assert.equal(JSON.stringify({ map, bindings: original.detectorBindings }), prior);
  for (const [index, lane] of aligned.lanes.entries()) {
    const existing = map.lanes[index];
    if (!lane.id.startsWith("ankeng-ramp-es-")) {
      assert.equal(lane, existing);
      continue;
    }
    assert.notDeepEqual(lane.centerline_m, existing.centerline_m);
    assert.deepEqual(lane.centerline_m[0], existing.centerline_m[0]);
    assert.deepEqual(lane.centerline_m.at(-1), existing.centerline_m.at(-1));
    assert.deepEqual(lane.successors, existing.successors);
    assert.equal(lane.width_m, 3.5);
    const binding = original.detectorBindings.find(row => row.id === "ramp-es").lanes.find(row => row.lane_id === lane.id);
    const [a, b] = binding.line_m;
    const center = a.map((value, index) => (value + b[index]) / 2);
    const at = lane.centerline_m.findIndex(point => point.every((value, axis) => value === center[axis]));
    assert(at > 0 && at < lane.centerline_m.length - 1);
    const [x0, y0] = lane.centerline_m[at - 1], [x1, y1] = lane.centerline_m[at + 1];
    const [dx, dy] = binding.direction_xy;
    assert(Math.abs((x1 - x0) * dy - (y1 - y0) * dx) < 1e-8);
    assert((x1 - x0) * dx + (y1 - y0) * dy > 0);
  }
  assert.equal(aligned.merge_zones, map.merge_zones);
  assert.equal(aligned.movements, map.movements);
});

test("ES alignment clears physical articulated sweeps and exposes narrower padded margins", () => {
  const { diagnostics } = alignAnkengEsRamp(map, original.detectorBindings);
  assert(diagnostics.original_es_pair.physical_span_pairs > 0);
  assert.equal(diagnostics.es_pair.physical_span_pairs, 0);
  assert(diagnostics.es_pair.padded_span_pairs > 0);
  assert(diagnostics.neighbor_pairs.every(row => row.physical_span_pairs === 0));
  assert(diagnostics.max_sampled_displacement_m <= 0.53);
  assert(diagnostics.max_certified_displacement_m <= 0.63);
});
