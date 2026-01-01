// Task 5 (G12 F0): the lane-permission layer. Expected values come from spec §6.3 and §6.6 (F-06, F-26, F-27), never from the module under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutFreewayElements } from './freeway-elements.mjs';
import {
  PERMISSION_CLASSES,
  legalDefaultPermissions,
  lowerAllowedTypes,
  resolveStaticPermissions,
  validatePermissionLayer
} from './freeway-permissions.mjs';

const three = [{ id: 'L0', index: 0, role: 'through' }, { id: 'L1', index: 1, role: 'through' }, { id: 'L2', index: 2, role: 'through' }]; // test fixture, not a model value
const valueOf = (resolved, lane, cls) => resolved.get(lane).get(cls).value;

test('the class list is the R23 list', () => {
  assert.deepEqual(PERMISSION_CLASSES, ['car', 'heavy_vehicle', 'articulated_vehicle', 'bus', 'motorcycle', 'heavy_motorcycle']);
});

test('legal defaults on a three-lane freeway', () => {
  const resolved = resolveStaticPermissions(legalDefaultPermissions({ lanes: three, road_kind: 'freeway' }));
  for (const big of ['heavy_vehicle', 'articulated_vehicle', 'bus']) {
    assert.deepEqual(['L0', 'L1', 'L2'].map((l) => valueOf(resolved, l, big)), ['allowed', 'overtake_only', 'prohibited'], big);
  }
  for (const l of ['L0', 'L1', 'L2']) {
    assert.equal(valueOf(resolved, l, 'car'), 'allowed');
    assert.equal(valueOf(resolved, l, 'motorcycle'), 'prohibited');
    assert.equal(valueOf(resolved, l, 'heavy_motorcycle'), 'prohibited'); // freeway: only an announced section opens it
    assert.equal(resolved.get(l).get('car').source, 'legal_default');
  }
});

test('on an expressway a heavy motorcycle is allowed like a car', () => {
  const resolved = resolveStaticPermissions(legalDefaultPermissions({ lanes: three, road_kind: 'expressway' }));
  for (const l of ['L0', 'L1', 'L2']) {
    assert.equal(valueOf(resolved, l, 'heavy_motorcycle'), 'allowed');
    assert.equal(valueOf(resolved, l, 'motorcycle'), 'prohibited');
  }
});

test('shoulders are prohibited for every class, and ramp-type lanes follow through lane 0', () => {
  const lanes = [...three, { id: 'S', index: 3, role: 'shoulder' }, { id: 'A', index: 0, role: 'acceleration' }, { id: 'D', index: 0, role: 'deceleration' }, { id: 'X', index: 0, role: 'auxiliary' }, { id: 'C', index: 3, role: 'climbing' }, { id: 'R', index: 0, role: 'ramp' }]; // test fixture, not a model value
  const resolved = resolveStaticPermissions(legalDefaultPermissions({ lanes, road_kind: 'freeway' }));
  for (const c of PERMISSION_CLASSES) assert.equal(valueOf(resolved, 'S', c), 'prohibited', c);
  for (const l of ['A', 'D', 'X', 'C', 'R']) {
    for (const c of PERMISSION_CLASSES) assert.equal(valueOf(resolved, l, c), valueOf(resolved, 'L0', c), `${l}/${c}`);
  }
  assert.equal(valueOf(resolved, 'A', 'heavy_vehicle'), 'allowed');
});

test('legal default input is validated', () => {
  assert.throws(() => legalDefaultPermissions({ lanes: three, road_kind: 'street' }), /road_kind/);
  assert.throws(() => legalDefaultPermissions({ lanes: [{ id: 'L0', index: 0, role: 'median' }], road_kind: 'freeway' }), /Unknown lane role: median/);
  assert.throws(() => legalDefaultPermissions({ lanes: [three[0], { ...three[1], id: 'L0' }], road_kind: 'freeway' }), /Duplicate lane id: L0/);
  assert.throws(() => legalDefaultPermissions({ lanes: [{ id: 'L0', index: -1, role: 'through' }], road_kind: 'freeway' }), /index/);
});

