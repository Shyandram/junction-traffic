import assert from "node:assert/strict";
import test from "node:test";

import { compareRecoveryTeam } from "./corridor-recovery-team.mjs";

test("shared aisle is exclusive through retreat and both workers resume without losing credited work", () => {
  const { guarded, interruptible } = compareRecoveryTeam();
  assert.equal(guarded.demand_sha256, interruptible.demand_sha256);
  assert.deepEqual(guarded.primary_contacts, interruptible.primary_contacts);
  assert.equal(guarded.braking["overhead-probe"].exit_tick, interruptible.braking["overhead-probe"].exit_tick);
  assert(guarded.braking["second-probe"].hard_brake_ticks > interruptible.braking["second-probe"].hard_brake_ticks);
  assert(interruptible.braking["second-probe"].exit_tick < guarded.braking["second-probe"].exit_tick);
  for (const result of [guarded, interruptible]) {
    const [markers, rig] = result.workers;
    assert.equal(markers.work_ticks, 28);
    assert.equal(rig.work_ticks, 22);
    assert(markers.clear_tick < rig.approach_tick);
    assert.equal(result.peak_workers_on_road, 1);
    assert.equal(result.peak_workers_in_aisle, 1);
    assert.equal(result.worker_audit.overlapping_frames, 0);
    assert.equal(result.worker_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(result.worker_audit.swept_actors.inconclusive_intervals, 0);
    assert.equal(result.secondary_contacts.length, 0);
    assert.equal(result.vehicles.requested, result.vehicles.exited + result.vehicles.removed);
  }
  for (const worker of interruptible.workers) {
    const interruption = worker.interruptions.find(row => row.work_ticks > 0);
    assert(interruption, worker.id);
    const resumed = worker.work_segments.find(row => row.first_tick > interruption.tick);
    assert.equal(resumed.from_work_ticks, interruption.work_ticks);
    assert.equal(worker.work_segments.at(-1).to_work_ticks, worker.work_ticks);
  }
});
