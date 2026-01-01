// v0.4 Task 13: the UI-7 data contract. Inputs are the committed F1 fixtures (research/g12-interchanges/<type>.json, test fixtures, not model
// values). Nothing here runs a simulator.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { validateMap } from './road-map.mjs';
import { INTERCHANGE_TYPES } from './freeway-interchange-templates.mjs';
import { compileTemplate, listTemplates, paramSchema } from './freeway-template-registry.mjs';

const GATED_V04 = ['diamond', 'trumpet', 'parclo_a2', 'cloverleaf'];
const GATED = [...GATED_V04, 'cloverleaf_cd', 'directional_y', 'basketweave', 'stack', 'turbine', 'spui', 'ddi', 'double_c'];
const ORIGIN = { x: 0, y: 0, z: 0, heading_rad: 0 };

test('v05 listTemplates marks all twelve types gated and pass, and names the three limitations', () => {
  const rows = listTemplates();
  assert.deepEqual(rows.map((row) => row.type), [...INTERCHANGE_TYPES]);
  assert.equal(rows.length, 12);
  assert.deepEqual(rows.filter((row) => row.gated).map((row) => row.type), [...INTERCHANGE_TYPES]);
  assert.deepEqual([...GATED].sort(), [...INTERCHANGE_TYPES].sort());
  for (const row of rows) assert.ok(typeof row.status === 'string' && row.status.length > 0, row.type);
  for (const type of GATED) assert.equal(listTemplates().find((row) => row.type === type).status, 'pass', type);
  const note = (type) => listTemplates().find((row) => row.type === type).status_note;
  assert.match(note('double_c'), /W-09/);
  assert.match(note('double_c'), /entrance_gap_policy/);
  for (const type of ['stack', 'turbine']) assert.match(note(type), /W-06/, type);
  assert.match(note('directional_y'), /W-07/);
  rows[0].gated = false; // a caller cannot change the table
  assert.equal(listTemplates()[0].gated, true);
});

test('v05 the v0.4 four keep their v0.4 status text', () => {
  for (const type of GATED_V04) assert.match(listTemplates().find((row) => row.type === type).status_note, /A1 to A6 pass on seeds 1 to 3/, type);
});

test('v04 compileTemplate diamond passes validateMap and the design-code checker', () => {
  const out = compileTemplate('diamond', {}, ORIGIN);
  assert.deepEqual(Object.keys(out).sort(), ['check_report', 'closed_loop_patch', 'map_fragment', 'terminals']);
  assert.doesNotThrow(() => validateMap(out.map_fragment));
  assert.equal(out.check_report.summary.fail, 0);
  assert.equal(out.check_report.buildable, true);
  assert.ok(out.check_report.summary.pass > 0);
  assert.deepEqual(out.terminals.map((terminal) => terminal.id), ['T_S', 'T_N']);
  assert.ok(Array.isArray(out.closed_loop_patch.required_successor_transfer_routes.cuts));
  JSON.stringify(out); // plain data, no functions
  for (const terminal of out.terminals) assert.ok(Object.values(terminal).every((value) => typeof value !== 'function'));
});

test('v04 every type compiles with its defaults and validates', () => {
  for (const { type } of listTemplates()) {
    const out = compileTemplate(type, {}, ORIGIN);
    assert.doesNotThrow(() => validateMap(out.map_fragment), type);
    assert.ok(out.map_fragment.lanes.length > 0, type);
    assert.equal(typeof out.check_report.summary.fail, 'number', type);
  }
});

test('v04 a known non-compliant parameter set compiles with a red row', () => {
  // All four ramps at 40 km/h on a 100 km/h mainline: below the 50% band of 規範 4.3.6 (the element and its connector must agree, so both are set).
  const slow = { 'elements.0.ramp_design_speed_kph': 40, 'elements.1.ramp_design_speed_kph': 40,
    'connectors.off.design_speed_kph': 40, 'connectors.on.design_speed_kph': 40 };
  const out = compileTemplate('diamond', slow, ORIGIN);
  assert.doesNotThrow(() => validateMap(out.map_fragment));
  const red = out.check_report.rows.filter((row) => row.status === 'fail');
  assert.ok(red.length > 0, 'at least one failing row');
  assert.ok(out.check_report.summary.fail >= red.length);
  assert.equal(compileTemplate('diamond', {}, ORIGIN).check_report.summary.fail, 0);
});

