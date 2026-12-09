// T19: the pure functions of incident-cpp-compare.mjs on synthetic inputs (no field data, no backend run).
import assert from "node:assert/strict";
import test from "node:test";

import {
  CONFIRMATION_TICKS, buildScene, entriesIn, firstLeftPass, frozenSets, hashChecks, k511, mapSpecHash, modelFrame, observerRecovery,
  recoveryProxy, residuals, restrictionCheck, rowOfFrame, scoreMinutes, traceOf,
} from "./incident-cpp-compare.mjs";

const lane = (count, speed = 80) => ({ count, speed_kmh: count ? speed : null });
const minute = (counts, speed) => counts.map(c => lane(c, speed));
const frame = (counts, speed = 80) => modelFrame(minute(counts, speed));

test("modelFrame: complete lanes only, flow-weighted speed", () => {
  assert.equal(modelFrame(null), null);
  assert.equal(modelFrame([lane(1), lane(1), lane(1)]), null);
  assert.equal(modelFrame([lane(1), lane(1), lane(1), { count: null, speed_kmh: null }]), null);
  const f = modelFrame([{ count: 1, speed_kmh: 60 }, { count: 3, speed_kmh: 100 }, lane(0), lane(0)]);
  assert.equal(f.count, 4);
  assert.equal(f.speed_kmh, 90);
});

test("residuals: cumulative error over complete pairs, signed and absolute, flags missing minutes", () => {
  const field = Array.from({ length: 10 }, () => frame([5, 5, 5, 5]));
  const model = Array.from({ length: 10 }, (_, i) => (i === 3 ? null : frame([4, 4, 4, 4])));
  const r = residuals(field, model, 2, 6);
  assert.equal(r.minute_pairs, 3);
  assert.equal(r.complete_pairs, false);
  assert.equal(r.observed_count, 60);
  assert.equal(r.simulated_count, 48);
  assert.ok(Math.abs(r.signed_error_pct + 20) < 1e-12);
  assert.ok(Math.abs(r.cumulative_error_pct - 20) < 1e-12);
  assert.equal(residuals(field, model, 5, 6).complete_pairs, true);
});

test("recoveryProxy: unconfirmed, observed and the no-deficit cases of score.py", () => {
  const control = Array.from({ length: 38 }, () => frame([5, 5, 5, 5], 100));
  const slow = frame([5, 5, 5, 5], 50), fast = frame([5, 5, 5, 5], 95);
  const dip = (recoverAt) => Array.from({ length: 38 }, (_, i) => (i >= 5 && i < recoverAt ? slow : fast));
  assert.deepEqual(recoveryProxy(dip(36), control), { status: "unconfirmed_in_available_minutes", seconds_after_release: null });
  assert.deepEqual(recoveryProxy(dip(32), control), { status: "observed_speed_proxy", seconds_after_release: 120 });
  assert.equal(recoveryProxy(control, control).status, "in_band_before_release");
  const flat = Array.from({ length: 38 }, (_, i) => (i === 28 ? null : fast));
  assert.equal(recoveryProxy(flat, control).status, "no_sampled_speed_deficit");
});

test("firstLeftPass: first minute after release with left-lane traffic, gaps counted", () => {
  const rows = Array.from({ length: 38 }, () => minute([0, 5, 5, 5]));
  rows[33] = minute([2, 5, 5, 5]);
  assert.deepEqual(firstLeftPass(rows), { status: "observed", minute_start_s: 180, prior_missing_minutes: 0 });
  rows[31] = null;
  assert.equal(firstLeftPass(rows).status, "observed_with_prior_gaps");
  assert.equal(firstLeftPass(Array.from({ length: 38 }, () => minute([0, 5, 5, 5]))).status, "unobserved");
});

test("scoreMinutes: closure and after windows [5, 30) and [30, 38) per station", () => {
  const series = { observed: { upstream: [], downstream: [] }, control: { upstream: [], downstream: [] }, lanes: {} };
  for (const name of ["upstream", "downstream"]) {
    series.observed[name] = Array.from({ length: 38 }, () => frame([10, 10, 10, 10]));
    series.control[name] = series.observed[name];
  }
  const model = Array.from({ length: 38 }, (_, i) => ({ upstream: minute(i < 30 ? [5, 5, 5, 5] : [10, 10, 10, 10], 90), downstream: minute([5, 5, 5, 5], 90) }));
  const s = scoreMinutes(series, model);
  assert.equal(s.downstream.closure.cumulative_error_pct, 50);
  assert.equal(s.downstream.after.cumulative_error_pct, 50);
  assert.equal(s.upstream.closure.cumulative_error_pct, 50);
  assert.equal(s.upstream.after.cumulative_error_pct, 0);
});

