// G12 F0, Task 14: the co-sim boundary contract (spec §3.4, R27) and the cost probe's pure helpers. Fakes only: no live SUMO runs
// in this file. Every number here is a test fixture, not a model value, unless a comment cites a source. The window layouts use
// Vd 100 (rural), where table 3.3.1.3 gives Sd = 315 m (as research/freeway-template.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { indexCoreMap } from '../cosim/lane-map.mjs';
import { CorridorWorld } from './corridor-world.mjs';
import { buildFreewayTemplate, freewayScenario } from './freeway-template.mjs';
import { createLaneNetwork, validateMap } from './road-map.mjs';
import { validateCenterlineProfile } from './freeway-geometry.mjs';
import {
  BOUNDARY_CLOSED_LOOP, CosimConservationError, STARTING_TELEPORT_NUMBER, WINDOW_EXIT_PIECE_M, assertStepAlignment, assertTeleportFree,
  assertNoReentry, boundaryTransfer, cosimLedgerTerms, createCosimLedger, cutFreewayWindow, hotspotScenario, ledgerSeries, restrictHandIn
} from './freeway-cosim-boundary.mjs';
import { countCollisions, hotspotSupport, probeExitCode, runPassed, summarizeStepTimes, summarizeTimings } from './freeway-cosim-cost-probe.mjs';

// test fixture, not a model value: a balanced step (3 departed: 1 arrived, 1 in SUMO, 1 held by Junction).
const terms = (over = {}) => ({
  departed: 3, arrived: 1, removed: 0, sumo_tracked: 1, junction_held: 1, in_handover: 0, junction_active: 1, junction_pending: 0,
  session_problems: [], min_expected: 2, ...over
});

test('transfer is the minimum of demand and supply and the rest stays upstream', () => {
  assert.deepEqual(boundaryTransfer({ demand_veh: 5, supply_veh: 3 }), { transfer_veh: 3, held_upstream_veh: 2 });
  assert.deepEqual(boundaryTransfer({ demand_veh: 2, supply_veh: 7 }), { transfer_veh: 2, held_upstream_veh: 0 });
  assert.deepEqual(boundaryTransfer({ demand_veh: 0, supply_veh: 0 }), { transfer_veh: 0, held_upstream_veh: 0 });
  for (const bad of [{ demand_veh: -1, supply_veh: 1 }, { demand_veh: 1.5, supply_veh: 1 }, { demand_veh: 1, supply_veh: NaN }, { demand_veh: 1 }]) {
    assert.throws(() => boundaryTransfer(bad), /non-negative integers/);
  }
});

test('the ledger throws on a one-vehicle loss naming the step', () => {
  const ledger = createCosimLedger();
  ledger.record(1, terms());
  assert.equal(ledger.steps, 1);
  let caught;
  try {
    ledger.record(2, terms({ sumo_tracked: 0 }));
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof CosimConservationError, 'a CosimConservationError');
  assert.equal(caught.step, 2);
  assert.match(caught.message, /step 2/);
  assert.match(caught.message, /departed 3 != arrived 1 \+ removed 0 \+ sumo_tracked 0 \+ junction_held 1 \+ in_handover 0/);
  assert.equal(caught.terms.sumo_tracked, 0);
  assert.equal(ledger.violations().length, 1);
  assert.equal(ledger.violations()[0].step, 2);
  // Junction-held must equal the frame's active + pending.
  assert.throws(() => createCosimLedger().record(1, terms({ junction_active: 0 })),
    (e) => e instanceof CosimConservationError && /step 1/.test(e.message) && /junction_held 1 != junction_active 0 \+ junction_pending 0/.test(e.message));
  // Steps run one at a time.
  const l2 = createCosimLedger();
  l2.record(1, terms());
  assert.throws(() => l2.record(3, terms()), /expected step 2/);
});

