// G32 phase A, layer 1 (spec 5.1): the steady-state circle and the step steer of physics/vehicle.js against the linear
// single-track model with the same parameters (physics/g32-linear-reference.mjs). Every tolerance and test speed comes from
// lock A (research/g32/acceptance.mjs loadLocked("A")); nothing numeric that judges a result is written here.
// A layer 1 failure is a RECORD (verdict "fail"), never a failing test and never a reason to change a parameter.
// Later layer 1 tasks (ISO 3888, FMVSS 126, tyre deflation, MFDD, record files) add functions to this module.
// The measurement code of this module and its closure is part of lock A: after the commit that adds it, an existing
// measurement function may change only when a synthetic-subject test fails, and the commit message names that test.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, importClosure, loadLocked } from "../research/g32/acceptance.mjs";
import { nativeCore } from "./native-core.js";
import { VehicleBody, vehicleSpec } from "./vehicle.js";
import { tyreFriction } from "./weather.js";
import { STANDARD_G, analyticSubject, linearModel, linearStepResponse, openLoopLaneChangeSteer, stepMetrics, steadyYawGain, steerForAy } from "./g32-linear-reference.mjs";

export { STANDARD_G, analyticSubject, linearModel, linearStepResponse, openLoopLaneChangeSteer, stepMetrics, steadyYawGain, steerForAy };

// Harness choices that are not tolerances (fixed before any model output; they only set how a test is run):
const DT_S = 0.005;                 // integration step of the vehicle under test (brief: 5 ms)
const SPEED_HOLD_GAIN = 1.5;        // ax = (speed - u) * 1.5, the same speed hold as the skidpad in physics/check.mjs
const SETTLE_REL = 0.001;           // circle settled: yaw rate within 0.1 percent of its anchor value
const SETTLE_HOLD_S = 1;            // ... continuously for 1 s (brief)
const CIRCLE_MAX_S = 30;            // give up after 30 s; the record is then "fail" with notes "not settled"
const STEP_TIME_S = 0.5;            // steer is zero until t = 0.5 s, then steps to delta (brief)
const STEP_END_S = 4;               // length of the step response, same as linearStepResponse's default
const KMH_TO_MPS = 3.6;             // exact SI conversion km/h -> m/s
const FMVSS_MASS_SPLIT_KG = 3500;   // mass boundary between disp_min_m.le_3500kg and gt_3500kg (lock A / 49 CFR 571.126 S5.2.3)
const SWD_REV_CYCLE = 0.5;          // steering reversal time in cycles: 0.5 / f (49 CFR 571.126 / brief)
const SWD_DWELL_START_CYCLE = 0.75; // dwell start in cycles: 0.75 / f (49 CFR 571.126 / brief)
const SWD_STABILITY_T1_S = 1.0;     // stability check time 1 after COS (49 CFR 571.126 S5.2.1 / brief)
const SWD_STABILITY_T2_S = 1.75;    // stability check time 2 after COS (49 CFR 571.126 S5.2.2 / brief)
const SWD_TAIL_MARGIN_S = 0.1;      // assumed: extra margin past cos_s + 1.75 s so interp falls strictly inside the grid
const SLOW_RAMP_MAX_S = 60;         // assumed: safety cap in findA if a subject never reaches target_ay_g
const ISO_TIME_SAFETY_FACTOR = 2;   // assumed: safety factor on nominal transit time for ISO 3888 run cap
const ISO_TIME_SAFETY_PAD_S = 5;    // assumed: extra padding (s) on ISO 3888 run cap
const STEER_SAT_EPS_RAD = 1e-9;     // assumed: threshold for detecting maxSteer or steerRate saturation after VehicleBody.step
const SECONDARY_UNDERSTEER_BAND = [2, 4]; // deg/g, K2 section 8.3 [secondary]; a rough sanity band, never a verdict
const MFDD_FACTOR = 25.92;          // exact UN R13 Annex 4 constant 2 * 3.6^2 for (km/h)^2 / m -> m/s^2 (K2 section 3.1)
const MFDD_BRAKE_AX_MPS2 = -12;     // straight emergency brake command (m/s^2), same as brake() in physics/check.mjs (brief)
const MFDD_STOP_SPEED_MPS = 0.05;   // stopping cutoff speed (m/s), same as brake() in physics/check.mjs
const MFDD_MAX_S = 30;              // run time cap (s), same as brake() in physics/check.mjs
const DEFLATION_SLIP_MIN_SPEED_MPS = 1; // assumed: minimum |u| (m/s) for atan2 sideslip calculation, same as physics/faults-check.mjs
const DEFLATION_FAULT_SOURCE = "scenario"; // fault source for VehicleBody.setFaults (physics/faults.js)
const DEFLATION_TARGET_TYPE = "car"; // assumed: passenger-car preset for the 16-combination 80/100 km/h deflation grid (matches brief test id format)
const SOURCE_NOTE = "linear single-track model with the preset's parameters (same formulas as the step-steer check of physics/check.mjs); ISO 4138 and ISO 7401 were not read";
const SOURCE_NOTE_HANDLING = "ISO 3888-1:1999 / ISO 3888-2:2011 and FMVSS 126 (49 CFR 571.126) parameters via K2 sections 8.1-8.2 and lock A";
const SOURCE_NOTE_DEFLATION = "paired tyre deflation against no-fault run with identical open-loop inputs; lock A tyre_deflation grid (record_only)";
const SOURCE_NOTE_MFDD = "UN R13 Annex 4 / UN R78 MFDD via K2 sections 3.1-3.3 and lock A; straight braking from v0 at ax = -12 m/s^2 with ABS (record_only)";

