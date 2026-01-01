import assert from "node:assert/strict";
import test from "node:test";

import { runCorridorLoadBenchmark } from "../../research/corridor-load-benchmark.mjs";
import { CorridorWorld } from "../../research/corridor-world.mjs";
import { Episode } from "../episode.mjs";
import { syncLoadScenario, withoutEgo } from "./load-scenario.mjs";

test("the synchronous load scenario runs to the end", t => {
  const { build } = syncLoadScenario({ corridors: 1 });
  const { closed_loop } = build.scenario.manifest;
  assert.equal(closed_loop.external_flow, true);
  assert.equal(closed_loop.boundary_exchange, "synchronous-v1");
  assert.deepEqual(build.scenario.arrivals, []);
  assert.deepEqual(build.limits, { durationTicks: 12_000, egoBlockedS: 180, entryCapTicks: 600 });
  assert.equal(build.ego.id, "ego");
  assert.equal(build.ego.entryTick, 300);
  assert.match(build.scenarioSha256, /^[0-9a-f]{64}$/);
  const nb = withoutEgo(build);
  assert.ok(![...nb.schedule.values()].some(input => input.arrivals?.some(row => row.id === "ego")));
  const world = new CorridorWorld();
  world.reset(structuredClone(nb.scenario));
  assert.notEqual(nb.scenarioSha256, build.scenarioSha256);
  const converted = [...nb.schedule.values()].reduce((count, input) => count + (input.arrivals?.length ?? 0), 0);
  let frame, completed = 0, peak = 0, requested = 0;
  for (let tick = 1; tick <= nb.limits.durationTicks; tick++) {
    ({ frame } = world.stepWithTrafficPolicy(nb.schedule.get(tick) ?? { target_tick: tick }, () => []));
    completed += frame.boundary.exited.length;
    requested += frame.boundary.requested.length;
    peak = Math.max(peak, frame.observation.agents.length);
  }
  assert.equal(frame.observation.tick, 12_000);
  assert.equal(frame.done, true);
  // Review M6: conservation within the conversion: every converted arrival is requested, and trips complete.
  assert.ok(converted > 0);
  assert.equal(requested, converted);
  assert.ok(completed > 0);
  // Reported next to runCorridorLoadBenchmark's, not asserted equal: boundary and scenario arrivals may admit differently.
  const reference = runCorridorLoadBenchmark({ corridors: 1, mode: "closed" }).traffic;
  t.diagnostic(`synchronous: completed ${completed}, peak agents ${peak}; benchmark: completed ` +
    `${reference.completed_by_type.car + reference.completed_by_type.motorcycle}, peak active ${reference.peak_active}`);
});

test("the ego enters", () => {
  const { build } = syncLoadScenario({ corridors: 1 });
  const reset = new Episode({ build }).reset();
  assert.equal(reset.obs.ego.id, "ego");
});
