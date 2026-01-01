import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("the Taichung PET comparison retains reported aggregates and checks two one-hour synthetic runs", () => {
  const run = () => spawnSync(process.execPath, ["research/pet-cli.mjs", "--taichung-reference"], { encoding: "utf8" });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const report = JSON.parse(first.stdout);
  assert.equal(report.validation_status, "not_validated");
  assert.equal(report.comparison_scope, "descriptive_only");
  assert.equal(report.near_conflict_threshold_s, 3);
  assert.deepEqual(report.windows.map(({ reference: row }) => [row.right_turn_cars, row.straight_motorcycles,
    row.conflicts_per_right_turn_car, row.mean_pet_s]), [[72, 430, 0.4, 1.36], [75, 377, 0.17, 1.54]]);
  for (const { reference, simulation, difference } of report.windows) {
    assert.equal(simulation.observation_s, 3600);
    assert.equal(simulation.leader_passages, reference.right_turn_cars);
    assert.equal(simulation.follower_passages, reference.straight_motorcycles);
    assert.equal(simulation.censored_leaders, 0);
    assert.equal(simulation.observable_leaders, simulation.leader_passages);
    assert(simulation.near_conflicts > 0 && simulation.near_conflicts <= simulation.observable_leaders);
    assert.equal(difference.conflicts_per_right_turn_car,
      simulation.near_conflicts_per_observable_leader - reference.conflicts_per_right_turn_car);
  }
  const repeat = run();
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.deepEqual(JSON.parse(repeat.stdout), report);
});

test("the priority experiment keeps demand fixed and reports the PET and travel-time tradeoff", () => {
  const output = spawnSync(process.execPath, ["research/pet-cli.mjs", "--compare-yield"], { encoding: "utf8" });
  assert.equal(output.status, 0, output.stderr);
  const report = JSON.parse(output.stdout);
  assert.equal(report.comparison_scope, "synthetic_paired");
  assert.equal(report.yield_rule.min_gap_s, 4);
  assert.equal(report.windows.length, 2);
  for (const { baseline, yielding } of report.windows) {
    assert.equal(yielding.leader_passages, baseline.leader_passages);
    assert.equal(yielding.follower_passages, baseline.follower_passages);
    assert.equal(yielding.right_turn_completed, baseline.right_turn_completed);
    assert.equal(yielding.right_turn_completed, yielding.leader_passages);
    assert.equal(baseline.yield_waits, 0);
    assert(yielding.yield_waits > 0);
    assert(yielding.near_conflicts < baseline.near_conflicts);
    assert(yielding.mean_right_turn_travel_s > baseline.mean_right_turn_travel_s);
    for (const side of [baseline, yielding]) {
      const curve = side.threshold_sensitivity;
      assert.deepEqual(curve.map(row => row.threshold_s), [1, 2, 3]);
      assert(curve.every(row => row.observable_leaders + row.censored_leaders === side.leader_passages));
      assert.equal(curve[2].near_conflicts, side.near_conflicts);
      assert.equal(curve[2].near_conflicts_per_observable_leader, side.near_conflicts_per_observable_leader);
      assert(curve[0].near_conflicts <= curve[1].near_conflicts && curve[1].near_conflicts <= curve[2].near_conflicts);
      const sampled = Object.values(side.sampling_sensitivity);
      assert.deepEqual(sampled.map(row => row.sample_every_ticks), [2, 2, 1]);
      for (const row of sampled) {
        assert.equal(row.observable_leaders + row.censored_leaders, row.leader_passages);
        assert.equal(row.retained_near_pairs + row.missing_near_pairs, side.near_conflicts);
        assert.equal(row.retained_near_pairs + row.new_near_pairs, row.near_conflicts);
      }
      assert(side.sampling_sensitivity.missing_periodic_frames.censored_leaders > side.censored_leaders);
    }
  }
});
