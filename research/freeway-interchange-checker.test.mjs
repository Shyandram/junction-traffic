// G12 F1 Task 3. These are geometry fixtures, not model values.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkInterchange, checkShiftStubs } from './freeway-interchange-checker.mjs';
import { assembleInterchange } from './freeway-interchange.mjs';
import { buildFreewayTemplate } from './freeway-template.mjs';
import { zoneStationPairs } from './freeway-zone-pairs.mjs';
import { reverseConnector } from './freeway-interchange-geometry.mjs';
import { minimumRadius, spiralOmissionRadius } from './freeway-design-code.mjs';

const params = {
  mainline: { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 },
  elements: [], vehicle_types: ['car']
};
const carriageways = [{ id: 'EB', params, placement: { x: 0, y: -1000, z: 0, heading_rad: 0 } }];
const road = (id, endpoints) => ({ id, points_m: endpoints, design_speed_kph: 60, speed_limit_mps: 10, successors: [] });
const fixture = () => ({
  id: 'checker-fixture', carriageways,
  surface: [
    road('in', [[-150, 0, 0], [0, 0, 0]]),
    road('out', [[300, 300, 7], [300, 450, 7]]),
    road('under', [[180, -50, 0], [180, 50, 0]])
  ],
  connectors: [{
    id: 'curve', type: 'direct', turn: 'left', emax: 0.06, design_speed_kph: 60, speed_limit_mps: 60 / 3.6,
    radius_m: 100, spiral_length_m: 45, z_control: [[0, 0], [0.2, 7], [1, 7]],
    from: { surface: 'in', end: 'end' }, to: { surface: 'out', end: 'start' }
  }]
});

test('reports connector design limits and marks a below-minimum radius as a failed row', () => {
  const result = checkInterchange(assembleInterchange(fixture()));
  const rows = result.rows.filter((row) => row.item.startsWith('connector '));
  for (const table of ['3.4', '3.6.1', '3.5.5', '4.3.6', '4.3.6.1']) {
    assert.ok(rows.some((row) => row.table === table), table);
  }
  const radii = rows.filter((row) => row.item === 'connector arc minimum radius');
  assert.ok(radii.length > 0);
  assert.ok(radii.every((row) => row.status === 'fail' && Math.abs(row.value - 100) < 1e-8));
  assert.equal(result.carriageways[0].id, 'EB');
  assert.equal(result.summary.pass + result.summary.fail + result.summary.not_tabulated, result.rows.length);
});

test('reports computed crossing gap while leaving structural vertical clearance not tabulated', () => {
  const result = checkInterchange(assembleInterchange(fixture()));
  const [row] = result.rows.filter(({ item }) => item === 'vertical clearance');
  assert.equal(row.status, 'not_tabulated');
  assert.match(row.cell, /computed gap 7 m/);
});

// G12 F1 Task 14: the shift-stub rows of a two-lane exit (F1-R9, U7, review I-1). Fixtures, not model values: a three-lane Vd 100 carriageway, a V' 60 two-lane
// exit at 1,180 m with a 120 m stub, and the stub shapes of U7.
const twoLane = (shift, over = {}) => ({
  mainline: { design_speed_kph: 100, lanes: 3, length_m: 3800, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 },
  elements: [{ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1180, ramp_length_m: 120, ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6,
    ramp_lanes: 2, ramp_shift: { emax: 0.06, ...shift }, ...over }],
  vehicle_types: ['car']
});
const build = (shift, over) => buildFreewayTemplate(twoLane(shift, over), { acceleration_lane: 'dead-end' }, { lowering: 'f1', zoneStationPairs, reverseConnector });
const byItem = (rows, item) => rows.filter((row) => row.item === `two-lane exit shift ${item}`);

