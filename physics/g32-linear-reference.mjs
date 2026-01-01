// G32 layer 1 analytic reference: the linear single-track (bicycle) model with the same parameters as a physics/vehicle.js
// preset, integrated independently of VehicleBody. Pure functions of numbers; no tolerance and no locked value lives here
// (the tolerances come from lock A in physics/g32-layer1.mjs). Same formulas as the step-steer check in physics/check.mjs:
//   understeer coefficient K = m/L * (b/Cf - a/Cr), steady yaw gain r/delta = u / (L + K u^2).
// Method names only: ISO 4138 (steady-state circle) and ISO 7401 (step steer) were not read (spec 5.1); this is the
// analytic single-track value, not those standards.

export const STANDARD_G = 9.80665; // m/s2, the g of "ay in g" in the spec and in lock A (ay_targets_g)

/** The linear model of a vehicleSpec: a CG to front axle, b CG to rear axle, K understeer coefficient (s2/m... rad per m/s2). */
export function linearModel(spec) {
  const L = spec.wheelbase, a = spec.a, b = spec.b, m = spec.mass, Iz = spec.inertia;
  const Cf = spec.corneringFront, Cr = spec.corneringRear;
  const K = m / L * (b / Cf - a / Cr);
  return { L, a, b, m, Iz, Cf, Cr, K, steerRate: spec.steerRate };
}

/** Steady-state yaw rate per unit steer angle at speed u (1/s). */
export const steadyYawGain = (model, u) => u / (model.L + model.K * u * u);

/** Road-wheel steer angle (rad) that gives the steady lateral acceleration ay_g (in g) at speed u (analytic inverse). */
export const steerForAy = (model, u, ay_g) => ay_g * STANDARD_G * (model.L + model.K * u * u) / (u * u);

/**
 * Step response of the linear 2-DOF model to a step of the front steer angle delta at t = 0 (RK4, fixed step), from rest in
 * (v, r) at constant speed u. Returns { t_s[], r[], v[], delta } with t_s[0] = 0.
 *   m (dv/dt + u r) = Cf (delta - (v + a r)/u) - Cr (v - b r)/u
 *   Iz dr/dt        = a Cf (delta - (v + a r)/u) + b Cr (v - b r)/u
 */
export function linearStepResponse(model, u, delta, { dt_s = 0.001, t_end_s = 4 } = {}) {
  const { a, b, m, Iz, Cf, Cr } = model;
  const f = (v, r) => {
    const alphaF = delta - (v + a * r) / u, alphaRForce = Cr * (v - b * r) / u;
    return [(Cf * alphaF - alphaRForce) / m - u * r, (a * Cf * alphaF + b * alphaRForce) / Iz];
  };
  const n = Math.round(t_end_s / dt_s);
  const t_s = new Array(n + 1), r = new Array(n + 1), v = new Array(n + 1);
  let vv = 0, rr = 0;
  for (let i = 0; i <= n; i++) {
    t_s[i] = i * dt_s; r[i] = rr; v[i] = vv;
    const [k1v, k1r] = f(vv, rr);
    const [k2v, k2r] = f(vv + 0.5 * dt_s * k1v, rr + 0.5 * dt_s * k1r);
    const [k3v, k3r] = f(vv + 0.5 * dt_s * k2v, rr + 0.5 * dt_s * k2r);
    const [k4v, k4r] = f(vv + dt_s * k3v, rr + dt_s * k3r);
    vv += dt_s / 6 * (k1v + 2 * k2v + 2 * k3v + k4v);
    rr += dt_s / 6 * (k1r + 2 * k2r + 2 * k3r + k4r);
  }
  return { t_s, r, v, delta };
}

// Fraction of the series, from its end, averaged as the steady value. Same rule for the reference and the measured series.
const STEADY_TAIL_FRACTION = 0.1;
const RESPONSE_FRACTION = 0.9;

/**
 * Step metrics of a { t_s, r, delta } series: steady value = mean of r over the last 10 percent of the samples;
 * gain = steady / delta; response_time_s = first time (linear interpolation) at which r reaches 90 percent of the steady
 * value, counted from the input step at t = 0; overshoot = (peak r - steady) / steady (0 if the peak is below steady).
 */
