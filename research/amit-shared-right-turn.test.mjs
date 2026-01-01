import assert from "node:assert/strict";
import test from "node:test";

import { compareAmitTurnConflictStress } from "./amit-turn-conflict-stress.mjs";
import { buildAmitSharedRightTurn, createAmitTurnSpeedObserver } from "./amit-shared-right-turn.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createDirectedLineObserver } from "./directed-line-observer.mjs";

test("a right turn reuses the outer approach and stop line while taking its own signal and exit", () => {
  const lane = (id, points, successors = []) => ({ id, centerline_m: points, successors, allowed_types: ["car", "motorcycle"] });
  const stop = { id: "stop:outer", lane_id: "outer", line_m: [[0, -1.5, 0], [0, 1.5, 0]] };
  const map = { topology_version: "connected-3d-v1", lanes: [lane("outer", [[-25, 0, 0], [0, 0, 0]], ["east"]),
    lane("east", [[20, 0, 0], [40, 0, 0]])], movements: [{ id: "straight", incoming_lane_id: "outer", outgoing_lane_id: "east",
    path_m: [[0, 0, 0], [20, 0, 0]], allow_concurrent_followers: true }], stop_lines: [stop],
    signal_groups: [{ id: "AT", stop_line_ids: [stop.id], movement_ids: ["straight"] }] };
  const source = { exit_lines: [{ id: "exitline:D", line_m: [[6, -8, 0], [11, -8, 0]] }],
    signal_groups: [{ id: "AR", stop_line_ids: ["stopline:A"], movement_ids: [] }] };
  const outer = { approach_lane_id: "outer", movement_id: "straight", stop_line_id: stop.id };
  const turn = buildAmitSharedRightTurn(map, source, { approach: "A", exit: "D", outer });
  assert.deepEqual(map.lanes[0].successors, ["east"]);
  assert.deepEqual(turn.map.lanes[0].successors, ["east", turn.exitLaneId]);
  assert.deepEqual(turn.map.signal_groups.at(-1), { id: "AR", stop_line_ids: [stop.id], movement_ids: [turn.movementId] });
  assert.deepEqual(turn.map.path_conflicts[0].paths.map(path => path[0].movement_id), ["straight", turn.movementId]);
  assert(turn.map.path_conflicts[0].paths[0][0].end_s_m < 20, "diverging paths should release once their footprints separate");
  assert.deepEqual(turn.exitLine.direction_xy, [0, -1]);
  const shifted = buildAmitSharedRightTurn(map, source, { approach: "A", exit: "D", outer, exitFraction: 0.8 });
  assert.deepEqual(shifted.map.movements.at(-1).path_m[0], [0, 0, 0]);
  assert.deepEqual(shifted.map.movements.at(-1).path_m.at(-1), [7, -8, 0]);
  assert.deepEqual(shifted.map.lanes.at(-1).centerline_m[0], [7, -8, 0]);
  const sized = buildAmitSharedRightTurn(map, source, { approach: "A", exit: "D", outer, conflictsByType: true });
  const protections = sized.map.path_conflicts;
  assert.deepEqual(protections.map(row => row.vehicle_types), [
    [["car"], ["car"]], [["car"], ["motorcycle"]], [["motorcycle"], ["car"]], [["motorcycle"], ["motorcycle"]],
  ]);
  assert.deepEqual(protections[0].paths, turn.map.path_conflicts[0].paths);
  assert(protections[3].paths[0][0].end_s_m < protections[0].paths[0][0].end_s_m);
  const phase = (signal_group_id, state, tick, until_tick) => ({ signal_group_id, state, tick, until_tick, source: "synthetic" });
  const scenario = { manifest: { schema_version: "0.1", scenario_id: "right", site_id: "synthetic", coordinate_frame: { axes: "ENU", origin: null },
    step_ns: 100_000_000, duration_ticks: 300, source: { dataset: "synthetic", recording_id: "right" }, closed_loop: { model: "lane-following-v1" } },
  map: turn.map, signalIntervals: [phase("AT", "green", 0, 301), phase("AR", "red", 0, 80), phase("AR", "green", 80, 301)],
  arrivals: [{ id: "turn", type: "car", tick: 1, start_lane_id: "outer", end_lane_id: turn.exitLaneId, desired_mps: 6, entry_front_s_m: 13 },
    { id: "through", type: "motorcycle", tick: 9, start_lane_id: "outer", end_lane_id: "east", desired_mps: 6, entry_front_s_m: 13 }] };
  for (const candidate of [scenario, { ...scenario, map: sized.map }]) {
    const world = new CorridorWorld();
    world.reset(candidate);
    const passes = [];
    for (let tick = 1; tick <= 300; tick++) passes.push(...world.step().events.filter(event => event.type === "signal_pass"));
    assert.deepEqual(passes.map(({ agent_id, signal_group_id }) => [agent_id, signal_group_id]), [["turn", "AR"], ["through", "AT"]]);
    assert(passes[0].tick > 80);
    assert(passes[1].tick > passes[0].tick);
  }
  const report = compareAmitTurnConflictStress(scenario, { ...scenario, map: sized.map }, { movementId: turn.movementId, multiplier: 3, scope: "right" });
  assert.equal(report.requested, 4);
  assert.equal(report.right_turn_requested, 3);
  for (const arm of [report.uniform, report.typed]) {
    assert.equal(arm.completed + arm.in_network + arm.pending, 4);
    assert.equal(arm.right_turn.completed + arm.right_turn.in_network + arm.right_turn.pending, 3);
    assert.equal(arm.footprints.unique_vehicle_pairs, 0);
  }
  assert.equal(scenario.arrivals.length, 2);
  assert.throws(() => compareAmitTurnConflictStress(scenario, { ...scenario, map: shifted.map },
    { movementId: turn.movementId, multiplier: 2, scope: "all" }), /same map geometry/i);
});

