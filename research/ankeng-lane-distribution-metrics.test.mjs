import assert from "node:assert/strict";
import test from "node:test";

import { compareLaneDistributions } from "./ankeng-lane-distribution-metrics.mjs";

function bin(minute_index, volumes, label_utc = new Date(Date.UTC(2025, 3, 21, 0, minute_index)).toISOString()) {
  return { minute_index, label_utc, detectors: [{ id: "downstream",
    lanes: Object.entries(volumes).map(([id, volume]) => ({ id, volume })) }] };
}

test("uses one eligible sample and weights lane-share errors by observed counts", () => {
  const field = [bin(0, { a: 30, b: 70 }), bin(1, { a: 5, b: 5 }), bin(2, { a: 0, b: 0 }),
    bin(3, { a: 10, b: 10 }), bin(4, { a: 10, b: 10 }), bin(5, { a: 10, b: null }), bin(6, { a: 10, b: 10 })];
  const first = [bin(0, { b: 80, a: 20 }), bin(1, { a: 5, b: 5 }), ...field.slice(2)];
  const second = [bin(0, { a: 0, b: 0 }), bin(1, { a: 10, b: 0 }), field[2],
    bin(3, { a: 20 }), bin(4, { a: null, b: 20 }), bin(5, { a: 10, b: 10 })];
  const report = compareLaneDistributions(field, { first, second });
  assert.equal(report.detector_id, "downstream");
  assert.deepEqual(report.lane_ids, ["a", "b"]);
  assert.deepEqual(report.paired_minute_indices, [0, 1]);
  assert.equal(report.paired_minutes, 2);
  assert.equal(report.observed_count, 110);
  assert(Math.abs(report.variants.first.weighted_total_variation - 1 / 11) < 1e-12);
  assert(Math.abs(report.variants.second.weighted_total_variation - 21 / 22) < 1e-12);
  assert.deepEqual(report.variants.first.lanes, {
    a: { observed_count: 35, simulated_count: 25, volume_mae: 5 },
    b: { observed_count: 75, simulated_count: 85, volume_mae: 5 },
  });
  assert.deepEqual(report.variants.second.lanes, {
    a: { observed_count: 35, simulated_count: 10, volume_mae: 17.5 },
    b: { observed_count: 75, simulated_count: 0, volume_mae: 37.5 },
  });
});

test("reports no scores without a complete shared positive observed minute", () => {
  const field = [bin(0, { a: 1 }), bin(1, { a: 0, b: 0 }), bin(2, { a: null, b: 0 })];
  const report = compareLaneDistributions(field, { first: field.slice(1) });
  assert.equal(report.paired_minutes, 0);
  assert.deepEqual(report.variants.first, {
    weighted_total_variation: null,
    lanes: { a: { observed_count: 0, simulated_count: 0, volume_mae: null },
      b: { observed_count: 0, simulated_count: 0, volume_mae: null } },
  });
});

test("rejects inconsistent time, lane IDs, ordering and invalid counts", () => {
  const field = [bin(0, { a: 1, b: 2 }), bin(1, { a: 3, b: 4 })];
  assert.throws(() => compareLaneDistributions(field,
    { variant: [bin(0, { a: 1, b: 2 }, "2025-04-21T00:02:00Z")] }), /timestamp/i);
  assert.throws(() => compareLaneDistributions(field,
    { variant: [bin(2, { a: 1, b: 2 }, field[0].label_utc)] }), /minute.index/i);
  assert.throws(() => compareLaneDistributions(field, { variant: [bin(0, { a: 1, c: 2 })] }), /lane id/i);
  assert.throws(() => compareLaneDistributions(field, { variant: field.toReversed() }), /chronological/i);
  assert.throws(() => compareLaneDistributions(field, { variant: [bin(0, { a: 1.25, b: 2 })] }), /count/i);
});
