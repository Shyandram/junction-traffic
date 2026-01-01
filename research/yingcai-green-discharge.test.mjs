import assert from "node:assert/strict";
import test from "node:test";
import { measureGreenHeadways, prepareGreenDischarge } from "./yingcai-green-discharge.mjs";
import { loadYingcaiInputs } from "./yingcai-turn-demand.mjs";

test("successive passages count within the same green window and stay separated by lane", () => {
  const signals = [{ signal_group_id: "A", tick: 0, until_tick: 100, state: "green" },
    { signal_group_id: "A2", tick: 0, until_tick: 100, state: "green" },
    { signal_group_id: "A", tick: 150, until_tick: 350, state: "green" }];
  const arrivals = [300, 180, 85, 21, 50, 150].map((tick, index) => ({ tick, inlet: index === 4 ? "second" : "first",
    signal: index === 2 ? "A2" : "A" }));
  const result = measureGreenHeadways(arrivals, signals, 0.1);
  assert.deepEqual(result.pooled, { pairs: 2, p10_s: 6.4, median_s: 6.4, p90_s: 12 });
  assert.deepEqual(result.by_lane.second, { pairs: 0, p10_s: null, median_s: null, p90_s: null });
});

test("following and accounting preserve timing and demand, while rolling-entry variants share the same input speed", async () => {
  const data = await loadYingcaiInputs();
  const base = prepareGreenDischarge(data, "am", "baseline");
  const following = prepareGreenDischarge(data, "am", "following");
  const credit = prepareGreenDischarge(data, "am", "exit-credit");
  const geometric = prepareGreenDischarge(data, "am", "geometric-clearance");
  const rolling = prepareGreenDischarge(data, "am", "rolling-request");
  const adaptive = prepareGreenDischarge(data, "am", "adaptive-entry");
  assert.deepEqual(base.scenario.arrivals, following.scenario.arrivals);
  assert.deepEqual(base.scenario.arrivals, credit.scenario.arrivals);
  assert.deepEqual(base.scenario.signalIntervals, credit.scenario.signalIntervals);
  assert.equal(following.scenario.manifest.closed_loop.leader_headway_s, 1);
  const { geometric_movement_clearance, ...candidateMap } = geometric.scenario.map;
  assert.equal(geometric_movement_clearance, true);
  assert.deepEqual(candidateMap, following.scenario.map);
  assert.deepEqual(geometric.scenario.arrivals, following.scenario.arrivals);
  assert.deepEqual(geometric.scenario.signalIntervals, following.scenario.signalIntervals);
  assert.equal(credit.scenario.map.movements.filter(row => row.credit_committed_exit_occupancy).length, 11);
  assert.deepEqual(rolling.scenario.arrivals, adaptive.scenario.arrivals);
  assert(adaptive.scenario.arrivals.every(row => row.entry_speed_mps === row.desired_mps));
  assert.equal(adaptive.scenario.manifest.closed_loop.admission, "adaptive-queued-v1");
});
