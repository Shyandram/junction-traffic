// G32 layer 1, phase A task 9: the test harness itself (analytic model as its own subject, a deliberately wrong subject,
// the analytic identities) and the structure of the records. These tests never assert that VehicleBody passes layer 1:
// a result outside tolerance is a "fail" record, not a red test (plan ruling 4).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, loadLocked } from "../research/g32/acceptance.mjs";
import { vehicleSpec } from "./vehicle.js";
import {
  LAYER1_DEVIATIONS, analyticSubject, compareStep, deflationMetrics, findA, fmvssApplicable, fmvssRecordsFor,
  harnessClosure, harnessSha256, isoTrack, judgeCircle, judgeSwd, knownLagsTol, linearModel, linearStepResponse,
  mfdd, mfddRecordFor, openLoopLaneChangeSteer, poseInIsoCorridor, runLayer1, steadyYawGain, steerForAy, stepMetrics,
  swdSteer, swdYawDiagnostics,
} from "./g32-layer1.mjs";

const car = linearModel(vehicleSpec("car")), u = 22.2222;
const TOL = { gain_rel: 0.05, response_time_abs: 0.05, overshoot_abs: 0.05 };   // synthetic-subject tolerances, not model tolerances

// runLayer1 drives real VehicleBody runs; memoise per type list so the structure tests share them.
const cache = new Map();
const rowsFor = (types) => { const key = JSON.stringify(types ?? null); if (!cache.has(key)) cache.set(key, runLayer1(types ? { types } : {})); return cache.get(key); };

test("g32 the harness passes the analytic model as its own subject", () => {
  const ser = linearStepResponse(car, u, 0.01), m = stepMetrics(ser);
  assert.equal(compareStep(m, stepMetrics(linearStepResponse(car, u, 0.01)), TOL).verdict, "pass");
});

test("g32 the harness fails a subject whose gain is 20% off", () => {
  const m = stepMetrics(linearStepResponse(car, u, 0.01));
  assert.equal(compareStep({ ...m, gain: m.gain * 1.2 }, m, TOL).verdict, "fail");
});

test("g32 the harness fails a subject that is late or overshoots, and one that never responds", () => {
  const m = stepMetrics(linearStepResponse(car, u, 0.01));
  assert.equal(compareStep({ ...m, response_time_s: m.response_time_s + 0.2 }, m, TOL).verdict, "fail");
  assert.equal(compareStep({ ...m, overshoot: m.overshoot + 0.2 }, m, TOL).verdict, "fail");
  assert.equal(compareStep({ ...m, response_time_s: null }, m, TOL).verdict, "fail");
});

test("g32 steadyYawGain equals the long-time yaw rate of linearStepResponse", () => {
  const ser = linearStepResponse(car, u, 0.01, { t_end_s: 8 });
  assert.ok(Math.abs(ser.r.at(-1) / 0.01 - steadyYawGain(car, u)) / steadyYawGain(car, u) < 1e-3);
});

test("g32 stepMetrics of a first-order series has the analytic gain, response time and no overshoot", () => {
  const tau = 0.2, n = 4001, t_s = Array.from({ length: n }, (_, i) => i * 0.001), r = t_s.map((t) => 0.5 * (1 - Math.exp(-t / tau)));
  const m = stepMetrics({ t_s, r, delta: 0.25 });
  assert.ok(Math.abs(m.gain - 2) < 1e-3);
  assert.ok(Math.abs(m.response_time_s - tau * Math.log(10)) < 2e-3);
  assert.ok(m.overshoot < 1e-6);   // not exactly 0: the last-10% mean of the series sits a few 1e-9 below the peak (floating point and the tail average), so compare with a tolerance
});

test("g32 steerForAy is the analytic inverse of the lateral-acceleration relation", () => {
  const d = steerForAy(car, u, 0.1); assert.ok(Math.abs(u * steadyYawGain(car, u) * d - 0.1 * 9.80665) < 1e-9);
});

test("g32 knownLagsTol is the steering-rate lag plus the relaxation lag", () => {
  assert.ok(Math.abs(knownLagsTol({ steerRate: 0.9 }, 22.2222, 0.02) - (0.02 / 0.9 + 0.45 / 22.2222)) < 1e-12);
  assert.ok(Math.abs(knownLagsTol({ steerRate: 0.9 }, 22.2222, 0.02) - 0.0425) < 1e-3);
});

test("g32 circle and step_steer records exist for car, van, bus, truck, are finite, and two-wheelers are na", (t) => {
  const rows = rowsFor();
  // Diagnostic only (the records are a result, not an assertion): one line per record, shown in the TAP log.
  for (const r of rows) t.diagnostic(`layer1 ${r.test} ${r.verdict} ${JSON.stringify({ m: r.measured, ref: r.reference, tol: r.tolerance, err: r.errors })}`);
  for (const ty of ["car", "van", "bus", "truck"]) { assert.ok(rows.some((r) => r.test === `step_steer.${ty}`), ty); assert.equal(rows.filter((r) => r.test.startsWith(`circle.${ty}.`)).length, 2); }
  for (const ty of ["motorcycle", "bicycle"]) {
    const handlingRows = rows.filter((r) => r.type === ty && !r.test.startsWith("mfdd."));
    assert.ok(handlingRows.length > 0 && handlingRows.every((r) => r.verdict === "na" && r.notes), ty);
  }
  for (const r of rows.filter((r) => r.verdict !== "na")) {
    assert.ok(["pass", "fail", "recorded", "outside_scope"].includes(r.verdict), r.test);
    if (r.test.startsWith("circle.") || r.test.startsWith("step_steer.") || r.test.startsWith("understeer_gradient.")) {
      assert.ok(Number.isFinite(r.measured.gain ?? r.measured.yaw_gain ?? r.measured.deg_per_g), r.test);
    }
  }
});

