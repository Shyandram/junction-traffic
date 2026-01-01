import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { createExplorationTrial, HybridCorridorWorld, runExplorationComparison } from "./exploration-corridor.mjs";

test("preserves trip identity across both scales and blocks the micro exit while the far section is closed", () => {
  const trial = createExplorationTrial();
  const world = new HybridCorridorWorld();
  world.reset(trial);
  const journeys = new Map();
  let blocked = false;
  let result;
  do {
    result = world.step();
    const state = result.observation.exploration;
    const move = result.events.filter(event => event.type === "scale_transfer");
    for (const event of move) {
      assert.equal(trial.demand.find(trip => trip.id === event.agent_id)?.type, event.agent_type);
      if (!journeys.has(event.agent_id)) journeys.set(event.agent_id, []);
      journeys.get(event.agent_id).push(event.direction);
    }
    if (state.downstream_closed) {
      assert(!move.some(event => event.direction === "micro_to_meso"));
      if (result.observation.agents.some(agent => agent.wait_reason === "boundary_queue")) blocked = true;
    }
    assert.equal(state.requested, state.completed + state.upstream.pending + state.upstream.in_sections +
      state.downstream.pending + state.downstream.in_sections + state.micro_active + state.micro_pending + state.in_transfer);
  } while (!result.done);
  assert(blocked);
  assert.equal(journeys.size, trial.demand.length);
  for (const passed of journeys.values()) assert.deepEqual(passed, ["meso_to_micro", "micro_to_meso"]);
  assert.equal(result.observation.exploration.completed, trial.demand.length);
});

test("compares reproducible closed and open runs, preserving all trips and active micro scope", () => {
  const first = runExplorationComparison(createExplorationTrial());
  assert.deepEqual(runExplorationComparison(createExplorationTrial()), first);
  assert.deepEqual(first.hybrid.completed_by_type, first.full_micro.completed_by_type);
  assert.equal(first.hybrid.completed, first.requested);
  assert(first.hybrid.closure_queue_peak > 1);
  assert(first.full_micro.closure_queue_peak > 1);
  assert(first.hybrid.peak_micro_agents < first.full_micro.peak_micro_agents);
  const open = runExplorationComparison(createExplorationTrial({ closure: false }));
  assert.equal(open.hybrid.completed, open.requested);
  assert.equal(open.hybrid.closure_queue_peak, 0);
  assert(open.hybrid.travel_time.mean_s < first.hybrid.travel_time.mean_s);
});

test("the offline CLI generates far-away chunks and rejects a window without upstream sections", () => {
  const run = args => spawnSync(process.execPath, ["research/exploration-cli.mjs", ...args], { encoding: "utf8" });
  const chunk = run(["--seed", "47", "--chunk=-100000"]);
  assert.equal(chunk.status, 0, chunk.stderr);
  assert.equal(JSON.parse(chunk.stdout).ports.west.position_m[0], -40_000_000);
  const invalid = run(["--from=-5", "--chunks", "11", "--micro-from=-5"]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /upstream.*downstream/i);
  const invalidMove = run(["--move", "two:-2"]);
  assert.equal(invalidMove.status, 1);
  assert.match(invalidMove.stderr, /TICK:INDEX/);
});

test("moving and revisiting the microscopic window preserves FIFO and the closure across scales", () => {
  const windowMoves = [{ tick: 2750, micro_from: -1 }, { tick: 4000, micro_from: -3 }, { tick: 5200, micro_from: -2 }];
  const trial = createExplorationTrial({ windowMoves });
  const world = new HybridCorridorWorld();
  assert.deepEqual(world.reset(trial).exploration.window_indexes, [-2, -1, 0, 1]);
  const shifts = [];
  const finished = [];
  const originalRequests = new Map(trial.demand.map(row => [row.id, row.request_tick]));
  const restrictedId = trial.restrictions.lane_id;
  let result;
  do {
    result = world.step();
    const { exploration: state, tick, agents, closed_lane_ids: closed } = result.observation;
    const { upstream, downstream } = state;
    assert.equal(state.requested, state.completed + upstream.pending + upstream.in_sections + downstream.pending +
      downstream.in_sections + state.micro_active + state.micro_pending + state.in_transfer);
    const active = new Set(agents.map(agent => agent.id));
    assert.equal(active.size, agents.length);
    assert(agents.every(agent => agent.request_tick === originalRequests.get(agent.id)));
    for (const event of result.events) {
      if (event.type === "window_shift") shifts.push(event);
      if (event.type === "network_exit") finished.push(event.agent_id);
      if (tick > 2560 && tick <= 4650 && event.type === "lane_enter") assert.notEqual(event.lane_id, restrictedId);
    }
    if (tick >= 3000 && tick < 4000) assert(closed.includes(restrictedId), "a promoted closure still controls its lane");
    if (tick >= 4250 && tick < 4650) assert(downstream.sections.some(section => section.id === restrictedId && section.entry_closed));
  } while (!result.done);
  assert.deepEqual(shifts.map(event => event.to_indexes[0]), [-1, -3, -2]);
  assert(shifts.every((event, at) => event.decision_tick >= windowMoves[at].tick && event.decision_tick < windowMoves[at].tick + 200));
  assert(shifts.some(event => event.to_micro > 0));
  assert(shifts.some(event => event.to_meso > 0));
  for (const event of shifts) {
    assert.equal(event.to_micro, event.to_micro_agent_ids.length);
    assert.equal(event.to_meso, event.to_meso_agent_ids.length);
    const ids = [...event.to_micro_agent_ids, ...event.to_meso_agent_ids];
    assert.equal(new Set(ids).size, ids.length);
    assert(ids.every(id => originalRequests.has(id)));
  }
  assert.deepEqual(finished, trial.demand.map(trip => trip.id));
  const report = runExplorationComparison(trial);
  assert.equal(report.hybrid.completed, 96);
  assert.deepEqual(report.hybrid.window_shifts.map(event => event.to_indexes[0]), [-1, -3, -2]);
  assert.deepEqual(runExplorationComparison(trial), report);
});

