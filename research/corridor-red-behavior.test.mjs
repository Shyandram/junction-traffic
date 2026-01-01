import assert from "node:assert/strict";
import test from "node:test";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { resolveBehaviourLegacy } from "../physics/behaviour-legacy.js";
import { compileRedEntryBehavior } from "./corridor-red-behavior.mjs";
import { createRedVehicleScenario } from "./corridor-red-vehicle-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

// G27 1b (Ruling P1b-T2f): this test file is the entry point, so it resolves JUNCTION_BEHAVIOUR_LEGACY once; its tests run
// "off" in the default suite and "pre-g27" in the legacy-switch run. Explicit "pre-g27" stays only on tests pinning a BASE
// literal.
const SWITCH = resolveBehaviourLegacy(undefined);

const clearanceSettings = { seed: 42, min_red_s: 3, clear_s: 0.5, approach_m: 12 };
const settings = { ...clearanceSettings, willingness_by_type: { motorcycle: 1 } };

function run(behavior, blocked = false) {
  const scenario = createRedVehicleScenario("compliant");
  if (behavior) scenario.manifest.closed_loop.red_entry_behavior = behavior;
  if (blocked) scenario.closures = [{ lane_id: "east", tick: 200, until_tick: 350, source: "synthetic" }];
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true });
  world.reset(scenario);
  const events = [];
  let frame;
  do {
    frame = world.step();
    events.push(...frame.events);
    audit.step(frame.observation.agents);
  } while (!frame.done);
  return { events, footprints: audit.result() };
}

test("optional red-light behavior waits for late red and preserves cross-traffic protection", () => {
  const compliant = run();
  const experimental = run(settings);
  const violations = experimental.events.filter(event => event.type === "vehicle_signal_violation");
  assert.deepEqual(run({ ...settings, willingness_by_type: { motorcycle: 0 } }), compliant);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].agent_id, "motorcycle");
  assert(violations[0].tick >= 230 && violations[0].tick < 350);
  assert.equal(violations[0].red_entry_source, "behavior");
  assert.equal(experimental.footprints.unique_vehicle_pairs, 0);
  assert.equal(run(settings, true).events.filter(event => event.type === "vehicle_signal_violation").length, 0);
  assert.deepEqual(run(settings), experimental);
  assert.throws(() => run({ ...settings, clear_s: -1 }), /red entry behavior/);
});

const rateSettings = { ...clearanceSettings, attempt_rate_per_s_by_type: { motorcycle: 0.6 } };

test("an attempt clock accrues only during eligible red time and is stable across step sizes", () => {
  function firstPermit(dt, hasSpace = () => true) {
    const redStart = Math.round(1 / dt);
    const redEnd = Math.round(20 / dt);
    const decide = compileRedEntryBehavior(rateSettings, new Map([["motorcycle", {}]]), [
      { signal_group_id: "g", state: "green", tick: 0, until_tick: redStart },
      { signal_group_id: "g", state: "red", tick: redStart, until_tick: redEnd },
    ], 1e-8, { legacy: SWITCH });
    const permits = new Map([["junction", { groupId: "g" }]]);
    let agent = { id: "rider", type: "motorcycle", route: { transitions: [{ entry: 10, movementId: "junction" }] } };
    for (let tick = redStart; tick < redEnd; tick++) {
      const motion = { tick, dt, permits, traffic: { signals: { g: { state: "red", tick: redStart } } } };
      const result = decide(agent, 8, motion, () => hasSpace(tick));
      if (result.permission) return (tick + 1) * dt;
      agent = { ...agent, redBehavior: result.state };
    }
    assert.fail("expected the attempt clock to fire before green");
  }
  const fast = firstPermit(0.05), slow = firstPermit(0.1);
  assert(slow > 4 && Math.abs(fast - slow) <= 0.1 + 1e-8);
  assert(Math.abs(firstPermit(0.1, tick => tick >= 70) - slow - 3.5) < 1e-8);
  assert(Math.abs(firstPermit(0.1, tick => tick < 42 || tick >= 45) - slow - 0.8) < 1e-8);
});

test("a duration-based red behavior preserves safety checks and zero disables attempts", () => {
  const fastRate = { ...rateSettings, attempt_rate_per_s_by_type: { motorcycle: 1000 } };
  const result = run(fastRate);
  assert.equal(result.events.filter(event => event.type === "vehicle_signal_violation").length, 1);
  assert.equal(result.footprints.unique_vehicle_pairs, 0);
  assert.equal(run(fastRate, true).events.filter(event => event.type === "vehicle_signal_violation").length, 0);
  assert.deepEqual(run(fastRate), result);
  assert.deepEqual(run({ ...rateSettings, attempt_rate_per_s_by_type: { motorcycle: 0 } }), run());
  assert.throws(() => run({ ...rateSettings, willingness_by_type: { motorcycle: 1 } }), /red entry behavior/);
  assert.throws(() => run({ ...rateSettings, attempt_rate_per_s_by_type: { motorcycle: -1 } }), /red entry behavior/);
});
