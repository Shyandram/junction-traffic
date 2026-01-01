import assert from "node:assert/strict";
import test from "node:test";

import { createRadarRainScenario, runRadarRainExperiment } from "./corridor-radar-rain-experiment.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { ReplayWorld } from "./replay.mjs";

test("bridge, tunnel and portal radar paths respond differently to the same scheduled rain", () => {
  const { clear, wet } = runRadarRainExperiment().cases;
  assert.deepEqual(clear.during_rain, { bridge: 200, tunnel: 200, portal: 200 });
  assert.deepEqual(wet.during_rain, { bridge: 0, tunnel: 200, portal: 200 });
  assert.deepEqual(wet.recovery_tick, { bridge: 250, tunnel: null, portal: null });
  assert.equal(wet.first_wet_echo_db.tunnel, 0);
  assert(Math.abs(wet.first_wet_echo_db.portal - 2 * 1.1320 * 100 ** 0.7177 * 0.03) < 0.001);
  assert.equal(clear.before_rain.bridge, 50);
  assert.equal(clear.after_rain.bridge, 51);
  assert.deepEqual(wet.before_rain, clear.before_rain);
  assert.deepEqual(wet.after_rain, clear.after_rain);
});

test("the same radar echoes can be recomputed from committed traffic snapshots offline", async t => {
  const scenario = createRadarRainScenario({ wet: true });
  const world = new CorridorWorld();
  const frames = [], expected = [];
  function save({ tick, agents, range_measurements, weather }) {
    frames.push({ tick, agents, events: [] });
    expected.push({ range_measurements, weather });
  }
  save(world.reset(scenario));
  let frame;
  do { frame = world.step(); save(frame.observation); } while (!frame.done);

  const replay = new ReplayWorld();
  t.after(() => replay.close());
  const playback = { ...scenario, signalIntervals: [], async *frames() { yield* frames; } };
  function compare({ tick, range_measurements, weather }) {
    assert.deepEqual({ range_measurements, weather }, expected[tick]);
  }
  compare(await replay.reset(playback));
  do { frame = await replay.step(); compare(frame.observation); } while (!frame.done);
});
