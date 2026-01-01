import assert from "node:assert/strict";
import test from "node:test";

import { generateCorridorChunk, stitchCorridorChunks } from "./corridor-chunks.mjs";
import { createLaneNetwork } from "./road-map.mjs";

const create = (index, seed = 47) => generateCorridorChunk({ seed, index });
const laneAt = (chunk, id = chunk.main.entry_lane_id) => chunk.map.lanes.find(lane => lane.id === id);
const withoutLane = ({ lane_id, ...port }) => port;

test("signed chunks generate in any request order with exact three-dimensional seam, tangent and width", () => {
  const west = create(-1);
  const east = create(0);
  assert.deepEqual(west, create(-1));
  assert.notDeepEqual(west, create(-1, 5));
  assert.deepEqual(withoutLane(west.ports.east), withoutLane(east.ports.west));
  const exit = laneAt(west, west.main.exit_lane_id);
  const entry = laneAt(east);
  for (const field of ["centerline_m", "left_boundary_m", "right_boundary_m"]) {
    const point = exit[field].at(-1);
    assert.deepEqual(point, entry[field][0]);
    for (const near of [exit[field].at(-2), entry[field][1]]) assert.deepEqual(near.slice(1), point.slice(1));
  }
  assert.equal(exit.left_boundary_m.at(-1)[1] - exit.right_boundary_m.at(-1)[1], west.ports.east.width_m);
  assert.equal(create(-1_000_000).ports.west.position_m[0], -400_000_000);
  assert.equal(create(1_000_000).ports.east.position_m[0], 400_000_400);
  west.ports.east.position_m[0] += 2;
  assert.deepEqual(withoutLane(create(-1).ports.east), withoutLane(east.ports.west));
});

test("shuffled chunks stitch canonically across structures without interconnecting vertically separated roads", () => {
  const chunks = Array.from({ length: 20 }, (_, n) => create(n - 10)).reverse();
  const before = structuredClone(chunks);
  const { map, ordered } = stitchCorridorChunks(chunks);
  assert.deepEqual(chunks, before);
  assert.deepEqual(stitchCorridorChunks(JSON.parse(JSON.stringify(chunks.toReversed()))), { map, ordered });
  assert.equal(ordered[0].index, -10);
  assert.equal(ordered.at(-1).index, 9);
  const network = createLaneNetwork(map);
  const expected = ordered.map(chunk => chunk.main.entry_lane_id);
  for (const mode of ["car", "motorcycle"]) {
    assert.deepEqual(network.findRoute(expected[0], expected.at(-1), mode), expected);
    assert.equal(network.findRoute(expected.at(-1), expected[0], mode), null);
  }
  assert.deepEqual(new Set(ordered.map(({ main }) => main.road_class)), new Set(["town", "rural", "ramp", "bridge", "tunnel"]));
  for (const roadClass of ["bridge", "tunnel"]) {
    const seam = ordered.findIndex((chunk, index) => chunk.main.road_class === roadClass &&
      ordered[index + 1]?.main.structure_id === chunk.main.structure_id);
    assert(seam >= 0, `missing shared ${roadClass} structure`);
    const chunk = ordered[seam];
    const cross = chunk.map.lanes.find(lane => lane.id !== chunk.main.entry_lane_id);
    const center = laneAt(chunk).centerline_m[2];
    assert.equal(cross.centerline_m[0][0], center[0]);
    assert(cross.centerline_m[0][1] < center[1] && cross.centerline_m[1][1] > center[1]);
    const separation = center[2] - cross.centerline_m[0][2];
    assert(roadClass === "bridge" ? separation > 5 : separation < -5);
    assert.equal(network.findRoute(expected[0], cross.id, "car"), null);
    assert.equal(network.findRoute(cross.id, expected.at(-1), "motorcycle"), null);
  }
  const mapFirst = map.lanes.find(lane => lane.id === expected[0]);
  assert.notEqual(mapFirst, laneAt(ordered[0]));
  mapFirst.centerline_m[0][0] += 1;
  assert.deepEqual(ordered[0], create(-10));
});

test("stitching rejects a gap, duplicate, mixed world or edited boundary", () => {
  assert.throws(() => stitchCorridorChunks([]), /at least one/i);
  assert.throws(() => stitchCorridorChunks([create(0), create(2)]), /contiguous/i);
  assert.throws(() => stitchCorridorChunks([create(0), create(0)]), /contiguous/i);
  assert.throws(() => stitchCorridorChunks([create(0), create(1, 51)]), /seed/i);
  assert.throws(() => stitchCorridorChunks([create(0), { ...create(1), version: "unexpected" }]), /version/i);
  const changedPort = create(0);
  changedPort.ports.east.position_m[2] += 1;
  assert.throws(() => stitchCorridorChunks([create(1), changedPort]), /boundary/i);
  const changedTangent = create(1);
  laneAt(changedTangent).centerline_m[1][2] += 1;
  assert.throws(() => stitchCorridorChunks([create(0), changedTangent]), /boundary/i);
  assert.throws(() => generateCorridorChunk({ seed: -1, index: 0 }), /seed/i);
  assert.throws(() => generateCorridorChunk({ seed: 1, index: 1_000_001 }), /index/i);
  assert.throws(() => generateCorridorChunk({ seed: 1, index: 0.5 }), /index/i);
});
