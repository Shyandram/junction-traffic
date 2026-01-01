import assert from "node:assert/strict";
import test from "node:test";
import { createYingcaiScenario, loadYingcaiInputs, readYingcaiPeriod, runYingcai } from "./yingcai-turn-demand.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createLaneNetwork } from "./road-map.mjs";

const data = await loadYingcaiInputs();

test("reads both one-hour PCU tables and rejects corrupt or unitless inputs", () => {
  const am = readYingcaiPeriod(data.counts, "am");
  const pm = readYingcaiPeriod(data.counts, "pm");
  assert.deepEqual([am.total, pm.total], [5957, 5827]);
  assert.deepEqual([am.window, pm.window], [["07:45", "08:45"], ["17:30", "18:30"]]);
  assert.equal(am.turns.length, 22);
  assert.deepEqual(am.turns.filter(row => row.inlet === "a-slow").map(row => [row.outlet, row.pcu]),
    [["d", 21], ["c-slow", 1114], ["c-fast", 28]]);
  assert.throws(() => readYingcaiPeriod({ ...data.counts, unit: "vehicles" }, "am"), /PCU/);
  const changed = structuredClone(data.counts);
  changed.movements[0][2]++;
  assert.throws(() => readYingcaiPeriod(changed, "am"), /margin/);
  changed.movements[1] = changed.movements[0];
  assert.throws(() => readYingcaiPeriod(changed, "am"), /duplicate/i);
});

test("compiles all movements and holds the arrival schedule fixed across signal plans", () => {
  for (const period of ["am", "pm"]) {
    const fixed = createYingcaiScenario(data, period, "arterial-first");
    const weighted = createYingcaiScenario(data, period, "volume-weighted");
    const parallel = createYingcaiScenario(data, period, "parallel-through");
    assert.deepEqual(fixed.scenario.map, weighted.scenario.map);
    assert.deepEqual(fixed.scenario.map, parallel.scenario.map);
    assert.deepEqual(fixed.scenario.arrivals, weighted.scenario.arrivals);
    assert.deepEqual(fixed.scenario.arrivals, parallel.scenario.arrivals);
    assert.notDeepEqual(fixed.scenario.signalIntervals, weighted.scenario.signalIntervals);
    assert.equal(fixed.scenario.manifest.generation.observed_signal_phases, false);
    assert.equal(parallel.scenario.manifest.generation.cycle_seconds, 180);
    const firstParallelGroups = new Set(parallel.scenario.signalIntervals.filter(row => row.state === "green" && row.tick === 0)
      .map(row => row.signal_group_id));
    assert.deepEqual(firstParallelGroups, new Set(["a-through", "c-through"]));
    const openMovements = new Set(parallel.scenario.map.signal_groups.filter(row => firstParallelGroups.has(row.id))
      .flatMap(row => row.movement_ids));
    assert.equal(openMovements.size, 8);
    assert(parallel.scenario.map.movements.filter(row => openMovements.has(row.id)).every(row =>
      row.conflict_movement_ids.every(id => !openMovements.has(id))));
    const network = createLaneNetwork(fixed.scenario.map);
    const { arrivals } = fixed.scenario;
    assert.equal(arrivals.length, fixed.period.total);
    assert.equal(new Set(arrivals.map(row => row.id)).size, arrivals.length);
    const counts = new Map();
    for (const row of arrivals) {
      assert(row.tick > 0 && row.tick < 36000 && row.type === "car");
      assert(network.allowsRoute(row.route_lane_ids, row.type));
      const key = `${row.start_lane_id.split(":")[0]}>${row.end_lane_id.split(":")[0]}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    assert.deepEqual(counts, new Map(fixed.period.turns.map(row => [row.id, row.pcu])));
  }
  const dataWithoutWay = { ...data, osm: { ...data.osm, elements: data.osm.elements.filter(row => row.id !== 918046854) } };
  assert.throws(() => createYingcaiScenario(dataWithoutWay, "am", "arterial-first"), /918046854/);
});

test("an isolated probe completes every observed turn through its own signal group", () => {
  const { scenario, period } = createYingcaiScenario(data, "am", "arterial-first");
  const arrivals = period.turns.map(({ id }, i) => ({ ...scenario.arrivals.find(row => row.id === `${id}#1`), tick: 1 + i * 1800 }));
  const world = new CorridorWorld();
  world.reset({ ...scenario, arrivals });
  const passed = new Map(), completed = new Set();
  let frame;
  do {
    frame = world.step();
    for (const event of frame.events) {
      if (event.type === "signal_pass") passed.set(event.agent_id, event);
      if (event.type === "despawn" && event.reason === "route_completed") completed.add(event.agent_id);
    }
  } while (!frame.done && completed.size < arrivals.length);
  for (const row of arrivals) {
    assert(completed.has(row.id), row.id);
    assert.equal(passed.get(row.id)?.movement_id, row.route_lane_ids.join(">"));
    assert.equal(passed.get(row.id)?.signal_group_id.split("-")[0], row.id[0]);
  }
});

test("protected discharge leaves demand, geometry and signals unchanged and opts in aligned straight movements", () => {
  const fixed = createYingcaiScenario(data, "am", "arterial-first");
  const { scenario } = createYingcaiScenario(data, "am", "arterial-first", undefined, "protected");
  assert.deepEqual(scenario.arrivals, fixed.scenario.arrivals);
  assert.deepEqual(scenario.signalIntervals, fixed.scenario.signalIntervals);
  const enabled = scenario.map.movements.filter(row => row.allow_concurrent_followers);
  assert(enabled.length >= 8);
  assert(enabled.every(row => row.incoming_lane_id.split(":")[0].slice(1) === row.outgoing_lane_id.split(":")[0].slice(1)));
  for (const row of enabled) delete row.allow_concurrent_followers;
  assert.deepEqual(scenario.map, fixed.scenario.map);
});

test("reconciles the simulated hour with a separate drain and checks inter-lane contact", { timeout: 120000 }, () => {
  const input = createYingcaiScenario(data, "am", "arterial-first");
  const report = runYingcai(input);
  assert.equal(report.requested_pcu, 5957);
  assert(report.crossed_during_window > 0 && report.crossed_after_window > 0);
  assert.equal(report.requested_pcu, report.crossed_during_window + report.crossed_after_window + report.not_crossed_at_end);
  assert.equal(report.requested_pcu, report.completed_trips + report.active_at_end + report.waiting_to_enter_at_end);
  assert.equal(report.footprints.overlapping_frames, 0);
  assert.equal(report.footprints.swept_actors.overlapping_intervals, 0);
  assert.equal(report.movements.length, 22);
  assert(report.movements.every(row => row.crossed_during_window <= row.pcu));
  assert.equal(report.inlets["a-fast"].survey_pcu, 1007);
  assert.equal(report.outlets["b"].survey_pcu, 1180);
  assert.match(report.trace_sha256, /^[a-f0-9]{64}$/);
});