test("g32 the steer for the target lateral acceleration comes from the linear model, and the tolerances from the lock", () => {
  const r = rowsFor(["car"]).find((x) => x.test === "step_steer.car");
  assert.ok(Math.abs(r.reference.delta_rad - steerForAy(linearModel(vehicleSpec("car")), 22.2222, 0.1)) < 1e-12);
  assert.equal(r.tolerance.gain_rel, loadLocked("A").step_steer.yaw_gain_rel_tol);
  assert.equal(r.tolerance.overshoot_abs, loadLocked("A").step_steer.overshoot_abs_tol);
  assert.ok(Math.abs(r.tolerance.response_time_abs - knownLagsTol(vehicleSpec("car"), 22.2222, r.reference.delta_rad)) < 1e-12);
  for (const row of rowsFor(["car"]).filter((x) => x.test.startsWith("circle.car."))) assert.equal(row.tolerance.yaw_gain_rel, loadLocked("A").circle.yaw_gain_rel_tol);
});

test("g32 the harness closure excludes the system under test and every record carries harness_sha256", () => {
  const files = harnessClosure();
  assert.ok(files.includes("physics/g32-layer1.mjs") && files.includes("physics/g32-linear-reference.mjs") && files.includes("research/g32/acceptance.mjs"));
  assert.ok(!files.some((f) => ["physics/vehicle.js", "physics/faults.js", "physics/weather.js", "physics/native-core.js", "physics/library-presets.js"].includes(f)));
  assert.match(harnessSha256(), /^[0-9a-f]{64}$/);
  assert.ok(rowsFor(["car"]).every((r) => r.harness_sha256 === harnessSha256()));
});

test("g32 the understeer gradient is reported in deg/g as recorded, with the K2 band only as a secondary reference", () => {
  const r = rowsFor(["car"]).find((x) => x.test === "understeer_gradient.car");
  assert.equal(r.verdict, "recorded"); assert.ok(Number.isFinite(r.measured.deg_per_g)); assert.deepEqual(r.reference.secondary_band_deg_per_g, [2, 4]);
  assert.ok(Math.abs(r.reference.analytic_deg_per_g - linearModel(vehicleSpec("car")).K * 9.80665 * 180 / Math.PI) < 1e-9);
});

// ---------------------------------------------------------------- Task 9 review carry-overs

test("g32 judgeCircle passes at settled speed, fails a 20%-off yaw rate, and fails an unsettled series with notes", () => {
  const delta = 0.01, uSettled = u * 0.95, tol = loadLocked("A").circle.yaw_gain_rel_tol;
  const rTarget = steadyYawGain(car, uSettled) * delta;
  const t_s = Array.from({ length: 401 }, (_, i) => i * 0.005); // 0..2.0 s
  const passSer = { t_s, r: t_s.map((t) => (t === 0 ? 0 : rTarget)), u_mps: t_s.map(() => uSettled) };
  const p = judgeCircle(passSer, car, delta, u, tol);
  assert.equal(p.verdict, "pass");
  assert.ok(Math.abs(p.reference.yaw_gain - steadyYawGain(car, uSettled)) < 1e-12);

  const offSer = { t_s, r: t_s.map((t) => (t === 0 ? 0 : rTarget * 1.2)), u_mps: t_s.map(() => uSettled) };
  assert.equal(judgeCircle(offSer, car, delta, u, tol).verdict, "fail");

  const tLong = Array.from({ length: 6001 }, (_, i) => i * 0.005); // 0..30 s, oscillating > 0.1% every step
  const neverSer = { t_s: tLong, r: tLong.map((_, i) => rTarget * (i % 2 === 0 ? 1 : 1.05)), u_mps: tLong.map(() => uSettled) };
  const f = judgeCircle(neverSer, car, delta, u, tol);
  assert.equal(f.verdict, "fail");
  assert.equal(f.measured.settled, false);
  assert.match(f.notes, /not settled/);
});

