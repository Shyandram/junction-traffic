import assert from "node:assert/strict";
import test from "node:test";

import { VEHICLE_PRESETS } from "../physics/vehicle.js";
import { auditImpactNumerics, auditMultiContactNumerics, auditPileupNumerics } from "./impact-numerics.mjs";

test("the impact audit distinguishes contact convergence, conservation, and coordinate shifts", () => {
  const audit = auditImpactNumerics();
  const { runs: straight } = audit.find(row => row.case === "rear-end");
  const { runs: elevated } = audit.find(row => row.case === "overpass");
  const { runs: barrier } = audit.find(row => row.case === "barrier");
  assert.deepEqual(straight.map(row => row.substep_ms), [10, 5, 2.5]);
  assert(straight.every(row => row.contact_count === 1 && row.linear_momentum_residual_kg_mps < 1e-7 &&
    Math.abs(row.energy_residual_j) < 1e-7 && row.drift.first_contact_time_ns === 0));
  assert(elevated.every(row => row.contact_count === 0 && row.first_contact_time_ns === null));
  assert(barrier.every(row => row.linear_momentum_residual_kg_mps === null));
  assert(audit.every(row => Number.isFinite(row.origin_shift.drift.final_position_m) &&
    row.origin_shift.drift.final_position_m < 0.01));
});

test("the pileup audit reports repeated contacts separately from the first collision by each pair", () => {
  const results = auditPileupNumerics();
  assert.deepEqual(results.map(row => row.vehicles), [2, 5, 7]);
  for (const { vehicles, runs } of results) {
    const reference = runs.at(-1);
    assert(runs.every(row => row.distinct_pairs === vehicles - 1 && row.drift.unmatched_first_pairs === 0 &&
      Number.isFinite(row.drift.first_contact_by_pair_ns) && Number.isFinite(row.drift.crush_m)));
    for (const row of runs) {
      assert.equal(row.drift.contact_count, row.contact_count - reference.contact_count);
      if (vehicles > 2) assert(row.contact_count > row.distinct_pairs);
    }
  }
});

test("the offset impact accounts for sustained-contact losses without adding impact events", () => {
  const { runs, origin_shift } = auditImpactNumerics().find(row => row.case === "offset");
  for (const row of [...runs, origin_shift]) {
    assert.equal(row.contact_count, 3);
    assert(row.sustained_dissipated_energy_j > 0);
    assert.equal(row.dissipated_energy_j, row.impact_dissipated_energy_j + row.sustained_dissipated_energy_j);
    assert(Math.abs(row.energy_residual_j) < 1e-7);
  }
});

test("near-simultaneous collisions report step-size and insertion-order effects independently", () => {
  const [simultaneous, near] = auditMultiContactNumerics();
  assert.equal(simultaneous.initial_gap_difference_m, 0);
  assert.equal(near.initial_gap_difference_m, 0.001);
  assert.deepEqual(near.runs.map(run => run.substep_ms), [10, 5, 2.5]);
  for (const { runs } of [simultaneous, near]) {
    for (const { forward, reverse, insertion_order_drift } of runs) {
      for (const measurement of [forward, reverse]) {
        assert.deepEqual(measurement.contact_pairs, [["east", "middle"], ["middle", "west"]]);
        // Two impact-cli cars (the physics car preset's mass) closing at 15 m/s each; 337500 J with the legacy 1500 kg car.
        assert.equal(measurement.initial_kinetic_energy_j, 2 * 0.5 * VEHICLE_PRESETS.car.mass * 15 ** 2);
        assert(measurement.linear_momentum_residual_kg_mps < 1e-6);
        assert(measurement.dissipated_energy_j > 0);
        assert(measurement.peak_sampled_overlap_m >= 0 && Number.isFinite(measurement.peak_sampled_overlap_m));
      }
      assert(Number.isFinite(insertion_order_drift.final_position_m));
      assert(Number.isFinite(insertion_order_drift.crush_m));
    }
    assert.equal(runs.at(-1).forward.drift.final_position_m, 0);
    assert.equal(runs.at(-1).reverse.drift.crush_m, 0);
  }
});
