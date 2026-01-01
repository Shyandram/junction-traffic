// Liveness stress for the flagger (G19 Task 4 ruling): the tuning seeds at 1200/1200 and 1500/600 veh/h for 900 s,
// with the T1 gates (regress/director-t1.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { t1Run, t1Set } from "./regress/director-t1.mjs";

test("stress 1200/1200 veh/h, 900 s", t => {
  t.diagnostic(JSON.stringify(t1Set("stress1200", "pre-g27")));
});

// The seed-11 rider (fix rounds 1 and 2): east-137 crosses the closed A side at 879.95 s; its distraction episode ended at
// about 879.85 s, inside the stop horizon before the crossing, so it counts as distracted although it is attentive at the
// crossing instant.
test("stress 1200/1200 seed 11: the late crossing is a distracted violation", () => {
  // G27 1b T1 (foreign pin: one seeded trace event; census-task-3.md mover 7): the pinned trace is the legacy stream's.
  const run = t1Run(11, "flagger", { eastRate: 1200, westRate: 1200, behaviourLegacy: "pre-g27" }, 900);
  assert.ok(run.violations >= 1, JSON.stringify(run));
  assert.equal(run.distractedViolations, run.violations, JSON.stringify(run));
});