test('a vehicle in custody counts once in the two-way identity', () => {
  // Fakes of the bridge, the custody queue and the session check, after one vehicle crossed into Junction: SUMO removed it
  // (bridge.suspend), the custody queue holds it, and the frame shows it active. test fixture, not a model value.
  const bridge = { totals: { departed: 1, arrived: 0, removed: 0 }, vehicles: new Map() };
  const custody = { coreCount: 1, waitingCount: 0 };
  const check = { active: 1, pending: 0, problems: [] };
  const simulation = { [0x7d]: 1 };
  const t = cosimLedgerTerms({ bridge, custody, check, simulation });
  assert.deepEqual(t, { departed: 1, arrived: 0, removed: 0, sumo_tracked: 0, junction_held: 1, in_handover: 0, junction_active: 1,
    junction_pending: 0, session_problems: [], min_expected: 1 });
  const ledger = createCosimLedger();
  assert.doesNotThrow(() => ledger.record(1, t));
  // Counted on both sides at once (the one-way default, where SUMO keeps every vehicle) breaks the identity.
  bridge.vehicles.set('v0', {});
  assert.throws(() => ledger.record(2, cosimLedgerTerms({ bridge, custody, check, simulation })), CosimConservationError);
  // Waiting for write-back: no longer held by Junction, not yet departed again in SUMO.
  const ledger2 = createCosimLedger();
  assert.doesNotThrow(() => ledger2.record(1, cosimLedgerTerms({ bridge: { ...bridge, vehicles: new Map() }, custody: { coreCount: 0, waitingCount: 1 },
    check: { active: 0, pending: 0, problems: [] }, simulation })));
  // by_class is a Junction-side report: it must add up to the Junction-held count, and is never compared with SUMO.
  assert.doesNotThrow(() => createCosimLedger().record(1, { ...t, by_class: { car: 1 } }));
  assert.throws(() => createCosimLedger().record(1, { ...t, by_class: { car: 2 } }), (e) => e instanceof CosimConservationError && /by_class/.test(e.message));
});

test('a non-empty session problem list throws', () => {
  const ledger = createCosimLedger();
  assert.throws(() => ledger.record(1, terms({ session_problems: ['Combined SUMO, Junction and return queue counts disagree'] })),
    (e) => e instanceof CosimConservationError && /step 1/.test(e.message) && /Combined SUMO, Junction and return queue counts disagree/.test(e.message));
  // A live loss also trips the session's own identity (cosim/boundary-transport.mjs:161-164): the ledger names its own numbers first,
  // and every message carries the terms.
  let caught;
  try {
    createCosimLedger().record(4, terms({ sumo_tracked: 0, session_problems: ['Combined SUMO, Junction and return queue counts disagree'] }));
  } catch (error) {
    caught = error;
  }
  assert.match(caught.message, /^Co-simulation conservation failed at step 4: departed 3 != arrived 1/);
  assert.match(caught.message, /\[terms: departed=3 arrived=1 removed=0 sumo_tracked=0 junction_held=1 in_handover=0 junction_active=1 junction_pending=0 min_expected=2\]/);
  assert.match(caught.message, /session problems: Combined SUMO/);
});

test('the per-step ledger series keeps every row and the min_expected residual', () => {
  const ledger = createCosimLedger();
  ledger.record(1, terms({ min_expected: 5 }));
  ledger.record(2, terms({ departed: 4, arrived: 2, min_expected: 1 }));
  // test fixture: 6 trips scheduled. Residual = min_expected - (sumo_tracked + in_handover + scheduled - departed).
  const series = ledgerSeries(ledger.records, { trips_scheduled: 6 });
  assert.deepEqual(series.columns, ['step', 'departed', 'arrived', 'removed', 'sumo_tracked', 'junction_held', 'in_handover', 'junction_active',
    'junction_pending', 'min_expected']);
  assert.deepEqual(series.rows, [[1, 3, 1, 0, 1, 1, 0, 1, 0, 5], [2, 4, 2, 0, 1, 1, 0, 1, 0, 1]]);
  assert.deepEqual(series.min_expected_residual, { min: -2, max: 1, note: series.min_expected_residual.note });
  assert.equal(series.identity_failures, 0);
});

