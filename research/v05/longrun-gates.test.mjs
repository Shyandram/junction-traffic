// v0.5 Task 7: the long-run gates L1 to L6 (research/v05/longrun-gates.mjs). Synthetic records only; the real runs are research/v05/longrun-run.mjs.
import assert from "node:assert/strict";
import test from "node:test";

import { EQUIVALENCE_TOLERANCE, L4_FROM_M, L4_TO_M, RTF_MIN, evaluateLongGates, validityOf } from "./longrun-gates.mjs";

const HASH = "a".repeat(64);
const clean = (over = {}) => ({
  benchmark: { end_reason: "goal_reached", scenario_id: "long-freeway/10km", seed: 1 },
  long: {
    distance_m: 10_001, route_distance_m: 10_000, sim_time_s: 392, wall_s: 1.6, realtime_factor: 245, materialized: 77, retired: 25, completed: 30, active_at_end: 22,
    sent: 23, deferred_admissions: 0, entry_unsafe_gap: { deferred_ghosts: 0, deferred_ticks: 0, forced: 0 },
    front_congested_ticks: 0, front_empty_ticks: 12, rear_blocked_ticks: 0, rear_queue_truncated: 0, edge_entries: { rear: 23, front: 0, inside: 0 },
    conserved: true, valid: true, stream_sha256: HASH, node_rss_peak_mib: 130, core_rss_peak_mib: 8, rss_peak_mib: 138,
    steps: { max_step_m: 2.8, teleports: 0, nonfinite: 0, limit_m: 5 }, checkpoints: [], ...over,
  },
});
const rows = (heapAt100, heapAt500, { hwm100 = 8, hwm500 = 8, gc = true, last = 500_000 } = {}) => {
  const out = [];
  for (let m = 10_000; m <= last; m += 10_000) out.push({ at_m: m, distance_m: m + 1, gc, heap_used_mib: m === 100_000 ? heapAt100 : m === last ? heapAt500 : 16, heap_total_mib: 60, node_rss_mib: 150,
    core_hwm_mib: m === 100_000 ? hwm100 : m === last ? hwm500 : 8, core_rss_mib: 7 });
  return out;
};
const long500 = (checkpoints, over = {}) => clean({ route_distance_m: 500_000, distance_m: 500_001, checkpoints, ...over });

test("v05 gates accept a clean synthetic record", () => {
  const gates = evaluateLongGates(clean(), { repeat: { stream_sha256: HASH } });
  assert.equal(gates.L1.status, "pass");
  assert.equal(gates.L2.status, "pass");
  assert.equal(gates.L3.status, "pass");
  assert.equal(gates.L4.status, "not_applicable", "L4 is the 500 km gate");
  assert.equal(gates.L5.status, "pass");
  assert.equal(gates.L5.valid, true);
  assert.equal(gates.L6.status, "not_run");
  assert.equal(RTF_MIN, 50);
});

test("v05 gates flag a synthetic record whose conservation does not hold", () => {
  const broken = clean({ conserved: false, materialized: 80 });
  assert.equal(evaluateLongGates(broken).L2.status, "fail");
  assert.match(evaluateLongGates(broken).L2.detail, /conserv/);
  const count = clean({ materialized: 78 }); // the flag says conserved but the counts do not add up
  assert.equal(evaluateLongGates(count).L2.status, "fail");
  assert.equal(evaluateLongGates(clean({ steps: { max_step_m: 6.1, teleports: 1, nonfinite: 0, limit_m: 5 } })).L2.status, "fail");
  assert.equal(evaluateLongGates(clean({ steps: { max_step_m: 1, teleports: 0, nonfinite: 2, limit_m: 5 } })).L2.status, "fail");
});

test("v05 gates mark valid false when front_congested_ticks reaches the persistence limit, and only then", () => {
  assert.equal(validityOf(clean({ front_congested_ticks: 100 }).long).valid, false);
  assert.deepEqual(validityOf(clean({ front_congested_ticks: 150 }).long).reasons, ["front_congested_ticks 150 >= 100"]);
  assert.equal(validityOf(clean({ front_congested_ticks: 99 }).long).valid, true);
  assert.equal(validityOf(clean({ rear_blocked_ticks: 100 }).long).valid, false);
  assert.equal(validityOf(clean({ entry_unsafe_gap: { deferred_ghosts: 1, deferred_ticks: 60, forced: 1 } }).long).valid, false);
  const gates = evaluateLongGates(clean({ front_congested_ticks: 200, valid: false }));
  assert.equal(gates.L5.status, "pass", "an invalid record is a validity mark, not a gate failure");
  assert.equal(gates.L5.valid, false);
});

