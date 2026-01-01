// Task 10 (G12 F0): SUMO-equivalence statistics. Every number in this file is a test fixture, not a model value, unless a comment cites a
// source (spec §7.3 for the tolerances and counts). SeedResults are built by hand in the Task 11 shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tQuantile975 } from '../studio/lab/stats.mjs';
import {
  TOLERANCES, MIN_EVENTS, createRng, ksDistance, distance, upperBound, congestedIntervals, judgeScenario, aaGate, seedFor, seedSchedule,
} from './freeway-equivalence-stats.mjs';

// ---------------------------------------------------------------------------------------------------------------------------------
// Fixture builders.

/** cells: [lane_id, interval, count, speed_mps | null][]; crossings: { t_s, s_m, zone }[]; merges: { fraction, t_s }[]. */
function sr(side, seed, { cells = [], crossings = [], merges = [], missed = 0, collisions = 0, teleports = 0, period_s } = {}) {
  return {
    seed,
    side,
    station_counts: cells.map(([lane_id, interval, count, speed]) => ({ lane_id, section: 0, interval, count, mean_speed_mps: speed })),
    crossings: crossings.map((c, k) => ({ id: `v${k}`, t_s: c.t_s ?? 10, s_m: c.s_m, from_lane: 'a', to_lane: 'b', zone_interval_id: c.zone ?? null })),
    merge_fractions: merges,
    missed_exits: missed,
    forced_change_failures: { missed_exit: missed, unfinished_required: 0, stalled_at_lane_end: 0, note: '' },
    failures: { collisions, teleports },
    behaviour_legacy: null,
    ...(period_s === undefined ? {} : { period_s }),
  };
}

const range = (n) => Array.from({ length: n }, (_, i) => i);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** A rich result that passes every quantity against its own copy: 2 lanes × 2 intervals, 1300 events (Q4/Q5 need 1200, Q3 100). */
function rich(side, seed, { countScale = 1, missed = 5, collisions = 0, teleports = 0, events = 1300, merges = true } = {}) {
  const cells = [];
  for (const lane of ['L0', 'L1']) for (const interval of [0, 1]) cells.push([lane, interval, Math.round(100 * countScale), 30]);
  const crossings = range(events).map((i) => ({ t_s: i * 0.2, s_m: i, zone: i % 2 === 0 ? 'z1' : 'z2' }));
  const fractions = merges ? range(events).map((i) => ({ fraction: i / 1300, t_s: i * 0.2 })) : [];
  return sr(side, seed, { cells, crossings, merges: fractions, missed, collisions, teleports });
}

// ---------------------------------------------------------------------------------------------------------------------------------

test('the constants are the spec §7.3 table values', () => {
  assert.deepEqual(TOLERANCES, { Q1: 0.05, Q2: 3, Q3: 0.10, Q4: 0.1, Q5: 0.1, Q6: 0.10, Q7: 0 });
  assert.deepEqual(MIN_EVENTS, { Q3: 100, Q4: 1200, Q5: 1200 });
});

test('tQuantile975 is the two-sided 95% Student-t quantile the schedule needs (df 3 = 3.182)', () => {
  assert.equal(tQuantile975(3), 3.182);
  assert.equal(tQuantile975(1), 12.706);
  assert.equal(tQuantile975(30), 2.042);
});

test('WAPE, weighted MAE and KS match hand computations', () => {
  // Q1: S cell A = mean(10, 20) = 15, cell B = mean(30, 10) = 20; J cell A = 12, cell B = 20. WAPE = |12 - 15| / 35.
  const S = [sr('sumo', 1, { cells: [['A', 0, 10, 20], ['B', 0, 30, 25]] }), sr('sumo', 2, { cells: [['A', 0, 20, 20], ['B', 0, 10, 25]] })];
  const J = [sr('junction', 3, { cells: [['A', 0, 12, 21], ['B', 0, 20, 25]] }), sr('junction', 4, { cells: [['A', 0, 12, 21], ['B', 0, 20, 25]] })];
  const d1 = distance('Q1', J, S, { congested: new Set() });
  assert.ok(Math.abs(d1.D - 3 / 35) < 1e-12, `Q1 D = ${d1.D}`);
  // Q2: cell A flow-weight 15, |75.6 - 72| = 3.6; cell B weight 20, difference 0. MAE = 15 * 3.6 / 35.
  const d2 = distance('Q2', J, S, { congested: new Set() });
  assert.ok(Math.abs(d2.D - (15 * 3.6) / 35) < 1e-9, `Q2 D = ${d2.D}`);
  // Q3: S zone means z1 = 5, z2 = 2; J z1 = 4, z2 = 3. WAPE = (1 + 1) / 7.
  const zoned = (side, seeds, perSeed) => seeds.map((seed, k) => sr(side, seed, {
    crossings: Object.entries(perSeed[k]).flatMap(([zone, n]) => range(n).map((i) => ({ zone, s_m: i }))),
  }));
  const S3 = zoned('sumo', [1, 2], [{ z1: 4, z2: 2 }, { z1: 6, z2: 2 }]);
  const J3 = zoned('junction', [3, 4], [{ z1: 4, z2: 3 }, { z1: 4, z2: 3 }]);
  const d3 = distance('Q3', J3, S3, { congested: new Set() });
  assert.ok(Math.abs(d3.D - 2 / 7) < 1e-12, `Q3 D = ${d3.D}`);
  // KS by hand: {1,2,3,4} against {3,4,5,6} has a largest ECDF gap of 0.5; ties are stepped together.
  assert.equal(ksDistance([1, 2, 3, 4], [3, 4, 5, 6]), 0.5);
  assert.equal(ksDistance([1, 1], [1, 2]), 0.5);
  assert.equal(ksDistance([1, 2, 3], [1, 2, 3]), 0);
  // Q4 and Q5 pool the events of the seeds: 1200 events at 0..1199 against the same shifted by 120 stations is 120 / 1200 = 0.1.
  const evJ = [sr('junction', 3, { crossings: range(1200).map((i) => ({ s_m: i })), merges: range(1200).map((i) => ({ fraction: i, t_s: 10 })) })];
  const evS = [sr('sumo', 1, { crossings: range(1200).map((i) => ({ s_m: i + 120 })), merges: range(1200).map((i) => ({ fraction: i + 120, t_s: 10 })) })];
  assert.ok(Math.abs(distance('Q4', evJ, evS, { congested: new Set() }).D - 0.1) < 1e-12);
  assert.ok(Math.abs(distance('Q5', evJ, evS, { congested: new Set() }).D - 0.1) < 1e-12);
});

