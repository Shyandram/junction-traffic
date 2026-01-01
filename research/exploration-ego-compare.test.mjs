import assert from "node:assert/strict";
import test from "node:test";

import { createExplorationTrial, HybridCorridorWorld } from "./exploration-corridor.mjs";
import { createWaveDemand, waveCount } from "./exploration-ego.mjs";
import { compareT2Runs, egoFullMicroScenario, runEgoComparison } from "./exploration-ego-compare.mjs";

const TEN_KM = { seed: 1, ego: { entryTick: 800, routeChunks: 25, timeLimitTicks: 18_000 } };

test("T2 preloads the complete route and retains the fixed terminal", () => {
  const trial = createExplorationTrial({ ...TEN_KM, ego: { ...TEN_KM.ego, unload: false, preload: true } });
  assert.equal(trial.chunks.length, 31);
  assert.equal(trial.chunks[0].index, -2);
  assert.equal(trial.chunks.at(-1).index, 28);
  const world = new HybridCorridorWorld();
  assert.equal(world.reset(trial).exploration.loaded_chunks, 31);
  const fallback = createExplorationTrial({ ...TEN_KM, ego: { ...TEN_KM.ego, routeChunks: 26, unload: false, preload: true } });
  assert.equal(fallback.chunks.length, 31);
  assert.equal(fallback.ego.mesoAheadChunks, 1);
});

test("every completed trip crosses each detector once", () => {
  const trial = createExplorationTrial({ ...TEN_KM, ego: { ...TEN_KM.ego, entryTick: 3_000, unload: false, preload: true } });
  const crossed = new Map();
  const world = new HybridCorridorWorld({ onDetectorCrossing({ chunkIndex, agentId, tick }) {
    const rows = crossed.get(agentId) ?? [];
    rows.push({ chunkIndex, tick });
    crossed.set(agentId, rows);
  } });
  world.reset(trial);
  const completed = new Set();
  while (!world.done) {
    for (const event of world.step().events) if (event.type === "network_exit") completed.add(event.agent_id);
  }
  const expected = [5, 10, 15, 20];
  assert.ok(completed.size > 0);
  for (const id of completed) assert.deepEqual(crossed.get(id).map(row => row.chunkIndex), expected, id);
  const bins = Object.fromEntries(expected.map(index => [index, []]));
  for (const rows of crossed.values()) {
    for (const { chunkIndex, tick } of rows) {
      const bin = Math.floor((tick - 1) / trial.ego.binTicks);
      while (bins[chunkIndex].length <= bin) bins[chunkIndex].push(0);
      bins[chunkIndex][bin]++;
    }
  }
  assert.deepEqual(world.detectorCounts(), bins);
});

// One hybrid run of the T2 trial with every observable the detector and demand checks need. After each step the
// conservation identity is asserted: the crossings at detector c equal the trips located at chunk >= c (R15 detectors).
function observeHybridRun(options) {
  const trial = createExplorationTrial({ ...TEN_KM, ...options, ego: { ...TEN_KM.ego, ...options.ego, unload: false, preload: true } });
  const crossed = new Map();
  const world = new HybridCorridorWorld({ onDetectorCrossing({ chunkIndex, agentId, tick }) {
    const rows = crossed.get(agentId) ?? [];
    rows.push({ chunkIndex, tick });
    crossed.set(agentId, rows);
  } });
  world.reset(trial);
  const detectors = [5, 10, 15, 20];
  const chunkOf = laneId => {
    const info = trial.sectionInfo.get(laneId);
    assert.ok(info, `${laneId} is a corridor lane`);
    return trial.chunks[info.ordinal].index;
  };
  const arrivals = [];
  const exits = [];
  let last, steps = 0, checkedSteps = 0;
  while (!world.done) {
    last = world.step();
    steps++;
    for (const event of last.events) {
      if (event.type === "network_arrival") arrivals.push({ id: event.agent_id, type: event.agent_type, tick: event.tick });
      if (event.type === "network_exit") exits.push(event);
    }
    const { agents } = last.observation;
    const x = last.observation.exploration;
    // Every trip behind the detector is at its chunk: micro agents by lane, meso trips by section, micro pending at the
    // window start, handed-off trips and downstream waiters at the first chunk after the window, finished trips beyond all.
    const at = [...agents.map(agent => chunkOf(agent.lane_id))];
    for (const section of [...x.upstream.sections, ...x.downstream.sections]) at.push(...Array(section.occupancy).fill(chunkOf(section.id)));
    at.push(...Array(x.micro_pending).fill(x.window_indexes[0]));
    at.push(...Array(x.in_transfer + x.downstream.pending).fill(x.window_indexes.at(-1) + 1));
    at.push(...Array(x.completed).fill(Infinity));
    for (const index of detectors) {
      const crossings = [...crossed.values()].reduce((sum, rows) => sum + rows.filter(row => row.chunkIndex === index).length, 0);
      assert.equal(crossings, at.filter(chunk => chunk >= index).length, `detector ${index} at tick ${last.observation.tick}`);
    }
    checkedSteps++;
  }
  return { trial, world, crossed, arrivals, exits, last, steps, checkedSteps };
}

