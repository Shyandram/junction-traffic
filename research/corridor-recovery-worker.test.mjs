import assert from "node:assert/strict";
import { test } from "node:test";

import { compareRecoveryWorkers, createRecoveryWorkerReplay } from "./corridor-recovery-worker.mjs";

test("a traffic gap gate holds the same staged worker outside the carriageway until the first probe passes", () => {
  const { cases } = compareRecoveryWorkers();
  const { scheduled, guarded, interruptible } = cases;
  assert.equal(new Set(Object.values(cases).map(row => row.demand_sha256)).size, 1);
  assert.deepEqual(guarded.primary_contacts, scheduled.primary_contacts);
  assert.deepEqual(interruptible.primary_contacts, scheduled.primary_contacts);
  assert(scheduled.primary_contacts.length > 0);
  assert.equal(scheduled.worker.gap_wait_ticks, 0);
  assert(guarded.worker.gap_wait_ticks > 0);
  assert.equal(guarded.worker.first_entry_tick, interruptible.worker.first_entry_tick);
  assert(guarded.worker.first_entry_tick > scheduled.worker.first_entry_tick);
  assert(scheduled.braking["first-probe"].hard_brake_ticks > 0);
  assert.equal(guarded.braking["first-probe"].hard_brake_ticks, 0);
  assert.deepEqual(guarded.braking["first-probe"], interruptible.braking["first-probe"]);
});

test("the late probe makes active work interrupt, retreat and resume, reducing the second braking response", () => {
  const { cases: { guarded, interruptible }, limits } = compareRecoveryWorkers();
  assert.equal(guarded.worker.interruptions.length, 0);
  assert.equal(interruptible.worker.interruptions.length, 1);
  assert.equal(interruptible.worker.interruptions[0].vehicle_id, "second-probe");
  assert.equal(interruptible.worker.interruptions[0].phase, "working");
  assert(interruptible.worker.interruptions[0].work_ticks > 0);
  assert(interruptible.worker.interruptions[0].work_ticks < limits.work_ticks);
  assert(interruptible.worker.interruptions[0].tick > interruptible.worker.exposure[0].first_tick);
  assert.equal(interruptible.worker.exposure.length, 2);
  assert(interruptible.worker.exposure[0].last_tick < interruptible.worker.exposure[1].first_tick);
  assert(guarded.braking["second-probe"].hard_brake_ticks > 0);
  assert(interruptible.braking["second-probe"].hard_brake_ticks < guarded.braking["second-probe"].hard_brake_ticks);
  assert(interruptible.braking["second-probe"].exit_tick < guarded.braking["second-probe"].exit_tick);
  for (const result of [guarded, interruptible]) {
    assert.equal(result.worker.work_ticks, limits.work_ticks);
    assert.equal(result.worker.completed, true);
    assert(result.worker.peak_speed_mps <= limits.speed_mps + 1e-8);
    assert(result.worker.peak_acceleration_mps2 <= limits.acceleration_mps2 + 1e-8);
  }
});

test("worker actions use only committed traffic observations, preserve identity and clear all demand", () => {
  const { cases } = compareRecoveryWorkers();
  for (const [name, result] of Object.entries(cases)) {
    const { actions } = createRecoveryWorkerReplay(name);
    assert.equal(result.worker.takeover_tick, actions.find(row => row.physics?.pedestrians?.length).target_tick);
    assert.deepEqual(actions.find(row => row.physics?.cleared_pedestrians)?.physics.cleared_pedestrians, ["recovery-worker"]);
    assert(result.worker.exposure_ticks > 0);
    assert.deepEqual(result.secondary_contacts, []);
    assert.equal(result.worker_overlap_frames, 0);
    assert.equal(result.worker_sweeps.overlapping_intervals, 0);
    assert.equal(result.worker_sweeps.inconclusive_intervals, 0);
    assert.equal(result.vehicles.requested, result.vehicles.exited + result.vehicles.removed);
  }
  assert.equal(cases.interruptible.worker.interruptions[0].observed_tick + 1, cases.interruptible.worker.interruptions[0].tick);
  assert.deepEqual(cases.guarded.braking["overhead-probe"], cases.interruptible.braking["overhead-probe"]);
  assert.deepEqual(cases.scheduled.braking["overhead-probe"], cases.interruptible.braking["overhead-probe"]);
});