test('v04 compileTemplate is deterministic for the same input', () => {
  const params = { 'mainline.length_m': 3200, 'crossing_station_m': 1600, 'elements.0.at_m': 1250, 'elements.1.at_m': 1950 };
  const anchor = { x: 12.5, y: -40, z: 2, heading_rad: 0.3 };
  const first = compileTemplate('diamond', params, anchor);
  const second = compileTemplate('diamond', params, anchor);
  assert.equal(JSON.stringify(second), JSON.stringify(first));
  assert.deepEqual(params, { 'mainline.length_m': 3200, 'crossing_station_m': 1600, 'elements.0.at_m': 1250, 'elements.1.at_m': 1950 });
  // a call with other parameters in between does not change the result (no module state)
  compileTemplate('trumpet', {}, ORIGIN);
  assert.equal(JSON.stringify(compileTemplate('diamond', params, anchor)), JSON.stringify(first));
});

test('v04 overrides reach the compiled map', () => {
  const base = compileTemplate('diamond', {}, ORIGIN).map_fragment;
  const slow = compileTemplate('diamond', { 'mainline.speed_limit_mps': 20 }, ORIGIN).map_fragment;
  const through = (map) => map.lanes.find((lane) => lane.id === 'EB-through-0').speed_limit_mps;
  assert.notEqual(through(base), 20);
  assert.equal(through(slow), 20);
});

test('v04 anchor moves every lane vertex by the anchor', () => {
  const base = compileTemplate('diamond', {}, ORIGIN).map_fragment;
  const shifted = compileTemplate('diamond', {}, { x: 100, y: -50, z: 3, heading_rad: 0 }).map_fragment;
  assert.equal(shifted.lanes.length, base.lanes.length);
  for (const [i, lane] of base.lanes.entries()) {
    assert.equal(shifted.lanes[i].id, lane.id);
    for (const [j, p] of lane.centerline_m.entries()) {
      const q = shifted.lanes[i].centerline_m[j];
      assert.ok(Math.abs(q[0] - (p[0] + 100)) < 1e-9 && Math.abs(q[1] - (p[1] - 50)) < 1e-9 && Math.abs(q[2] - (p[2] + 3)) < 1e-9, lane.id);
    }
  }
  const turned = compileTemplate('diamond', {}, { x: 10, y: 20, z: 0, heading_rad: Math.PI / 2 }).map_fragment;
  for (const [i, lane] of base.lanes.entries()) {
    for (const [j, p] of lane.centerline_m.entries()) {
      const q = turned.lanes[i].centerline_m[j];
      assert.ok(Math.abs(q[0] - (10 - p[1])) < 1e-9 && Math.abs(q[1] - (20 + p[0])) < 1e-9 && q[2] === p[2], lane.id);
    }
    const h0 = lane.centerline_profile?.heading_rad ?? [], h1 = turned.lanes[i].centerline_profile?.heading_rad ?? [];
    assert.ok(h0.every((h, k) => Math.abs(h1[k] - (h + Math.PI / 2)) < 1e-12), lane.id);
  }
  // movement paths and stop lines move with the lanes
  for (const [i, movement] of base.movements.entries()) {
    const q = shifted.movements[i].path_m[0], p = movement.path_m[0];
    assert.ok(Math.abs(q[0] - (p[0] + 100)) < 1e-9 && Math.abs(q[1] - (p[1] - 50)) < 1e-9 && Math.abs(q[2] - (p[2] + 3)) < 1e-9, movement.id);
  }
  for (const [i, line] of base.stop_lines.entries()) {
    const q = shifted.stop_lines[i].line_m[0], p = line.line_m[0];
    assert.ok(Math.abs(q[0] - (p[0] + 100)) < 1e-9 && Math.abs(q[2] - (p[2] + 3)) < 1e-9, line.id);
  }
  assert.doesNotThrow(() => validateMap(turned));
});