test('Q2 is in km/h', () => {
  const S = [sr('sumo', 1, { cells: [['A', 0, 10, 20]] })];
  const J = [sr('junction', 2, { cells: [['A', 0, 10, 21]] })];
  const { D } = distance('Q2', J, S, { congested: new Set() });
  assert.ok(Math.abs(D - 3.6) < 1e-9, `D = ${D}`); // 1 m/s = 3.6 km/h, and the tolerance is 3 km/h
});

test('empty or under-minimum quantities are not_judged and the scenario cannot pass', () => {
  const empty = (side, seed) => sr(side, seed, { cells: [['A', 0, 0, null]] });
  assert.equal(distance('Q1', [empty('junction', 2)], [empty('sumo', 1)], { congested: new Set() }).D, null); // ΣS = 0
  assert.equal(distance('Q2', [empty('junction', 2)], [empty('sumo', 1)], { congested: new Set() }).D, null); // Σq_S = 0
  assert.equal(distance('Q3', [empty('junction', 2)], [empty('sumo', 1)], { congested: new Set() }).D, null); // every zone left out
  const few = (side, seed, n) => sr(side, seed, { crossings: range(n).map((i) => ({ s_m: i, zone: 'z' })), merges: range(n).map((i) => ({ fraction: i, t_s: 10 })) });
  assert.equal(distance('Q4', [few('junction', 2, 1199)], [few('sumo', 1, 1200)], { congested: new Set() }).D, null); // below 1,200 on one side
  assert.equal(distance('Q5', [few('junction', 2, 1200)], [few('sumo', 1, 1199)], { congested: new Set() }).D, null);
  assert.notEqual(distance('Q4', [few('junction', 2, 1200)], [few('sumo', 1, 1200)], { congested: new Set() }).D, null);
  const verdict = judgeScenario([empty('junction', 2)], [empty('sumo', 1)], { rng: createRng(1), congested: new Set(), B: 20 });
  const status = Object.fromEntries(verdict.per_quantity.map((r) => [r.q, r.status]));
  for (const q of ['Q1', 'Q2', 'Q3', 'Q4', 'Q5']) assert.equal(status[q], 'not_judged', q);
  assert.equal(verdict.pass, false);
  // Q3 needs 100 events a side at judgement, even when its WAPE can be computed.
  const f3 = (side, seed) => sr(side, seed, { crossings: range(99).map((i) => ({ s_m: i, zone: 'z' })) });
  const v3 = judgeScenario([f3('junction', 2)], [f3('sumo', 1)], { rng: createRng(1), congested: new Set(), B: 20 });
  assert.equal(v3.per_quantity.find((r) => r.q === 'Q3').status, 'not_judged');
});

test('Q6 with m_S = 0 is judged', () => {
  const S = [sr('sumo', 1, { missed: 0 }), sr('sumo', 3, { missed: 0 })];
  const J0 = [sr('junction', 2, { missed: 0 }), sr('junction', 4, { missed: 0 })];
  const J2 = [sr('junction', 2, { missed: 2 }), sr('junction', 4, { missed: 2 })];
  assert.equal(distance('Q6', J0, S, { congested: new Set() }).D, 0);
  assert.ok(Math.abs(distance('Q6', J2, S, { congested: new Set() }).D - 0.2) < 1e-12);
  const row = (J) => judgeScenario(J, S, { rng: createRng(1), congested: new Set(), B: 50 }).per_quantity.find((r) => r.q === 'Q6');
  assert.equal(row(J0).status, 'pass');
  assert.equal(row(J2).status, 'fail');
  assert.equal(row(J2).T, 0.10);
  // m_S above 10 uses m_S itself: |15 - 20| / 20.
  const S20 = [sr('sumo', 1, { missed: 20 })];
  assert.ok(Math.abs(distance('Q6', [sr('junction', 2, { missed: 15 })], S20, { congested: new Set() }).D - 0.25) < 1e-12);
});

test('Q3 leaves out zero-S zones and lists them', () => {
  const mk = (side, seed, counts) => sr(side, seed, { crossings: Object.entries(counts).flatMap(([zone, n]) => range(n).map((i) => ({ zone, s_m: i }))) });
  const S = [mk('sumo', 1, { z1: 5, z2: 2 })];
  const J = [mk('junction', 2, { z1: 4, z2: 3, z3: 7 })];
  const d = distance('Q3', J, S, { congested: new Set() });
  assert.ok(Math.abs(d.D - 2 / 7) < 1e-12);
  assert.deepEqual(d.excluded, [{ zone: 'z3', J_mean: 7 }]);
  const none = distance('Q3', J, [mk('sumo', 1, {})], { congested: new Set() });
  assert.equal(none.D, null);
  assert.deepEqual(none.excluded.map((e) => e.zone), ['z1', 'z2', 'z3']);
});

test('congested intervals come from SUMO alone and stay fixed across replicates', () => {
  // SUMO interval 0 averages 10 m/s = 36 km/h (< 40), interval 1 averages 30 m/s.
  const S = [sr('sumo', 1, { cells: [['A', 0, 50, 10], ['B', 0, 50, 10], ['A', 1, 50, 30], ['B', 1, 50, 30]] }),
    sr('sumo', 3, { cells: [['A', 0, 50, 10], ['B', 0, 50, 10], ['A', 1, 50, 30], ['B', 1, 50, 30]] })];
  assert.deepEqual([...congestedIntervals(S)], [0]);
  assert.equal(congestedIntervals.length, 1, 'no Junction parameter');
  // Flow weighting: a slow lane carrying little flow does not make the interval congested.
  const W = [sr('sumo', 1, { cells: [['A', 0, 5, 5], ['B', 0, 95, 30]] })];
  assert.deepEqual([...congestedIntervals(W)], []);
  // A Junction-only slowdown cannot change the set: the function never sees Junction.
  const slowJ = [sr('junction', 2, { cells: [['A', 0, 50, 1], ['B', 0, 50, 1], ['A', 1, 50, 1], ['B', 1, 50, 1]] })];
  assert.deepEqual([...congestedIntervals(S)], [0]);
  // The bootstrap takes the set as a fixed argument: events in interval 0 differ wildly, so with 0 congested the Q3 bound ignores them.
  const ev = (side, seed, n0) => sr(side, seed, {
    crossings: [...range(n0).map((i) => ({ t_s: 10, s_m: i, zone: 'z1' })), ...range(60).map((i) => ({ t_s: 400, s_m: i, zone: 'z2' }))],
  });
  const Sz = [ev('sumo', 1, 40), ev('sumo', 3, 40)];
  const Jz = [ev('junction', 2, 80), ev('junction', 4, 80)];
  const free = upperBound('Q3', Jz, Sz, { B: 50, rng: createRng(7), congested: new Set() });
  const fixed = upperBound('Q3', Jz, Sz, { B: 50, rng: createRng(7), congested: new Set([0]) });
  assert.equal(free, 0.4); // |80 - 40| / 100
  assert.equal(fixed, 0); // interval 0 is report-only, so the z1 difference does not count
  void slowJ;
});