test("g32 linearStepResponse matches an independent exact state-space matrix exponential within 1e-9 in gain", () => {
  const expm3 = (M) => {
    const mul = (A, B) => Array.from({ length: 3 }, (_, i) => Array.from({ length: 3 }, (_, j) => A[i][0] * B[0][j] + A[i][1] * B[1][j] + A[i][2] * B[2][j]));
    const norm = Math.max(...M.flat().map(Math.abs));
    const s = Math.max(0, Math.ceil(Math.log2(Math.max(1, norm / 0.1))));
    const scale = 2 ** s;
    const A = M.map((row) => row.map((v) => v / scale));
    let res = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], term = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let k = 1; k <= 24; k++) {
      term = mul(term, A).map((row) => row.map((v) => v / k));
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) res[i][j] += term[i][j];
    }
    for (let i = 0; i < s; i++) res = mul(res, res);
    return res;
  };
  const cfg = loadLocked("A"), dt = 0.001, n = 4000;
  for (const [type, speed] of Object.entries(cfg.speeds_mps)) {
    const model = linearModel(vehicleSpec(type)), delta = steerForAy(model, speed, cfg.step_steer.ay_target_g);
    const { a, b, m, Iz, Cf, Cr } = model;
    const E = expm3([
      [-(Cf + Cr) / (m * speed) * dt, (-(a * Cf - b * Cr) / (m * speed) - speed) * dt, (Cf / m) * dt],
      [-(a * Cf - b * Cr) / (Iz * speed) * dt, -(a * a * Cf + b * b * Cr) / (Iz * speed) * dt, (a * Cf / Iz) * dt],
      [0, 0, 0],
    ]);
    const t_s = new Array(n + 1), r = new Array(n + 1);
    let vv = 0, rr = 0;
    for (let i = 0; i <= n; i++) {
      t_s[i] = i * dt; r[i] = rr;
      const vNext = E[0][0] * vv + E[0][1] * rr + E[0][2] * delta;
      const rNext = E[1][0] * vv + E[1][1] * rr + E[1][2] * delta;
      vv = vNext; rr = rNext;
    }
    const mRk4 = stepMetrics(linearStepResponse(model, speed, delta, { dt_s: dt, t_end_s: 4 }));
    const mExact = stepMetrics({ t_s, r, delta });
    assert.ok(Math.abs(mRk4.gain - mExact.gain) / Math.abs(mExact.gain) < 1e-9, `${type} gain`);
    assert.ok(Math.abs(mRk4.response_time_s - mExact.response_time_s) < 1e-4, `${type} response_time_s`);
    assert.ok(Math.abs(mRk4.overshoot - mExact.overshoot) < 1e-4, `${type} overshoot`);
  }
});

// ---------------------------------------------------------------- Task 10: ISO 3888 open-loop & FMVSS 126 sine with dwell

const sortByT = (ser) => {
  const idx = ser.t_s.map((_, i) => i).sort((a, b) => ser.t_s[a] - ser.t_s[b]);
  return { t_s: idx.map((i) => ser.t_s[i]), r: idx.map((i) => ser.r[i]), y_cg: idx.map((i) => ser.y_cg[i]) };
};

const f = loadLocked("A").fmvss126.freq_hz, q = 1 / f / 4;

test("g32 swdSteer waveform at the quarter points, dwell and return", () => {
  const A = 0.05, s = (t) => swdSteer(t, A);
  assert.ok(Math.abs(s(q) - A) < 1e-12); assert.ok(Math.abs(s(2 * q)) < 1e-12); assert.ok(Math.abs(s(3 * q) + A) < 1e-12);
  assert.ok(Math.abs(s(3 * q + 0.25) + A) < 1e-12);
  assert.ok(Math.abs(s(3 * q + 0.5 + q / 2) - A * Math.sin(2 * Math.PI * f * (3 * q + q / 2))) < 1e-12);
  assert.ok(Math.abs(s(1 / f + 0.5)) < 1e-12); assert.equal(s(1 / f + 0.5 + 0.1), 0);
});

test("g32 fmvssApplicable boundaries: 3500 kg uses 1.83 m, 3501 uses 1.52 m, 4536 applies, 4537 and two-wheelers are na", () => {
  assert.deepEqual([1500, 3500, 3501, 4536].map((m) => fmvssApplicable({ mass_kg: m, lean: false }).disp_min_m), [1.83, 1.83, 1.52, 1.52]);
  assert.equal(fmvssApplicable({ mass_kg: 4536, lean: false }).applies, true);
  for (const x of [{ mass_kg: 4537, lean: false }, { mass_kg: 150, lean: true }]) {
    const r = fmvssApplicable(x); assert.equal(r.applies, false); assert.ok(r.reason);
  }
});

test("g32 judgeSwd verdict logic on synthetic yaw-rate series", () => {
  const cfg = loadLocked("A").fmvss126, cos = 1 / f + cfg.dwell_s, rev = 0.5 / f;
  const mk = (r1, r175, y) => ({ t_s: [0, 0.9, cos + 1.0, cos + 1.75, cfg.disp_time_s], r: [0, 1.0, r1, r175, 0], y_cg: [0, 0, 0, 0, y] });
  const j = (r1, r175, y, mass = 1500, multiplier = 6.5) => judgeSwd(sortByT(mk(r1, r175, y)), { cos_s: cos, rev_s: rev, mass_kg: mass, multiplier }, cfg);
  assert.equal(j(0.34, 0.19, 1.83).stability.pass, true); assert.equal(j(0.36, 0.19, 1.83).stability.pass, false);
  assert.equal(j(0.34, 0.21, 1.83).stability.pass, false);
  assert.equal(j(0.34, 0.19, 1.83).responsiveness.pass, true); assert.equal(j(0.34, 0.19, 1.829).responsiveness.pass, false);
  assert.equal(j(0.34, 0.19, 1.52, 3501).responsiveness.pass, true); assert.equal(j(0.34, 0.19, 1.51, 3501).responsiveness.pass, false);
  assert.equal(j(0.34, 0.19, 0.1, 1500, 4.5).responsiveness, null);
});

test("g32 A is found by interpolating the slow ramp, checked on the analytic model as subject", () => {
  const model = linearModel(vehicleSpec("car")), A = findA(analyticSubject(model), 22.2222, loadLocked("A").fmvss126.slow_ramp);
  assert.ok(Math.abs(A - steerForAy(model, 22.2222, 0.3)) / A < 1e-3);
});