test("a movement speed cap previews its own approach and releases after the rear clears", () => {
  const lane = (id, points, successors = []) => ({ id, centerline_m: points, successors, allowed_types: ["car"] });
  const map = { topology_version: "connected-3d-v1", lanes: [lane("in", [[0, 0, 0], [60, 0, 0]], ["out"]),
    lane("out", [[80, 0, 0], [140, 0, 0]])], movements: [{ id: "slow", incoming_lane_id: "in", outgoing_lane_id: "out",
    path_m: [[60, 0, 0], [80, 0, 0]], speed_limit_mps: 6 }], stop_lines: [], signal_groups: [] };
  const manifest = { schema_version: "0.1", scenario_id: "turn-speed", site_id: "test", coordinate_frame: { axes: "ENU", origin: null },
    step_ns: 100_000_000, duration_ticks: 500, source: { dataset: "synthetic", recording_id: "test" }, closed_loop: { model: "lane-following-v1" } };
  const arrivals = [{ id: "car", type: "car", tick: 1, start_lane_id: "in", end_lane_id: "out", desired_mps: 13,
    entry_speed_mps: 10, entry_front_s_m: 10 }];
  const world = new CorridorWorld();
  world.reset({ manifest, map, arrivals });
  const ranges = { approaching: [], movement: [], after: [] };
  for (let step = 1; step <= manifest.duration_ticks; step++) {
    const snapshot = world.step().observation.agents[0];
    if (!snapshot) continue;
    const speed = Math.hypot(...snapshot.velocity_mps);
    if (snapshot.position_m[0] < 40) ranges.approaching.push(speed);
    if (snapshot.movement_id) ranges.movement.push(speed);
    if (snapshot.position_m[0] > 96) ranges.after.push(speed);
  }
  assert(Math.max(...ranges.approaching) > 8);
  assert(ranges.movement.length > 0 && Math.max(...ranges.movement) <= 6 + 1e-8);
  assert(Math.max(...ranges.after) > 8);
  map.movements[0].speed_limit_mps = -1;
  assert.throws(() => world.reset({ manifest, map, arrivals }), /movement speed limit/i);
});

