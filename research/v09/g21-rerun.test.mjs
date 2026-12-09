// v0.9 T17: the committed G21 rerun result is internally consistent, holds no field values or trajectories, and the pure summaries behave.
// Run: node --test research/v09/g21-rerun.test.mjs   (reads only committed aggregates; no field data, no core)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CLIPS, COLUMNS, METRIC_NAMES, SEEDS, WATCHED, clipSummary, gateSummary } from "./g21-rerun.mjs";

const read = name => JSON.parse(readFileSync(new URL(`./results/${name}`, import.meta.url), "utf8"));
const summary = read("g21-rerun.json");
const runs = read("g21-rerun-runs.json");

test("run grid: 6 baseline, 6 control, 60 frozen runs, every (clip, seed) once", () => {
  assert.equal(runs.columns.baseline.length, 6);
  assert.equal(runs.columns.control.length, 6);
  assert.equal(runs.columns.frozen.length, 60);
  for (const [column, spec] of Object.entries(COLUMNS)) {
    const keys = runs.columns[column].map(r => r.key);
    assert.equal(new Set(keys).size, keys.length);
    for (const clip of CLIPS) for (const seed of spec.seeds) assert.ok(keys.includes(`${column}-${clip}-${seed ?? "none"}`), `${column} ${clip} ${seed}`);
  }
  assert.deepEqual([...SEEDS], [42, 43, 44, 45, 46, 47, 48, 49, 50, 51]);
  assert.deepEqual(WATCHED, { "A03-02": ["amit:3637:3850"] });
});

test("hard gate (T17-4): every baseline and frozen run passes within 1e-9; the pre-g27 control does not (the gate discriminates)", () => {
  for (const column of ["baseline", "frozen"]) {
    for (const row of runs.columns[column]) {
      assert.equal(row.observer.gate.violations, 0, row.key);
      assert.ok(row.observer.gate.max_ratio.ratio < 1 + 1e-9, `${row.key} ${row.observer.gate.max_ratio.ratio}`);
    }
    assert.equal(summary.columns[column].gate.passes, true);
    assert.equal(summary.columns[column].gate.event_capability_mismatches, 0);
  }
  assert.equal(summary.gate_all_registered_runs.runs, 66);
  assert.equal(summary.gate_all_registered_runs.passes, true);
  assert.ok(summary.gate_all_registered_runs.max_ratio < 1 + 1e-9);
  assert.equal(summary.columns.control.gate.passes, false);
  assert.ok(summary.columns.control.gate.violations > 0);
  assert.ok(runs.columns.control.every(row => row.observer.gate.violations === row.safety_brakes), "each pre-g27 violation is a safety_brake event");
});

test("the rerun of the baseline and the control is the T7 run: frame hashes and stop-line metrics are equal to T7's", () => {
  assert.equal(summary.hash_check_vs_t7.length, 12);
  assert.ok(summary.hash_check_vs_t7.every(h => h.frames_sha256_equal && h.t7_deterministic));
  assert.equal(summary.metrics_vs_t7_max_abs_diff, 0);
});

test("the summary equals a recomputation from the per-run aggregates", () => {
  for (const column of Object.keys(COLUMNS)) {
    assert.deepEqual(gateSummary(runs.columns[column]).max_ratio, summary.columns[column].gate.max_ratio);
    for (const clip of CLIPS) {
      const again = clipSummary(runs.columns[column].filter(r => r.clip === clip));
      assert.deepEqual(JSON.parse(JSON.stringify(again)), summary.columns[column].by_clip[clip], `${column} ${clip}`);
    }
  }
});

test("the committed files carry aggregates only: no trajectory arrays, no field-derived values", () => {
  const text = JSON.stringify(runs);
  assert.ok(!/field_entry_mps|velocity_mps|position_m|trajectory/.test(text), "no per-vehicle trajectory or field entry keys");
  for (const row of Object.values(runs.columns).flat()) {
    assert.deepEqual(Object.keys(row.metrics), [...METRIC_NAMES]);
    assert.ok(!("trips_detail" in row) && !("trips" in row && Array.isArray(row.trips)));
  }
});

test("pure summaries on synthetic rows", () => {
  const row = (violations, ratio, stationary) => ({ key: "k", clip: "A02-01", seconds: 1, model_collisions: 0, pending_at_end: 0,
    events: { queue_overrun: 0, red_overrun: 1, red_overrun_by_light: { yellow: 1 }, all_overrun_events: 2, overrun_counts_as_collision: 0, tolerated_touch: 0, contact: 0, safety_brake: 0 },
    metrics: { stop_distance_w1_m: 1, green_to_move_w1_s: 2, lead_mae_s: 3 },
    observer: { gate: { decel_observations: 10, max_ratio: { ratio, agent_id: "a", tick: 1 }, max_decel: { decel_mps2: ratio * 4 }, violations, passes: violations === 0 }, capability_event_check: { checked: 3, mismatches: [] },
      yellow: { onsets: 2, in_window: 4, stationary, strictly_zero: 0, on_line: 0, stationary_vehicle_ids: stationary ? ["a"] : [] } } });
  const g = gateSummary([row(0, 0.5, 0), row(2, 1.5, 1)]);
  assert.equal(g.violations, 2);
  assert.equal(g.runs_with_violation, 1);
  assert.equal(g.max_ratio, 1.5);
  assert.equal(g.passes, false);
  const c = clipSummary([row(0, 0.5, 0), row(0, 0.5, 1)]);
  assert.equal(c.yellow_stationary_pairs, 1);
  assert.equal(c.yellow_stationary_distinct_vehicles, 1);
  assert.equal(c.runs_with_a_stationary_vehicle, 1);
  assert.equal(c.red_overrun, 2);
  assert.deepEqual(c.red_overrun_by_light, { yellow: 2 });
  assert.equal(c.metrics.lead_mae_s.median, 3);
});