test('congested intervals make Q3-Q5 report_only', () => {
  const mk = (side, seed, t0) => sr(side, seed, {
    crossings: range(1300).map((i) => ({ t_s: t0, s_m: i, zone: 'z1' })),
    merges: range(1300).map((i) => ({ fraction: i / 1300, t_s: t0 })),
  });
  // Every event is in interval 0, and interval 0 is congested: nothing is left to judge.
  const all = judgeScenario([mk('junction', 2, 10), mk('junction', 4, 10)], [mk('sumo', 1, 10), mk('sumo', 3, 10)], { rng: createRng(1), congested: new Set([0]), B: 20 });
  for (const q of ['Q3', 'Q4', 'Q5']) {
    const r = all.per_quantity.find((x) => x.q === q);
    assert.equal(r.status, 'report_only', q);
    assert.equal(r.excluded_share, 1, q);
  }
  assert.equal(all.pass, false, 'a scenario with nothing judged for Q3-Q5 does not pass');
  // Half the events in interval 0 (congested) and half in interval 1: the quantity is judged on the rest and says what it removed.
  const mix = (side, seed) => sr(side, seed, {
    crossings: range(1300).map((i) => ({ t_s: i < 650 ? 10 : 400, s_m: i, zone: 'z1' })),
    merges: range(1300).map((i) => ({ fraction: i / 1300, t_s: i < 650 ? 10 : 400 })),
  });
  const part = judgeScenario([mix('junction', 2)], [mix('sumo', 1)], { rng: createRng(1), congested: new Set([0]), B: 20 });
  for (const q of ['Q3', 'Q4', 'Q5']) {
    const r = part.per_quantity.find((x) => x.q === q);
    assert.equal(r.excluded_share, 0.5, q);
    assert.notEqual(r.status, 'report_only', q);
  }
  // Q4 is under 1,200 once half is removed, so it is not judged.
  assert.equal(part.per_quantity.find((x) => x.q === 'Q4').status, 'not_judged');
});