test("turn speed calibration uses trip medians within fully observed turns", () => {
  const observer = createAmitTurnSpeedObserver(() => true);
  const actor = (id, type, speed) => ({ id, type, valid: true, velocity_mps: [speed, 0, 0] });
  for (const [tick, speeds] of [[0, [12, 10, 1]], [1, [2, 8, 1]], [2, [4, 8, 1]], [3, [6, 3, 1]], [4, [10, 3, 1]]]) {
    observer.observe({ time_ns: tick * 1e9, agents: [actor("bike", "motorcycle", speeds[0]), actor("auto", "car", speeds[1]),
      actor("incomplete", "car", speeds[2])] });
  }
  const passage = (agent_id, type, line_id, seconds) => ({ agent_id, type, line_id, time_ns: seconds * 1e9 });
  const report = observer.result([passage("bike", "motorcycle", "stop", 0.8), passage("bike", "motorcycle", "exit", 3.2),
    passage("auto", "car", "stop", 0.5), passage("auto", "car", "exit", 2.1), passage("incomplete", "car", "stop", 0.1)]);
  assert.equal(report.all.trips, 2);
  assert.equal(report.all.samples, 5);
  assert.equal(report.all.median_of_trip_medians_mps, 6);
  assert.equal(report.all.stop_to_exit_p50_s, 2);
  assert.equal(report.by_type.motorcycle.median_of_trip_medians_mps, 4);
  assert.equal(report.by_type.car.median_of_trip_medians_mps, 8);
});

test("turn travel distance clips to the two gates and refuses a missing interior sample", () => {
  const stop = { id: "stop", line_m: [[0, 1, 0], [0, -3, 0]], direction_xy: [1, 0] };
  const exit = { id: "exit", line_m: [[1.5, -6, 0], [7.5, -6, 0]], direction_xy: [0, -1] };
  const front = agent => agent.position_m.slice(0, 2);
  const detector = createDirectedLineObserver([stop, exit], { captureLineFraction: true, front });
  const observer = createAmitTurnSpeedObserver(() => true, { front, stop, exit });
  const positions = [[-1, 0], [1, 0], [3, 0], [3, 0], [3, -4], [3, -8]];
  const actor = (id, position, speed) => ({ id, type: "car", valid: true, velocity_mps: [speed, 0, 0], position_m: [...position, 0] });
  for (const [tick, position] of positions.entries()) {
    const frame = { tick, time_ns: tick * 1e9, agents: [actor("continuous", position, 2 + tick), ...(tick === 2 ? [] : [actor("gap", position, 2 + tick)])] };
    detector.observe(frame);
    observer.observe(frame);
  }
  const records = detector.result();
  assert.deepEqual(records.map(row => row.line_fraction), [0.25, 0.25, 0.25, 0.25]);
  const report = observer.result(records);
  assert.equal(report.all.trips, 2);
  assert.equal(report.all.continuous_path_trips, 1);
  assert.equal(report.all.stop_to_exit_path_p50_m, 9);
  assert.equal(report.all.stop_fraction_p50, 0.25);
  assert.equal(report.all.exit_fraction_p50, 0.75);
  assert.deepEqual(report.all.gate_speeds, { stop: { trips: 2, p50_mps: 2.5 }, exit: { trips: 2, p50_mps: 6.5 } });
  assert.deepEqual(report.all.path_thirds, [
    { trips: 1, duration_p50_s: 1.5, front_speed_p50_mps: 2 },
    { trips: 1, duration_p50_s: 1.75, front_speed_p50_mps: 3 / 1.75 },
    { trips: 1, duration_p50_s: 0.75, front_speed_p50_mps: 4 },
  ]);
});