test("every agent's detector crossings are contiguous and conserved against trip positions at every tick", () => {
  for (const options of [{ ego: { entryTick: 800 } }, { closure: true, ego: { entryTick: 3_000 } }]) {
    const { crossed, steps, checkedSteps } = observeHybridRun(options);
    assert.equal(checkedSteps, steps);
    assert.ok(crossed.size > 100);
    // Includes agents still upstream or in micro at the end: deleting the upstream-transfer or micro-departure recording
    // leaves their crossing lists with a gap or missing first detector.
    for (const [id, rows] of crossed) {
      assert.deepEqual(rows.map(row => row.chunkIndex), [5, 10, 15, 20].slice(0, rows.length), id);
      for (let i = 1; i < rows.length; i++) assert.ok(rows[i].tick > rows[i - 1].tick, id);
    }
    const deepest = [...crossed.values()].map(rows => rows.length);
    assert.ok(deepest.some(length => length === 4) && deepest.some(length => length > 0 && length < 4));
  }
});

test("the hybrid arm requests the full-micro arm's demand and exits at the shared terminal", () => {
  const options = { closure: true, ego: { entryTick: 3_000 } };
  const { trial, last, arrivals, exits } = observeHybridRun(options);
  const scenario = egoFullMicroScenario(trial);
  const reference = new Map(scenario.arrivals.filter(row => row.id !== trial.ego.id).map(row => [row.id, row]));
  assert.ok(arrivals.length > 100);
  for (const { id, type, tick } of arrivals) {
    const row = reference.get(id);
    assert.ok(row, `${id} is a full-micro arrival`);
    assert.deepEqual({ id, type, tick }, { id: row.id, type: row.type, tick: row.tick });
  }
  // The hybrid requests exactly the full-micro list up to its last requested tick (no skipped or extra trip).
  const through = arrivals.at(-1).tick;
  assert.deepEqual(arrivals.map(row => row.id), [...reference.values()].filter(row => row.tick <= through).map(row => row.id));
  assert.ok(exits.length > 0);
  const terminal = trial.sections.at(-1).id;
  for (const exit of exits) {
    const row = reference.get(exit.agent_id);
    assert.deepEqual({ type: exit.agent_type, request_tick: exit.request_tick }, { type: row.type, request_tick: row.tick });
    assert.equal(row.end_lane_id, terminal);
  }
  assert.equal(last.observation.exploration.loaded_chunks, 31);
  assert.equal(last.observation.exploration.downstream.sections.at(-1).id, terminal);
});

test("the comparator is deterministic and T2 fields are finite at seed 1", () => {
  const result = runEgoComparison(TEN_KM);
  assert.deepEqual(runEgoComparison(TEN_KM), result);
  assert.equal(result.t2.fallback_entry, false);
  assert.equal(result.t2.detector_span_complete, true);
  assert.equal(result.t2.all_trip_bias, null);
  assert.ok(Number.isFinite(result.t2.ego_error));
  assert.deepEqual(Object.keys(result.t2.flow_wape), ["5", "10", "15", "20"]);
  assert.ok(Object.values(result.t2.flow_wape).every(Number.isFinite));
});

test("both T2 arms share terminal, demand and destinations", () => {
  const trial = createExplorationTrial({ ...TEN_KM, closure: true, ego: { ...TEN_KM.ego, unload: false, preload: true } });
  const scenario = egoFullMicroScenario(trial);
  const first = trial.sections[0].id;
  const terminal = trial.sections.at(-1).id;
  assert.deepEqual(scenario.map, trial.map);
  assert.deepEqual(scenario.closures, [trial.restrictions]);
  assert.equal(trial.chunks.at(-1).main.entry_lane_id, terminal);
  assert.deepEqual(scenario.map.lanes.find(lane => lane.id === terminal).successors, []);
  const demand = createWaveDemand({ seed: TEN_KM.seed, fromWave: 0, toWave: waveCount(trial.ego.timeLimitTicks) });
  const { id, entryTick } = trial.ego;
  assert.deepEqual(scenario.arrivals.filter(row => row.id !== id), demand.map(({ id, type, request_tick, desired_mps }) => ({
    id, type, tick: request_tick, desired_mps, start_lane_id: first, end_lane_id: terminal,
  })));
  assert.deepEqual(scenario.arrivals.find(row => row.id === id), { id, type: "car", tick: entryTick, desired_mps: 13,
    start_lane_id: trial.chunks[2].main.entry_lane_id, end_lane_id: trial.egoRoute.goalLaneId });
});

test("T2 rejects configurations that change its unload or preload controls", () => {
  assert.throws(() => runEgoComparison({ ...TEN_KM, ego: { ...TEN_KM.ego, unload: true } }), /unload: false/);
  assert.throws(() => runEgoComparison({ ...TEN_KM, ego: { ...TEN_KM.ego, preload: false } }), /preload: true/);
});