/** Departures from published standards and regulatory procedures (plan ruling 14). */
export const LAYER1_DEVIATIONS = Object.freeze({
  circle_and_step: [
    "ISO 4138 and ISO 7401 standard texts were not read (spec 5.1); VehicleBody is compared against the linear 2-DOF single-track reference with the preset's parameters.",
    "Circle reference yaw_gain evaluates steadyYawGain at the settled speed u_mps (proportional speed hold leaves ~0.06-0.8% sag; yaw_gain_at_nominal_speed is also recorded), whereas step_steer evaluates linearStepResponse at nominal speed.",
  ],
  iso3888: [
    "Open-loop single-period sine steer derived from the linear 2-DOF model (rather than a closed-loop human/driver steering controller); ISO 3888-1/-2 specify subjective closed-loop double lane changes.",
    "ISO 3888-2 section 3 offset_m (1 m) is applied as centreline-to-centreline lateral offset (rather than inner-edge to inner-edge offset).",
    "Corridor check tests the four CG-centred body rectangle corners (length/2, width/2) against gated section bounds (vertex-in-section rather than cone-in-body); max_lateral_error_m is measured only inside gated sections.",
    "ISO 3888-1 is also recorded for bus and truck (record_only), although ISO 3888-1 is a passenger-car (M1) test.",
  ],
  fmvss126: [
    "Road-wheel steer angle is used directly (VehicleBody has no steering-wheel angle); the slow-ramp rate 0.0157 rad/s converts the 13.5 deg/s steering-wheel rate using an assumed 15:1 steering ratio.",
    "Beginning of steering (BOS) is taken as the first non-zero steering input (assumed; K2 does not specify the threshold).",
    "One steering direction only (positive initial half-cycle, negative dwell) rather than both left and right steering directions.",
    "No 6 Hz low-pass filter is applied to the yaw-rate time series before finding the first local peak and stability ratios.",
    "Preset spec.mass is used as a proxy for GVWR when checking the 4536 kg applicability cap and the 3500 kg displacement threshold split.",
    "The sine-with-dwell amplitude series stops at 6.5 A (omitting the regulation's 'greater of 6.5 A or 270 deg steering-wheel angle, capped at 300 deg' clause).",
    "When no local maximum of |r| exists after rev_s, judgeSwd falls back to the largest |r| after rev_s (not defined in the regulation).",
  ],
  tyre_deflation: [
    "No regulatory pass/fail standard is applied (record_only); deflation runs on the car preset at 80 and 100 km/h with residual_pressure 0, start_s 1.0 s, onset_s 0.5 s and fixed open-loop driver control { ax: 0, steer } without driver correction.",
    "Paired lateral_offset_m difference on both straight and curve paths is measured perpendicular to the paired no-fault vehicle's heading at the same elapsed time (-dx*sin(yaw_0) + dy*cos(yaw_0)), which equals y_f - y_0 on the straight path.",
  ],
  mfdd: [
    "Braking is commanded via longitudinal acceleration ax = -12 m/s^2 with ABS enabled on dry asphalt (same as brake() in physics/check.mjs) rather than engine-disconnected pedal/control-force testing.",
    "Van (light commercial N1) reuses the M1 80 km/h and 5.8 m/s^2 reference in lock A (UN R13 lists 5.0 m/s^2 for M2/M3/N); bus and truck use v0 = 60 km/h (assumed choice between R13's 60 and 80 km/h); motorcycle uses v0 = 60 km/h (assumed) against UN R78 rows [4.4, 5.1, 6.17] m/s^2; all MFDD records are record_only.",
  ],
});

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

// ---------------------------------------------------------------- tolerances and comparison

/** Known lags of the vehicle model: the steering-rate lag delta/steerRate plus the tyre relaxation lag RELAXATION_M/u. */
export function knownLagsTol(spec, u, delta) {
  const { RELAXATION_M } = loadLocked("A").step_steer.response_time_abs_tol;
  return Math.abs(delta) / spec.steerRate + RELAXATION_M / u;
}

/** Compare step metrics with the reference. tol = { gain_rel, response_time_abs, overshoot_abs }. */
export function compareStep(measured, reference, tol) {
  const errors = {
    gain: Math.abs(measured.gain - reference.gain) / Math.abs(reference.gain),
    response_time_s: measured.response_time_s === null || reference.response_time_s === null ? Infinity : Math.abs(measured.response_time_s - reference.response_time_s),
    overshoot: Math.abs(measured.overshoot - reference.overshoot),
  };
  const ok = errors.gain <= tol.gain_rel && errors.response_time_s <= tol.response_time_abs && errors.overshoot <= tol.overshoot_abs;
  return { verdict: ok ? "pass" : "fail", errors };
}

/**
 * Judge a steady-state circle time series { t_s, r, u_mps, ay_mps2?, steer_rad? } against the linear model.
 * Finds the first settle point (|r - anchor| <= SETTLE_REL * |anchor| continuously for SETTLE_HOLD_S),
 * evaluates steadyYawGain at the settled speed u_mps, and checks relative gain error <= yawGainRelTol.
 */
export function judgeCircle(series, model, delta, nominalSpeed, yawGainRelTol) {
  const { t_s, r, u_mps, ay_mps2, steer_rad } = series;
  let anchor = 0, anchorT = t_s[0] ?? 0, settled = false, idx = t_s.length - 1;
  for (let i = 0; i < t_s.length; i++) {
    if (Math.abs(r[i] - anchor) > SETTLE_REL * Math.abs(anchor)) {
      anchor = r[i];
      anchorT = t_s[i];
    } else if (t_s[i] - anchorT >= SETTLE_HOLD_S) {
      settled = true;
      idx = i;
      break;
    }
  }
  const yaw_rate = r[idx], u = u_mps[idx];
  const ay = ay_mps2 ? ay_mps2[idx] : null;
  const steer = steer_rad ? steer_rad[idx] : delta;
  const t = t_s[idx];
  const refGain = steadyYawGain(model, u);           // at the speed the run settled at (the speed hold is proportional only)
  const gain = yaw_rate / delta;
  const err = Math.abs(gain - refGain) / Math.abs(refGain);
  return {
    verdict: settled && err <= yawGainRelTol ? "pass" : "fail",
    measured: { yaw_gain: gain, yaw_rate_rad_s: yaw_rate, ay_mps2: ay, ay_g: ay === null ? null : ay / STANDARD_G, u_mps: u, steer_rad: steer, settled, time_s: t },
    reference: { yaw_gain: refGain, yaw_gain_at_nominal_speed: steadyYawGain(model, nominalSpeed), delta_rad: delta, speed_nominal_mps: nominalSpeed, yaw_gain_relative_error: err },
    ...(settled ? {} : { notes: `not settled within ${CIRCLE_MAX_S} s` }),
  };
}

// ---------------------------------------------------------------- ISO 3888 and FMVSS 126 helpers

/**
 * ISO 3888-1 (part 1) or ISO 3888-2 (part 2) gated sections and cone positions from lock A.
 * Only cone-lined sections (where width_rule applies) are included in `sections` and `cones`; sections 2 and 4 are transitions.
 */
export function isoTrack(part, vehicleWidth_m) {
  if (part !== 1 && part !== 2) throw new Error(`isoTrack: invalid part ${part} (expected 1 or 2)`);
  const partCfg = loadLocked("A").iso3888[part === 1 ? "part1" : "part2"];
  const sections = [], cones = [], seen = new Set();
  const addCone = (x, y) => { const k = `${x}:${y}`; if (!seen.has(k)) { seen.add(k); cones.push({ x, y }); } };
  let x = 0;
  for (let i = 0; i < partCfg.lengths_m.length; i++) {
    const x0 = x, x1 = x + partCfg.lengths_m[i];
    x = x1;
    const rule = partCfg.width_rule.find((r) => r.sec === i + 1);
    if (!rule) continue;
    const width = Math.max(rule.min ?? 0, rule.k * vehicleWidth_m + rule.c);
    const centre_y = i + 1 === 3 ? partCfg.offset_m : 0;
    sections.push({ x0, x1, centre_y, width });
    for (const cx of [x0, x1]) {
      addCone(cx, centre_y + width / 2);
      addCone(cx, centre_y - width / 2);
    }
  }
  return { sections, cones };
}

