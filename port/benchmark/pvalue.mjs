// Student-t two-sided p-value and Holm adjustment for the benchmark comparison tool (v0.5 Task 4a).
// The repo had neither: studio/lab/stats.mjs only has the 97.5% quantile table. The p-value is the regularized incomplete beta
// function I_x(df/2, 1/2) with x = df / (df + t^2), by the continued fraction of Numerical Recipes betacf (modified Lentz).

const EPS = 1e-12;
const FPMIN = 1e-300;
const MAX_ITER = 1000;

// Lanczos approximation (g = 7, n = 9), relative error about 1e-15 for x > 0.
const LANCZOS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
function lgamma(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
  const z = x - 1;
  let sum = LANCZOS[0];
  const t = z + 7.5;
  for (let i = 1; i < 9; i += 1) sum += LANCZOS[i] / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(sum);
}

function betacf(a, b, x) {
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1;
  let d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAX_ITER; m += 1) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < EPS) return h;
  }
  throw new Error(`betacf did not converge for a=${a} b=${b} x=${x}`);
}

// Regularized incomplete beta I_x(a, b).
function regularizedBeta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log1p(-x));
  return x < (a + 1) / (a + b + 2) ? front * betacf(a, b, x) / a : 1 - front * betacf(b, a, 1 - x) / b;
}

// Two-sided p of a Student-t statistic with df degrees of freedom: P(|T| >= |t|).
export function studentTTwoSidedP(t, df) {
  if (typeof t !== "number" || Number.isNaN(t)) throw new TypeError("t must be a number");
  if (!(df > 0) || !Number.isFinite(df)) throw new RangeError(`df must be a finite number above 0, got ${df}`);
  if (!Number.isFinite(t)) return 0;
  if (t === 0) return 1;
  const x = df / (df + t * t);
  return Math.min(1, Math.max(0, regularizedBeta(x, df / 2, 0.5)));
}

// The paired-difference test of a summary { n, mean, sd } (studio/lab/stats.mjs summarize): t = mean / (sd / sqrt(n)), df = n - 1.
// null when there is no test: fewer than two pairs or zero (or unknown) spread.
export function pairedTwoSidedP(summary) {
  const { n, mean, sd } = summary ?? {};
  if (!(n >= 2) || !Number.isFinite(mean) || !Number.isFinite(sd) || sd === 0) return null;
  return studentTTwoSidedP(mean / (sd / Math.sqrt(n)), n - 1);
}

// Holm step-down: the non-null p-values sorted ascending p(1) <= ... <= p(m), adjusted min(1, max_{j<=i} (m - j + 1) p(j)), put back in the
// input order. null (and any non-finite entry) passes through unchanged and does not count toward m.
export function holmAdjust(ps) {
  const out = ps.map(() => null);
  const live = ps.map((p, index) => ({ p, index })).filter(({ p }) => typeof p === "number" && Number.isFinite(p));
  live.sort((a, b) => a.p - b.p || a.index - b.index);
  const m = live.length;
  let running = 0;
  live.forEach(({ p, index }, i) => {
    running = Math.max(running, (m - i) * p);
    out[index] = Math.min(1, running);
  });
  return out;
}