test('the per-step ledger series recounts failing identities on hand-built rows (Task 14 r-m2)', () => {
  // test fixture, not a model value: hand-built rows; the live ledger would throw on rows 2 and 3, so they bypass record().
  const ok = { step: 1, departed: 3, arrived: 1, removed: 0, sumo_tracked: 1, junction_held: 1, in_handover: 0, junction_active: 1,
    junction_pending: 0, min_expected: 2 };
  const departedOff = { ...ok, step: 2, departed: 4 }; // departed off by one
  const heldOff = { ...ok, step: 3, junction_pending: 1 }; // junction_held 1 != junction_active 1 + junction_pending 1
  const series = ledgerSeries([ok, departedOff, heldOff], { trips_scheduled: 6 });
  assert.equal(series.identity_failures, 2);
  assert.equal(series.rows.length, 3);
  assert.equal(ledgerSeries([ok], { trips_scheduled: 6 }).identity_failures, 0);
});

test('min_expected is recorded but never checked', () => {
  const ledger = createCosimLedger();
  // test fixture: values that contradict the identity's in-net count; none of them throws.
  for (const [step, min_expected] of [[1, 0], [2, 999], [3, 1]]) ledger.record(step, terms({ min_expected }));
  assert.deepEqual(ledger.records.map((r) => r.min_expected), [0, 999, 1]);
  assert.equal(ledger.violations().length, 0);
  assert.equal(ledger.steps, 3);
});

test('a teleport throws', () => {
  // TraCI "Simulation Value Retrieval" (v1_28_0): number of vehicles that start to teleport, id 0x75 (provenance.md).
  assert.equal(STARTING_TELEPORT_NUMBER, 0x75);
  assert.doesNotThrow(() => assertTeleportFree(0, 7));
  assert.throws(() => assertTeleportFree(1, 7), /step 7: 1 SUMO vehicle\(s\) started to teleport/);
  assert.throws(() => assertTeleportFree(undefined, 7), /teleport count/);
});

test('step alignment rejects a 1 s SUMO step', () => {
  // spec §3.4: both sides step 0.1 s; the sumo executable's default --step-length is 1 s (spec §7.1), so it must be set.
  assert.doesNotThrow(() => assertStepAlignment({ sumo_step_s: 0.1, junction_step_ns: 100_000_000 }));
  assert.throws(() => assertStepAlignment({ sumo_step_s: 1, junction_step_ns: 100_000_000 }), /SUMO step 1 s.*0\.1 s/);
  assert.throws(() => assertStepAlignment({ sumo_step_s: 0.1, junction_step_ns: 1_000_000_000 }), /Junction step 1000000000 ns.*100000000 ns/);
});

test('percentiles of a known sample', () => {
  const sample = Array.from({ length: 100 }, (_, i) => 100 - i); // 100, 99, ..., 1 (test fixture)
  assert.deepEqual(summarizeStepTimes(sample), { p50: 50, p95: 95, p99: 99, n: 100 });
  assert.deepEqual(summarizeStepTimes([4]), { p50: 4, p95: 4, p99: 4, n: 1 });
  assert.deepEqual(summarizeStepTimes([]), { p50: null, p95: null, p99: null, n: 0 });
  assert.throws(() => summarizeStepTimes([1, NaN]), /finite/);
});

test('the timing block reports each part and bins steps by the SUMO vehicle count', () => {
  // test fixture, not a model value: four steps, two with 10 SUMO vehicles and two with 60.
  const row = (sumo_vehicles, advance_ms, junction_ms, ledger_ms) => ({ sumo_vehicles, advance_ms, junction_ms, ledger_ms, total_ms: advance_ms + junction_ms + ledger_ms });
  const t = summarizeTimings([row(10, 1, 2, 0.5), row(60, 3, 4, 0.5), row(12, 2, 2, 0.5), row(61, 1, 8, 0.5)]);
  assert.equal(t.unit, 'ms');
  assert.deepEqual(t.advance_sumo, { p50: 1, p95: 3, p99: 3, n: 4 });
  assert.deepEqual(t.step_junction, { p50: 2, p95: 8, p99: 8, n: 4 });
  assert.deepEqual(t.ledger, { p50: 0.5, p95: 0.5, p99: 0.5, n: 4 });
  assert.deepEqual(t.by_sumo_vehicles.map((b) => [b.sumo_vehicles, b.n, b.total_ms.p95]), [[[0, 50], 2, 4.5], [[50, 100], 2, 9.5]]);
});