test('one Junction collision in one seed fails the scenario', () => {
  const J = [rich('junction', 2), rich('junction', 4, { collisions: 1 })];
  const S = [rich('sumo', 1), rich('sumo', 3)];
  const v = judgeScenario(J, S, { rng: createRng(3), congested: new Set(), B: 20 });
  const q7 = v.per_quantity.find((r) => r.q === 'Q7');
  assert.equal(q7.status, 'fail');
  assert.equal(v.pass, false);
  // The same fixtures without the collision pass every quantity.
  const ok = judgeScenario([rich('junction', 2), rich('junction', 4)], S, { rng: createRng(3), congested: new Set(), B: 20 });
  assert.deepEqual(ok.per_quantity.map((r) => [r.q, r.status]), ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7'].map((q) => [q, 'pass']));
  assert.equal(ok.pass, true);
  // A SUMO collision is not a Junction failure here: the runner voids the run instead.
  const sumoHit = judgeScenario([rich('junction', 2), rich('junction', 4)], [rich('sumo', 1, { collisions: 2 }), rich('sumo', 3)], { rng: createRng(3), congested: new Set(), B: 20 });
  assert.equal(sumoHit.per_quantity.find((r) => r.q === 'Q7').status, 'pass');
  assert.equal(sumoHit.pass, true);
});

test('the A/A gate counts pairs deterministically', () => {
  const good = () => [[rich('sumo', 1), rich('sumo', 3)], [rich('sumo', 5), rich('sumo', 7)]];
  const badQ1 = () => [[rich('sumo', 1, { countScale: 1.5 }), rich('sumo', 3, { countScale: 1.5 })], [rich('sumo', 5), rich('sumo', 7)]];
  const badQ6 = () => [[rich('sumo', 1, { missed: 20 }), rich('sumo', 3, { missed: 20 })], [rich('sumo', 5), rich('sumo', 7)]];
  // Stub: pairs 0..37 pass, pairs 38 and 39 fail on Q1.
  const run38 = (p) => (p < 38 ? good() : badQ1());
  const a = aaGate(run38, { P: 40, required: 38, rng: createRng(1), congested: new Set(), B: 20 });
  assert.equal(a.passed, true);
  assert.equal(a.joint_pass_rate, 38 / 40);
  assert.equal(a.per_quantity_rate.Q1, 38 / 40);
  for (const q of ['Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7']) assert.equal(a.per_quantity_rate[q], 1, q);
  assert.ok(Array.isArray(a.N_q) || typeof a.N_q === 'object');
  // Stub: 37 pass, 2 fail on Q1 and 1 fails on Q6.
  const run37 = (p) => (p < 37 ? good() : p < 39 ? badQ1() : badQ6());
  const b = aaGate(run37, { P: 40, required: 38, rng: createRng(1), congested: new Set(), B: 20 });
  assert.equal(b.passed, false);
  assert.equal(b.joint_pass_rate, 37 / 40);
  assert.equal(b.per_quantity_rate.Q1, 38 / 40);
  assert.equal(b.per_quantity_rate.Q6, 39 / 40);
  assert.equal(b.per_quantity_rate.Q2, 1);
});

test('a 10% Q1 bias fails at K = 20', () => {
  const rng = createRng(1); // test fixture, not a model value
  const cells = ['L0', 'L1', 'L2'].flatMap((l) => [0, 1, 2, 3].map((i) => [l, i]));
  const mkSeeds = (side, scale, base) => range(20).map((k) => sr(side, base + k, {
    cells: cells.map(([l, i]) => [l, i, Math.round(scale * (125 + Math.floor(rng() * 23) - 11)), 30]),
  }));
  const S = mkSeeds('sumo', 1, 1);
  const J10 = mkSeeds('junction', 1.1, 101);
  const J0 = mkSeeds('junction', 1.0, 201);
  const d10 = distance('Q1', J10, S, { congested: new Set() }).D;
  assert.ok(d10 > 0.08 && d10 < 0.12, `D = ${d10}`);
  assert.ok(upperBound('Q1', J10, S, { B: 1000, rng: createRng(1), congested: new Set() }) > TOLERANCES.Q1);
  const u0 = upperBound('Q1', J0, S, { B: 1000, rng: createRng(1), congested: new Set() });
  assert.ok(u0 <= TOLERANCES.Q1, `unbiased U = ${u0}`);
});

test('the bootstrap is deterministic for a seed and its seed does not leak into results', () => {
  const S = range(6).map((k) => sr('sumo', 1 + k, { cells: [['A', 0, 100 + k, 30], ['B', 0, 90 - k, 30]] }));
  const J = range(6).map((k) => sr('junction', 11 + k, { cells: [['A', 0, 104 + k, 30], ['B', 0, 91 - k, 30]] }));
  const a = upperBound('Q1', J, S, { B: 200, rng: createRng(5), congested: new Set() });
  const b = upperBound('Q1', J, S, { B: 200, rng: createRng(5), congested: new Set() });
  assert.equal(a, b);
  const r = createRng(9);
  const draws = range(1000).map(() => r());
  assert.ok(draws.every((x) => x >= 0 && x < 1));
  assert.ok(Math.abs(mean(draws) - 0.5) < 0.05);
});

test('seed blocks never overlap', () => {
  const seen = new Set();
  for (let block = 0; block < 162; block += 1) for (let i = 0; i < 500; i += 1) seen.add(seedFor(block, i));
  assert.equal(seen.size, 162 * 500);
  assert.equal(seedFor(0, 0), 1);
  assert.equal(seedFor(1, 3), 1 + 3 * 162 + 1);
  assert.throws(() => seedFor(162, 0), /block/);
  assert.throws(() => seedFor(-1, 0), /block/);
  assert.throws(() => seedFor(0, 14_000_000), /2147483647|2\^31/); // 1 + 14e6 * 162 is above 2^31 - 1
  assert.ok(seedFor(161, 13_256_070) <= 2 ** 31 - 1);
});

test('seed schedule from 4 seeds', () => {
  const t = tQuantile975(3);
  // One Q1 cell: counts 100, 110, 90, 100 (mean 100, sd sqrt(200/3)); one speed cell 20, 22, 18, 20 m/s with the same flow weights.
  const counts = [100, 110, 90, 100];
  const speeds = [20, 22, 18, 20];
  const seeds = counts.map((c, k) => sr('sumo', 1 + k, { cells: [['A', 0, c, speeds[k]]], crossings: [] }));
  const sd = (xs) => { const m = mean(xs); return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1)); };
  const n1 = (t * (sd(counts) / 100) / 0.05) ** 2;
  const n2 = (t * (sd(speeds) * 3.6) / 3) ** 2; // one cell, so s_bar is that cell's sd in km/h
  const s = seedSchedule(seeds, { congested: new Set() });
  assert.ok(Math.abs(s.per_quantity.Q1 - n1) < 1e-9);
  assert.ok(Math.abs(s.per_quantity.Q2 - n2) < 1e-9);
  assert.equal(s.per_quantity.Q3, 0);
  const nMin = Math.max(n1, n2);
  assert.ok(Math.abs(s.N_min - nMin) < 1e-9);
  assert.equal(s.K_start, Math.max(4, Math.ceil(nMin)));
  assert.equal(s.K_max, Math.max(s.K_start, Math.ceil(2 * nMin)));
  // The schedule climbs by 1.5 and ends exactly at K_max.
  let K = s.K_start;
  const path = [K];
  while (K < s.K_max) { K = s.next(K); path.push(K); assert.ok(path.length < 50); }
  assert.equal(path.at(-1), s.K_max);
  assert.equal(s.next(s.K_max), s.K_max);
  assert.equal(s.next(4), Math.min(6, s.K_max));

  // N_min < 2: K_max equals K_start = 4.
  const calm = [100, 101, 100, 101].map((c, k) => sr('sumo', 1 + k, { cells: [['A', 0, c, 20]] }));
  const c = seedSchedule(calm, { congested: new Set() });
  assert.ok(c.N_min < 2);
  assert.equal(c.K_start, 4);
  assert.equal(c.K_max, 4);
  assert.equal(c.next(4), 4);

  // Q3 from zoned crossings: z1 counts 10, 14, 6, 10 and z2 counts 4, 4, 4, 4: cv = (sd1 + 0) / (10 + 4).
  const z = [[10, 4], [14, 4], [6, 4], [10, 4]].map(([a, b], k) => sr('sumo', 1 + k, {
    cells: [['A', 0, 100, 20]],
    crossings: [...range(a).map((i) => ({ zone: 'z1', s_m: i })), ...range(b).map((i) => ({ zone: 'z2', s_m: i }))],
  }));
  const zs = seedSchedule(z, { congested: new Set() });
  assert.ok(Math.abs(zs.per_quantity.Q3 - (t * (sd([10, 14, 6, 10]) / 14) / 0.10) ** 2) < 1e-9);

  // A zero-mean cell is listed and never gives NaN.
  const zero = counts.map((cnt, k) => sr('sumo', 1 + k, { cells: [['A', 0, cnt, 20], ['DEAD', 0, 0, null]] }));
  const zr = seedSchedule(zero, { congested: new Set() });
  assert.ok(zr.zero_items.some((i) => i.item.includes('DEAD')));
  for (const v of [zr.N_min, zr.K_start, zr.K_max, ...Object.values(zr.per_quantity)]) assert.ok(Number.isFinite(v), String(v));
  assert.throws(() => seedSchedule(seeds.slice(0, 3), { congested: new Set() }), /exactly 4/);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Fix round 1 (review I-1..I-6, M-1..M-10, rulings F0-T10c..f).

const naiveSd = (xs) => { const m = mean(xs); return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1)); };

