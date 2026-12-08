// G26 rear-axle kinematics for the sandbox (docs/superpowers/specs/2026-11-26-g26-lateral-kinematics-design.md; plan
// docs/superpowers/plans/2026-11-26-g26-lateral-kinematics.md). Pure module: per-vehicle geometry, the kinematic
// single-track (bicycle) integrator about the rear axle, the recovery rollout and the body outline. engine.js uses it
// only when settings.kinematics === "rear-axle" (G26-D24 (b): default off).
// Sign conventions (spec §3.2): d, e_r positive to the left of the path; θ, θe and κ counter-clockwise positive.
// Math (plan Global Constraints): only + − × ÷, Math.sqrt, atan2, sin, cos, abs, min, max, sign, ceil and floor;
// no Math.pow and no ** (G31); tan δ = sin δ / cos δ, atan(x) = atan2(x, 1).
import { DATA, LIBRARY } from "../../library/index.js";
import { VEHICLE_PRESETS, physicsType } from "../../physics/vehicle.js";

export const REAR_AXLE = "rear-axle";
// Gravity, as engine.js:25.
export const G = 9.81;
// The motorcycle lean limit φ_max (G26-D18) [假設]: the output clamp of the lean at engine.js:2547, which has no source.
export const PHI_MAX_MOTORCYCLE = 0.6;
// The body sampling step of probeClear (engine.js:1128); also the recovery rollout step (P6) and the side-point spacing.
export const PROBE_STEP_M = 0.5;

// The variant each physics preset stands for: physics/library-presets.js:7 (`VARIANT`, not exported; duplicated here so
// physics/ is not edited, plan M10).
const PRESET_VARIANT = { car: "car.sedan", van: "car.van", bus: "bus.city", truck: "heavy_vehicle.rigid_truck", motorcycle: "motorcycle.scooter", bicycle: "bicycle.standard" };

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const finite = value => typeof value === "number" && Number.isFinite(value);

// --- geometry (G26-D5, D6, D7, D11; V-G26-1) ---------------------------------------------------------------------

function libraryValue(library, variant, field) {
  if (!variant) return NaN;
  const id = library.resolve(variant);
  return id < 0 ? NaN : library.value(id, field);
}

// The donor variant whose wheelbase and overhangs the body takes, scaled to its length (G26-D7 (a), D11 (a)):
// 1. the variant itself, when it is not a fallback and has a library wheelbase;
// 2. the class default variant (library/data/legacy.js sandbox types), when it has one;
// 3. the variant of the physics preset of physicsType(type) (heavy_vehicle, articulated_vehicle → truck → rigid_truck).
function donorOf(type, variant, fallback, library) {
  const has = id => finite(libraryValue(library, id, "wheelbase_m")) && finite(libraryValue(library, id, "length_m"));
  if (variant && !fallback && has(variant)) return variant;
  const classDefault = DATA.legacy.sandbox.types[type]?.variant ?? null;
  if (classDefault && has(classDefault)) return classDefault;
  const preset = PRESET_VARIANT[physicsType(type)] ?? null;
  if (preset && has(preset)) return preset;
  throw new Error(`G26: no donor geometry for ${type} ${variant ?? ""}`);
}

// Per-vehicle geometry, fixed at spawn (spec §3.5). `length` is the agent's own (jittered) length; `bodyLength` the drawn
// body's (accepted for the record; the geometry scales with `length`, so it matches the agent's outline). Overhangs: the donor's library pair when both are finite, else symmetric
// (length − wheelbase)/2 [假設] (G26-D5 (a)). Steering (P16): the physics preset of physicsType(type), unless the donor has
// finite library values for both (G26-D6 (c′)).
export function vehicleGeometry({ type, variant = null, fallback = false, length, bodyLength, width }, { ratio, library = LIBRARY }) {
  const donor = donorOf(type, variant, fallback, library);
  const scale = length / libraryValue(library, donor, "length_m");
  const wheelbase = libraryValue(library, donor, "wheelbase_m") * scale;
  const front = libraryValue(library, donor, "overhang_front_m"), rear = libraryValue(library, donor, "overhang_rear_m");
  const fromLibrary = finite(front) && finite(rear);
  const overhangFront = fromLibrary ? front * scale : (length - wheelbase) / 2;
  const overhangRear = fromLibrary ? rear * scale : (length - wheelbase) / 2;
  const kind = physicsType(type);
  const preset = VEHICLE_PRESETS[kind] ?? VEHICLE_PRESETS.car;
  const libSteer = libraryValue(library, donor, "max_steer_rad"), libRate = libraryValue(library, donor, "steer_rate_radps");
  const fromLib = finite(libSteer) && finite(libRate);
  const maxSteer = fromLib ? libSteer : preset.maxSteer;
  const steerRate = fromLib ? libRate : preset.steerRate;
  const steeringSource = fromLib ? "library" : `preset:${kind}`;
  return {
    type, length, width, wheelbase, overhangFront, overhangRear,
    front: wheelbase + overhangFront, // F: rear axle to the front end
    centre: length / 2 - overhangRear, // ℓ_c: rear axle to the body centre
    maxSteer, steerRate,
    kappaMax: Math.sin(maxSteer) / (Math.cos(maxSteer) * wheelbase),
    phiMax: type === "motorcycle" ? PHI_MAX_MOTORCYCLE : null,
    ratio, psiCap: Math.atan2(ratio, 1),
    donor, overhangSource: fromLibrary ? "library" : "symmetric-assumed", steeringSource,
  };
}

// --- path helpers -------------------------------------------------------------------------------------------------

// Signed path curvature near s, left (counter-clockwise) positive: path.js:53-57 without the absolute value (spec §3.2).
// Used only as the feed-forward; the curve speed limit keeps the unsigned path.curvature.
export function signedCurvature(path, s, window = 6) {
  const a = path.pose(s - window / 2).yaw;
  const b = path.pose(s + window / 2).yaw;
  return Math.atan2(Math.sin(b - a), Math.cos(b - a)) / window;
}