// ---------------------------------------------------------------------------------------------------------------
// Window cuts. Exit x1 at 1500 on two lanes: decel-x1 [1330, 1500], ramp-x1 [1500, 1650], req-x1-1 on through-1 -> through-0 over
// [1015, 1330], req-x1-0 on through-0 -> decel-x1 over [1400, 1500].

const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const exitX1 = { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1500, ...RAMP };
const entranceE1 = { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 300, ramp_lanes: 1, ...RAMP };
const template = (elements = [exitX1]) => buildFreewayTemplate({ mainline: MAIN, elements, vehicle_types: ['car'], markings: { dashed: [[0, 2000]] } });
const laneOf = (t, id) => t.map.lanes.find((l) => l.id === id);
const close = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

test('a window cut clips lanes and marks entry and exit lanes', () => {
  const full = template();
  const w = cutFreewayWindow(full, { from_m: 600, to_m: 1600 });
  assert.doesNotThrow(() => validateMap(w.map));
  for (const l of w.map.lanes) assert.doesNotThrow(() => validateCenterlineProfile(l), l.id);
  const split = 1600 - WINDOW_EXIT_PIECE_M;
  // A lane crossing both bounds is split into an entry piece and an exit piece joined by successors.
  assert.deepEqual(w.map.lanes.map((l) => l.id).sort(), ['decel-x1', 'ramp-x1', 'through-0@in', 'through-0@out', 'through-1@in', 'through-1@out']);
  assert.deepEqual(laneOf(w, 'through-0@in').successors, ['through-0@out']);
  assert.deepEqual(laneOf(w, 'through-0@out').successors, []);
  assert.deepEqual(laneOf(w, 'decel-x1').successors, ['ramp-x1']);
  assert.deepEqual(laneOf(w, 'ramp-x1').successors, []);
  assert.deepEqual(laneOf(w, 'through-1@in').reference_s_m, [600, split]);
  assert.deepEqual(laneOf(w, 'through-1@out').reference_s_m, [split, 1600]);
  assert.deepEqual(laneOf(w, 'ramp-x1').reference_s_m, [1500, 1600]);
  // Clipped geometry sits on the original lane: the straight mainline's x is the reference station here.
  assert.ok(close(laneOf(w, 'through-0@in').centerline_m[0][0], 600));
  assert.ok(close(laneOf(w, 'through-0@out').centerline_m.at(-1)[0], 1600));
  assert.ok(close(laneOf(w, 'ramp-x1').centerline_m.at(-1)[0], 1600));
  assert.equal(laneOf(w, 'through-0@in').centerline_profile.s_m[0], 0);
  // Entry lanes start at the upstream bound and exit lanes end at the downstream bound.
  assert.deepEqual(w.window.entry_lane_ids, ['through-0@in', 'through-1@in']);
  assert.deepEqual(w.window.exit_lane_ids, ['ramp-x1', 'through-0@out', 'through-1@out']);
  // The cosim lane index sees the same entries and exits, plus the zone-entered deceleration lane as a source (excluded, carry A-2).
  const core = indexCoreMap(w.map);
  assert.deepEqual(core.entries.map((l) => l.id).sort(), ['decel-x1', 'through-0@in', 'through-1@in']);
  assert.deepEqual(core.exits.map((l) => l.id).sort(), ['ramp-x1', 'through-0@out', 'through-1@out']);
  assert.deepEqual(core.interior.isolated, []);
  // Zones are clipped with the lanes: required zones lie wholly inside, on the entry pieces (CorridorWorld plans a required transfer
  // from the start lane); dashed zones are cut at the window bounds and at the exit-piece split.
  const z = new Map(w.map.lane_change_zones.map((row) => [row.id, row]));
  assert.equal(z.get('req-x1-1').source_lane_id, 'through-1@in');
  assert.equal(z.get('req-x1-1').target_lane_id, 'through-0@in');
  assert.ok(close(z.get('req-x1-1').source_s_m[0], 1015 - 600) && close(z.get('req-x1-1').source_s_m[1], 1330 - 600));
  assert.equal(z.get('req-x1-0').source_lane_id, 'through-0@in');
  assert.equal(z.get('req-x1-0').target_lane_id, 'decel-x1');
  assert.deepEqual(z.get('req-x1-0').target_s_m, full.map.lane_change_zones.find((row) => row.id === 'req-x1-0').target_s_m);
  const head = z.get('dash-through-0-through-1-car-0');
  assert.equal(head.source_lane_id, 'through-0@in');
  assert.ok(close(head.source_s_m[0], 0) && close(head.source_s_m[1], 1330 - 600), 'clipped at the upstream bound');
  const dIn = z.get('dash-through-0-through-1-car-1@in');
  const dOut = z.get('dash-through-0-through-1-car-1@out');
  assert.equal(dIn.source_lane_id, 'through-0@in');
  assert.ok(close(dIn.source_s_m[0], 1370 - 600) && close(dIn.source_s_m[1], split - 600));
  assert.equal(dOut.source_lane_id, 'through-0@out');
  assert.equal(dOut.target_lane_id, 'through-1@out');
  assert.ok(close(dOut.source_s_m[0], 0) && close(dOut.source_s_m[1], WINDOW_EXIT_PIECE_M), 'clipped at the downstream bound');
  assert.ok(!z.has('dash-through-0-through-1-car-1'));
  // Sections are clipped and name the pieces.
  assert.deepEqual(w.map.sections.map((s) => [s.start_m, s.end_m]), [[600, 1330], [1330, 1500], [1500, split], [split, 1600]]);
  assert.deepEqual(w.map.sections[0].lane_ids, ['through-0@in', 'through-1@in']);
  assert.deepEqual(w.map.sections[1].lane_ids, ['decel-x1', 'through-0@in', 'through-1@in']);
  assert.deepEqual(w.map.sections[3].lane_ids, ['through-0@out', 'through-1@out']);
  // The exit record follows the pieces, so freewayScenario still finds it.
  assert.deepEqual(w.lowering.exits, [{ id: 'x1', ramp_lane_id: 'ramp-x1', lane0_lane_id: 'through-0@in', chain_lane_ids: ['through-1@in', 'through-0@in'] }]);
  const net = createLaneNetwork(w.map);
  assert.ok(net.findRoute('through-0@in', 'through-0@out', 'car'));
  // The source template is unchanged.
  assert.deepEqual(laneOf(full, 'through-0').reference_s_m, [0, 2000]);
  // The hotspot scenario carries the boundary keys of cosim/synthetic-live.test.mjs:157.
  const sc = hotspotScenario(w, { duration_ticks: 10, seed: 1 });
  assert.deepEqual(sc.manifest.closed_loop, BOUNDARY_CLOSED_LOOP);
  assert.deepEqual(BOUNDARY_CLOSED_LOOP, { model: 'lane-following-v1', external_flow: true, boundary_exchange: 'synchronous-v1' });
  assert.deepEqual(sc.arrivals, []);
  // Bounds outside the mainline or too short for the exit piece are rejected.
  assert.throws(() => cutFreewayWindow(full, { from_m: -1, to_m: 500 }), /inside the mainline/);
  assert.throws(() => cutFreewayWindow(full, { from_m: 100, to_m: 100 + WINDOW_EXIT_PIECE_M }), /longer than the 25 m exit piece/);
});

