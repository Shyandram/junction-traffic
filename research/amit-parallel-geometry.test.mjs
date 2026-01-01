import assert from "node:assert/strict";
import test from "node:test";

import { buildAmitThroughGeometry } from "./amit-corridor-geometry.mjs";
import { buildAmitParallelThroughGeometry } from "./amit-parallel-geometry.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createLaneNetwork } from "./road-map.mjs";

function source() {
  return {
    coordinate_frame: { axes: "ENU", origin: null, registration: "unregistered_local" },
    lanes: [], movements: [],
    stop_lines: [{ id: "stopline:A", line_m: [[0, -5, 0], [0, 5, 0]], source: { approach_id: "A" } }],
    exit_lines: [{ id: "exitline:C", line_m: [[30, 4, 0], [30, -4, 0]], source: { approach_id: "C" } }],
    signal_groups: [{ id: "AT", movement_ids: [], stop_line_ids: ["stopline:A"], source: { turn: "through" } }],
    import_metadata: { format: "amit-si", controls_resolved: false },
  };
}

const twoLanes = { entryBreaks: [0, 0.4, 1], exitBreaks: [0, 0.5, 1] };

test("a single observed band keeps one physical approach and one through receiving lane", () => {
  const { map, channels } = buildAmitParallelThroughGeometry(source(), undefined,
    { entryBreaks: [0, 1], exitBreaks: [0, 1] });
  assert.equal(channels.length, 1);
  assert.equal(map.lanes.length, 2);
  assert.deepEqual(channels[0].allowed_types, ["car", "motorcycle"]);
  assert.deepEqual(map.signal_groups[0].movement_ids, ["through:1"]);
  assert.deepEqual(channels[0].stop.line_m, [[0, 5, 0], [0, -5, 0]]);
});

test("independently specified markings form ordered parallel channels and keep the original monitoring gates", () => {
  const observed = source();
  const original = structuredClone(observed);
  const { map, observation, channels } = buildAmitParallelThroughGeometry(observed, undefined, twoLanes);
  const whole = buildAmitThroughGeometry(observed);
  assert.deepEqual(observed, original);
  assert.deepEqual(observation, whole.observation);
  assert.deepEqual(map.signal_groups[0].movement_ids, ["through:1", "through:2"]);
  assert.deepEqual(map.signal_groups[0].stop_line_ids, channels.map(channel => channel.stop_line_id));
  assert.equal(channels.length, 2);
  const [left, right] = channels;
  assert.deepEqual(left.stop.line_m, [[0, 5, 0], [0, 1, 0]]);
  assert.deepEqual(right.stop.line_m, [[0, 1, 0], [0, -5, 0]]);
  assert.deepEqual(left.upstream.line_m, [[-12, 5, 0], [-12, 1, 0]]);
  assert.deepEqual(left.exit_line.line_m, [[30, 4, 0], [30, 0, 0]]);
  assert.deepEqual(left.entry_fraction, [0, 0.4]);
  assert.deepEqual(left.stop_fraction, left.entry_fraction);
  assert.deepEqual(left.exit_fraction, [0, 0.5]);
  assert.equal(left.entry_width_m, 4);
  assert.equal(right.entry_width_m, 6);
  assert.equal(right.stop_width_m, right.entry_width_m);
  assert.equal(left.exit_width_m, 4);
  assert.equal(left.entry_front_s_m, 13);
  assert.deepEqual(map.movements.map(move => move.path_m), [[[0, 3, 0], [30, 2, 0]], [[0, -2, 0], [30, -2, 0]]]);
  assert(map.movements.every(move => move.allow_concurrent_followers && !move.conflict_movement_ids?.length));
  const network = createLaneNetwork(map);
  assert.deepEqual(network.findRoute(left.approach_lane_id, left.departure_lane_id, "car"), [left.approach_lane_id, left.departure_lane_id]);
  assert.equal(network.findRoute(left.approach_lane_id, right.departure_lane_id, "car"), null);
});