/** Check whether all four body corners at `pose` ({ x, y, yaw }) lie inside every gated section of `track`. */
export function poseInIsoCorridor(pose, spec, track) {
  const hx = spec.length / 2, hy = spec.width / 2;
  const c = Math.cos(pose.yaw ?? 0), sn = Math.sin(pose.yaw ?? 0);
  for (const sec of track.sections) {
    for (const [lx, ly] of [[hx, hy], [hx, -hy], [-hx, hy], [-hx, -hy]]) {
      const cx = pose.x + lx * c - ly * sn;
      if (cx < sec.x0 || cx > sec.x1) continue;
      const cy = pose.y + lx * sn + ly * c;
      if (cy < sec.centre_y - sec.width / 2 || cy > sec.centre_y + sec.width / 2) return false;
    }
  }
  return true;
}

/**
 * FMVSS 126 sine-with-dwell road-wheel steer waveform (rad):
 * 0 <= t <= 0.75/f: A*sin(2*pi*f*t); dwell to 0.75/f + dwell: -A; return to 1/f + dwell: A*sin(2*pi*f*(t-dwell)); else 0.
 */
export function swdSteer(t_s, A_rad, freq_hz = 0.7, dwell_s = 0.5) {
  if (t_s < 0) return 0;
  const tDwellStart = SWD_DWELL_START_CYCLE / freq_hz;
  const tDwellEnd = tDwellStart + dwell_s;
  const tCos = 1 / freq_hz + dwell_s;
  if (t_s <= tDwellStart) return A_rad * Math.sin(2 * Math.PI * freq_hz * t_s);
  if (t_s <= tDwellEnd) return -A_rad;
  if (t_s <= tCos) return A_rad * Math.sin(2 * Math.PI * freq_hz * (t_s - dwell_s));
  return 0;
}

/** FMVSS 126 applicability and lateral displacement threshold from lock A (49 CFR 571.126). */
export function fmvssApplicable({ mass_kg, lean }) {
  const cfg = loadLocked("A").fmvss126;
  if (lean) return { applies: false, disp_min_m: null, reason: "na: two-wheeler lean dynamics outside FMVSS 126 scope" };
  if (mass_kg > cfg.applies_max_mass_kg) {
    return { applies: false, disp_min_m: null, reason: `na: mass ${mass_kg} kg exceeds FMVSS 126 limit ${cfg.applies_max_mass_kg} kg` };
  }
  const disp_min_m = mass_kg <= FMVSS_MASS_SPLIT_KG ? cfg.disp_min_m.le_3500kg : cfg.disp_min_m.gt_3500kg;
  return { applies: true, disp_min_m, reason: null };
}

function interpAt(t_s, values, target) {
  if (t_s.length === 0 || target < t_s[0] || target > t_s[t_s.length - 1]) return null;
  for (let i = 0; i < t_s.length - 1; i++) {
    if (target >= t_s[i] && target <= t_s[i + 1]) {
      const span = t_s[i + 1] - t_s[i];
      return span === 0 ? values[i] : values[i] + (target - t_s[i]) / span * (values[i + 1] - values[i]);
    }
  }
  return target === t_s[t_s.length - 1] ? values[t_s.length - 1] : null;
}

/**
 * Evaluate FMVSS 126 sine-with-dwell yaw stability and responsiveness on a time-sorted { t_s, r, y_cg } series.
 * Peak denominator is the first local maximum of |r| strictly after rev_s; stability checks |r| at cos_s + 1.0 s and
 * cos_s + 1.75 s; responsiveness checks |y_cg| at bos_s + cfg.disp_time_s for multiplier >= responsiveness_min_multiplier.
 */
export function judgeSwd({ t_s, r, y_cg }, { cos_s, rev_s, mass_kg, multiplier, bos_s = 0 }, cfg = loadLocked("A").fmvss126) {
  let peak = null;
  for (let i = 1; i < t_s.length - 1; i++) {
    if (t_s[i] <= rev_s) continue;
    const cur = Math.abs(r[i]), prev = Math.abs(r[i - 1]), next = Math.abs(r[i + 1]);
    if (cur > 0 && cur >= prev && cur >= next && (cur > prev || cur > next)) { peak = cur; break; }
  }
  if (peak === null) {
    let best = 0;
    for (let i = 0; i < t_s.length; i++) if (t_s[i] > rev_s) best = Math.max(best, Math.abs(r[i]));
    peak = best > 0 ? best : null;
  }
  const r1 = interpAt(t_s, r, cos_s + SWD_STABILITY_T1_S);
  const r175 = interpAt(t_s, r, cos_s + SWD_STABILITY_T2_S);
  const ratio_1s = peak && r1 !== null ? Math.abs(r1) / peak : Infinity;
  const ratio_1p75s = peak && r175 !== null ? Math.abs(r175) / peak : Infinity;
  const stability = { ratio_1s, ratio_1p75s, pass: ratio_1s <= cfg.yaw_ratio_1s_max && ratio_1p75s <= cfg.yaw_ratio_1p75s_max };

  let responsiveness = null;
  if (multiplier >= cfg.responsiveness_min_multiplier) {
    const dispMin = mass_kg <= FMVSS_MASS_SPLIT_KG ? cfg.disp_min_m.le_3500kg : cfg.disp_min_m.gt_3500kg;
    const yDisp = interpAt(t_s, y_cg, bos_s + cfg.disp_time_s);
    const disp_m = yDisp === null ? 0 : Math.abs(yDisp);
    responsiveness = { disp_m, pass: disp_m >= dispMin };
  }
  return { stability, responsiveness };
}

/**
 * Diagnostic yaw-rate values for FMVSS 126 sine-with-dwell: peak time and signed peak yaw rate after rev_s
 * (using the same first-local-maximum rule as judgeSwd), plus signed interpolated yaw rates at cos_s + 1.0 s and cos_s + 1.75 s.
 */