test('a window that splits a required zone throws', () => {
  const full = template();
  // The upstream bound at 1200 falls inside req-x1-1 [1015, 1330].
  assert.throws(() => cutFreewayWindow(full, { from_m: 1200, to_m: 1600 }), /^Error: window cuts required zone req-x1-1$/);
  // The exit-piece split also cuts a required zone that ends at the bound: on three lanes req-x1-2 spans [700, 1015], and the split
  // of [100, 1015] is at 990.
  const three = buildFreewayTemplate({ mainline: { ...MAIN, lanes: 3 }, elements: [exitX1], vehicle_types: ['car'] });
  assert.throws(() => cutFreewayWindow(three, { from_m: 100, to_m: 1015 }), /^Error: window cuts required zone req-x1-2$/);
  // The downstream bound at 1250 falls inside it too.
  assert.throws(() => cutFreewayWindow(full, { from_m: 100, to_m: 1250 }), /^Error: window cuts required zone req-x1-1$/);
});

test('a window bound inside an acceleration or deceleration lane throws (carry A-2)', () => {
  // A boundary hand-in places the vehicle at its projected front on the entry lane (cosim/bridge.mjs #arrival), never through
  // freewayScenario's ban (research/freeway-template.mjs:772). A bound inside an added lane would make that lane an entry or exit.
  assert.throws(() => cutFreewayWindow(template(), { from_m: 1350, to_m: 1900 }),
    /^Error: window bound at 1350 cuts deceleration lane decel-x1; a boundary hand-in cannot start on an added lane \(freeway-template\.mjs:772\)$/);
  assert.throws(() => cutFreewayWindow(template(), { from_m: 600, to_m: 1450 }), /window bound at 1450 cuts deceleration lane decel-x1/);
  const withEntrance = template([entranceE1]);
  assert.throws(() => cutFreewayWindow(withEntrance, { from_m: 400, to_m: 1000 }), /window bound at 400 cuts acceleration lane accel-e1/);
});

