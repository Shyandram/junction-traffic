// Task 11 (G12 F0): the SUMO-equivalence runner. It measures only and tunes nothing. Every number in this file is a test fixture,
// not a model value, unless a comment cites a source. The smoke template and demand are the committed fixtures in
// research/g12-equivalence/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { buildFreewayTemplate } from './freeway-template.mjs';
import { seedFor, seedSchedule } from './freeway-equivalence-stats.mjs';
import { exportSumoPlain } from './freeway-sumo-export.mjs';
import { endLaneIds, failures } from './freeway-measures.mjs';
import {
  NON_FINITE_NOTE, R4_MESSAGE, SPEED_FACTOR_LABEL, createJunctionAudit, deadEndLcPairs, encodeJson, demandRealisation, drawSpeedFactor, freedPieces,
  defaultSeedRunners, junctionArrivals, junctionMeasureTrips, junctionOnlyFreedPieces, main, measureSamples, runEquivalence, runJunctionSeed, runSumoSeed,
  sumoInFlight, sumoInsertion, sumoTripRows, validateEquivalence
} from './freeway-equivalence.mjs';

const SMOKE_TEMPLATE = JSON.parse(readFileSync(new URL('./g12-equivalence/smoke-template.json', import.meta.url), 'utf8'));
const SMOKE_DEMAND = JSON.parse(readFileSync(new URL('./g12-equivalence/smoke-demand.json', import.meta.url), 'utf8'));
const { _comment: _d, ...SPEC } = SMOKE_DEMAND;
const SMOKE = buildFreewayTemplate(SMOKE_TEMPLATE.params, SMOKE_TEMPLATE.rules, { equivalence: true });
const UNIFORM = SPEC.speed_limit_mps;

const base = join(process.cwd(), '.verification', 'g12-f0');
async function scratch(tag) {
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, `equivalence-${tag}-`));
}

test('the smoke inputs are labelled test fixtures and the smoke template is buildable (A-1)', () => {
  assert.match(SMOKE_TEMPLATE._comment, /test fixture, not a model value/);
  assert.match(SMOKE_DEMAND._comment, /test fixture, not a model value/);
  assert.equal(SMOKE.check.buildable, true, JSON.stringify(SMOKE.check.unbuildable_reasons));
  assert.equal(SMOKE.rules.acceleration_lane, 'dead-end');
  assert.equal(SMOKE.lowering.entrances.length, 1);
  assert.equal(SMOKE.lowering.exits.length, 1);
  assert.equal(SPEC.duration_s, 60);
  assert.ok(SPEC.flows.every((f) => Object.keys(f.composition).join() === 'car'));
});

test('the demand realisation is deterministic per (side, seed) and disjoint across sides', () => {
  const a = demandRealisation(SPEC, 'junction', 7);
  const b = demandRealisation(SPEC, 'junction', 7);
  assert.deepEqual(a, b);
  assert.ok(a.length > 5, String(a.length));
  const s = demandRealisation(SPEC, 'sumo', 7);
  const other = demandRealisation(SPEC, 'junction', 8);
  assert.notDeepEqual(a.map((t) => t.depart_s), s.map((t) => t.depart_s));
  assert.notDeepEqual(a.map((t) => t.depart_s), other.map((t) => t.depart_s));
  // The key is [side, seed, flow index, k] (Poisson arrivals, exponential gaps): recompute the first gap of flow 0 by hand.
  const u = (key) => {
    const h = createHash('sha256').update(JSON.stringify(key)).digest();
    const v = Number(h.readBigUInt64BE(0) >> 11n) / 2 ** 53;
    return v === 0 ? 2 ** -53 : v;
  };
  const rate = SPEC.flows[0].veh_per_h / 3600;
  const first = a.filter((t) => t.flow_index === 0).sort((p, q) => p.k - q.k)[0];
  assert.equal(first.k, 0);
  assert.ok(Math.abs(first.depart_s - (-Math.log(u(['junction', 7, 0, 0])) / rate)) < 1e-9);
  assert.equal(first.tick, Math.floor(first.depart_s / 0.1) + 1);
  for (const t of [...a, ...s]) {
    assert.ok(t.depart_s >= 0 && t.depart_s < SPEC.duration_s);
    assert.equal(Object.hasOwn(t, 'missed_exit_end_lane_id'), false); // R31
  }
  // Ids are unique within a realisation.
  assert.equal(new Set(a.map((t) => t.id)).size, a.length);
  assert.throws(() => demandRealisation(SPEC, 'both', 1), /side/);
  assert.throws(() => demandRealisation({ ...SPEC, flows: [{ ...SPEC.flows[0], missed_exit_end_lane_id: 'through-0' }] }, 'sumo', 1), /R31/);
});

test('speed factors follow the per-class normc(1, dev_class, 0.2, 2) and its bounds, and are labelled', () => {
  // R10: dev_class is the vClass speedDev default (Vehicle_Type_Parameter_Defaults.md: passenger 0.1, truck 0.05).
  const spec = { duration_s: 3600, speed_limit_mps: UNIFORM, flows: [{ entry_lane_id: 'through-0', exit_lane_id: 'through-0', veh_per_h: 3000, composition: { car: 0.5, heavy_vehicle: 0.5 } }] };
  const trips = demandRealisation(spec, 'sumo', 3);
  const of = (cls) => trips.filter((t) => t.type === cls).map((t) => t.speed_factor);
  const sd = (xs) => { const m = xs.reduce((p, q) => p + q, 0) / xs.length; return Math.sqrt(xs.reduce((p, q) => p + (q - m) ** 2, 0) / (xs.length - 1)); };
  const car = of('car');
  const heavy = of('heavy_vehicle');
  assert.ok(car.length > 1000 && heavy.length > 1000);
  assert.ok(Math.abs(sd(car) - 0.1) < 0.01, String(sd(car)));
  assert.ok(Math.abs(sd(heavy) - 0.05) < 0.005, String(sd(heavy)));
  assert.ok(Math.abs(car.reduce((p, q) => p + q, 0) / car.length - 1) < 0.01);
  for (const t of trips) {
    assert.ok(t.speed_factor >= 0.2 && t.speed_factor <= 2);
    assert.equal(t.speed_factor_label, SPEED_FACTOR_LABEL);
    assert.equal(t.dev_class, t.type === 'car' ? 0.1 : 0.05);
  }
  assert.equal(SPEED_FACTOR_LABEL, '未擬合的 SUMO 預設，只用於對照，不用於 P8');
  // The Box-Muller draw from the R10 key, by hand.
  const u = (key) => {
    const v = Number(createHash('sha256').update(JSON.stringify(key)).digest().readBigUInt64BE(0) >> 11n) / 2 ** 53;
    return v === 0 ? 2 ** -53 : v;
  };
  const t0 = trips[0];
  const z = Math.sqrt(-2 * Math.log(u(['sumo', 3, t0.id, 'speed_factor', 0, 0]))) * Math.cos(2 * Math.PI * u(['sumo', 3, t0.id, 'speed_factor', 0, 1]));
  assert.ok(Math.abs(t0.speed_factor - (1 + t0.dev_class * z)) < 1e-12);
  // Truncation by rejection: a wide dev (test fixture) forces redraws, which stay inside [0.2, 2] and count their attempts.
  const wide = Array.from({ length: 200 }, (_, i) => drawSpeedFactor('junction', 1, `w${i}`, 1.5));
  assert.ok(wide.every((d) => d.factor >= 0.2 && d.factor <= 2));
  assert.ok(wide.some((d) => d.attempts > 0));
});

