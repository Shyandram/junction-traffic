// G32 phase A Thiemann smoothing (design spec 7.4 step 4, Task 5 brief).
// expSmooth is a symmetric exponential kernel exp(-|t|/T) normalised over a symmetric window whose half-width is
// min(cutoff_T * T, distance to the nearer series edge); so a constant and a linear ramp are reproduced exactly,
// also next to the edges (the window shrinks instead of becoming one-sided).
// thiemannSmooth applies Thiemann's method (ii): difference the raw positions to V and A, then smooth x, V, A with Tx, Tv, Ta.
// Pure: no imports; the same filter runs on NGSIM tracks and on simulated traces.
// The kernel cutoff (window half-width in units of T) is a required argument with no default: its value is registered
// with a cited basis in params.ngsim (Task 8) and the caller passes it from there. Callers must also pad the traces:
// near the first and last sample the window shrinks to a few samples, so those samples are effectively unsmoothed
// (design spec 7.4 step 3 starts the replay at t0 - 5 s for this reason).

// Slack of the window membership test. NGSIM times are global_time in ms divided by 1000, about 1.1e9 s, where a double has a
// representation error up to 1.2e-7 s, so two mirror-image samples can differ in distance by 2.4e-7 s. A slack of 1e-9 let the
// boundary sample into one side of the window but not the other (an asymmetric window next to the series ends: metres of error on a
// ramp). 1e-6 s is above that jitter and far below the 1 ms time resolution of the data, so it never admits a sample that is not there.
// One shared tolerance for comparing times in the G32 NGSIM code (window membership here, the detector's window tests, the
// simulation/residual time match in ngsim-compare.mjs): 1e-6 s.
export const TIME_EPS_S = 1e-6;
const WINDOW_SLACK_S = TIME_EPS_S;

const isNum = (x) => typeof x === "number" && Number.isFinite(x);

function requireSeries(t_s, x, name) {
  if (!Array.isArray(t_s) || !Array.isArray(x) || t_s.length !== x.length) throw new Error(`${name} needs t_s and x arrays of equal length`);
  for (let i = 0; i < t_s.length; i++) {
    if (!isNum(t_s[i]) || !isNum(x[i])) throw new Error(`${name} needs finite samples (index ${i})`);
    if (i > 0 && !(t_s[i] > t_s[i - 1])) throw new Error(`${name} needs strictly increasing t_s (index ${i})`);
  }
}

function requireCutoff(cutoff_T, name) {
  if (!isNum(cutoff_T) || !(cutoff_T > 0)) throw new Error(`${name} needs a positive cutoff_T (kernel cutoff in units of T, no default)`);
}

export function expSmooth(t_s, x, T_s, { cutoff_T } = {}) {
  requireSeries(t_s, x, "expSmooth");
  if (!isNum(T_s) || !(T_s > 0)) throw new Error("expSmooth needs a positive kernel width T_s");
  requireCutoff(cutoff_T, "expSmooth");
  const n = x.length, out = new Array(n);
  const last = n - 1;
  for (let i = 0; i < n; i++) {
    // The tiny slack keeps the window symmetric when float rounding makes the two edge distances differ in the last bit.
    const half = Math.min(cutoff_T * T_s, t_s[i] - t_s[0], t_s[last] - t_s[i]) + WINDOW_SLACK_S;
    let lo = i, hi = i;
    while (lo > 0 && t_s[i] - t_s[lo - 1] <= half) lo--;
    while (hi < last && t_s[hi + 1] - t_s[i] <= half) hi++;
    let sw = 0, sx = 0;
    for (let j = lo; j <= hi; j++) {
      const w = Math.exp(-Math.abs(t_s[j] - t_s[i]) / T_s);
      sw += w;
      sx += w * x[j];
    }
    out[i] = sx / sw;
  }
  return out;
}

// Thiemann, Treiber, Kesting 2008 (TRR 2088, arXiv 0804.0108), method (ii) p.6: first the differentiation of the RAW positions
// to velocity and acceleration, then the smoothing of the three variables, each with its own kernel width:
//   V(t_i) = (X(t_i+dt) - X(t_i-dt)) / (2 dt)               (eq. 2)
//   A(t_i) = (X(t_i+dt) - 2 X(t_i) + X(t_i-dt)) / dt^2      (eq. 3)
//   x_s = sEMA_Tx(X), v_s = sEMA_Tv(V), a_s = sEMA_Ta(A)
// On an uneven time grid the general three-point formulas are used (exact for a quadratic, equal to eqs. 2 and 3 at constant dt).
// Endpoint rules (ASSUMED, the paper does not give them; recorded in params.ngsim.basis): V at the first and last sample is the
// one-sided first difference; A at the first and last sample copies the nearest interior A (n < 3: A = 0; n < 2: V = 0).
// The three outputs are smoothed from the raw data independently: x_s does not enter v_s or a_s.
export function thiemannSmooth(t_s, x, { Tx_s, Tv_s, Ta_s, cutoff_T } = {}) {
  requireCutoff(cutoff_T, "thiemannSmooth");
  requireSeries(t_s, x, "thiemannSmooth");
  const n = x.length, V = new Array(n).fill(0), A = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    const hl = t_s[i] - t_s[i - 1], hr = t_s[i + 1] - t_s[i], dl = (x[i] - x[i - 1]) / hl, dr = (x[i + 1] - x[i]) / hr;
    V[i] = (hl * dr + hr * dl) / (hl + hr);
    A[i] = (2 * (dr - dl)) / (hl + hr);
  }
  if (n >= 2) {
    V[0] = (x[1] - x[0]) / (t_s[1] - t_s[0]);
    V[n - 1] = (x[n - 1] - x[n - 2]) / (t_s[n - 1] - t_s[n - 2]);
  }
  if (n >= 3) { A[0] = A[1]; A[n - 1] = A[n - 2]; }
  return {
    x_s: expSmooth(t_s, x, Tx_s, { cutoff_T }),
    v_s: expSmooth(t_s, V, Tv_s, { cutoff_T }),
    a_s: expSmooth(t_s, A, Ta_s, { cutoff_T }),
  };
}
