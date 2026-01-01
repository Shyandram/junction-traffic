import assert from "node:assert/strict";
import test from "node:test";

import { compareStopCompliance, createStopComplianceScenario } from "./corridor-stop-compliance-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

test("STOP and flashing red distinguish seeded willingness from actual rolling crossings", () => {
  const { cases } = compareStopCompliance();
  const [reference, mixed, rolling, flashReference, flashMixed] = Object.values(cases);
  for (const sample of Object.values(cases)) {
    assert.equal(sample.demand_sha256, reference.demand_sha256);
    assert.equal(sample.decisions.length, 12);
    assert.equal(new Set(sample.decisions.map(row => row.agent_id)).size, 12);
    assert.equal(sample.completed.length, 14);
    assert.equal(sample.passes.length, 12);
    assert.equal(sample.footprint_audit.overlapping_frames, 0);
    for (const violation of sample.violations) {
      assert(violation.speed_mps > 0 && violation.speed_mps <= 1.5 + 1e-8);
      assert(sample.decisions.some(event => event.agent_id === violation.agent_id && event.decision === "rolling_stop"));
    }
  }
  assert.equal(reference.violations.length, 0);
  assert.equal(flashReference.violations.length, 0);
  assert(mixed.violations.length > 0 && mixed.violations.length < rolling.violations.length);
  assert.deepEqual(mixed.decisions.map(row => row.decision), flashMixed.decisions.map(row => row.decision));
  assert(flashMixed.violations.every(row => row.signal_group_id === "minor-signal"));
  assert(rolling.blocks.some(row => row.agent_id === "minor-0" && ["yield", "conflict"].includes(row.reason)));
  assert(rolling.blocks.some(row => row.agent_id === "minor-3" && row.reason === "pedestrian_crossing"));
  assert(!rolling.violations.some(row => row.agent_id === "minor-0" || row.agent_id === "minor-3"));
});

test("invalid STOP willingness or a zero rolling speed fails scenario reset", () => {
  const scenario = createStopComplianceScenario("signed-mixed");
  const policy = scenario.manifest.closed_loop.stop_compliance;
  policy.rolling_willingness_by_type.car = 1.01;
  assert.throws(() => new CorridorWorld().reset(scenario), /stop compliance/i);
  policy.rolling_willingness_by_type.car = 1;
  policy.max_roll_speed_mps = 0;
  assert.throws(() => new CorridorWorld().reset(scenario), /stop compliance/i);
});

// T2 (G27 1b Task 7C, ruling 1b-AI): a crosswalk walker is a physical body constraint in the vehicle solver before the line. In "off" the rolling car (walk-conflict-north, decision
// rolling_stop) slows for the walker's sweep from the tick it is admitted, comes to rest short of the line while the walker crosses, and rolls through once the walker has cleared (tick 279,
// at 1.196 m/s, a rolling crossing within the 1.5 m/s limit); the line gate's own `stop_sign_roll_blocked` (pedestrian_crossing) no longer fires, and the full stop it forced under pre-g27 does not occur.
// The pre-g27 original is kept (the test-only switch pins it). Everything else is unchanged: one entry at a time, no overlap, the same demand.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`all-way rolling intent shares the same single-entry and pedestrian gates as stopped vehicles${suffix}`, () => {
  const saved = process.env.JUNCTION_BEHAVIOUR_LEGACY; // the test-only switch (unset is "off")
  if (legacy === "off") delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
  else process.env.JUNCTION_BEHAVIOUR_LEGACY = legacy;
  let cases;
  try { ({ all_way_cases: cases } = compareStopCompliance()); } finally {
    if (saved === undefined) delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
    else process.env.JUNCTION_BEHAVIOUR_LEGACY = saved;
  }
  const control = cases["all-way-compliant"], mixed = cases["all-way-mixed"], rolling = cases["all-way-rolling"];
  for (const sample of [control, mixed, rolling]) {
    assert.equal(sample.demand_sha256, control.demand_sha256);
    assert.equal(sample.decisions.length, 6);
    assert.equal(sample.completed.length, 7);
    assert.equal(sample.passes.length, 6);
    assert.equal(new Set(sample.passes.map(passage => passage.tick)).size, 6);
    assert.equal(sample.footprint_audit.overlapping_frames, 0);
    assert.equal(sample.footprint_audit.swept_actors.overlapping_intervals, 0);
    for (const crossing of sample.violations) {
      assert.equal(crossing.all_way_stop_id, "intersection-stop");
      assert(crossing.speed_mps > 0 && crossing.speed_mps <= 1.5 + 1e-8);
    }
  }
  assert.equal(control.violations.length, 0);
  assert(mixed.violations.length > 0);
  assert(rolling.decisions.every(row => row.decision === "rolling_stop"));
  assert(rolling.violations.some(row => row.agent_id === "solo-west"));
  const walkBlocks = rolling.blocks.filter(row => row.agent_id === "walk-conflict-north");
  const walkStops = rolling.full_stops.filter(row => row.agent_id === "walk-conflict-north");
  const walkPass = rolling.passes.find(row => row.agent_id === "walk-conflict-north");
  const walkViolations = rolling.violations.filter(row => row.agent_id === "walk-conflict-north");
  if (legacy === "pre-g27") {
    assert(rolling.blocks.some(row => row.agent_id === "walk-conflict-north" && row.reason === "pedestrian_crossing"));
    assert(rolling.full_stops.some(row => row.agent_id === "walk-conflict-north"));
    assert(!rolling.violations.some(row => row.agent_id === "walk-conflict-north"));
  } else {
    assert.deepEqual(walkBlocks, []);
    assert.deepEqual(walkStops, []);
    assert.equal(walkPass.tick, 279);
    assert.equal(walkPass.entry_source, "rolling_stop");
    assert.equal(walkViolations.length, 1);
    assert.equal(walkViolations[0].tick, 279);
    assert.equal(walkViolations[0].speed_mps, 1.196465997938958);
  }
});