test('a window bound on an element station or seam throws', () => {
  // The decel taper start (1330), the exit nose (1500), the entrance nose (300) and the end-merge seam of accel-e1 (515).
  const onStation = (S, where, role, id) => new RegExp(`^Error: window bound at ${S} is on the ${where} of ${role} lane ${id}`);
  assert.throws(() => cutFreewayWindow(template(), { from_m: 1330, to_m: 1600 }), onStation(1330, 'start', 'deceleration', 'decel-x1'));
  assert.throws(() => cutFreewayWindow(template(), { from_m: 600, to_m: 1500 }), onStation(1500, 'end', 'deceleration', 'decel-x1'));
  assert.throws(() => cutFreewayWindow(template([entranceE1]), { from_m: 200, to_m: 515 }), onStation(515, 'end', 'acceleration', 'accel-e1'));
  assert.throws(() => cutFreewayWindow(template([entranceE1]), { from_m: 300, to_m: 1000 }), onStation(300, 'start', 'acceleration', 'accel-e1'));
  // A deceleration lane wholly inside a window is entered by zones: it is never listed as an entry lane.
  const w = cutFreewayWindow(template(), { from_m: 600, to_m: 1600 });
  assert.ok(!w.window.entry_lane_ids.includes('decel-x1'));
});

test('a bound on an added lane that lies wholly outside the window is accepted (Task 14 r-m1)', () => {
  // The cut drops such a lane, so its start or end at the bound is harmless: from_m at the exit nose (decel-x1 ends there, upstream)
  // and from_m at the end-merge seam (accel-e1 ends there, upstream).
  const nose = cutFreewayWindow(template(), { from_m: 1500, to_m: 1600 });
  assert.doesNotThrow(() => validateMap(nose.map));
  assert.ok(!nose.map.lanes.some((l) => l.id === 'decel-x1'));
  const seam = cutFreewayWindow(template([entranceE1]), { from_m: 515, to_m: 1000 });
  assert.doesNotThrow(() => validateMap(seam.map));
  assert.ok(!seam.map.lanes.some((l) => l.id === 'accel-e1'));
  // to_m at the decel taper start (decel-x1 starts there, downstream) passes the station rule, but the 25 m exit piece [1305, 1330]
  // splits req-x1-1 [1015, 1330], which ends at that taper start (R30), so the required-zone rule still refuses the window.
  assert.throws(() => cutFreewayWindow(template(), { from_m: 600, to_m: 1330 }), /^Error: window cuts required zone req-x1-1$/);
  assert.doesNotThrow(() => cutFreewayWindow(template(), { from_m: 600, to_m: 1600 }));
});

