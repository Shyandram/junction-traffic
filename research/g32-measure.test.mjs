import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { expSmooth, thiemannSmooth } from "./g32/smooth.mjs";
import { traceFromFrames, traceFromBody, bodyLateralAccel, firstBrakeOnset, peakDecel, jerkSeries, peakJerk, minTtc, lateralAccel, peakLateralAccel,
  t0BodyEdgeCrossing, spacingFrontToFront, headwayRecovery } from "./g32/measure.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createEgoBrakingReplay } from "./corridor-ego-braking-demo.mjs";

// registered smoothing (acceptance-params.json: Tx 0.5, Tv 1, Ta 4, cutoff_T 3, Thiemann et al. 2008, G32A-15)
const REG = JSON.parse(readFileSync(join(import.meta.dirname, "g32", "acceptance-params.json"), "utf8")).ngsim.smoothing;   // registered: Tx 0.5, Tv 1, Ta 4, cutoff_T 3
const C = { cutoff_T: REG.cutoff_T };

// n samples 0.1 s apart; f(k) gives { x, y, speed, vy, length_m, width_m } (missing fields get defaults); accel is the speed difference.
const lin = (n, f) => {
  const tr = { id: "t", dt_s: 0.1, tick: [], t_s: [], x: [], y: [], speed: [], vy: [], accel: [], length_m: 4, width_m: 1.8 };
  for (let k = 0; k < n; k++) {
    const s = f(k);
    tr.tick.push(k + 1); tr.t_s.push(0.1 * k); tr.x.push(s.x ?? 0); tr.y.push(s.y ?? 0); tr.speed.push(s.speed ?? 0); tr.vy.push(s.vy ?? 0);
    tr.accel.push(k === 0 ? null : (tr.speed[k] - tr.speed[k - 1]) / 0.1);
    if (s.length_m !== undefined) tr.length_m = s.length_m;
    if (s.width_m !== undefined) tr.width_m = s.width_m;
  }
  return tr;
};