test('the bootstrap draws seeds on both sides and returns the nearest-rank p95 (scripted rng)', () => {
  const J = [0, 10, 40].map((m, k) => sr('junction', k + 1, { missed: m }));
  const S = [10, 20].map((m, k) => sr('sumo', 11 + k, { missed: m }));
  const B = 20;
  const script = range(B * 5).map((i) => ((i * 37 + 11) % 100) / 100); // test fixture, not a model value
  let at = 0;
  const rng = () => script[at++];
  const U = upperBound('Q6', J, S, { B, rng, congested: new Set() });
  // An independent computation: each replicate draws 3 J seeds, then 2 S seeds.
  const ds = [];
  for (let b = 0; b < B; b += 1) {
    const jd = range(3).map((k) => Math.floor(script[b * 5 + k] * 3));
    const sd = range(2).map((k) => Math.floor(script[b * 5 + 3 + k] * 2));
    const mJ = mean(jd.map((i) => J[i].missed_exits));
    const mS = mean(sd.map((i) => S[i].missed_exits));
    ds.push(Math.abs(mJ - mS) / Math.max(mS, 10));
  }
  ds.sort((a, b) => a - b);
  const D = distance('Q6', J, S, { congested: new Set() }).D;
  assert.equal(at, B * 5, 'one draw per seed per side per replicate');
  assert.equal(U, ds[18]); // the 19th of 20: ceil(0.95 * 20) = 19
  assert.ok(ds[18] > ds[9] && ds[18] < ds[19], 'the fixture separates p95 from p50 and from the maximum');
  assert.ok(U > D, 'U is above D: the resampling is real');
  assert.ok(new Set(ds).size > 3);
});

test('Q4 pools the events of the resampled seeds: no event-level resampling (R2-M1)', () => {
  const at = (from, n) => range(n).map((i) => ({ s_m: from + i }));
  const J = [sr('junction', 1, { crossings: at(0, 1300) })];
  const S = [sr('sumo', 11, { crossings: at(0, 1300) }), sr('sumo', 12, { crossings: at(5000, 1300) })];
  const script = [0, 0, 0]; // J draws seed 0; S draws seed 0 twice
  let k = 0;
  const U = upperBound('Q4', J, S, { B: 1, rng: () => script[k++], congested: new Set() });
  assert.equal(k, 3);
  const A = at(0, 1300).map((e) => e.s_m);
  assert.equal(U, ksDistance(A, [...A, ...A])); // 0: the pooled sample is seed A twice
  assert.equal(U, 0);
  assert.ok(distance('Q4', J, S, { congested: new Set() }).D > 0.4, 'the data D is far from the replicate');
});

test('ksDistance uses each sample\'s own size and the Q4 minimum judges unequal sides', () => {
  assert.equal(ksDistance([1, 2], [1, 2, 3, 4]), 0.5);
  assert.equal(ksDistance([1, 2, 3, 4], [1, 2]), 0.5);
  const J = [sr('junction', 1, { crossings: range(1200).map((i) => ({ s_m: i })) })];
  const S = [sr('sumo', 2, { crossings: range(1500).map((i) => ({ s_m: i })) })];
  assert.ok(Math.abs(distance('Q4', J, S, { congested: new Set() }).D - 0.2) < 1e-12); // F_J(1199) = 1, F_S(1199) = 0.8
  assert.ok(Math.abs(distance('Q4', S, J, { congested: new Set() }).D - 0.2) < 1e-12);
});

test('non-finite events throw instead of hanging, naming the quantity', () => {
  assert.throws(() => ksDistance([1, 2, NaN], [1, 2, 3]), /finite/);
  assert.throws(() => ksDistance([1, 2, undefined], [1, 2, 3]), /finite/);
  const ok = sr('sumo', 1, { crossings: [{ s_m: 1 }] });
  const bad = sr('junction', 2, { crossings: [{ s_m: undefined }] });
  assert.throws(() => distance('Q4', [bad], [ok], { congested: new Set() }), /Q4/);
  const badMerge = sr('junction', 2, { merges: [{ frac: 0.5, t_s: 1 }] });
  assert.throws(() => distance('Q5', [badMerge], [sr('sumo', 1)], { congested: new Set() }), /Q5/);
  assert.throws(() => distance('Q5', [sr('junction', 2, { merges: [0.5] })], [sr('sumo', 1)], { congested: new Set() }), /Q5.*\{ fraction, t_s \}/);
  const noTime = sr('junction', 2, { crossings: [{ s_m: 1, t_s: undefined }] });
  noTime.crossings[0].t_s = undefined;
  assert.throws(() => distance('Q4', [noTime], [ok], { congested: new Set() }), /t_s/);
});

test('Q3 and Q2 leave out zones and cells fixed on the data, inside every replicate (F0-T10c)', () => {
  // S: z1 70 a seed; z2 30 in seed 0 only (mean 5). J: z1 70 and z2 30 in every seed. Replicate with m draws of seed 0:
  // D(m) = |30 - 5m| / (70 + 5m); with the zone set fixed, D(0) = 3/7 and P(m = 0) = (5/6)^6 = 0.33 > 5%, so U = 3/7.
  // Dropping z2 from a replicate where S's z2 mean is 0 would give D = 0 there and U = D(1) = 1/3.
  const mk = (side, seed, z1, z2) => sr(side, seed, { crossings: [...range(z1).map((i) => ({ zone: 'z1', s_m: i })), ...range(z2).map((i) => ({ zone: 'z2', s_m: i }))] });
  const S = range(6).map((k) => mk('sumo', 1 + k, 70, k === 0 ? 30 : 0));
  const J = range(6).map((k) => mk('junction', 11 + k, 70, 30));
  const U = upperBound('Q3', J, S, { B: 1000, rng: createRng(1), congested: new Set() });
  assert.ok(Math.abs(U - 3 / 7) < 1e-12, `U = ${U}`);
  assert.ok(Math.abs(distance('Q3', J, S, { congested: new Set() }).D - 25 / 75) < 1e-12);
  // Q2: cell B has a Junction speed in seed 0 only, so a replicate drawing seed 1 twice has none and takes the all-seed mean (108 km/h).
  const Sq = [sr('sumo', 1, { cells: [['A', 0, 50, 20], ['B', 0, 50, 20]] }), sr('sumo', 2, { cells: [['A', 0, 50, 20], ['B', 0, 50, 20]] })];
  const Jq = [sr('junction', 3, { cells: [['A', 0, 50, 20], ['B', 0, 50, 30]] }), sr('junction', 4, { cells: [['A', 0, 50, 20], ['B', 0, 0, null]] })];
  assert.ok(Math.abs(distance('Q2', Jq, Sq, { congested: new Set() }).D - 18) < 1e-9);
  assert.ok(Math.abs(upperBound('Q2', Jq, Sq, { B: 200, rng: createRng(2), congested: new Set() }) - 18) < 1e-9);
});