export function swdYawDiagnostics({ t_s, r }, { cos_s, rev_s }) {
  let peak_time_s = null, peak_yaw_rate_rad_s = null;
  for (let i = 1; i < t_s.length - 1; i++) {
    if (t_s[i] <= rev_s) continue;
    const cur = Math.abs(r[i]), prev = Math.abs(r[i - 1]), next = Math.abs(r[i + 1]);
    if (cur > 0 && cur >= prev && cur >= next && (cur > prev || cur > next)) {
      peak_time_s = t_s[i];
      peak_yaw_rate_rad_s = r[i];
      break;
    }
  }
  if (peak_time_s === null) {
    let best = 0;
    for (let i = 0; i < t_s.length; i++) {
      if (t_s[i] > rev_s && Math.abs(r[i]) > best) {
        best = Math.abs(r[i]);
        peak_time_s = t_s[i];
        peak_yaw_rate_rad_s = r[i];
      }
    }
  }
  return {
    peak_time_s,
    peak_yaw_rate_rad_s,
    yaw_rate_1s_rad_s: interpAt(t_s, r, cos_s + SWD_STABILITY_T1_S),
    yaw_rate_1p75s_rad_s: interpAt(t_s, r, cos_s + SWD_STABILITY_T2_S),
  };
}

/**
 * UN R13 Annex 4 mean fully developed deceleration (m/s^2) on { x_m, speed_mps }[] samples:
 *   d_m = (vb^2 - ve^2) / (25.92 * (se - sb))
 * where vb = from_fraction * v0_kmh, ve = to_fraction * v0_kmh (in km/h), and sb, se are the linearly interpolated
 * distances x_m at which speed_mps first drops to vb / 3.6 and ve / 3.6. Returns null if either crossing is missing or se <= sb.
 */
export function mfdd(samples, v0_kmh, cfg = loadLocked("A").mfdd) {
  if (!Array.isArray(samples) || samples.length < 2 || !(v0_kmh > 0)) return null;
  const vb_kmh = cfg.from_fraction * v0_kmh;
  const ve_kmh = cfg.to_fraction * v0_kmh;
  const vb_mps = vb_kmh / KMH_TO_MPS;
  const ve_mps = ve_kmh / KMH_TO_MPS;
  if (!(vb_mps > ve_mps)) return null;

  const firstDistanceAt = (target_mps) => {
    const s0 = samples[0];
    if (!Number.isFinite(s0?.x_m) || !Number.isFinite(s0?.speed_mps)) return null;
    if (s0.speed_mps < target_mps) return null;
    if (s0.speed_mps === target_mps) return s0.x_m;
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1], cur = samples[i];
      if (!Number.isFinite(cur?.x_m) || !Number.isFinite(cur?.speed_mps)) return null;
      if (cur.speed_mps <= target_mps) {
        const span = prev.speed_mps - cur.speed_mps;
        const frac = span === 0 ? 0 : (prev.speed_mps - target_mps) / span;
        return prev.x_m + frac * (cur.x_m - prev.x_m);
      }
    }
    return null;
  };

  const sb = firstDistanceAt(vb_mps);
  const se = firstDistanceAt(ve_mps);
  if (sb === null || se === null || !(se > sb)) return null;
  return (vb_kmh * vb_kmh - ve_kmh * ve_kmh) / (MFDD_FACTOR * (se - sb));
}

const wrapAngle = (rad) => Math.atan2(Math.sin(rad), Math.cos(rad));

/**
 * Compare a faulted { t_s, x, y, yaw, r, vx, vy } series against its paired no-fault series with identical open-loop inputs.
 * Computes signed heading difference and path-normal lateral offset difference (-dx*sin(yaw0) + dy*cos(yaw0)) at each
 * start_s + offset in record_after_start_s, plus peak |r| and peak sideslip angle from start_s through the last record time.
 */
export function deflationMetrics(faultedSeries, baseSeries, { start_s, record_after_start_s }) {
  const measured = {};
  const reference = {};
  for (const dtAfter of record_after_start_s) {
    const tTarget = start_s + dtAfter;
    const xf = interpAt(faultedSeries.t_s, faultedSeries.x, tTarget);
    const yf = interpAt(faultedSeries.t_s, faultedSeries.y, tTarget);
    const yawf = interpAt(faultedSeries.t_s, faultedSeries.yaw, tTarget);
    const xb = interpAt(baseSeries.t_s, baseSeries.x, tTarget);
    const yb = interpAt(baseSeries.t_s, baseSeries.y, tTarget);
    const yawb = interpAt(baseSeries.t_s, baseSeries.yaw, tTarget);
    if ([xf, yf, yawf, xb, yb, yawb].some((v) => v === null)) {
      throw new Error(`deflationMetrics: series does not cover t = ${tTarget} s`);
    }
    const dx = xf - xb, dy = yf - yb;
    measured[`heading_rad_${dtAfter}s`] = wrapAngle(yawf - yawb);
    measured[`lateral_offset_m_${dtAfter}s`] = -dx * Math.sin(yawb) + dy * Math.cos(yawb);
    reference[`no_fault_heading_rad_${dtAfter}s`] = yawb;
  }

  const tEnd = start_s + Math.max(...record_after_start_s);
  const peaksInWindow = (ser) => {
    let peakYaw = 0, peakSlip = 0;
    for (let i = 0; i < ser.t_s.length; i++) {
      if (ser.t_s[i] < start_s - 1e-12 || ser.t_s[i] > tEnd + 1e-12) continue;
      peakYaw = Math.max(peakYaw, Math.abs(ser.r[i]));
      const c = Math.cos(ser.yaw[i]), sn = Math.sin(ser.yaw[i]);
      const u = ser.vx[i] * c + ser.vy[i] * sn;
      const v = -ser.vx[i] * sn + ser.vy[i] * c;
      if (Math.abs(u) > DEFLATION_SLIP_MIN_SPEED_MPS) {
        peakSlip = Math.max(peakSlip, Math.abs(Math.atan2(v, u)));
      }
    }
    return { peakYaw, peakSlip };
  };
  const fp = peaksInWindow(faultedSeries), bp = peaksInWindow(baseSeries);
  measured.peak_yaw_rate_rad_s = fp.peakYaw;
  measured.peak_sideslip_rad = fp.peakSlip;
  reference.no_fault_lateral_offset_m = interpAt(baseSeries.t_s, baseSeries.y, tEnd);
  reference.no_fault_peak_yaw_rate_rad_s = bp.peakYaw;
  reference.no_fault_peak_sideslip_rad = bp.peakSlip;
  return { measured, reference };
}

/**
 * Find the FMVSS 126 reference steer angle A by ramping steering at slowRampCfg.road_wheel_rate_rad_s until
 * subject.step(DT_S, steer, u).ay first reaches slowRampCfg.target_ay_g * STANDARD_G, linearly interpolating between samples.
 */