// compareT2Runs on hand-made crossing lists. Bins are binTicks wide from the hybrid spawn to the full-micro goal inclusive.
const BIN = { binTicks: 10, stepS: 0.5 };
const crossings = (chunkIndex, ...ticks) => ticks.map(tick => ({ chunkIndex, tick }));

test("compareT2Runs bins from the hybrid spawn to the micro goal and gives an absolute WAPE, ego error and bias", () => {
  const micro = { spawn: 90, goal: 300, travel: [20, 20], crossings: [
    ...crossings(5, 99, 100, 105, 110, 300), ...crossings(10, 150), ...crossings(15, 120, 121) ] };
  const hybrid = { spawn: 100, goal: 300, travel: [10, 20], crossings: [
    ...crossings(5, 99, 100, 101, 102, 110, 301), ...crossings(10, 150), ...crossings(15, 120, 121) ] };
  const { hybrid: h, full_micro: m, t2 } = compareT2Runs(hybrid, micro, [5, 10, 15], BIN);
  // Bins start at tick 100: tick 99 is outside, 100..109 is bin 0, 110 opens bin 1, and the goal tick 300 is bin 20.
  assert.equal(m.detectors[5].length, 21);
  assert.deepEqual([m.detectors[5][0], m.detectors[5][1], m.detectors[5][20]], [2, 1, 1]);
  assert.deepEqual([h.detectors[5][0], h.detectors[5][1], h.detectors[5][20]], [3, 1, 0]);
  assert.equal(h.detectors[5].reduce((a, b) => a + b), 4);
  // |3-2| + |1-1| + |0-1| = 2 over 4 micro crossings; a signed numerator would give 0.
  assert.deepEqual(t2.flow_wape, { 5: 0.5, 10: 0, 15: 0 });
  assert.equal(h.ego_travel_s, 100);
  assert.equal(m.ego_travel_s, 105);
  assert.equal(t2.ego_error, 5 / 105);
  assert.equal(h.all_trip_mean_travel_s, 7.5);
  assert.equal(m.all_trip_mean_travel_s, 10);
  assert.equal(t2.all_trip_bias, -0.25);
  assert.equal(t2.detector_span_complete, true);
  assert.equal(t2.pass_a, true);
  assert.equal(t2.pass_b, false);
});

test("compareT2Runs gives WAPE null and pass_b false for an incomplete span or a detector with no micro crossings", () => {
  const micro = { spawn: 90, goal: 300, travel: [], crossings: crossings(5, 100, 110) };
  const same = { spawn: 100, goal: 300, travel: [], crossings: crossings(5, 100, 110) };
  assert.equal(compareT2Runs(same, micro, [5], BIN).t2.pass_b, true);
  assert.equal(compareT2Runs(same, micro, [5], BIN).t2.all_trip_bias, null);
  // The hybrid ends before the micro goal.
  const early = compareT2Runs({ ...same, goal: 299 }, micro, [5], BIN).t2;
  assert.deepEqual([early.detector_span_complete, early.flow_wape[5], early.pass_b], [false, null, false]);
  // The hybrid spawns after the micro goal: nothing in common.
  const late = compareT2Runs({ ...same, spawn: 301, goal: 400 }, micro, [5], BIN).t2;
  assert.deepEqual([late.detector_span_complete, late.flow_wape[5], late.pass_b], [false, null, false]);
  // A detector with no micro crossings has no WAPE, and one such detector fails the whole gate.
  const empty = compareT2Runs(same, micro, [5, 10], BIN).t2;
  assert.deepEqual(empty.flow_wape, { 5: 0, 10: null });
  assert.equal(empty.pass_b, false);
  assert.equal(empty.detector_span_complete, true);
});

test("compareT2Runs passes exactly at the 5% ego-error and 10% WAPE gates and fails just above", () => {
  const micro = (count) => ({ spawn: 10, goal: 210, travel: [], crossings: crossings(5, ...Array(count).fill(10)) });
  const hybrid = (goal, count) => ({ spawn: 10, goal: goal, travel: [], crossings: crossings(5, ...Array(count).fill(10)) });
  const gates = { binTicks: 10, stepS: 1 };
  // Micro ego travel is 200 s. Hybrid 210 s is 5%; 20 micro crossings against 22 is 10% and against 21 is 5%.
  const edge = compareT2Runs(hybrid(220, 22), micro(20), [5], gates).t2;
  assert.deepEqual([edge.ego_error, edge.flow_wape[5], edge.pass_a, edge.pass_b], [0.05, 0.1, true, true]);
  const low = compareT2Runs(hybrid(220, 21), micro(20), [5], gates).t2;
  assert.deepEqual([low.flow_wape[5], low.pass_b], [0.05, true]);
  const egoOver = compareT2Runs(hybrid(221, 22), micro(20), [5], gates).t2;
  assert.deepEqual([egoOver.pass_a, egoOver.pass_b], [false, true]);
  const flowOver = compareT2Runs(hybrid(220, 23), micro(20), [5], gates).t2;
  assert.deepEqual([flowOver.pass_a, flowOver.pass_b], [true, false]);
});