test("reversing both surveyed endpoint orders does not invert channel assignment", () => {
  const observed = source();
  const expected = buildAmitParallelThroughGeometry(observed, undefined, twoLanes);
  observed.stop_lines[0].line_m.reverse();
  observed.exit_lines[0].line_m.reverse();
  assert.deepEqual(buildAmitParallelThroughGeometry(observed, undefined, twoLanes).channels, expected.channels);
});

test("two channels enter under the same green with a distinct bound stop line each", () => {
  const { map, channels } = buildAmitParallelThroughGeometry(source(), undefined,
    { entryBreaks: [0, 0.5, 1], exitBreaks: [0, 0.5, 1] });
  const manifest = { schema_version: "0.1", scenario_id: "parallel-fixture", site_id: "fictional",
    coordinate_frame: map.coordinate_frame, duration_ticks: 220, step_ns: 100_000_000,
    closed_loop: { model: "lane-following-v1" } };
  const arrivals = channels.map(channel => ({ id: channel.id, type: "car", tick: 1, desired_mps: 10,
    start_lane_id: channel.approach_lane_id, end_lane_id: channel.departure_lane_id }));
  const signalIntervals = [{ signal_group_id: "AT", tick: 0, until_tick: 220, state: "green", source: "fixture" }];
  const world = new CorridorWorld();
  world.reset({ manifest, map, arrivals, signalIntervals });
  const events = [];
  for (let tick = 0; tick < 220; tick++) events.push(...world.step().events);
  const passes = events.filter(event => event.type === "signal_pass");
  assert.equal(passes.length, 2);
  assert.equal(passes[0].tick, passes[1].tick);
  assert.deepEqual(passes.map(event => event.stop_line_id), channels.map(channel => channel.stop_line_id));
  assert.equal(events.filter(event => event.type === "despawn").length, 2);
});

test("rejects missing or mismatched splits and layouts where the two observed gates cross", () => {
  assert.throws(() => buildAmitParallelThroughGeometry(source()), /entryBreaks/);
  assert.throws(() => buildAmitParallelThroughGeometry(source(), undefined, { entryBreaks: [0, 0.2, 1], exitBreaks: [0, 0.2, 0.7, 1] }),
    /same number of channels/i);
  assert.throws(() => buildAmitParallelThroughGeometry(source(), undefined, { ...twoLanes, entryBreaks: [0, 0.5, 0.5, 1] }),
    /entryBreaks/);
  assert.throws(() => buildAmitParallelThroughGeometry(source(), undefined, { ...twoLanes, exitBreaks: [0, 0.5, 1.001] }),
    /exitBreaks/);
  assert.throws(() => buildAmitParallelThroughGeometry(source(), undefined, { ...twoLanes, stopBreaks: [0, 0.2, 0.7, 1] }),
    /same number of channels/i);
  const crossingGates = source();
  crossingGates.exit_lines[0].line_m = [[-2, 4, 0], [42, -4, 0]];
  assert.throws(() => buildAmitParallelThroughGeometry(crossingGates, undefined, twoLanes), /non-intersecting convex/i);
});

test("uses a surveyed stop split independently of the upstream split and preserves physical entry position", () => {
  const { observation, channels, map } = buildAmitParallelThroughGeometry(source(), undefined,
    { entryBreaks: [0.1, 0.4, 0.9], stopBreaks: [0.2, 0.6, 0.95], exitBreaks: [0.1, 0.5, 1] });
  const [left] = channels;
  assert.deepEqual(left.entry_fraction, [0.1, 0.4]);
  assert.deepEqual(left.stop_fraction, [0.2, 0.6]);
  assert.deepEqual(left.upstream.line_m, [[-12, 4, 0], [-12, 1, 0]]);
  assert.deepEqual(left.stop.line_m, [[0, 3, 0], [0, -1, 0]]);
  assert.deepEqual(map.lanes[0].centerline_m, [[-25, 2.5, 0], [-12, 2.5, 0], [0, 1, 0]]);
  assert.deepEqual(map.movements[0].path_m, [[0, 1, 0], [30, 1.6, 0]]);
  assert.equal(left.entry_front_s_m, 13);
  assert.equal(left.stop_width_m, 4);
  assert.equal(left.entry_width_m, 3);
  assert.deepEqual(observation, buildAmitThroughGeometry(source()).observation);
});

