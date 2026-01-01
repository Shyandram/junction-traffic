// v0.5 Task 7: the long-run gates L1 to L6 of the plan (docs/superpowers/plans/2026-12-08-v05-long-distance-benchmark.md, Task 7) on one LongEpisode record
// (port/long/long-episode.mjs record().long). Pure functions of the record and an optional context; no run is made here. Every threshold is a register constant
// (docs/superpowers/research/2026-12-09-v05-rules-register.md) and is fixed before any run; a gate that fails says why and is not tuned.
import { HEAP_CHECKPOINT_M, HEAP_RATIO_MAX, INVALID_FRONT_TICKS, INVALID_REAR_TICKS } from "../../port/long/long-episode.mjs";
import { TELEPORT_M } from "../../port/long/step-watch.mjs";

export const RTF_MIN = 50; // K-22, spec §7.3 T1: real-time factor of one core with the ego in the loop
export const L4_FROM_M = 100_000; // K-24: the reference distance of the memory gate
export const L4_TO_M = 500_000; // K-24: the gated distance
export const EQUIVALENCE_TOLERANCE = Object.freeze({ travel_time: 0.05, flow: 0.1 }); // K-23, spec §7.3 T2 (report only)
export { HEAP_CHECKPOINT_M, HEAP_RATIO_MAX, TELEPORT_M };

const finite = value => typeof value === "number" && Number.isFinite(value);
const gate = (id, status, detail, extra = {}) => ({ id, status, detail, ...extra });

// The validity mark of rules register K-17 to K-19 from the flags themselves (not the stored `valid`).
export function validityOf(long) {
  const reasons = [];
  if ((long.front_congested_ticks ?? 0) >= INVALID_FRONT_TICKS) reasons.push(`front_congested_ticks ${long.front_congested_ticks} >= ${INVALID_FRONT_TICKS}`);
  if ((long.rear_blocked_ticks ?? 0) >= INVALID_REAR_TICKS) reasons.push(`rear_blocked_ticks ${long.rear_blocked_ticks} >= ${INVALID_REAR_TICKS}`);
  if ((long.entry_unsafe_gap?.forced ?? 0) >= 1) reasons.push(`entry_unsafe_gap.forced ${long.entry_unsafe_gap.forced} >= 1`);
  return { valid: reasons.length === 0, reasons };
}

// Least-squares slope of y on the ego distance, per 100 km.
function slopePer100Km(rows, key) {
  const points = rows.filter(row => finite(row[key]) && finite(row.distance_m));
  if (points.length < 2) return null;
  const n = points.length, mx = points.reduce((s, p) => s + p.distance_m, 0) / n, my = points.reduce((s, p) => s + p[key], 0) / n;
  let sxx = 0, sxy = 0;
  for (const p of points) { sxx += (p.distance_m - mx) ** 2; sxy += (p.distance_m - mx) * (p[key] - my); }
  return sxx > 0 ? sxy / sxx * 100_000 : null;
}

function l1(long) {
  const value = long.realtime_factor;
  return gate("L1", finite(value) && value >= RTF_MIN ? "pass" : "fail", `real-time factor ${value} (>= ${RTF_MIN}, one core, ego in the loop)`, { value, threshold: RTF_MIN, wall_s: long.wall_s, sim_time_s: long.sim_time_s });
}

function l2(long) {
  const problems = [];
  const sum = long.retired + long.active_at_end + long.completed;
  if (long.conserved !== true) problems.push("the conservation flag is false");
  if (long.materialized !== sum) problems.push(`materialized ${long.materialized} != retired + active_at_end + completed ${sum}`);
  const steps = long.steps;
  if (!steps) problems.push("the record has no step watch");
  else {
    if (steps.teleports > 0) problems.push(`${steps.teleports} steps above ${TELEPORT_M} m (max ${steps.max_step_m} m)`);
    if (steps.nonfinite > 0) problems.push(`${steps.nonfinite} non-finite position or speed values`);
  }
  return gate("L2", problems.length === 0 ? "pass" : "fail", problems.length === 0 ? "conserved, no step above 5 m, no non-finite value" : `conservation: ${problems.join("; ")}`,
    { materialized: long.materialized, retired: long.retired, active_at_end: long.active_at_end, completed: long.completed, steps });
}

function l3(long, context) {
  if (!context.repeat) return gate("L3", "not_run", "needs the stream_sha256 of a second fresh process with the same scenario and seed");
  const same = typeof long.stream_sha256 === "string" && long.stream_sha256 === context.repeat.stream_sha256;
  return gate("L3", same ? "pass" : "fail", same ? "two fresh processes give the same stream_sha256" : `stream_sha256 differs: ${long.stream_sha256} against ${context.repeat.stream_sha256}`,
    { stream_sha256: long.stream_sha256, repeat_sha256: context.repeat.stream_sha256 });
}