test("k511 reports the margin in percentage points and the 5 point bound, never a verdict on the run", () => {
  const side = (closure, after) => ({ upstream: { closure: { cumulative_error_pct: closure }, after: { cumulative_error_pct: after } }, downstream: { closure: { cumulative_error_pct: closure }, after: { cumulative_error_pct: after } } });
  const r = k511(side(21.7, 16.7), side(0.8, 26.9));
  assert.ok(Math.abs(r.downstream.closure.margin_pp - 20.9) < 1e-9);
  assert.equal(r.downstream.closure.within_bound, false);
  assert.equal(r.downstream.after.within_bound, true);
  assert.equal(k511(side(null, 1), side(2, 1)).downstream.closure.within_bound, null);
});

test("rowOfFrame maps C++ lane ids to section and lane, skips agents off the road, keeps spawn and despawn ids", () => {
  const row = rowOfFrame({ type: "frame", observation: { tick: 7, closed_lane_ids: ["controlled-0"], agents: [
    { id: "a", lane_id: "approach-2", position_m: [10, 0, 0], velocity_mps: [3, 4, 0] },
    { id: "b", lane_id: "controlled-0", position_m: [1272, 0, 0], velocity_mps: [20, 0, 0] },
    { id: "c", position_m: [0, 0, 0], velocity_mps: [0, 0, 0] }] },
  events: [{ type: "spawn", agent_id: "z" }, { type: "despawn", agent_id: "y", reason: "route_completed" }, { type: "lane_closed" }] });
  assert.deepEqual(row.agents, [["a", 0, 2, 10, 5], ["b", 1, 0, 1272, 20]]);
  assert.deepEqual(row.spawned, ["z"]);
  assert.deepEqual(row.exited, ["y"]);
  assert.deepEqual(row.closed, ["controlled-0"]);
});

test("traceOf: cumulative passed and exited, queue = slow vehicles on the approach plus pending requests, entries per lane, lane changes", () => {
  const rows = [
    { tick: 1, agents: [["a", 0, 0, 1000, 1], ["b", 0, 1, 1100, 30]], spawned: ["a", "b"], exited: [] },
    { tick: 2, agents: [["a", 0, 0, 1010, 1], ["b", 0, 2, 1130, 30]], spawned: [], exited: [] },
    { tick: 3, agents: [["a", 1, 0, 1275, 5], ["b", 1, 2, 1275, 30]], spawned: ["c"], exited: [] },
    { tick: 4, agents: [["a", 2, 0, 1300, 20]], spawned: [], exited: ["b"] },
  ];
  const t = traceOf(rows, { requestTicks: [1, 1, 3], statusOf: tick => (tick >= 2 && tick <= 3 ? "restricted" : "open"), obstructionX: 1270 });
  assert.equal(t.trace.length, 5);
  assert.deepEqual(t.trace.map(r => r.status), ["open", "open", "restricted", "restricted", "open"]);
  assert.deepEqual(t.trace.map(r => r.passed), [0, 0, 0, 1, 1]);
  assert.deepEqual(t.trace.map(r => r.exited), [0, 0, 0, 0, 1]);
  assert.deepEqual(t.trace.map(r => r.queue.vehicles), [0, 1, 1, 1 - 0 + 0, 0 + 0].map((_, i) => [0, 1, 1, 0, 0][i]));
  assert.equal(t.trace[1].queue.length_m, 270);
  assert.deepEqual(t.entries[0], [3]);
  assert.deepEqual(t.entries[2], [3]);
  assert.equal(t.lane_changes, 1);
  assert.throws(() => traceOf([{ tick: 2, agents: [], spawned: [], exited: [] }], { requestTicks: [], statusOf: () => "open", obstructionX: 1 }), /contiguous/);
});

test("restrictionCheck: all four conditions, and which one fails", () => {
  const ok = restrictionCheck({ closedEntries: [[10, 1400], [1600, 1700], [1650], [1800]], openEntries: [[1700], [], [], []], closeTick: 1500, reopenTick: 9000, eventsOk: true });
  assert.equal(ok.takes_effect, true);
  assert.deepEqual(entriesIn([[1, 5, 9], []], 2, 9), [2, 0]);
  const leak = restrictionCheck({ closedEntries: [[1600], [1600], [1650], [1800]], openEntries: [[1700], [], [], []], closeTick: 1500, reopenTick: 9000, eventsOk: true });
  assert.deepEqual(leak.failing, ["a"]);
  const full = restrictionCheck({ closedEntries: [[], [], [], []], openEntries: [[1700], [], [], []], closeTick: 1500, reopenTick: 9000, eventsOk: false });
  assert.deepEqual(full.failing, ["b", "d"]);
});