export function findA(subject, u, slowRampCfg = loadLocked("A").fmvss126.slow_ramp) {
  const target = slowRampCfg.target_ay_g * STANDARD_G;
  const rate = slowRampCfg.road_wheel_rate_rad_s;
  const maxSteps = Math.round(SLOW_RAMP_MAX_S / DT_S);
  let prevAy = 0, prevSteer = 0;
  for (let i = 1; i <= maxSteps; i++) {
    const steerCmd = rate * (i * DT_S);
    const { ay, steer = steerCmd } = subject.step(DT_S, steerCmd, u);
    if (ay >= target) {
      const span = ay - prevAy;
      return prevSteer + (span === 0 ? 1 : (target - prevAy) / span) * (steer - prevSteer);
    }
    prevAy = ay;
    prevSteer = steer;
  }
  return null;
}

// ---------------------------------------------------------------- runs of the vehicle under test

function holdSpeed(car, speed) {
  return (steer) => car.setControl({ ax: (speed - car.u) * SPEED_HOLD_GAIN, steer });
}

/** Constant steer at constant speed until the yaw rate is steady (changes < 0.1 percent for 1 s), or CIRCLE_MAX_S. */
function circleRun(spec, speed, delta) {
  const car = new VehicleBody(spec, { speed });
  const control = holdSpeed(car, speed);
  const t_s = [0], r = [0], u_mps = [speed], ay_mps2 = [0], steer_rad = [0];
  let anchor = 0, anchorT = 0;
  for (let i = 1; i * DT_S <= CIRCLE_MAX_S + 1e-9; i++) {
    control(delta);
    car.step(DT_S, { mu: tyreFriction("dry", car.speed) });
    const t = i * DT_S;
    t_s.push(t); r.push(car.r); u_mps.push(car.u); ay_mps2.push(car.ay); steer_rad.push(car.steer);
    if (Math.abs(car.r - anchor) > SETTLE_REL * Math.abs(anchor)) { anchor = car.r; anchorT = t; }
    else if (t - anchorT >= SETTLE_HOLD_S) break;
  }
  return { t_s, r, u_mps, ay_mps2, steer_rad };
}

/** Step steer: steer 0 for STEP_TIME_S, then delta; the series starts at the step (t_s = 0) and lasts STEP_END_S. */
function stepRun(spec, speed, delta) {
  const car = new VehicleBody(spec, { speed });
  const control = holdSpeed(car, speed);
  const env = () => ({ mu: tyreFriction("dry", car.speed) });
  const lateral = () => -car.vx * Math.sin(car.yaw) + car.vy * Math.cos(car.yaw);
  for (let i = 0; i < Math.round(STEP_TIME_S / DT_S); i++) { control(0); car.step(DT_S, env()); }
  const n = Math.round(STEP_END_S / DT_S);
  const t_s = [0], r = [car.r], v = [lateral()];
  for (let i = 1; i <= n; i++) {
    control(delta);
    car.step(DT_S, env());
    t_s.push(i * DT_S); r.push(car.r); v.push(lateral());
  }
  return { t_s, r, v, delta };
}

function vehicleSlowRampSubject(spec, speed) {
  const car = new VehicleBody(spec, { speed });
  return {
    step(dt, steerCmd) {
      car.setControl({ ax: (speed - car.u) * SPEED_HOLD_GAIN, steer: steerCmd });
      car.step(dt, { mu: tyreFriction("dry", car.speed) });
      return { ay: car.ay, steer: car.steer };
    },
  };
}

/** Coasting FMVSS 126 sine-with-dwell run from speed_kmh with { throttle: 0, brake: 0, steer }. */
function swdRun(spec, multiplier, A, cfgFmvss) {
  const speed = cfgFmvss.speed_kmh / KMH_TO_MPS;
  const cos_s = 1 / cfgFmvss.freq_hz + cfgFmvss.dwell_s;
  const rev_s = SWD_REV_CYCLE / cfgFmvss.freq_hz;
  const n = Math.ceil((cos_s + SWD_STABILITY_T2_S + SWD_TAIL_MARGIN_S) / DT_S);
  const car = new VehicleBody(spec, { speed });
  const t_s = [0], r = [car.r], y_cg = [car.y];
  let bos_s = null, saturated = false, speedAtCos = car.speed;
  for (let i = 1; i <= n; i++) {
    const t = i * DT_S;
    const steerCmd = swdSteer(t, multiplier * A, cfgFmvss.freq_hz, cfgFmvss.dwell_s);
    if (bos_s === null && steerCmd !== 0) bos_s = t;
    if (Math.abs(steerCmd) > spec.maxSteer) saturated = true;
    car.setControl({ throttle: 0, brake: 0, steer: steerCmd });
    car.step(DT_S, { mu: tyreFriction("dry", car.speed) });
    if (Math.abs(car.steer - steerCmd) > STEER_SAT_EPS_RAD) saturated = true;
    t_s.push(t); r.push(car.r); y_cg.push(car.y);
    if (Math.abs(t - cos_s) < DT_S / 2) speedAtCos = car.speed;
  }
  const judged = judgeSwd({ t_s, r, y_cg }, { cos_s, rev_s, mass_kg: spec.mass, multiplier, bos_s: bos_s ?? 0 }, cfgFmvss);
  const diagnostics = swdYawDiagnostics({ t_s, r }, { cos_s, rev_s });
  return { judged, diagnostics, saturated, bos_s: bos_s ?? 0, cos_s, rev_s, entry_speed_mps: speed, speed_at_cos_mps: speedAtCos };
}

/** Open-loop paired tyre deflation run: fixed { ax: 0, steer: steerCmd } with optional fault over duration_s. */
function deflationRun(spec, speed, steerCmd, fault, duration_s) {
  const car = new VehicleBody(spec, { speed });
  if (fault) car.setFaults([fault]);
  // Extra 1 step margin ensures interpAt(..., start_s + maxAfter) never misses due to float step rounding.
  const n = Math.ceil(duration_s / DT_S) + 1;
  const t_s = [0], x = [car.x], y = [car.y], yaw = [car.yaw], r = [car.r], vx = [car.vx], vy = [car.vy];
  for (let i = 1; i <= n; i++) {
    car.setControl({ ax: 0, steer: steerCmd });
    car.step(DT_S, { mu: tyreFriction("dry", car.speed) });
    if (car.faults) car.faults.update(car.time, "ego");
    t_s.push(i * DT_S);
    x.push(car.x); y.push(car.y); yaw.push(car.yaw); r.push(car.r); vx.push(car.vx); vy.push(car.vy);
  }
  return { t_s, x, y, yaw, r, vx, vy };
}