test('posted overrides legal default, temporary overrides posted', () => {
  const base = legalDefaultPermissions({ lanes: three, road_kind: 'freeway' });
  const posted = { lane_id: 'L2', vehicle_class: 'heavy_vehicle', value: 'allowed', source: 'posted' };
  let resolved = resolveStaticPermissions([...base, posted]);
  assert.equal(valueOf(resolved, 'L2', 'heavy_vehicle'), 'allowed');
  assert.equal(resolved.get('L2').get('heavy_vehicle').source, 'posted');
  assert.equal(valueOf(resolved, 'L1', 'heavy_vehicle'), 'overtake_only');
  const temporary = { lane_id: 'L2', vehicle_class: 'heavy_vehicle', value: 'prohibited', source: 'temporary', no_change: ['left'] };
  resolved = resolveStaticPermissions([temporary, posted, ...base]); // order of the entries does not matter
  assert.equal(valueOf(resolved, 'L2', 'heavy_vehicle'), 'prohibited');
  assert.equal(resolved.get('L2').get('heavy_vehicle').source, 'temporary');
  assert.deepEqual([...resolved.get('L2').get('heavy_vehicle').no_change], ['left']);
  assert.ok(resolved.get('L2').get('car').no_change instanceof Set);
  assert.equal(resolved.get('L2').get('car').no_change.size, 0);
});

test('conflicting entries at the same priority are rejected', () => {
  const a = { lane_id: 'L1', vehicle_class: 'bus', value: 'allowed', source: 'posted' };
  assert.throws(() => resolveStaticPermissions([a, { ...a, value: 'prohibited' }]), /^Error: Conflicting permission entries: L1\/bus\/posted$/);
  assert.throws(() => resolveStaticPermissions([a, { ...a, no_change: ['right'] }]), /Conflicting permission entries: L1\/bus\/posted/);
  assert.throws(() => resolveStaticPermissions([{ ...a, source: 'temporary', no_change: ['left'] }, { ...a, source: 'temporary', no_change: ['right'] }]), /Conflicting permission entries: L1\/bus\/temporary/);
  // an identical repeat, and the same no_change in another order, is not a conflict
  resolveStaticPermissions([{ ...a, no_change: ['left', 'right'] }, { ...a, no_change: ['right', 'left'] }, { ...a, no_change: ['left', 'right'] }]);
  // different sources never conflict
  resolveStaticPermissions([a, { ...a, value: 'prohibited', source: 'legal_default' }]);
});

test('a time window is not static here but is valid data', () => {
  const win = { lane_id: 'L1', vehicle_class: 'car', value: 'prohibited', source: 'temporary', window: { from_tick: 100, until_tick: 200 } };
  assert.throws(() => resolveStaticPermissions([win]), { message: 'Time-windowed permissions are not static (F-24/F-26 windows land later)' });
  validatePermissionLayer([win], ['L0', 'L1']);
  assert.throws(() => validatePermissionLayer([{ ...win, window: { from_tick: 200, until_tick: 100 } }], ['L1']), /window/);
  assert.throws(() => validatePermissionLayer([{ ...win, window: { from_tick: 1.5, until_tick: 100 } }], ['L1']), /window/);
});

