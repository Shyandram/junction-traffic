import assert from "node:assert/strict";
import test from "node:test";

import { NOMINAL_CYCLE_S, superBlockWindows, windowSuperBlocks } from "./amit-metrics.mjs";
import { AMIT_RUN_SCHEMA, validateAmitRun } from "./amit-run.mjs";
import { AMIT_DELTA_METRICS, computeAmitDeltas } from "./delta.mjs";

const K = 1_000_000_000;

function cycle(key, times, { queued = true, first_s = times[0] ?? null } = {}) {
  return {
    green_start_ns: key, green_end_ns: key + 30 * K, coverage: "complete", queued, first_s,
    crossings: times.map((t_s, i) => ({ agent_id: `c${key}-${i}`, type: "car", t_s, channel: 0 })),
    entry_crossings: [], motion: { status: "paired", stop_distance_m: null, green_to_move_s: null, move_to_stop_s: null },
  };
}

function fieldRun({ clip = "A02-01", cycles = [], windows = [], trips = [] } = {}) {
  const run = {
    schema: AMIT_RUN_SCHEMA, engine: "field", clip, site: clip.slice(0, 3), data_role: "development", variant: null, seed: null,
    step_ns: 100_100_100, duration_ticks: 3000, channels: { count: 1 }, cycles, exit_windows: windows, partial_window: null, trips,
    admissions: [], pending_at_end: 0, collisions: 0, safety_brakes: null, frames_sha256: null,
  };
  assert.deepEqual(validateAmitRun(run), []);
  return run;
}

// One clip, one channel, two queued cycles. Site A03 (a 120 s nominal cycle), so each exit window is its own super-block.
// Cycle A crossings at 1, 1.2, 2.2 s (first_s 1, headways [0.2, 1.0]); cycle B at 3, 5, 8 s (first_s 3, headways [2, 3]).
// Exit windows car 10 and 20; trips of 10 s and 14 s.
function twoCycleField() {
  return fieldRun({ clip: "A03-01",
    cycles: [cycle(K, [1, 1.2, 2.2]), cycle(40 * K, [3, 5, 8])],
    windows: [{ start_s: 0, car: 10, motorcycle: 0 }, { start_s: 120, car: 20, motorcycle: 0 }],
    trips: [{ agent_id: "t1", type: "car", entry_s: 5, exit_s: 15 }, { agent_id: "t2", type: "car", entry_s: 20, exit_s: 34 }],
  });
}
const fieldRunA = twoCycleField();

test("δ refuses model runs", () => { assert.throws(() => computeAmitDeltas([{ ...fieldRunA, engine: "junction" }]), /field runs only/); });

test("lead δ is the half-width of the field mean", () => {
  // bootstrap means {1, 2, 3}
  assert.equal(computeAmitDeltas([twoCycleField()]).lead_mae_s.value, 1);
});

test("headway δ is the 95% W1 radius", () => {
  // W1(AA, F) = W1(BB, F) = 0.95, W1(AB, F) = 0 → q0.95 = 0.95
  assert.ok(Math.abs(computeAmitDeltas([twoCycleField()]).headway_w1_s.value - 0.95) < 1e-12);
});

test("share, WAPE and travel-time δ match hand values", () => {
  const d = computeAmitDeltas([twoCycleField()]);
  assert.equal(d.sub_half_second_share.value, 0.25);   // draw shares {0.5, 0.25, 0}
  assert.ok(Math.abs(d.exit_flow_wape_car.value - 1 / 3) < 1e-12);   // windows 10 and 20
  assert.equal(d.travel_time_mae_s.value, 2);          // trips 10 s and 14 s
});

test("a zero-mean relative δ is insufficient_data, never NaN (F5)", () => {
  const d = computeAmitDeltas([twoCycleField()]);
  assert.equal(d.exit_flow_wape_motorcycle.status, "insufficient_data");
  assert.equal(d.exit_flow_wape_motorcycle.value, null);
  assert.match(d.exit_flow_wape_motorcycle.reason, /zero field point/);
  for (const row of Object.values(d)) assert.ok(row.value === null || Number.isFinite(row.value));
});