test("supports a through-only subrange of each observed gate", () => {
  const { channels, observation } = buildAmitParallelThroughGeometry(source(), undefined,
    { entryBreaks: [0.3, 0.65, 1], exitBreaks: [0.1, 0.5, 0.95] });
  assert.deepEqual(channels.map(channel => channel.entry_fraction), [[0.3, 0.65], [0.65, 1]]);
  assert.deepEqual(channels.map(channel => channel.exit_fraction), [[0.1, 0.5], [0.5, 0.95]]);
  assert.deepEqual(observation.stop.line_m, source().stop_lines[0].line_m);
  assert.deepEqual(observation.exit_line.line_m, source().exit_lines[0].line_m);
});

test("retains a motorcycle-only split when a car body does not fit either end of its band", () => {
  const { map, channels } = buildAmitParallelThroughGeometry(source(), undefined,
    { entryBreaks: [0, 0.12, 1], exitBreaks: [0, 0.14, 1] });
  assert.deepEqual(channels[0].allowed_types, ["motorcycle"]);
  assert.deepEqual(channels[1].allowed_types, ["car", "motorcycle"]);
  assert.equal(createLaneNetwork(map).findRoute(channels[0].approach_lane_id, channels[0].departure_lane_id, "car"), null);
});

test("declared motorcycle-only channels use motorcycle swept clearance and disallow car routing", () => {
  const geometry = { entryBreaks: [0, 0.25, 0.5], exitBreaks: [0, 0.25, 0.5] };
  assert.throws(() => buildAmitParallelThroughGeometry(source(), undefined, geometry), /swept footprint overlap/i);
  const { map, channels } = buildAmitParallelThroughGeometry(source(), undefined,
    { ...geometry, channelTypes: [["car", "motorcycle"], ["motorcycle"]] });
  assert.deepEqual(channels.map(channel => channel.allowed_types), [["car", "motorcycle"], ["motorcycle"]]);
  assert.equal(createLaneNetwork(map).findRoute(channels[1].approach_lane_id, channels[1].departure_lane_id, "car"), null);
  assert.throws(() => buildAmitParallelThroughGeometry(source(), undefined,
    { ...geometry, channelTypes: [["car"], ["motorcycle", "motorcycle"]] }), /channel types/i);
  assert.throws(() => buildAmitParallelThroughGeometry(source(), undefined,
    { entryBreaks: [0, 0.1, 1], exitBreaks: [0, 0.1, 1], channelTypes: [["car"], ["motorcycle"]] }), /fit/i);
});

test("rejects adjacent routes whose nominally fitting car bodies lack padded swept clearance", () => {
  const observed = source();
  observed.exit_lines[0].line_m = [[30, 5, 0], [30, -5, 0]];
  const breaks = [0.1, 0.3, 0.5];
  assert.throws(() => buildAmitParallelThroughGeometry(observed, undefined, { entryBreaks: breaks, exitBreaks: breaks }),
    /swept footprint.*channel-1.*channel-2/i);
});

test("rejects angled routes with padded body overlap at a bend despite enough transverse width", () => {
  const observed = source();
  observed.exit_lines[0].line_m = [[30, 5, 0], [30, -5, 0]];
  // Two 2.5 m channels shifted 3 m across the 10 m gates between the upstream line and the stop line. The padded bodies
  // first overlap at a 2.0 m shift with the 4.5 × 1.85 m car and at 2.25 m with 4.63 × 1.78 m (swept in 0.05 m steps), so
  // 3 m overlaps for both; the former 2 m shift sat exactly on the old threshold.
  assert.throws(() => buildAmitParallelThroughGeometry(observed, undefined,
    { entryBreaks: [0, 0.25, 0.5], stopBreaks: [0.3, 0.55, 0.8], exitBreaks: [0.3, 0.55, 0.8] }),
  /swept footprint.*channel-1.*channel-2/i);
});