function l4(record) {
  const { long } = record;
  if (!(long.route_distance_m >= L4_TO_M)) return gate("L4", "not_applicable", `the memory gate is the ${L4_TO_M / 1000} km run`);
  const problems = [];
  if (record.benchmark?.end_reason !== "goal_reached") problems.push(`end_reason ${record.benchmark?.end_reason}, not goal_reached`);
  const rows = long.checkpoints ?? [];
  const at = metres => rows.find(row => row.at_m === metres);
  const from = at(L4_FROM_M), to = at(L4_TO_M);
  if (!from) problems.push(`no checkpoint at ${L4_FROM_M} m`);
  if (!to) problems.push(`no checkpoint at ${L4_TO_M} m`);
  if (rows.some(row => row.gc !== true)) problems.push("a checkpoint was not collected (run with node --expose-gc)");
  const base = { heap_slope_mib_per_100km: slopePer100Km(rows, "heap_used_mib"), core_slope_mib_per_100km: slopePer100Km(rows, "core_hwm_mib"),
    heap_max_mib: rows.length ? Math.max(...rows.map(row => row.heap_used_mib)) : null, node_rss_peak_mib: long.node_rss_peak_mib, core_rss_peak_mib: long.core_rss_peak_mib,
    checkpoints: rows.length, threshold: HEAP_RATIO_MAX };
  if (!from || !to) return gate("L4", "fail", problems.join("; "), base);
  const heap_ratio = to.heap_used_mib / from.heap_used_mib, core_ratio = to.core_hwm_mib / from.core_hwm_mib;
  const node_rss_ratio = to.node_rss_mib / from.node_rss_mib;
  if (!(heap_ratio <= HEAP_RATIO_MAX)) problems.push(`live heap after gc ${to.heap_used_mib.toFixed(2)} MiB at ${L4_TO_M / 1000} km against ${from.heap_used_mib.toFixed(2)} MiB at ${L4_FROM_M / 1000} km: ${heap_ratio.toFixed(3)} > ${HEAP_RATIO_MAX}`);
  if (!(core_ratio <= HEAP_RATIO_MAX)) problems.push(`core VmHWM ${to.core_hwm_mib.toFixed(2)} MiB against ${from.core_hwm_mib.toFixed(2)} MiB: ${core_ratio.toFixed(3)} > ${HEAP_RATIO_MAX}`);
  return gate("L4", problems.length === 0 ? "pass" : "fail",
    problems.length === 0 ? `live heap ratio ${heap_ratio.toFixed(3)}, core VmHWM ratio ${core_ratio.toFixed(3)} (each <= ${HEAP_RATIO_MAX}); Node RSS ratio ${node_rss_ratio.toFixed(3)} is reported only` : problems.join("; "),
    { ...base, heap_ratio, core_ratio, node_rss_ratio, heap_at_100km_mib: from.heap_used_mib, heap_at_500km_mib: to.heap_used_mib, core_at_100km_mib: from.core_hwm_mib, core_at_500km_mib: to.core_hwm_mib });
}

const L5_FIELDS = ["front_congested_ticks", "front_empty_ticks", "rear_blocked_ticks", "rear_queue_truncated", "entry_unsafe_gap", "deferred_admissions", "valid"];
function l5(long) {
  const missing = L5_FIELDS.filter(name => long[name] === undefined || long[name] === null);
  const computed = validityOf(long);
  const problems = [];
  if (missing.length) problems.push(`missing from the record: ${missing.join(", ")}`);
  if (long.valid !== undefined && long.valid !== computed.valid) problems.push(`stored valid ${long.valid} does not match the flags (${computed.valid})`);
  return gate("L5", problems.length === 0 ? "pass" : "fail",
    problems.length === 0 ? `flags present; valid ${computed.valid}${computed.valid ? "" : ` (${computed.reasons.join("; ")}); a validity mark, not a gate failure`}` : problems.join("; "),
    { valid: computed.valid, reasons: computed.reasons, front_congested_ticks: long.front_congested_ticks, front_empty_ticks: long.front_empty_ticks, rear_blocked_ticks: long.rear_blocked_ticks,
      rear_queue_truncated: long.rear_queue_truncated, entry_unsafe_gap: long.entry_unsafe_gap, deferred_admissions: long.deferred_admissions });
}

function l6(context) {
  const eq = context.equivalence;
  if (!eq) return gate("L6", "not_run", "the 10 km full-micro equivalence is research/v05/longrun-equivalence.mjs");
  const rel = (a, b) => (finite(a) && finite(b) && b !== 0 ? Math.abs(a - b) / Math.abs(b) : null);
  const travel = rel(eq.travel_time_s?.window, eq.travel_time_s?.full), flow = rel(eq.flow_veh_per_h?.window, eq.flow_veh_per_h?.full);
  return gate("L6", "report", `travel time differs by ${travel === null ? "n/a" : (travel * 100).toFixed(2)} percent (tolerance ${EQUIVALENCE_TOLERANCE.travel_time * 100}), flow by ${flow === null ? "n/a" : (flow * 100).toFixed(2)} percent (tolerance ${EQUIVALENCE_TOLERANCE.flow * 100}); report only`,
    { travel_time_rel_diff: travel, flow_rel_diff: flow, travel_time_within: travel !== null && travel <= EQUIVALENCE_TOLERANCE.travel_time, flow_within: flow !== null && flow <= EQUIVALENCE_TOLERANCE.flow, ...eq });
}

// evaluateLongGates(record, { repeat: { stream_sha256 }, equivalence: { travel_time_s: { window, full }, flow_veh_per_h: { window, full } } }) -> { L1 .. L6 }
export function evaluateLongGates(record, context = {}) {
  const long = record.long;
  return { L1: l1(long), L2: l2(long), L3: l3(long, context), L4: l4(record), L5: l5(long), L6: l6(context) };
}
