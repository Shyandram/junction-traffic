// v0.4 Task 5 (plan 2026-12-08-v04-freeway-cpp.md): the F0 template lowers lane_drop and emits the closed_loop.freeway switches.
// Every number in this file is a test fixture, not a model value, unless a comment cites a table or a spec section.
// Taper and lane width are read from the design-code module, never typed (rules register V-11).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createLaneNetwork, validateMap } from './road-map.mjs';
import { DESIGN_CODE, decisionSightDistance, laneWidthRange } from './freeway-design-code.mjs';
import { FREEWAY_RULE_DEFAULTS, resolveFreewayRules } from './freeway-rules.mjs';
import { buildFreewayTemplate, freewayScenario } from './freeway-template.mjs';
import { BUILT_NAMES, buildPackageDirs, packageFilesHash } from './v04/neutrality-pin.mjs';

const VD = DESIGN_CODE['3.4'].rows.map((r) => r[0]).find((v) => v === 100); // a row of the spec table; the fixture picks 100
const MAIN = { design_speed_kph: VD, lanes: 3, length_m: 2000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: VD / 3.6 };
const DROP = { kind: 'lane_drop', id: 'd1', at_m: 1000 }; // station: test fixture
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const entrance = (over = {}) => ({ kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 300, ramp_lanes: 1, ...RAMP, ...over });
const params = (elements = [DROP], extra = {}, main = {}) => ({ mainline: { ...MAIN, ...main }, elements, vehicle_types: ['car'], ...extra });
const car = (id, start_lane_id, end_lane_id, tick = 1) => ({ id, tick, type: 'car', start_lane_id, end_lane_id, desired_mps: 25, entry_speed_mps: 15 });
const lane = (t, id) => t.map.lanes.find((l) => l.id === id);

test('v04 lane_drop lowers to a dead-end lane with one required transfer zone and no merge zone', () => {
  // T11a rework (controller, 12-08): the dropped lane works like a dead-end acceleration lane. It is a dead-end lane, a required zone carries it into
  // lane 1 and ends at the start of the taper, and the taper converges linearly over the full design taper (at_m to the seam). No merge_zones row.
  const t = buildFreewayTemplate(params());
  assert.doesNotThrow(() => validateMap(t.map));
  const [drop] = t.layout.elements.filter((r) => r.kind === 'lane_drop');
  const seam = drop.at_m + drop.taper_length_m;
  assert.equal(Object.hasOwn(t.map, 'merge_zones'), false);
  assert.deepEqual(t.lowering.merge_seams, []);
  assert.deepEqual(lane(t, 'through-0').successors, []);
  assert.deepEqual(lane(t, 'through-1').successors, []);
  // The continuing lane is not cut: one id, the whole mainline.
  assert.deepEqual(t.map.lanes.map((l) => l.id).sort(), ['through-0', 'through-1', 'through-2']);
  // The dropped lane (lane 0, lateral 0) keeps its own centerline until the taper starts, then converges linearly over the full design taper
  // to the shared edge with lane 1 (half a lane width), as a dead-end acceleration lane tapers to the edge of lane 0.
  const w = lane(t, 'through-0').width_m;
  const lane0 = lane(t, 'through-0').centerline_m;
  const y = (p) => p[1];
  assert.equal(lane0.at(-1)[0], seam);
  assert.ok(Math.abs(y(lane0.at(-1)) - w / 2) < 1e-6, 'the taper ends at the lane edge, half a width over');
  assert.ok(Math.abs(lane0.at(-2)[0] - drop.at_m) < 1e-6 && Math.abs(y(lane0.at(-2))) < 1e-9, 'the last vertex before the seam is the taper start, on lane 0\'s own centerline');
  assert.ok(lane0.slice(0, -1).every((p) => Math.abs(y(p)) < 1e-9), 'lane 0 stays on its own centerline until the taper starts');
  // One required zone, car, from lane 0 into lane 1, ending where the taper starts and one decision sight distance long.
  const sd = decisionSightDistance(VD, 'rural').value; // 規範 table 3.4, the exit window length (freeway-template.mjs `sd`)
  assert.equal(t.map.lane_change_zones.length, 1);
  const [zone] = t.map.lane_change_zones;
  assert.equal(zone.id, 'req-d1');
  assert.equal(zone.source_lane_id, 'through-0');
  assert.equal(zone.target_lane_id, 'through-1');
  assert.deepEqual(zone.allowed_types, ['car']);
  assert.ok(Math.abs(zone.source_s_m[1] - drop.at_m) < 1e-6 && Math.abs(zone.source_s_m[0] - (drop.at_m - sd)) < 1e-6, JSON.stringify(zone.source_s_m));
  assert.deepEqual(zone.target_s_m, zone.source_s_m, 'parallel lanes at the same station');
  assert.equal(t.check.buildable, true, JSON.stringify(t.check.unbuildable_reasons));
  const net = createLaneNetwork(t.map);
  assert.equal(net.findRoute('through-0', 'through-1', 'car'), null, 'the transfer is a lane-change zone, not a successor');
  assert.deepEqual(t.lowering.lane_drops, [{ id: 'd1', lane_id: 'through-0', station_m: seam, taper_start_m: drop.at_m,
    taper_length_m: drop.taper_length_m, target_lane_id: 'through-1', zone_id: 'req-d1' }]);
});