test('a Junction seed result is deterministic', () => {
  const a = runJunctionSeed(SMOKE, SPEC, 5);
  const b = runJunctionSeed(SMOKE, SPEC, 5);
  assert.deepEqual(a, b);
  assert.equal(a.side, 'junction');
  assert.equal(a.seed, 5);
  assert.equal(a.behaviour_legacy, null);
  assert.equal(a.period_s, 300);
  assert.ok(a.station_counts.reduce((n, r) => n + r.count, 0) > 0);
  assert.ok(a.merge_fractions.length > 0, 'the smoke seed has merges');
  assert.ok(a.merge_fractions.every((m) => Number.isFinite(m.fraction) && Number.isFinite(m.t_s)));
  assert.ok(a.audit_frames > 0);
  assert.equal(a.audit_frames, Math.round(a.end_s / 0.1), 'the collision audit sees every frame');
  assert.equal(typeof a.missed_exits, 'number');
  assert.equal(a.forced_change_failures.note.startsWith('stalled_at_lane_end is report-only'), true);
  assert.deepEqual(a.failures, { collisions: 0, teleports: 0 });
  assert.equal(typeof a.null_zone_crossings, 'number');
  assert.equal(a.in_flight_at_end, 0, 'the smoke run drains');
  // F0-T11h, N19: the smoke seed admits vehicles below the requested speed, some at 0 m/s after a delay (the r-m1 probe).
  const ins = a.insertion;
  assert.ok(ins.slowed > 0 && ins.zero_speed > 0 && ins.delayed > 0, JSON.stringify(ins));
  assert.ok(ins.zero_speed <= ins.slowed, 'an admission at 0 m/s is also below the requested speed');
  assert.ok(ins.max_delay_s > 0 && Number.isFinite(ins.max_delay_s));
  // Task 11 carry-review M-5: the delay is rounded to 1e-6 s before it enters the SeedResult (it feeds the JS-versus-native sha).
  // test fixture, not a model value: seed 5's longest delay is 12 ticks; unrounded, 12 * 0.1 is 1.2000000000000002.
  assert.equal(ins.max_delay_s, 1.2);
  assert.equal(ins.max_delay_s, Math.round(ins.max_delay_s * 1e6) / 1e6);
});

// ---------------------------------------------------------------------------------------------------------------
// SUMO smoke: one seed (K forced to 1, test only). Plumbing only, never a verdict.

function findTool(name) {
  const dirs = [...(process.env.SUMO_HOME ? [join(process.env.SUMO_HOME, 'bin')] : []), join(process.cwd(), '.junction-env', 'sumo', 'bin'),
    ...(process.env.PATH ?? '').split(delimiter)];
  return dirs.map((d) => join(d, name)).find((f) => existsSync(f)) ?? null;
}
const SUMO = findTool('sumo');
const NETCONVERT = findTool('netconvert');

