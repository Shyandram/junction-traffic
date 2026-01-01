import assert from "node:assert/strict";
import test from "node:test";

import { createAllWayStopDemoScenario, runAllWayStopDemo } from "./corridor-all-way-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

test("all-way STOP demo separates completed-stop order, right priority and unresolved ties", () => {
  const report = runAllWayStopDemo();
  const { staggered, simultaneous, "yield-right": right } = report.cases;
  assert.deepEqual(staggered.first_pulse.stop_order, ["south", "north", "east", "west"]);
  assert.deepEqual(staggered.first_pulse.pass_order, staggered.first_pulse.stop_order);
  assert.equal(new Set(simultaneous.first_pulse.actors.map(row => row.full_stop_tick)).size, 1);
  assert.equal(simultaneous.first_pulse.pass_order[0], "north");
  assert.equal(new Set(right.first_pulse.actors.map(row => row.full_stop_tick)).size, 1);
  assert.deepEqual(right.first_pulse.pass_order, ["west", "north"]);
  for (const { first_pulse, requested, completed, footprint_audit, order_invariant } of Object.values(report.cases)) {
    assert.equal(completed, requested);
    assert(order_invariant);
    assert(footprint_audit.paired_frames_checked > 0);
    assert.equal(footprint_audit.overlapping_frames, 0);
    for (const row of first_pulse.actors) {
      assert(row.full_stop_tick < row.pass_tick);
      assert(row.pass_tick <= row.movement_entry_tick);
      assert(row.movement_entry_tick < row.completion_tick);
    }
  }
  assert.deepEqual(runAllWayStopDemo(), report);
});

test("the stress fixture emits fifty repeated demand pulses over twenty simulated minutes", () => {
  const scenario = createAllWayStopDemoScenario("simultaneous", { stress: true });
  assert.equal(scenario.manifest.duration_ticks * scenario.manifest.step_ns / 1e9, 1200);
  assert.equal(scenario.arrivals.length, 200);
  assert.equal(new Set(scenario.arrivals.map(row => row.tick)).size, 50);
  assert.throws(() => createAllWayStopDemoScenario("unconfigured"), /unknown all-way stop case/i);
});

test("the earliest stopped approach waits at a blocked exit without preventing other approaches from clearing", () => {
  const scenario = createAllWayStopDemoScenario("staggered");
  scenario.map.roadside_stops = [{ id: "obstacle", type: "car", kind: "obstruction", lane_id: "south:out",
    s_m: 4, lateral_offset_m: 0, clear_tick: 160 }];
  const world = new CorridorWorld();
  world.reset(scenario);
  const stops = [], passes = [], completed = [];
  let frame;
  do {
    frame = world.step();
    for (const event of frame.events) {
      if (event.type === "stop_sign_full_stop") stops.push(event);
      if (event.type === "stop_sign_pass") passes.push(event);
      if (event.type === "despawn") completed.push(event);
    }
  } while (!frame.done);
  assert.equal(stops[0].movement_id, "south:through");
  assert.equal(passes[0].movement_id, "north:through");
  assert(passes.find(event => event.movement_id === "south:through").tick >= 160);
  assert.equal(completed.length, 4);
});
