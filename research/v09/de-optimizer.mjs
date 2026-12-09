// v0.9 Task 14 (K-517): the differential-evolution loop shared by the SUMO calibration (T14) and the Junction closed-loop fit (T15),
// so that "the same optimiser" is the same code. rand/1/bin, F = 0.5, CR = 0.9, population 10 x D, generational selection, the repo
// LCG (parity/stats.mjs createLcg, K-501) seeded with the restart seed, evaluation count N including the initial population,
// the last generation truncated where N runs out. Pure apart from `evaluate` (async, called one candidate at a time, in index order).
// The state is plain JSON (generation boundary only), so a run can be stopped after any generation and resumed byte-identically.
import { createLcg, drawIndex } from "../../parity/stats.mjs";

export const DE = { F: 0.5, CR: 0.9, populationPerDimension: 10 };

const unit = rng => rng() / 2 ** 32;

/** Reflect `value` into [lo, hi]; clamp if one reflection is not enough (registered, T14 section D). */
export function reflect(value, lo, hi) {
  if (value < lo) value = lo + (lo - value);
  else if (value > hi) value = hi - (value - hi);
  return Math.min(hi, Math.max(lo, value));
}

/** LCG state is the uint32 inside the closure; the loop re-creates it from `state.rng` each generation so state stays JSON. */
function lcgFrom(state) {
  let r = state >>> 0;
  const rng = () => { r = (Math.imul(1664525, r) + 1013904223) >>> 0; return r; };
  return { rng, get state() { return r; } };
}

/** Initial state for a restart seed. */
export function initialState(seed) {
  return { seed, rng: seed >>> 0, generation: -1, evaluations: 0, population: [], best: null, done: false };
}

/**
 * Runs generations until the budget is used or `shouldPause()` is true after a generation. `bounds` = [[lo, hi], ...]; `evaluate(x, ctx)` returns
 * a number (Infinity allowed); `onEvaluation({ x, f, generation, index, evaluations })` and `onGeneration(state)` are called in order. Returns the state.
 */
export async function runDe({ bounds, budget, state, evaluate, onEvaluation = () => {}, onGeneration = () => {}, shouldPause = () => false }) {
  const D = bounds.length;
  const populationSize = DE.populationPerDimension * D;
  const lcg = lcgFrom(state.rng);
  const sync = () => { state.rng = lcg.state; };
  const record = (x, f, generation, index) => {
    state.evaluations += 1;
    if (!state.best || f < state.best.f) state.best = { x: [...x], f };
    return onEvaluation({ x, f, generation, index, evaluations: state.evaluations });
  };
  if (state.generation < 0) {
    for (let i = 0; i < populationSize && state.evaluations < budget; i++) {
      const x = bounds.map(([lo, hi]) => lo + unit(lcg.rng) * (hi - lo));
      const f = await evaluate(x, { generation: 0, index: i });
      state.population.push({ x, f });
      await record(x, f, 0, i);
    }
    state.generation = 0;
    sync();
    if (state.evaluations >= budget) state.done = true;
    onGeneration(state);
  }
  while (!state.done && !shouldPause(state)) {
    const generation = state.generation + 1;
    const trials = [];
    for (let i = 0; i < state.population.length && state.evaluations < budget; i++) {
      const pick = exclude => { let r; do { r = drawIndex(lcg.rng, state.population.length); } while (exclude.includes(r)); return r; };
      const r1 = pick([i]);
      const r2 = pick([i, r1]);
      const r3 = pick([i, r1, r2]);
      const jrand = drawIndex(lcg.rng, D);
      const x = state.population[i].x.map((target, j) => {
        const roll = unit(lcg.rng);
        if (roll < DE.CR || j === jrand) {
          const [lo, hi] = bounds[j];
          const a = state.population[r1].x[j], b = state.population[r2].x[j], c = state.population[r3].x[j];
          return reflect(a + DE.F * (b - c), lo, hi);
        }
        return target;
      });
      const f = await evaluate(x, { generation, index: i });
      trials.push({ i, x, f });
      await record(x, f, generation, i);
    }
    for (const t of trials) if (t.f <= state.population[t.i].f) state.population[t.i] = { x: t.x, f: t.f };
    state.generation = generation;
    sync();
    if (state.evaluations >= budget) state.done = true;
    onGeneration(state);
  }
  return state;
}