test('a one-seed SUMO smoke run produces station counts and zero teleports', { skip: SUMO && NETCONVERT ? false : 'sumo or netconvert not found ($SUMO_HOME/bin, .junction-env/sumo/bin, PATH)' }, async () => {
  const dir = await scratch('smoke');
  try {
    assert.equal(SMOKE.check.buildable, true);
    const r = await runSumoSeed(SMOKE, SPEC, seedFor(0, 0), { sumo: SUMO, netconvert: NETCONVERT, dir, sumo_overtake_right: true });
    assert.equal(r.side, 'sumo');
    assert.equal(r.seed, 1);
    assert.ok(r.station_counts.length > 0);
    assert.ok(r.station_counts.reduce((n, c) => n + c.count, 0) > 0);
    assert.equal(r.failures.teleports, 0);
    assert.ok(Number.isInteger(r.failures.collisions));
    assert.ok(r.merge_fractions.length > 0, 'the smoke seed has merges');
    assert.ok(r.merge_fractions.every((m) => Number.isFinite(m.fraction) && Number.isFinite(m.t_s)));
    assert.equal(typeof r.null_zone_crossings, 'number');
    assert.equal(r.behaviour_legacy, null);
    assert.ok(r.crossings.length > 0);
    assert.equal(r.in_flight_at_end, 0);
    assert.equal(r.not_inserted, 0);
    assert.deepEqual(r.freed_pieces.map((p) => [p.sumo_lane_id, p.attribute, p.junction_lane_id]), [['E2_0', 'changeLeft', 'ramp-e1']]);
    assert.equal(typeof r.insertion.delayed, 'number');
    assert.ok(existsSync(join(dir, 'net', 'netconvert.log')));
    assert.ok(Array.isArray(deadEndLcPairs(await readFile(join(dir, 'net', 'netconvert.log'), 'utf8'))));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Rejections.

test('lane-varying class limits are rejected with the R4 message', () => {
  const t = buildFreewayTemplate({ ...SMOKE_TEMPLATE.params, class_speed_limits: [{ vehicle_class: 'car', speed_mps: 25 }] },
    { ...SMOKE_TEMPLATE.rules, class_speed_limits: 'map' }, { equivalence: true });
  assert.doesNotThrow(() => validateEquivalence(t, SPEC)); // one limit over every car lane is uniform
  const subset = structuredClone(t);
  subset.layers.class_speed_limits = [{ vehicle_class: 'car', speed_mps: 25, lane_ids: ['through-0'] }];
  assert.throws(() => validateEquivalence(subset, SPEC), (e) => e.message.includes(R4_MESSAGE));
  const two = structuredClone(t);
  two.layers.class_speed_limits = [{ ...t.layers.class_speed_limits[0] }, { ...t.layers.class_speed_limits[0], speed_mps: 20 }];
  assert.throws(() => runJunctionSeed(two, SPEC, 1), (e) => e.message.includes(R4_MESSAGE));
  assert.equal(R4_MESSAGE, 'lane-varying class speed limits need engine support (D32, phase 2)');
});

test('a non-car flow to an exit is rejected with the F-01 message', () => {
  // No entrance, so the default end-merge switch is legal and a heavy vehicle type is allowed (R7).
  const t = buildFreewayTemplate({ ...SMOKE_TEMPLATE.params, elements: [SMOKE_TEMPLATE.params.elements[1]], vehicle_types: ['car', 'heavy_vehicle'] }, undefined, { equivalence: true });
  const spec = { ...SPEC, flows: [{ entry_lane_id: 'through-1', exit_lane_id: 'ramp-x1', veh_per_h: 300, composition: { car: 0.9, heavy_vehicle: 0.1 } }] };
  const message = /required lane changes are car-only until F-01 \(D42, phase 4\): flow-0/;
  assert.throws(() => demandRealisation(spec, 'junction', 1, { template: t }), message);
  assert.throws(() => validateEquivalence(t, spec), message);
  // A non-car flow on a route that needs no transfer is fine.
  assert.doesNotThrow(() => validateEquivalence(t, { ...SPEC, flows: [{ entry_lane_id: 'through-0', exit_lane_id: 'through-0', veh_per_h: 300, composition: { heavy_vehicle: 1 } }] }));
});

test('an end-merge entrance is rejected for equivalence with the gap message', async () => {
  const t = buildFreewayTemplate(SMOKE_TEMPLATE.params, undefined, { equivalence: true });
  assert.equal(t.rules.acceleration_lane, 'end-merge');
  const spec = { ...SPEC, flows: SPEC.flows.filter((f) => f.entry_lane_id !== 'ramp-e1').map((f) => (f.exit_lane_id === 'ramp-x1' ? { ...f, entry_lane_id: 'through-1' } : f)) };
  assert.throws(() => validateEquivalence(t, spec), /F-14:end-merge-no-sumo-form/);
  assert.throws(() => runJunctionSeed(t, spec, 1), /F-14:end-merge-no-sumo-form/);
  const dir = await scratch('endmerge');
  try {
    await assert.rejects(runEquivalence({ template: SMOKE_TEMPLATE.params, spec, rules: undefined, dir, sumo_overtake_right: true, max_runs: 10, runners: stubRunners() }), /F-14:end-merge-no-sumo-form/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// runEquivalence with stubbed seed runners (no simulation).

const blockOf = (seed) => (seed - 1) % 162; // R9 seedFor inverse
const indexOf = (seed) => Math.floor((seed - 1) / 162);
// Block-0 seeds i = 0..3 carry counts 100, 104, 96, 100 in one cell (test fixture): cv = 0.0327, N_min = (3.182 * 0.0327 / 0.05)^2 = 4.32,
// so K_start = 5 and K_max = 9 (R15). Every other seed carries 100.
const COUNTS = [100, 104, 96, 100];
function stubResult(side, seed, over = {}) {
  const count = blockOf(seed) === 0 && indexOf(seed) < 4 ? COUNTS[indexOf(seed)] : 100;
  return {
    seed, side, period_s: 300, station_counts: [{ lane_id: 'through-0', section: 0, interval: 0, count, mean_speed_mps: 25 }],
    crossings: [], merge_fractions: [], missed_exits: 0,
    forced_change_failures: { missed_exit: 0, unfinished_required: 0, stalled_at_lane_end: 0, note: 'stub' },
    failures: { collisions: 0, teleports: 0 }, null_zone_crossings: 0, behaviour_legacy: null, ...over
  };
}
function stubRunners({ onCall = () => {}, sumoOver = () => ({}), junctionOver = () => ({}), log = '' } = {}) {
  const calls = [];
  return {
    calls,
    net: async () => ({ log, plain: { lane_table: [{ junction_lane_id: 'ramp-e1', sumo_lane_id: 'E2_0', from_m: 0, to_m: 1 }] } }),
    sumo: async (seed) => { calls.push(['sumo', seed]); onCall(calls); return stubResult('sumo', seed, sumoOver(seed)); },
    junction: async (seed) => { calls.push(['junction', seed]); onCall(calls); return stubResult('junction', seed, junctionOver(seed)); }
  };
}
const B = 20; // test fixture: bootstrap replicates, kept small so the stubbed gates are quick

test('runEquivalence without sumo_overtake_right throws', async () => {
  await assert.rejects(runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir: base, max_runs: 10, runners: stubRunners() }),
    /sumo_overtake_right is required \(G12F0-N1\)/);
  await assert.rejects(runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir: base, max_runs: 10, sumo_overtake_right: 'true', runners: stubRunners() }),
    /sumo_overtake_right is required \(G12F0-N1\)/);
});

test('runEquivalence without max_runs throws', async () => {
  await assert.rejects(runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir: base, sumo_overtake_right: true, runners: stubRunners() }),
    /max_runs is required \(controller sets it per run\)/);
});

test('planned run counts are written before any A/A run', async () => {
  const dir = await scratch('planned');
  try {
    const initial = [0, 1, 2, 3].map((i) => stubResult('sumo', seedFor(0, i)));
    const sched = seedSchedule(initial, { congested: new Set() });
    assert.deepEqual([sched.K_start, sched.K_max], [5, 9]); // the fixture's hand-computed K
    let plannedAtFifth = null;
    let plannedAtFirstAA = null;
    const runners = stubRunners({ onCall: (calls) => {
      const [, seed] = calls.at(-1);
      if (calls.length === 5) plannedAtFifth = existsSync(join(dir, 'planned_runs.json'));
      if (plannedAtFirstAA === null && blockOf(seed) >= 2) plannedAtFirstAA = existsSync(join(dir, 'planned_runs.json'));
    } });
    const report = await runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 1458, B, runners });
    assert.deepEqual(runners.calls.slice(0, 4), [0, 1, 2, 3].map((i) => ['sumo', seedFor(0, i)]));
    assert.equal(plannedAtFifth, true);
    assert.equal(plannedAtFirstAA, true);
    const planned = JSON.parse(await readFile(join(dir, 'planned_runs.json'), 'utf8'));
    // 81 K per side: K verdict seeds + 2 arms x 40 pairs x K A/A seeds.
    assert.deepEqual(planned.per_side, { at_K_start: { sumo: 405, junction: 405 }, at_K_max: { sumo: 729, junction: 729 } });
    assert.equal(planned.K_start, 5);
    assert.equal(planned.K_max, 9);
    assert.equal(planned.cumulative_total_at_K_max, 2 * 81 * 9);
    assert.equal(planned.max_runs, 1458);
    assert.deepEqual(report.planned_runs, planned);
    // No Q3/Q4/Q5 events in the stubs, so the SUMO A/A cannot pass (Q3 is applicable and not judged): undecidable at K_max, and no
    // Junction simulation runs. Seeds already run are reused when K grows (R9): 9 block-0 seeds plus 80 x 9 A/A seeds.
    assert.equal(report.verdict, 'undecidable');
    assert.equal(report.reason, 'sumo_aa_gate');
    assert.equal(runners.calls.filter(([side]) => side === 'junction').length, 0);
    assert.equal(runners.calls.length, 9 + 80 * 9);
    assert.equal(new Set(runners.calls.map(([, s]) => s)).size, runners.calls.length);
    assert.deepEqual(report.quantities.attempts.map((a) => a.K), [5, 8, 9]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the gates run in order and give pass, fail or stochastic_mismatch on the Junction A/A gate', async () => {
  // No ramps and no markings: no zones, so Q3, Q4 and Q5 are not applicable and identical stub results pass both gates. The fixture's
  // identical counts give N_min = 0, so K_start = K_max = 4 and the plan is 2 x 81 x 4 = 648 runs.
  const params = { ...SMOKE_TEMPLATE.params, elements: [] };
  const spec = { ...SPEC, flows: [SPEC.flows[0]] };
  const flat = (seed) => ({ station_counts: [{ lane_id: 'through-0', section: 0, interval: 0, count: 100, mean_speed_mps: 25 }] });
  const dir = await scratch('gates');
  const run = (junctionOver) => {
    const runners = stubRunners({ sumoOver: flat, junctionOver });
    return runEquivalence({ template: params, spec, rules: undefined, dir, sumo_overtake_right: true, max_runs: 648, B, runners }).then((r) => [r, runners.calls]);
  };
  try {
    const [pass, calls] = await run(flat);
    assert.equal(pass.verdict, 'pass');
    assert.deepEqual(pass.applicable, ['Q1', 'Q2', 'Q6', 'Q7']);
    assert.equal(pass.K, 4);
    assert.equal(calls.length, 648);
    const lastSumo = calls.findLastIndex(([side]) => side === 'sumo');
    const firstJunction = calls.findIndex(([side]) => side === 'junction');
    assert.ok(lastSumo < firstJunction, 'no Junction run before the SUMO A/A gate');
    const jBlocks = calls.filter(([side]) => side === 'junction').map(([, seed]) => blockOf(seed));
    assert.ok(jBlocks.every((b) => b === 1 || (b >= 82 && b <= 161)));
    assert.deepEqual(jBlocks.slice(-4), [1, 1, 1, 1], 'the Junction verdict block runs last');
    assert.equal(new Set(jBlocks.filter((b) => b !== 1)).size, 80);
    assert.deepEqual(calls.filter(([side]) => side === 'sumo').map(([, seed]) => blockOf(seed)).filter((b) => b > 1).length, 320);
    const attempt = pass.quantities.attempts[0];
    assert.equal(attempt.sumo_aa.passed, true);
    assert.equal(attempt.junction_aa.passed, true);
    assert.equal(attempt.verdict.pass, true);
    assert.deepEqual(pass.seeds.junction_verdict, [0, 1, 2, 3].map((i) => seedFor(1, i)));
    assert.deepEqual(pass.seeds.sumo_verdict, [0, 1, 2, 3].map((i) => seedFor(0, i)));
    // The Junction verdict block 30% above SUMO: Q1 WAPE 0.3 > 0.05.
    const [failed] = await run((seed) => (blockOf(seed) === 1 ? { station_counts: [{ lane_id: 'through-0', section: 0, interval: 0, count: 130, mean_speed_mps: 25 }] } : flat(seed)));
    assert.equal(failed.verdict, 'fail');
    assert.equal(failed.quantities.attempts[0].verdict.per_quantity.find((q) => q.q === 'Q1').status, 'fail');
    // A collision in every Junction A/A pair fails Q7 there at K = K_max = 4: stochastic_mismatch on the Junction A/A gate (F0-T11g′; spec §7.3
    // 「隨機性不一致」), and the Junction
    // verdict block never runs.
    const [mismatch, mCalls] = await run((seed) => (blockOf(seed) >= 82 && blockOf(seed) % 2 === 0 && indexOf(seed) === 0 ? { ...flat(seed), failures: { collisions: 1, teleports: 0 } } : flat(seed)));
    assert.equal(mismatch.verdict, 'stochastic_mismatch');
    assert.equal(mismatch.reason, 'junction_aa_gate');
    assert.equal(pass.reason, null);
    assert.equal(mismatch.quantities.attempts[0].junction_aa.passed, false);
    assert.equal(mCalls.filter(([side, seed]) => side === 'junction' && blockOf(seed) === 1).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a plan above max_runs stops with undecidable_budget and runs nothing more', async () => {
  const dir = await scratch('budget');
  try {
    const runners = stubRunners();
    const report = await runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 1457, B, runners });
    assert.equal(report.verdict, 'undecidable_budget');
    assert.equal(runners.calls.length, 4);
    assert.ok(runners.calls.every(([side]) => side === 'sumo'));
    assert.equal(report.planned_runs.cumulative_total_at_K_max, 1458);
    assert.ok(existsSync(join(dir, 'report.json')));
    // Below 4 (the R15 schedule seeds) it throws before anything runs (m-4).
    const few = stubRunners();
    await assert.rejects(runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 3, B, runners: few }),
      /max_runs must be an integer of at least 4/);
    assert.equal(few.calls.length, 0);
    // The 4 initial seeds are saved per seed (m-1).
    for (const i of [0, 1, 2, 3]) assert.ok(existsSync(join(dir, 'seeds', `sumo-${seedFor(0, i)}.json`)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a SUMO teleport or collision gives invalid_sumo_run', async () => {
  const dir = await scratch('invalid');
  try {
    // A teleport in an initial seed voids the run before the schedule.
    const r1 = stubRunners({ sumoOver: (seed) => (seed === seedFor(0, 2) ? { failures: { collisions: 0, teleports: 1 } } : {}) });
    const a = await runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 1458, B, runners: r1 });
    assert.equal(a.verdict, 'invalid_sumo_run');
    assert.deepEqual(a.invalid_sumo_seeds, [{ seed: seedFor(0, 2), collisions: 0, teleports: 1 }]);
    assert.equal(r1.calls.length, 4);
    // A collision in a SUMO A/A arm voids it before aaGate, and no Junction simulation runs.
    const r2 = stubRunners({ sumoOver: (seed) => (seed === seedFor(7, 3) ? { failures: { collisions: 2, teleports: 0 } } : {}) });
    const b = await runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 1458, B, runners: r2 });
    assert.equal(b.verdict, 'invalid_sumo_run');
    assert.deepEqual(b.invalid_sumo_seeds, [{ seed: seedFor(7, 3), collisions: 2, teleports: 0 }]);
    assert.equal(r2.calls.filter(([side]) => side === 'junction').length, 0);
    assert.equal(b.quantities.attempts.length, 0, 'no gate was judged');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the report records the SUMO overtake-right setting, the keep-right defaults and the gaps', async () => {
  const dir = await scratch('report');
  try {
    const params = { ...SMOKE_TEMPLATE.params, markings: { dashed: [[0, 2000]] } };
    const rules = { ...SMOKE_TEMPLATE.rules, weave_connection: 'sumo-two-lane' };
    const log = "Warning: Ignoring changeLeft prohibition for 'E2_0' to avoid dead-end\nWarning: something else\n";
    const run = (overtake) => runEquivalence({ template: params, spec: SPEC, rules, dir, sumo_overtake_right: overtake, max_runs: 4, B, runners: stubRunners({ log }) });
    const r = await run(true);
    assert.equal(r.verdict, 'undecidable_budget');
    assert.equal(r.sumo_settings.overtake_right, true);
    assert.ok(r.sumo_nondefaults.some((n) => n.option === '--lanechange.overtake-right true'));
    assert.deepEqual(r.sumo_nondefaults.map((n) => n.option), ['--step-length 0.1', '--lanechange.duration 3', '--time-to-teleport -1', '--collision.action warn',
      '--precision 6', '--tripinfo-output <file>', 'trip departSpeed = factor x limit', 'trip departLane = the start lane index', 'trip speedFactor = the R10 draw',
      'vType sigma 0', 'vType maxSpeed = 2 x limit', 'vType accel/decel/emergencyDecel/apparentDecel/length/width/minGap from the Junction profiles',
      '--lanechange.overtake-right true']);
    assert.deepEqual([r.sumo_settings.step_length_s, r.sumo_settings.lanechange_duration_s, r.sumo_settings.time_to_teleport, r.sumo_settings.collision_action, r.sumo_settings.precision],
      [0.1, 3, -1, 'warn', 6]);
    assert.deepEqual(r.netconvert_nondefaults, ['--default.junctions.radius 0', '--ramps.guess-acceleration-lanes false', '--offset.disable-normalization true']);
    assert.deepEqual(r.sumo_defaults_kept.map((d) => [d.attribute, d.value]), [['lcKeepRight', 1.0], ['lcSpeedGainRight', 0.1]]);
    const gaps = r.structural_gaps.map((g) => g.id);
    for (const id of ['F-19:lane1-exit-connection', 'F-14:end-merge-no-sumo-form', 'F-05:keep-right-not-built', 'G12-D8:missed-exit-continuation',
      'G12-F0:uniform-limit-in-equivalence', 'sumo:time-to-teleport.highways-unverified', 'netconvert:dead-end-lc-prohibition']) assert.ok(gaps.includes(id), id);
    const netGap = r.structural_gaps.find((g) => g.id === 'netconvert:dead-end-lc-prohibition');
    assert.deepEqual(netGap.freed, [{ sumo_lane_id: 'E2_0', attribute: 'changeLeft', junction_lane_id: 'ramp-e1' }]);
    // F0-T15b: merges whose final crossing is freed are dropped from Q5 and counted here per side.
    assert.ok(Number.isInteger(netGap.freed_merges.sumo) && Number.isInteger(netGap.freed_merges.junction), JSON.stringify(netGap.freed_merges));
    assert.match(netGap.note, /Q5 drops/);
    assert.deepEqual(r.realism_gaps.map((g) => g.id), ['F-06:overtake_only-return']);
    assert.deepEqual(r.interpretations.map((i) => i.id), ['R9', 'R15', 'R16']);
    assert.equal(r.evidence_class, 'in_sample_diagnostic');
    assert.equal(r.label, '未擬合的 SUMO 預設，只用於對照，不用於 P8');
    assert.equal(r.rules.weave_connection, 'sumo-two-lane');
    assert.deepEqual(r.applicable, ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7']);
    for (const key of ['planned_runs', 'seeds', 'K', 'quantities']) assert.ok(Object.hasOwn(r, key), key);
    // SUMO's default is false (sumo --save-template 1.28.0), so false is not a non-default.
    const f = await run(false);
    assert.equal(f.sumo_settings.overtake_right, false);
    assert.ok(!f.sumo_nondefaults.some((n) => n.option.startsWith('--lanechange.overtake-right')));
    // Gaps that do not apply are absent: single weave connection, no freed lanes in the log. F-05 applies to every template with a zone,
    // required ones included (F0-T11f), so the smoke template has it and a zone-free template does not.
    const plain = await runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 4, B, runners: stubRunners() });
    const ids = plain.structural_gaps.map((g) => g.id);
    for (const id of ['F-19:lane1-exit-connection', 'netconvert:dead-end-lc-prohibition']) assert.ok(!ids.includes(id), id);
    assert.ok(ids.includes('F-05:keep-right-not-built'));
    const bare = await runEquivalence({ template: { ...SMOKE_TEMPLATE.params, elements: [] }, spec: { ...SPEC, flows: [SPEC.flows[0]] }, rules: undefined, dir,
      sumo_overtake_right: true, max_runs: 4, B, runners: stubRunners() });
    assert.ok(!bare.structural_gaps.some((g) => g.id === 'F-05:keep-right-not-built'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('deadEndLcPairs lists the freed (lane, attribute) pairs from netconvert.log', () => {
  const log = "Warning: Ignoring changeLeft prohibition for 'E2_0' to avoid dead-end\nWarning: Ignoring changeRight prohibition for 'E3_1' to avoid dead-end\nWarning: Ignoring changeLeft prohibition for 'E2_0' to avoid dead-end\n";
  assert.deepEqual(deadEndLcPairs(log), [{ sumo_lane_id: 'E2_0', attribute: 'changeLeft' }, { sumo_lane_id: 'E3_1', attribute: 'changeRight' }]);
  assert.deepEqual(deadEndLcPairs(''), []);
});

test('non-finite bounds are written as strings with a note, never as null (R-M1)', () => {
  const text = encodeJson({ U: Infinity, N_q: { Q1: -Infinity, Q2: NaN, Q3: null, Q4: 0.1 }, congested: new Set([2, 1]) });
  const back = JSON.parse(text);
  assert.deepEqual(back.U, 'Infinity');
  assert.deepEqual(back.N_q, { Q1: '-Infinity', Q2: 'NaN', Q3: null, Q4: 0.1 });
  assert.deepEqual(back.congested, [1, 2]);
  assert.match(NON_FINITE_NOTE, /"Infinity"/);
});

// ---------------------------------------------------------------------------------------------------------------
// Fix round 1 (task-11-review.md).

test('a class limit above the uniform limit is rejected in equivalence (F0-T11c)', () => {
  const build = (v) => buildFreewayTemplate({ ...SMOKE_TEMPLATE.params, class_speed_limits: [{ vehicle_class: 'car', speed_mps: v }] },
    { ...SMOKE_TEMPLATE.rules, class_speed_limits: 'map' }, { equivalence: true });
  assert.throws(() => validateEquivalence(build(UNIFORM + 1), SPEC), /F0-T11c/);
  assert.throws(() => runJunctionSeed(build(UNIFORM + 1), SPEC, 1), /F0-T11c/);
  assert.doesNotThrow(() => validateEquivalence(build(UNIFORM), SPEC));
});

test('not_inserted is reported per side with a warning when nonzero (F0-T11d)', async () => {
  const dir = await scratch('notins');
  try {
    const zero = await runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 4, B, runners: stubRunners() });
    assert.deepEqual([zero.totals.not_inserted.sumo, zero.totals.not_inserted.junction], [0, 0]);
    assert.match(zero.totals.not_inserted.note, /not judged/);
    assert.deepEqual(zero.warnings, []);
    const some = await runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 4, B,
      runners: stubRunners({ sumoOver: (seed) => (seed === seedFor(0, 1) ? { not_inserted: 3 } : {}) }) });
    assert.equal(some.totals.not_inserted.sumo, 3);
    assert.equal(some.warnings.length, 1);
    assert.match(some.warnings[0], /not_inserted: 3 SUMO and 0 Junction/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the Junction collision audit catches a same-lane overlap (I-3)', () => {
  // Two cars on through-0, centres 2 m apart (a car is longer than 2 m): a rear-end overlap on one lane.
  const car = (id, x) => ({ id, type: 'car', valid: true, lane_id: 'through-0', position_m: [x, 0, 0], yaw_rad: 0, s_m: x,
    length_m: 4.5, width_m: 1.8, velocity_mps: [20, 0, 0] }); // test fixture, not a model value
  const audit = createJunctionAudit();
  audit.step([car('a', 100), car('b', 102)]);
  assert.equal(failures({ junctionEvents: [], footprintAudit: audit.result() }).collisions, 1);
  const apart = createJunctionAudit();
  apart.step([car('a', 100), car('b', 120)]);
  assert.equal(failures({ junctionEvents: [], footprintAudit: apart.result() }).collisions, 0);
});

// Synthetic samples on the smoke template (straight, heading +x): the y of a lane centerline at x.
const yAt = (laneId, x, T = SMOKE) => {
  const P = T.map.lanes.find((l) => l.id === laneId).centerline_m;
  for (let j = 0; j + 1 < P.length; j += 1) if (x >= P[j][0] && x <= P[j + 1][0]) return P[j][1] + ((x - P[j][0]) / (P[j + 1][0] - P[j][0])) * (P[j + 1][1] - P[j][1]);
  throw new Error(`x ${x} is off ${laneId}`);
};
const sample = (id, t_s, x, y) => ({ t_s, id, type: 'car', x, y, speed_mps: 20, lane_id: null });

test('one merge per vehicle and freed-piece crossings flagged on both sides: the seed-487 pattern (F0-T11e)', () => {
  const plain = exportSumoPlain(SMOKE, { uniform_speed_limit_mps: UNIFORM });
  const pieces = freedPieces(SMOKE, plain, [{ sumo_lane_id: 'E2_0', attribute: 'changeLeft' }]);
  assert.equal(pieces.length, 1);
  assert.equal(pieces[0].junction_lane_id, 'ramp-e1');
  const xm = (pieces[0].ref_from_m + pieces[0].ref_to_m) / 2;
  assert.ok(xm > 430, `the freed piece lies in the taper past ml_end (${xm})`);
  // v487 crosses ramp-e1 > through-0, back, and again inside the freed piece; c merges once inside req-e1 (ref 300..430).
  const yr = (x) => yAt('ramp-e1', x);
  const v487 = [[xm - 4, yr(xm - 4) + 0.1], [xm - 2, -0.3], [xm, yr(xm) + 0.2], [xm + 2, -0.2], [xm + 4, 0]].map(([x, y], k) => sample('v487', 40 + k * 0.1, x, y));
  const c = [[350, yr(350) + 0.1], [352, -0.3], [354, 0]].map(([x, y], k) => sample('c', 20 + k * 0.1, x, y));
  const trips = [{ id: 'v487', start_lane_id: 'ramp-e1', end_lane_ids: ['through-0'] }, { id: 'c', start_lane_id: 'ramp-e1', end_lane_ids: ['through-0'] }];
  for (const side of ['junction', 'sumo']) {
    const r = measureSamples([...v487, ...c], SMOKE, trips, { side, seed: 1, freed_pieces: pieces });
    const of = (id) => r.crossings.filter((x) => x.id === id);
    assert.deepEqual(of('v487').map((x) => `${x.from_lane}>${x.to_lane}`), ['ramp-e1>through-0', 'through-0>ramp-e1', 'ramp-e1>through-0']);
    assert.deepEqual(of('v487').map((x) => x.freed === true), [true, true, true]);
    assert.deepEqual(of('c').map((x) => [x.freed === true, x.zone_interval_id]), [[false, 'req-e1']]);
    assert.equal(r.freed_crossings, 3);
    assert.equal(r.accel_crossings, 4);
    // F0-T15b: v487's last crossing out lies in the freed piece, so Q5 drops its merge (as Q4 drops the crossing) and counts it; Q3 keeps it.
    assert.equal(r.merge_fractions.length, 1, 'one merge per vehicle, and the freed one dropped');
    assert.equal(r.freed_merges, 1);
    assert.ok(Math.abs(r.merge_fractions[0].t_s - of('c')[0].t_s) < 1e-12);
  }
  // Without freed pieces, v487 merges at its last crossing out.
  const unflagged = measureSamples([...v487, ...c], SMOKE, trips, { side: 'sumo', seed: 1 });
  assert.equal(unflagged.merge_fractions.length, 2, 'one merge per vehicle, not 4');
  assert.equal(unflagged.freed_merges, 0);
  assert.ok(Math.abs(unflagged.merge_fractions[1].t_s - unflagged.crossings.filter((x) => x.id === 'v487')[2].t_s) < 1e-12, 'v487 merges at its last crossing out');
  // A vehicle whose last acceleration-lane crossing goes back in has no merge.
  const back = [[xm - 4, yr(xm - 4) + 0.1], [xm - 2, -0.3], [xm, yr(xm) + 0.2]].map(([x, y], k) => sample('b', k * 0.1, x, y));
  assert.equal(measureSamples(back, SMOKE, [{ id: 'b', start_lane_id: 'ramp-e1', end_lane_ids: ['through-0'] }], { side: 'sumo', seed: 1, freed_pieces: pieces }).merge_fractions.length, 0);
  // Without freed pieces nothing is flagged.
  assert.equal(measureSamples([...v487, ...c], SMOKE, trips, { side: 'sumo', seed: 1 }).freed_crossings, 0);
});

test('keep-right: changes inside a zone by vehicles with no required transfer are counted where Junction offers none (F0-T11f)', () => {
  const T = buildFreewayTemplate({ ...SMOKE_TEMPLATE.params, markings: { dashed: [[0, 2000]] } }, SMOKE_TEMPLATE.rules, { equivalence: true });
  // through-1 (y 3.5) > through-0 (y 0) at x 1100, inside the required req-x1-1 [1015, 1330]; and at x 800, inside a dashed slower-leader zone.
  const move = (id, x, t0) => [[x, 3.0], [x + 2, 0.5]].map(([px, y], k) => sample(id, t0 + k * 0.1, px, y));
  const samples = [...move('through', 1100, 10), ...move('exiting', 1100, 20), ...move('dashed', 800, 30)];
  const trips = [{ id: 'through', start_lane_id: 'through-1', end_lane_ids: ['through-0', 'through-1'] }, // a SUMO end set: no transfer needed
    { id: 'exiting', start_lane_id: 'through-1', end_lane_ids: ['ramp-x1'] }, { id: 'dashed', start_lane_id: 'through-1', end_lane_ids: ['through-1'] }];
  const r = measureSamples(samples, T, trips, { side: 'sumo', seed: 1 });
  assert.deepEqual(r.crossings.map((x) => [x.id, x.zone_interval_id]).sort(), [['dashed', 'dash-through-1-through-0-car-1'], ['exiting', 'req-x1-1'], ['through', 'req-x1-1']]);
  assert.equal(r.keep_right.unserved_zone_changes, 1, 'only the through vehicle inside the required zone');
  // A trip with no sample is not inserted (M22).
  const missing = measureSamples(samples, T, [...trips, { id: 'ghost', start_lane_id: 'through-0', end_lane_ids: ['through-0'] }], { side: 'junction', seed: 1 });
  assert.equal(missing.not_inserted, 1);
});

test('the two sides get the same start lane, depart time, entry speed and factor from one realisation (I-7)', () => {
  const plain = exportSumoPlain(SMOKE, { uniform_speed_limit_mps: UNIFORM });
  const trips = demandRealisation(SPEC, 'junction', 3, { template: SMOKE });
  const arrivals = junctionArrivals(SMOKE, SPEC, trips);
  const { rows, measure_trips } = sumoTripRows(SMOKE, SPEC, trips, plain);
  assert.ok(trips.length > 5);
  const junctionLaneOf = new Map(plain.lane_table.map((r) => [r.sumo_lane_id, r.junction_lane_id]));
  const lanes = new Set();
  trips.forEach((t, n) => {
    const a = arrivals[n];
    const r = rows[n];
    assert.equal(a.id, r.id);
    assert.ok(a.entry_speed_mps > 0);
    assert.equal(a.entry_speed_mps, a.desired_mps);
    assert.ok(Math.abs(a.entry_speed_mps - r.depart_speed_mps) <= 2e-6, `${a.entry_speed_mps} vs ${r.depart_speed_mps}`);
    assert.ok(r.depart_speed_mps <= r.speedFactor * Math.round(UNIFORM * 1e6) / 1e6 + 1e-12);
    assert.ok(Math.abs(a.desired_mps / UNIFORM - r.speedFactor) <= 1e-12, 'the same written factor on both sides');
    assert.ok(Math.abs(a.tick * 0.1 - r.depart_s) < 1e-9);
    assert.equal(junctionLaneOf.get(`${r.from_edge}_${r.depart_lane}`), a.start_lane_id);
    assert.deepEqual(measure_trips[n].end_lane_ids, endLaneIds(plain.lane_table, r.to_edge)); // M-R1
    assert.ok(measure_trips[n].end_lane_ids.includes(a.end_lane_id));
    lanes.add(a.start_lane_id);
  });
  assert.ok(lanes.has('through-1') && lanes.has('ramp-e1'), 'the realisation exercises non-zero lane indices and the ramp');
  const through = measure_trips.find((m, n) => trips[n].end_lane_id === 'through-0');
  assert.deepEqual(through.end_lane_ids, ['through-0', 'through-1'], 'a SUMO trip to the last edge may end on either lane');
});

test('SUMO in-flight vehicles are running plus waiting (M23)', () => {
  assert.equal(sumoInFlight('<statistics><vehicles loaded="9" inserted="8" running="2" waiting="1"/></statistics>'), 3);
  assert.equal(sumoInFlight('<statistics/>'), null);
});

test('R-M4 voids a block-0 extension seed and an arm-0 seed before any gate, and R16 recomputes congestion per K (I-6)', async () => {
  const dir = await scratch('rm4');
  try {
    // A collision in block 0, i = 4 (the first extension at K_start 5): void before any A/A run.
    const r1 = stubRunners({ sumoOver: (seed) => (seed === seedFor(0, 4) ? { failures: { collisions: 1, teleports: 0 } } : {}) });
    const a = await runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 1458, B, runners: r1 });
    assert.equal(a.verdict, 'invalid_sumo_run');
    assert.deepEqual(a.invalid_sumo_seeds, [{ seed: seedFor(0, 4), collisions: 1, teleports: 0 }]);
    assert.equal(r1.calls.filter(([, seed]) => blockOf(seed) >= 2).length, 0);
    // A teleport in an arm-0 seed (pair 2, arm 0 = block 6).
    const r2 = stubRunners({ sumoOver: (seed) => (seed === seedFor(6, 0) ? { failures: { collisions: 0, teleports: 1 } } : {}) });
    const b = await runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 1458, B, runners: r2 });
    assert.equal(b.verdict, 'invalid_sumo_run');
    assert.deepEqual(b.invalid_sumo_seeds, [{ seed: seedFor(6, 0), collisions: 0, teleports: 1 }]);
    assert.equal(b.quantities.attempts.length, 0);
    // Block-0 seeds i >= 5 add a slow, busy cell (1000 vehicles at 1 m/s): at K = 5 interval 0 is free, at K = 8 it is congested (R16).
    const slow = (seed) => (blockOf(seed) === 0 && indexOf(seed) >= 5 ? { station_counts: [{ lane_id: 'through-0', section: 0, interval: 0, count: 100, mean_speed_mps: 25 },
      { lane_id: 'through-1', section: 0, interval: 0, count: 1000, mean_speed_mps: 1 }] } : {});
    const c = await runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 1458, B, runners: stubRunners({ sumoOver: slow }) });
    assert.deepEqual(c.quantities.attempts.map((x) => [x.K, x.congested]), [[5, []], [8, [0]], [9, [0]]]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the spec limit must equal the template mainline limit (R10)', async () => {
  await assert.rejects(runEquivalence({ template: SMOKE_TEMPLATE.params, spec: { ...SPEC, speed_limit_mps: 25 }, rules: SMOKE_TEMPLATE.rules, dir: base, sumo_overtake_right: true,
    max_runs: 4, B, runners: stubRunners() }), /differs from the template mainline limit/);
});

