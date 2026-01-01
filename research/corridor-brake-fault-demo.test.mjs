import assert from "node:assert/strict";
import test from "node:test";

import { compareBrakeFault, createBrakeFaultReplay } from "./corridor-brake-fault-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

test("a physical front brake limitation changes stopping distance and following traffic under identical commands", () => {
  const { baseline, limited, brake_tick, clear_tick, step_ns } = compareBrakeFault();
  assert(limited.stopping_distance_m > baseline.stopping_distance_m * 1.15);
  assert(limited.stop_tick > baseline.stop_tick);
  assert.notEqual(limited.follower.exit_tick, baseline.follower.exit_tick);
  for (const arm of [baseline, limited]) {
    assert(arm.follower.minimum_gap_m > 0);
    assert(arm.follower.first_slow_tick >= brake_tick && arm.follower.first_slow_tick < arm.stop_tick);
    assert(arm.follower.exit_tick > clear_tick);
    assert.equal(arm.contact_count, 0);
  }
  assert(baseline.adjacent_exit_tick > 0);
  assert.equal(limited.adjacent_exit_tick, baseline.adjacent_exit_tick);
  assert.deepEqual(baseline.faults, []);
  assert.equal(limited.faults.length, 1);
  assert.equal(limited.faults[0].fault_time_ns, (brake_tick - 1) * step_ns + 150_000_000);
  assert.equal(limited.faults[0].detected_time_ns, (brake_tick + 1) * step_ns);
  assert.equal(limited.faults[0].kind, "brake_limited");
  assert.equal(limited.faults[0].source, "scenario");
  assert.deepEqual(limited.component, { id: "brake-front", kind: "brake", state: "impaired",
    sources: ["scenario"], fault_ids: ["front-brake-limited"], remaining_function: 0.3 });
});

test("the recorded physical actions rerun deterministically without invoking the physics producer", () => {
  const { scenario, actions } = createBrakeFaultReplay("brake-limited");
  const run = () => {
    const world = new CorridorWorld();
    world.reset(scenario);
    return actions.map(action => world.step(action));
  };
  assert.deepEqual(run(), run());
});