test("observerRecovery labels a right-censored episode insufficient_data and a confirmed one recovered", () => {
  const n = 1000, close = 100, reopen = 400;
  const reference = Array.from({ length: n + 1 }, (_, tick) => ({ tick, status: "open", passed: Math.floor(tick / 2), exited: Math.floor(tick / 2), queue: { vehicles: 0, length_m: 0 } }));
  // cumulative exits of the closed run: half the reference rate while closed, the reference rate afterwards (never catches up)
  let exits = 0;
  const closed = reference.map((r, i) => {
    if (i > 0) exits += r.tick > close && r.tick <= reopen ? (i % 4 === 0 ? 1 : 0) : (i % 2 === 0 ? 1 : 0);
    return { ...r, status: r.tick > close && r.tick <= reopen ? "restricted" : "open", exited: exits };
  });
  const censored = observerRecovery(reference, closed, close, reopen);
  assert.equal(censored.status, "right_censored");
  assert.match(censored.label, /insufficient_data/);
  assert.equal(censored.recovery_after_reopen_s, null);
  let extra = 0;
  const caught = closed.map(r => { if (r.tick > 600) extra = Math.min(r.tick - 600, 400); return { ...r, exited: r.exited + extra }; });
  const recovered = observerRecovery(reference, caught, close, reopen);
  assert.equal(recovered.status, "recovered");
  assert.equal(recovered.label, "recovered");
  assert.ok(recovered.recovery_after_reopen_s > 0);
  assert.equal(CONFIRMATION_TICKS, 300);
});

test("hashChecks needs equal demand hashes and the same demand file; map spec hash is a function of the shared fields only", () => {
  const demand = { geometry: { a: 1 }, width_m: 3.5, speed_mps: 30, vehicles: { car: {} }, step_s: 0.2, duration_s: 2280, close_s: 300, reopen_s: 1800, demand_sha256: "d", requests: [] };
  assert.equal(mapSpecHash(demand), mapSpecHash({ ...demand, requests: [{ id: "x" }], demand_sha256: "other" }));
  assert.notEqual(mapSpecHash(demand), mapSpecHash({ ...demand, width_m: 3.6 }));
  const run = (extra = {}) => ({ demand_sha256: "d", open_demand_sha256: "d", demand_file_sha256: "f", realised_network_sha256: "n", ...extra });
  const good = hashChecks({ demand, file_sha256: "f", requests_sha256: "d", map_spec_sha256: "m", backends: { junction_cpp: { run_hashes: run() }, sumo: { run_hashes: run() } } });
  assert.equal(good.all_required_equal, true);
  const bad = hashChecks({ demand, file_sha256: "f", requests_sha256: "d", map_spec_sha256: "m", backends: { junction_cpp: { run_hashes: run() }, sumo: { run_hashes: run({ demand_sha256: "e" }) } } });
  assert.equal(bad.all_required_equal, false);
});

test("buildScene: single-lane closure on controlled-0 only in the closed variant; behaviour_set only when given", () => {
  const input = { geometry: { entry: 0, upstream: 1170, obstruction: 1270, control_end: 1290, downstream: 1790, exit: 2290 }, width_m: 3.5, speed_mps: 30,
    vehicles: { car: { length_m: 4.63, width_m: 1.78 }, heavy_vehicle: { length_m: 11.1, width_m: 2.5 } }, step_s: 0.2, duration_s: 2280, close_s: 300, reopen_s: 1800,
    requests: [{ id: "r", type: "car", lane: 1, time_s: 1, speed_mps: 20 }] };
  const open = buildScene(input, "open", null), closed = buildScene(input, "closed", { seed: 1 });
  assert.deepEqual(open.closures, []);
  assert.deepEqual(closed.closures, [{ lane_id: "controlled-0", tick: 1500, until_tick: 9000 }]);
  assert.equal(open.manifest.closed_loop.behaviour_set, undefined);
  assert.deepEqual(closed.manifest.closed_loop.behaviour_set, { seed: 1 });
  assert.equal(closed.manifest.closed_loop.behaviour_legacy, undefined);
  assert.equal(closed.manifest.duration_ticks, 11400);
  assert.equal(closed.arrivals[0].start_lane_id, "approach-1");
});

test("the frozen sets: car entries of the Junction set and the primary car overrides of SUMO; heavy_vehicle and motorcycle entries are not what applies", () => {
  const { behaviourSet, sumoOverrides, frozen } = frozenSets();
  assert.equal(behaviourSet.seed, 42);
  const car = (quantity) => behaviourSet.parameter_set.entries.find(e => e.quantity === quantity && e.sourceKey === "car");
  assert.equal(car("gap").median, frozen.junction.values.gap_car_m);
  assert.equal(car("headway_s").median, frozen.junction.values.headway_car_s);
  assert.ok(!behaviourSet.parameter_set.entries.some(e => e.sourceKey === "heavy_vehicle"));
  assert.deepEqual(Object.keys(sumoOverrides.car).sort(), ["accel", "decel", "minGap", "sigma", "tau"]);
  assert.ok(Math.abs(Number(sumoOverrides.car.minGap) - frozen.sumo.values["car.minGap"]) < 1e-9); // written to 12 digits as text
  assert.equal(sumoOverrides.heavy_vehicle, undefined);
});