/** Straight emergency braking run from v0_kmh with ax = MFDD_BRAKE_AX_MPS2 and ABS enabled (same as brake() in physics/check.mjs). */
function mfddRun(spec, v0_kmh, mfddCfg) {
  const v0_mps = v0_kmh / KMH_TO_MPS;
  const car = new VehicleBody(spec, { speed: v0_mps });
  const samples = [{ x_m: car.x, speed_mps: car.speed }];
  let t = 0;
  while (car.u > MFDD_STOP_SPEED_MPS && t < MFDD_MAX_S) {
    car.setControl({ ax: MFDD_BRAKE_AX_MPS2, steer: 0 });
    car.step(DT_S, { mu: tyreFriction("dry", car.speed), abs: true });
    t += DT_S;
    samples.push({ x_m: car.x, speed_mps: car.speed });
  }
  return {
    mfdd_mps2: mfdd(samples, v0_kmh, mfddCfg),
    stopping_distance_m: car.x,
    stopping_time_s: t,
    v0_kmh,
    v0_mps,
  };
}

/** Open-loop ISO 3888 run: section 1 holds speed with steer 0; transitions (sections 2 and 4) apply single-period sine steer. */
function isoRun(spec, model, part, kmh, partCfg) {
  const speed = kmh / KMH_TO_MPS;
  const track = isoTrack(part, spec.width);
  const [l1, l2, l3, l4] = partCfg.lengths_m;
  const x2_0 = l1, x4_0 = l1 + l2 + l3;
  const totalLen = partCfg.lengths_m.reduce((s, v) => s + v, 0);
  const s2 = openLoopLaneChangeSteer(model, speed, l2, partCfg.offset_m);
  const s4 = openLoopLaneChangeSteer(model, speed, l4, partCfg.offset_m);
  const maxSteps = Math.ceil((totalLen / speed * ISO_TIME_SAFETY_FACTOR + ISO_TIME_SAFETY_PAD_S) / DT_S);
  const hx = spec.length / 2;
  const car = new VehicleBody(spec, { speed });
  const control = holdSpeed(car, speed);
  let stays_in_corridor = true, max_ay_mps2 = 0, max_lateral_error_m = 0;
  let phase = 1, t2Start = 0, t4Start = 0;

  const inspectPose = () => {
    max_ay_mps2 = Math.max(max_ay_mps2, Math.abs(car.ay));
    if (!poseInIsoCorridor(car, spec, track)) stays_in_corridor = false;
    for (const sec of track.sections) {
      if (car.x >= sec.x0 && car.x <= sec.x1) {
        max_lateral_error_m = Math.max(max_lateral_error_m, Math.abs(car.y - sec.centre_y));
      }
    }
  };

  inspectPose();
  for (let i = 1; i <= maxSteps && car.x < totalLen + hx; i++) {
    const t = i * DT_S;
    let steer = 0;
    if (phase === 1 && car.x >= x2_0) { phase = 2; t2Start = t; }
    if (phase === 2) {
      if (t - t2Start <= s2.period_s) steer = s2.amp_rad * Math.sin(2 * Math.PI * (t - t2Start) / s2.period_s);
      else phase = 3;
    }
    if (phase === 3 && car.x >= x4_0) { phase = 4; t4Start = t; }
    if (phase === 4) {
      if (t - t4Start <= s4.period_s) steer = -s4.amp_rad * Math.sin(2 * Math.PI * (t - t4Start) / s4.period_s);
      else phase = 5;
    }
    control(steer);
    car.step(DT_S, { mu: tyreFriction("dry", car.speed) });
    inspectPose();
  }
  return { stays_in_corridor, max_ay_mps2, max_lateral_error_m, s2, s4, entry_kmh: kmh };
}

// ---------------------------------------------------------------- closure and harness hash

// Harness boundary (G32A-22): the closure STOPS at the system under test instead of walking through it. A file is a
// measurement program only if it is under physics/g32- or research/g32/; every other file (physics/vehicle.js, faults.js,
// weather.js, native-core.js, library-presets.js, the library and the rest of the model) is excluded by construction, is not
// read, and its own imports are not followed (importClosure's `stop` option).
const isHarnessFile = (f) => f.startsWith("physics/g32-") || f.startsWith("research/g32/");

/** The measurement programs: the import closure of this file that stops at the system under test. */
export function harnessClosure() {
  return importClosure(["physics/g32-layer1.mjs"], ROOT, { stop: (f) => !isHarnessFile(f) });
}

/** sha256 over the sorted lines `path:sha256(bytes)` of harnessClosure(). */
export function harnessSha256() {
  const lines = harnessClosure().sort().map((f) => `${f}:${sha256(readFileSync(join(ROOT, f)))}`);
  return sha256(lines.join("\n"));
}

// ---------------------------------------------------------------- records

/**
 * Layer 1 records for the given vehicle types (default: every four-wheel type of lock A, then the na types).
 * Record = { test, type, verdict: pass|fail|na|recorded, measured, reference, tolerance, source, notes?, harness_sha256 }.
 */
