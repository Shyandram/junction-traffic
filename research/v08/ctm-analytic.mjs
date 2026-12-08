// Closed-form quantities of the v0.8 reference fundamental diagram (register row K-400) and the Rankine-Hugoniot
// prediction of a queue-tail speed (rows K-413a, K-413b). Independent of every C++ and JS network engine: no
// engine is imported here, and the tick rounding below restates research/section-fd.mjs:19 on purpose so a
// change there cannot move a prediction silently (the test compares the two).
//
// Units: m, s, veh. Flows are veh/s; densities are veh/m. A "lane" argument turns per-lane FD numbers into totals.
import { sectionFd } from "../section-fd.mjs";

// Row K-400. v_f is an [assumption] (synthetic); w, k_j and the 1.67 s headway come from the paper tau values
// quoted in research/meso-sumo-cases.mjs:13 and :221-223 (tau_f 1.67 s, tau_j 1.00 s, 7.5 m per vehicle).
export const FD_K400 = sectionFd({
  v_f_mps: 25,
  w_mps: 7.5,
  k_j_veh_per_m_lane: 1 / 7.5,
  capacity_veh_per_s_lane: 1 / 1.67,
  source: "v08 register K-400",
});

const finitePositive = (value, name) => {
  if (!(typeof value === "number" && Number.isFinite(value) && value > 0)) throw new Error(`ctm-analytic: ${name} must be positive and finite`);
};

// Critical density k_c = C / v_f of the free branch end (veh/m/lane).
export function criticalDensity(fd = FD_K400) {
  const { capacity_veh_per_s_lane, v_f_mps } = sectionFd(fd);
  return capacity_veh_per_s_lane / v_f_mps;
}

// Free-branch density of a per-lane flow q (veh/s/lane): k = q / v_f. Only defined up to the capacity.
export function freeDensity(q, fd = FD_K400) {
  const { capacity_veh_per_s_lane, v_f_mps } = sectionFd(fd);
  if (!(q >= 0 && q <= capacity_veh_per_s_lane + 1e-12)) throw new Error(`ctm-analytic: free-branch flow ${q} is outside [0, C]`);
  return q / v_f_mps;
}

// Congested-branch density of a per-lane flow q: k = k_j - q / w. Only defined up to the capacity.
export function queueDensity(q, fd = FD_K400) {
  const { capacity_veh_per_s_lane, w_mps, k_j_veh_per_m_lane } = sectionFd(fd);
  if (!(q >= 0 && q <= capacity_veh_per_s_lane + 1e-12)) throw new Error(`ctm-analytic: queue-branch flow ${q} is outside [0, C]`);
  return k_j_veh_per_m_lane - q / w_mps;
}

// Rankine-Hugoniot speed (m/s, negative = upstream) of the shock between the free upstream state (inflow q_in) and
// the queue state that discharges at q_b: (q_b - q_in) / (k_b - k_in). Flows are totals over `lanes` lanes of the
// section the tail travels through; with q_in = lanes * C * a and q_b = lanes * C * b the lane count cancels.
// It equals -w only when the upstream state sits exactly at the apex of a triangular FD (row K-413b).
export function rankineHugoniot(q_in, q_b, fd = FD_K400, { lanes = 1 } = {}) {
  const { v_f_mps, w_mps, k_j_veh_per_m_lane, capacity_veh_per_s_lane } = sectionFd(fd);
  if (!Number.isInteger(lanes) || lanes <= 0) throw new Error("ctm-analytic: lanes must be a positive integer");
  finitePositive(q_in, "q_in");
  finitePositive(q_b, "q_b");
  const cap = lanes * capacity_veh_per_s_lane;
  if (q_in > cap + 1e-12) throw new Error(`ctm-analytic: inflow ${q_in} exceeds the capacity ${cap} of ${lanes} lanes; the upstream state is not on the free branch`);
  if (q_b > cap + 1e-12) throw new Error(`ctm-analytic: discharge ${q_b} exceeds the capacity ${cap} of ${lanes} lanes`);
  const kIn = q_in / v_f_mps;
  const kB = lanes * k_j_veh_per_m_lane - q_b / w_mps;
  if (!(kB > kIn)) throw new Error("ctm-analytic: the queue state is not denser than the free state");
  return (q_b - q_in) / (kB - kIn);
}

// Seconds to ticks, rounded up after the 6-decimal snap (restates research/section-fd.mjs:19).
export function ceilTicks(seconds, dt_s) {
  finitePositive(seconds, "seconds");
  finitePositive(dt_s, "dt_s");
  return Math.ceil(Number((seconds / dt_s).toFixed(6)));
}

// Row K-413a: the hole-return delay of a section of length L, in ticks.
export function holeTicks(length_m, fd = FD_K400, dt_s = 0.01) {
  return ceilTicks(length_m / sectionFd(fd).w_mps, dt_s);
}