test('Q7 in the A/A gate counts collisions and teleports on both arms (F0-T10d)', () => {
  const pair = (opts) => () => [[rich('sumo', 1), rich('sumo', 3)], [rich('sumo', 5, opts), rich('sumo', 7)]];
  const clean = aaGate(pair({}), { P: 5, required: 5, rng: createRng(1), congested: new Set(), B: 10 });
  assert.equal(clean.passed, true);
  const second = aaGate(pair({ collisions: 3 }), { P: 5, required: 5, rng: createRng(1), congested: new Set(), B: 10 });
  assert.equal(second.passed, false);
  assert.equal(second.per_quantity_rate.Q7, 0);
  const tele = aaGate(pair({ teleports: 1 }), { P: 5, required: 5, rng: createRng(1), congested: new Set(), B: 10 });
  assert.equal(tele.passed, false);
  // judgeScenario keeps its meaning: only the first argument is the Junction side.
  const v = judgeScenario([rich('junction', 2)], [rich('sumo', 1, { collisions: 3 })], { rng: createRng(1), congested: new Set(), B: 10 });
  assert.equal(v.per_quantity.find((r) => r.q === 'Q7').status, 'pass');
  // Q7 counts teleports in the Junction arm.
  const t = judgeScenario([rich('junction', 2, { teleports: 1 })], [rich('sumo', 1)], { rng: createRng(1), congested: new Set(), B: 10 });
  assert.equal(t.per_quantity.find((r) => r.q === 'Q7').status, 'fail');
});

test('R16 congestion is flow-weighted and strictly below 40 km/h', () => {
  const seeds = (rows) => [sr('sumo', 1, { cells: rows }), sr('sumo', 2, { cells: rows })];
  // Interval 0: 50 veh at 18 km/h and 50 veh at 54 km/h average 36: congested. Interval 1: 10 veh at 18 and 90 at 54 average 50.4 (the
  // unweighted mean is still 36): not congested.
  const weighted = seeds([['A', 0, 50, 5], ['B', 0, 50, 15], ['A', 1, 10, 5], ['B', 1, 90, 15]]);
  assert.deepEqual([...congestedIntervals(weighted)], [0]);
  // Exactly 40 km/h (100/9 m/s) is not congested, just below is.
  assert.deepEqual([...congestedIntervals(seeds([['A', 0, 50, 100 / 9]]))], []);
  assert.deepEqual([...congestedIntervals(seeds([['A', 0, 50, 11.1]]))], [0]);
  // Seed-averaged: speeds 5 m/s and 15 m/s over two seeds in one cell average 10 m/s = 36 km/h.
  assert.deepEqual([...congestedIntervals([sr('sumo', 1, { cells: [['A', 0, 50, 5]] }), sr('sumo', 2, { cells: [['A', 0, 50, 15]] })])], [0]);
});

test('R15 schedule: multi-cell weighted s_bar and sum(s) / sum(mean) match hand values', () => {
  const X = { counts: [100, 110, 90, 100], speeds: [20, 22, 18, 20] }; // m/s
  const Y = { counts: [10, 20, 5, 10], speeds: [30, 36, 24, 30] };
  const seeds = range(4).map((k) => sr('sumo', 1 + k, { cells: [['X', 0, X.counts[k], X.speeds[k]], ['Y', 0, Y.counts[k], Y.speeds[k]]] }));
  const s = seedSchedule(seeds, { congested: new Set() });
  const mX = mean(X.counts);
  const mY = mean(Y.counts);
  const cv = (naiveSd(X.counts) + naiveSd(Y.counts)) / (mX + mY);
  const sBar = (mX * naiveSd(X.speeds) * 3.6 + mY * naiveSd(Y.speeds) * 3.6) / (mX + mY);
  assert.ok(Math.abs(s.detail.cv_Q1 - cv) < 1e-12, `cv ${s.detail.cv_Q1} vs ${cv}`);
  assert.ok(Math.abs(s.detail.s_bar_Q2_kmh - sBar) < 1e-9);
  const meanOfCvs = (naiveSd(X.counts) / mX + naiveSd(Y.counts) / mY) / 2;
  const unweighted = (naiveSd(X.speeds) + naiveSd(Y.speeds)) * 3.6 / 2;
  assert.ok(Math.abs(cv - meanOfCvs) > 0.1 && Math.abs(sBar - unweighted) > 3, 'the fixture separates the weighted forms from the unweighted ones');
  const t = tQuantile975(3);
  assert.ok(Math.abs(s.per_quantity.Q1 - (t * cv / 0.05) ** 2) < 1e-9);
  assert.ok(Math.abs(s.per_quantity.Q2 - (t * sBar / 3) ** 2) < 1e-9);
});

test('seed schedule rounding: ceil for K_start and K_max, ceil for 1.5 K', () => {
  const counts = [100, 110, 90, 100]; // N_min,Q1 = 27.003: ceil 28, round 27
  const seeds = counts.map((c, k) => sr('sumo', 1 + k, { cells: [['A', 0, c, 20]] }));
  const s = seedSchedule(seeds, { congested: new Set() });
  assert.ok(Math.abs(s.N_min - 27.003) < 0.01);
  assert.equal(s.K_start, 28);
  assert.equal(s.K_max, 55);
  assert.equal(s.next(5), 8); // ceil(7.5), not floor
  assert.equal(s.next(28), 42);
  assert.equal(s.next(40), 55);
});

test('seed schedule: zone_ids lists an event-free zone, and congested intervals are removed from Q3', () => {
  const mk = (k, a, t_s) => sr('sumo', 1 + k, { cells: [['A', 0, 100, 20]], crossings: [...range(a).map((i) => ({ zone: 'z1', s_m: i, t_s })), ...range(4).map((i) => ({ zone: 'z2', s_m: i, t_s: 400 }))] });
  const seeds = [10, 14, 6, 10].map((a, k) => mk(k, a, 10));
  const withDead = seedSchedule(seeds, { congested: new Set(), zone_ids: ['z1', 'z2', 'zdead'] });
  assert.ok(withDead.zero_items.some((i) => i.q === 'Q3' && i.item === 'zdead'));
  assert.ok(Number.isFinite(withDead.per_quantity.Q3));
  // With interval 0 congested the z1 events (all at t = 10 s) are gone, and z2 never varies: Q3 has nothing left to vary.
  const cong = seedSchedule(seeds, { congested: new Set([0]) });
  assert.equal(cong.per_quantity.Q3, 0);
  assert.ok(seedSchedule(seeds, { congested: new Set() }).per_quantity.Q3 > 0);
  assert.throws(() => seedSchedule(seeds), /congested is required/);
});

