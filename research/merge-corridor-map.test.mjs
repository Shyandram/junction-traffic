import assert from "node:assert/strict";
import test from "node:test";

import { generateCorridorChunk, stitchCorridorChunks } from "./corridor-chunks.mjs";
import { addCorridorMerge } from "./merge-corridor-map.mjs";
import { createLaneNetwork } from "./road-map.mjs";

const create = index => generateCorridorChunk({ seed: 47, index });
const getLane = (map, id) => map.lanes.find(lane => lane.id === id);

test("both approaches join the same outlet inside the unchanged chunk seams", () => {
  const chunks = [-1, 0, 1].map(create);
  const middle = chunks[1];
  const { map } = stitchCorridorChunks(chunks);
  const west = chunks[0].main.entry_lane_id;
  const trunk = middle.main.entry_lane_id;
  const east = chunks[2].main.entry_lane_id;
  const feeder = `${trunk}:feeder`;
  const outlet = `${trunk}:merge-out`;

  const result = addCorridorMerge(map, middle);
  const network = createLaneNetwork(result.map);
  for (const type of ["car", "motorcycle"]) {
    assert.deepEqual(network.findRoute(west, east, type), [west, trunk, outlet, east]);
    assert.deepEqual(network.findRoute(feeder, east, type), [feeder, outlet, east]);
    assert.equal(network.findRoute(trunk, feeder, type), null);
  }

  const trunkLane = getLane(result.map, trunk);
  const feederLane = getLane(result.map, feeder);
  const outletLane = getLane(result.map, outlet);
  for (const field of ["centerline_m", "left_boundary_m", "right_boundary_m"]) {
    const original = getLane(map, trunk)[field];
    assert.deepEqual(trunkLane[field][0], original[0]);
    assert.deepEqual(outletLane[field].at(-1), original.at(-1));
    assert.deepEqual(trunkLane[field].at(-1), outletLane[field][0]);
  }
  const merge = outletLane.centerline_m[0];
  const approach = feederLane.centerline_m;
  assert.deepEqual(approach.at(-1), merge);
  assert(approach[0][0] > middle.ports.west.position_m[0]);
  assert(merge[0] < middle.ports.east.position_m[0]);
  assert(Math.abs(approach[0][1] - trunkLane.centerline_m[0][1]) > 10);
  assert(approach.length > 2);
  assert(approach.every(([x], at) => !at || x > approach[at - 1][0]));
  const bearing = ([x, y], [eastX, eastY]) => Math.atan2(eastY - y, eastX - x);
  assert(Math.abs(bearing(approach.at(-2), merge) - bearing(merge, outletLane.centerline_m[1])) > 0.01);

  assert.deepEqual(result.lanes.map(lane => [lane.id, lane.successor_id, lane.road_class]), [
    [trunk, outlet, middle.main.road_class], [feeder, outlet, "ramp"], [outlet, east, middle.main.road_class],
  ]);
  assert.deepEqual(result.merge, { target_lane_id: outlet, approach_lane_ids: [trunk, feeder], hold_distance_m: 15 });
  assert(result.lanes.every(lane => lane.length_m > 0));
  assert(Math.abs(result.lanes[0].length_m + result.lanes[2].length_m - middle.main.length_m) < 1e-9);
});

test("a clipped window preserves merge geometry and drops the omitted east successor", () => {
  const orderedChunks = [-2, -1, 0].map(create);
  const chunk = orderedChunks[1];
  const { map } = stitchCorridorChunks(orderedChunks);
  const { map: windowMap } = stitchCorridorChunks(orderedChunks.slice(0, 2));
  const original = structuredClone({ map, windowMap, chunk });
  const full = addCorridorMerge(map, chunk);
  const clipped = addCorridorMerge(windowMap, chunk);
  assert.deepEqual({ map, windowMap, chunk }, original);
  assert.deepEqual(addCorridorMerge(map, chunk), full);

  const network = createLaneNetwork(clipped.map);
  const [trunk, feeder, outlet] = clipped.lanes;
  assert.deepEqual(network.findRoute(trunk.id, outlet.id, "car"), [trunk.id, outlet.id]);
  assert.deepEqual(network.findRoute(feeder.id, outlet.id, "motorcycle"), [feeder.id, outlet.id]);
  assert.deepEqual(clipped.lanes.slice(0, 2), full.lanes.slice(0, 2));
  assert.deepEqual(clipped.merge, full.merge);
  assert(outlet.successor_id == null);
  assert.equal(outlet.length_m, full.lanes[2].length_m);
  assert.deepEqual(getLane(clipped.map, outlet.id), { ...getLane(full.map, outlet.id), successors: [] });
});

test("approach centerlines stay separated at the upstream edge of the merge hold zone", () => {
  const chunks = Array.from({ length: 11 }, (_, at) => create(at - 5));
  const { map } = stitchCorridorChunks(chunks);
  for (const chunk of chunks) {
    const result = addCorridorMerge(map, chunk);
    const [trunk, feeder] = result.merge.approach_lane_ids.map(id => getLane(result.map, id).centerline_m);
    const direction = points => {
      const vector = points.at(-2).map((value, axis) => value - points.at(-1)[axis]);
      const length = Math.hypot(...vector);
      assert(length >= result.merge.hold_distance_m);
      return vector.map(value => value / length);
    };
    const trunkDirection = direction(trunk);
    const feederDirection = direction(feeder);
    const dot = trunkDirection.reduce((sum, value, axis) => sum + value * feederDirection[axis], 0);
    const separation = result.merge.hold_distance_m * Math.sqrt(1 - dot ** 2);
    assert(separation >= 3, `approaches are ${separation} m apart in chunk ${chunk.index}`);
  }
});

test("bridge and tunnel mainlines keep their structure and their grade-separated crossing", () => {
  const chunks = Array.from({ length: 11 }, (_, at) => create(at - 5));
  const { map } = stitchCorridorChunks(chunks);
  for (const roadClass of ["bridge", "tunnel"]) {
    const chunk = chunks.find(({ main }) => main.road_class === roadClass);
    const crossing = chunk.map.lanes.find(lane => lane.id !== chunk.main.entry_lane_id);
    const result = addCorridorMerge(map, chunk);
    const network = createLaneNetwork(result.map);
    const [trunk, feeder, outlet] = result.lanes;
    for (const { id } of [trunk, outlet]) {
      assert.equal(getLane(result.map, id).structure_id, chunk.main.structure_id);
      assert.equal(getLane(result.map, id).width_m, chunk.ports.west.width_m);
    }
    assert.deepEqual(getLane(result.map, crossing.id), crossing);
    assert.equal(network.findRoute(feeder.id, crossing.id, "car"), null);
    assert.equal(network.findRoute(crossing.id, outlet.id, "car"), null);
  }
});