test('validatePermissionLayer rejects malformed entries', () => {
  const ok = { lane_id: 'L1', vehicle_class: 'car', value: 'allowed', source: 'posted' };
  validatePermissionLayer([ok, { ...ok, vehicle_class: 'bus', no_change: ['left', 'right'] }], ['L1']);
  assert.throws(() => validatePermissionLayer([{ ...ok, lane_id: 'Z' }], ['L1']), /Unknown lane in permission entry: Z/);
  assert.throws(() => validatePermissionLayer([{ ...ok, vehicle_class: 'truck' }], ['L1']), /Unknown vehicle class: truck/);
  assert.throws(() => validatePermissionLayer([{ ...ok, value: 'maybe' }], ['L1']), /Invalid permission value: maybe/);
  assert.throws(() => validatePermissionLayer([{ ...ok, source: 'guess' }], ['L1']), /Invalid permission source: guess/);
  assert.throws(() => validatePermissionLayer([{ ...ok, no_change: ['up'] }], ['L1']), /no_change/);
  assert.throws(() => validatePermissionLayer([{ ...ok, no_change: ['left', 'left'] }], ['L1']), /no_change/);
  assert.throws(() => validatePermissionLayer([ok, { ...ok, value: 'prohibited' }], ['L1']), /Conflicting permission entries: L1\/car\/posted/);
  // the same lane, class and source in two different windows is not a conflict
  const w = (a, b, value) => ({ ...ok, value, source: 'temporary', window: { from_tick: a, until_tick: b } });
  validatePermissionLayer([w(0, 10, 'allowed'), w(10, 20, 'prohibited')], ['L1']); // half-open: tick 10 belongs to the second only
  assert.throws(() => validatePermissionLayer([ok, { ...ok, lane_id: undefined }], ['L1']), /lane_id/);
});

test('overlapping windows with different values conflict, and so does a window against an unwindowed entry (F0-T5c)', () => {
  const base = { lane_id: 'L1', vehicle_class: 'car', source: 'temporary' };
  const w = (a, b, value, extra = {}) => ({ ...base, value, window: { from_tick: a, until_tick: b }, ...extra });
  const msg = /^Error: Conflicting permission entries: L1\/car\/temporary$/;
  assert.throws(() => validatePermissionLayer([w(0, 20, 'allowed'), w(10, 30, 'prohibited')], ['L1']), msg);
  assert.throws(() => validatePermissionLayer([w(10, 30, 'prohibited'), w(0, 20, 'allowed')], ['L1']), msg);
  assert.throws(() => validatePermissionLayer([w(0, 20, 'allowed'), w(0, 20, 'allowed', { no_change: ['left'] })], ['L1']), msg);
  assert.throws(() => validatePermissionLayer([{ ...base, value: 'allowed' }, w(5, 6, 'prohibited')], ['L1']), msg);
  assert.throws(() => validatePermissionLayer([w(5, 6, 'prohibited'), { ...base, value: 'allowed' }], ['L1']), msg);
  // overlapping but identical, touching windows, other sources, and other classes are all fine
  validatePermissionLayer([w(0, 20, 'allowed'), w(10, 30, 'allowed')], ['L1']);
  validatePermissionLayer([w(0, 10, 'allowed'), w(10, 30, 'prohibited')], ['L1']);
  validatePermissionLayer([w(0, 20, 'allowed'), w(10, 30, 'prohibited', { source: 'posted' })], ['L1']);
  validatePermissionLayer([w(0, 20, 'allowed'), w(10, 30, 'prohibited', { vehicle_class: 'bus' })], ['L1']);
  validatePermissionLayer([{ ...base, value: 'allowed' }, { ...base, value: 'allowed' }], ['L1']);
});

