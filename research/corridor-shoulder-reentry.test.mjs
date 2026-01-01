import assert from "node:assert/strict";
import test from "node:test";

import { compareShoulderPriorityTimings, compareShoulderReentry, compareShoulderRepairs } from "./corridor-shoulder-reentry.mjs";

test("a recovering car stays on the shoulder through its stop and yields to approaching mainline traffic", () => {
  const { open, busy } = compareShoulderReentry().cases;
  for (const row of [open, busy]) {
    assert(row.enter_shoulder_tick < row.full_stop_tick);
    assert.equal(row.dwell_complete_tick - row.full_stop_tick, 30);
    assert(row.dwell_complete_tick < row.release_tick);
    assert(row.release_tick < row.merge_tick);
    assert(row.acceleration_max_mps > 10);
    assert(row.merge_tick < row.recovery_exit_tick);
    assert.equal(row.outside_shoulder_during_stop_ticks, 0);
    assert(row.stationary_ticks >= 30);
    assert(row.footprints.intervals_with_selected_actor > 0);
    assert.equal(row.footprints.overlapping_intervals, 0);
    assert.equal(row.footprints.inconclusive_intervals, 0);
  }
  assert.equal(open.yield_ticks, 0);
  assert(busy.yield_ticks > 0);
  assert.equal(open.full_stop_tick, busy.full_stop_tick);
  assert(busy.merge_tick > open.merge_tick);
  assert(busy.priority_merge_tick < busy.merge_tick);
  assert(busy.priority_exit_tick > busy.priority_merge_tick);
  assert.deepEqual(busy.priority_blocker_ids, ["mainline-car"]);
});

test("fault recovery yields to mainline traffic and defers departure for a closed exit", () => {
  const { "repaired-open": open, "repaired-busy": busy, "repaired-closed": closed } = compareShoulderRepairs().cases;
  for (const row of [open, busy, closed]) {
    assert(row.failure_stop_tick > 0 && row.failure_stop_tick < row.repair_tick);
    assert(row.reentry_tick >= row.repair_tick && row.reentry_tick < row.release_tick && row.release_tick < row.merge_tick);
    assert(row.recovery_exit_tick > row.merge_tick);
    assert.equal(row.footprints.overlapping_intervals, 0);
    assert.equal(row.footprints.inconclusive_intervals, 0);
  }
  assert.equal(open.reentry_tick, open.repair_tick);
  assert.equal(busy.reentry_tick, open.reentry_tick);
  assert(busy.priority_merge_tick < busy.merge_tick && busy.merge_tick > open.merge_tick);
  assert(busy.yield_ticks > 0);
  assert.deepEqual(busy.priority_blocker_ids, ["mainline-car"]);
  assert(closed.reentry_tick > open.reentry_tick);
});

// G27 1b Task 7C, ruling 1b-AN (shoulder re-entry only, enabled by the yield rule's `shoulder_reentry` flag): the recovering car decides yield-or-merge from the mainline car's entry
// to the conflict zone and its clear, while it can still stop (canStopBefore at capability braking, tau = 0). The pre-g27 original of the busy case is the test above; these cases
// pin the "off" behaviour at the decision boundaries by sweeping the tick at which the mainline car is admitted (the busy case admits it at 184).
test("the recovering car merges ahead when the mainline car clears before it arrives, and yields when the mainline car enters first (g27-1b)", () => {
  const { cases } = compareShoulderPriorityTimings([100, 170, 186, 188], "off");
  const open = compareShoulderReentry().cases.open; // no mainline car: the free merge
  const early = cases[100];
  assert.equal(early.yield_ticks, 0); // the mainline car is past the merge long before: no needless stop
  assert.equal(early.merge_tick, 265);
  assert.equal(early.merge_tick, open.merge_tick);
  assert(early.priority_merge_tick < early.merge_tick);
  const enters = cases[170];
  assert(enters.yield_ticks > 0);
  assert.deepEqual(enters.priority_blocker_ids, ["mainline-car"]);
  assert(enters.priority_merge_tick < enters.merge_tick && enters.merge_tick > open.merge_tick);
  // the boundary: admitted at 186 the mainline car still enters less than the gap after the recovering car's earliest arrival (it yields); at 188 it arrives 5 s later and the recovering car merges ahead
  assert(cases[186].yield_ticks > 0 && cases[186].priority_merge_tick < cases[186].merge_tick);
  assert.equal(cases[188].yield_ticks, 0);
  assert(cases[188].merge_tick <= open.merge_tick + 1 && cases[188].merge_tick < cases[188].priority_merge_tick);
  for (const row of Object.values(cases)) {
    assert.equal(row.footprints.overlapping_intervals, 0);
    assert.equal(row.footprints.inconclusive_intervals, 0);
  }
});