test("g32 FMVSS 126 records: car and van run all 11 amplitudes, bus, truck and two-wheelers are na, mass recorded", () => {
  const rows = rowsFor().filter((r) => r.test.startsWith("fmvss126."));
  for (const t of ["car", "van", "bus", "truck", "motorcycle", "bicycle"]) {
    const spec = vehicleSpec(t);
    const app = fmvssApplicable({ mass_kg: spec.mass, lean: Boolean(spec.lean) });
    const tRows = rows.filter((r) => r.type === t);
    if (app.applies) {
      assert.equal(tRows.length, 11, t);
      const cfgFmvss = loadLocked("A").fmvss126;
      const expectedSteerForAy = steerForAy(linearModel(spec), cfgFmvss.speed_kmh / 3.6, cfgFmvss.slow_ramp.target_ay_g);
      assert.ok(tRows.every((r) => ["pass", "fail"].includes(r.verdict) && Number.isFinite(r.measured.mass_kg) && typeof r.measured.saturated === "boolean"
        && Math.abs(r.reference.steer_for_ay_rad - expectedSteerForAy) < 1e-12
        && Number.isFinite(r.measured.stability.peak_time_s) && Number.isFinite(r.measured.stability.peak_yaw_rate_rad_s)
        && Number.isFinite(r.measured.stability.yaw_rate_1s_rad_s) && Number.isFinite(r.measured.stability.yaw_rate_1p75s_rad_s)
        && Array.isArray(r.deviations) && r.deviations.length > 0), t);
    } else {
      assert.ok(tRows.length > 0 && tRows.every((r) => r.verdict === "na" && r.notes), t);
    }
  }
});

test("g32 ISO 3888 records have no pass or fail, and part 2 is outside_scope above 3500 kg", () => {
  const rows = rowsFor().filter((r) => (r.type === "car" || r.type === "bus") && r.test.startsWith("iso3888."));
  assert.ok(rows.length > 0 && rows.every((r) => ["recorded", "outside_scope"].includes(r.verdict) && Array.isArray(r.deviations) && r.deviations.length > 0));
  assert.ok(rows.filter((r) => r.test.startsWith("iso3888.part2.bus")).length > 0);
  assert.ok(rows.filter((r) => r.test.startsWith("iso3888.part2.bus")).every((r) => r.verdict === "outside_scope"));
  assert.ok(rows.filter((r) => r.test.startsWith("iso3888.part1.bus")).length > 0);
  assert.ok(rows.filter((r) => r.test.startsWith("iso3888.part1.bus")).every((r) => r.verdict === "recorded"));
  for (const r of rows.filter((x) => x.verdict === "recorded")) {
    assert.equal(typeof r.measured.stays_in_corridor, "boolean");
    assert.ok(Number.isFinite(r.measured.max_ay_mps2) && Number.isFinite(r.measured.max_lateral_error_m));
  }
});

test("g32 open-loop steer amplitude is derived from the linear model only", () => {
  assert.doesNotMatch(readFileSync("physics/g32-linear-reference.mjs", "utf8"), /from "\.\/vehicle\.js"/);
  const { amp_rad, period_s } = openLoopLaneChangeSteer(linearModel(vehicleSpec("car")), 22.2222, 30, 3.5);
  assert.ok(amp_rad > 0 && Math.abs(period_s - 30 / 22.2222) < 1e-12);
});

test("g32 isoTrack builds gated sections and cones from lock A", () => {
  const w = 1.78, t1 = isoTrack(1, w), t2 = isoTrack(2, w);
  assert.equal(t1.sections.length, 4);
  assert.equal(t1.sections[0].x0, 0); assert.equal(t1.sections[0].x1, 15);
  assert.equal(t1.sections[1].x0, 45); assert.equal(t1.sections[1].centre_y, 3.5);
  assert.ok(Math.abs(t1.sections[0].width - (1.1 * w + 0.25)) < 1e-12);
  assert.equal(t2.sections.length, 3);
  assert.equal(t2.sections[2].width, Math.max(3, 1.3 * w + 0.25));
  assert.ok(t1.cones.length > 0 && t2.cones.length > 0);
});