test("manual commands and scheduled window edits are validated, including conflicting decision ticks", () => {
  const trial = createExplorationTrial();
  const world = new HybridCorridorWorld();
  world.reset(trial);
  assert.throws(() => world.step({ window_index: -5 }), /microscopic window/i);
  assert.throws(() => world.step({ window_index: "-1" }), /microscopic window/i);
  const first = world.step({ window_index: -1 });
  assert.equal(first.observation.tick, 1);
  assert.deepEqual(first.observation.exploration.window_indexes, [-1, 0, 1, 2]);
  assert.equal(first.events.filter(event => event.type === "window_shift").length, 1);
  assert.throws(() => createExplorationTrial({ windowMoves: [{ tick: 95, micro_from: -2 }, { tick: 95, micro_from: -1 }] }), /window move/i);
});

test("a window change waits for a vehicle straddling its new entry seam", () => {
  const trial = createExplorationTrial({ closure: false });
  const world = new HybridCorridorWorld();
  world.reset(trial);
  const seam = -400;
  let result;
  do result = world.step();
  while (result.observation.tick < 2500 && !result.observation.agents.some(agent =>
    Math.abs(agent.position_m[0] - seam) < agent.length_m / 2 - 0.1));
  assert(result.observation.tick < 2500, "expected a footprint to straddle the seam");
  const deferred = world.step({ window_index: -1 });
  assert.equal(deferred.observation.exploration.requested_window_index, -1);
  assert.deepEqual(deferred.observation.exploration.window_indexes, [-2, -1, 0, 1]);
  assert(!deferred.events.some(event => event.type === "window_shift"));
  do result = world.step();
  while (result.observation.exploration.requested_window_index !== undefined && result.observation.tick < 2500);
  assert.deepEqual(result.observation.exploration.window_indexes, [-1, 0, 1, 2]);
  assert.equal(result.events.filter(event => event.type === "window_shift").length, 1);
});

test("two origins merge while the same junction moves through upstream, micro and downstream simulation", () => {
  const windowMoves = [{ tick: 2300, micro_from: -4 }, { tick: 3250, micro_from: 1 }, { tick: 4550, micro_from: -2 }];
  const trial = createExplorationTrial({ mergeIndex: 0, windowMoves });
  assert.equal(trial.merge.index, 0);
  const original = new Map(trial.demand.map(trip => [trip.id, trip]));
  const world = new HybridCorridorWorld();
  world.reset(trial);
  const entered = new Set();
  const completed = new Set();
  const visited = new Set();
  const crossings = new Set();
  const shifts = [];
  let waitedWhileClosed = false;
  let result;
  do {
    result = world.step();
    const { observation, events } = result;
    const state = observation.exploration;
    assert.equal(state.requested, state.completed + state.upstream.pending + state.upstream.in_sections + state.downstream.pending +
      state.downstream.in_sections + state.micro_active + state.micro_pending + state.in_transfer);
    assert(observation.agents.every(row => row.request_tick === original.get(row.id).request_tick));
    if (observation.closed_lane_ids.length && observation.agents.some(row => row.wait_reason === "closure" || row.wait_reason === "boundary_queue")) {
      waitedWhileClosed = true;
    }
    for (const event of events) {
      if (event.type === "window_shift") shifts.push(event.to_indexes[0]);
      if (event.type === "network_arrival") {
        assert(!entered.has(event.agent_id));
        entered.add(event.agent_id);
      }
      if (event.type === "merge_zone_enter" || event.type === "meso_merge_transfer") visited.add(event.approach_lane_id);
      if (event.type === "meso_merge_transfer" || (event.type === "lane_enter" && event.lane_id === trial.merge.target_lane_id)) {
        assert(!crossings.has(event.agent_id));
        crossings.add(event.agent_id);
      }
      if (event.type !== "network_exit") continue;
      assert(!completed.has(event.agent_id));
      assert.equal(event.request_tick, original.get(event.agent_id).request_tick);
      completed.add(event.agent_id);
    }
  } while (!result.done);
  assert(waitedWhileClosed);
  assert.deepEqual(shifts, [-4, 1, -2]);
  assert.deepEqual(visited, new Set(trial.merge.approach_lane_ids));
  assert.equal(completed.size, 132);
  assert.deepEqual(completed, entered);
  assert.deepEqual(completed, crossings);
  for (const source of [undefined, trial.merge.approach_lane_ids[1]]) {
    assert.deepEqual([...completed].filter(id => original.get(id).source_lane_id === source),
      trial.demand.filter(row => row.source_lane_id === source).map(row => row.id));
  }
  const report = runExplorationComparison(trial);
  assert.deepEqual(report.hybrid.completed_by_origin, { mainline: 96, ramp: 36 });
  assert.deepEqual(report.full_micro.completed_by_origin, report.hybrid.completed_by_origin);
  assert.equal(report.hybrid.merge_events.micro + report.hybrid.merge_events.meso, 132);
  assert.deepEqual(runExplorationComparison(trial), report);
});