export function runLayer1({ types } = {}) {
  const cfg = loadLocked("A");
  const harness_sha256 = harnessSha256();
  const wanted = types ?? [...Object.keys(cfg.speeds_mps), ...cfg.na_types];
  const rows = [];
  const add = (row) => rows.push({ ...row, harness_sha256 });
  for (const type of wanted) {
    if (cfg.na_types.includes(type)) {
      for (const test of ["circle", "step_steer", "iso3888", "fmvss126"]) {
        add({ test: `${test}.${type}`, type, verdict: "na", measured: null, reference: null, tolerance: null, source: SOURCE_NOTE, notes: `na: ${cfg.basis.na_types}` });
      }
      add(mfddRecordFor(vehicleSpec(type), cfg.mfdd));
      continue;
    }
    const speed = cfg.speeds_mps[type];
    if (!(speed > 0)) throw new Error(`layer 1: lock A has no test speed for type ${type}`);
    const spec = vehicleSpec(type), model = linearModel(spec);

    // steady-state circle at each target lateral acceleration
    const circles = [];
    for (const ay_g of cfg.circle.ay_targets_g) {
      const delta = steerForAy(model, speed, ay_g);
      const judged = judgeCircle(circleRun(spec, speed, delta), model, delta, speed, cfg.circle.yaw_gain_rel_tol);
      circles.push({ ay_g, delta, m: judged.measured });
      add({
        test: `circle.${type}.${ay_g}`, type,
        verdict: judged.verdict,
        measured: judged.measured,
        reference: { ...judged.reference, ay_target_g: ay_g },
        tolerance: { yaw_gain_rel: cfg.circle.yaw_gain_rel_tol },
        source: SOURCE_NOTE,
        ...(judged.notes ? { notes: judged.notes } : {}),
      });
    }

    // step steer
    const delta = steerForAy(model, speed, cfg.step_steer.ay_target_g);
    const series = stepRun(spec, speed, delta);
    const measured = stepMetrics(series);
    const reference = stepMetrics(linearStepResponse(model, speed, delta));
    const tol = { gain_rel: cfg.step_steer.yaw_gain_rel_tol, response_time_abs: knownLagsTol(spec, speed, delta), overshoot_abs: cfg.step_steer.overshoot_abs_tol };
    const { verdict, errors } = compareStep(measured, reference, tol);
    add({
      test: `step_steer.${type}`, type, verdict, errors,
      measured: { ...measured, peak_yaw_rate_rad_s: Math.max(...series.r.map(Math.abs)) },
      reference: { ...reference, delta_rad: delta, ay_target_g: cfg.step_steer.ay_target_g, speed_mps: speed, step_time_s: STEP_TIME_S },
      tolerance: tol,
      source: SOURCE_NOTE,
    });

    // understeer gradient from the two circle runs: slope of (steer - L ay / u^2) against ay / g, ISO 4138 definition, in deg/g
    const term = ({ delta: d, m }) => d - model.L * m.ay_mps2 / (m.u_mps * m.u_mps);
    const [c1, c2] = circles;
    const radPerG = c2 && c1 ? (term(c2) - term(c1)) / ((c2.m.ay_mps2 - c1.m.ay_mps2) / STANDARD_G) : NaN;
    add({
      test: `understeer_gradient.${type}`, type, verdict: "recorded",
      measured: { deg_per_g: radPerG * 180 / Math.PI, from_ay_g: cfg.circle.ay_targets_g },
      reference: { analytic_deg_per_g: model.K * STANDARD_G * 180 / Math.PI, secondary_band_deg_per_g: SECONDARY_UNDERSTEER_BAND, secondary_band_source: "K2 section 8.3 [secondary], rough sanity band for passenger cars only; test method differs" },
      tolerance: null,
      source: SOURCE_NOTE,
    });

    // ISO 3888-1 and ISO 3888-2 open-loop double lane change (record_only)
    for (const part of [1, 2]) {
      const partCfg = cfg.iso3888[part === 1 ? "part1" : "part2"];
      for (const kmh of partCfg.entry_kmh) {
        if (part === 2 && spec.mass > partCfg.max_mass_kg) {
          add({
            test: `iso3888.part2.${type}.${kmh}`, type, verdict: "outside_scope",
            measured: { mass_kg: spec.mass },
            reference: { max_mass_kg: partCfg.max_mass_kg, entry_kmh: kmh },
            tolerance: null,
            source: SOURCE_NOTE_HANDLING,
            notes: `outside_scope: mass ${spec.mass} kg > ${partCfg.max_mass_kg} kg`,
            deviations: LAYER1_DEVIATIONS.iso3888,
          });
          continue;
        }
        const res = isoRun(spec, model, part, kmh, partCfg);
        add({
          test: `iso3888.part${part}.${type}.${kmh}`, type, verdict: "recorded",
          measured: { stays_in_corridor: res.stays_in_corridor, max_ay_mps2: res.max_ay_mps2, max_lateral_error_m: res.max_lateral_error_m },
          reference: { entry_kmh: kmh, offset_m: partCfg.offset_m, transition1: res.s2, transition2: res.s4 },
          tolerance: null,
          source: SOURCE_NOTE_HANDLING,
          deviations: LAYER1_DEVIATIONS.iso3888,
        });
      }
    }

    // FMVSS 126 sine with dwell
    for (const row of fmvssRecordsFor(spec, model, cfg.fmvss126)) add(row);

    // Paired tyre deflation (passenger-car 80/100 km/h grid, record_only)
    if (type === DEFLATION_TARGET_TYPE) {
      for (const row of deflationRecordsFor(spec, model, cfg.tyre_deflation)) add(row);
    }

    // UN R13 / R78 MFDD straight emergency braking (record_only)
    add(mfddRecordFor(spec, cfg.mfdd));
  }
  return rows;
}

/**
 * Produce FMVSS 126 records for a four-wheel vehicle spec/model. Separated so synthetic subjects (such as a slow ramp
 * that never reaches target_ay_g and yields findA === null) can be tested without running VehicleBody.
 */
export function fmvssRecordsFor(spec, model, fmvssCfg = loadLocked("A").fmvss126, { findAFn, runSwdFn } = {}) {
  const type = spec.type;
  const app = fmvssApplicable({ mass_kg: spec.mass, lean: Boolean(spec.lean) });
  if (!app.applies) {
    return [{
      test: `fmvss126.${type}`, type, verdict: "na",
      measured: { mass_kg: spec.mass },
      reference: null,
      tolerance: null,
      source: SOURCE_NOTE_HANDLING,
      notes: app.reason,
      deviations: LAYER1_DEVIATIONS.fmvss126,
    }];
  }
  const fmvssSpeed = fmvssCfg.speed_kmh / KMH_TO_MPS;
  const steerForAyRef = steerForAy(model, fmvssSpeed, fmvssCfg.slow_ramp.target_ay_g);
  const A = findAFn
    ? findAFn(fmvssSpeed, fmvssCfg.slow_ramp)
    : findA(vehicleSlowRampSubject(spec, fmvssSpeed), fmvssSpeed, fmvssCfg.slow_ramp);
  const { start, step, end } = fmvssCfg.amplitude_multipliers;
  const steps = Math.round((end - start) / step);
  const out = [];
  for (let k = 0; k <= steps; k++) {
    const multiplier = start + k * step;
    if (A === null) {
      out.push({
        test: `fmvss126.${type}.${multiplier}A`, type, verdict: "fail",
        measured: { multiplier, mass_kg: spec.mass, saturated: false },
        reference: { steer_for_ay_rad: steerForAyRef, slow_ramp_target_ay_g: fmvssCfg.slow_ramp.target_ay_g },
        tolerance: null,
        source: SOURCE_NOTE_HANDLING,
        notes: "slow ramp did not reach target lateral acceleration",
        deviations: LAYER1_DEVIATIONS.fmvss126,
      });
      continue;
    }
    const run = runSwdFn ? runSwdFn(spec, multiplier, A, fmvssCfg) : swdRun(spec, multiplier, A, fmvssCfg);
    const pass = run.judged.stability.pass && (run.judged.responsiveness === null || run.judged.responsiveness.pass);
    out.push({
      test: `fmvss126.${type}.${multiplier}A`, type, verdict: pass ? "pass" : "fail",
      measured: {
        multiplier, A_rad: A, amplitude_rad: multiplier * A, mass_kg: spec.mass, saturated: run.saturated,
        stability: { ...run.judged.stability, ...(run.diagnostics ?? {}) },
        responsiveness: run.judged.responsiveness,
        entry_speed_mps: run.entry_speed_mps, speed_at_cos_mps: run.speed_at_cos_mps,
      },
      reference: {
        A_rad: A, steer_for_ay_rad: steerForAyRef, slow_ramp_target_ay_g: fmvssCfg.slow_ramp.target_ay_g,
        freq_hz: fmvssCfg.freq_hz, dwell_s: fmvssCfg.dwell_s,
        bos_s: run.bos_s, cos_s: run.cos_s, rev_s: run.rev_s,
      },
      tolerance: {
        yaw_ratio_1s_max: fmvssCfg.yaw_ratio_1s_max,
        yaw_ratio_1p75s_max: fmvssCfg.yaw_ratio_1p75s_max,
        disp_time_s: fmvssCfg.disp_time_s,
        disp_min_m: run.judged.responsiveness ? app.disp_min_m : null,
      },
      source: SOURCE_NOTE_HANDLING,
      deviations: LAYER1_DEVIATIONS.fmvss126,
    });
  }
  return out;
}