test('v04 lane_drop taper equals Vd/2 times lane width from the design code table', () => {
  const rows = DESIGN_CODE['3.4'].rows.map((r) => r[0]);
  assert.ok(rows.includes(VD));
  const width = laneWidthRange(VD).min; // the template's default lane width is the table minimum
  const t = buildFreewayTemplate(params());
  const [drop] = t.layout.elements.filter((r) => r.kind === 'lane_drop');
  assert.equal(drop.taper_ratio, VD / 2); // 規範 4.3.5 / spec §5.2: Vd/2 : 1
  assert.equal(drop.taper_length_m, (VD / 2) * width);
  assert.equal(t.lowering.lane_drops[0].station_m - 1000, (VD / 2) * width);
  // The lane is as wide as the table minimum on every lane (nothing typed).
  assert.equal(lane(t, 'through-0').width_m, width);
});

test('v04 lane_drop variants the template does not lower still throw the F0 message', () => {
  assert.throws(() => buildFreewayTemplate(params([{ ...DROP, lane_index: 2 }])), /F0 template skeleton does not lower lane_drop yet: d1/);
  assert.throws(() => buildFreewayTemplate(params([DROP, entrance()])), /lane_drop d1 alone/);
  assert.throws(() => buildFreewayTemplate(params([DROP, { ...DROP, id: 'd2', at_m: 1500 }])), /one lane_drop/);
  // lane_index 0 may be given explicitly and means the same as the default.
  assert.deepEqual(buildFreewayTemplate(params([{ ...DROP, lane_index: 0 }])).map, buildFreewayTemplate(params()).map);
});

test('v04 a lane_drop mainline keeps the dashed-zone pairs of the dropped lane up to the taper start', () => {
  const t = buildFreewayTemplate(params([DROP], { markings: { dashed: [[0, 2000]] } }));
  const ids = t.map.lane_change_zones.map((z) => `${z.source_lane_id}>${z.target_lane_id}`);
  assert.ok(ids.includes('through-0>through-1'));
  assert.ok(ids.includes('through-1>through-0'));
  assert.ok(ids.includes('through-1>through-2'));
  assert.ok(ids.every((id) => !id.includes('through-1.1')), 'the continuing lane is not cut');
  // No dashed zone on the dropped lane reaches past the taper start (the lanes are parallel only before it); the required zone is not repeated as a dashed one.
  for (const z of t.map.lane_change_zones) {
    if (z.source_lane_id === 'through-0' || z.target_lane_id === 'through-0') {
      const end = z.source_lane_id === 'through-0' ? z.source_s_m[1] : z.target_s_m[1];
      assert.ok(end <= DROP.at_m + 1e-6, `${z.id} ends at ${end}`);
    }
  }
  assert.doesNotThrow(() => validateMap(t.map));
});