test('a window cannot contain or touch a dead-end entrance (F0-T14f)', () => {
  // ramp-e1 is one lane [150, 515], nose 300, with no successor: never a boundary entry (cosim/lane-map.mjs:25-28).
  const deadEnd = buildFreewayTemplate({ mainline: MAIN, elements: [entranceE1], vehicle_types: ['car'] }, { acceleration_lane: 'dead-end' });
  const msg = /^Error: window \[\d+, \d+\] touches dead-end entrance lane ramp-e1 \[150, 515\]; F0 windows cannot contain or touch a dead-end entrance: a lane with no successor is never a boundary entry \(cosim\/lane-map\.mjs:25-28\)$/;
  assert.throws(() => cutFreewayWindow(deadEnd, { from_m: 200, to_m: 1000 }), msg); // a bound on the pre-nose ramp stub
  assert.throws(() => cutFreewayWindow(deadEnd, { from_m: 400, to_m: 1000 }), msg); // a bound on the parallel part
  assert.throws(() => cutFreewayWindow(deadEnd, { from_m: 100, to_m: 1000 }), msg); // the lane wholly inside
  assert.throws(() => cutFreewayWindow(deadEnd, { from_m: 515, to_m: 1000 }), msg); // touching its end
  assert.doesNotThrow(() => cutFreewayWindow(deadEnd, { from_m: 600, to_m: 1000 }));
});

test('a merge seam whose hold the upstream bound cuts throws', () => {
  // test fixture: the template's hold is 35 m, inside accel-e1, so the A-2 bound rule fires first in every real template. A hold
  // widened to 400 m reaches past the bound at 200 and exercises the guard.
  const t = template([entranceE1]);
  const wide = { ...t, map: { ...t.map, merge_zones: t.map.merge_zones.map((z) => ({ ...z, hold_distance_m: 400 })) } };
  assert.throws(() => cutFreewayWindow(wide, { from_m: 200, to_m: 1000 }), /^Error: window cuts the merge hold of the seam at 515$/);
  assert.doesNotThrow(() => cutFreewayWindow(t, { from_m: 200, to_m: 1000 }));
});

test('the probe hands in only on the entry lanes at the upstream bound', () => {
  // The cosim lane index lists the zone-entered decel-x1 as a source; the hand-in filter drops it (carry A-2).
  const w = cutFreewayWindow(template(), { from_m: 600, to_m: 1600 });
  const table = { entryBySumoLane: new Map([['E0_0', ['through-0@in']], ['E0_1', ['through-1@in']], ['E3_0', ['decel-x1']], ['E3_1', ['decel-x1', 'through-0@in']]]) };
  restrictHandIn(table, w);
  assert.deepEqual([...table.entryBySumoLane], [['E0_0', ['through-0@in']], ['E0_1', ['through-1@in']], ['E3_1', ['through-0@in']]]);
});

test('a window lane that starts or ends inside the window throws', () => {
  // The exit ramp ends at 1650: its vehicles would leave the network inside the window, with no SUMO lane to receive them.
  assert.throws(() => cutFreewayWindow(template(), { from_m: 600, to_m: 1700 }),
    /^Error: window lane ramp-x1 ends at 1650 inside the window with no successor; exit lanes must end at the window bound$/);
  // The end-merge entrance ramp starts at 150 inside [100, 1000]: SUMO would depart its vehicles inside the window.
  assert.throws(() => cutFreewayWindow(template([entranceE1]), { from_m: 100, to_m: 1000 }),
    /^Error: window lane ramp-e1 starts at 150 inside the window with no predecessor; entry lanes must start at the window bound$/);
  // A window that starts inside the ramp stub is fine: the ramp is an entry lane at the bound.
  const w = cutFreewayWindow(template([entranceE1]), { from_m: 200, to_m: 1000 });
  assert.deepEqual(w.window.entry_lane_ids, ['ramp-e1', 'through-0', 'through-1@in']);
  assert.deepEqual(w.map.merge_zones, [{ target_lane_id: 'through-0.1', approach_lane_ids: ['through-0', 'accel-e1'], hold_distance_m: 35 }]);
});