test("δ covers the six primary metrics with their units, kinds and denominators", () => {
  const d = computeAmitDeltas([twoCycleField()]);
  assert.deepEqual(Object.keys(d).sort(), [...AMIT_DELTA_METRICS].sort());
  assert.deepEqual(AMIT_DELTA_METRICS, ["headway_w1_s", "sub_half_second_share", "lead_mae_s", "exit_flow_wape_car", "exit_flow_wape_motorcycle", "travel_time_mae_s"]);
  assert.deepEqual(Object.fromEntries(Object.entries(d).map(([m, r]) => [m, [r.unit, r.kind]])), {
    headway_w1_s: ["s", "radius_w1"], sub_half_second_share: ["1", "halfwidth"], lead_mae_s: ["s", "halfwidth"],
    exit_flow_wape_car: ["1", "relative_halfwidth"], exit_flow_wape_motorcycle: ["1", "relative_halfwidth"], travel_time_mae_s: ["s", "halfwidth"],
  });
  assert.deepEqual(d.lead_mae_s.blocks_by_clip, { "A03-01": 2 });
  assert.equal(d.lead_mae_s.field_point, 2);
  assert.equal(d.lead_mae_s.null_draws, 0);
  assert.equal(d.lead_mae_s.status, "locked");
  assert.equal(d.headway_w1_s.field_point, null);
  assert.equal(d.headway_w1_s.field_n, 4);
});

test("clips pool at the value level, not as a mean of per-clip means", () => {
  // Clip X: four queued cycles with first_s 1; clip Y: two with first_s 3. Pooled mean 10/6; the mean of clip means is 2.
  const x = fieldRun({ clip: "A02-01", cycles: [1, 2, 3, 4].map(i => cycle(i * 40 * K, [1, 2])) });
  const y = fieldRun({ clip: "A03-01", cycles: [1, 2].map(i => cycle(i * 40 * K, [3, 4])) });
  const d = computeAmitDeltas([y, x]);
  assert.ok(Math.abs(d.lead_mae_s.field_point - 10 / 6) < 1e-12);
  assert.equal(d.lead_mae_s.value, 0); // each stratum is constant, so every draw gives 10/6
  assert.deepEqual(d.lead_mae_s.blocks_by_clip, { "A02-01": 4, "A03-01": 2 });
  assert.deepEqual(Object.keys(d.lead_mae_s.per_clip), ["A02-01", "A03-01"]);
  assert.equal(d.lead_mae_s.per_clip["A03-01"].field_point, 3);
  assert.throws(() => computeAmitDeltas([x, x]), /duplicate clip A02-01/);
});

test("a stratum with fewer than 2 usable blocks makes the δ insufficient (F5)", () => {
  const x = twoCycleField();
  const y = fieldRun({ clip: "A03-02", cycles: [cycle(40 * K, [3, 4])], windows: [{ start_s: 0, car: 5, motorcycle: 1 }],
    trips: [{ agent_id: "u", type: "car", entry_s: 1, exit_s: 9 }] });
  const d = computeAmitDeltas([x, y]);
  assert.equal(d.lead_mae_s.status, "insufficient_data");
  assert.match(d.lead_mae_s.reason, /A03-02 has 1 usable block/);
  assert.deepEqual(d.lead_mae_s.usable_by_clip, { "A03-01": 2, "A03-02": 1 });
});

test("null draws make the δ insufficient rather than silently dropped (F5)", () => {
  // Three cycles, two queued (2 usable blocks): a resample drawing the unqueued cycle three times has no lead value.
  const run = fieldRun({ cycles: [cycle(K, [1, 2]), cycle(40 * K, [3, 4]), cycle(80 * K, [5, 6], { queued: false })],
    windows: [{ start_s: 0, car: 1, motorcycle: 1 }, { start_s: 120, car: 2, motorcycle: 1 }],
    trips: [{ agent_id: "a", type: "car", entry_s: 1, exit_s: 2 }, { agent_id: "b", type: "car", entry_s: 1, exit_s: 3 }] });
  const d = computeAmitDeltas([run], { draws: 400 });
  assert.deepEqual(d.lead_mae_s.usable_by_clip, { "A02-01": 2 });
  assert.equal(d.lead_mae_s.status, "insufficient_data");
  assert.ok(d.lead_mae_s.null_draws > 0);
  assert.match(d.lead_mae_s.reason, /null draws/);
});

test("δ is deterministic for a given seed", () => {
  const a = computeAmitDeltas([twoCycleField()], { draws: 500, seed: 42 });
  const b = computeAmitDeltas([twoCycleField()], { draws: 500, seed: 42 });
  assert.deepEqual(a, b);
});