test('v04 a lane_drop arrival in the dropped lane waits at the hold point by default and carries its own lane as the continuation on request', () => {
  const t = buildFreewayTemplate(params([DROP]), { class_speed_limits: 'off' });
  const arrivals = [car('a1', 'through-0', 'through-1'), car('b1', 'through-1', 'through-1')];
  const block = { freeway: { version: 'g12-v1' } };
  // Default "wait": no continuation, the car stops at the zone's hold point and waits for a gap (T11a probe: 43 of 43 merge at 500 veh/h, zero contact).
  const waits = freewayScenario(t, { arrivals, duration_ticks: 10, seed: 1, closed_loop: block }).arrivals;
  assert.equal(Object.hasOwn(waits[0], 'missed_exit_end_lane_id'), false);
  // "own-lane" (T5b, V-08, X3): inside a freeway block only; the same arrivals unchanged without one (the pins carry such arrivals).
  const own = freewayScenario(t, { arrivals, duration_ticks: 10, seed: 1, closed_loop: block, dropped_lane_continuation: 'own-lane' }).arrivals;
  assert.equal(own[0].missed_exit_end_lane_id, 'through-0');
  assert.equal(Object.hasOwn(own[1], 'missed_exit_end_lane_id'), false);
  assert.equal(Object.hasOwn(freewayScenario(t, { arrivals, duration_ticks: 10, seed: 1, dropped_lane_continuation: 'own-lane' }).arrivals[0], 'missed_exit_end_lane_id'), false);
  assert.throws(() => freewayScenario(t, { arrivals, duration_ticks: 10, seed: 1, dropped_lane_continuation: 'stop' }), /dropped_lane_continuation must be "wait" or "own-lane"/);
  // A car that starts and ends in the dropped lane would run to the dead end by design: refused.
  assert.throws(() => freewayScenario(t, { arrivals: [car('a2', 'through-0', 'through-0')], duration_ticks: 10, seed: 1 }), /arrival a2: .*through-0.* dropped/);
  // The zone needs one decision sight distance of mainline upstream of the taper start.
  assert.throws(() => buildFreewayTemplate(params([{ ...DROP, at_m: 100 }])), /lane_drop d1 needs .* m of mainline upstream/);
});