export function stepMetrics(series) {
  const { t_s, r, delta } = series;
  const n = r.length, tail = Math.max(1, Math.floor(n * STEADY_TAIL_FRACTION));
  let sum = 0;
  for (let i = n - tail; i < n; i++) sum += r[i];
  const steady = sum / tail;
  const level = RESPONSE_FRACTION * steady;
  let response = null;
  for (let i = 1; i < n; i++) {
    if (steady > 0 ? r[i] >= level : r[i] <= level) {
      const span = r[i] - r[i - 1];
      response = span === 0 ? t_s[i] : t_s[i - 1] + (level - r[i - 1]) / span * (t_s[i] - t_s[i - 1]);
      break;
    }
  }
  const peak = steady > 0 ? Math.max(...r) : Math.min(...r);
  return { gain: steady / delta, response_time_s: response, overshoot: Math.max(0, (peak - steady) / steady) };
}

// Minimum RK4 step count for openLoopLaneChangeSteer so short transitions still resolve the sine period (assumed).
const MIN_LANE_CHANGE_STEPS = 100;

/**
 * Single-period sine steer delta(t) = amp * sin(2*pi*t/period) over period = transition_len_m / u that yields offset_m
 * lateral displacement at t = period in the linear 2-DOF bicycle model (psi_dot = r, y_dot = u*psi + v).
 * Because the linear model's lateral displacement is proportional to amp, amp = offset_m / y_end(unit amp).
 */
export function openLoopLaneChangeSteer(model, u, transition_len_m, offset_m, { dt_s = 0.001 } = {}) {
  const period_s = transition_len_m / u;
  const n = Math.max(MIN_LANE_CHANGE_STEPS, Math.round(period_s / dt_s));
  const dt = period_s / n;
  const { a, b, m, Iz, Cf, Cr } = model;
  const deriv = (t, vv, rr, psi) => {
    const delta = Math.sin(2 * Math.PI * t / period_s);
    const alphaF = delta - (vv + a * rr) / u, alphaRForce = Cr * (vv - b * rr) / u;
    return [(Cf * alphaF - alphaRForce) / m - u * rr, (a * Cf * alphaF + b * alphaRForce) / Iz, rr, u * psi + vv];
  };
  let vv = 0, rr = 0, psi = 0, y = 0;
  for (let i = 0; i < n; i++) {
    const t = i * dt;
    const [k1v, k1r, k1p, k1y] = deriv(t, vv, rr, psi);
    const [k2v, k2r, k2p, k2y] = deriv(t + 0.5 * dt, vv + 0.5 * dt * k1v, rr + 0.5 * dt * k1r, psi + 0.5 * dt * k1p);
    const [k3v, k3r, k3p, k3y] = deriv(t + 0.5 * dt, vv + 0.5 * dt * k2v, rr + 0.5 * dt * k2r, psi + 0.5 * dt * k2p);
    const [k4v, k4r, k4p, k4y] = deriv(t + dt, vv + dt * k3v, rr + dt * k3r, psi + dt * k3p);
    vv += dt / 6 * (k1v + 2 * k2v + 2 * k3v + k4v);
    rr += dt / 6 * (k1r + 2 * k2r + 2 * k3r + k4r);
    psi += dt / 6 * (k1p + 2 * k2p + 2 * k3p + k4p);
    y += dt / 6 * (k1y + 2 * k2y + 2 * k3y + k4y);
  }
  return { amp_rad: offset_m / y, period_s };
}

/**
 * Quasi-static linear single-track subject for testing slow-ramp interpolation (findA): at each step returns steady
 * lateral acceleration ay = u * steadyYawGain(model, u) * steer so findA reproduces steerForAy without dynamic phase lag.
 */
export function analyticSubject(model) {
  return {
    step(_dt, steer, u) {
      return { ay: u * steadyYawGain(model, u) * steer, steer };
    },
  };
}