/** Produce the 16 paired tyre-deflation records (speeds_kmh x paths x wheels) for a four-wheel vehicle spec/model. */
export function deflationRecordsFor(spec, model, deflCfg = loadLocked("A").tyre_deflation, { runFn } = {}) {
  const duration_s = deflCfg.start_s + Math.max(...deflCfg.record_after_start_s);
  const runner = runFn ?? ((sp, spd, steer, fault) => deflationRun(sp, spd, steer, fault, duration_s));
  const out = [];
  for (const kmh of deflCfg.speeds_kmh) {
    const speed = kmh / KMH_TO_MPS;
    for (const path of deflCfg.paths) {
      const steerCmd = path === "curve" ? steerForAy(model, speed, deflCfg.curve_ay_g) : 0;
      const baseSeries = runner(spec, speed, steerCmd, null);
      for (const wheel of deflCfg.wheels) {
        const fault = {
          id: `ego:${wheel}:tyre`,
          kind: "tyre_deflation",
          component_id: wheel,
          source: DEFLATION_FAULT_SOURCE,
          residual_pressure: deflCfg.residual_pressure,
          start_s: deflCfg.start_s,
          onset_s: deflCfg.onset_s,
        };
        const faultedSeries = runner(spec, speed, steerCmd, fault);
        const { measured, reference } = deflationMetrics(faultedSeries, baseSeries, deflCfg);
        out.push({
          test: `tyre_deflation.${kmh}.${path}.${wheel}`,
          type: spec.type,
          verdict: "recorded",
          measured: { component_id: wheel, speed_kmh: kmh, path, ...measured },
          reference: {
            speed_kmh: kmh, speed_mps: speed, path, steer_rad: steerCmd,
            curve_ay_g: path === "curve" ? deflCfg.curve_ay_g : 0,
            start_s: deflCfg.start_s, onset_s: deflCfg.onset_s, residual_pressure: deflCfg.residual_pressure,
            ...reference,
          },
          tolerance: null,
          source: SOURCE_NOTE_DEFLATION,
          deviations: LAYER1_DEVIATIONS.tyre_deflation,
        });
      }
    }
  }
  return out;
}

/** Produce an MFDD record (record_only or na) for a vehicle spec. */
export function mfddRecordFor(spec, mfddCfg = loadLocked("A").mfdd, { runFn } = {}) {
  const type = spec.type;
  const typeCfg = mfddCfg[type];
  if (!typeCfg) {
    return {
      test: `mfdd.${type}`, type, verdict: "na",
      measured: null, reference: null, tolerance: null,
      source: SOURCE_NOTE_MFDD,
      notes: `na: no MFDD configuration in lock A for ${type}`,
    };
  }
  const res = runFn ? runFn(spec, typeCfg.v0_kmh, mfddCfg) : mfddRun(spec, typeCfg.v0_kmh, mfddCfg);
  const d_m = res.mfdd_mps2;
  const reference = {
    v0_kmh: typeCfg.v0_kmh,
    from_fraction: mfddCfg.from_fraction,
    to_fraction: mfddCfg.to_fraction,
    ...(typeCfg.ref_min_mps2 !== undefined ? { ref_min_mps2: typeCfg.ref_min_mps2 } : {}),
    ...(typeCfg.ref_rows_mps2 !== undefined ? { ref_rows_mps2: typeCfg.ref_rows_mps2 } : {}),
  };
  let meets_reference = null;
  let meets_reference_rows = null;
  if (typeCfg.ref_min_mps2 !== undefined) {
    meets_reference = d_m !== null && d_m >= typeCfg.ref_min_mps2;
  } else if (typeCfg.ref_rows_mps2 !== undefined) {
    meets_reference_rows = typeCfg.ref_rows_mps2.map((min_mps2) => ({ min_mps2, meets: d_m !== null && d_m >= min_mps2 }));
    meets_reference = d_m !== null && typeCfg.ref_rows_mps2.every((min_mps2) => d_m >= min_mps2);
  }
  return {
    test: `mfdd.${type}`, type, verdict: "recorded",
    measured: {
      mfdd_mps2: d_m,
      stopping_distance_m: res.stopping_distance_m,
      stopping_time_s: res.stopping_time_s,
      v0_kmh: typeCfg.v0_kmh,
      meets_reference,
      ...(meets_reference_rows ? { meets_reference_rows } : {}),
    },
    reference,
    tolerance: null,
    source: SOURCE_NOTE_MFDD,
    deviations: LAYER1_DEVIATIONS.mfdd,
    ...(d_m === null ? { notes: "did not reach to_fraction speed within time cap" } : {}),
  };
}

/** Build the full layer 1 report payload { node, backend, base_commit, harness_sha256, deviations, records }. */
export function buildLayer1Report({ types } = {}) {
  let base_commit = null;
  try {
    base_commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    base_commit = null;
  }
  const records = runLayer1(types ? { types } : {});
  return {
    node: process.version,
    backend: nativeCore ? "cpp" : "javascript",
    base_commit,
    harness_sha256: records[0]?.harness_sha256 ?? harnessSha256(),
    deviations: LAYER1_DEVIATIONS,
    records,
  };
}

// ---------------------------------------------------------------- CLI

function main(argv) {
  let outPath = null, toStdout = false, mode = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out") { outPath = argv[++i]; if (!outPath) throw new Error("--out requires a path"); }
    else if (arg === "--stdout") toStdout = true;
    else if (arg === "--mode") { mode = argv[++i]; if (mode !== "js" && mode !== "native") throw new Error("--mode must be js or native"); }
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!outPath && !toStdout) {
    console.error("usage: node physics/g32-layer1.mjs [--out <path>] [--stdout] [--mode js|native]");
    return 2;
  }
  if (mode === "native" && !nativeCore) throw new Error("mode native requires JUNCTION_NATIVE_CORE");
  if (mode === "js" && nativeCore) throw new Error("mode js requires JUNCTION_NATIVE_CORE unset");
  const report = buildLayer1Report();
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (outPath) {
    const absOut = resolve(process.cwd(), outPath);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, json);
  }
  if (toStdout) process.stdout.write(json);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (err) { console.error(err.message); process.exitCode = 2; }
}