test('the default seed runners give both sides the same freed pieces (F0-T11e)', async () => {
  const plain = exportSumoPlain(SMOKE, { uniform_speed_limit_mps: UNIFORM });
  const pieces = freedPieces(SMOKE, plain, [{ sumo_lane_id: 'E2_0', attribute: 'changeLeft' }]);
  const runners = defaultSeedRunners(SMOKE, SPEC, { sumo: 'unused', dir: base, sumo_overtake_right: true, net: { plain }, freed_pieces: pieces });
  const r = await runners.junction(seedFor(1, 0));
  assert.equal(r.side, 'junction');
  assert.deepEqual(r.freed_pieces, pieces);
});

test('a failed Junction A/A grows K like the SUMO gate, and fails through to K_max as stochastic_mismatch (F0-T11g′)', async () => {
  // Smoke template (Q1-Q7 applicable). Block-0 initial counts give K 5, 8, 9 (COUNTS). Every seed carries `n` zoned crossings and `n` merges,
  // identical across seeds, so the only thing a gate can fail on is the KS minimum of 1200 pooled events a side (spec §7.3): SUMO seeds carry
  // 300 (1500 at K = 5, passes); Junction A/A seeds carry 200 (1000 at K = 5 fails, 1600 at K = 8 passes) or 100 (900 even at K = 9).
  const events = (n) => ({
    crossings: Array.from({ length: n }, (_, k) => ({ id: `v${k}`, t_s: 10 + k * 0.1, s_m: 200 + (k % 50), from_lane: 'ramp-e1', to_lane: 'through-0', zone_interval_id: 'req-e1' })),
    merge_fractions: Array.from({ length: n }, (_, k) => ({ fraction: (k % 50) / 50, t_s: 10 + k * 0.1 }))
  });
  const dir = await scratch('jgate');
  const run = (jEvents) => {
    const runners = stubRunners({ sumoOver: () => events(300), junctionOver: (seed) => events(blockOf(seed) === 1 ? 300 : jEvents) });
    return runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 1458, B, runners })
      .then((r) => [r, runners.calls]);
  };
  try {
    const [grow, calls] = await run(200);
    assert.deepEqual(grow.quantities.attempts.map((a) => [a.K, a.sumo_aa.passed, a.junction_aa?.passed ?? null]), [[5, true, false], [8, true, true]]);
    assert.ok(grow.verdict === 'pass' || grow.verdict === 'fail', grow.verdict);
    assert.equal(grow.K, 8);
    assert.equal(calls.filter(([side, seed]) => side === 'junction' && blockOf(seed) === 1).length, 8, 'the Junction verdict block runs at the K that passed');
    const [stuck, sCalls] = await run(100);
    assert.equal(stuck.verdict, 'stochastic_mismatch');
    assert.equal(stuck.reason, 'junction_aa_gate');
    assert.match(stuck.harness_choices.find((h) => h.id === 'terminal-verdicts').note, /stochastic_mismatch/);
    assert.equal(stuck.K, 9);
    assert.deepEqual(stuck.quantities.attempts.map((a) => [a.K, a.junction_aa.passed]), [[5, false], [8, false], [9, false]]);
    assert.equal(sCalls.filter(([side, seed]) => side === 'junction' && blockOf(seed) === 1).length, 0);
    assert.equal(sCalls.filter(([side]) => side === 'junction').length, 80 * 9, 'Junction A/A seeds are reused as K grows (R9)');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the report records the insertion-admission gap per side, with a warning when either side is nonzero (F0-T11h)', async () => {
  const dir = await scratch('admission');
  try {
    const gapOf = (r) => r.structural_gaps.find((g) => g.id === 'engine:insertion-admission');
    const zero = await runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 4, B, runners: stubRunners() });
    const z = gapOf(zero);
    assert.ok(z, 'the gap is in every report');
    assert.equal(z.ruling, 'F0-T11h');
    assert.deepEqual(z.junction, { slowed: 0, zero_speed: 0, delayed: 0, max_delay_s: 0 });
    assert.deepEqual(z.sumo, { slowed: 0, zero_speed: 0, delayed: 0, max_delay_s: 0 });
    assert.deepEqual(zero.warnings, []);
    // A zone-free, ramp-free template still carries it.
    const bare = await runEquivalence({ template: { ...SMOKE_TEMPLATE.params, elements: [] }, spec: { ...SPEC, flows: [SPEC.flows[0]] }, rules: undefined, dir,
      sumo_overtake_right: true, max_runs: 4, B, runners: stubRunners() });
    assert.ok(gapOf(bare));
    // SUMO delays only: counts sum over seeds, the maximum delay is a maximum.
    const sumoIns = (seed) => (seed === seedFor(0, 1) ? { insertion: { delayed: 2, slowed: 0, zero_speed: 0, max_delay_s: 3.9 } }
      : seed === seedFor(0, 2) ? { insertion: { delayed: 1, slowed: 0, zero_speed: 0, max_delay_s: 1.2 } } : {});
    const s = await runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 4, B,
      runners: stubRunners({ sumoOver: sumoIns }) });
    assert.deepEqual(gapOf(s).sumo, { slowed: 0, zero_speed: 0, delayed: 3, max_delay_s: 3.9 });
    assert.equal(s.warnings.length, 1);
    assert.match(s.warnings[0], /^engine:insertion-admission: /);
    assert.match(s.warnings[0], /SUMO delayed 3 insertions \(max 3\.9 s\)/);
    assert.match(s.warnings[0], /upstream Q1\/Q2 may be confounded/);
    // Junction slows only. Junction seeds run only after the SUMO A/A gate passes, so every seed carries enough Q3/Q5 events for it
    // (300 a seed, as in the F0-T11g test) and the budget allows the plan.
    const events = {
      crossings: Array.from({ length: 300 }, (_, k) => ({ id: `v${k}`, t_s: 10 + k * 0.1, s_m: 200 + (k % 50), from_lane: 'ramp-e1', to_lane: 'through-0', zone_interval_id: 'req-e1' })),
      merge_fractions: Array.from({ length: 300 }, (_, k) => ({ fraction: (k % 50) / 50, t_s: 10 + k * 0.1 }))
    };
    const jIns = { insertion: { delayed: 1, slowed: 2, zero_speed: 1, max_delay_s: 0.5 } };
    const j = await runEquivalence({ template: SMOKE_TEMPLATE.params, spec: SPEC, rules: SMOKE_TEMPLATE.rules, dir, sumo_overtake_right: true, max_runs: 1458, B,
      runners: stubRunners({ sumoOver: () => events, junctionOver: () => ({ ...events, ...jIns }) }) });
    const nj = j.seeds.runs.junction;
    assert.ok(nj > 0);
    assert.deepEqual(gapOf(j).junction, { slowed: 2 * nj, zero_speed: nj, delayed: nj, max_delay_s: 0.5 });
    assert.ok(j.warnings.some((w) => w.includes(`Junction admitted ${2 * nj} vehicles below the requested speed (${nj} at 0 m/s)`)), j.warnings.join('\n'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('sumoInsertion counts delayed, slowed and 0 m/s insertions and the maximum delay (F0-T11h)', () => {
  const rows = [{ id: 'a', depart_speed_mps: 27 }, { id: 'b', depart_speed_mps: 27 }, { id: 'c', depart_speed_mps: 27 }];
  const xml = '<tripinfos>\n<tripinfo id="a" depart="1.00" departDelay="0.00" departSpeed="27.00"/>\n'
    + '<tripinfo id="b" depart="3.00" departDelay="3.90" departSpeed="27.00"/>\n<tripinfo id="c" depart="5.00" departDelay="1.20" departSpeed="0.00"/>\n</tripinfos>';
  const r = sumoInsertion(xml, rows);
  assert.deepEqual([r.delayed, r.slowed, r.zero_speed, r.max_delay_s], [2, 1, 1, 3.9]);
  assert.deepEqual([sumoInsertion('<tripinfos/>', rows).max_delay_s], [0]);
});

test('isFreed needs the crossing on the piece lane: a through-0 > through-1 crossing inside the piece is not flagged (N17)', () => {
  const plain = exportSumoPlain(SMOKE, { uniform_speed_limit_mps: UNIFORM });
  const pieces = freedPieces(SMOKE, plain, [{ sumo_lane_id: 'E2_0', attribute: 'changeLeft' }]);
  const xm = (pieces[0].ref_from_m + pieces[0].ref_to_m) / 2;
  const t = [[xm - 1, yAt('through-0', xm - 1) + 0.2], [xm + 1, yAt('through-1', xm + 1)]].map(([x, y], k) => sample('t', 5 + k * 0.1, x, y));
  const r = measureSamples(t, SMOKE, [{ id: 't', start_lane_id: 'through-0', end_lane_ids: ['through-1'] }], { side: 'sumo', seed: 1, freed_pieces: pieces });
  assert.deepEqual(r.crossings.map((c) => `${c.from_lane}>${c.to_lane}`), ['through-0>through-1']);
  assert.equal(r.crossings[0].freed, undefined);
  assert.equal(r.freed_crossings, 0);
});

test('the default SUMO runner gets the freed pieces in its net (N6, F0-T11e)', async () => {
  const plain = exportSumoPlain(SMOKE, { uniform_speed_limit_mps: UNIFORM });
  const pieces = freedPieces(SMOKE, plain, [{ sumo_lane_id: 'E2_0', attribute: 'changeLeft' }]);
  const seen = [];
  const spy = async (template, spec, seed, opts) => { seen.push({ template, seed, opts }); return { side: 'sumo', seed }; };
  const runners = defaultSeedRunners(SMOKE, SPEC, { sumo: 'sumo-path', dir: base, sumo_overtake_right: false, net: { plain, net: 'x.net.xml' }, freed_pieces: pieces,
    seed_runners: { sumo: spy } });
  await runners.sumo(seedFor(0, 0));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].template, SMOKE);
  assert.equal(seen[0].seed, seedFor(0, 0));
  assert.deepEqual(seen[0].opts.net.freed_pieces, pieces);
  assert.equal(seen[0].opts.net.plain, plain);
  assert.equal(seen[0].opts.net.net, 'x.net.xml');
  assert.deepEqual([seen[0].opts.sumo, seen[0].opts.dir, seen[0].opts.sumo_overtake_right], ['sumo-path', base, false]);
});

