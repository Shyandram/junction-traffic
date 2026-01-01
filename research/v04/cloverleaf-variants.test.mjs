// v0.4 T10b: the cloverleaf variants (research/v04/cloverleaf-variants.mjs) build the scenarios the plan names. No native binary needed.
import assert from "node:assert/strict";
import test from "node:test";

import { CLOVERLEAF_VARIANTS, YIELD_DECEL_MPS2, buildVariant } from "./cloverleaf-variants.mjs";

const hasContinuation = scenario => scenario.arrivals.some(a => Object.hasOwn(a, "missed_exit_end_lane_id"));
const required = scenario => scenario.map.lane_change_zones.filter(zone => zone.trigger === undefined);

test("v04 the yield deceleration is the 2.0 m/s2 fixed in the weave probe before any run", () => {
  assert.equal(YIELD_DECEL_MPS2, 2.0);
});

test("v04 variant off sends no closed_loop.freeway block and no continuation (the F1 stall baseline)", () => {
  const { scenario } = buildVariant("off", { type: "cloverleaf", seed: 1 });
  assert.equal(scenario.manifest.closed_loop.freeway, undefined);
  assert.equal(hasContinuation(scenario), false);
});

test("v04 variant weave sends weave_priority only, and the arrivals carry no continuation", () => {
  const { scenario } = buildVariant("weave", { type: "cloverleaf", seed: 1 });
  assert.deepEqual(scenario.manifest.closed_loop.freeway, { version: "g12-v1", weave_priority: true });
  assert.equal(hasContinuation(scenario), false);
  assert.equal(required(scenario).some(zone => Object.hasOwn(zone, "yield_decel_mps2")), false);
});

test("v04 variant weave_missed_exit adds the T10c exit-only continuation to the same block", () => {
  const { scenario } = buildVariant("weave_missed_exit", { type: "cloverleaf", seed: 1 });
  assert.deepEqual(scenario.manifest.closed_loop.freeway, { version: "g12-v1", weave_priority: true });
  const lanes = new Map(scenario.map.lanes.map(lane => [lane.id, lane]));
  for (const a of scenario.arrivals.filter(row => Object.hasOwn(row, "missed_exit_end_lane_id"))) {
    assert.equal(a.missed_exit_end_lane_id, a.start_lane_id);
    assert.notEqual(lanes.get(a.end_lane_id).element_role, "through", "exit-only: never an exit-then-merge route");
  }
});

// Finding: every cloverleaf arrival that leaves its start lane is exit-then-merge (loop ramp, then the other carriageway's through lane), so the
// exit-only option gives it none: run 3 equals run 2 in the arrivals. Only "all" puts a continuation on them.
test("v04 on the cloverleaf the exit-only continuation reaches no arrival, and 'all' reaches every through-to-through route that changes lane", () => {
  const count = scenario => scenario.arrivals.filter(a => Object.hasOwn(a, "missed_exit_end_lane_id")).length;
  assert.equal(count(buildVariant("weave_missed_exit", { type: "cloverleaf", seed: 1 }).scenario), 0);
  const all = buildVariant("weave_missed_exit_all", { type: "cloverleaf", seed: 1 }).scenario;
  assert.equal(count(all), all.arrivals.filter(a => a.start_lane_id !== a.end_lane_id).length);
  assert.ok(count(all) > 300);
});

test("v04 variant weave_yield sets yield_decel_mps2 2.0 on every required zone and cooperative_yield on", () => {
  const { scenario } = buildVariant("weave_yield", { type: "cloverleaf", seed: 1 });
  assert.deepEqual(scenario.manifest.closed_loop.freeway, { version: "g12-v1", weave_priority: true, cooperative_yield: true });
  assert.ok(required(scenario).length >= 16);
  for (const zone of required(scenario)) assert.equal(zone.yield_decel_mps2, 2.0, zone.id);
  assert.equal(hasContinuation(scenario), false);
});

test("v04 every variant builds for cloverleaf and cloverleaf_cd, and the demand is the fixture's", () => {
  for (const type of ["cloverleaf", "cloverleaf_cd"]) {
    const base = buildVariant("off", { type, seed: 1 }).scenario.arrivals.map(a => `${a.id}:${a.tick}:${a.start_lane_id}:${a.end_lane_id}`);
    for (const name of Object.keys(CLOVERLEAF_VARIANTS)) {
      const { scenario } = buildVariant(name, { type, seed: 1 });
      assert.deepEqual(scenario.arrivals.map(a => `${a.id}:${a.tick}:${a.start_lane_id}:${a.end_lane_id}`), base, `${type} ${name}`);
    }
  }
});

test("v04 an unknown variant is refused", () => {
  assert.throws(() => buildVariant("nope", { type: "cloverleaf", seed: 1 }), /unknown cloverleaf variant/);
});