test('the shift stub carries table 3.4 and table 3.6.2 rows; revision 2 cubic would fail them', () => {
  // U7 (c2): R 1,000 m, no spiral, 120 m stub. Table 3.4 at V' 60, emax 0.06 gives 140 m; table 3.6.2 gives 容許最小 500 m and 建議 1,000 m.
  const rows = checkShiftStubs(build({ radius_m: 1000, spiral_length_m: 0 }));
  assert.ok(rows.every((row) => row.item.startsWith('two-lane exit shift ')));
  assert.ok(rows.every((row) => row.element_id.startsWith('x1/shift')));
  assert.equal(minimumRadius(60, 0.06).value, 140);
  assert.deepEqual([spiralOmissionRadius(60).allowed.value, spiralOmissionRadius(60).recommended.value], [500, 1000]);
  for (const [item, limit, table] of [['arc minimum radius', 140, '3.4'], ['spiral omission radius, minimum', 500, '3.6.2'], ['spiral omission radius, recommended', 1000, '3.6.2']]) {
    const found = byItem(rows, item);
    assert.equal(found.length, 2, `${item}: one row per reverse arc`);
    for (const row of found) assert.deepEqual([row.limit, row.table, row.status], [limit, table, 'pass'], item);
    assert.ok(found.every((row) => Math.abs(row.value - 1000) < 1e-6));
  }
  const open = rows.filter((row) => row.status === 'not_tabulated');
  assert.equal(open.length, 1);
  assert.equal(open[0].item, 'two-lane exit shift radius without superelevation');
  assert.match(open[0].cell, /規範 value not read/);
  assert.deepEqual(rows.filter((row) => row.status === 'fail'), []);
  assert.ok(!rows.some((row) => /runoff/.test(row.item)), 'the shift keeps the mainline cross-slope, so there is no runoff row');
  // R 140 m with no spiral still fits in the 120 m stub: the 3.4 row passes at its limit, and both 3.6.2 rows fail. The template is built and reported, not thrown.
  const tight = checkShiftStubs(build({ radius_m: 140, spiral_length_m: 0 }));
  for (const row of byItem(tight, 'arc minimum radius')) assert.deepEqual([row.value, row.limit, row.status], [140, 140, 'pass']);
  for (const item of ['spiral omission radius, minimum', 'spiral omission radius, recommended']) {
    assert.deepEqual(byItem(tight, item).map((row) => row.status), ['fail', 'fail'], item);
  }
  // Revision 2's cubic over 50 m has R 119.05 m (= 50^2 / (6 x 3.5)): modelled as two reverse arcs, it fails both tables.
  const arc = (curvature_per_m) => ({ kind: 'arc', length_m: 25, curvature_per_m });
  const cubic = checkShiftStubs({ map: { lanes: [{ id: 'ramp-x1-0', width_m: 3.5 }] }, lowering: { shift_stubs: [{ element_id: 'x1', lane_ids: ['ramp-x1-0', 'ramp-x1-1'],
    design_speed_kph: 60, emax: 0.06, elements: [arc(-1 / 119.05), arc(1 / 119.05)], T_m: 50, a_m: 0, delta_rad: -0.21 }] } });
  assert.deepEqual(byItem(cubic, 'arc minimum radius').map((row) => row.status), ['fail', 'fail']);
  assert.deepEqual(byItem(cubic, 'spiral omission radius, minimum').map((row) => row.status), ['fail', 'fail']);
});

test('checkShiftStubs reports nothing for a template without a two-lane exit, and checkInterchange adds the rows of each carriageway', () => {
  assert.deepEqual(checkShiftStubs(buildFreewayTemplate(params, undefined, {})), []);
  const ic = assembleInterchange({ id: 'shift-ic', connectors: [], carriageways: [{ id: 'EB', params: twoLane({ radius_m: 1000, spiral_length_m: 0 }), rules: { acceleration_lane: 'dead-end' },
    placement: { x: 0, y: 0, z: 0, heading_rad: 0 } }] });
  const result = checkInterchange(ic);
  const shift = result.rows.filter((row) => row.item.startsWith('two-lane exit shift '));
  assert.equal(shift.length, 7, 'two arcs x (3.4, 3.6.2 minimum, 3.6.2 recommended) plus the not_tabulated row');
  assert.ok(shift.every((row) => row.element_id.startsWith('EB-x1/shift')));
  assert.equal(shift.filter((row) => row.status === 'not_tabulated').length, 1);
  assert.equal(result.summary.pass + result.summary.fail + result.summary.not_tabulated, result.rows.length);
});

// Review m-2: a clothoid shift (U7 option (d): S curve R 360 m, Ls 25 m, 105 m stub) carries the §3.6.1 spiral-length rows and no 3.6.2 omission row.
test('a clothoid shift stub reports the spiral length rows of section 3.6.1', () => {
  const rows = checkShiftStubs(build({ radius_m: 360, spiral_length_m: 25 }, { at_m: 1195, ramp_length_m: 105 }));
  const lengths = rows.filter((row) => /spiral length, (recommended|minimum)$/.test(row.item));
  assert.ok(lengths.length >= 4, 'two clothoid pairs of arcs in an S curve');
  assert.ok(lengths.every((row) => row.table === '3.6.1' || row.limit === null || typeof row.limit === 'number'));
  assert.deepEqual(rows.filter((row) => /spiral length/.test(row.item) && row.status === 'fail'), []);
  assert.ok(rows.some((row) => row.item === 'two-lane exit shift arc minimum radius' && row.status === 'pass'));
  assert.equal(rows.filter((row) => row.status === 'not_tabulated').length, 1);
});