// Free-flow travel ticks of a section.
export function travelTicks(length_m, fd = FD_K400, dt_s = 0.01) {
  return ceilTicks(length_m / sectionFd(fd).v_f_mps, dt_s);
}

// Release headway in ticks of a section with `lanes` lanes (1 / (C * lanes), rounded up).
export function headwayTicks(fd = FD_K400, lanes = 1, dt_s = 0.01) {
  return ceilTicks(1 / (sectionFd(fd).capacity_veh_per_s_lane * lanes), dt_s);
}

// Row K-418: the capacity a discrete-time section really has after the headway is rounded up, with its ratio to the
// nominal one. Reported, never tuned.
export function effectiveCapacity(fd = FD_K400, lanes = 1, dt_s = 0.01) {
  const nominal = sectionFd(fd).capacity_veh_per_s_lane * lanes;
  const effective = 1 / (headwayTicks(fd, lanes, dt_s) * dt_s);
  return { nominal_veh_per_s: nominal, effective_veh_per_s: effective, ratio: effective / nominal };
}

// ---- Task 5 additions: exact Riemann solutions of the link FD, independent of the C++ CTM. ----

// The flux of the piecewise-linear FD (veh/s per lane): min(v_f k, C, w (k_j - k)). Valid for k in [0, k_j].
export function flux(k, fd = FD_K400) {
  const { v_f_mps, w_mps, k_j_veh_per_m_lane, capacity_veh_per_s_lane } = sectionFd(fd);
  if (!(k >= 0 && k <= k_j_veh_per_m_lane)) throw new Error(`ctm-analytic: density ${k} is outside [0, k_j]`);
  return Math.min(v_f_mps * k, capacity_veh_per_s_lane, w_mps * (k_j_veh_per_m_lane - k));
}

// The two kinks of the trapezoid: k_c (end of the free branch) and k_c2 (start of the congested branch). They coincide for a
// triangular FD. Between them the flux is flat at C.
export function kinks(fd = FD_K400) {
  const { capacity_veh_per_s_lane, v_f_mps, w_mps, k_j_veh_per_m_lane } = sectionFd(fd);
  return { k_c: capacity_veh_per_s_lane / v_f_mps, k_c2: k_j_veh_per_m_lane - capacity_veh_per_s_lane / w_mps };
}

// Exact entropy solution of the Riemann problem (left state kL for x < x0, right state kR for x >= x0) of the concave
// piecewise-linear flux, as a list of constant pieces [{ xi_from, xi_to, k }] over the similarity variable xi = (x - x0) / t.
// kL < kR gives one shock at the Rankine-Hugoniot speed. kL > kR gives a fan; because the flux is piecewise linear the fan is a
// staircase of contact waves (one per linear piece) with constant plateaus at the kinks in between (register K-415 note).
export function riemannPieces(kL, kR, fd = FD_K400) {
  const FD = sectionFd(fd);
  if (kL === kR) return [{ xi_from: -Infinity, xi_to: Infinity, k: kL }];
  if (kL < kR) {
    const speed = (flux(kR, FD) - flux(kL, FD)) / (kR - kL);
    return [{ xi_from: -Infinity, xi_to: speed, k: kL }, { xi_from: speed, xi_to: Infinity, k: kR }];
  }
  const { k_c, k_c2 } = kinks(FD);
  const breaks = [kR, ...[k_c, k_c2].filter(value => value > kR && value < kL), kL];
  const pieces = [];
  // Chord speeds of the linear pieces, low density to high density: sigma_0 >= sigma_1 >= ...
  const sigma = [];
  for (let index = 0; index + 1 < breaks.length; index += 1) sigma.push((flux(breaks[index + 1], FD) - flux(breaks[index], FD)) / (breaks[index + 1] - breaks[index]));
  let from = -Infinity;
  for (let index = breaks.length - 1; index >= 0; index -= 1) {
    const to = index === 0 ? Infinity : sigma[index - 1];
    pieces.push({ xi_from: from, xi_to: to, k: breaks[index] });
    from = to;
  }
  return pieces;
}

// Cell averages (veh/m) at time t_s of the exact Riemann solution on cells [i dx, (i + 1) dx), discontinuity at x0_m.
export function riemannCellAverages({ kL, kR, fd = FD_K400, x0_m, t_s, dx_m, cells }) {
  const pieces = riemannPieces(kL, kR, fd);
  const out = new Array(cells).fill(0);
  for (let cell = 0; cell < cells; cell += 1) {
    const a = cell * dx_m;
    const b = a + dx_m;
    let sum = 0;
    for (const piece of pieces) {
      const lo = Math.max(a, piece.xi_from === -Infinity ? -Infinity : x0_m + piece.xi_from * t_s);
      const hi = Math.min(b, piece.xi_to === Infinity ? Infinity : x0_m + piece.xi_to * t_s);
      if (hi > lo) sum += piece.k * (hi - lo);
    }
    out[cell] = sum / dx_m;
  }
  return out;
}