test('v04 paramSchema has a source for every default', () => {
  for (const { type } of listTemplates()) {
    const { fields } = paramSchema(type);
    assert.ok(fields.length > 0, type);
    const keys = new Set();
    for (const field of fields) {
      assert.ok(!keys.has(field.key), `${type} duplicate ${field.key}`);
      keys.add(field.key);
      assert.equal(typeof field.label_zh, 'string');
      assert.ok(field.label_zh.length > 0);
      assert.equal(typeof field.kind, 'string');
      assert.ok(Number.isFinite(field.default), `${type} ${field.key}`);
      assert.ok(field.min === null || Number.isFinite(field.min));
      assert.ok(field.max === null || Number.isFinite(field.max));
      assert.ok(typeof field.source === 'string' && field.source.includes(`${type}.json`) && field.source.includes(field.key), `${type} ${field.key}: ${field.source}`);
    }
  }
});

test('v04 paramSchema is read from the fixture, and a schema default compiles to the fixture map', () => {
  const fixture = JSON.parse(readFileSync(new URL('./g12-interchanges/diamond.json', import.meta.url), 'utf8'));
  const { fields } = paramSchema('diamond');
  const byKey = new Map(fields.map((field) => [field.key, field]));
  assert.equal(byKey.get('mainline.design_speed_kph').default, fixture.params.mainline.design_speed_kph);
  assert.equal(byKey.get('crossroad.half_length_m').default, fixture.params.crossroad.half_length_m);
  assert.equal(byKey.get('terminal_plan.phases.1.green_s').default, fixture.params.terminal_plan.phases[1].green_s);
  assert.equal(byKey.get('elements.1.at_m').default, 1850);
  // passing every default back is the same as passing nothing
  const all = Object.fromEntries(fields.map((field) => [field.key, field.default]));
  assert.equal(JSON.stringify(compileTemplate('diamond', all, ORIGIN)), JSON.stringify(compileTemplate('diamond', {}, ORIGIN)));
  // the schema is a copy
  fields[0].default = -1;
  assert.notEqual(paramSchema('diamond').fields[0].default, -1);
});

test('v04 every speed default cites the legal basis (高速公路照法規)', () => {
  for (const { type } of listTemplates()) {
    const speeds = paramSchema(type).fields.filter((field) => field.kind === 'speed_kph' || field.kind === 'speed_mps');
    assert.ok(speeds.length > 0, type);
    for (const field of speeds) {
      assert.match(field.source, /高速公路及快速公路交通管制規則第5條/, field.key);
      assert.match(field.source, /道路交通安全規則第93條/, field.key);
      assert.match(field.source, /50 km\/h/, field.key);
    }
    for (const field of paramSchema(type).fields.filter((f) => f.kind !== 'speed_kph' && f.kind !== 'speed_mps')) {
      assert.doesNotMatch(field.source, /交通管制規則/, field.key);
    }
  }
});

test('v04 bad input is rejected by name', () => {
  assert.throws(() => compileTemplate('roundabout', {}, ORIGIN), /roundabout/);
  assert.throws(() => paramSchema('roundabout'), /roundabout/);
  assert.throws(() => compileTemplate('diamond', { 'mainline.nope': 1 }, ORIGIN), /mainline\.nope/);
  assert.throws(() => compileTemplate('diamond', { 'mainline.lanes': Number.NaN }, ORIGIN), /mainline\.lanes/);
  assert.throws(() => compileTemplate('diamond', {}, { x: 0, y: 0, z: 0 }), /anchor/);
  assert.throws(() => compileTemplate('diamond', {}, { x: 0, y: 0, z: 0, heading_rad: Infinity }), /anchor/);
});

test('v04 the registry is pure: no file system, clock, randomness or studio import', () => {
  const source = readFileSync(new URL('./freeway-template-registry.mjs', import.meta.url), 'utf8')
    .split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
  for (const pattern of [/node:fs/, /\bfs\b.*from/, /readFileSync/, /\bDate\b/, /Math\.random/, /performance\.now/, /process\.hrtime/, /crypto\.random/, /studio\//, /\bprocess\.env\b/]) {
    assert.doesNotMatch(source, pattern, String(pattern));
  }
});
