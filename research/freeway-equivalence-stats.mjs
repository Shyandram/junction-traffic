// G12 F0 Task 10: SUMO-equivalence statistics (spec §7.3): the seven distances D_q, the seed bootstrap, the A/A gate and the seed schedule.
// A pure statistics module. It reads SeedResults (Task 11) and runs no simulation. J is the Junction side and S the SUMO side; both are
// arrays of SeedResults, one per seed.
//
// SeedResult fields read here (the Task 9 measures' output):
//   station_counts: { lane_id, section, interval, count, mean_speed_mps }[]   (Q1, Q2; interval = 5-minute index)
//   crossings: { t_s, s_m, zone_interval_id, freed? }[]                       (Q3 by zone, Q4 by position; Q4 skips freed: true, F0-T11e)
//   merge_fractions: { fraction, t_s }[]                                      (Q5; a bare number throws: without a time the congestion filter cannot apply)
//   period_s: optional, the station-count interval length (default 300), the same on every result; crossings map to intervals by it
//   missed_exits: number                                                      (Q6)
//   failures: { collisions, teleports }                                       (Q7)
import { tQuantile975 } from '../studio/lab/stats.mjs';

// Spec §7.3 tolerance table: T_q = c_q (fixed), and the least events per side. Q2 is in km/h.
export const TOLERANCES = { Q1: 0.05, Q2: 3 /* km/h */, Q3: 0.10, Q4: 0.1, Q5: 0.1, Q6: 0.10, Q7: 0 };
export const MIN_EVENTS = { Q3: 100, Q4: 1200, Q5: 1200 };
const QUANTITIES = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7'];
const DEFAULT_PERIOD_S = 300; // the 5-minute station-count interval (spec §7.3 Q1/Q2)
const CONGESTED_KMH = 40; // R16 (F-08 VD diagnostic)
const MPS_TO_KMH = 3.6;
const MAX_SEED = 2 ** 31 - 1;
const BLOCKS = 162; // R9: 2 verdict blocks + 2 x 40 SUMO A/A arms + 2 x 40 Junction A/A arms

const fail = (message) => { throw new Error(message); };
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const finite = (x) => typeof x === 'number' && Number.isFinite(x);