test('congested is required and the interval comes from period_s', () => {
  const S = [rich('sumo', 1)];
  const J = [rich('junction', 2)];
  assert.throws(() => distance('Q1', J, S), /congested is required/);
  assert.throws(() => distance('Q1', J, S, {}), /congested is required/);
  assert.throws(() => upperBound('Q1', J, S, { B: 2, rng: createRng(1) }), /congested is required/);
  assert.throws(() => judgeScenario(J, S, { rng: createRng(1) }), /congested is required/);
  assert.throws(() => aaGate(() => [J, S], { P: 1, required: 1, rng: createRng(1) }), /congested is required/);
  // A crossing at t = 400 s is interval 1 with 300 s intervals and interval 0 with 600 s ones.
  const mk = (side, seed, period_s) => sr(side, seed, { period_s, crossings: range(150).map((i) => ({ t_s: 400, s_m: i, zone: 'z' })) });
  assert.equal(distance('Q3', [mk('junction', 2)], [mk('sumo', 1)], { congested: new Set([0]) }).excluded_share, 0);
  assert.equal(distance('Q3', [mk('junction', 2, 600)], [mk('sumo', 1, 600)], { congested: new Set([0]) }).excluded_share, 1);
  assert.throws(() => distance('Q3', [mk('junction', 2, 600)], [mk('sumo', 1)], { congested: new Set() }), /period_s/);
});

test('createRng pins its stream and rejects seeds it would alias', () => {
  const r = createRng(1);
  assert.deepEqual([r(), r(), r()], [0.6270739405881613, 0.002735721180215478, 0.5274470399599522]); // mulberry32 reference stream
  for (const bad of [-1, 2 ** 32, 1.5, NaN, '1']) assert.throws(() => createRng(bad), /seed/);
  assert.doesNotThrow(() => createRng(2 ** 32 - 1));
});

test('not_applicable quantities are declared by the runner, do not block pass and are listed (F0-T10f)', () => {
  const J = [rich('junction', 2, { merges: false }), rich('junction', 4, { merges: false })];
  const S = [rich('sumo', 1, { merges: false }), rich('sumo', 3, { merges: false })];
  const opts = { rng: createRng(1), congested: new Set(), B: 20 };
  // Never inferred from zero events: with no declaration Q5 is not_judged and blocks the pass.
  const open = judgeScenario(J, S, opts);
  assert.equal(open.per_quantity.find((r) => r.q === 'Q5').status, 'not_judged');
  assert.equal(open.pass, false);
  const declared = judgeScenario(J, S, { ...opts, applicable: new Set(['Q1', 'Q2', 'Q3', 'Q4', 'Q6', 'Q7']) });
  assert.equal(declared.per_quantity.find((r) => r.q === 'Q5').status, 'not_applicable');
  assert.deepEqual(declared.not_applicable, ['Q5']);
  assert.equal(declared.pass, true);
  // A real failure in an applicable quantity still blocks it.
  const hit = judgeScenario([rich('junction', 2, { merges: false, collisions: 1 })], S, { ...opts, applicable: new Set(['Q1', 'Q2', 'Q3', 'Q4', 'Q6', 'Q7']) });
  assert.equal(hit.pass, false);
  assert.throws(() => judgeScenario(J, S, { ...opts, applicable: new Set(['Q1']) }), /Q7/);
  assert.throws(() => judgeScenario(J, S, { ...opts, applicable: new Set(['Q9', 'Q7']) }), /applicable/);
  const gate = aaGate(() => [J, S], { P: 3, required: 3, rng: createRng(1), congested: new Set(), B: 10, applicable: new Set(['Q1', 'Q2', 'Q3', 'Q4', 'Q6', 'Q7']) });
  assert.equal(gate.passed, true);
  assert.equal(gate.per_quantity_rate.Q5, null);
  assert.deepEqual(gate.not_applicable, ['Q5']);
});

