// Task 8 (G12 F0): the SUMO plain-XML export. Every number in this file is a test fixture, not a model value, unless a comment
// cites a source: the layouts use Vd 100 (rural), where table 3.3.1.3 gives Sd = 315 m.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { delimiter, join } from 'node:path';
import { engineStations } from './freeway-geometry.mjs';
import { buildFreewayTemplate } from './freeway-template.mjs';
import { corridorVehicleAcceleration, corridorVehicleBraking, corridorVehicleFootprint, corridorVehicleSpacing } from './corridor-world.mjs';
import { LANE_CHANGE_CROSSING_S, NETCONVERT_NONDEFAULTS, SUMO_CLASS, buildSumoNet, laneChangeWindowEndM, exportSumoPlain, sumoArgs, sumoTrips, sumoVehicleTypes } from './freeway-sumo-export.mjs';

const execFileAsync = promisify(execFile);
const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const entrance = (over = {}) => ({ kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 300, ramp_lanes: 1, ...RAMP, ...over });
const exit = (over = {}) => ({ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1500, ...RAMP, ...over });
const params = (main = {}, elements = [entrance(), exit()], extra = {}) => ({ mainline: { ...MAIN, ...main }, elements, vehicle_types: ['car'], ...extra });
const DEAD = { acceleration_lane: 'dead-end' };
const UNIFORM = 100 / 3.6; // test fixture, not a model value
const build = (p = params(), rules = DEAD, equivalence = true) => buildFreewayTemplate(p, rules, { equivalence });
const exportEq = (t) => exportSumoPlain(t, { uniform_speed_limit_mps: UNIFORM });

