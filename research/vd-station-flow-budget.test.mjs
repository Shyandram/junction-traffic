import assert from "node:assert/strict";
import test from "node:test";
import { summarizeStationFlowBudget } from "./vd-station-flow-budget.mjs";

test("budgets the outlet gap on the complete common minutes, preserving zero counts", () => {
  const first = { minute_index: 3, label_utc: "first",
    field: { inlet: 14, merge: 13, outlet: 14 },
    simulated: { inlet: 10, merge: 7, outlet: 9 }, requested: 14, admitted: 11 };
  const missing = { ...first, minute_index: 4, field: { ...first.field, merge: null } };
  const zero = { ...first, minute_index: 5, field: { inlet: 0, merge: 0, outlet: 0 },
    simulated: { inlet: 0, merge: 0, outlet: 0 }, requested: 0, admitted: 0 };
  const report = summarizeStationFlowBudget([first, missing, zero]);
  assert.equal(report.paired_minutes, 2);
  assert.equal(report.excluded_minutes, 1);
  assert.deepEqual(report.totals, {
    requested: 14, admitted: 11,
    field: { inlet: 14, merge: 13, outlet: 14 },
    simulated: { inlet: 10, merge: 7, outlet: 9 },
    gap_at_inlet: 4, gap_added_to_merge: 2, gap_added_to_outlet: -1, gap_at_outlet: 5,
  });
  assert.equal(report.minutes[1].gap_at_outlet, null);
  assert.equal(report.minutes[2].gap_at_outlet, 0);
  assert.equal(summarizeStationFlowBudget([missing]).totals, null);
  assert.equal(summarizeStationFlowBudget([first, zero], new Set([5])).totals.requested, 0);
});