test('Q3 minimum needs 100 events on each side; the A/A gate separates not_judged from pass; N_q is the p95 of U', () => {
  const few = (side, seed, n) => sr(side, seed, { crossings: range(n).map((i) => ({ s_m: i, zone: 'z' })) });
  const opts = { rng: createRng(1), congested: new Set(), B: 10 };
  const q3 = (nJ, nS) => judgeScenario([few('junction', 2, nJ)], [few('sumo', 1, nS)], opts).per_quantity.find((r) => r.q === 'Q3').status;
  assert.equal(q3(150, 99), 'not_judged');
  assert.equal(q3(99, 150), 'not_judged');
  assert.equal(q3(100, 100), 'pass');
  // Pairs with 500 events have Q4 and Q5 under 1,200: not_judged, so neither the joint nor the Q4/Q5 rates count them.
  const g = aaGate((p) => (p === 0 ? [[rich('sumo', 1, { events: 500 })], [rich('sumo', 2, { events: 500 })]] : [[rich('sumo', 1)], [rich('sumo', 2)]]),
    { P: 4, required: 3, rng: createRng(1), congested: new Set(), B: 10 });
  assert.equal(g.joint_pass_rate, 3 / 4);
  assert.equal(g.per_quantity_rate.Q3, 1);
  assert.equal(g.per_quantity_rate.Q4, 3 / 4);
  assert.equal(g.per_quantity_rate.Q5, 3 / 4);
  // N_q: 5 of 40 pairs have a 50% Q1 bias (U = D = 0.5 for identical seeds), so the 38th smallest U is 0.5; Q6 never fails, so 0.
  const bias = (p) => [[rich('sumo', 1, { countScale: p < 5 ? 1.5 : 1 }), rich('sumo', 3, { countScale: p < 5 ? 1.5 : 1 })], [rich('sumo', 5), rich('sumo', 7)]];
  const n = aaGate(bias, { P: 40, required: 38, rng: createRng(1), congested: new Set(), B: 10 });
  assert.equal(n.N_q.Q1, 0.5);
  assert.equal(n.N_q.Q6, 0);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Fix round 2 (re-review R-I1, R-M2, R-M3; ruling F0-T10g).

test('only Q3-Q5 may be declared not applicable, and only when neither side has events for them (F0-T10g)', () => {
  const opts = { rng: createRng(1), congested: new Set(), B: 10 };
  const J = [rich('junction', 2)];
  const S = [rich('sumo', 1)];
  const without = (...qs) => new Set(['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7'].filter((q) => !qs.includes(q)));
  assert.throws(() => judgeScenario(J, S, { ...opts, applicable: new Set(['Q7']) }), /Q[1-6] always applies|always applies/);
  for (const q of ['Q1', 'Q2', 'Q6', 'Q7']) assert.throws(() => judgeScenario(J, S, { ...opts, applicable: without(q) }), new RegExp(`${q}.*always applies`), q);
  // Q5 declared not applicable while merges exist: the message names the quantity and the counts.
  assert.throws(() => judgeScenario(J, S, { ...opts, applicable: without('Q5') }), /Q5.*1300.*1300/);
  // The same for a side that has events only in the SUMO arm, and for Q3 and Q4.
  const noMergeJ = [rich('junction', 2, { merges: false })];
  assert.throws(() => judgeScenario(noMergeJ, S, { ...opts, applicable: without('Q5') }), /Q5.*0.*1300/);
  assert.throws(() => judgeScenario(J, S, { ...opts, applicable: without('Q4') }), /Q4/);
  assert.throws(() => judgeScenario(J, S, { ...opts, applicable: without('Q3') }), /Q3/);
  assert.throws(() => aaGate(() => [J, S], { P: 1, required: 1, rng: createRng(1), congested: new Set(), B: 10, applicable: without('Q5') }), /Q5/);
  // A legitimate declaration (no entrance, so no merge events on either side) still works.
  const none = judgeScenario([rich('junction', 2, { merges: false })], [rich('sumo', 1, { merges: false })], { ...opts, applicable: without('Q5') });
  assert.deepEqual(none.not_applicable, ['Q5']);
  assert.equal(none.pass, true);
  // Events inside congested intervals still count as events: the template has them, so the quantity applies.
  assert.throws(() => judgeScenario(J, S, { ...opts, congested: new Set([0]), applicable: without('Q5') }), /Q5/);
});

test('a replicate whose S denominator is zero is Infinity, not skipped (Q1, Q3)', () => {
  // S = [10 events, 0 events] and J = [10, 10] in one zone/cell: a quarter of the replicates draw S seed 1 twice, so S-bar = 0 and D = Infinity.
  const Sz = [sr('sumo', 1, { crossings: range(10).map((i) => ({ zone: 'z', s_m: i })) }), sr('sumo', 2)];
  const Jz = [sr('junction', 3, { crossings: range(10).map((i) => ({ zone: 'z', s_m: i })) }), sr('junction', 4, { crossings: range(10).map((i) => ({ zone: 'z', s_m: i })) })];
  assert.equal(upperBound('Q3', Jz, Sz, { B: 1000, rng: createRng(1), congested: new Set() }), Infinity);
  const Sc = [sr('sumo', 1, { cells: [['A', 0, 10, 20]] }), sr('sumo', 2, { cells: [['A', 0, 0, null]] })];
  const Jc = [sr('junction', 3, { cells: [['A', 0, 10, 20]] }), sr('junction', 4, { cells: [['A', 0, 10, 20]] })];
  assert.equal(upperBound('Q1', Jc, Sc, { B: 1000, rng: createRng(1), congested: new Set() }), Infinity);
});

test('a Q2 cell with no speed among the drawn Junction seeds takes its all-seed mean (the fill decides the p95)', () => {
  // S: A and B at 72 km/h, 50 veh. J seed 0: A 72, B 72; J seed 1: A 144 km/h, B has no vehicles. Replicates (J draws):
  // (0,0) D = 0; (0,1) and (1,0) D = 18; (1,1): A diff 72 and B takes the all-seed mean 72 (diff 0), D = 36 (a quarter of replicates).
  // Skipping B there would give D = 72.
  const Sq = [sr('sumo', 1, { cells: [['A', 0, 50, 20], ['B', 0, 50, 20]] }), sr('sumo', 2, { cells: [['A', 0, 50, 20], ['B', 0, 50, 20]] })];
  const Jq = [sr('junction', 3, { cells: [['A', 0, 50, 20], ['B', 0, 50, 20]] }), sr('junction', 4, { cells: [['A', 0, 50, 40], ['B', 0, 0, null]] })];
  const U = upperBound('Q2', Jq, Sq, { B: 1000, rng: createRng(1), congested: new Set() });
  assert.ok(Math.abs(U - 36) < 1e-9, `U = ${U}`);
});

test('an empty Q4/Q5 replicate pool is Infinity against a non-empty pool, not skipped', () => {
  const at = (n) => range(n).map((i) => ({ s_m: i }));
  const J = [sr('junction', 1, { crossings: at(1300), merges: range(1300).map((i) => ({ fraction: i, t_s: 10 })) })];
  const S = [sr('sumo', 11, { crossings: at(1300), merges: range(1300).map((i) => ({ fraction: i, t_s: 10 })) }), sr('sumo', 12), sr('sumo', 13)];
  // The data has 1,300 S events, but (2/3)^3 = 30% of the replicates draw only the two empty seeds.
  for (const q of ['Q4', 'Q5']) assert.equal(upperBound(q, J, S, { B: 1000, rng: createRng(1), congested: new Set() }), Infinity, q);
  // With every S seed holding events the bound stays finite.
  const full = [sr('sumo', 11, { crossings: at(1300) }), sr('sumo', 12, { crossings: at(1300) })];
  assert.ok(Number.isFinite(upperBound('Q4', J, full, { B: 100, rng: createRng(1), congested: new Set() })));
});

test('a crossing flagged freed counts for Q3 but not for Q4 (F0-T11e amended)', () => {
  // S: 1300 zoned crossings at s = 0..1299. J: the same 1300 plus 200 zoned crossings at s = 5000 flagged freed: true (inside a
  // netconvert-freed piece, F0-T8f). Q3 counts all 1500 J crossings; Q4 skips the 200 flagged ones (KS 0 instead of 200/1500).
  const base = range(1300).map((i) => ({ s_m: i, zone: 'z1' }));
  const J = [sr('junction', 1, { crossings: [...base, ...range(200).map(() => ({ s_m: 5000, zone: 'z1' }))] })];
  J[0].crossings.slice(1300).forEach((c) => { c.freed = true; });
  const S = [sr('sumo', 2, { crossings: base })];
  const q3 = distance('Q3', J, S, { congested: new Set() });
  assert.equal(q3.n_J, 1500);
  assert.ok(Math.abs(q3.D - 200 / 1300) < 1e-12, String(q3.D));
  const q4 = distance('Q4', J, S, { congested: new Set() });
  assert.equal(q4.n_J, 1300, 'Q4 leaves the flagged crossings out');
  assert.equal(q4.n_S, 1300);
  assert.equal(q4.D, 0);
});
