// G15 statistics core: seeded LCG bootstrap, exact 1-D Wasserstein-1 and paired contrasts.
// Deterministic: the only randomness is the LCG below, and iteration orders are sorted.
import { quantile } from "../research/amit-signal-acceptance.mjs";

export { quantile };

/** The uint32 LCG of research/amit-signal-acceptance.mjs (Numerical Recipes constants). */
export function createLcg(seed) {
  let r = seed >>> 0;
  return () => {
    r = (Math.imul(1664525, r) + 1013904223) >>> 0;
    return r;
  };
}

export function drawIndex(rng, n) {
  return Math.floor(rng() / 2 ** 32 * n);
}

/** Exact W1 between two empirical distributions: the integral of |F_a - F_b|. */
export function wasserstein1(a, b) {
  for (const value of [...a, ...b]) {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new TypeError(`wasserstein1 needs finite numbers, got ${String(value)}`);
  }
  if (!a.length || !b.length) return null;
  const x = a.toSorted((p, q) => p - q);
  const y = b.toSorted((p, q) => p - q);
  const points = [...x, ...y].sort((p, q) => p - q);
  let i = 0;
  let j = 0;
  let total = 0;
  for (let k = 0; k < points.length - 1; k += 1) {
    const at = points[k];
    while (i < x.length && x[i] <= at) i += 1;
    while (j < y.length && y[j] <= at) j += 1;
    total += Math.abs(i / x.length - j / y.length) * (points[k + 1] - at);
  }
  return total;
}

const sortedKeys = strata => [...strata.keys()].sort();

/** Resample each stratum with replacement to its own size, strata in sorted key order. */
export function stratifiedResample(strata, rng) {
  const pairs = [];
  for (const key of sortedKeys(strata)) {
    const blocks = strata.get(key);
    for (let n = 0; n < blocks.length; n += 1) pairs.push([key, blocks[drawIndex(rng, blocks.length)]]);
  }
  return pairs;
}

function allPairs(strata) {
  return sortedKeys(strata).flatMap(key => strata.get(key).map(block => [key, block]));
}

const usable = value => typeof value === "number" && Number.isFinite(value);

export function bootstrap(strata, statistic, { draws = 10000, seed = 42 } = {}) {
  const rng = createLcg(seed);
  const point = statistic(allPairs(strata));
  const samples = [];
  let nullDraws = 0;
  for (let d = 0; d < draws; d += 1) {
    const value = statistic(stratifiedResample(strata, rng));
    if (usable(value)) samples.push(value);
    else nullDraws += 1;
  }
  return { point: usable(point) ? point : null, samples, null_draws: nullDraws };
}

export function percentileInterval(samples) {
  return [quantile(samples, 0.025), quantile(samples, 0.975)];
}

export function halfWidth(samples) {
  const [low, high] = percentileInterval(samples);
  return low === null ? null : (high - low) / 2;
}

/** statA - statB on the same resample in every draw. A draw where either is unusable is a null draw. */
export function pairedContrast(strata, statA, statB, { draws = 10000, seed = 42 } = {}) {
  const rng = createLcg(seed);
  const all = allPairs(strata);
  const a = statA(all);
  const b = statB(all);
  const samples = [];
  let nullDraws = 0;
  for (let d = 0; d < draws; d += 1) {
    const resample = stratifiedResample(strata, rng);
    const va = statA(resample);
    const vb = statB(resample);
    if (usable(va) && usable(vb)) samples.push(va - vb);
    else nullDraws += 1;
  }
  return {
    point: usable(a) && usable(b) ? a - b : null,
    interval: percentileInterval(samples),
    draws,
    null_draws: nullDraws,
    blocks_by_stratum: Object.fromEntries(sortedKeys(strata).map(key => [key, strata.get(key).length])),
  };
}