test("g32 judgeSwd skips decaying first-half yaw rate, takes first local peak, checks opposite-sign overshoot and short series", () => {
  const cfg = loadLocked("A").fmvss126, cos = 1 / f + cfg.dwell_s, rev = 0.5 / f;
  // (a) decaying first-half yaw rate (1.2 -> 0.3 -> 0.0 past rev), negative first local peak -0.5, later larger bump -0.9
  const withLaterBump = {
    t_s: [0, 0.4, 0.75, 0.8, 1.1, 1.3, 1.5, 1.7, 1.85, cos + 1.0, cos + 1.75],
    r: [0, 1.2, 0.3, 0.0, -0.2, -0.5, -0.3, -0.9, -0.2, -0.9, -0.05],
    y_cg: new Array(11).fill(0),
  };
  const rBump = judgeSwd(withLaterBump, { cos_s: cos, rev_s: rev, mass_kg: 1500, multiplier: 2.0 }, cfg);
  assert.ok(Math.abs(rBump.stability.ratio_1s - 1.8) < 1e-12);
  assert.equal(rBump.stability.pass, false);

  // (b) same decaying first-half and first local peak -0.5, without later bump and within thresholds
  const clean = {
    t_s: [0, 0.4, 0.75, 0.8, 1.1, 1.3, 1.5, cos + 1.0, cos + 1.75],
    r: [0, 1.2, 0.3, 0.0, -0.2, -0.5, -0.2, -0.15, -0.05],
    y_cg: new Array(9).fill(0),
  };
  const rClean = judgeSwd(clean, { cos_s: cos, rev_s: rev, mass_kg: 1500, multiplier: 2.0 }, cfg);
  assert.ok(Math.abs(rClean.stability.ratio_1s - 0.3) < 1e-12);
  assert.equal(rClean.stability.pass, true);

  // (c) opposite-sign overshoot (+0.40 against -1.0 peak) counts by magnitude
  const opp = {
    t_s: [0, 0.4, 0.8, 1.1, 1.3, 1.5, cos + 1.0, cos + 1.75],
    r: [0, 1.0, 0.0, -0.4, -1.0, -0.3, 0.4, 0.05],
    y_cg: new Array(8).fill(0),
  };
  const rOpp = judgeSwd(opp, { cos_s: cos, rev_s: rev, mass_kg: 1500, multiplier: 2.0 }, cfg);
  assert.ok(Math.abs(rOpp.stability.ratio_1s - 0.4) < 1e-12);
  assert.equal(rOpp.stability.pass, false);

  // (d) series ending before cos + 1.75 s fails
  const shortSer = {
    t_s: [0, 0.8, 1.1, 1.3, 1.5, cos + 1.0, cos + 1.5],
    r: [0, 0.0, -0.4, -1.0, -0.3, -0.1, -0.05],
    y_cg: new Array(7).fill(0),
  };
  const rShort = judgeSwd(shortSer, { cos_s: cos, rev_s: rev, mass_kg: 1500, multiplier: 2.0 }, cfg);
  assert.equal(rShort.stability.ratio_1p75s, Infinity);
  assert.equal(rShort.stability.pass, false);
});

test("g32 poseInIsoCorridor accepts centred and transition poses and rejects lateral excursions", () => {
  const spec = vehicleSpec("car"), t1 = isoTrack(1, spec.width), t2 = isoTrack(2, spec.width);
  const margin1 = (t1.sections[0].width - spec.width) / 2;
  const margin3 = (t1.sections[1].width - spec.width) / 2;
  assert.equal(poseInIsoCorridor({ x: 7.5, y: 0, yaw: 0 }, spec, t1), true);
  assert.equal(poseInIsoCorridor({ x: 7.5, y: margin1 + 0.01, yaw: 0 }, spec, t1), false);
  assert.equal(poseInIsoCorridor({ x: 55, y: t1.sections[1].centre_y, yaw: 0 }, spec, t1), true);
  assert.equal(poseInIsoCorridor({ x: 55, y: t1.sections[1].centre_y - margin3 - 0.01, yaw: 0 }, spec, t1), false);
  assert.equal(poseInIsoCorridor({ x: 30, y: 10, yaw: 0 }, spec, t1), true);   // transition section 2 (outside gated sections)
  assert.equal(poseInIsoCorridor({ x: 31, y: t2.sections[1].centre_y, yaw: 0 }, spec, t2), true);
  assert.equal(poseInIsoCorridor({ x: 31, y: t2.sections[1].centre_y + (t2.sections[1].width - spec.width) / 2 + 0.01, yaw: 0 }, spec, t2), false);
});

test("g32 findA returns null when target is never reached and fmvssRecordsFor records fail", () => {
  const cfgFmvss = loadLocked("A").fmvss126, spec = vehicleSpec("car"), model = linearModel(spec);
  assert.equal(findA({ step: () => ({ ay: 0.5, steer: 0.01 }) }, 22.2222, cfgFmvss.slow_ramp), null);
  const rows = fmvssRecordsFor(spec, model, cfgFmvss, { findAFn: () => null });
  assert.equal(rows.length, 11);
  assert.ok(rows.every((r) => r.verdict === "fail" && /did not reach/.test(r.notes) && Number.isFinite(r.reference.steer_for_ay_rad)));
});

// ---------------------------------------------------------------- Task 10 review carry-overs

test("g32 swdYawDiagnostics records peak time, signed peak yaw rate, and signed yaw rates at COS+1.0 and COS+1.75", () => {
  const cfg = loadLocked("A").fmvss126, cos = 1 / f + cfg.dwell_s, rev = 0.5 / f;
  const ser = {
    t_s: [0, 0.4, 0.8, 1.1, 1.3, 1.5, cos + 1.0, cos + 1.75],
    r: [0, 1.0, 0.0, -0.4, -0.5, -0.2, 0.4, -0.05],
  };
  const d = swdYawDiagnostics(ser, { cos_s: cos, rev_s: rev });
  assert.equal(d.peak_time_s, 1.3);
  assert.equal(d.peak_yaw_rate_rad_s, -0.5);
  assert.ok(Math.abs(d.yaw_rate_1s_rad_s - 0.4) < 1e-12);
  assert.ok(Math.abs(d.yaw_rate_1p75s_rad_s + 0.05) < 1e-12);

  // Short series returns null for off-grid COS+1.75 while preserving signed peak.
  const shortDiag = swdYawDiagnostics({ t_s: ser.t_s.slice(0, 7), r: ser.r.slice(0, 7) }, { cos_s: cos, rev_s: rev });
  assert.equal(shortDiag.peak_yaw_rate_rad_s, -0.5);
  assert.equal(shortDiag.yaw_rate_1p75s_rad_s, null);
});