// The closest point of the path within [from, to], as path.project (path.js:77) but extrapolated linearly without limit
// beyond either end (P13: project clamps at 3× the end segment). Returns { s, d, yaw, clamped } with yaw the segment's
// direction and clamped whether the point was held at an interior vertex (outside that segment's normal strip).
export function projectExtended(path, x, y, from = -Infinity, to = Infinity) {
  const points = path.points, last = points.length - 2;
  const start = path.segmentAt(Math.max(0, from)), end = path.segmentAt(Math.min(path.length, to));
  let best = null, bestDistance = Infinity;
  for (let i = start; i <= end && i <= last; i++) {
    const a = points[i], b = points[i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const length2 = dx * dx + dy * dy;
    if (length2 === 0) continue;
    const raw = ((x - a[0]) * dx + (y - a[1]) * dy) / length2;
    let t = raw;
    if (i > 0) t = Math.max(0, t); // the first segment extends backward without limit,
    if (i < last) t = Math.min(1, t); // the last forward
    const px = a[0] + dx * t, py = a[1] + dy * t;
    const distance = (x - px) * (x - px) + (y - py) * (y - py);
    if (distance < bestDistance) {
      bestDistance = distance;
      const length = Math.sqrt(length2);
      // clamped: held at an interior vertex, where the point lies outside the segment's normal strip (P26).
      best = { s: path.cum[i] + t * length, d: (dx * (y - a[1]) - dy * (x - a[0])) / length, yaw: Math.atan2(dy, dx), clamped: t !== raw };
    }
  }
  return best;
}

// Whether [from, to] lies on one segment, or on consecutive segments of equal direction (N3): the projection is then
// affine and only the outline's corners can be extremes.
export function isStraightWindow(path, from, to) {
  const first = path.segmentAt(Math.max(0, from)), last = path.segmentAt(Math.min(path.length, to));
  const yawOf = i => Math.atan2(path.points[i + 1][1] - path.points[i][1], path.points[i + 1][0] - path.points[i][0]);
  const yaw = yawOf(first);
  for (let i = first + 1; i <= last && i < path.points.length - 1; i++) if (yawOf(i) !== yaw) return false;
  return true;
}

// --- kinematic state ----------------------------------------------------------------------------------------------

// Places the rear axle ℓ_c behind the centre (s, d) along the path direction, θe = 0, κ = 0 (spec §3.2).
function place(kin, geom, path, s, d) {
  const pose = path.offsetPose(s, d);
  kin.x = pose.x - geom.centre * Math.cos(pose.yaw);
  kin.y = pose.y - geom.centre * Math.sin(pose.yaw);
  kin.theta = pose.yaw;
  kin.kappa = 0;
  kin.vR = 0;
  const rear = projectExtended(path, kin.x, kin.y, s - geom.length, s + geom.length);
  kin.sR = rear.s;
  // P14 seat: on one straight line from the rear axle to the centre, e_r = d and θe = 0 exactly (the projection's
  // round trip would differ in the last bit). On a curve or at a vertex the placement along the centre's path yaw and
  // θe = 0 cannot both hold; the projection decides there (reported, Task 5).
  const straight = !rear.clamped && isStraightWindow(path, Math.min(rear.s, s), Math.max(rear.s, s));
  kin.eR = straight ? d : rear.d;
  kin.thetaE = straight ? 0 : wrap(kin.theta - rear.yaw);
  kin.fan = rear.clamped;
  kin.sOut = s;
  kin.dOut = d;
  return kin;
}

// A fresh state: Kin = { x, y, theta, kappa, vd, vR, sR, eR, thetaE, sOut, dOut }. sOut/dOut are the (s, d) the
// module last wrote, so a fresh spawn is not a re-seat (P14).
export function createKinState(geom, path, s, d) {
  return place({ x: 0, y: 0, theta: 0, kappa: 0, vd: 0, vR: 0, sR: 0, eR: 0, thetaE: 0, sOut: s, dOut: d, fan: false }, geom, path, s, d);
}

// Re-seat after an external write of (s, d) (P14): the same placement, keeping the lateral speed state vd.
export function reseat(kin, geom, path, s, d) {
  return place(kin, geom, path, s, d);
}

// --- outline --------------------------------------------------------------------------------------------------

// The body's corners: rear-right, front-right, front-left, rear-left (rear axle + u·heading + w·left normal, with
// u ∈ {−o_r, F} and w = ±W/2).
export function bodyCorners(geom, kin) {
  const c = Math.cos(kin.theta), s = Math.sin(kin.theta), hw = geom.width / 2;
  const at = (u, w) => [kin.x + u * c - w * s, kin.y + u * s + w * c];
  return [at(-geom.overhangRear, -hw), at(geom.front, -hw), at(geom.front, hw), at(-geom.overhangRear, hw)];
}

// The corners plus points along both long sides at u = 0 (the rear axle line: the inner rear wheel in a turn) and every
// PROBE_STEP_M from −o_r to F (I2).
export function outlinePoints(geom, kin) {
  const c = Math.cos(kin.theta), s = Math.sin(kin.theta), hw = geom.width / 2;
  const points = bodyCorners(geom, kin);
  const stations = [0];
  for (let u = -geom.overhangRear + PROBE_STEP_M; u < geom.front - 1e-9; u += PROBE_STEP_M) stations.push(u);
  for (const u of stations) for (const w of [-hw, hw]) points.push([kin.x + u * c - w * s, kin.y + u * s + w * c]);
  return points;
}

// The outline projected on the path within [sR − L, sR + L]: { lo, hi } lateral and { sLo, sHi } along. On a straight
// window only the corners are projected (N3).
export function outlineRange(geom, kin, path) {
  const from = kin.sR - geom.length, to = kin.sR + geom.length;
  const points = isStraightWindow(path, from, to) ? bodyCorners(geom, kin) : outlinePoints(geom, kin);
  let lo = Infinity, hi = -Infinity, sLo = Infinity, sHi = -Infinity;
  for (const [x, y] of points) {
    const p = projectExtended(path, x, y, from, to);
    lo = Math.min(lo, p.d); hi = Math.max(hi, p.d); sLo = Math.min(sLo, p.s); sHi = Math.max(sHi, p.s);
  }
  return { lo, hi, sLo, sHi };
}

// --- tolerances (G26-D19, §3.3) --------------------------------------------------------------------------------

// One step's largest lateral motion of any body point: DT·|v_r|·(|sin θe| + max(F, o_r)·|κ|).
export function stepTolerance(geom, vR, thetaE, kappa, dt) {
  return dt * Math.abs(vR) * (Math.abs(Math.sin(thetaE)) + Math.max(geom.front, geom.overhangRear) * Math.abs(kappa));
}

// The same at θe = ψ_cap and κ = κ_max (P9): sin ψ_cap = ratio/√(1 + ratio²).
export function stepToleranceMax(geom, v, dt) {
  const sinCap = geom.ratio / Math.sqrt(1 + geom.ratio * geom.ratio);
  return dt * Math.abs(v) * (sinCap + Math.max(geom.front, geom.overhangRear) * geom.kappaMax);
}

// --- the integrator (G26-D1, D3, D4, D15, D16, D18; plan Task 4) ------------------------------------------------

// v_r = v̄·(1 − κ_p·e)/cos θe (D3), clamped to |v_r| ≤ |v̄|·√(1 + ratio²) (P8); a non-positive cos θe or 1 − κ_p·e gives
// sign(v̄)·|v̄|·√(1 + ratio²). Returns [v_r, clamped].
function rearSpeed(vBar, kappaP, e, thetaE, ratio) {
  const top = Math.abs(vBar) * Math.sqrt(1 + ratio * ratio);
  const cos = Math.cos(thetaE), along = 1 - kappaP * e;
  if (cos <= 0 || along <= 0) return [Math.sign(vBar) * top, true];
  const raw = vBar * along / cos;
  if (Math.abs(raw) > top) return [Math.sign(raw) * top, true];
  return [raw, false];
}

// The smallest root in (0, limit] of c + b·σ + a·σ² = 0, or null.
function firstRoot(a, b, c, limit) {
  let roots;
  if (a === 0) roots = b === 0 ? [] : [-c / b];
  else {
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const q = -(b + (b >= 0 ? 1 : -1) * Math.sqrt(disc)) / 2;
    roots = q === 0 ? [0] : [q / a, c / q];
  }
  let best = null;
  for (const r of roots) if (r > 0 && r <= limit && (best === null || r < best)) best = r;
  return best;
}

// D16 (b) recovery rollout (P6, P24): from the present (e_r, θe, κ), the predicted e_r at θe = 0 when κ is swung at the
// steering-rate limit toward κ_t = −sign(v)·sign(θe)·κ_lim relative to the path (M1, M2). Straight and path-relative:
// heading distance σ, dθe/dσ = sign(v)·κ_rel, de/dσ = sign(v)·sin θe, κ_rel linear in σ within a piece at
// r = δ̇(1 + ℓ²κ²)/(ℓ·|v_r|) per heading metre (κ absolute, v_r from D3/P8 at the piece's start). Steps of h, split at
// κ saturation and at θe = 0; e by Simpson's rule per piece. Capped at N = ⌈(S_sw + θ_pk/κ_lim)/h⌉ + 2 steps.
export function recoveryLanding(state, geom, h = PROBE_STEP_M) {
  const { kappaFF, kappaLim, kappaP, vBar } = state;
  const sv = vBar < 0 ? -1 : 1;
  let e = state.eR, thetaE = state.thetaE, kRel = state.kappa - kappaFF;
  if (thetaE === 0) return { landing: e, capped: false, pieces: 0 };
  const target = -sv * Math.sign(thetaE) * kappaLim;
  const ratio = geom.ratio, l = geom.wheelbase, rate = geom.steerRate;
  const sweep = (Math.abs(kRel) + kappaLim) * Math.abs(vBar) * Math.sqrt(1 + ratio * ratio) * l / rate;
  const peak = Math.abs(thetaE) + Math.abs(kRel) * sweep;
  const steps = Math.ceil((sweep + peak / kappaLim) / h) + 2;
  let pieces = 0;
  for (let step = 0; step < steps; step++) {
    let remaining = h;
    for (let piece = 0; piece < 3 && remaining > 0; piece++) {
      const kappa = kRel + kappaFF;
      const [vR] = rearSpeed(vBar, kappaP, e, thetaE, ratio);
      const r = rate * (1 + l * l * kappa * kappa) / (l * Math.abs(vR));
      const gap = target - kRel;
      let length = remaining, slope = 0, saturates = false;
      if (gap !== 0) {
        slope = Math.sign(gap) * r;
        const reach = Math.abs(gap) / r;
        if (reach <= length) { length = reach; saturates = true; }
      }
      // θe(σ) = θe0 + sv·(κ_rel0·σ + slope·σ²/2)
      const root = firstRoot(sv * slope / 2, sv * kRel, thetaE, length);
      const crossing = root !== null;
      if (crossing) length = root;
      const at = sigma => thetaE + sv * (kRel * sigma + slope * sigma * sigma / 2);
      const thetaEnd = crossing ? 0 : at(length);
      pieces++;
      e += sv * (length / 6) * (Math.sin(thetaE) + 4 * Math.sin(at(length / 2)) + Math.sin(thetaEnd));
      if (crossing) return { landing: e, capped: false, pieces };
      kRel = saturates ? target : kRel + slope * length;
      thetaE = thetaEnd;
      remaining -= length;
    }
  }
  return { landing: e, capped: true, pieces };
}

// One step of the rear-axle kinematic bicycle (plan Task 4 Step 3). Mutates `kin`. ctx = { path, lat (LATERAL), kind,
// vAvg (the trapezoid's (v_old + v_raw)/2), vNew (the rounded agent.v), dTarget, shuffle, mu (Infinity without
// physics), dt }. Returns { s, d, x, y, yaw, vx, vy, omega, vR, shift, vrClamped, rolloutCapped, overshootGuard, fanJump }.
export function kinStep(kin, geom, ctx) {
  const { path, lat, kind, vAvg, vNew, dTarget, shuffle, mu, dt } = ctx;
  // 1. The rear axle on the path (from the last re-projection).
  const eR = kin.eR, thetaE = kin.thetaE, sR = kin.sR;
  // 2. The S-31 demand, unchanged, at d_g = e_r.
  const speed = Math.abs(vNew);
  let maxLat = speed < lat.minV ? 0 : Math.min(lat.cap[kind], speed * lat.ratio[kind]);
  if (shuffle) maxLat = Math.max(maxLat, lat.shuffle[kind]);
  const desired = clamp((dTarget - eR) * lat.gain, -maxLat, maxLat);
  kin.vd += clamp(desired - kin.vd, -lat.ramp * dt, lat.ramp * dt);
  // 3. D4 (b): the kinematic part, and the shuffle exception (toward the target only).
  const vdKin = clamp(kin.vd, -lat.ratio[kind] * speed, lat.ratio[kind] * speed);
  const vdX = shuffle && Math.sign(kin.vd - vdKin) === Math.sign(dTarget - eR) ? kin.vd - vdKin : 0;
  // 3b. D3 speed of the rear axle (P8) and the curvature limit (D18): one v_r for the rollout, the clamp and the advance.
  const kappaP = signedCurvature(path, sR);
  const [vR, vrClamped] = rearSpeed(vAvg, kappaP, eR, thetaE, lat.ratio[kind]);
  kin.vR = vR;
  let kappaLim = geom.kappaMax;
  const vR2 = vR * vR;
  if (vR2 > 0) {
    kappaLim = Math.min(kappaLim, mu * G / vR2);
    if (geom.phiMax !== null) kappaLim = Math.min(kappaLim, G * Math.sin(geom.phiMax) / (Math.cos(geom.phiMax) * vR2));
  }
  // 4. D15 (b) heading loop: κ_des = κ_ff + (2·gain/v)·(θe_des − θe), v signed (P7).
  const along = 1 - kappaP * eR;
  const kappaFF = along > 0 ? kappaP * Math.cos(thetaE) / along : Math.sign(kappaP) * geom.kappaMax;
  let kappaDes = kappaFF;
  if (speed >= lat.minV) {
    const thetaDes = Math.atan2(vdKin * Math.sign(vNew), speed);
    kappaDes = kappaFF + (2 * lat.gain / vNew) * (thetaDes - thetaE);
  }
  // 5. D16 (b) recovery: unwind once the rollout lands on the target (P18).
  let rolloutCapped = false, overshootGuard = false;
  const toward = Math.sign(dTarget - eR);
  // P34: not from a settled state, one within the P31 settle tolerances (the P19 residual within the P9 δ at this
  // speed, |κ − κ_ff| ≤ settleKappaTol, |vd| ≤ settleVdTol): there the full-lock unwind only kicks a converged body.
  const reachR = Math.max(geom.front, geom.overhangRear);
  const settled = Math.abs(eR - dTarget) + reachR * Math.abs(Math.sin(thetaE)) + geom.width / 2 * (1 - Math.cos(thetaE))
    <= stepToleranceMax(geom, Math.max(speed, lat.minV), dt)
    && Math.abs(kin.kappa - kappaFF) <= settleKappaTol(geom, dt) && Math.abs(kin.vd) <= settleVdTol(lat, dt);
  if (!settled && speed >= lat.minV && thetaE !== 0 && Math.sign(vNew * thetaE) === toward) {
    const { landing, capped } = recoveryLanding({ eR, thetaE, kappa: kin.kappa, kappaFF, kappaLim, kappaP, vBar: vAvg }, geom);
    rolloutCapped = capped;
    if (toward * (landing - dTarget) >= 0) {
      kappaDes = kappaFF - Math.sign(vNew) * Math.sign(thetaE) * kappaLim;
      overshootGuard = true;
    }
  }
  // 6. Curvature, curvature-rate and grip/lean limits.
  kappaDes = clamp(kappaDes, -kappaLim, kappaLim);
  const l = geom.wheelbase;
  const step = dt * geom.steerRate * (1 + l * l * kin.kappa * kin.kappa) / l;
  kin.kappa += clamp(kappaDes - kin.kappa, -step, step);
  kin.kappa = clamp(kin.kappa, -kappaLim, kappaLim);
  // 8. Advance (semi-implicit, world frame).
  const x0 = kin.x, y0 = kin.y;
  kin.theta += vR * kin.kappa * dt;
  kin.x += vR * Math.cos(kin.theta) * dt;
  kin.y += vR * Math.sin(kin.theta) * dt;
  // 9. The shuffle exception: a pure translation along the path normal at s_r (θ unchanged).
  const shift = vdX * dt;
  if (shift !== 0) {
    const yaw = path.pose(sR).yaw;
    kin.x -= Math.sin(yaw) * shift;
    kin.y += Math.cos(yaw) * shift;
  }
  // 10. Re-project the rear axle and the centre.
  const rear = projectExtended(path, kin.x, kin.y, sR - geom.length, sR + geom.length);
  // P26: on a step with the rear axle at a vertex's outside fan (now or the step before), e_r jumps by more than the
  // rear axle's own lateral motion; the excess over the motion across the new segment is reported (D13 (a) consequence).
  const fanJump = rear.clamped || kin.fan
    ? Math.abs(rear.d - eR - ((kin.x - x0) * -Math.sin(rear.yaw) + (kin.y - y0) * Math.cos(rear.yaw))) : 0;
  kin.fan = rear.clamped;
  kin.sR = rear.s;
  kin.eR = rear.d;
  kin.thetaE = wrap(kin.theta - rear.yaw);
  const cos = Math.cos(kin.theta), sin = Math.sin(kin.theta);
  const x = kin.x + geom.centre * cos, y = kin.y + geom.centre * sin;
  const centre = projectExtended(path, x, y, kin.sR - geom.length, kin.sR + geom.length);
  // 11. Outputs: the centre's ground velocity (§3.10).
  const omega = vR * kin.kappa;
  kin.sOut = centre.s;
  kin.dOut = centre.d;
  return { s: centre.s, d: centre.d, x, y, yaw: kin.theta, vx: vR * cos - omega * geom.centre * sin, vy: vR * sin + omega * geom.centre * cos,
    omega, vR, shift, vrClamped, rolloutCapped, overshootGuard, fanJump };
}

// --- envelopes and predictions (G26-D8, D21; §3.6, §3.7; plan Task 6) ---------------------------------------------

// §3.6 closed-form trailing bound: how far the leaving-side rear corner can move past r0 while ψ ≥ 0 on a straight road.
// A = W/2 + 1/κ_max, ψ* = atan2(o_r, A). Stable form: √(o_r² + A²) − (o_r sin ψ0 + A cos ψ0) =
// (o_r cos ψ0 − A sin ψ0)²/(√(o_r² + A²) + o_r sin ψ0 + A cos ψ0).
export function trailingBound(geom, psi0) {
  const o = geom.overhangRear, A = geom.width / 2 + 1 / geom.kappaMax;
  const psiStar = Math.atan2(o, A);
  if (psi0 >= psiStar) return { cMax: 0, psiStar };
  const s0 = Math.sin(psi0), c0 = Math.cos(psi0);
  if (psiStar <= geom.psiCap) {
    const q = o * c0 - A * s0;
    return { cMax: q * q / (Math.sqrt(o * o + A * A) + o * s0 + A * c0), psiStar };
  }
  // ψ* beyond ψ_cap (no sandbox body today): C(ψ_cap; ψ0).
  return { cMax: o * (Math.sin(geom.psiCap) - s0) - A * (c0 - Math.cos(geom.psiCap)), psiStar };
}

// §3.6 conditions 1–3 for the closed form: v ≥ 0; ψ0 = σ·θe ≥ 0 toward the target, and when σκ0 < 0 the κ0 condition
// ψ0 ≥ v·κ0²·ℓ/(2δ̇); a straight path (|signedCurvature| ≤ 1e-4, the threshold at engine.js:1158) at s_r and s_r + L.
export function trailingValid(kin, geom, v, path, target) {
  if (!(v >= 0)) return false;
  const sigma = Math.sign(target - kin.eR) || 1;
  const psi0 = sigma * kin.thetaE;
  if (psi0 < 0) return false;
  if (sigma * kin.kappa < 0 && psi0 < v * kin.kappa * kin.kappa * geom.wheelbase / (2 * geom.steerRate)) return false;
  return Math.abs(signedCurvature(path, kin.sR)) <= 1e-4 && Math.abs(signedCurvature(path, kin.sR + geom.length)) <= 1e-4;
}

// §3.6 the target-side front corner's largest excess, report only: √(F² + A²) − A at tan ψ = F/A, or at ψ_cap if smaller.
export function leadingBoundMax(geom) {
  const F = geom.front, A = geom.width / 2 + 1 / geom.kappaMax;
  const psi = Math.atan2(F, A);
  if (psi <= geom.psiCap) return { oMax: F * F / (Math.sqrt(F * F + A * A) + A), psi };
  const c = geom.psiCap;
  return { oMax: F * Math.sin(c) - A * (1 - Math.cos(c)), psi: c };
}

// §3.6 the centre-pivot (legacy) static tail swing at ψ_cap: (L/2) sin ψ_cap − (W/2)(1 − cos ψ_cap).
export function staticSwing(geom) {
  const c = geom.psiCap;
  return geom.length / 2 * Math.sin(c) - geom.width / 2 * (1 - Math.cos(c));
}

// §3.7 the steady outward excess of the outer front corner over the body side, for |κ| of the rear axle's path:
// √((R + W/2)² + F²) − (R + W/2) with R = 1/κ, as F²κ/(√((1 + κW/2)² + (κF)²) + 1 + κW/2). Zero at κ = 0.
export function turnOutward(geom, kappaAbs) {
  const F = geom.front, k = kappaAbs, side = 1 + k * geom.width / 2;
  return F * F * k / (Math.sqrt(side * side + k * F * k * F) + side);
}

// §3.7 the steady swept ring [inner, outer] (distances from the turn centre) for a tracking point on a path of radius R.
export function steadyEnvelope(geom, R, point) {
  const hw = geom.width / 2;
  if (point === "centre-tangent") return [R - hw, Math.sqrt((R + hw) * (R + hw) + geom.length / 2 * (geom.length / 2))];
  const offset = point === "rear" ? 0 : point === "front" ? geom.wheelbase : point === "centre-kinematic" ? geom.centre : NaN;
  if (Number.isNaN(offset)) throw new Error(`G26: unknown tracking point ${point}`);
  const Rr = Math.sqrt(R * R - offset * offset);
  const reach = Math.max(geom.front, geom.overhangRear);
  return [Rr - hw, Math.sqrt((Rr + hw) * (Rr + hw) + reach * reach)];
}

// §3.7 the smallest path radius each tracking point can follow: 1/κ_max, √(1/κ_max² + ℓ_c²), √(1/κ_max² + ℓ²).
export function minPathRadius(geom) {
  const r = 1 / geom.kappaMax;
  return { rear: r, centre: Math.sqrt(r * r + geom.centre * geom.centre), front: Math.sqrt(r * r + geom.wheelbase * geom.wheelbase) };
}

// The D16 rollout's cap distance N·h (recoveryLanding): N = ⌈(S_sw + θ_pk/κ_lim)/h⌉ + 2 steps of h.
function rolloutCapDistance(geom, thetaE, kRel, kappaLim, vBar, h) {
  const ratio = geom.ratio;
  const sweep = (Math.abs(kRel) + kappaLim) * Math.abs(vBar) * Math.sqrt(1 + ratio * ratio) * geom.wheelbase / geom.steerRate;
  const peak = Math.abs(thetaE) + Math.abs(kRel) * sweep;
  return (Math.ceil((sweep + peak / kappaLim) / h) + 2) * h;
}

// ln x for x ≥ 1 with arithmetic only (Global Constraints: no Math.log, whose last bit ECMAScript leaves open).
// Algorithm: range reduction by powers of two, x = m·2^k with m in [1, 2), then the inverse-hyperbolic-tangent series
// ln m = 2·atanh(y) = 2·(y + y³/3 + y⁵/5 + …), y = (m − 1)/(m + 1) ≤ 1/3, to 30 terms; ln x = k·ln 2 + ln m.
const LN2 = 0.6931471805599453;
export function naturalLog(x) {
  let k = 0, m = x;
  while (m >= 2) { m /= 2; k++; }
  const y = (m - 1) / (m + 1), y2 = y * y;
  let term = y, sum = 0;
  for (let n = 1; n < 60; n += 2) { sum += term / n; term *= y2; }
  return k * LN2 + 2 * sum;
}

// The prediction's step cap (I5, ruling P27): a bound on wall time, derived as an upper bound on settling time.
// - vLat_eff = min(vLat, v_p·sin ψ_cap): S-31's lateral speed, and the heading loop's clamp θe_des ≤ ψ_cap
//   (θe_des = atan2(vdKin, |v|) with |vdKin| ≤ ratio·|v|, kinStep step 4).
// - Linear phase ⌈max(0, |Δ| − Δ_sw)/(vLat_eff·dt)⌉, Δ_sw = vLat_eff/gain (below Δ_sw the S-31 demand gain·Δ binds).
// - Exponential tail ⌈ln(max(1, Δ_sw/ε))/(gain·dt)⌉ with ε = vLat_eff·dt, the rear axle's lateral motion per step at
//   vLat_eff, which the running δ_step (≥ dt·|v_r|·|sin θe|) reaches; so Δ_sw/ε = 1/(gain·dt) and the tail is fixed.
// - The S-31 ramp-up ⌈vLat/(ramp·dt)⌉, and the D16 rollout's cap distance N·h at the worst state |θe| = ψ_cap,
//   |κ_rel| = κ_max (P27a: |θe| = max(|θe0|, ψ_cap), so a start outside the heading clamp is covered), with κ_lim at the
//   largest v_r the prediction can reach (P8), over v_p·dt per step; + 2.
export function predictionStepsMax(kin, geom, ctx, target, vp) {
  const { lat, kind, mu, dt } = ctx;
  const vLat = Math.min(lat.cap[kind], lat.ratio[kind] * vp);
  const vEff = Math.min(vLat, vp * Math.sin(geom.psiCap));
  const swing = vEff / lat.gain;
  const linear = Math.ceil(Math.max(0, Math.abs(target - kin.eR) - swing) / (vEff * dt));
  const tail = Math.ceil(naturalLog(Math.max(1, swing / (vEff * dt))) / (lat.gain * dt));
  const vTop = vp * Math.sqrt(1 + geom.ratio * geom.ratio), vTop2 = vTop * vTop;
  let kappaLim = Math.min(geom.kappaMax, mu * G / vTop2);
  if (geom.phiMax !== null) kappaLim = Math.min(kappaLim, G * Math.sin(geom.phiMax) / (Math.cos(geom.phiMax) * vTop2));
  const rollout = rolloutCapDistance(geom, Math.max(Math.abs(kin.thetaE), geom.psiCap), geom.kappaMax, kappaLim, vp, PROBE_STEP_M);
  return linear + tail + Math.ceil(vLat / (lat.ramp * dt)) + Math.ceil(rollout / (vp * dt)) + 2;
}

// P31 named tolerances of the settling test: the curvature and the S-31 lateral rate must have settled too, each to
// within one step of the limiter that removes it, so the next step can null it (derived from existing limits, no new
// constant). This is a heuristic backed by the reviewer's M9 mid-move grid, not a bound: it does not account for the
// e_r drift that the leftover heading still causes.
// - curvature: |κ − κ_ff| ≤ dt·δ̇_max/ℓ, one step of the steer-rate limit at κ = 0 (kinStep step 6, its smallest value).
//   The ruling says |κ|; it is taken relative to kinStep's feed-forward κ_ff = κ_p·cos θe/(1 − κ_p·e_r), since plain
//   |κ| never settles on a curve (κ_ff = 0 on a straight path, where the two agree).
// - lateral rate: |vd| ≤ ramp·dt, one step of the S-31 ramp (kinStep step 2).
export const settleKappaTol = (geom, dt) => dt * geom.steerRate / geom.wheelbase;
export const settleVdTol = (lat, dt) => lat.ramp * dt;
function feedForwardCurvature(path, kin, geom) {
  const kappaP = signedCurvature(path, kin.sR), along = 1 - kappaP * kin.eR;
  return along > 0 ? kappaP * Math.cos(kin.thetaE) / along : Math.sign(kappaP) * geom.kappaMax;
}

// D8/D21 forward prediction of a lateral move: a clone of kin stepped by kinStep at the fixed speed
// v_p = max(|v|, minV)·sign(v || 1) toward `target`. Returns the most leaving-side and most target-side outline positions
// (path coordinates, oriented by σ = sign(target − e_r)), the running max δ_step, the s_r advance, the steps taken and
// whether it settled. It stops when every body point is within one step of its steady position (P19), at the route end,
// or at stepsMax (I5); on the cap settled is false and ctx.diag.predictionCaps (world.kinDiag) is counted.
// ctx = { path, lat, kind, shuffle, mu, dt, diag?, stepsMax? (a test override of the derived cap) }.
export function predictLateral(kin, geom, ctx, target, v) {
  const { path, lat, kind, shuffle, mu, dt } = ctx;
  const vp = Math.max(Math.abs(v), lat.minV), vs = vp * (Math.sign(v) || 1);
  const stepsMax = ctx.stepsMax ?? predictionStepsMax(kin, geom, ctx, target, vp);
  const clone = { ...kin };
  const sigma = Math.sign(target - kin.eR) || 1;
  let range = outlineRange(geom, clone, path);
  let leaveExtent = sigma > 0 ? range.lo : range.hi, targetExtent = sigma > 0 ? range.hi : range.lo;
  let deltaMax = 0, steps = 0, settled = false;
  const reach = Math.max(geom.front, geom.overhangRear), hw = geom.width / 2;
  const step = { path, lat, kind, vAvg: vs, vNew: vs, dTarget: target, shuffle, mu, dt };
  while (steps < stepsMax) {
    const out = kinStep(clone, geom, step);
    steps++;
    deltaMax = Math.max(deltaMax, stepTolerance(geom, out.vR, clone.thetaE, clone.kappa, dt));
    range = outlineRange(geom, clone, path);
    if (sigma > 0) { leaveExtent = Math.min(leaveExtent, range.lo); targetExtent = Math.max(targetExtent, range.hi); }
    else { leaveExtent = Math.max(leaveExtent, range.hi); targetExtent = Math.min(targetExtent, range.lo); }
    const residual = Math.abs(clone.eR - target) + reach * Math.abs(Math.sin(clone.thetaE)) + hw * (1 - Math.cos(clone.thetaE));
    if (clone.sR >= path.length || clone.sR <= 0) { settled = true; break; }
    // P28: ≤, so an exact steady state (residual 0, δ_step 0) has converged. P31: the curvature and the S-31 lateral rate
    // must have settled too (settleKappaTol, settleVdTol), or a body at e ≈ target, θe ≈ 0 still turning swings past its extents.
    if (residual <= deltaMax && Math.abs(clone.kappa - feedForwardCurvature(path, clone, geom)) <= settleKappaTol(geom, dt)
      && Math.abs(clone.vd) <= settleVdTol(lat, dt)) { settled = true; break; }
  }
  if (!settled && ctx.diag) ctx.diag.predictionCaps++;
  return { leaveExtent, targetExtent, deltaMax, advance: clone.sR - kin.sR, steps, stepsMax, settled };
}

// I5/N1: a proven upper bound on how far any body point moves (laterally or along) on a straight path over the
// prediction's own motion: D = stepsMax·dt·v_p·√(1 + ratio²) of heading distance (P8), each point at most
// |v_r|·(1 + ρκ_max) with ρ the corner radius, plus the D4 translation stepsMax·dt·max(shuffle, |vd0|) when shuffling:
// the translation per step is vd − vdKin, and the S-31 ramp only brings |vd| down from |vd0| toward a demand of at most
// the shuffle cap, so max(shuffle, |vd0|) bounds it (batch B review M1).
export function headingReach(geom, stepsMax, v, lat, kind, shuffle, vd0 = 0) {
  const vp = Math.max(Math.abs(v), lat.minV), hw = geom.width / 2;
  const rho = Math.max(Math.sqrt(geom.front * geom.front + hw * hw), Math.sqrt(geom.overhangRear * geom.overhangRear + hw * hw));
  const D = stepsMax * DT * vp * Math.sqrt(1 + geom.ratio * geom.ratio);
  return D * (1 + rho * geom.kappaMax) + (shuffle ? stepsMax * DT * Math.max(lat.shuffle[kind], Math.abs(vd0)) : 0);
}

// D20: the kinematic body ahead. A clone stepped at the fixed speed v toward ctx.dTarget; the centre body
// { x, y, yaw, length, width } is recorded so that consecutive bodies (and the first one and the start) are at most
// `sample` metres of rear-axle travel apart, up to s_r progress `ahead` (P30). Each step's travel is at most
// b = |v|·√(1 + ratio²)·dt' (P8), with dt' = dt/⌈|v|·√(1 + ratio²)·dt/sample⌉ so that b ≤ sample at any speed (one step
// of dt below about 9 m/s); a body is recorded whenever the next step could carry the travel since the last one past
// `sample`, and at the step that reaches `ahead`. The step count is derived from the distance: s_r advances v·dt' per
// step (D3), so ⌈ahead/(|v|·dt')⌉ steps reach it; the loop allows four times that plus 16 (clamps, vertex fans).
// Above about 9 m/s the sub-steps dt' < dt make the swept body the continuous-time path, not the engine's dt
// trajectory; that is acceptable for a probe (batch B review M8).
// ctx = { path, lat, kind, dTarget, shuffle, mu, dt }.
export function sweepAhead(kin, geom, ctx, ahead, v, sample = PROBE_STEP_M) {
  const { path, lat, kind, dTarget, shuffle, mu, dt } = ctx;
  const clone = { ...kin }, rects = [], start = kin.sR;
  const top = Math.abs(v) * Math.sqrt(1 + geom.ratio * geom.ratio);
  const dtStep = dt / Math.max(1, Math.ceil(top * dt / sample)), reach = top * dtStep;
  const step = { path, lat, kind, vAvg: v, vNew: v, dTarget, shuffle, mu, dt: dtStep };
  const limit = Math.ceil(ahead / (Math.abs(v) * dtStep)) * 4 + 16;
  let travel = 0;
  for (let i = 0; i < limit; i++) {
    const out = kinStep(clone, geom, step);
    travel += Math.abs(out.vR) * dtStep;
    const done = clone.sR - start + 1e-9 >= ahead;
    if (done || travel + reach > sample) {
      rects.push({ x: out.x, y: out.y, yaw: out.yaw, length: geom.length, width: geom.width });
      travel = 0;
    }
    if (done) break;
  }
  return rects;
}

// --- lateral consumers (G26-D8, D9, D12, D14, D22; plan Task 8) -----------------------------------------------------

// The prediction context of an agent, as advanceAgent steps it (world.kinLat is engine.js LATERAL; P23).
function predictionCtx(world, agent, kin) {
  const lat = world.kinLat;
  return { path: agent.route.path, lat, kind: agent.type === "motorcycle" ? "motorcycle" : "other", shuffle: !!agent.shuffle,
    mu: world.physics ? world.physics.friction(agent, Math.abs(kin.vR)).peak : Infinity, dt: DT, diag: world.kinDiag };
}

// I5 reach of a move toward `target`: the band [min(lo, target − W/2) − S, max(hi, target + W/2) + S] laterally and
// [sLo − S, sHi + S] along the path, anchored at the current outline ([lo, hi], [sLo, sHi]), with S = headingReach over
// the prediction's own stepsMax (N1, which includes the shuffle term). On a straight window (the exact N3 test) it
// contains every body point of the prediction; elsewhere it proves nothing (straight false).
export function lateralReach(world, agent, target, stepsOverride = undefined) {
  const kin = kinOf(world, agent), geom = agent.geom, path = agent.route.path, ctx = predictionCtx(world, agent, kin);
  const vp = Math.max(Math.abs(agent.v), ctx.lat.minV);
  const stepsMax = stepsOverride ?? predictionStepsMax(kin, geom, ctx, target, vp);
  const S = headingReach(geom, stepsMax, agent.v, ctx.lat, ctx.kind, ctx.shuffle, kin.vd);
  const range = outlineRange(geom, kin, path), hw = geom.width / 2;
  return { kin, ctx, range, stepsMax, S, straight: isStraightWindow(path, range.sLo - S, range.sHi + S),
    dLo: Math.min(range.lo, target - hw) - S, dHi: Math.max(range.hi, target + hw) + S, sLo: range.sLo - S, sHi: range.sHi + S };
}

// Whether a neighbour item ({ s, d, halfLon, halfLat } in the agent's path frame) can be reached by the move's body.
export function inReach(reach, item) {
  if (!reach.straight) return true;
  return item.d + item.halfLat > reach.dLo && item.d - item.halfLat < reach.dHi && item.s + item.halfLon > reach.sLo && item.s - item.halfLon < reach.sHi;
}

// I5 prefilter: the items the move's body can reach (a proven superset on straight paths); unfiltered elsewhere. When it
// returns nothing, the consumer runs no prediction (constantBands).
export function lateralPrefilter(world, agent, target, items) {
  const reach = lateralReach(world, agent, target);
  if (!reach.straight) return items;
  return items.filter(item => inReach(reach, item));
}

// The bands of a move toward `target` with no geometric term (no item can be reached, I5): the constants measured from
// the current outline. Oriented by σ = sign(target − e_r) (M3); r0 is the outline's leaving edge.
export function constantBands(world, agent, target, constLeave, constTarget) {
  const kin = kinOf(world, agent), geom = agent.geom;
  const range = outlineRange(geom, kin, agent.route.path);
  const sigma = Math.sign(target - kin.eR) || 1, r0 = sigma > 0 ? range.lo : range.hi;
  const leaveConst = r0 - sigma * (world.lateralArm === "diagnostic" ? 0 : constLeave);
  const targetConst = target + sigma * (geom.width / 2 + constTarget);
  return { sigma, eR: kin.eR, r0, range, reach: null, leaveGeom: 0, targetGeom: 0, settled: true, refuse: false, advance: 0, prediction: null,
    leaveEdge: leaveConst, targetEdge: targetConst, farEdge: targetConst, leaveConst, targetConst };
}

// The extents of a prediction, or on a cap (P25) the proven band [lo − S, hi + S] on a straight window (part 2), or null
// on a curve (part 3: the move is refused for that step).
function predictedExtents(prediction, sigma, reach, S) {
  if (prediction.settled) return { leave: prediction.leaveExtent, target: prediction.targetExtent };
  if (!reach.straight) return null;
  const { lo, hi } = reach.range;
  return sigma > 0 ? { leave: lo - S, target: hi + S } : { leave: hi + S, target: lo - S };
}

// D8/D9/D12 bands of a move toward `target`, oriented by σ = sign(target − e_r) (M3):
// - leaveGeom: C_max(ψ0) + δ (P9) when trailingValid, else σ·(r0 − leaveExtent) + deltaMax of the forward prediction;
// - targetGeom: σ·(targetExtent − target) − W/2 + deltaMax;
// - leaveEdge = r0 − σ·max(constLeave, leaveGeom) (the diagnostic arm, D12: r0 − σ·leaveGeom);
// - targetEdge = target + σ·(W/2 + max(constTarget, targetGeom));
// - with { drift: true } also farEdge: targetEdge widened to the post-hold drift (D14), the prediction toward the current
//   e_r, on the move's side: σ > 0: max(targetEdge, hi extent + deltaMax), σ < 0: min(targetEdge, lo extent − deltaMax).
// - leaveConst/targetConst are the constant-only edges, used for items outside the reach (inReach false): the body
//   cannot reach them, so geometry cannot decide them (I5: the prefilter then never changes a decision).
// A capped prediction follows P25 (refuse: true on a curve, counted in kinDiag.capRefusals). stepsMax is a test override.
export function lateralBands(world, agent, target, constLeave, constTarget, { drift = false, stepsMax = undefined } = {}) {
  const base = constantBands(world, agent, target, constLeave, constTarget);
  const reach = lateralReach(world, agent, target, stepsMax);
  const { kin, ctx, range } = reach, geom = agent.geom, path = agent.route.path, v = agent.v, hw = geom.width / 2;
  const { sigma, r0 } = base;
  const prediction = predictLateral(kin, geom, { ...ctx, stepsMax: reach.stepsMax }, target, v);
  const extents = predictedExtents(prediction, sigma, reach, reach.S);
  let refuse = extents === null;
  const delta = stepToleranceMax(geom, Math.max(Math.abs(v), ctx.lat.minV), DT);
  const leaveGeom = trailingValid(kin, geom, v, path, target) ? trailingBound(geom, sigma * kin.thetaE).cMax + delta
    : extents ? sigma * (r0 - extents.leave) + prediction.deltaMax : Infinity;
  const targetGeom = extents ? sigma * (extents.target - target) - hw + prediction.deltaMax : Infinity;
  const leaveEdge = r0 - sigma * (world.lateralArm === "diagnostic" ? leaveGeom : Math.max(constLeave, leaveGeom));
  const targetEdge = target + sigma * (hw + Math.max(constTarget, targetGeom));
  let farEdge = targetEdge, advance = prediction.advance;
  if (drift && !refuse) {
    const vp = Math.max(Math.abs(v), ctx.lat.minV);
    const driftSteps = predictionStepsMax(kin, geom, ctx, kin.eR, vp);
    const held = predictLateral(kin, geom, { ...ctx, stepsMax: driftSteps }, kin.eR, v);
    // The drift prediction's own σ is +1 (target = e_r): its targetExtent is the hi side, its leaveExtent the lo side.
    const heldExtents = predictedExtents(held, 1, reach, headingReach(geom, driftSteps, v, ctx.lat, ctx.kind, ctx.shuffle, kin.vd));
    if (heldExtents === null) refuse = true;
    else {
      farEdge = sigma > 0 ? Math.max(targetEdge, heldExtents.target + held.deltaMax) : Math.min(targetEdge, heldExtents.leave - held.deltaMax);
      advance = Math.max(advance, held.advance);
    }
  }
  if (refuse) world.kinDiag.capRefusals++;
  return { ...base, range, reach, leaveGeom, targetGeom, settled: prediction.settled, refuse, advance, prediction, leaveEdge, targetEdge, farEdge };
}

// Per-item readings of a band (an item outside the reach reads the constant-only edges; see lateralBands).
export const reachable = (bands, item) => bands.reach !== null && inReach(bands.reach, item);
const geometric = reachable;
// The swept band [low, high] for this item (far: "targetEdge", or "farEdge" for the D14 drift).
export function sweptBand(bands, item, far = "targetEdge") {
  const g = geometric(bands, item);
  const leave = g ? bands.leaveEdge : bands.leaveConst, toward = g ? bands[far] : bands.targetConst;
  return bands.sigma > 0 ? [leave, toward] : [toward, leave];
}
export function inSweptBand(bands, item, far = "targetEdge") {
  const [low, high] = sweptBand(bands, item, far);
  return item.d + item.halfLat > low && item.d - item.halfLat < high;
}
// The home corridor before a return (continueManeuver): `near` (W/2 + 0.25) on the side of home facing the agent, the
// target edge (max(0.25, targetGeom)) beyond it.
export function inHomeCorridor(bands, item, home, near) {
  const far = reachable(bands, item) ? bands.targetEdge : bands.targetConst, close = home - bands.sigma * near;
  const [low, high] = bands.sigma > 0 ? [close, far] : [far, close];
  return item.d + item.halfLat > low && item.d - item.halfLat < high;
}
// The item's leaving-side geometric excess (0 outside the reach), and its gap from r0 on the leaving side.
export const itemLeaveGeom = (bands, item) => geometric(bands, item) ? bands.leaveGeom : 0;
export const leavingGap = (bands, item) => bands.sigma > 0 ? bands.r0 - (item.d + item.halfLat) : item.d - item.halfLat - bands.r0;
export const onLeavingSide = (bands, item) => bands.sigma * (item.d - bands.eR) < 0;
// Wholly on the side the move leaves (beyond r0), and lateral overlap with the current outline.
export const whollyLeaving = (bands, item) => bands.sigma > 0 ? item.d + item.halfLat <= bands.r0 : item.d - item.halfLat >= bands.r0;
export const overlapsOutline = (bands, item) => item.d + item.halfLat > bands.range.lo && item.d - item.halfLat < bands.range.hi;

// --- ahead geometry (G26-D10, D20; plan Task 9) ---------------------------------------------------------------------

// D20 (a′)/P20: the kinematic body ahead, the union of sweepAhead at v_lo = max(|v|, minV) and at
// v_hi = max(v_lo, min(v0, √(lateralAccel/κ))), κ the largest unsigned path.curvature over the probed stretch (sampled
// every PROBE_STEP_M) and lateralAccel the driver's limit (S-04; 2.6 without physics). Cached per tick (I5) in
// world.kinSweepCache, cleared at the start of each step(), keyed by the agent, `ahead`, the (s, d) the module last
// wrote (after kinOf) and every other input read (v, dTarget, shuffle, v0, lateralAccel, μ; P29), so the result does not
// depend on which neighbour asked first or on whether the agent's own decide ran before it. It still reads the agent's
// dTarget and shuffle as they stand when asked, so A's probeClear(B, ·) sees B's pre- or post-decide values by B's
// place in the agents map: deterministic, but order-dependent (legacy reads only s and d; batch B review M8).
export function probeSweep(world, agent, ahead) {
  const kin = kinOf(world, agent);
  const geom = agent.geom, path = agent.route.path, lat = world.kinLat;
  const vLo = Math.max(Math.abs(agent.v), lat.minV);
  const lateralAccel = agent.limits?.lateralAccel ?? 2.6, dTarget = agent.dTarget ?? kin.eR, shuffle = !!agent.shuffle;
  const mu = world.physics ? world.physics.friction(agent, Math.abs(kin.vR)).peak : Infinity;
  // P29: the key covers every input the sweep reads besides the kinematic state (fixed by sOut/dOut within a tick).
  const key = `${agent.id}|${ahead}|${kin.sOut}|${kin.dOut}|${agent.v}|${dTarget}|${shuffle}|${agent.profile.v0}|${lateralAccel}|${mu}`;
  const cached = world.kinSweepCache.get(key);
  if (cached) return cached;
  let kappa = 0;
  for (let step = 0; step <= ahead + 1e-9; step += PROBE_STEP_M) kappa = Math.max(kappa, path.curvature(agent.s + step));
  const vHi = Math.max(vLo, Math.min(agent.profile.v0, Math.sqrt(lateralAccel / kappa)));
  const ctx = { path, lat, kind: agent.type === "motorcycle" ? "motorcycle" : "other", dTarget, shuffle, mu, dt: DT };
  const rects = [...sweepAhead(kin, geom, ctx, ahead, vLo), ...sweepAhead(kin, geom, ctx, ahead, vHi)];
  world.kinSweepCache.set(key, rects);
  return rects;
}

// D10 (a)/P10: the agent's own lateral extent in its path frame: the current outline (side points included, I2), the
// §3.7 steady outward excess X = turnOutward(|κp|) beyond the body side on the outer side and the steady inner edge
// e_r ∓ W/2 (the inner rear wheel) on the inner side, κp = signedCurvature(path, agent.s).
export function ownExtent(world, agent) {
  const kin = kinOf(world, agent), geom = agent.geom, path = agent.route.path, hw = geom.width / 2;
  const outline = outlineRange(geom, kin, path);
  const kappa = signedCurvature(path, agent.s);
  if (kappa > 0) return { lo: Math.min(outline.lo, kin.eR - hw - turnOutward(geom, kappa)), hi: Math.max(outline.hi, kin.eR + hw) };
  if (kappa < 0) return { lo: Math.min(outline.lo, kin.eR - hw), hi: Math.max(outline.hi, kin.eR + hw + turnOutward(geom, -kappa)) };
  return { lo: outline.lo, hi: outline.hi };
}

// --- engine integration (G26-D1, D14, D17, §3.10; plan Task 5) -----------------------------------------------

// The sandbox step, as engine.js DT (asserted equal by kinematics-world.test.mjs; duplicated to keep this module free of
// an import cycle with engine.js).
export const DT = 0.05;

// The only way any code reads agent.kin (P14, I1). An agent without one is an invariant failure (P22: every vehicle
// spawnAgent makes has it when the flag is on; static obstacles and pedestrians never reach a reader). When s or d
// differ from what the module last wrote (tests, regress place/setFront), the rear axle is re-seated from (s, d) with
// θe = 0 and κ = 0, and counted.
export function kinOf(world, agent) {
  const kin = agent.kin;
  if (!kin) throw new Error(`G26: ${agent.id} has no rear-axle state (P22)`);
  if (agent.s !== kin.sOut || agent.d !== kin.dOut) {
    reseat(kin, agent.geom, agent.route.path, agent.s, agent.d);
    world.kinDiag.reseats++;
  }
  return kin;
}

// integrate()'s lateral and longitudinal advance with the flag on (replaces the S-31 crab block). D17 (a): the road
// edges clamp dTarget, not the state, within the same bounds as the old state clamp (engine.js:2530, S-55); the body
// may then overrun the edge while yawed, which is recorded.
export function advanceAgent(world, agent, vAvg, lat) {
  const kin = kinOf(world, agent);
  const geom = agent.geom, path = agent.route.path, motorcycle = agent.type === "motorcycle";
  const e = world.edges(agent, agent.s);
  const left = e.leftBorrow - agent.width / 2 + (motorcycle ? 0.6 : 0.1), right = e.right + agent.width / 2 - 0.1;
  agent.dTarget = clamp(agent.dTarget, right, left);
  const mu = world.physics ? world.physics.friction(agent, Math.abs(kin.vR)).peak : Infinity;
  const out = kinStep(kin, geom, { path, lat, kind: motorcycle ? "motorcycle" : "other", vAvg, vNew: agent.v, dTarget: agent.dTarget,
    shuffle: !!agent.shuffle, mu, dt: DT });
  agent.s = out.s;
  agent.d = out.d;
  agent.x = out.x;
  agent.y = out.y;
  const pose = path.offsetPose(out.s, out.d);
  agent.z = pose.z;
  agent.pitch = pose.pitch;
  agent.yaw = out.yaw;
  agent.vd = kin.vd;
  agent.vx = out.vx;
  agent.vy = out.vy;
  const diag = world.kinDiag;
  if (out.shift !== 0) { diag.shuffleShift_m += Math.abs(out.shift); diag.shuffleSteps++; }
  // The road-edge overrun, each corner against the edges at its own projection's s (batch B review M3, ex batch A M4):
  // on a movement piece the centre's s gives another piece's edges.
  let over = 0;
  for (const [x, y] of bodyCorners(geom, kin)) {
    const p = projectExtended(path, x, y, kin.sR - geom.length, kin.sR + geom.length);
    const at = world.edges(agent, Math.min(path.length, Math.max(0, p.s)));
    over = Math.max(over, (at.right - 0.1) - p.d, p.d - (at.leftBorrow + (motorcycle ? 0.6 : 0.1)));
  }
  if (over > 0) { diag.boundaryOverrun.steps++; diag.boundaryOverrun.max_m = Math.max(diag.boundaryOverrun.max_m, over); }
  if (out.rolloutCapped) diag.rolloutCaps++;
  if (out.vrClamped) diag.vrClamps[path.pieceAt(agent.s).kind]++;
  if (out.fanJump > 0) { diag.fanJump.steps++; diag.fanJump.max_m = Math.max(diag.fanJump.max_m, out.fanJump); }
  return out;
}

// Motorcycle lean from the yaw rate of the rear axle, ω = v_r·κ (§3.10): −atan2(v_r²κ, G) (P5), clamped to ±φ_max and
// filtered as before (engine.js:2545-2548: ±0.6 rad, 6/s).
export function kinLean(world, agent) {
  if (agent.type !== "motorcycle") return;
  const kin = kinOf(world, agent);
  const lean = clamp(-Math.atan2(kin.vR * kin.vR * kin.kappa, G), -PHI_MAX_MOTORCYCLE, PHI_MAX_MOTORCYCLE);
  agent.roll += (lean - agent.roll) * Math.min(1, DT * 6);
}