/** mulberry32: a small deterministic generator for resampling. Harness-only; the runner writes its seed to the record. */
export function createRng(seed) {
  if (!(Number.isInteger(seed) && seed >= 0 && seed < 2 ** 32)) fail('createRng: seed must be an integer in [0, 2^32)');
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** R9: seed = 1 + i * 162 + block, block in 0..161, so the map (block, i) -> seed is injective and no two blocks share a seed at any K. */
export function seedFor(block, i) {
  if (!(Number.isInteger(block) && block >= 0 && block < BLOCKS)) fail(`seedFor: block ${block} is outside 0..${BLOCKS - 1}`);
  if (!(Number.isInteger(i) && i >= 0)) fail(`seedFor: i ${i} must be a non-negative integer`);
  const seed = 1 + i * BLOCKS + block;
  if (seed > MAX_SEED) fail(`seedFor: seed ${seed} is above 2^31 - 1 (${MAX_SEED})`);
  return seed;
}

/** Two-sample Kolmogorov-Smirnov distance: the largest gap between the empirical CDFs. Tied values step together. */
export function ksDistance(a, b) {
  if (a.length === 0 || b.length === 0) fail('ksDistance: both samples need at least one value');
  if (!(Array.prototype.every.call(a, finite) && Array.prototype.every.call(b, finite))) fail('ksDistance: every value must be a finite number');
  const x = Float64Array.from(a).sort();
  const y = Float64Array.from(b).sort();
  let i = 0;
  let j = 0;
  let d = 0;
  while (i < x.length && j < y.length) {
    const v = Math.min(x[i], y[j]);
    while (i < x.length && x[i] === v) i += 1;
    while (j < y.length && y[j] === v) j += 1;
    d = Math.max(d, Math.abs(i / x.length - j / y.length));
  }
  return d;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Preparation. Everything that does not change between bootstrap replicates (the cell index, the congestion filter, and the sets of
// left-out zones and cells) is fixed once from the data, like `congested` (F0-T10c).

const cellKey = (r) => `${r.lane_id}|${r.section ?? ''}|${r.interval}`;

function periodOf(...sides) {
  const periods = new Set(sides.flat().map((r) => r.period_s ?? DEFAULT_PERIOD_S));
  if (periods.size !== 1) fail(`results disagree on period_s: ${[...periods].join(', ')}`);
  const [period] = periods;
  if (!(finite(period) && period > 0)) fail('period_s must be a positive number');
  return period;
}

function needSet(congested, who) {
  if (!(congested instanceof Set)) fail(`${who}: congested is required, a Set of interval indices (R16); pass new Set() to turn it off knowingly`);
  return congested;
}

function cellIndex(...sides) {
  const index = new Map();
  for (const results of sides) for (const r of results) for (const row of r.station_counts ?? []) if (!index.has(cellKey(row))) index.set(cellKey(row), index.size);
  return index;
}

function denseCells(results, index) {
  return results.map((r) => {
    const cnt = new Float64Array(index.size);
    const spd = new Float64Array(index.size); // km/h, valid where has = 1
    const has = new Uint8Array(index.size);
    for (const row of r.station_counts ?? []) {
      const c = index.get(cellKey(row));
      cnt[c] += row.count;
      if (row.count > 0 && finite(row.mean_speed_mps)) { spd[c] = row.mean_speed_mps * MPS_TO_KMH; has[c] = 1; }
    }
    return { cnt, spd, has };
  });
}

const missedOf = (r) => (finite(r.missed_exits) ? r.missed_exits : r.forced_change_failures?.missed_exit ?? 0);
const failuresOf = (r) => (r.failures?.collisions ?? 0) + (r.failures?.teleports ?? 0);

function eventInterval(t_s, period, what) {
  if (!finite(t_s)) fail(`${what}: an event has no finite t_s (${t_s}), so the congestion filter cannot place it`);
  return Math.floor(t_s / period);
}

/** Zoned crossings of a seed, split into judged and congested (report-only) by the crossing time. */
function zoned(r, congested, period) {
  const kept = [];
  let removed = 0;
  for (const c of r.crossings ?? []) {
    if (c.zone_interval_id === null || c.zone_interval_id === undefined) continue;
    if (congested.has(eventInterval(c.t_s, period, 'Q3'))) removed += 1;
    else kept.push(c.zone_interval_id);
  }
  return { kept, removed };
}

function positions(r, congested, period, q) {
  const kept = [];
  let removed = 0;
  const events = q === 'Q4'
    ? (r.crossings ?? []).filter((c) => c.freed !== true).map((c) => ({ v: c.s_m, t_s: c.t_s })) // F0-T11e: freed-piece crossings are not Q4 events
    : (r.merge_fractions ?? []).map((m) => {
      if (m === null || typeof m !== 'object') fail('Q5: merge_fractions entries must be { fraction, t_s }; a bare number has no time for the congestion filter');
      return { v: m.fraction, t_s: m.t_s };
    });
  for (const e of events) {
    if (!finite(e.v)) fail(`${q}: an event position is not a finite number (${e.v})`);
    if (congested.has(eventInterval(e.t_s, period, q))) removed += 1;
    else kept.push(e.v);
  }
  return { kept: Float64Array.from(kept), removed };
}

// D with a zero denominator: no included item at all is null on the data, but inside a replicate it is a finding (J has events where the
// resampled S has none), so it is infinite when the numerator is positive and 0 otherwise.
const ratio = (num, den, replicate) => (den > 0 ? num / den : replicate ? (num > 0 ? Infinity : 0) : null);

// A stat function takes the resampled seed indices of each side and returns D (null when the quantity is empty on the data).
function prepare(q, J, S, congested) {
  if (!QUANTITIES.includes(q)) fail(`unknown quantity ${q}`);
  needSet(congested, 'prepare');
  const meanOver = (idx, get) => sum(idx.map(get)) / idx.length;
  const base = { n_J: null, n_S: null, removed: 0, total: 0, excluded: [] };
  if (q === 'Q1' || q === 'Q2') {
    const index = cellIndex(J, S);
    const dj = denseCells(J, index);
    const ds = denseCells(S, index);
    const keys = [...index.keys()];
    const n = index.size;
    const side = (d, idx) => {
      const cnt = new Float64Array(n);
      const spd = new Float64Array(n);
      const k = new Float64Array(n);
      for (const s of idx) {
        const x = d[s];
        for (let c = 0; c < n; c += 1) { cnt[c] += x.cnt[c]; if (x.has[c]) { spd[c] += x.spd[c]; k[c] += 1; } }
      }
      return { cnt, spd, k, K: idx.length };
    };
    if (q === 'Q1') {
      return {
        ...base,
        stat: (iJ, iS, replicate) => {
          const a = side(dj, iJ);
          const b = side(ds, iS);
          let num = 0;
          let den = 0;
          for (let c = 0; c < n; c += 1) { num += Math.abs(a.cnt[c] / a.K - b.cnt[c] / b.K); den += b.cnt[c] / b.K; }
          return ratio(num, den, replicate);
        },
      };
    }
    // Q2: the cells judged are fixed on the data: S flow above 0 and a speed on both sides. A cell with S flow but no Junction speed (or no
    // SUMO speed) is listed, since Q1 judges the flow. In a replicate a cell with no speed among the drawn seeds takes its all-seed mean.
    const all = (d) => side(d, identity(d.length));
    const a0 = all(dj);
    const b0 = all(ds);
    const included = [];
    const excluded = [];
    for (let c = 0; c < n; c += 1) {
      const qS = b0.cnt[c] / b0.K;
      if (!(qS > 0)) continue;
      if (a0.k[c] === 0 || b0.k[c] === 0) excluded.push({ cell: keys[c], q_S: qS, reason: a0.k[c] === 0 ? 'no Junction speed' : 'no SUMO speed' });
      else included.push(c);
    }
    return {
      ...base,
      excluded,
      stat: (iJ, iS, replicate) => {
        const a = side(dj, iJ);
        const b = side(ds, iS);
        let num = 0;
        let den = 0;
        for (const c of included) {
          const qS = b.cnt[c] / b.K;
          const vJ = a.k[c] > 0 ? a.spd[c] / a.k[c] : a0.spd[c] / a0.k[c];
          const vS = b.k[c] > 0 ? b.spd[c] / b.k[c] : b0.spd[c] / b0.k[c];
          num += qS * Math.abs(vJ - vS);
          den += qS;
        }
        return ratio(num, den, replicate);
      },
    };
  }
  if (q === 'Q3' || q === 'Q4' || q === 'Q5') {
    const period = periodOf(J, S);
    if (q === 'Q3') {
      const zones = new Map();
      const build = (results) => results.map((r) => {
        const { kept, removed } = zoned(r, congested, period);
        for (const z of kept) if (!zones.has(z)) zones.set(z, zones.size);
        return { kept, removed };
      });
      const pj = build(J);
      const ps = build(S);
      const dense = (parts) => parts.map((p) => { const a = new Float64Array(zones.size); for (const z of p.kept) a[zones.get(z)] += 1; return a; });
      const dj = dense(pj);
      const ds = dense(ps);
      const names = [...zones.keys()];
      const zmean = (d, idx) => { const m = new Float64Array(zones.size); for (const s of idx) for (let z = 0; z < m.length; z += 1) m[z] += d[s][z]; return m.map((x) => x / idx.length); };
      // Zones left out (R15) are fixed on the data: the S mean over all seeds is 0. A kept zone whose resampled S mean is 0 still counts.
      const sAll = zmean(ds, identity(ds.length));
      const jAll = zmean(dj, identity(dj.length));
      const included = [];
      const excluded = [];
      for (let z = 0; z < zones.size; z += 1) {
        if (sAll[z] > 0) included.push(z);
        else excluded.push({ zone: names[z], J_mean: jAll[z] });
      }
      const kept = (parts) => sum(parts.map((p) => p.kept.length));
      const removed = sum(pj.map((p) => p.removed)) + sum(ps.map((p) => p.removed));
      return {
        excluded,
        n_J: kept(pj),
        n_S: kept(ps),
        removed,
        total: removed + kept(pj) + kept(ps),
        stat: (iJ, iS, replicate) => {
          const a = zmean(dj, iJ);
          const b = zmean(ds, iS);
          let num = 0;
          let den = 0;
          for (const z of included) { num += Math.abs(a[z] - b[z]); den += b[z]; }
          return ratio(num, den, replicate);
        },
      };
    }
    const pj = J.map((r) => positions(r, congested, period, q));
    const ps = S.map((r) => positions(r, congested, period, q));
    const pool = (parts, idx) => {
      const out = new Float64Array(sum(idx.map((s) => parts[s].kept.length)));
      let at = 0;
      for (const s of idx) { out.set(parts[s].kept, at); at += parts[s].kept.length; }
      return out;
    };
    const kept = (parts) => sum(parts.map((p) => p.kept.length));
    const removed = sum(pj.map((p) => p.removed)) + sum(ps.map((p) => p.removed));
    return {
      excluded: [],
      n_J: kept(pj),
      n_S: kept(ps),
      removed,
      total: removed + kept(pj) + kept(ps),
      stat: (iJ, iS, replicate) => {
        const a = pool(pj, iJ);
        const b = pool(ps, iS);
        if (a.length > 0 && b.length > 0) return ksDistance(a, b);
        // An empty pool is null on the data. In a replicate it is a finding, as for Q1-Q3: Infinity against a non-empty pool, 0 when both are empty.
        return replicate ? (a.length + b.length > 0 ? Infinity : 0) : null;
      },
    };
  }
  if (q === 'Q6') {
    return {
      ...base,
      stat: (iJ, iS) => Math.abs(meanOver(iJ, (s) => missedOf(J[s])) - meanOver(iS, (s) => missedOf(S[s]))) / Math.max(meanOver(iS, (s) => missedOf(S[s])), 10),
    };
  }
  // Q7: the Junction failure count, summed over seeds. It is not resampled.
  return { ...base, stat: () => sum(J.map(failuresOf)) };
}

const identity = (n) => Array.from({ length: n }, (_, i) => i);

function distanceOf(q, p, J, S) {
  if (J.length === 0 || S.length === 0) fail('distance: each side needs at least one seed');
  const D = p.stat(identity(J.length), identity(S.length), false);
  const minimum = q === 'Q4' || q === 'Q5' ? MIN_EVENTS[q] : 0;
  const under = minimum > 0 && (p.n_J < minimum || p.n_S < minimum);
  return {
    D: under ? null : D,
    excluded: p.excluded,
    n_J: p.n_J,
    n_S: p.n_S,
    excluded_share: p.total > 0 ? p.removed / p.total : 0,
  };
}

/**
 * D_q of the seed means (see the header for the fields read). `null` rules per quantity: Q1 when ΣS = 0; Q2 when Σq_S = 0 (cells with S
 * flow but no Junction speed are left out and listed, since Q1 judges that flow); Q3 when every zone is left out (zones whose S mean is 0
 * are listed with their J mean, R15); Q4 and Q5 below MIN_EVENTS on either side; Q6 never (denominator max(m_S, 10)). Q3 has a minimum of
 * 100 events a side too, but `judgeScenario` applies it so that a tiny fixture still gets its WAPE. Events in `congested` intervals are
 * report-only for Q3-Q5 and are left out. `congested` is required (a Set; R16).
 */
export function distance(q, J, S, { congested } = {}) {
  needSet(congested, 'distance');
  return distanceOf(q, prepare(q, J, S, congested), J, S);
}

const percentile95 = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.ceil(0.95 * s.length) - 1]; };

function boundOf(q, p, J, S, { B, rng }) {
  if (q === 'Q7') return sum(J.map(failuresOf));
  const reps = [];
  const draw = (n) => Array.from({ length: n }, () => Math.floor(rng() * n));
  for (let b = 0; b < B; b += 1) {
    const iJ = draw(J.length); // the J side is drawn first, then the S side
    const iS = draw(S.length);
    const D = p.stat(iJ, iS, true);
    if (D !== null) reps.push(D);
  }
  return reps.length === 0 ? null : percentile95(reps);
}

/**
 * The one-sided 95% bootstrap upper bound U_q (spec §7.3). The resampling unit is the seed: each side is resampled with replacement, the
 * seed means and D_q are recomputed, and the 95th percentile (nearest rank) of B replicates is returned. Q4 and Q5 pool the events of the
 * resampled seeds with no event-level resampling (R2-M1). `congested` is fixed and never recomputed inside a replicate (R16), and so are
 * the zones (Q3) and cells (Q2) left out on the data (F0-T10c). Returns null when D_q on the data is null.
 */
export function upperBound(q, J, S, { B = 1000, rng, congested } = {}) {
  if (typeof rng !== 'function') fail('upperBound: rng is required (createRng)');
  needSet(congested, 'upperBound');
  const p = prepare(q, J, S, congested);
  if (distanceOf(q, p, J, S).D === null) return null;
  return boundOf(q, p, J, S, { B, rng });
}

/**
 * R16: an interval is congested when the SUMO side's seed-averaged, flow-weighted mean speed over all lanes is below 40 km/h. Takes SUMO
 * results only. An interval with no speed data is not congested.
 */
export function congestedIntervals(S) {
  const cells = new Map(); // key -> { interval, cnt, spd, spdN }
  for (const r of S) {
    const seen = new Set();
    for (const row of r.station_counts ?? []) {
      const key = cellKey(row);
      let c = cells.get(key);
      if (!c) { c = { interval: row.interval, cnt: 0, spd: 0, spdN: 0 }; cells.set(key, c); }
      c.cnt += row.count;
      if (!seen.has(key) && row.count > 0 && finite(row.mean_speed_mps)) { c.spd += row.mean_speed_mps * MPS_TO_KMH; c.spdN += 1; seen.add(key); }
    }
  }
  const byInterval = new Map();
  for (const c of cells.values()) {
    if (c.spdN === 0) continue;
    const a = byInterval.get(c.interval) ?? { w: 0, ws: 0 };
    const q = c.cnt / S.length;
    a.w += q;
    a.ws += q * (c.spd / c.spdN);
    byInterval.set(c.interval, a);
  }
  const out = new Set();
  for (const [interval, a] of byInterval) if (a.w > 0 && a.ws / a.w < CONGESTED_KMH) out.add(interval);
  return out;
}

// Events of Q3 (zoned crossings), Q4 (crossings) or Q5 (merges) on one side, before any congestion filter.
const eventCount = (q, results) => sum(results.map((r) => (q === 'Q5' ? (r.merge_fractions ?? []).length
  : (r.crossings ?? []).filter((c) => q === 'Q4' || (c.zone_interval_id !== null && c.zone_interval_id !== undefined)).length)));

/**
 * Judges every quantity. Status: pass (U <= T), fail, not_judged (D null, or Q3 under 100 events a side), report_only (Q3-Q5 whose events
 * all lie in congested intervals: nothing is left to judge, R16), or not_applicable (the quantity is not in `applicable`, F0-T10f).
 * Quantities with some events in congested intervals are judged on the rest and carry `excluded_share`. `pass` needs every applicable
 * quantity to pass, so a not_judged or report_only one blocks it (plan item 4); not_applicable ones do not block and are listed in
 * `not_applicable`. `applicable` is the runner's explicit set of quantities the scenario has (default all seven), never inferred from zero
 * events. Only Q3, Q4 and Q5 may be left out (Q1 and Q2 always have station lines, Q6 is never null, Q7 always applies), and only when
 * neither side has an event for the quantity, so a declaration cannot hide a quantity that has data (F0-T10g). Q7 fails on any nonzero Junction count (`bothArms` also counts the second argument, which the A/A gate
 * uses because either arm of an A/A may be the Junction, and a collision in either arm fails the pair); a SUMO count is the runner's invalid_sumo_run, not a Junction failure.
 */
export function judgeScenario(J, S, { rng, congested, B = 1000, applicable = new Set(QUANTITIES), bothArms = false } = {}) {
  if (typeof rng !== 'function') fail('judgeScenario: rng is required (createRng)');
  needSet(congested, 'judgeScenario');
  if (!(applicable instanceof Set) || [...applicable].some((q) => !QUANTITIES.includes(q))) fail('judgeScenario: applicable must be a Set of Q1..Q7');
  for (const q of ['Q7', 'Q1', 'Q2', 'Q6']) if (!applicable.has(q)) fail(`judgeScenario: ${q} always applies and cannot be declared not applicable (F0-T10g); only Q3, Q4 and Q5 can`);
  for (const q of ['Q3', 'Q4', 'Q5']) {
    if (applicable.has(q)) continue;
    const nJ = eventCount(q, J);
    const nS = eventCount(q, S);
    if (nJ + nS > 0) fail(`judgeScenario: ${q} is declared not applicable but has events (J ${nJ}, S ${nS}); a quantity the template has is judged`);
  }
  const per_quantity = QUANTITIES.map((q) => {
    if (!applicable.has(q)) return { q, D: null, U: null, T: TOLERANCES[q], status: 'not_applicable', excluded_share: 0, n_J: null, n_S: null, excluded: [] };
    const p = prepare(q, J, S, congested);
    const d = distanceOf(q, p, J, S);
    const row = { q, D: d.D, U: null, T: TOLERANCES[q], status: 'not_judged', excluded_share: d.excluded_share, n_J: d.n_J, n_S: d.n_S, excluded: d.excluded };
    if (q === 'Q7') {
      const count = d.D + (bothArms ? sum(S.map(failuresOf)) : 0);
      row.D = count;
      row.U = count;
      row.status = count > 0 ? 'fail' : 'pass';
      return row;
    }
    const event = q === 'Q3' || q === 'Q4' || q === 'Q5';
    if (event && p.total > 0 && p.n_J + p.n_S === 0) { row.status = 'report_only'; return row; }
    if (d.D === null) return row;
    if (q === 'Q3' && (p.n_J < MIN_EVENTS.Q3 || p.n_S < MIN_EVENTS.Q3)) return row;
    row.U = boundOf(q, p, J, S, { B, rng });
    row.status = row.U === null ? 'not_judged' : row.U <= TOLERANCES[q] ? 'pass' : 'fail';
    return row;
  });
  return {
    per_quantity,
    not_applicable: per_quantity.filter((r) => r.status === 'not_applicable').map((r) => r.q),
    pass: per_quantity.every((r) => r.status === 'pass' || r.status === 'not_applicable'),
  };
}

/**
 * The A/A gate (spec §7.3): `runPair(p)` returns two independent arms of seeds; each pair gets the full judgement. `passed` when at least
 * `required` of the `P` pairs pass every applicable quantity jointly. The runner must void any run with a SUMO collision or teleport
 * (`invalid_sumo_run`, spec §7.3) before calling this: because Q7 counts both arms, a SUMO A/A arm with a collision fails its pair here
 * instead of voiding the run. Q7 counts collisions and teleports in both arms (F0-T10d). N_q is the
 * 95th percentile of the pairs' U_q, reported only. A not_applicable quantity has rate null.
 */
export function aaGate(runPair, { P = 40, required = 38, rng, congested, B = 1000, applicable = new Set(QUANTITIES) } = {}) {
  if (typeof runPair !== 'function') fail('aaGate: runPair must be a function');
  needSet(congested, 'aaGate');
  let joint = 0;
  const each = Object.fromEntries(QUANTITIES.map((q) => [q, 0]));
  const bounds = Object.fromEntries(QUANTITIES.map((q) => [q, []]));
  for (let p = 0; p < P; p += 1) {
    const [A, C] = runPair(p);
    const verdict = judgeScenario(A, C, { rng, congested, B, applicable, bothArms: true });
    if (verdict.pass) joint += 1;
    for (const r of verdict.per_quantity) {
      if (r.status === 'pass') each[r.q] += 1;
      if (r.U !== null) bounds[r.q].push(r.U);
    }
  }
  return {
    joint_pass_rate: joint / P,
    per_quantity_rate: Object.fromEntries(QUANTITIES.map((q) => [q, applicable.has(q) ? each[q] / P : null])),
    passed: joint >= required,
    N_q: Object.fromEntries(QUANTITIES.map((q) => [q, bounds[q].length > 0 ? percentile95(bounds[q]) : null])),
    not_applicable: QUANTITIES.filter((q) => !applicable.has(q)),
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// R15: the seed schedule from the first 4 seeds of SUMO block 0.

const SCHEDULE_SEEDS = 4;
const sampleSd = (xs) => {
  if (xs.length < 2) return null;
  const m = sum(xs) / xs.length;
  return Math.sqrt(sum(xs.map((x) => (x - m) ** 2)) / (xs.length - 1));
};
const FLOAT_GUARD = 1e-9; // a numeric guard, not a model value: float noise in (t cv / c)^2 must not add a seed
const ceilN = (x) => Math.ceil(x - FLOAT_GUARD);

/**
 * N_min,q = (t · cv_q / c_q)² with t = tQuantile975(3) = 3.182 for the 4 seeds of R15 and e = c_q. Q1 and Q3 use cv = Σs / Σx̄ over their
 * items (cells, zones); Q2 uses s̄ = Σq̄s / Σq̄ in km/h against 3 km/h. Q3 counts the judged events, so `congested` (R16) is required and its
 * intervals are removed. `zone_ids` optionally names the template's zones, so that a zone with no event in the 4 seeds is listed. Items
 * with x̄ = 0 go to `zero_items`; a Q2 cell with fewer than 2 speed samples has no sd and is listed too. K_start = max(4, ⌈N_min⌉),
 * K_max = max(K_start, ⌈2 N_min⌉).
 */
export function seedSchedule(initial, { congested, zone_ids = [] } = {}) {
  const n = initial.length;
  if (n !== SCHEDULE_SEEDS) fail(`seedSchedule needs exactly ${SCHEDULE_SEEDS} seeds (R15), got ${n}`);
  needSet(congested, 'seedSchedule');
  const period = periodOf(initial);
  const t = tQuantile975(n - 1);
  const zero_items = [];
  const index = cellIndex(initial);
  const dense = denseCells(initial, index);
  const keys = [...index.keys()];
  let sd1 = 0;
  let mean1 = 0;
  let wSd = 0;
  let w = 0;
  keys.forEach((key, c) => {
    const counts = dense.map((d) => d.cnt[c]);
    const m = sum(counts) / n;
    if (m === 0) { zero_items.push({ q: 'Q1', item: key, reason: 'seed mean is 0' }); return; }
    sd1 += sampleSd(counts);
    mean1 += m;
    const speeds = dense.filter((d) => d.has[c]).map((d) => d.spd[c]);
    const s = sampleSd(speeds);
    if (s === null) { zero_items.push({ q: 'Q2', item: key, reason: 'fewer than 2 speed samples' }); return; }
    wSd += m * s;
    w += m;
  });
  const perSeed = initial.map((r) => zoned(r, congested, period).kept);
  const zones = new Set([...zone_ids, ...perSeed.flat()]);
  let sd3 = 0;
  let mean3 = 0;
  for (const z of zones) {
    const counts = perSeed.map((kept) => kept.filter((id) => id === z).length);
    const m = sum(counts) / n;
    if (m === 0) { zero_items.push({ q: 'Q3', item: z, reason: 'seed mean is 0' }); continue; }
    sd3 += sampleSd(counts);
    mean3 += m;
  }
  const nq = (spread, scale) => (scale > 0 ? (t * spread / scale) ** 2 : 0);
  const Q1 = mean1 > 0 ? nq(sd1 / mean1, TOLERANCES.Q1) : 0;
  const Q2 = w > 0 ? nq(wSd / w, TOLERANCES.Q2) : 0;
  const Q3 = mean3 > 0 ? nq(sd3 / mean3, TOLERANCES.Q3) : 0;
  const N_min = Math.max(Q1, Q2, Q3);
  const K_start = Math.max(4, ceilN(N_min));
  const K_max = Math.max(K_start, ceilN(2 * N_min));
  return {
    N_min,
    per_quantity: { Q1, Q2, Q3 },
    zero_items,
    K_start,
    K_max,
    next: (K) => Math.min(Math.ceil(1.5 * K), K_max),
    detail: { t, cv_Q1: mean1 > 0 ? sd1 / mean1 : null, s_bar_Q2_kmh: w > 0 ? wSd / w : null, cv_Q3: mean3 > 0 ? sd3 / mean3 : null },
  };
}