test("g32 layer-1 deviations note lists all required standard departures (plan ruling 14)", () => {
  const fmvssText = LAYER1_DEVIATIONS.fmvss126.join("\n");
  for (const kw of ["15:1", "first non-zero", "One steering direction", "6 Hz", "GVWR", "6.5 A"]) {
    assert.ok(fmvssText.includes(kw), `missing FMVSS deviation: ${kw}`);
  }
  const isoText = LAYER1_DEVIATIONS.iso3888.join("\n");
  for (const kw of ["Open-loop", "offset_m", "CG-centred"]) {
    assert.ok(isoText.includes(kw), `missing ISO 3888 deviation: ${kw}`);
  }
  const mfddText = LAYER1_DEVIATIONS.mfdd.join("\n");
  assert.ok(mfddText.includes("-12") && mfddText.includes("M1"));
});

// ---------------------------------------------------------------- Task 11: tyre deflation, R13 MFDD, JS/native parity & record files

// Numeric parity tolerance (1e-6 relative, 1e-9 absolute floor) comes from task-11-brief.md (lines 33, 41, 62), not assumed.
const PARITY_REL_TOL = 1e-6;
const PARITY_ABS_FLOOR = 1e-9;

function assertMeasuredAgree(a, b, label) {
  if (typeof a === "number" && typeof b === "number") {
    if (Number.isFinite(a) && Number.isFinite(b)) {
      assert.ok(Math.abs(a - b) <= Math.max(PARITY_ABS_FLOOR, PARITY_REL_TOL * Math.abs(a)), `${label}: ${a} vs ${b}`);
    } else {
      assert.equal(Object.is(a, b), true, `${label}: ${a} vs ${b}`);
    }
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    assert.equal(a.length, b.length, `${label} length`);
    for (let i = 0; i < a.length; i++) assertMeasuredAgree(a[i], b[i], `${label}[${i}]`);
    return;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), `${label} keys`);
    for (const k of Object.keys(a)) assertMeasuredAgree(a[k], b[k], `${label}.${k}`);
    return;
  }
  assert.strictEqual(a, b, `${label}: ${String(a)} vs ${String(b)}`);
}

function assertRecordsAgree(jsRecords, natRecords) {
  assert.deepEqual(jsRecords.map((r) => [r.test, r.type, r.verdict]), natRecords.map((r) => [r.test, r.type, r.verdict]));
  for (let i = 0; i < jsRecords.length; i++) {
    assertMeasuredAgree(jsRecords[i].measured, natRecords[i].measured, `${jsRecords[i].test}.measured`);
    assertMeasuredAgree(jsRecords[i].reference, natRecords[i].reference, `${jsRecords[i].test}.reference`);
  }
}

test("g32 mfdd on a constant 6 m/s2 deceleration returns 6", () => {
  const v0 = 80 / 3.6;
  const samples = Array.from({ length: 800 }, (_, i) => {
    const t = i * 0.005, v = Math.max(0, v0 - 6 * t);
    return { x_m: v0 * t - 3 * t * t, speed_mps: v };
  });
  assert.ok(Math.abs(mfdd(samples, 80, loadLocked("A").mfdd) - 6) < 1e-3);
});

test("g32 mfdd measures only the in-window deceleration on a piecewise profile", () => {
  const cfg = loadLocked("A").mfdd, v0_kmh = 80, v0 = v0_kmh / 3.6;
  const vb = cfg.from_fraction * v0, ve = cfg.to_fraction * v0, dt = 0.001;
  const samples = [];
  let x = 0, v = v0;
  for (let i = 0; i < 12000 && v > 0; i++) {
    samples.push({ x_m: x, speed_mps: v });
    const a = v > vb ? 3 : v > ve ? 8 : 1;
    const vNext = Math.max(0, v - a * dt);
    x += 0.5 * (v + vNext) * dt;
    v = vNext;
  }
  samples.push({ x_m: x, speed_mps: v });
  const inWin = mfdd(samples, v0_kmh, cfg);
  const wrongWin = mfdd(samples, v0_kmh, { from_fraction: 0.9, to_fraction: 0.02 });
  assert.ok(Math.abs(inWin - 8) < 1e-2, `inWin=${inWin}`);
  assert.ok(wrongWin < 6, `wrongWin=${wrongWin}`);
});

test("g32 mfdd returns null on incomplete braking, low initial speed, empty or non-increasing distance", () => {
  const cfg = loadLocked("A").mfdd, v0 = 80 / 3.6;
  assert.equal(mfdd([], 80, cfg), null);
  assert.equal(mfdd([{ x_m: 0, speed_mps: v0 }], 80, cfg), null);
  assert.equal(mfdd([{ x_m: 0, speed_mps: v0 }, { x_m: 5, speed_mps: v0 * 0.5 }], 80, cfg), null);
  assert.equal(mfdd([{ x_m: 0, speed_mps: v0 * 0.5 }, { x_m: 5, speed_mps: 0 }], 80, cfg), null);
  assert.equal(mfdd([{ x_m: 10, speed_mps: v0 }, { x_m: 5, speed_mps: 0 }], 80, cfg), null);
});