test("v05 gates fail L5 when a flag is missing from the record and L5 recomputes valid from the flags", () => {
  const record = clean();
  delete record.long.front_empty_ticks;
  assert.equal(evaluateLongGates(record).L5.status, "fail");
  assert.match(evaluateLongGates(record).L5.detail, /front_empty_ticks/);
  const lie = clean({ front_congested_ticks: 300, valid: true });
  assert.equal(evaluateLongGates(lie).L5.status, "fail", "the stored valid does not match the flags");
});

test("v05 gates fail L1 below 50 times real time and L3 when the repeat run's hash differs", () => {
  assert.equal(evaluateLongGates(clean({ realtime_factor: 49.9 })).L1.status, "fail");
  assert.equal(evaluateLongGates(clean({ realtime_factor: 50 })).L1.status, "pass");
  assert.equal(evaluateLongGates(clean(), { repeat: { stream_sha256: "b".repeat(64) } }).L3.status, "fail");
  assert.equal(evaluateLongGates(clean()).L3.status, "not_run");
});

test("v05 L4 gates the live heap after gc and the core VmHWM at 500 km against 100 km, and reports node RSS without gating it", () => {
  assert.equal(L4_FROM_M, 100_000);
  assert.equal(L4_TO_M, 500_000);
  const ok = evaluateLongGates(long500(rows(16, 17.5)));
  assert.equal(ok.L4.status, "pass", JSON.stringify(ok.L4));
  assert.ok(Math.abs(ok.L4.heap_ratio - 17.5 / 16) < 1e-12 && ok.L4.core_ratio === 1);
  const heap = evaluateLongGates(long500(rows(16, 18)));
  assert.equal(heap.L4.status, "fail");
  assert.match(heap.L4.detail, /live heap/);
  const core = evaluateLongGates(long500(rows(16, 16, { hwm100: 8, hwm500: 9 })));
  assert.equal(core.L4.status, "fail");
  assert.match(core.L4.detail, /core/);
  // The Node RSS can rise by a heap step; it is reported and does not decide the gate.
  const rows2 = rows(16, 16).map(row => ({ ...row, node_rss_mib: row.at_m === 500_000 ? 400 : 150 }));
  const rss = evaluateLongGates(long500(rows2, { node_rss_peak_mib: 400 }));
  assert.equal(rss.L4.status, "pass");
  assert.ok(rss.L4.node_rss_ratio > 2, "reported");
});

test("v05 L4 fails when the run did not reach 500 km, when a checkpoint was not collected, and when the 100 km row is missing", () => {
  assert.equal(evaluateLongGates({ ...long500(rows(16, 16)), benchmark: { end_reason: "ego_blocked" } }).L4.status, "fail");
  assert.equal(evaluateLongGates(long500(rows(16, 16, { gc: false }))).L4.status, "fail");
  assert.match(evaluateLongGates(long500(rows(16, 16, { gc: false }))).L4.detail, /--expose-gc|not collected/);
  assert.equal(evaluateLongGates(long500(rows(16, 16).filter(row => row.at_m !== 100_000))).L4.status, "fail");
});

test("v05 L4 reports the slope of the live heap and of the core VmHWM against the distance", () => {
  const checkpoints = rows(16, 16).map(row => ({ ...row, heap_used_mib: 16 + row.at_m / 1e6, core_hwm_mib: 8 + 2 * row.at_m / 1e6 }));
  const gate = evaluateLongGates(long500(checkpoints)).L4;
  assert.ok(Math.abs(gate.heap_slope_mib_per_100km - 0.1) < 1e-9, String(gate.heap_slope_mib_per_100km));
  assert.ok(Math.abs(gate.core_slope_mib_per_100km - 0.2) < 1e-9);
});

test("v05 L6 compares travel time and detector flow against the spec tolerances and only reports", () => {
  assert.deepEqual(EQUIVALENCE_TOLERANCE, { travel_time: 0.05, flow: 0.1 });
  const gates = evaluateLongGates(clean(), { equivalence: { travel_time_s: { window: 360, full: 350 }, flow_veh_per_h: { window: 1100, full: 1200 } } });
  assert.equal(gates.L6.status, "report");
  assert.ok(Math.abs(gates.L6.travel_time_rel_diff - 10 / 350) < 1e-12);
  assert.equal(gates.L6.travel_time_within, true);
  assert.equal(gates.L6.flow_within, true);
  const off = evaluateLongGates(clean(), { equivalence: { travel_time_s: { window: 400, full: 350 }, flow_veh_per_h: { window: 1000, full: 1200 } } });
  assert.equal(off.L6.status, "report", "a miss is reported, not a failure");
  assert.equal(off.L6.travel_time_within, false);
  assert.equal(off.L6.flow_within, false);
});