// A small reader for the exporter's own XML (one element per line, attributes in double quotes).
const readAttrs = (line) => Object.fromEntries([...line.matchAll(/([A-Za-z:]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const edgesOf = (xml) => {
  const out = [];
  let cur = null;
  for (const line of xml.split('\n')) {
    if (/^\s*<edge /.test(line)) { cur = { ...readAttrs(line), lanes: [] }; out.push(cur); } else if (/^\s*<lane /.test(line)) cur.lanes.push(readAttrs(line));
  }
  return out;
};
const connectionsOf = (xml) => xml.split('\n').filter((l) => /<connection /.test(l)).map(readAttrs);
// The SUMO lane (edge + index) that carries Junction lane `id` at its lane-local station `s`.
const sumoLaneAt = (plain, id, s) => {
  const row = plain.lane_table.find((r) => r.junction_lane_id === id && r.from_m <= s + 1e-9 && s <= r.to_m + 1e-9 && r.to_m - r.from_m > 1e-9);
  assert.ok(row, `${id} at ${s}`);
  const edges = edgesOf(plain.edges_xml);
  const [edgeId, index] = row.sumo_lane_id.split('_');
  const edge = edges.find((e) => e.id === edgeId);
  return { row, edge, index: Number(index), lane: edge.lanes[Number(index)] };
};
const rowsOf = (plain, id) => plain.lane_table.filter((r) => r.junction_lane_id === id);

test('lanes outside every zone write changeLeft and changeRight as emergency only (F0-T8d)', () => {
  const plain = exportEq(build());
  // No dashed marking: only the exit's required zones exist, so lane 1 upstream of them and everything after the exit are unrestricted.
  for (const [id, s] of [['through-0', 100], ['through-1', 100], ['through-0', 1700], ['through-1', 1700]]) {
    const { lane } = sumoLaneAt(plain, id, s);
    assert.equal(lane.changeLeft, 'emergency', `${id}@${s}`);
    assert.equal(lane.changeRight, 'emergency', `${id}@${s}`);
  }
});

test('a zone interval lists passenger only', () => {
  const t = build(params({}, [entrance(), exit()], { markings: { dashed: [[600, 900]] } }));
  const plain = exportEq(t);
  const at = (id, s) => sumoLaneAt(plain, id, s).lane;
  assert.equal(at('through-0', 700).changeLeft, 'passenger');
  assert.equal(at('through-0', 700).changeRight, 'emergency');
  assert.equal(at('through-1', 700).changeRight, 'passenger');
  assert.equal(at('through-1', 700).changeLeft, 'emergency');
  assert.equal(at('through-0', 1000).changeLeft, 'emergency'); // beyond the dashed span
  // Edges are cut at the zone boundaries, so a lane's value is constant over each SUMO lane.
  assert.ok(plain.lane_table.some((r) => r.junction_lane_id === 'through-0' && Math.abs(r.from_m - 600) < 1e-6));
  assert.ok(plain.lane_table.some((r) => r.junction_lane_id === 'through-0' && Math.abs(r.to_m - 900) < 1e-6));
});

test('every connection carries changeLeft and changeRight, the intersection of its from-lane and to-lane lists (F0-T8d amended, PlainXML.md:923-924)', () => {
  const plain = exportEq(build(params({}, [entrance(), exit()], { markings: { dashed: [[0, 2000]] } })));
  const lanes = new Map(edgesOf(plain.edges_xml).flatMap((e) => e.lanes.map((l, k) => [`${e.id}_${k}`, l])));
  const classes = (v) => (v ?? '').split(' ').filter(Boolean);
  let restricted = 0;
  let open = 0;
  for (const c of connectionsOf(plain.connections_xml)) {
    assert.ok(c.changeLeft !== undefined && c.changeRight !== undefined, JSON.stringify(c));
    const [a, b] = [lanes.get(`${c.from}_${c.fromLane}`), lanes.get(`${c.to}_${c.toLane}`)];
    for (const dir of ['changeLeft', 'changeRight']) {
      const both = classes(a[dir]).filter((k) => classes(b[dir]).includes(k)).sort().join(' ');
      assert.equal(c[dir], both === '' ? 'emergency' : both, `${c.from}_${c.fromLane} > ${c.to}_${c.toLane} ${dir}`);
      if (c[dir] === 'emergency') restricted += 1; else open += 1;
    }
  }
  assert.ok(restricted > 0 && open > 0, `${restricted} restricted, ${open} open: both must occur`);
});

test('allow comes from allowed_types through the class map', () => {
  const t = build(params({}, [exit()], { vehicle_types: ['car', 'heavy_vehicle', 'motorcycle'] }), { lane_permissions: 'static' });
  const plain = exportSumoPlain(t, { uniform_speed_limit_mps: UNIFORM });
  for (const e of edgesOf(plain.edges_xml)) {
    for (const l of e.lanes) assert.ok(l.allow.split(' ').every((c) => ['passenger', 'truck', 'motorcycle'].includes(c)), l.allow);
  }
  // Static permissions are the law's table (motorcycles are not allowed on a freeway lane), so compare with the map itself.
  for (const r of plain.lane_table) {
    const want = new Set(t.map.lanes.find((l) => l.id === r.junction_lane_id).allowed_types.map((c) => SUMO_CLASS[c]));
    const [edgeId, index] = r.sumo_lane_id.split('_');
    const got = edgesOf(plain.edges_xml).find((e) => e.id === edgeId).lanes[Number(index)].allow.split(' ');
    assert.deepEqual(new Set(got), want, r.sumo_lane_id);
  }
  assert.ok(sumoLaneAt(plain, 'through-0', 100).lane.allow.includes('passenger'));
});

test('dead-end acceleration lane has no outgoing connection', () => {
  const plain = exportEq(build());
  assert.ok(!/acceleration=/.test(plain.edges_xml), 'no acceleration attribute (semantics undocumented)');
  const rows = rowsOf(plain, 'ramp-e1');
  assert.ok(rows.length >= 2);
  const cons = connectionsOf(plain.connections_xml);
  const out = (sumoLane) => { const [e, i] = sumoLane.split('_'); return cons.filter((c) => c.from === e && c.fromLane === i); };
  assert.equal(rows[0].sumo_lane_id.split('_')[0], 'R-ramp-e1', 'the ramp part is an edge of its own');
  assert.equal(out(rows.at(-1).sumo_lane_id).length, 0, 'the last piece is a dead end');
  for (const r of rows.slice(0, -1)) assert.equal(out(r.sumo_lane_id).length, 1, r.sumo_lane_id); // the ramp part and the parallel part are one lane id
  // The exit's deceleration lane does connect to its ramp.
  const decel = rowsOf(plain, 'decel-x1').at(-1);
  assert.equal(out(decel.sumo_lane_id).length, 1);
});

test('an end-merge entrance throws the no-SUMO-form message; a template without entrances exports', () => {
  const merge = buildFreewayTemplate(params(), undefined, { equivalence: true });
  assert.throws(() => exportSumoPlain(merge, { uniform_speed_limit_mps: UNIFORM }),
    /^Error: end-merge entrances have no documented SUMO counterpart \(Junction merge order C-117 vs SUMO junction right-of-way\); equivalence needs acceleration_lane dead-end$/);
  for (const rules of [undefined, DEAD]) {
    const t = buildFreewayTemplate(params({}, [exit()]), rules, { equivalence: true });
    const plain = exportSumoPlain(t, { uniform_speed_limit_mps: UNIFORM });
    assert.ok(plain.edges_xml.includes('<edge '));
  }
  // Non-equivalence needs no uniform limit, and a dead-end template without entrances still passes the check.
  assert.doesNotThrow(() => exportSumoPlain(buildFreewayTemplate(params({}, [exit()])), {}));
});

test('sumo-two-lane adds the lane-1 exit connection; single does not', () => {
  const p = params({}, [exit()]);
  const toRamp = (rules) => {
    const plain = exportEq(buildFreewayTemplate(p, rules, { equivalence: true }));
    const ramp = rowsOf(plain, 'ramp-x1')[0].sumo_lane_id.split('_');
    const decel = rowsOf(plain, 'decel-x1').at(-1).sumo_lane_id.split('_');
    const host = rowsOf(plain, 'through-0').find((r) => r.sumo_lane_id.startsWith(`${decel[0]}_`)).sumo_lane_id.split('_');
    const cons = connectionsOf(plain.connections_xml).filter((c) => c.to === ramp[0] && c.toLane === ramp[1]);
    return { cons, decel, host };
  };
  const one = toRamp({ weave_connection: 'single' });
  assert.deepEqual(one.cons.map((c) => c.fromLane), [one.decel[1]]);
  const two = toRamp({ weave_connection: 'sumo-two-lane' });
  // Lane 0 (the deceleration lane, the lower index) stays first (Motorways.md:38-55); the lane next to it is added after.
  assert.deepEqual(two.cons.map((c) => c.fromLane), [two.decel[1], two.host[1]]);
  assert.ok(Number(two.decel[1]) < Number(two.host[1]));
});

test('class restriction appears only under class_speed_limits map', () => {
  const p = params({}, [exit()], { vehicle_types: ['car', 'heavy_vehicle'], class_speed_limits: [{ vehicle_class: 'car', speed_mps: 25 }, { vehicle_class: 'heavy_vehicle', speed_mps: 20 }] });
  const off = exportEq(buildFreewayTemplate(p, undefined, { equivalence: true }));
  assert.ok(!/restriction/.test(off.types_xml));
  assert.ok(!/ type=/.test(off.edges_xml));
  const map = exportEq(buildFreewayTemplate(p, { class_speed_limits: 'map' }, { equivalence: true }));
  assert.match(map.types_xml, /<restriction vClass="passenger" speed="25"\/>/);
  assert.match(map.types_xml, /<restriction vClass="truck" speed="20"\/>/);
  assert.ok(edgesOf(map.edges_xml).every((e) => e.type === 'class-limits'));
});

test('vTypes carry Krauss sigma 0, the given tau, LC2013 and no SL2015-only attribute', () => {
  const xml = sumoVehicleTypes(['car', 'motorcycle', 'heavy_vehicle', 'articulated_vehicle', 'bus'], { tau_s: 1.3, max_speed_mps: 55.5 });
  const types = xml.split('\n').filter((l) => /<vType /.test(l)).map(readAttrs);
  assert.equal(types.length, 5);
  for (const v of types) {
    assert.equal(v.carFollowModel, 'Krauss');
    assert.equal(v.sigma, '0');
    assert.equal(v.tau, '1.3');
    assert.equal(v.laneChangeModel, 'LC2013');
  }
  // Spec 7.1: none of the SL2015-only attributes.
  for (const a of ['minGapLat', 'lcSublane', 'lcPushy', 'lcPushyGap', 'lcImpatience', 'lcTimeToImpatience', 'lcAccelLat', 'lcTurnAlignmentDistance', 'lcMaxDistLatStanding', 'lcLaneDiscipline']) {
    assert.ok(!xml.includes(a), a);
  }
  assert.deepEqual(types.map((v) => v.vClass), ['passenger', 'motorcycle', 'truck', 'trailer', 'bus']);
  assert.throws(() => sumoVehicleTypes(['heavy_motorcycle'], { tau_s: 1, max_speed_mps: 50 }), /heavy_motorcycle has no SUMO vClass/);
  assert.throws(() => sumoVehicleTypes(['car'], { tau_s: 0, max_speed_mps: 50 }), /tau_s/);
});

test('vTypes carry the Junction car-following values and maxSpeed twice the limit', () => {
  const classes = ['car', 'motorcycle', 'heavy_vehicle', 'articulated_vehicle', 'bus'];
  const xml = sumoVehicleTypes(classes, { tau_s: 1, max_speed_mps: 2 * UNIFORM });
  const byId = new Map(xml.split('\n').filter((l) => /<vType /.test(l)).map(readAttrs).map((v) => [v.id, v]));
  for (const c of classes) {
    const v = byId.get(c);
    const fp = corridorVehicleFootprint(c);
    const brake = corridorVehicleBraking(c);
    assert.equal(Number(v.length), fp.length_m, c);
    assert.equal(Number(v.width), fp.width_m, c);
    assert.equal(Number(v.minGap), corridorVehicleSpacing(c).gap_m, c);
    assert.equal(Number(v.accel), corridorVehicleAcceleration(c), c);
    for (const k of ['decel', 'emergencyDecel', 'apparentDecel']) assert.equal(Number(v[k]), brake, `${c} ${k}`);
    assert.equal(Number(v.maxSpeed), 2 * UNIFORM, c);
  }
  assert.equal(SUMO_CLASS.car, 'passenger');
  assert.equal(SUMO_CLASS.motorcycle, 'motorcycle');
});

test('vTypes write no lcKeepRight or lcSpeedGainRight', () => {
  const xml = sumoVehicleTypes(['car', 'bus'], { tau_s: 1, max_speed_mps: 50 });
  for (const a of ['lcKeepRight', 'lcSpeedGainRight', 'lcSpeedGain', 'lcCooperative', 'lcStrategic', 'speedFactor', 'speedDev', 'jm']) assert.ok(!xml.includes(a), a);
});

test('trips carry the per-trip speedFactor and need it', () => {
  const trip = { id: 't1', type: 'car', depart_s: 1.5, from_edge: 'E0', to_edge: 'E9', speedFactor: 1.07, depart_lane: 1, depart_speed_mps: 15 };
  assert.match(sumoTrips([trip]), /<trip id="t1" type="car" depart="1.5" from="E0" to="E9" departLane="1" departSpeed="15" speedFactor="1.07"\/>/);
  assert.match(sumoTrips([{ ...trip, arrival_lane: 0 }]), /arrivalLane="0" speedFactor/);
  assert.throws(() => sumoTrips([{ ...trip, speedFactor: undefined }]), /speedFactor is required \(R10\)/);
  // No silent SUMO default (departLane "first", departSpeed 0) stands in for Junction's arrival lane and entry speed.
  assert.throws(() => sumoTrips([{ ...trip, depart_lane: undefined }]), /depart_lane must be a lane index/);
  assert.throws(() => sumoTrips([{ ...trip, depart_speed_mps: undefined }]), /depart_speed_mps is required/);
});

test('trips are written sorted by departure, ties by id (route files must be sorted by departure)', () => {
  const trip = (id, depart_s) => ({ id, type: 'car', depart_s, from_edge: 'E0', to_edge: 'E9', speedFactor: 1, depart_lane: 0, depart_speed_mps: 15 });
  const xml = sumoTrips([trip('b', 3), trip('z', 0), trip('a', 0), trip('c', 10)]);
  assert.deepEqual([...xml.matchAll(/<trip id="([^"]+)"/g)].map((m) => m[1]), ['a', 'z', 'b', 'c']);
});

test('trip ties break by code point, not by locale (R-3)', () => {
  const trip = (id) => ({ id, type: 'car', depart_s: 0, from_edge: 'E0', to_edge: 'E9', speedFactor: 1, depart_lane: 0, depart_speed_mps: 15 });
  // localeCompare orders a < B < z; code point order is B < a < z.
  const xml = sumoTrips([trip('z'), trip('a'), trip('B')]);
  assert.deepEqual([...xml.matchAll(/<trip id="([^"]+)"/g)].map((m) => m[1]), ['B', 'a', 'z']);
});

test('the lane-change window is 1.5 s of travel plus the vehicle length past the zone end (R-2)', () => {
  assert.equal(LANE_CHANGE_CROSSING_S, 1.5);
  assert.equal(laneChangeWindowEndM(100, 20, 4.5), 100 + 1.5 * 20 + 4.5);
  assert.throws(() => laneChangeWindowEndM(100, -1, 4.5), /speed/);
  assert.throws(() => laneChangeWindowEndM(100, 20, 0), /length/);
});

test('no exported vType uses the emergency class, which the export reserves for lane-change blocks (F0-T8d)', () => {
  assert.ok(!Object.values(SUMO_CLASS).includes('emergency'));
  const xml = sumoVehicleTypes(Object.keys(SUMO_CLASS), { tau_s: 1, max_speed_mps: 50 });
  assert.ok(!/vClass="emergency"/.test(xml));
});

// Every attribute the exporter writes is a quoted one (provenance.md, Task 8 section), element by element.
const ALLOWED = {
  node: ['id', 'x', 'y', 'z', 'type'],
  edge: ['id', 'from', 'to', 'speed', 'numLanes', 'type', 'shape'],
  lane: ['index', 'allow', 'changeLeft', 'changeRight', 'speed', 'width', 'shape'],
  connection: ['from', 'to', 'fromLane', 'toLane', 'changeLeft', 'changeRight'],
  type: ['id'],
  restriction: ['vClass', 'speed'],
  vType: ['id', 'vClass', 'carFollowModel', 'sigma', 'tau', 'laneChangeModel', 'length', 'width', 'minGap', 'accel', 'decel', 'emergencyDecel', 'apparentDecel', 'maxSpeed'],
  trip: ['id', 'type', 'depart', 'from', 'to', 'departLane', 'departSpeed', 'arrivalLane', 'speedFactor']
};
const elementsOf = (xml) => [...xml.matchAll(/<([A-Za-z]+) ([^>]*?)\/?>/g)].map((m) => ({ name: m[1], attrs: readAttrs(m[2]) }));

test('every written attribute is on the quoted list, lane width is the Junction width, nodes are priority', () => {
  const p = params({}, [entrance(), exit()], { vehicle_types: ['car'], class_speed_limits: [{ vehicle_class: 'car', speed_mps: 25 }] });
  const t = buildFreewayTemplate(p, { ...DEAD, weave_connection: 'sumo-two-lane', class_speed_limits: 'map' }, { equivalence: true });
  const plain = exportEq(t);
  const trips = sumoTrips([{ id: 't', type: 'car', depart_s: 0, from_edge: 'E0', to_edge: 'E1', speedFactor: 1, depart_lane: 0, depart_speed_mps: 1, arrival_lane: 0 }]);
  const all = [plain.nodes_xml, plain.edges_xml, plain.connections_xml, plain.types_xml, trips, sumoVehicleTypes(['car'], { tau_s: 1, max_speed_mps: 50 })];
  const seen = new Set();
  for (const el of all.flatMap(elementsOf)) {
    if (!Object.hasOwn(ALLOWED, el.name)) continue;
    seen.add(el.name);
    for (const a of Object.keys(el.attrs)) assert.ok(ALLOWED[el.name].includes(a), `${el.name} writes ${a}`);
    if (el.name === 'node') assert.equal(el.attrs.type, 'priority');
  }
  assert.deepEqual([...seen].sort(), Object.keys(ALLOWED).sort());
  const width = new Map(t.map.lanes.map((l) => [l.id, l.width_m]));
  for (const r of plain.lane_table) {
    const [edgeId, index] = r.sumo_lane_id.split('_');
    const lane = edgesOf(plain.edges_xml).find((e) => e.id === edgeId).lanes[Number(index)];
    assert.equal(Number(lane.width), width.get(r.junction_lane_id), r.sumo_lane_id);
  }
});

test('sumo args never contain ramps.guess and always set step 0.1, duration 3, teleport -1', () => {
  const args = sumoArgs({ net: 'n.xml', routes: 'r.xml', seed: 7, end_s: 900, fcd: 'f.xml', collisions: 'c.xml', statistics: 's.xml', sumo_overtake_right: true });
  assert.ok(!args.some((a) => a.includes('ramps.guess')));
  const after = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(after('--step-length'), '0.1');
  assert.equal(after('--lanechange.duration'), '3');
  assert.equal(after('--time-to-teleport'), '-1');
  assert.equal(after('--collision.action'), 'warn');
  assert.equal(after('--seed'), '7');
  assert.equal(after('--end'), '900');
  assert.equal(after('--precision'), '6');
  assert.ok(args.includes('--no-step-log'));
  // The whole list, in order (the brief's base settings, then the overtake-right setting).
  assert.deepEqual(args, ['-n', 'n.xml', '-r', 'r.xml', '--step-length', '0.1', '--lanechange.duration', '3', '--time-to-teleport', '-1',
    '--collision.action', 'warn', '--collision-output', 'c.xml', '--statistic-output', 's.xml', '--seed', '7', '--end', '900',
    '--fcd-output', 'f.xml', '--no-step-log', '--precision', '6', '--lanechange.overtake-right', 'true']);
});

test('sumo args require sumo_overtake_right', () => {
  const base = { net: 'n.xml', routes: 'r.xml', seed: 7, end_s: 900, fcd: 'f.xml', collisions: 'c.xml', statistics: 's.xml' };
  assert.throws(() => sumoArgs(base), /^Error: sumo_overtake_right is required \(G12F0-N1\)$/);
  assert.throws(() => sumoArgs({ ...base, sumo_overtake_right: 'true' }), /sumo_overtake_right is required \(G12F0-N1\)/);
  assert.throws(() => sumoArgs({ ...base, sumo_overtake_right: 1 }), /sumo_overtake_right is required \(G12F0-N1\)/);
  const on = sumoArgs({ ...base, sumo_overtake_right: true });
  assert.deepEqual(on.slice(-2), ['--lanechange.overtake-right', 'true']);
  assert.deepEqual(sumoArgs({ ...base, sumo_overtake_right: false }).slice(-2), ['--lanechange.overtake-right', 'false']);
});

test('every edge writes the uniform speed in equivalence, ramps included', () => {
  const plain = exportEq(build());
  const edges = edgesOf(plain.edges_xml);
  assert.ok(edges.some((e) => e.lanes.length === 3), 'ramp edges exist');
  for (const e of edges) {
    assert.equal(Number(e.speed), Math.round(UNIFORM * 1e6) / 1e6, e.id);
    for (const l of e.lanes) assert.equal(Number(l.speed), Math.round(UNIFORM * 1e6) / 1e6, `${e.id} lane`);
  }
  assert.throws(() => exportSumoPlain(build(), {}), /uniform_speed_limit_mps is required/);
  // Outside equivalence each lane keeps its own limit, and the ramp lane is slower than the mainline.
  const t = buildFreewayTemplate(params(), DEAD);
  const own = exportSumoPlain(t);
  const ramp = sumoLaneAt(own, 'ramp-e1', 200);
  assert.equal(Number(ramp.lane.speed), Math.round((60 / 3.6) * 1e6) / 1e6);
  assert.equal(Number(ramp.edge.speed), Math.round((100 / 3.6) * 1e6) / 1e6);
});

// ---------------------------------------------------------------------------------------------------------------
// netconvert (black box): $SUMO_HOME/bin/netconvert first, then PATH.

function findNetconvert() {
  if (process.env.SUMO_HOME) {
    const home = join(process.env.SUMO_HOME, 'bin', 'netconvert');
    if (existsSync(home)) return home;
  }
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir && existsSync(join(dir, 'netconvert'))) return join(dir, 'netconvert');
  }
  return null;
}
const NETCONVERT = findNetconvert();
const findSumo = () => {
  const dirs = [...(process.env.SUMO_HOME ? [join(process.env.SUMO_HOME, 'bin')] : []), ...(process.env.PATH ?? '').split(delimiter)];
  return dirs.map((d) => join(d, 'sumo')).find((f) => existsSync(f)) ?? null;
};
const SUMO = findSumo();
const ARC = [{ kind: 'line', length_m: 600 }, { kind: 'arc', length_m: 300, curvature_per_m: 1 / 400 }, { kind: 'line', length_m: 1100 }];

async function checkNet(t, plain, tmpRoot, name, { twoLane = false, deadEnd = [] } = {}) {
  const dir = join(tmpRoot, name);
  const net = await buildSumoNet({ netconvert: NETCONVERT, dir, plain });
  const xml = await readFile(net, 'utf8');
  const lanes = new Map([...xml.matchAll(/<lane id="([^"]+)"[^>]*length="([^"]+)"/g)].map((m) => [m[1], Number(m[2])]));
  // Every exported SUMO lane exists in the network, and no extra edge was added.
  for (const r of plain.lane_table) assert.ok(lanes.has(r.sumo_lane_id), r.sumo_lane_id);
  const nets = new Set([...xml.matchAll(/<edge id="([^":]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...nets].sort(), edgesOf(plain.edges_xml).map((e) => e.id).sort());
  // The lane table covers every Junction lane interval, in order and without a gap.
  for (const l of t.map.lanes) {
    const rows = rowsOf(plain, l.id);
    assert.ok(rows.length > 0, l.id);
    assert.equal(rows[0].from_m, 0, l.id);
    const length = engineStations(l.centerline_m).at(-1);
    assert.ok(Math.abs(rows.at(-1).to_m - length) < 1e-9, `${l.id} ends at ${rows.at(-1).to_m}, lane is ${length}`);
    rows.slice(1).forEach((r, i) => assert.ok(Math.abs(r.from_m - rows[i].to_m) < 1e-9, `${l.id} gap`));
  }
  // SUMO averages the lane lengths of an edge (PlainXML.md lane `shape`), so a lane is compared with the mean Junction interval of
  // its edge: equal on straight edges, and the mean over offset lanes on a curve. The junction clip at a taper angle adds up to
  // about 0.25 m (measured).
  const byEdge = Map.groupBy(plain.lane_table, (r) => r.sumo_lane_id.split('_')[0]);
  for (const [edge, rows] of byEdge) {
    const mean = rows.reduce((s, r) => s + (r.to_m - r.from_m), 0) / rows.length;
    for (const r of rows) assert.ok(Math.abs(lanes.get(r.sumo_lane_id) - mean) < 0.5, `${r.sumo_lane_id} in ${edge}: ${lanes.get(r.sumo_lane_id)} vs mean ${mean}`);
  }
  // The built network keeps exactly the exported connections (the dead-end lane stays a dead end, the lane-1 exit connection survives),
  // and netconvert marked no acceleration lane (--ramps.guess-acceleration-lanes false).
  const key = (c) => `${c.from}|${c.fromLane}|${c.to}|${c.toLane}`;
  const built = new Set([...xml.matchAll(/<connection [^>]*>/g)].map((m) => readAttrs(m[0])).filter((c) => !c.from.startsWith(':')).map(key));
  assert.deepEqual([...built].sort(), connectionsOf(plain.connections_xml).map(key).sort());
  assert.ok(!/acceleration=/.test(xml));

  // F0-T8d: netconvert 1.28.0 drops "ignoring", so the built restrictions must equal the exported ones (class sets, so an omitted
  // attribute fails), and the lanes outside every zone really carry "emergency".
  const builtLane = new Map([...xml.matchAll(/<lane id="([^":][^"]*)"[^>]*>/g)].map((m) => [readAttrs(m[0]).id, readAttrs(m[0])]));
  const classes = (v) => (v === undefined ? '' : v.split(' ').sort().join(' '));
  // One measured exception: netconvert refuses a prohibition on a dead-end lane whose edge has other connected lanes ("Warning:
  // Ignoring changeLeft prohibition for 'E2_0' to avoid dead-end"), so SUMO may leave that lane anywhere along it. Junction has no
  // zone there. The exported file keeps the restriction; the runner lists the gap. Exactly these lanes may differ.
  const cons = connectionsOf(plain.connections_xml);
  const hasOut = (edge, k) => cons.some((c) => c.from === edge && Number(c.fromLane) === k);
  const jlane = new Map(plain.lane_table.map((r) => [r.sumo_lane_id, r.junction_lane_id]));
  const freed = new Set(); // SUMO "lane|attribute" pairs that netconvert did not keep
  const freedJunction = new Set();
  let blocked = 0;
  for (const e of edgesOf(plain.edges_xml)) {
    e.lanes.forEach((l, k) => {
      const b = builtLane.get(`${e.id}_${k}`);
      assert.equal(classes(b.allow), classes(l.allow), `${e.id}_${k} allow`);
      const dead = !hasOut(e.id, k) && e.lanes.some((_, j) => hasOut(e.id, j));
      for (const a of ['changeLeft', 'changeRight']) {
        if (dead && classes(b[a]) !== classes(l[a])) { assert.equal(classes(b[a]), '', `${e.id}_${k} ${a}`); freed.add(`${e.id}_${k}|${a}`); freedJunction.add(jlane.get(`${e.id}_${k}`)); } else assert.equal(classes(b[a]), classes(l[a]), `${e.id}_${k} ${a}`);
      }
      if (l.changeLeft === 'emergency') blocked += 1;
    });
  }
  assert.ok(blocked > 0);
  assert.deepEqual([...freedJunction].sort(), deadEnd);
  // R-1: the freed (lane, attribute) pairs are exactly the pairs netconvert warned about (netconvert.log holds its stderr).
  const log = await readFile(join(dir, 'netconvert.log'), 'utf8');
  const warned = new Set([...log.matchAll(/Ignoring (changeLeft|changeRight) prohibition for '([^']+)'/g)].map((m) => `${m[2]}|${m[1]}`));
  assert.deepEqual([...freed].sort(), [...warned].sort());

  // I-1: the built internal junction lanes carry the connection's restriction (SUMO_Road_Networks.md:253: lane changing on internal
  // lanes of straight connections is permitted, so an unrestricted internal lane starts changes the next edge forbids).
  const internal = new Map([...xml.matchAll(/<lane id="(:[^"]+)"[^>]*>/g)].map((m) => [m[1], readAttrs(m[0])]));
  const viaOf = [...xml.matchAll(/<connection [^>]*via="([^"]+)"[^>]*>/g)].map((m) => readAttrs(m[0])).filter((c) => !c.from.startsWith(':'));
  assert.ok(viaOf.length > 0 && internal.size > 0);
  const conByKey = new Map(cons.map((c) => [`${c.from}|${c.fromLane}|${c.to}|${c.toLane}`, c]));
  for (const c of viaOf) {
    const want = conByKey.get(`${c.from}|${c.fromLane}|${c.to}|${c.toLane}`);
    const lane = internal.get(c.via);
    assert.ok(want && lane, c.via);
    assert.ok(want.changeLeft !== undefined && want.changeRight !== undefined, `${c.via}: the exported connection carries no restriction`);
    for (const a of ['changeLeft', 'changeRight']) assert.equal(classes(lane[a]), classes(want[a]), `${c.via} ${a}`);
  }

  // F0-T8e: no normalisation, so the built network is in the Junction frame, and each built lane lies on its Junction centerline.
  assert.match(xml, /<location netOffset="0\.00,0\.00"/);
  const distance = (p, line) => Math.min(...line.slice(1).map((q, i) => {
    const a = line[i];
    const [dx, dy] = [q[0] - a[0], q[1] - a[1]];
    const f = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p[0] - a[0] - f * dx, p[1] - a[1] - f * dy);
  }));
  const centerline = new Map(t.map.lanes.map((l) => [l.id, l.centerline_m]));
  for (const r of plain.lane_table) {
    const shape = builtLane.get(r.sumo_lane_id).shape.split(' ').map((q) => q.split(',').map(Number));
    for (const q of shape) assert.ok(distance(q, centerline.get(r.junction_lane_id)) < 0.05, `${r.sumo_lane_id} at ${q}`);
  }

  // Junctions: every cut is a priority node with no foes; the exception is the exit nose under sumo-two-lane, where lane 1 yields
  // to lane 0 (Motorways.md:49-50).
  const exitNose = twoLane ? edgesOf(plain.edges_xml).find((e) => e.id.startsWith('R-ramp-x')).from : null;
  for (const chunk of xml.split('<junction ').slice(1)) {
    const j = readAttrs(chunk.slice(0, chunk.indexOf('>') + 1));
    if (j.id.startsWith(':')) continue;
    assert.ok(['priority', 'dead_end'].includes(j.type), `${j.id} is ${j.type}`);
    const foes = [...chunk.matchAll(/<request [^>]*>/g)].map((m) => readAttrs(m[0]).foes);
    if (j.id === exitNose) assert.ok(foes.some((f) => /1/.test(f)), 'the exit nose has the lane-1-yields pair');
    else for (const f of foes) assert.match(f, /^0*$/, `${j.id} has foes ${f}`);
  }
  return xml;
}

test('netconvert accepts the export and the lane table covers every Junction lane interval', { skip: NETCONVERT ? false : 'netconvert not found (neither $SUMO_HOME/bin/netconvert nor PATH)' }, async () => {
  const base = join(process.cwd(), '.verification', 'g12-f0');
  await mkdir(base, { recursive: true });
  const tmpRoot = await mkdtemp(join(base, 'sumo-export-test-'));
  try {
    // Dead-end entrance, parallel exit, uniform equivalence limit, the two-lane weave and a class map.
    const t1 = buildFreewayTemplate(params({}, [entrance(), exit()], { markings: { dashed: [[600, 900]] }, class_speed_limits: [{ vehicle_class: 'car', speed_mps: 25 }] }),
      { acceleration_lane: 'dead-end', weave_connection: 'sumo-two-lane', class_speed_limits: 'map', lane_permissions: 'static' }, { equivalence: true });
    const xml1 = await checkNet(t1, exportEq(t1), tmpRoot, 'a', { twoLane: true, deadEnd: ['ramp-e1'] });
    assert.match(xml1, /<restriction vClass="passenger" speed="25\.00"\/>/);
    // A curved alignment with a direct exit, outside equivalence (each lane's own limit).
    const t2 = buildFreewayTemplate(params({ length_m: 2000, alignment: ARC, emax: 0.06 },
      [{ kind: 'exit_direct', id: 'x1', side: 'right', at_m: 1500, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 }]));
    await checkNet(t2, exportSumoPlain(t2), tmpRoot, 'b');
    // lane changes are restricted where Junction has no zone: the written network keeps the restriction.
    assert.match(xml1, /changeLeft="passenger"/);
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

test('netconvert settings beyond the file flags are the three named non-defaults', () => {
  assert.deepEqual([...NETCONVERT_NONDEFAULTS], ['--default.junctions.radius 0', '--ramps.guess-acceleration-lanes false', '--offset.disable-normalization true']);
});

// I-1: SUMO starts a lane change on an internal junction lane only for some departure-speed phases (the internal lanes are 0.1 to 0.4 m
// long and a car moves 0.83 m per 0.1 s step), so the zone check runs over fleets that differ in departure speed. Cases 1 to 4 made the
// fast car change through-0 to through-1 at x = 1400 to 1412, outside every zone, on the exporter before the fix.
const PHASE_CASES = [
  { slow: 15, fast: 15, fastT: 2, others: false }, { slow: 15, fast: 15, fastT: 5, others: true }, { slow: 15, fast: 25, fastT: 10, others: true },
  { slow: 15, fast: 25, fastT: 5, others: false }, { slow: 8, fast: 25, fastT: 5, others: true }, { slow: 12, fast: 15, fastT: 2, others: false }
];

test('SUMO changes lane only inside zones for fleets of every departure-speed phase, and the required changes still happen', { skip: NETCONVERT && SUMO ? false : 'netconvert or sumo not found (neither $SUMO_HOME/bin nor PATH)' }, async () => {
  const base = join(process.cwd(), '.verification', 'g12-f0');
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'sumo-export-phase-'));
  try {
    const t = build();
    const plain = exportEq(t);
    const net = await buildSumoNet({ netconvert: NETCONVERT, dir, plain });
    const edgeOf = (laneId) => laneId.split('_')[0];
    const first = (id) => rowsOf(plain, id)[0].sumo_lane_id;
    const lastEdge = (id) => edgeOf(rowsOf(plain, id).at(-1).sumo_lane_id);
    const jlane = new Map(plain.lane_table.map((r) => [r.sumo_lane_id, r.junction_lane_id]));
    const successors = new Map(t.map.lanes.map((l) => [l.id, l.successors]));
    const laneById = new Map(t.map.lanes.map((l) => [l.id, l]));
    const xAt = (lane, s) => {
      const st = engineStations(lane.centerline_m);
      let j = 0;
      while (j + 2 < st.length && st[j + 1] < s) j += 1;
      return lane.centerline_m[j][0] + (s - st[j]) / (st[j + 1] - st[j]) * (lane.centerline_m[j + 1][0] - lane.centerline_m[j][0]);
    };
    const length = corridorVehicleFootprint('car').length_m;
    await writeFile(join(dir, 'types.rou.xml'), sumoVehicleTypes(['car'], { tau_s: 1, max_speed_mps: 2 * UNIFORM }));
    for (const c of PHASE_CASES) {
      const mk = (id, lane, end, depart_s, speedFactor, depart_speed_mps) => ({ id, type: 'car', depart_s, from_edge: edgeOf(first(lane)),
        to_edge: end === 'ramp-x1' ? edgeOf(first('ramp-x1')) : lastEdge(end), speedFactor, depart_lane: Number(first(lane).split('_')[1]), depart_speed_mps });
      const trips = [mk('slow', 'through-0', 'through-0', 0, 0.3, c.slow), mk('fast', 'through-0', 'through-0', c.fastT, 1.3, c.fast)];
      if (c.others) trips.push(mk('exit', 'through-1', 'ramp-x1', 40, 1, 15), mk('enter', 'ramp-e1', 'through-0', 10, 1, 15), mk('through', 'through-1', 'through-1', 20, 1, 15));
      await writeFile(join(dir, 'trips.rou.xml'), sumoTrips(trips));
      await execFileAsync(SUMO, sumoArgs({ net, routes: `${join(dir, 'types.rou.xml')},${join(dir, 'trips.rou.xml')}`, seed: 1, end_s: 300,
        fcd: join(dir, 'fcd.xml'), collisions: join(dir, 'collisions.xml'), statistics: join(dir, 'stats.xml'), sumo_overtake_right: true }));
      const track = new Map();
      for (const m of (await readFile(join(dir, 'fcd.xml'), 'utf8')).matchAll(/<vehicle [^>]*>/g)) {
        const v = readAttrs(m[0]);
        if (v.lane.startsWith(':')) continue;
        if (!track.has(v.id)) track.set(v.id, []);
        track.get(v.id).push({ x: Number(v.x), speed: Number(v.speed), lane: jlane.get(v.lane) });
      }
      const changes = new Map([...track].map(([id, list]) => [id, list.slice(1).flatMap((q, i) => (q.lane !== list[i].lane && !successors.get(list[i].lane).includes(q.lane)
        ? [{ from: list[i].lane, to: q.lane, x: q.x, speed: q.speed }] : []))]));
      const outside = [...changes].flatMap(([id, list]) => list.filter((ch) => !t.map.lane_change_zones.some((z) => z.source_lane_id === ch.from && z.target_lane_id === ch.to
        && xAt(laneById.get(ch.from), z.source_s_m[0]) - 1 <= ch.x && ch.x <= laneChangeWindowEndM(xAt(laneById.get(ch.from), z.source_s_m[1]), ch.speed, length))).map((ch) => ({ id, ...ch })));
      assert.deepEqual(outside, [], `${JSON.stringify(c)}: ${JSON.stringify(outside)}`);
      assert.deepEqual(changes.get('fast'), [], `${JSON.stringify(c)}: the fast car has no zone to change in`);
      if (c.others) {
        assert.deepEqual(changes.get('exit').map((ch) => `${ch.from}>${ch.to}`), ['through-1>through-0', 'through-0>decel-x1'], JSON.stringify(c));
        assert.deepEqual(changes.get('enter').map((ch) => `${ch.from}>${ch.to}`), ['ramp-e1>through-0'], JSON.stringify(c));
        assert.deepEqual(changes.get('through'), []);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('SUMO obeys the zones: exit and entrance trips use them, nothing else changes lane, and every trip loads', { skip: NETCONVERT && SUMO ? false : 'netconvert or sumo not found (neither $SUMO_HOME/bin nor PATH)' }, async () => {
  const base = join(process.cwd(), '.verification', 'g12-f0');
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'sumo-export-run-'));
  try {
    const t = build();
    const plain = exportEq(t);
    const net = await buildSumoNet({ netconvert: NETCONVERT, dir, plain });
    const first = (id) => rowsOf(plain, id)[0].sumo_lane_id;
    const edgeOf = (laneId) => laneId.split('_')[0];
    const indexOf = (laneId) => Number(laneId.split('_')[1]);
    const last = edgeOf(rowsOf(plain, 'through-0').at(-1).sumo_lane_id);
    const trip = (id, from, to, over = {}) => ({ id, type: 'car', depart_s: 0, from_edge: edgeOf(from), to_edge: to, speedFactor: 1, depart_lane: indexOf(from), depart_speed_mps: 15, ...over });
    // Listed out of departure order on purpose: sumoTrips sorts them. A slow car on lane 0 with a fast one behind it would change
    // lane under SUMO's defaults wherever it likes; Junction has no through-0 -> through-1 zone, so the fast car must stay.
    const trips = [
      trip('enter', first('ramp-e1'), last, { depart_s: 10 }),
      trip('fast', first('through-0'), last, { depart_s: 5, speedFactor: 1.3, depart_speed_mps: 25 }),
      trip('exit', first('through-1'), edgeOf(first('ramp-x1')), { depart_s: 40 }), // 1 -> 0, then onto the deceleration lane
      trip('slow', first('through-0'), last, { speedFactor: 0.3, depart_speed_mps: 8 }),
      trip('through', first('through-1'), last, { depart_s: 20 })
    ];
    await writeFile(join(dir, 'types.rou.xml'), sumoVehicleTypes(['car'], { tau_s: 1, max_speed_mps: 2 * UNIFORM }));
    await writeFile(join(dir, 'trips.rou.xml'), sumoTrips(trips));
    const args = sumoArgs({ net, routes: `${join(dir, 'types.rou.xml')},${join(dir, 'trips.rou.xml')}`, seed: 1, end_s: 600,
      fcd: join(dir, 'fcd.xml'), collisions: join(dir, 'collisions.xml'), statistics: join(dir, 'stats.xml'), sumo_overtake_right: true });
    const { stderr } = await execFileAsync(SUMO, args);
    assert.ok(!/ignoring/i.test(stderr), stderr); // "Route file should be sorted by departure time, ignoring ..."
    const stats = await readFile(join(dir, 'stats.xml'), 'utf8');
    assert.match(stats, /<vehicles loaded="5" inserted="5" running="0" waiting="0"\/>/);
    assert.match(stats, /<teleports total="0"/);

    // Lane changes, from the FCD: the Junction lane changes without a successor link between the two.
    const jlane = new Map(plain.lane_table.map((r) => [r.sumo_lane_id, r.junction_lane_id]));
    const successors = new Map(t.map.lanes.map((l) => [l.id, l.successors]));
    const track = new Map();
    for (const m of (await readFile(join(dir, 'fcd.xml'), 'utf8')).matchAll(/<vehicle [^>]*>/g)) {
      const v = readAttrs(m[0]);
      if (v.lane.startsWith(':')) continue;
      if (!track.has(v.id)) track.set(v.id, []);
      track.get(v.id).push({ x: Number(v.x), speed: Number(v.speed), lane: jlane.get(v.lane), sumoLane: v.lane });
    }
    const xAt = (lane, s) => {
      const st = engineStations(lane.centerline_m);
      let j = 0;
      while (j + 2 < st.length && st[j + 1] < s) j += 1;
      const f = (s - st[j]) / (st[j + 1] - st[j]);
      return lane.centerline_m[j][0] + f * (lane.centerline_m[j + 1][0] - lane.centerline_m[j][0]);
    };
    const laneById = new Map(t.map.lanes.map((l) => [l.id, l]));
    const changes = new Map();
    for (const [id, samples] of track) {
      changes.set(id, []);
      samples.slice(1).forEach((q, i) => {
        const p = samples[i];
        if (q.lane !== p.lane && !successors.get(p.lane).includes(q.lane)) changes.get(id).push({ from: p.lane, to: q.lane, x: q.x, speed: q.speed });
      });
    }
    // The centre crosses the lane line half-way through the 3 s change, and FCD x is the front bumper: window = 1.5 s of travel + length.
    const outside = [...changes].flatMap(([id, list]) => list.filter((c) => !t.map.lane_change_zones.some((z) => z.source_lane_id === c.from && z.target_lane_id === c.to
      && xAt(laneById.get(c.from), z.source_s_m[0]) - 1 <= c.x && c.x <= laneChangeWindowEndM(xAt(laneById.get(c.from), z.source_s_m[1]), c.speed, corridorVehicleFootprint('car').length_m))).map((c) => ({ id, ...c })));
    assert.deepEqual(outside, [], JSON.stringify(outside));
    assert.deepEqual(changes.get('fast'), [], 'the fast car stays behind the slow one: there is no through-0 to through-1 zone');
    assert.deepEqual(changes.get('through'), []);
    assert.deepEqual(changes.get('exit').map((c) => `${c.from}>${c.to}`), ['through-1>through-0', 'through-0>decel-x1']);
    assert.deepEqual(changes.get('enter').map((c) => `${c.from}>${c.to}`), ['ramp-e1>through-0']);
    // The exit trip ends on the ramp edge; the entrance trip leaves the ramp edge, runs on the dead-end lane, and reaches the mainline end.
    assert.equal(track.get('exit').at(-1).sumoLane, first('ramp-x1'));
    assert.equal(track.get('enter')[0].sumoLane, first('ramp-e1'));
    assert.ok(rowsOf(plain, 'ramp-e1').slice(1).some((r) => track.get('enter').some((q) => q.sumoLane === r.sumo_lane_id)), 'along the acceleration lane');
    assert.equal(edgeOf(track.get('enter').at(-1).sumoLane), last);
    assert.ok(!track.get('through').some((q) => q.sumoLane.startsWith('R-')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
