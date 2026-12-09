// v0.9 Task 16a: pure analysis of the identifiability report, the two candidate rankings and the K-521 check. Registered before any new run:
// docs/superpowers/research/2026-12-09-v09-rules-register.md, "T16a 登記" (T16a-2 to T16a-6) and the addendum (no freeze, two rankings).
// Nothing here reads data; every function takes numbers.

export const MATCH_TOL = 1e-9; // T16a-2: |f re-scored - f logged| <= 1e-9 is "identical" ([assumption], same as K-510)
export const AT_BOUND = 0.01; // K-530: within 1% of the bound width
export const NEAR_BOUND = 0.05; // T16a-4b [assumption]: descriptive only
export const RHO_LIMIT = 0.5; // K-505
export const ELITE_FRACTION = 0.05; // T16a-4e [assumption]
export const STATUS = "no freeze: pending Ankeng scene audit and T15b";

export const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
/** Sample standard deviation (n - 1), as T15 computes the seed noise. */
export const sampleSd = a => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)); };

/** Pure. Average ranks (ties share the mean rank), 1 = smallest. */
export function ranks(values) {
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const out = new Array(values.length);
  for (let a = 0; a < order.length;) {
    let b = a;
    while (b + 1 < order.length && order[b + 1].v === order[a].v) b++;
    for (let k = a; k <= b; k++) out[order[k].i] = (a + b) / 2 + 1;
    a = b + 1;
  }
  return out;
}

export function pearson(a, b) {
  const ma = mean(a), mb = mean(b);
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < a.length; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
  return saa === 0 || sbb === 0 ? null : sab / Math.sqrt(saa * sbb);
}
export const spearman = (a, b) => pearson(ranks(a), ranks(b));

/** Pure. Unit position of x in its bounds and the K-530 flags per parameter. */
export function boundFlags(x, bounds, names) {
  return x.map((v, j) => {
    const [lo, hi] = bounds[j];
    const unit = (v - lo) / (hi - lo);
    const dist = Math.min(unit, 1 - unit);
    return { id: names[j], value: v, unit, side: unit <= 0.5 ? "lower" : "upper", at_bound: dist <= AT_BOUND, near_bound: dist > AT_BOUND && dist <= NEAR_BOUND };
  });
}

/** Pure. K-518: the sd of the restart bests' objective against the sd over seeds 42..51 of the best restart's point. */
export function restartDispersion(restartBestF, bestRestartSeedJ) {
  const sdRestarts = sampleSd(restartBestF);
  const sdSeeds = sampleSd(bestRestartSeedJ);
  return { sd_restarts: sdRestarts, sd_seeds_best_restart: sdSeeds, passes: sdRestarts < sdSeeds };
}

/**
 * Pure. K-530 effective parameters from one-dimensional profiles. `rows` = [{ restart, param, f }] (9 grid points per restart and parameter),
 * `noise` = { restart: seed sd }. A parameter is effective in a restart iff max f - min f over its 9 points exceeds that restart's seed noise;
 * flat = effective in no restart; consistent = effective in all restarts.
 */
export function effectiveParameters(rows, params, noise, restarts = [1, 2, 3]) {
  return params.map(id => {
    const perRestart = restarts.map(restart => {
      const f = rows.filter(r => r.restart === restart && r.param === id).map(r => r.f);
      const range = f.length ? Math.max(...f) - Math.min(...f) : null;
      return { restart, points: f.length, range, noise: noise[restart], effective: range !== null && range > noise[restart] };
    });
    const count = perRestart.filter(r => r.effective).length;
    return { id, per_restart: perRestart, effective_restarts: count, flat: count === 0, consistent: count === restarts.length };
  });
}

/** Pure. Profile points that beat the restart best (T16a-4d); reported, never substituted. */
export function betterPoints(rows, bestF) {
  return rows.filter(r => r.f < bestF[r.restart]).map(r => ({ restart: r.restart, param: r.param, value: r.value, f: r.f, gain: bestF[r.restart] - r.f }))
    .sort((a, b) => b.gain - a.gain);
}