test('keep-right classifies a Junction trip by its SUMO end edge, the same set as SUMO (r-m5)', () => {
  const plain = exportSumoPlain(SMOKE, { uniform_speed_limit_mps: UNIFORM });
  const trip = { id: 'x', tick: 1, type: 'car', start_lane_id: 'through-1', end_lane_id: 'through-0', speed_factor: 1 };
  const [jt] = junctionMeasureTrips(SMOKE, SPEC, [trip]);
  assert.deepEqual(jt.end_lane_ids, ['through-0'], 'the measures keep the one Junction end lane (M-R1)');
  const sumoSet = sumoTripRows(SMOKE, SPEC, [trip], plain).measure_trips[0].end_lane_ids;
  assert.deepEqual(jt.keep_right_end_lane_ids, sumoSet);
  assert.ok(sumoSet.includes('through-1'));
  // through-1 > through-0 inside req-x1-1: SUMO counts it as unserved, and now so does Junction.
  const T = buildFreewayTemplate({ ...SMOKE_TEMPLATE.params, markings: { dashed: [[0, 2000]] } }, SMOKE_TEMPLATE.rules, { equivalence: true });
  const samples = [[1100, 3.0], [1102, 0.5]].map(([x, y], k) => sample('x', 10 + k * 0.1, x, y));
  const s = measureSamples(samples, T, [{ id: 'x', start_lane_id: 'through-1', end_lane_ids: sumoSet }], { side: 'sumo', seed: 1 });
  const j = measureSamples(samples, T, [jt], { side: 'junction', seed: 1 });
  assert.equal(s.keep_right.unserved_zone_changes, 1);
  assert.equal(j.keep_right.unserved_zone_changes, 1);
  assert.equal(measureSamples(samples, T, [{ ...jt, keep_right_end_lane_ids: undefined }], { side: 'junction', seed: 1 }).keep_right.unserved_zone_changes, 0,
    'by the one end lane it would be a required transfer');
});