test('a window hotspot resets in CorridorWorld and carries a car from its entry lane to the exit ramp', () => {
  const w = cutFreewayWindow(template(), { from_m: 600, to_m: 1600 });
  const world = new CorridorWorld();
  world.reset(hotspotScenario(w, { duration_ticks: 900, seed: 1 }));
  // test fixture, not a model value: a car on lane 1 bound for the exit ramp, two required transfers.
  const arrival = { id: 'c1', type: 'car', start_lane_id: 'through-1@in', end_lane_id: 'ramp-x1', entry_front_s_m: 5, entry_speed_mps: 20, desired_mps: 25 };
  const plan = world.planBoundaryArrival(arrival);
  assert.deepEqual(plan.required_lane_change_zone_ids, ['req-x1-1', 'req-x1-0']);
  let exited = null;
  for (let tick = 1; tick <= 900 && !exited; tick += 1) {
    const frame = world.step({ target_tick: tick, ...(tick === 1 && { arrivals: [arrival] }) });
    exited = frame.boundary.exited.find((row) => row.id === 'c1') ?? null;
  }
  assert.ok(exited, 'the car leaves the window');
  assert.equal(exited.lane_id, 'ramp-x1');
});

test('more than one hotspot is reported unsupported', () => {
  assert.deepEqual(hotspotSupport(1), { hotspots: 1, supported: true });
  const two = hotspotSupport(2);
  assert.equal(two.supported, false);
  assert.match(two.reason, /cosim\/boundary-transport\.mjs/);
  assert.throws(() => hotspotSupport(0), /positive integer/);
  // F0-T14c: an unsupported count makes the probe exit 2, after the report is written.
  const ok = { passed: true, hotspots: [{ hotspots: 1, supported: true }], runs: [{ passed: true }] };
  assert.equal(probeExitCode(ok), 0);
  assert.equal(probeExitCode({ ...ok, hotspots: [...ok.hotspots, two] }), 2);
  assert.equal(probeExitCode({ ...ok, runs: [{ passed: false }] }), 2);
  assert.equal(probeExitCode({ ...ok, runs: [] }), 2);
});

test('a collision, or a missing or unparsable collision file, fails the run (F0-T14e)', () => {
  const head = '<?xml version="1.0" encoding="UTF-8"?>\n<!-- <collision-output value="collisions.xml"/> -->\n';
  assert.deepEqual(countCollisions(`${head}<collisions>\n</collisions>\n`), { count: 0, first: [] });
  const one = countCollisions(`${head}<collisions>\n    <collision time="12.30" type="collision" lane="E0_1" pos="8.2" collider="a" victim="b"/>\n</collisions>\n`);
  assert.deepEqual(one, { count: 1, first: [{ time: '12.30', type: 'collision', lane: 'E0_1', collider: 'a', victim: 'b' }] });
  assert.equal(countCollisions(null), null); // missing
  assert.equal(countCollisions(`${head}<collisions>\n    <collision time="1"`), null); // truncated
  assert.equal(countCollisions('not xml'), null);
  // test fixture: a run that finished its steps with one handover each way.
  const base = { error: null, steps_recorded: 10, steps: 10, handovers: { sumo_to_junction: 1, junction_to_sumo: 1 } };
  assert.equal(runPassed({ ...base, collisions: { count: 0, first: [] } }), true);
  assert.equal(runPassed({ ...base, collisions: one }), false);
  assert.equal(runPassed({ ...base, collisions: null }), false);
  assert.equal(runPassed({ ...base, collisions: { count: 0, first: [] }, handovers: { sumo_to_junction: 1, junction_to_sumo: 0 } }), false);
});

test('a second hand-in of the same SUMO vehicle throws', () => {
  // OneWayBridge numbers a vehicle's later trips "sumo:<id>~<n>" (cosim/bridge.mjs tripId); in the probe road that is a re-entry.
  assert.doesNotThrow(() => assertNoReentry([{ id: 'sumo:f0-1' }, { id: 'sumo:f1-2' }], 5));
  assert.throws(() => assertNoReentry([{ id: 'sumo:f0-1~2' }], 9), /^Error: step 9: SUMO vehicle f0-1 was handed to Junction a second time \(sumo:f0-1~2\)/);
});

test('a window is cut only from a buildable template (final-review m-5)', () => {
  // As the runner does (check.buildable === true): false and "unknown" are refused.
  const t = template();
  assert.equal(t.check.buildable, true);
  for (const buildable of [false, 'unknown']) {
    assert.throws(() => cutFreewayWindow({ ...t, check: { ...t.check, buildable } }, { from_m: 600, to_m: 1600 }),
      /^Error: Invalid freeway window: the template is not buildable \(check\.buildable is (false|"unknown")\)$/);
  }
});