/** Pure. T16a-4e: Pearson matrix of the unit-scaled parameters over the best `fraction` of each restart's evaluations ([assumption]: a search-geometry heuristic). */
export function eliteCorrelation(evaluations, bounds, names, { fraction = ELITE_FRACTION } = {}) {
  const byRestart = new Map();
  for (const e of evaluations) if (Number.isFinite(e.f)) { if (!byRestart.has(e.restart)) byRestart.set(e.restart, []); byRestart.get(e.restart).push(e); }
  const elite = [...byRestart.values()].flatMap(list => list.sort((a, b) => a.f - b.f).slice(0, Math.round(list.length * fraction)));
  const unit = elite.map(e => e.x.map((v, j) => (v - bounds[j][0]) / (bounds[j][1] - bounds[j][0])));
  const matrix = names.map((_, a) => names.map((_, b) => (a === b ? 1 : pearson(unit.map(u => u[a]), unit.map(u => u[b])))));
  const pairs = [];
  for (let a = 0; a < names.length; a++) for (let b = a + 1; b < names.length; b++) if (matrix[a][b] !== null && Math.abs(matrix[a][b]) > RHO_LIMIT) pairs.push({ a: names[a], b: names[b], rho: matrix[a][b] });
  return { elite_points: elite.length, matrix, pairs_above_limit: pairs.sort((p, q) => Math.abs(q.rho) - Math.abs(p.rho)) };
}

/** Pure. T16a-4h: the identifiability verdict of one engine's search result. */
export function verdict({ dispersion, boundFlagsByRestart, effective, correlation, names }) {
  const effectiveIn = restart => new Set(effective.filter(e => e.per_restart.find(r => r.restart === restart)?.effective).map(e => e.id));
  const mainAtBound = boundFlagsByRestart.flatMap(({ restart, flags }) => flags.filter(f => f.at_bound && effectiveIn(restart).has(f.id)).map(f => ({ restart, id: f.id, side: f.side })));
  const anyEffective = new Set(effective.filter(e => e.effective_restarts > 0).map(e => e.id));
  const badPairs = correlation.pairs_above_limit.filter(p => anyEffective.has(p.a) && anyEffective.has(p.b));
  const failing = [];
  if (!dispersion.passes) failing.push("restart dispersion >= seed noise (K-518)");
  if (mainAtBound.length) failing.push("a main parameter sits at a bound (K-530)");
  if (badPairs.length) failing.push("two effective parameters with |rho| > 0.5 (K-505)");
  return { identifiable: failing.length === 0, label: failing.length === 0 ? "identifiable" : "fitted but not identified", failing, main_at_bound: mainAtBound, correlated_effective_pairs: badPairs };
}

/**
 * Pure. The two rankings of one engine (addendum: no single freeze). rows = [{ key, amit_f, ankeng }]. (a) by AMIT f; (b) by S = AMIT f + Ankeng score,
 * ties by the smaller AMIT f. Returns the table with both ranks, the two leaders, and whether they agree.
 */
export function rankings(rows) {
  const withS = rows.map(r => ({ ...r, s: r.amit_f + r.ankeng }));
  const byA = [...withS].sort((p, q) => p.amit_f - q.amit_f);
  const byB = [...withS].sort((p, q) => p.s - q.s || p.amit_f - q.amit_f);
  const rankA = new Map(byA.map((r, i) => [r.key, i + 1]));
  const rankB = new Map(byB.map((r, i) => [r.key, i + 1]));
  const table = withS.map(r => ({ ...r, rank_amit_only: rankA.get(r.key), rank_combined: rankB.get(r.key) })).sort((p, q) => p.rank_combined - q.rank_combined);
  return {
    table,
    leader_amit_only: byA[0].key, leader_combined: byB[0].key, leaders_agree: byA[0].key === byB[0].key,
    margin_amit_only: byA[1].amit_f - byA[0].amit_f, margin_combined: byB[1].s - byB[0].s,
    spearman_amit_vs_ankeng: spearman(rows.map(r => r.amit_f), rows.map(r => r.ankeng)),
  };
}

/** Pure. K-521 / T16a-6: does any R_us member appear as a fitted quantity in the candidate set? `fitted` = the ids of the fitted parameters. */
export const R_US_PATTERN = /reaction|interaction|n-?017|n-?018|n-?092|n-?094|cut-?in|intrusion|lateral|perception/i;
export function rUsInFittedSet(fittedIds) {
  return fittedIds.filter(id => R_US_PATTERN.test(id));
}