test("g32 expSmooth keeps constants and linear ramps away from the edges", () => {
  const t = Array.from({ length: 400 }, (_, i) => i * 0.1);
  assert.ok(expSmooth(t, t.map(() => 3), 1, C).every(v => Math.abs(v - 3) < 1e-9));
  const s = expSmooth(t, t.map(x => 2 * x), 1, C);
  for (let i = 100; i < 300; i++) assert.ok(Math.abs(s[i] - 2 * t[i]) < 1e-6);   // more than 10 s (> 3T) from the edges
});
test("g32 expSmooth keeps a constant and a ramp at the edges because the window shrinks instead of going one-sided", () => {
  const t = Array.from({ length: 100 }, (_, i) => i * 0.1);
  const s = expSmooth(t, t.map(() => 3), 1, C);
  assert.equal(s.length, 100);
  assert.ok(s.every(v => Math.abs(v - 3) < 1e-9));
  const r = expSmooth(t, t.map(x => 2 * x), 1, C);
  for (const i of [0, 1, 3, 98, 99]) assert.ok(Math.abs(r[i] - 2 * t[i]) < 1e-9, `ramp at index ${i}`);   // symmetric windows of 1, 3, 7 samples at the ends
  assert.equal(expSmooth(t, t.map((_, i) => (i === 3 ? 1 : 0)), 1, C)[0], 0);                          // the first sample only sees itself
});
test("g32 expSmooth keeps the window symmetric on absolute NGSIM-like times (jitter of about 1e-7 s at 1.1e9 s)", () => {
  const BASE = 1118846980, t = Array.from({ length: 120 }, (_, i) => BASE + (i - 20) / 10);   // ms-resolution times as doubles
  const r = expSmooth(t, t.map(u => 2 * (u - BASE)), 0.5, C);
  for (let i = 0; i < t.length; i++) assert.ok(Math.abs(r[i] - 2 * (t[i] - BASE)) < 1e-5, `ramp at index ${i}`);   // a one-sided window (slack 1e-9) gave metres of error next to the ends
});
test("g32 expSmooth rejects bad input instead of returning numbers", () => {
  assert.throws(() => expSmooth([0, 1], [1], 1, C), /equal length/);
  assert.throws(() => expSmooth([0, 1], [1, 2], 0, C), /kernel width/);
  assert.throws(() => expSmooth([0, 0], [1, 2], 1, C), /increasing/);
  assert.throws(() => expSmooth([0, 1], [1, NaN], 1, C), /finite/);
  assert.throws(() => expSmooth([0, 1], [1, 2], 1), /cutoff_T/);
  assert.throws(() => expSmooth([0, 1], [1, 2], 1, { cutoff_T: 0 }), /cutoff_T/);
  assert.throws(() => thiemannSmooth([0, 1], [1, 2], { Tx_s: 0.5, Tv_s: 1, Ta_s: 4 }), /cutoff_T/);
});
test("g32 thiemannSmooth reproduces a constant, a linear ramp and a quadratic in the interior with the registered widths", () => {
  const t = Array.from({ length: 600 }, (_, i) => i * 0.1);
  const c = thiemannSmooth(t, t.map(() => 7), REG);
  assert.ok(c.x_s.every(v => Math.abs(v - 7) < 1e-9) && c.v_s.every(v => Math.abs(v) < 1e-9) && c.a_s.every(v => Math.abs(v) < 1e-9));
  const l = thiemannSmooth(t, t.map(x => 3 + 2 * x), REG);
  for (let i = 0; i < t.length; i++) { assert.ok(Math.abs(l.x_s[i] - (3 + 2 * t[i])) < 1e-9); assert.ok(Math.abs(l.v_s[i] - 2) < 1e-9); assert.ok(Math.abs(l.a_s[i]) < 1e-9); }
  const a = 1.5, v0 = 4, q = thiemannSmooth(t, t.map(x => 0.5 * a * x * x + v0 * x), REG);
  for (let i = 200; i < 400; i++) { assert.ok(Math.abs(q.v_s[i] - (v0 + a * t[i])) < 1e-6); assert.ok(Math.abs(q.a_s[i] - a) < 1e-6); }
});
test("g32 thiemannSmooth differences the raw positions with eqs. 2 and 3 (exact for a quadratic, also on an uneven grid) and the endpoint rules hold", () => {
  const tiny = { Tx_s: 1e-9, Tv_s: 1e-9, Ta_s: 1e-9, cutoff_T: REG.cutoff_T };   // kernels so narrow that every sample only sees itself: v_s = V and a_s = A
  const a = -2, v0 = 3, f = (t) => 0.5 * a * t * t + v0 * t + 1;
  const even = Array.from({ length: 40 }, (_, i) => i * 0.1), uneven = [0, 0.1, 0.25, 0.3, 0.5, 0.9, 1.0, 1.4, 1.5, 2.0];
  for (const t of [even, uneven]) {
    const r = thiemannSmooth(t, t.map(f), tiny);
    for (let i = 1; i < t.length - 1; i++) { assert.ok(Math.abs(r.v_s[i] - (v0 + a * t[i])) < 1e-9, `V ${i}`); assert.ok(Math.abs(r.a_s[i] - a) < 1e-9, `A ${i}`); }
    const n = t.length;
    assert.ok(Math.abs(r.v_s[0] - (f(t[1]) - f(t[0])) / (t[1] - t[0])) < 1e-9);                 // one-sided first difference
    assert.ok(Math.abs(r.v_s[n - 1] - (f(t[n - 1]) - f(t[n - 2])) / (t[n - 1] - t[n - 2])) < 1e-9);
    assert.equal(r.a_s[0], r.a_s[1]); assert.equal(r.a_s[n - 1], r.a_s[n - 2]);                  // A copies the nearest interior A
  }
  const t5 = [0, 1, 2, 3, 4], sq = t5.map(x => x * x), r5 = thiemannSmooth(t5, sq, tiny);        // eq. 2 and 3 by hand: V(2) = (9 - 1) / 2, A(2) = 9 - 8 + 1
  assert.equal(r5.v_s[2], 4); assert.equal(r5.a_s[2], 2);
});
test("g32 thiemannSmooth smooths x, v and a from the raw data independently (a different Tx leaves v_s and a_s unchanged)", () => {
  const t = Array.from({ length: 400 }, (_, i) => i * 0.1), x = t.map((v, i) => (v >= 20 ? 1 : 0) + 0.01 * Math.sin(i));
  const a = thiemannSmooth(t, x, REG), b = thiemannSmooth(t, x, { ...REG, Tx_s: 2 }), c = thiemannSmooth(t, x, { ...REG, Ta_s: 1 });
  assert.deepEqual(a.v_s, b.v_s); assert.deepEqual(a.a_s, b.a_s); assert.notDeepEqual(a.x_s, b.x_s);
  assert.deepEqual(a.x_s, c.x_s); assert.deepEqual(a.v_s, c.v_s); assert.notDeepEqual(a.a_s, c.a_s);
  const d = thiemannSmooth(t, x, { ...REG, Tv_s: 4 });
  assert.deepEqual(a.a_s, d.a_s); assert.notDeepEqual(a.v_s, d.v_s);
});
test("g32 the registered cutoff is 3 kernel widths and the window shrinks symmetrically at the boundaries", () => {
  assert.equal(REG.cutoff_T, 3);
  const t = Array.from({ length: 200 }, (_, i) => i * 0.1), T = 1, imp = (j) => t.map((_, i) => (i === j ? 1 : 0));
  const at3 = expSmooth(t, imp(100), T, { cutoff_T: REG.cutoff_T });
  assert.ok(at3[130] > 0);                                  // exactly 3 T = 3 s away: inside the window
  assert.equal(at3[131], 0);                                // 3.1 s away: outside
  assert.ok(at3[70] > 0 && at3[69] === 0);
  // near the start the window half-width is the distance to the boundary: sample 4 sees samples 0..8 only
  const edge = expSmooth(t, imp(9), T, { cutoff_T: REG.cutoff_T });
  assert.equal(edge[4], 0); assert.ok(edge[5] > 0);
});
test("g32 trace accel matches applied_actions.acceleration_mps2 on the ego-braking demo", () => {
  const { scenario, actions } = createEgoBrakingReplay("brake"); const world = new CorridorWorld(); world.reset(scenario);
  const frames = actions.map(a => world.step(a)); const tr = traceFromFrames(frames, "follower", scenario.manifest.step_ns / 1e9);
  let n = 0;
  frames.forEach(f => { const ap = f.applied_actions.follower; const k = tr.tick.indexOf(f.observation.tick); if (ap && k > 0) { assert.ok(Math.abs(tr.accel[k] - ap.acceleration_mps2) < 1e-9); n++; } });
  assert.ok(n > 100);
});
test("g32 firstBrakeOnset is null for a car that never brakes and uses the interval start otherwise", () => {
  const flat = lin(50, k => ({ x: 15 * 0.1 * k, speed: 15 }));
  assert.equal(firstBrakeOnset(flat, { from_tick: 1, t0_s: 1 }), null);
  const brk = lin(50, k => ({ x: 0, speed: k < 20 ? 15 : 15 - 2 * (k - 19) * 0.1 }));   // braking at 2 m/s^2 from the 20th sample
  const r = firstBrakeOnset(brk, { from_tick: 1, t0_s: 1 });
  assert.equal(r.tick, brk.tick[20]); assert.ok(Math.abs(r.onset_s - brk.t_s[19]) < 1e-12); assert.ok(Math.abs(r.rel_t0_s - (brk.t_s[19] - 1)) < 1e-12);
});
test("g32 firstBrakeOnset ignores braking before from_tick and below the threshold", () => {
  const brk = lin(50, k => ({ speed: k < 20 ? 15 : 15 - 2 * (k - 19) * 0.1 }));
  assert.equal(firstBrakeOnset(brk, { from_tick: 30, t0_s: 0 }).tick, brk.tick[29]);      // braking continues, first sample at or after from_tick
  const gentle = lin(50, k => ({ speed: 15 - 0.05 * k * 0.1 }));                          // 0.05 m/s^2 < 0.1
  assert.equal(firstBrakeOnset(gentle, { from_tick: 1, t0_s: 0 }), null);
  assert.ok(firstBrakeOnset(gentle, { from_tick: 1, t0_s: 0, threshold_mps2: 0.04 }));
});
test("g32 minTtc is Infinity when the follower never closes in and exact when it does", () => {
  const lead = lin(50, k => ({ x: 100 + 10 * 0.1 * k, speed: 10, length_m: 4, width_m: 1.8 }));
  const slow = lin(50, k => ({ x: 10 * 0.1 * k, speed: 10, length_m: 4, width_m: 1.8 }));
  assert.deepEqual(minTtc(slow, lead), { min_ttc_s: Infinity, tick: null });
  const fast = lin(50, k => ({ x: 20 * 0.1 * k, speed: 20, length_m: 4, width_m: 1.8 }));
  const r = minTtc(fast, lead); assert.ok(Math.abs(r.min_ttc_s - (149 - 98 - 4) / 10) < 1e-9);   // smallest at the last sample: lead x 149, follower x 98, bumper gap 47 m, closing speed 10 m/s
  assert.equal(r.tick, fast.tick.at(-1));
});
test("g32 minTtc uses the bumper gap and only same-tick pairs", () => {
  const lead = lin(10, k => ({ x: 50, speed: 0, length_m: 4 }));
  const fol = lin(10, k => ({ x: 10 * 0.1 * k, speed: 10, length_m: 6 }));
  const r = minTtc(fol, lead);                                                           // gap = 50 - x - 5 at the last sample x = 9
  assert.ok(Math.abs(r.min_ttc_s - (50 - 9 - 5) / 10) < 1e-9); assert.equal(r.tick, 10);
  const late = lin(10, k => ({ x: 50, speed: 0 })); late.tick = late.tick.map(t => t + 100);
  assert.deepEqual(minTtc(fol, late), { min_ttc_s: Infinity, tick: null });
});
test("g32 a vehicle that leaves the observation midway yields a shorter trace without throwing", () => {
  const frames = [1, 2, 3, 4].map(tick => ({ observation: { tick, agents: tick < 3 ? [{ id: "a", position_m: [tick, 0, 0], velocity_mps: [1, 0, 0], length_m: 4, width_m: 1.8 }] : [] }, applied_actions: {}, events: [] }));
  const tr = traceFromFrames(frames, "a", 0.1); assert.deepEqual(tr.tick, [1, 2]); assert.deepEqual(tr.accel, [null, 0]);
  assert.equal(firstBrakeOnset(tr, { from_tick: 1, t0_s: 0 }), null); assert.equal(peakDecel(tr, { from_tick: 1, to_tick: 9 }), 0);
  const none = traceFromFrames(frames, "missing", 0.1);
  assert.deepEqual(none.tick, []); assert.equal(peakDecel(none, { from_tick: 1, to_tick: 9 }), null); assert.equal(peakJerk(none, { from_tick: 1, to_tick: 9 }), null);
  assert.equal(t0BodyEdgeCrossing(none, { line_y_m: 1, direction: 1 }), null); assert.equal(peakLateralAccel(none), null);
  assert.deepEqual(minTtc(none, tr), { min_ttc_s: Infinity, tick: null });
});
test("g32 peakDecel reports the largest deceleration as a positive number and 0 for a car that only accelerates", () => {
  const brk = lin(50, k => ({ speed: 15 - (k < 10 ? 0 : 3 * (k - 9) * 0.1) }));
  assert.ok(Math.abs(peakDecel(brk, { from_tick: 1, to_tick: 50 }) - 3) < 1e-9);
  assert.equal(peakDecel(brk, { from_tick: 1, to_tick: 5 }), 0);
  const acc = lin(20, k => ({ speed: 5 + k * 0.1 }));
  assert.equal(peakDecel(acc, { from_tick: 1, to_tick: 20 }), 0);
  assert.equal(peakDecel(acc, { from_tick: 100, to_tick: 200 }), null);
});
test("g32 t0BodyEdgeCrossing interpolates between samples and is null without a crossing", () => {
  const y = lin(21, k => ({ y: 0.1 * k, width_m: 1.8 }));            // 0 to 2 m, leading edge y + 0.9
  const t0 = t0BodyEdgeCrossing(y, { line_y_m: 1.75, direction: 1 });  // y + 0.9 = 1.75 -> y = 0.85 -> k = 8.5 -> t = 0.85 s
  assert.ok(Math.abs(t0 - 0.85) < 1e-9);
  assert.equal(t0BodyEdgeCrossing(y, { line_y_m: 5, direction: 1 }), null);
});
test("g32 t0BodyEdgeCrossing handles the negative direction and throws for an edge already past the line", () => {
  const down = lin(21, k => ({ y: 2 - 0.1 * k, width_m: 1.8 }));       // trailing edge y - 0.9 falls through 0.25 at y = 1.15 -> k = 8.5
  assert.ok(Math.abs(t0BodyEdgeCrossing(down, { line_y_m: 0.25, direction: -1 }) - 0.85) < 1e-9);
  const past = lin(21, k => ({ y: 3 + 0.1 * k }));
  assert.throws(() => t0BodyEdgeCrossing(past, { line_y_m: 1, direction: 1 }), /already past the line/);
  assert.equal(t0BodyEdgeCrossing(lin(21, k => ({ y: 0.01 * k })), { line_y_m: 5, direction: 1 }), null);   // never crosses: null, not an error
  assert.throws(() => t0BodyEdgeCrossing(past, { line_y_m: 1, direction: 0 }), /direction/);
});
test("g32 headwayRecovery reports recovered:false at max_s and the crossing time otherwise", () => {
  const lead = lin(200, k => ({ x: 50 + 10 * 0.1 * k, speed: 10, length_m: 4 }));
  const never = lin(200, k => ({ x: 10 * 0.1 * k, speed: 10, length_m: 4 }));          // front gap 50 m, THW 5 s
  assert.deepEqual(headwayRecovery(never, lead, { t0_s: 0, pre_thw_s: 100, max_s: 5 }), { time_s: 5, recovered: false });
  assert.deepEqual(headwayRecovery(never, lead, { t0_s: 0, pre_thw_s: 5, max_s: 5 }), { time_s: 0, recovered: true });
});
test("g32 headwayRecovery finds the first sample at 90 percent, skips a stopped follower and is null with nothing usable", () => {
  const lead = lin(100, k => ({ x: 100 + 2.5 * (0.1 * k) ** 2, speed: 10, length_m: 4 }));
  const fol = lin(100, k => ({ x: 10 * 0.1 * k, speed: 10, length_m: 4 }));              // THW = 10 + 0.25 t^2 - t
  const r = headwayRecovery(fol, lead, { t0_s: 0, pre_thw_s: 12, fraction: 0.9, max_s: 8 });   // 10.8 s first reached at t = 4.7 s
  assert.equal(r.recovered, true); assert.ok(Math.abs(r.time_s - 4.7) < 1e-9);
  const still = lin(100, k => ({ x: 50, speed: 10 })), stopFirst = lin(100, k => ({ x: 0, speed: k === 0 ? 0 : 10 }));
  assert.deepEqual(headwayRecovery(stopFirst, still, { t0_s: 0, pre_thw_s: 100, max_s: 3 }), { time_s: 3, recovered: false });   // THW 5 s, the speed-0 sample is skipped
  const creeping = lin(100, k => ({ x: 0, speed: k < 20 ? 0.5 : 10 }));                    // spacing 50 m: THW 100 s while creeping, 5 s after
  assert.equal(headwayRecovery(creeping, still, { t0_s: 0, pre_thw_s: 100, max_s: 3 }).recovered, true);
  assert.deepEqual(headwayRecovery(creeping, still, { t0_s: 0, pre_thw_s: 100, max_s: 3, min_speed_mps: 1 }), { time_s: 3, recovered: false });
  assert.equal(headwayRecovery(creeping, still, { t0_s: 0, pre_thw_s: 100, max_s: 1.5, min_speed_mps: 1 }), null);                 // every sample in the window is below 1 m/s
  const stopped = lin(20, k => ({ x: 0, speed: 0 }));
  assert.equal(headwayRecovery(stopped, lead, { t0_s: 0, pre_thw_s: 1, max_s: 1 }), null);
  assert.throws(() => headwayRecovery(stopped, lead, { t0_s: 0, pre_thw_s: 1 }), /max_s/);
});
test("g32 spacingFrontToFront measures from front to front and skips ticks missing from either trace", () => {
  const lead = lin(5, k => ({ x: 30, length_m: 5 })), fol = lin(5, k => ({ x: 10, length_m: 3 }));
  fol.tick[2] = 99;                                                                        // no matching leader tick
  const s = spacingFrontToFront(fol, lead);
  assert.equal(s.length, 4); assert.ok(s.every(r => Math.abs(r.spacing_m - ((30 + 2.5) - (10 + 1.5))) < 1e-12));
});
test("g32 peakJerk of a constant-rate ramp equals that rate", () => {
  const tr = lin(60, k => ({ x: 0, speed: 20 - 0.5 * (k * 0.1) ** 2 / 2 * 2 }));    // acceleration -t, so jerk -1 m/s^3
  const j = peakJerk(tr, { from_tick: 5, to_tick: 55 }); assert.ok(Math.abs(j.max_abs_mps3 - 1) < 0.02);
  assert.equal(j.max_rise_mps3, 0);                                                        // the acceleration never rises
  const js = jerkSeries(tr); assert.equal(js[0], null); assert.equal(js[1], null); assert.ok(Math.abs(js[10] + 1) < 1e-9);
  assert.equal(peakJerk(tr, { from_tick: 500, to_tick: 600 }), null);
});
test("g32 lateral acceleration is the vy backward difference and bodyLateralAccel is the body's own ay", () => {
  const tr = lin(10, k => ({ vy: 0.5 * 0.1 * k }));                                        // 0.5 m/s^2
  assert.equal(lateralAccel(tr)[0], null); assert.ok(Math.abs(peakLateralAccel(tr) - 0.5) < 1e-9);
  const body = traceFromBody(Array.from({ length: 6 }, (_, k) => ({ t_s: 0.1 * k, x: k, y: 0.01 * k, speed: 10, ay: k === 3 ? -2.5 : 0.1 })), { id: "b", dt_s: 0.1, length_m: 4.6, width_m: 1.8 });
  assert.deepEqual(bodyLateralAccel(body), [0.1, 0.1, 0.1, -2.5, 0.1, 0.1]);
  assert.equal(lateralAccel(body)[0], null); assert.ok(Math.abs(lateralAccel(body)[3] - 0) < 1e-9);   // the vy difference is independent of ay
  assert.deepEqual(bodyLateralAccel(tr), tr.tick.map(() => null));
});
test("g32 traceFromBody derives ticks, accel and vy from the samples", () => {
  const body = traceFromBody(Array.from({ length: 6 }, (_, k) => ({ t_s: 0.1 * k, x: 2 * k, y: 0.2 * k, speed: 20 - 2 * 0.1 * k, ay: 0 })), { id: "b", dt_s: 0.1, length_m: 4.6, width_m: 1.8 });
  assert.deepEqual(body.tick, [0, 1, 2, 3, 4, 5]);
  assert.equal(body.accel[0], null); assert.ok(body.accel.slice(1).every(a => Math.abs(a + 2) < 1e-9));
  assert.ok(body.vy.every(v => Math.abs(v - 2) < 1e-9)); assert.equal(body.length_m, 4.6);
  assert.throws(() => traceFromBody([], { id: "b", length_m: 4, width_m: 2 }), /dt_s/);
  const dup = [0, 0.04, 0.2].map(t => ({ t_s: t, x: t, y: 0, speed: 1, ay: 0 }));                // 0 and 0.04 both round to tick 0
  assert.throws(() => traceFromBody(dup, { id: "b", dt_s: 0.1, length_m: 4, width_m: 2 }), /same tick/);
});
