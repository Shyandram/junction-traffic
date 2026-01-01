// v0.4 T5b (plan 2026-12-08-v04-freeway-cpp.md Task 5 review and probe findings): missed exits for every transfer class (V-08, X3), the lane_drop
// clearance check and the lane_drop taper. Every number is a test fixture or is read from the design code (規範 4.3.5, spec §5.2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DESIGN_CODE, laneWidthRange } from './freeway-design-code.mjs';
import { buildFreewayTemplate, freewayScenario } from './freeway-template.mjs';

const VD = DESIGN_CODE['3.4'].rows.map((r) => r[0]).find((v) => v === 100);
const MAIN = { design_speed_kph: VD, lanes: 3, length_m: 2000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: VD / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const EXIT = { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1500, ...RAMP };
const ENTRANCE = { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 300, ramp_lanes: 1, ...RAMP };
const drop = (at_m) => ({ kind: 'lane_drop', id: 'd1', at_m });
const TAPER_M = (VD / 2) * laneWidthRange(VD).min; // 規範 4.3.5: Vd/2 : 1 times the lane width
const row = (id, type, start_lane_id, end_lane_id, tick = 1) => ({ id, tick, type, start_lane_id, end_lane_id, desired_mps: 25, entry_speed_mps: 15 });
const ALL = ['car', 'bus', 'heavy_vehicle'];
const params = (elements, types = ALL, main = {}) => ({ mainline: { ...MAIN, ...main }, elements, vehicle_types: types });
const scenario = (template, arrivals) => freewayScenario(template, { arrivals, duration_ticks: 600, seed: 1 });

test('v04 T5b missed exit: a through-lane arrival bound for an exit carries its own lane as the continuation inside a freeway block', () => {
  // R31 (docs/superpowers/plans/2026-11-27-g12-f0.md): arrivals bound for an exit with a mainline continuation carry missed_exit_end_lane_id (C-173, G12-D8).
  // One lane id per through lane (the F0 lane-id rule) makes the continuation past the exit the lane the vehicle already holds.
  const template = buildFreewayTemplate(params([EXIT]), { acceleration_lane: 'dead-end', class_lane_changes: 'on' });
  const { arrivals } = scenario(template, [
    row('b1', 'bus', 'through-1', 'ramp-x1'), row('h2', 'heavy_vehicle', 'through-2', 'ramp-x1'),
    row('c1', 'car', 'through-1', 'ramp-x1'), row('c2', 'car', 'through-2', 'ramp-x1'),
    row('c0', 'car', 'through-0', 'ramp-x1'), row('t1', 'car', 'through-1', 'through-1')
  ]);
  const byId = Object.fromEntries(arrivals.map((a) => [a.id, a]));
  assert.equal(byId.b1.missed_exit_end_lane_id, 'through-1');
  assert.equal(byId.h2.missed_exit_end_lane_id, 'through-2');
  assert.equal(byId.c1.missed_exit_end_lane_id, 'through-1');
  assert.equal(byId.c2.missed_exit_end_lane_id, 'through-2');
  // Lane 0 also needs a transfer, into the deceleration lane. An arrival that needs none has no continuation.
  assert.equal(byId.c0.missed_exit_end_lane_id, 'through-0');
  assert.equal(Object.hasOwn(byId.t1, 'missed_exit_end_lane_id'), false);
});

test('v04 T5b missed exit: a template without a freeway block keeps its arrivals unchanged (the F0 pins carry such arrivals)', () => {
  const template = buildFreewayTemplate(params([EXIT], ['car']), { acceleration_lane: 'dead-end' });
  const { arrivals, manifest } = scenario(template, [row('c1', 'car', 'through-1', 'ramp-x1')]);
  assert.equal(Object.hasOwn(manifest.closed_loop, 'freeway'), false);
  assert.equal(Object.hasOwn(arrivals[0], 'missed_exit_end_lane_id'), false);
  // A caller-supplied freeway block is a freeway package too.
  const block = freewayScenario(template, { arrivals: [row('c1', 'car', 'through-1', 'ramp-x1')], duration_ticks: 600, seed: 1, closed_loop: { freeway: { version: 'g12-v1' } } });
  assert.equal(block.arrivals[0].missed_exit_end_lane_id, 'through-1');
});

test('v04 T5b missed exit: an equivalence template gets none (R31)', () => {
  const eq = buildFreewayTemplate(params([EXIT], ['car']), { acceleration_lane: 'dead-end', class_speed_limits: 'off' }, { equivalence: true });
  assert.equal(Object.hasOwn(scenario(eq, [row('c1', 'car', 'through-1', 'ramp-x1')]).arrivals[0], 'missed_exit_end_lane_id'), false);
});

test('v04 T5b missed exit: a non-car required transfer still needs the switch', () => {
  const template = buildFreewayTemplate(params([EXIT], ['car']), { acceleration_lane: 'dead-end' });
  assert.throws(() => scenario(template, [row('b1', 'bus', 'through-1', 'ramp-x1')]), /not allowed on through-1|car-only until F-01/);
});

test('v04 T5b lane_drop too close to the road end is refused by the layout (no merge outlet clearance since T11a)', () => {
  // T11a: the dropped lane is a dead-end lane, so no merge zone and no outlet clearance; the only bound is the layout's: the taper end is inside the mainline.
  const last = MAIN.length_m - TAPER_M;
  assert.doesNotThrow(() => buildFreewayTemplate(params([drop(last)], ['car'])));
  for (const at of [last + 1, MAIN.length_m]) {
    assert.throws(() => buildFreewayTemplate(params([drop(at)], ['car'])), /d1: taper end .* is outside the mainline/, `at_m ${at}`);
  }
});

test('v04 T5b entrance end-merge keeps the F0-T7d convergence', () => {
  const template = buildFreewayTemplate(params([ENTRANCE], ['car'], { lanes: 2 }), { acceleration_lane: 'end-merge' });
  const accel = template.map.lanes.find((l) => l.id === 'accel-e1');
  const seam = template.lowering.merge_seams[0].station_m;
  const before = accel.centerline_m.filter((p) => p[0] <= seam - 35 + 1e-6);
  assert.ok(before.length >= 2 && before.every((p) => Math.abs(p[1] - before[0][1]) < 1e-9), 'the acceleration lane stays parallel until the last 35 m');
});

test('v04 T5b lane_drop at the last accepted station loads in C++', { skip: !process.env.JUNCTION_CORE_CLI }, async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { writeFreewayPackage } = await import('./freeway-package.mjs');
  const root = await mkdtemp(join(tmpdir(), 'junction-t5b-drop-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const lastOk = MAIN.length_m - TAPER_M;
  const template = buildFreewayTemplate(params([drop(lastOk)], ['car']));
  const sc = freewayScenario(template, { arrivals: [row('c1', 'car', 'through-0', 'through-1')], duration_ticks: 100, seed: 1 });
  await writeFreewayPackage(sc, join(root, 'ok'));
});