test('large-vehicle permissions rank through lanes by through_index on a real layout (review I1)', () => {
  const layout = layoutFreewayElements(
    { design_speed_kph: 100, lanes: 3, lane_width_m: 3.5, length_m: 5000, grade_pct: 0, setting: 'rural' }, // test fixture, not a model value
    [{ kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 1000, ramp_lanes: 1, ramp_design_speed_kph: 40 }] // test fixture, not a model value
  );
  const sec = layout.sections.find((x) => x.start_m <= 1050 && 1050 < x.end_m);
  assert.deepEqual(sec.lanes.map((l) => [l.index, l.role, l.through_index]), [[0, 'acceleration', null], [1, 'through', 0], [2, 'through', 1], [3, 'through', 2]]);
  const lanes = sec.lanes.map((l) => ({ id: `s${l.index}`, index: l.index, role: l.role, through_index: l.through_index }));
  const resolved = resolveStaticPermissions(legalDefaultPermissions({ lanes, road_kind: 'freeway' }));
  assert.deepEqual(['s0', 's1', 's2', 's3'].map((l) => valueOf(resolved, l, 'heavy_vehicle')), ['allowed', 'allowed', 'overtake_only', 'prohibited']);
  assert.deepEqual(['s0', 's1', 's2', 's3'].map((l) => valueOf(resolved, l, 'car')), ['allowed', 'allowed', 'allowed', 'allowed']);
  assert.deepEqual(['s0', 's1', 's2', 's3'].map((l) => valueOf(resolved, l, 'motorcycle')), ['prohibited', 'prohibited', 'prohibited', 'prohibited']);
  assert.throws(() => legalDefaultPermissions({ lanes: [{ id: 'x', index: 0, role: 'through', through_index: -1 }], road_kind: 'freeway' }), /through-lane rank/);
});

test('a posted entry opens a heavy motorcycle on an announced freeway section (§2-1 item 1)', () => {
  const entries = [...legalDefaultPermissions({ lanes: three, road_kind: 'freeway' }), { lane_id: 'L0', vehicle_class: 'heavy_motorcycle', value: 'allowed', source: 'posted' }];
  const resolved = resolveStaticPermissions(entries);
  assert.equal(valueOf(resolved, 'L0', 'heavy_motorcycle'), 'allowed');
  assert.equal(valueOf(resolved, 'L1', 'heavy_motorcycle'), 'prohibited');
});

test('lowering keeps run-class order and drops prohibited classes', () => {
  const resolved = resolveStaticPermissions(legalDefaultPermissions({ lanes: three, road_kind: 'freeway' }));
  assert.deepEqual(lowerAllowedTypes(resolved, 'L2', ['car', 'heavy_vehicle']), ['car']);
  assert.deepEqual(lowerAllowedTypes(resolved, 'L1', ['car', 'heavy_vehicle']), ['car', 'heavy_vehicle']); // overtake_only lowers to allowed (R3)
  assert.deepEqual(lowerAllowedTypes(resolved, 'L1', ['heavy_vehicle', 'car']), ['heavy_vehicle', 'car']);
  assert.deepEqual(lowerAllowedTypes(resolved, 'L0', ['motorcycle', 'bus', 'car']), ['bus', 'car']);
  assert.throws(() => lowerAllowedTypes(resolved, 'nope', ['car']), /Unknown lane: nope/);
  assert.throws(() => lowerAllowedTypes(resolved, 'L0', ['car', 'tram']), /No permission for class tram on lane L0/);
});

test('lowering returns an empty array when every run class is prohibited', () => {
  const lanes = [...three, { id: 'S', index: 3, role: 'shoulder' }]; // test fixture, not a model value
  const resolved = resolveStaticPermissions(legalDefaultPermissions({ lanes, road_kind: 'freeway' }));
  assert.deepEqual(lowerAllowedTypes(resolved, 'S', ['car', 'heavy_vehicle']), []);
  assert.deepEqual(lowerAllowedTypes(resolved, 'L0', ['motorcycle']), []);
  assert.ok(Array.isArray(lowerAllowedTypes(resolved, 'S', ['car'])));
  assert.deepEqual(lowerAllowedTypes(resolved, 'L0', []), []);
});

test('heavy_motorcycle is skipped when the run has no such class', () => {
  const resolved = resolveStaticPermissions(legalDefaultPermissions({ lanes: three, road_kind: 'expressway' }));
  assert.deepEqual(lowerAllowedTypes(resolved, 'L0', ['car', 'heavy_vehicle']), ['car', 'heavy_vehicle']);
  assert.ok(!lowerAllowedTypes(resolved, 'L0', ['car', 'heavy_vehicle']).includes('heavy_motorcycle'));
  assert.deepEqual(lowerAllowedTypes(resolved, 'L0', ['car', 'heavy_motorcycle']), ['car', 'heavy_motorcycle']);
});