test("g32 deflationMetrics computes paired heading diff, path-lateral offset diff and peaks on synthetic straight and curve series", () => {
  const cfg = loadLocked("A").tyre_deflation;
  const t_s = [0, 1, 2, 3, 4, 5];
  // Straight no-fault along +x at 25 m/s; faulted drifts +1.2 m laterally and yaws +0.08 rad with peak |r| 0.25 and vy 1.0
  const baseStraight = { t_s, x: t_s.map((t) => 25 * t), y: t_s.map(() => 0), yaw: t_s.map(() => 0), r: t_s.map(() => 0), vx: t_s.map(() => 25), vy: t_s.map(() => 0) };
  const faultStraight = { t_s, x: t_s.map((t) => 25 * t), y: [0, 0, 0.3, 0.7, 1.0, 1.2], yaw: [0, 0, 0.02, 0.04, 0.06, 0.08], r: [0, 0.1, 0.25, 0.15, 0.1, 0.05], vx: t_s.map(() => 25), vy: [0, 0, 0.5, 1.0, 0.4, 0.2] };
  const ms = deflationMetrics(faultStraight, baseStraight, cfg);
  assert.ok(Math.abs(ms.measured.lateral_offset_m_2s - 0.7) < 1e-12);
  assert.ok(Math.abs(ms.measured.lateral_offset_m_4s - 1.2) < 1e-12);
  assert.ok(Math.abs(ms.measured.heading_rad_4s - 0.08) < 1e-12);
  assert.ok(Math.abs(ms.measured.peak_yaw_rate_rad_s - 0.25) < 1e-12);
  assert.ok(Math.abs(ms.reference.no_fault_lateral_offset_m) < 1e-12);

  // Curved path at 45 deg heading: shifting faulted position by +1.5 m along (-sin(pi/4), cos(pi/4)) gives +1.5 m lateral offset
  const yawCurve = Math.PI / 4, nx = -Math.sin(yawCurve), ny = Math.cos(yawCurve);
  const baseCurve = { t_s, x: t_s.map((t) => 20 * t * Math.cos(yawCurve)), y: t_s.map((t) => 20 * t * Math.sin(yawCurve)), yaw: t_s.map(() => yawCurve), r: t_s.map(() => 0.1), vx: t_s.map(() => 20 * Math.cos(yawCurve)), vy: t_s.map(() => 20 * Math.sin(yawCurve)) };
  const faultCurve = { ...baseCurve, x: baseCurve.x.map((v, i) => v + (i >= 2 ? 1.5 * nx : 0)), y: baseCurve.y.map((v, i) => v + (i >= 2 ? 1.5 * ny : 0)) };
  const mc = deflationMetrics(faultCurve, baseCurve, cfg);
  assert.ok(Math.abs(mc.measured.lateral_offset_m_2s - 1.5) < 1e-12);
  assert.ok(Math.abs(mc.measured.lateral_offset_m_4s - 1.5) < 1e-12);
});

test("g32 deflationMetrics computes peak_sideslip_rad and wraps heading differences across +-pi", () => {
  const cfg = loadLocked("A").tyre_deflation;
  const t_s = [0, 1, 2, 3, 4, 5];
  const base = { t_s, x: t_s.map((t) => 20 * t), y: t_s.map(() => 0), yaw: t_s.map(() => 3.1), r: t_s.map(() => 0), vx: t_s.map(() => 20), vy: t_s.map(() => 0) };
  // For peak_sideslip_rad, use a yaw=0 series with body lateral velocity vy=2, vx=20 -> atan2(2, 20)
  const baseZeroYaw = { ...base, yaw: t_s.map(() => 0) };
  const faultSlip = { ...baseZeroYaw, vy: [0, 0, 1, 2, 0.5, 0] };
  const slipRes = deflationMetrics(faultSlip, baseZeroYaw, cfg);
  assert.ok(Math.abs(slipRes.measured.peak_sideslip_rad - Math.atan2(2, 20)) < 1e-12);

  // Heading wrap across +-pi: yaw_base = 3.1, yaw_fault = -3.1 -> wrapped diff = 2*pi - 6.2 (~ +0.083185 rad)
  const faultWrap = { ...base, yaw: t_s.map((t) => (t >= 3 ? -3.1 : 3.1)) };
  const wrapRes = deflationMetrics(faultWrap, base, cfg);
  const expectedWrap = 2 * Math.PI - 6.2;
  assert.ok(Math.abs(wrapRes.measured.heading_rad_2s - expectedWrap) < 1e-12);
  assert.ok(Math.abs(wrapRes.measured.heading_rad_4s - expectedWrap) < 1e-12);
});

test("g32 swdYawDiagnostics peak and samples match judgeSwd stability ratios", () => {
  const cfg = loadLocked("A").fmvss126, cos = 1 / f + cfg.dwell_s, rev = 0.5 / f;
  const ser = {
    t_s: [0, 0.4, 0.8, 1.1, 1.3, 1.5, cos + 1.0, cos + 1.75],
    r: [0, 1.0, 0.0, -0.4, -0.5, -0.2, 0.4, -0.05],
    y_cg: new Array(8).fill(0),
  };
  const d = swdYawDiagnostics(ser, { cos_s: cos, rev_s: rev });
  const j = judgeSwd(ser, { cos_s: cos, rev_s: rev, mass_kg: 1500, multiplier: 2.0 }, cfg);
  assert.ok(Math.abs(Math.abs(d.yaw_rate_1s_rad_s / d.peak_yaw_rate_rad_s) - j.stability.ratio_1s) < 1e-12);
  assert.ok(Math.abs(Math.abs(d.yaw_rate_1p75s_rad_s / d.peak_yaw_rate_rad_s) - j.stability.ratio_1p75s) < 1e-12);
});