test("exit-flow δ resamples cycle-aligned super-blocks: a periodic series loses its phase-mixing width", () => {
  // Counts repeat 10, 30, 2 with a 360 s period, as a 180 s cycle does against 120 s windows. At A02 (3-window
  // super-blocks) every super-block is {10, 30, 2}, so every draw has mean 14 and δ = 0. Resampled as single windows
  // (A03, 1-window super-blocks) the same counts give δ > 0.
  const windows = [10, 30, 2, 10, 30, 2, 10, 30, 2].map((car, i) => ({ start_s: 120 * i, car, motorcycle: 1 }));
  const at = clip => fieldRun({ clip, cycles: [cycle(K, [1, 2]), cycle(40 * K, [3, 4])], windows,
    trips: [{ agent_id: "a", type: "car", entry_s: 1, exit_s: 2 }, { agent_id: "b", type: "car", entry_s: 1, exit_s: 3 }] });
  const aligned = computeAmitDeltas([at("A02-01")], { draws: 2000 }).exit_flow_wape_car;
  const single = computeAmitDeltas([at("A03-01")], { draws: 2000 }).exit_flow_wape_car;
  assert.equal(aligned.status, "locked");
  assert.equal(aligned.value, 0);
  assert.deepEqual([aligned.units_by_clip, aligned.blocks_by_clip, aligned.resample], [{ "A02-01": 3 }, { "A02-01": 9 }, "cycle_super_block"]);
  assert.ok(single.value > 0.2, `single-window δ ${single.value}`);
  assert.deepEqual(single.units_by_clip, { "A03-01": 9 });
});

test("super-block length is lcm(cycle, 120 s) in windows; trailing windows are not a block", () => {
  assert.deepEqual(NOMINAL_CYCLE_S, { A02: 180, A03: 120 });
  assert.equal(superBlockWindows(180), 3);
  assert.equal(superBlockWindows(120), 1);
  assert.equal(superBlockWindows(150), 5);
  assert.equal(superBlockWindows(90), 3);
  const windows = Array.from({ length: 11 }, (_, i) => ({ start_s: 120 * i, car: 1, motorcycle: 1 }));
  assert.deepEqual(windowSuperBlocks(fieldRun({ clip: "A02-02", windows })), [[0, 120, 240], [360, 480, 600], [720, 840, 960]]);
  assert.throws(() => windowSuperBlocks(fieldRun({ clip: "A05-01", windows })), /no nominal cycle recorded for site A05/);
  assert.throws(() => superBlockWindows(180.5), /whole positive seconds/);
});

test("the W1 radius is the 0.95 quantile, not 0.90", () => {
  // One clip, three cycles with one headway each: 0.5, 1.5 and 4 s; F = {0.5, 1.5, 4}. Enumerating the 27 equally likely
  // draws gives W1(F*, F) = 0 (6/27), 1/3 (6/27), 5/6 (6/27), 7/6 (7/27), 1.5 (1/27), 2 (1/27). The CDF is 25/27 = 0.926
  // below 1.5 and 26/27 = 0.963 at 1.5, so q0.95 = 1.5 and q0.90 = 7/6.
  const run = fieldRun({ clip: "A03-01", cycles: [cycle(K, [0, 0.5]), cycle(40 * K, [0, 1.5]), cycle(80 * K, [0, 4])] });
  const d = computeAmitDeltas([run]).headway_w1_s;
  assert.equal(d.status, "locked");
  assert.ok(Math.abs(d.value - 1.5) < 1e-12, `radius ${d.value}`);
});

test("the bootstrap seed changes δ (seed 42 and 43 differ)", () => {
  const trips = Array.from({ length: 12 }, (_, i) => ({ agent_id: `t${i}`, type: "car", entry_s: 0, exit_s: 5 + i * i * 0.37 }));
  const run = fieldRun({ clip: "A03-01", trips });
  const a = computeAmitDeltas([run], { draws: 2000, seed: 42 }).travel_time_mae_s;
  const b = computeAmitDeltas([run], { draws: 2000, seed: 43 }).travel_time_mae_s;
  assert.equal(a.status, "locked"); assert.equal(b.status, "locked");
  assert.notEqual(a.value, b.value);
  assert.equal(a.seed, 42); assert.equal(b.seed, 43);
});