test('v04 rules default lowers nothing: template output hash equals the F0 pin for the existing fixtures', async () => {
  const pin = JSON.parse(readFileSync(new URL('./v04/neutrality-pin.json', import.meta.url), 'utf8'));
  const root = mkdtempSync(join(tmpdir(), 'v04-t5-'));
  try {
    const dirs = await buildPackageDirs(root);
    const names = BUILT_NAMES.filter((n) => n.startsWith('f0-'));
    assert.equal(names.length, 4);
    for (const name of names) assert.deepEqual(packageFilesHash(dirs.get(name)), pin.packages[name].package_files_sha256, name);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('v04 the defaults are the same six keys and the new rule is absent until given', () => {
  assert.deepEqual(Object.keys(FREEWAY_RULE_DEFAULTS), ['lane_permissions', 'lane_change_prohibitions', 'acceleration_lane', 'weave_connection', 'class_speed_limits', 'overtake_right']);
  assert.equal(Object.hasOwn(resolveFreewayRules({}), 'class_lane_changes'), false);
  assert.equal(resolveFreewayRules({ class_lane_changes: 'on' }).class_lane_changes, 'on');
  assert.equal(resolveFreewayRules({ class_lane_changes: 'off' }).class_lane_changes, 'off');
  assert.equal(resolveFreewayRules({ class_speed_limits: 'map' }).class_speed_limits, 'map');
  assert.throws(() => resolveFreewayRules({ class_lane_changes: true }), /Invalid class_lane_changes: true; expected one of off, on/);
  const t = buildFreewayTemplate(params());
  assert.equal(Object.hasOwn(t.rules, 'class_lane_changes'), false);
  // Default rules: no freeway block and no per-type lane field.
  const sc = freewayScenario(t, { arrivals: [], duration_ticks: 10, seed: 1 });
  assert.deepEqual(sc.manifest.closed_loop, { model: 'lane-following-v1' });
  assert.ok(sc.map.lanes.every((l) => !Object.hasOwn(l, 'speed_limit_by_type_mps')));
});

const heavy = (speed_mps) => ({ vehicle_types: ['car', 'heavy_vehicle'], class_speed_limits: [{ vehicle_class: 'heavy_vehicle', speed_mps }] });

test('v04 class_speed_limits map writes speed_limit_by_type_mps and the freeway block', () => {
  const limit = 80 / 3.6; // fixture: a heavy_vehicle limit below the 100 km/h mainline
  const t = buildFreewayTemplate(params([DROP], heavy(limit)), { class_speed_limits: 'map' });
  assert.doesNotThrow(() => validateMap(t.map));
  for (const l of t.map.lanes) assert.deepEqual(l.speed_limit_mps, VD / 3.6, l.id);
  for (const l of t.map.lanes) assert.deepEqual(l.speed_limit_by_type_mps, { heavy_vehicle: limit }, l.id);
  assert.equal(t.layers.class_speed_limits[0].lane_ids.length, t.map.lanes.length);
  const sc = freewayScenario(t, { arrivals: [], duration_ticks: 10, seed: 1, closed_loop: { following: 'leader-braking-v1' } });
  assert.deepEqual(sc.manifest.closed_loop, { following: 'leader-braking-v1', freeway: { version: 'g12-v1', class_speed_limits: true }, model: 'lane-following-v1' });
  assert.deepEqual(sc.map.lanes.map((l) => l.speed_limit_by_type_mps), t.map.lanes.map((l) => l.speed_limit_by_type_mps));
  // A lane that does not allow the class carries no entry for it (static permissions drop heavy_vehicle from the left lane).
  const s = buildFreewayTemplate(params([DROP], heavy(limit)), { class_speed_limits: 'map', lane_permissions: 'static' });
  const without = s.map.lanes.filter((l) => !l.allowed_types.includes('heavy_vehicle'));
  assert.ok(without.length > 0);
  assert.ok(without.every((l) => !Object.hasOwn(l, 'speed_limit_by_type_mps')));
  // Equivalence runs are SUMO-side: no per-type field and no block.
  const e = buildFreewayTemplate(params([DROP], heavy(limit)), { class_speed_limits: 'map' }, { equivalence: true });
  assert.ok(e.map.lanes.every((l) => !Object.hasOwn(l, 'speed_limit_by_type_mps')));
  assert.equal(Object.hasOwn(freewayScenario(e, { arrivals: [], duration_ticks: 10 }).manifest.closed_loop, 'freeway'), false);
});

test('v04 class_lane_changes on writes the switch and one required zone row per class', () => {
  const p = params([entrance()], { vehicle_types: ['car', 'bus', 'heavy_vehicle', 'articulated_vehicle'] }, { lanes: 2 });
  assert.throws(() => buildFreewayTemplate(p, { acceleration_lane: 'dead-end' }), /car-only until F-01/);
  const t = buildFreewayTemplate(p, { acceleration_lane: 'dead-end', class_lane_changes: 'on' });
  const rows = t.map.lane_change_zones.filter((z) => z.id.startsWith('req-e1'));
  assert.deepEqual(rows.map((z) => z.allowed_types), [['car'], ['bus'], ['heavy_vehicle'], ['articulated_vehicle']]);
  assert.ok(rows.every((z) => z.source_lane_id === rows[0].source_lane_id && z.target_lane_id === rows[0].target_lane_id));
  assert.ok(rows.every((z) => JSON.stringify(z.source_s_m) === JSON.stringify(rows[0].source_s_m)));
  assert.equal(new Set(rows.map((z) => z.id)).size, rows.length);
  assert.doesNotThrow(() => validateMap(t.map));
  const sc = freewayScenario(t, { arrivals: [{ ...car('b1', 'ramp-e1', 'through-0'), type: 'bus' }], duration_ticks: 10, seed: 1 });
  assert.deepEqual(sc.manifest.closed_loop.freeway, { version: 'g12-v1', class_lane_changes: true });
  // Both switches.
  const both = buildFreewayTemplate({ ...p, class_speed_limits: [{ vehicle_class: 'bus', speed_mps: 20 }] },
    { acceleration_lane: 'dead-end', class_lane_changes: 'on', class_speed_limits: 'map' });
  assert.deepEqual(freewayScenario(both, { arrivals: [], duration_ticks: 10 }).manifest.closed_loop.freeway,
    { version: 'g12-v1', class_speed_limits: true, class_lane_changes: true });
  // 'off' writes nothing, like the default.
  const off = buildFreewayTemplate(params(), { class_lane_changes: 'off' });
  assert.equal(Object.hasOwn(freewayScenario(off, { arrivals: [], duration_ticks: 10 }).manifest.closed_loop, 'freeway'), false);
  // With the switch off a non-car required zone row is not written, as before.
  const car2 = buildFreewayTemplate(params([entrance()], {}, { lanes: 2 }), { acceleration_lane: 'dead-end' });
  assert.ok(car2.map.lane_change_zones.every((z) => z.allowed_types.length === 1 && z.allowed_types[0] === 'car'));
});

test('v04 a caller freeway block is kept and a conflicting switch is rejected', () => {
  const t = buildFreewayTemplate(params(), { class_lane_changes: 'on' });
  const sc = freewayScenario(t, { arrivals: [], duration_ticks: 10, closed_loop: { freeway: { version: 'g12-v1', merge_urgency: true } } });
  assert.deepEqual(sc.manifest.closed_loop.freeway, { version: 'g12-v1', merge_urgency: true, class_lane_changes: true });
  assert.throws(() => freewayScenario(t, { arrivals: [], duration_ticks: 10, closed_loop: { freeway: { class_lane_changes: false } } }), /class_lane_changes/);
  const plain = buildFreewayTemplate(params());
  assert.deepEqual(freewayScenario(plain, { arrivals: [], duration_ticks: 10, closed_loop: { freeway: { merge_urgency: true } } }).manifest.closed_loop.freeway,
    { merge_urgency: true });
});