test('--no-freed-pieces without --junction-only is a usage error (Task 11 carry-review M-2)', async () => {
  const out = join(await scratch('nofreed'), 'never-made');
  try {
    await assert.rejects(main(['--template', 'research/g12-equivalence/smoke-template.json', '--demand', 'research/g12-equivalence/smoke-demand.json',
      '--out', out, '--no-freed-pieces', '--sumo-overtake-right', 'true', '--max-runs', '4']), /--no-freed-pieces applies only with --junction-only/);
    assert.equal(existsSync(out), false, 'the usage error comes before the output directory is made');
  } finally {
    await rm(dirname(out), { recursive: true, force: true });
  }
});

test('--junction-only needs netconvert for the freed pieces, unless --no-freed-pieces (r-m4)', async () => {
  // Task 11 carry-review M-3: the rule applies to any template, so the function takes no template argument.
  assert.equal(junctionOnlyFreedPieces.length, 1);
  assert.throws(() => junctionOnlyFreedPieces({ netconvert: null, no_freed_pieces: false }), /netconvert not found.*--no-freed-pieces/);
  assert.equal(junctionOnlyFreedPieces({ netconvert: null, no_freed_pieces: true }), 'none');
  assert.equal(junctionOnlyFreedPieces({ netconvert: '/x/netconvert', no_freed_pieces: true }), 'none');
  assert.equal(junctionOnlyFreedPieces({ netconvert: '/x/netconvert', no_freed_pieces: false }), 'netconvert');
  const out = await scratch('jonly');
  try {
    await main(['--template', 'research/g12-equivalence/smoke-template.json', '--demand', 'research/g12-equivalence/smoke-demand.json', '--out', out,
      '--junction-only', '--no-freed-pieces', '--seed', '1']);
    const r = JSON.parse(await readFile(join(out, 'junction-seed.json'), 'utf8'));
    assert.deepEqual(r.freed_pieces, []);
    assert.equal(existsSync(join(out, 'net')), false, 'no net is built');
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