test("g32 deflation records: 16 combinations, finite, paired against a no-fault run", () => {
  const rows = rowsFor(["car"]).filter((r) => r.test.startsWith("tyre_deflation."));
  assert.equal(rows.length, 16);
  assert.ok(rows.every((r) => r.verdict === "recorded"
    && Number.isFinite(r.measured.lateral_offset_m_2s)
    && Number.isFinite(r.measured.lateral_offset_m_4s)
    && Number.isFinite(r.measured.heading_rad_2s)
    && Number.isFinite(r.measured.heading_rad_4s)
    && Number.isFinite(r.measured.peak_yaw_rate_rad_s)
    && Number.isFinite(r.measured.peak_sideslip_rad)
    && r.measured.component_id.startsWith("wheel-")
    && Array.isArray(r.deviations) && r.deviations.length > 0));
});

test("g32 the no-fault pair of the straight path stays straight", () => {
  // Note: on the curve path, reference.no_fault_lateral_offset_m is the no-fault world y at start_s + 4 s (not a path-normal offset).
  const r = rowsFor(["car"]).find((x) => x.test === "tyre_deflation.80.straight.wheel-front-left");
  assert.ok(r);
  assert.ok(Math.abs(r.reference.no_fault_lateral_offset_m) < 1e-6);
});

test("g32 mfdd records exist per type and never carry a pass or fail verdict", () => {
  const rows = rowsFor().filter((r) => r.test.startsWith("mfdd."));
  assert.ok(rows.length >= 5);
  assert.ok(rows.every((r) => r.verdict === "recorded" || r.verdict === "na"));
  for (const r of rows.filter((x) => x.verdict === "recorded")) {
    assert.ok(Number.isFinite(r.measured.mfdd_mps2) && typeof r.measured.meets_reference === "boolean", r.test);
    assert.ok(Array.isArray(r.deviations) && r.deviations.length > 0, r.test);
  }
});

test("g32 mfddRecordFor records synthetic results and returns na for unknown types without asserting pass or fail", () => {
  const cfg = loadLocked("A").mfdd;
  const low = mfddRecordFor(vehicleSpec("car"), cfg, { runFn: () => ({ mfdd_mps2: 4.0, stopping_distance_m: 60, stopping_time_s: 5, v0_kmh: 80, v0_mps: 80 / 3.6 }) });
  assert.equal(low.verdict, "recorded");
  assert.equal(low.measured.meets_reference, false);
  const miss = mfddRecordFor(vehicleSpec("car"), cfg, { runFn: () => ({ mfdd_mps2: null, stopping_distance_m: 100, stopping_time_s: 30, v0_kmh: 80, v0_mps: 80 / 3.6 }) });
  assert.equal(miss.verdict, "recorded");
  assert.equal(miss.measured.meets_reference, false);
  const na = mfddRecordFor({ type: "bicycle" }, cfg);
  assert.equal(na.verdict, "na");
});

test("g32 JS and native layer-1 records agree within 1e-6 (skipped without a native core)", (t) => {
  const native = process.env.JUNCTION_NATIVE_CORE || join(ROOT, ".junction-env/native-core/junction_core.node");
  if (!existsSync(native)) return t.skip("no native core in this environment");
  const run = (env) => {
    const res = spawnSync(process.execPath, ["physics/g32-layer1.mjs", "--stdout"], { cwd: ROOT, env, encoding: "utf8", maxBuffer: 1 << 26 });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };
  const { JUNCTION_NATIVE_CORE: _, ...jsEnv } = process.env;
  const js = run(jsEnv), nat = run({ ...jsEnv, JUNCTION_NATIVE_CORE: native });
  assert.equal(js.backend, "javascript");
  assert.equal(nat.backend, "cpp");
  assertRecordsAgree(js.records, nat.records);
});

test("g32 the committed layer-1 record files carry the current harness_sha256 (a harness edit after the run must regenerate them and shows up here)", () => {
  for (const f of ["layer1-js.json", "layer1-native.json"]) {
    const rec = JSON.parse(readFileSync(join(ROOT, `research/g32/results/${f}`), "utf8"));
    assert.equal(rec.harness_sha256, harnessSha256(), f);
    assert.ok(rec.records.every((r) => r.harness_sha256 === rec.harness_sha256), f);
  }
});

test("g32 committed layer1-js.json and layer1-native.json list the same tests, verdicts, and agree numerically", () => {
  const js = JSON.parse(readFileSync(join(ROOT, "research/g32/results/layer1-js.json"), "utf8"));
  const nat = JSON.parse(readFileSync(join(ROOT, "research/g32/results/layer1-native.json"), "utf8"));
  assert.equal(js.backend, "javascript");
  assert.equal(nat.backend, "cpp");
  assertRecordsAgree(js.records, nat.records);
});

test("g32 a fresh JS run matches the committed JS record in tests, verdicts, measured and reference (skipped under a native core)", (t) => {
  if (process.env.JUNCTION_NATIVE_CORE) return t.skip("this check compares against the JS record");
  const fresh = rowsFor(), js = JSON.parse(readFileSync(join(ROOT, "research/g32/results/layer1-js.json"), "utf8"));
  assertRecordsAgree(fresh, js.records);
});
