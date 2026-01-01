// G12 F1 Task 6: the interchange SUMO export and the per-carriageway measures. Every number in this file is a test fixture, not a
// model value, unless a comment cites a source. The diamond is the committed fixture research/g12-interchanges/diamond.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { assembleInterchange } from './freeway-interchange.mjs';
import { buildInterchangeSpec, loadInterchangeFixture } from './freeway-interchange-templates.mjs';
import { laneLineCrossings, stationCounts } from './freeway-measures.mjs';
import { deadEndLcPairs, findTool } from './freeway-equivalence.mjs';
import { seedFor } from './freeway-equivalence-stats.mjs';
import { runInterchangeSumoSeed, validateInterchangeEquivalence } from './freeway-equivalence-f1.mjs';
import { buildInterchangeNet, carriagewaySamples, exportInterchangeSumo, measureInterchange } from './freeway-interchange-sumo.mjs';

function diamond() {
  const { params, rules } = loadInterchangeFixture('diamond');
  return assembleInterchange(buildInterchangeSpec('diamond', { ...params, rules }));
}
const attrs = (text) => Object.fromEntries([...text.matchAll(/([A-Za-z_:][\w:.-]*)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const elements = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}\\s([^>]*?)/?>`, 'g'))].map((m) => attrs(m[1]));
const NETCONVERT = findTool('netconvert');
const SUMO = findTool('sumo');

const base = join(process.cwd(), '.verification', 'g12-f1');
async function scratch(tag) {
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, `interchange-sumo-${tag}-`));
}

// The diamond terminal plan (research/g12-interchanges/diamond.json terminal_plan) in SUMO form, by hand: movements in terminal order
// off_left, off_right, cross_through_sb, cross_through_nb, cross_right_to_on, cross_left_to_on; per plan phase G, then y, then all r.
const PLAN_PHASES = [
  [30, 'rrGGGr'], [3, 'rryyyr'], [2, 'rrrrrr'],
  [10, 'rrrrrG'], [3, 'rrrrry'], [2, 'rrrrrr'],
  [20, 'GGrrrr'], [3, 'yyrrrr'], [2, 'rrrrrr']
];

function tlLogics(tll) {
  return [...tll.matchAll(/<tlLogic\s([^>]*)>([\s\S]*?)<\/tlLogic>/g)].map((m) => ({ ...attrs(m[1]),
    phases: elements(m[2], 'phase').map((p) => [Number(p.duration), p.state]) }));
}

test('the diamond export has two traffic_light nodes with static tlLogic phases matching the plan', () => {
  const ic = diamond();
  const out = exportInterchangeSumo(ic);
  const lights = elements(out.nodes_xml, 'node').filter((n) => n.type === 'traffic_light');
  assert.equal(lights.length, 2);
  assert.ok(lights.every((n) => n.tlType === 'static'));
  assert.deepEqual(lights.map((n) => [Number(n.x), Number(n.y), Number(n.z)]), [[0, -80, 7], [0, 80, 7]]);
  const logics = tlLogics(out.tll_xml);
  assert.deepEqual(logics.map((l) => l.id).sort(), lights.map((n) => n.id).sort());
  for (const logic of logics) {
    assert.equal(logic.type, 'static');
    assert.equal(logic.offset, '0');
    assert.deepEqual(logic.phases, PLAN_PHASES);
  }
  // Every other node is an untyped-by-signal priority node; no node is a traffic light by accident.
  assert.ok(elements(out.nodes_xml, 'node').every((n) => n.type === 'traffic_light' || n.type === 'priority'));
});

test('every terminal connection carries tl and its linkIndex, and linkIndex order matches the state string', () => {
  const ic = diamond();
  const out = exportInterchangeSumo(ic);
  const edgeOf = new Map(out.lane_table.map((r) => [r.junction_lane_id, r.sumo_lane_id.split('_')[0]]));
  const controlled = elements(out.tll_xml, 'connection');
  assert.equal(controlled.length, 12);
  const logics = new Map(tlLogics(out.tll_xml).map((l) => [l.id, l]));
  for (const terminal of ic.terminals) {
    const first = terminal.movements[0];
    const tl = controlled.find((c) => c.from === edgeOf.get(first.incoming_lane_id) && c.to === edgeOf.get(first.outgoing_lane_id))?.tl;
    assert.ok(logics.has(tl), `${terminal.id}: its connections name one of the tlLogic ids`);
    const rows = controlled.filter((c) => c.tl === tl);
    assert.equal(rows.length, terminal.movements.length);
    for (const c of rows) {
      const index = Number(c.linkIndex);
      const movement = terminal.movements[index];
      assert.equal(c.from, edgeOf.get(movement.incoming_lane_id), `${terminal.id} linkIndex ${index}`);
      assert.equal(c.to, edgeOf.get(movement.outgoing_lane_id));
      assert.equal(c.fromLane, '0');
      assert.equal(c.toLane, '0');
      // The state character at linkIndex is G exactly in the green interval of the phase that serves this movement.
      const phases = logics.get(c.tl).phases;
      terminal.plan.phases.forEach((phase, p) => {
        const served = phase.movement_ids.some((id) => `${terminal.id}-${id}` === movement.id);
        assert.equal(phases[3 * p][1][index], served ? 'G' : 'r');
        assert.equal(phases[3 * p + 1][1][index], served ? 'y' : 'r');
        assert.equal(phases[3 * p + 2][1][index], 'r');
      });
    }
    assert.deepEqual(rows.map((c) => Number(c.linkIndex)).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5]);
    // The plain connection file holds the same connections, each with the movement path as its shape.
    const plain = elements(out.connections_xml, 'connection').filter((c) => rows.some((r) => r.from === c.from && r.to === c.to));
    assert.equal(plain.length, terminal.movements.length);
    assert.ok(plain.every((c) => c.shape.split(' ').every((point) => point.split(',').length === 3)));
  }
});

test('connector edges carry shapes with z, and netconvert accepts the export', { skip: NETCONVERT ? false : 'netconvert not found ($SUMO_HOME/bin, .junction-env/sumo/bin, PATH)' }, async () => {
  const ic = diamond();
  const out = exportInterchangeSumo(ic);
  const edges = new Map([...out.edges_xml.matchAll(/<edge\s([^>]*)>([\s\S]*?)<\/edge>/g)].map((m) => [attrs(m[1]).id, { ...attrs(m[1]), lanes: elements(m[2], 'lane') }]));
  for (const connector of ic.connectors) {
    const edge = edges.get(connector.id);
    assert.ok(edge, connector.id);
    for (const shape of [edge.shape, edge.lanes[0].shape]) {
      const points = shape.split(' ').map((p) => p.split(',').map(Number));
      assert.ok(points.every((p) => p.length === 3 && p.every(Number.isFinite)), connector.id);
      const lane = ic.map.lanes.find((l) => l.id === connector.id);
      assert.deepEqual([points[0][2], points.at(-1)[2]], [lane.centerline_m[0][2], lane.centerline_m.at(-1)[2]]);
      assert.ok(new Set(points.map((p) => p[2])).size > 2, `${connector.id} climbs between its ends`);
    }
  }
  const dir = await scratch('net');
  try {
    const { net, log } = await buildInterchangeNet({ netconvert: NETCONVERT, dir, plain: out });
    const xml = await readFile(net, 'utf8');
    assert.match(xml, /netOffset="0\.00,0\.00"/);
    assert.equal(typeof log, 'string');
    // The built net keeps the elevation of the connector lanes and the plan's signal program.
    // netconvert writes a point's z only when it is not 0 (observed: the first point of eb-off_0 is "-300.00,-13.75").
    const builtZ = elements(xml, 'lane').find((l) => l.id === 'eb-off_0').shape.split(' ').map((p) => Number(p.split(',')[2] ?? 0));
    assert.equal(builtZ[0], 0);
    assert.equal(builtZ.at(-1), 7);
    assert.ok(builtZ.every((z, i) => i === 0 || z >= builtZ[i - 1]), 'eb-off climbs monotonically to the crossroad level');
    for (const logic of tlLogics(xml)) assert.deepEqual(logic.phases, PLAN_PHASES);
    assert.equal(tlLogics(xml).length, 2);
    const linked = elements(xml, 'connection').filter((c) => c.tl !== undefined);
    assert.equal(linked.length, 12);
    for (const c of linked) {
      const mine = elements(out.tll_xml, 'connection').find((x) => x.from === c.from && x.to === c.to);
      assert.equal(c.linkIndex, mine.linkIndex);
      assert.equal(c.tl, mine.tl);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('structural_lanes are the terminal leg lanes, fixed from the template', () => {
  const ic = diamond();
  const out = exportInterchangeSumo(ic);
  const legs = ['T_S-W-in', 'T_S-S-in', 'T_S-N-in', 'T_S-N-out', 'T_S-S-out', 'T_S-E-out',
    'T_N-E-in', 'T_N-N-in', 'T_N-S-in', 'T_N-S-out', 'T_N-N-out', 'T_N-W-out'];
  assert.deepEqual(out.structural_lanes, [...legs].sort());
  // The list depends on the template only: no demand and no run enters the export.
  assert.deepEqual(exportInterchangeSumo(diamond()).structural_lanes, out.structural_lanes);
  assert.ok(out.gaps.includes('F1:terminal-yellow-rules'));
  assert.ok(!out.gaps.includes('F1:end-merge-no-sumo-form'), 'the diamond has no end-merge');
  // Every Junction lane has SUMO lanes, and every SUMO lane id splits into an edge with no "_" (the measures' edge separator).
  const mapped = new Set(out.lane_table.map((r) => r.junction_lane_id));
  assert.deepEqual([...mapped].sort(), ic.map.lanes.map((l) => l.id).sort());
  assert.ok(out.lane_table.every((r) => r.sumo_lane_id.split('_').length === 2));
});

// ---------------------------------------------------------------------------------------------------------------
// Per-carriageway measures.

const STEP = 0.5; // s, sample spacing of the synthetic tracks
// Synthetic local-frame tracks on one carriageway: a vehicle on each through lane, one that changes from through-0 to through-1 at
// x = 400 to 404 (a lane line crossing), and one that leaves by the exit ramp stub. Lane offsets are the template's own (lane width 3.5).
function localTracks(prefix) {
  const out = [];
  const add = (id, lane, speed, from, to, yAt) => {
    for (let x = from, t = 0; x <= to; x += speed * STEP, t += STEP) out.push({ t_s: t, id: `${prefix}${id}`, type: 'car', x, y: yAt(x), speed_mps: speed, lane_id: lane(x) });
  };
  add('a', () => 'through-0', 25, 5, 2995, () => 0);
  add('b', () => 'through-1', 25, 5, 2995, () => 3.5);
  add('c', () => 'through-2', 30, 5, 2995, () => 7);
  add('d', (x) => (x < 402 ? 'through-0' : 'through-1'), 20, 5, 2995, (x) => (x <= 400 ? 0 : x >= 404 ? 3.5 : (x - 400) * 3.5 / 4));
  return out;
}
const placeXY = (placement, [x, y]) => {
  const c = Math.cos(placement.heading_rad), s = Math.sin(placement.heading_rad);
  return [placement.x + x * c - y * s, placement.y + x * s + y * c];
};

test('measureInterchange gives the same carriageway counts as the F0 measures on the unplaced template', () => {
  const ic = diamond();
  for (const side of ['junction', 'sumo']) {
    const samples = [];
    const trips = [];
    for (const carriageway of ic.carriageways) {
      const local = localTracks(`${carriageway.id}-`);
      for (const s of local) {
        const [x, y] = placeXY(carriageway.placement, [s.x, s.y]);
        samples.push({ ...s, x, y, z: carriageway.placement.z, lane_id: side === 'junction' ? `${carriageway.id}-${s.lane_id}` : null });
      }
      for (const id of ['a', 'b', 'c', 'd']) trips.push({ id: `${carriageway.id}-${id}`, start_lane_id: `${carriageway.id}-through-0`, end_lane_ids: [`${carriageway.id}-through-0`] });
    }
    const result = measureInterchange(samples, ic, trips, { side, seed: 1 });
    assert.equal(result.side, side);
    assert.equal(result.q4_position_basis, 'reference_station');
    for (const carriageway of ic.carriageways) {
      const local = localTracks(`${carriageway.id}-`);
      const expected = stationCounts(local, carriageway.template, { period_s: 300 });
      const mine = result.station_counts.filter((r) => r.lane_id.startsWith(`${carriageway.id}-`))
        .map((r) => ({ ...r, lane_id: r.lane_id.slice(carriageway.id.length + 1) }));
      assert.deepEqual(mine.map((r) => [r.lane_id, r.section, r.interval, r.count]), expected.map((r) => [r.lane_id, r.section, r.interval, r.count]));
      for (const [k, r] of mine.entries()) {
        if (r.mean_speed_mps === null) assert.equal(expected[k].mean_speed_mps, null);
        else assert.ok(Math.abs(r.mean_speed_mps - expected[k].mean_speed_mps) < 1e-9);
      }
      assert.ok(expected.reduce((n, r) => n + r.count, 0) > 0, 'the fixture tracks cross station lines');
      const crossings = laneLineCrossings(local, carriageway.template, { q4_position_basis: 'reference_station' });
      const minec = result.crossings.filter((c) => c.carriageway_id === carriageway.id);
      assert.equal(minec.length, crossings.length);
      assert.equal(crossings.length, 1, 'vehicle d crosses one lane line');
      assert.ok(Math.abs(minec[0].reference_s_m - crossings[0].reference_s_m) < 1e-6);
      assert.ok(Math.abs(minec[0].s_m - crossings[0].s_m) < 1e-6);
      assert.equal(minec[0].from_lane, `${carriageway.id}-${crossings[0].from_lane}`);
    }
  }
});

test('a sample on the crossroad above a carriageway is not assigned to it', () => {
  const ic = diamond();
  // The NB crossroad lane passes over EB at x = 1.75 (crossroad lane centre, lane width 3.5); EB through-1 lies at y = -6.75.
  const over = { t_s: 1, id: 'v', type: 'car', x: 1.75, y: -6.75, speed_mps: 10 };
  // SUMO: assignment by x,y projection and the F1-R15 height band.
  assert.equal(carriagewaySamples([{ ...over, z: 7, lane_id: null }], ic, 'EB', { side: 'sumo' }).length, 0);
  assert.equal(carriagewaySamples([{ ...over, z: 0, lane_id: null }], ic, 'EB', { side: 'sumo' }).length, 1);
  assert.equal(carriagewaySamples([{ ...over, z: 4.3, lane_id: null }], ic, 'EB', { side: 'sumo' }).length, 0, '4.3 m is outside the 4.25 m band');
  // Junction: assignment by the engine's lane.
  assert.equal(carriagewaySamples([{ ...over, z: 7, lane_id: 'CR-NB-mid' }], ic, 'EB', { side: 'junction' }).length, 0);
  assert.equal(carriagewaySamples([{ ...over, z: 0, lane_id: 'EB-through-1' }], ic, 'EB', { side: 'junction' }).length, 1);
  // The assigned sample is in the carriageway's local frame: EB is placed at x = -1500, y = -10.25 (heading 0).
  const [local] = carriagewaySamples([{ ...over, z: 0, lane_id: null }], ic, 'EB', { side: 'sumo' });
  assert.ok(Math.abs(local.x - 1501.75) < 1e-9 && Math.abs(local.y - 3.5) < 1e-9);
  // A crossroad vehicle crossing over both carriageways adds nothing to their station counts on the SUMO side.
  const track = [];
  for (let y = -60, t = 0; y <= 60; y += 2, t += 0.1) track.push({ t_s: t, id: 'cr', type: 'car', x: 1.75, y, z: 7, speed_mps: 20, lane_id: null });
  const result = measureInterchange(track, ic, [{ id: 'cr', start_lane_id: 'CR-NB-in', end_lane_ids: ['CR-NB-out'] }], { side: 'sumo', seed: 1 });
  assert.equal(result.station_counts.filter((r) => /^(EB|WB)-/.test(r.lane_id)).reduce((n, r) => n + r.count, 0), 0);
  assert.equal(result.crossings.length, 0);
  // It is counted at the crossroad mid lane's midpoint line, the one surface lane it passes (CR-NB-mid spans y = -50 to 50).
  const mid = result.station_counts.find((r) => r.lane_id === 'CR-NB-mid');
  assert.equal(mid.count, 1);
});

// F1-C6 (controller ruling, fix round 1): every exported lane writes its own speed limit from the Junction map, i.e. the committed fixture
// (research/g12-interchanges/diamond.json: mainline.speed_limit_mps 27.78, connectors and crossroad 16.67; ramp lanes inherit 16.67).
const SPEED_6 = (v) => String(Math.round(v * 1e6) / 1e6); // the exporter's precision
function exportedLaneSpeeds(edgesXml) {
  const out = new Map();
  for (const m of edgesXml.matchAll(/<edge\s([^>]*)>([\s\S]*?)<\/edge>/g)) {
    const edge = attrs(m[1]);
    for (const lane of elements(m[2], 'lane')) out.set(`${edge.id}_${lane.index}`, { edge: edge.speed, lane: lane.speed });
  }
  return out;
}

test('every exported lane writes its own fixture speed limit (F1-C6): connectors at 16.67 m/s, the mainline at 27.78 m/s', async () => {
  const ic = diamond();
  const out = exportInterchangeSumo(ic);
  const speeds = exportedLaneSpeeds(out.edges_xml);
  const lane = new Map(ic.map.lanes.map((l) => [l.id, l]));
  for (const row of out.lane_table) {
    assert.equal(speeds.get(row.sumo_lane_id)?.lane, SPEED_6(lane.get(row.junction_lane_id).speed_limit_mps), `${row.junction_lane_id} (${row.sumo_lane_id})`);
  }
  const at = (id) => speeds.get(out.lane_table.find((r) => r.junction_lane_id === id).sumo_lane_id).lane;
  for (const id of ['eb-off', 'eb-on', 'wb-off', 'wb-on', 'CR-NB-mid', 'CR-SB-mid', 'T_S-W-in', 'EB-ramp-e1', 'WB-ramp-x1']) assert.equal(at(id), '16.666667', id);
  for (const id of ['EB-through-0', 'EB-through-2', 'WB-through-1', 'EB-decel-x1']) assert.equal(at(id), '27.777778', id);
  // No uniform-limit form remains (F1-C6 replaces it).
  assert.throws(() => exportInterchangeSumo(ic, { uniform_speed_limit_mps: 27.77777777777778 }), /F1-C6/);
  if (!NETCONVERT) return;
  const dir = await scratch('speeds');
  try {
    const { net } = await buildInterchangeNet({ netconvert: NETCONVERT, dir, plain: out });
    const built = new Map(elements(await readFile(net, 'utf8'), 'lane').map((l) => [l.id, l.speed]));
    assert.equal(built.get('eb-off_0'), '16.67');
    assert.equal(built.get('CR-NB-mid_0'), '16.67');
    assert.equal(built.get(out.lane_table.find((r) => r.junction_lane_id === 'EB-through-0').sumo_lane_id), '27.78');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 7: the trumpet export (research/g12-interchanges/trumpet.json). U3: no equivalence run for the trumpet; its export, tests and
// one 60 s smoke seed only.

function trumpet() {
  const { params, rules } = loadInterchangeFixture('trumpet');
  return assembleInterchange(buildInterchangeSpec('trumpet', { ...params, rules }));
}
const edgeRows = (xml) => [...xml.matchAll(/<edge\s([^>]*)>/g)].map((m) => attrs(m[1]));

test('the trumpet export writes the merge node with no type and lists its downstream lane as structural', async () => {
  const ic = trumpet();
  const out = exportInterchangeSumo(ic);
  const edges = new Map(edgeRows(out.edges_xml).map((e) => [e.id, e]));
  const nodes = new Map(elements(out.nodes_xml, 'node').map((n) => [n.id, n]));
  // M_out: both merge branches end at the node that starts SP-out; it has no type (netconvert decides; F0 R26).
  const merge = edges.get('SP-out').from;
  assert.equal(edges.get('a.to.c').to, merge);
  assert.equal(edges.get('b.to.c').to, merge);
  assert.equal(nodes.get(merge).type, undefined);
  assert.deepEqual([nodes.get(merge).x, nodes.get(merge).y, nodes.get(merge).z], ['-1.75', '-250', '0']);
  assert.ok(out.gaps.includes('F1:end-merge-no-sumo-form'));
  // D_in: SP-in ends at a priority node with exactly two outgoing edges, the two diverge branches, each with its connection.
  const diverge = edges.get('SP-in').to;
  assert.equal(nodes.get(diverge).type, 'priority');
  assert.deepEqual([...edges.values()].filter((e) => e.from === diverge).map((e) => e.id).sort(), ['c.to.a', 'c.to.b']);
  const connections = elements(out.connections_xml, 'connection');
  for (const to of ['c.to.a', 'c.to.b']) assert.ok(connections.some((c) => c.from === 'SP-in' && c.to === to), to);
  for (const from of ['a.to.c', 'b.to.c']) assert.ok(connections.some((c) => c.from === from && c.to === 'SP-out'), from);
  // Structural lanes, from the template only: the merged lane downstream of M_out (F1-R11). The trumpet has no terminal.
  assert.deepEqual(out.structural_lanes, ['SP-out']);
  assert.deepEqual(exportInterchangeSumo(trumpet()).structural_lanes, out.structural_lanes);
  assert.ok(!out.gaps.includes('F1:terminal-yellow-rules'));
  // Every Junction lane has its SUMO lane, and each lane writes its own fixture limit (F1-C6): the loop at 50 km/h.
  assert.deepEqual([...new Set(out.lane_table.map((r) => r.junction_lane_id))].sort(), ic.map.lanes.map((l) => l.id).sort());
  const speeds = exportedLaneSpeeds(out.edges_xml);
  assert.equal(speeds.get('b.to.c_0').lane, SPEED_6(50 / 3.6));
  assert.equal(speeds.get('SP-out_0').lane, SPEED_6(60 / 3.6));
  if (!NETCONVERT) return;
  const dir = await scratch('trumpet');
  try {
    const { net } = await buildInterchangeNet({ netconvert: NETCONVERT, dir, plain: out });
    const xml = await readFile(net, 'utf8');
    for (const id of ['a.to.c_0', 'b.to.c_0', 'c.to.a_0', 'c.to.b_0', 'SP-in_0', 'SP-out_0']) assert.ok(elements(xml, 'lane').some((l) => l.id === id), id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const TRUMPET_DEMAND = (() => {
  const { _comment, ...spec } = JSON.parse(readFileSync(new URL('./g12-equivalence/f1/trumpet.demand.json', import.meta.url), 'utf8'));
  return spec;
})();

test('the trumpet demand is the F1-R12 demand: 6,800 veh/h of cars over 1,200 s', () => {
  const ic = trumpet();
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const total = (pred) => TRUMPET_DEMAND.flows.filter(pred).reduce((n, f) => n + f.veh_per_h, 0);
  assert.equal(TRUMPET_DEMAND.duration_s, 1200);
  assert.ok(TRUMPET_DEMAND.flows.every((f) => JSON.stringify(f.composition) === '{"car":1}'));
  assert.ok(near(total(() => true), 6800));
  for (const c of ['EB', 'WB']) {
    for (const k of [0, 1, 2]) assert.ok(near(total((f) => f.entry_lane_id === `${c}-through-${k}`), 1000));
    assert.ok(near(total((f) => f.entry_lane_id.startsWith(`${c}-`) && f.exit_lane_id === 'SP-out'), 400));
    assert.ok(near(total((f) => f.entry_lane_id === 'SP-in' && f.exit_lane_id === `${c}-through-0`), 400));
  }
  assert.doesNotThrow(() => validateInterchangeEquivalence(ic, TRUMPET_DEMAND));
});

test('the trumpet smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports', { skip: SUMO && NETCONVERT ? false : 'sumo or netconvert not found ($SUMO_HOME/bin, .junction-env/sumo/bin, PATH)' }, async () => {
  const ic = trumpet();
  const dir = await scratch('trumpet-smoke');
  try {
    const r = await runInterchangeSumoSeed(ic, { ...TRUMPET_DEMAND, duration_s: 60 }, seedFor(0, 0), { sumo: SUMO, netconvert: NETCONVERT, dir, sumo_overtake_right: true });
    assert.equal(r.side, 'sumo');
    assert.equal(r.failures.teleports, 0);
    assert.ok(Number.isInteger(r.failures.collisions));
    for (const c of ['EB', 'WB']) {
      assert.ok(r.station_counts.filter((row) => row.lane_id.startsWith(`${c}-`)).reduce((n, row) => n + row.count, 0) > 0, `${c} has station counts`);
    }
    for (const connector of ic.connectors) assert.ok(r.station_counts.some((row) => row.lane_id === connector.id), `${connector.id} has a midpoint row`);
    assert.ok(r.structural_station_counts.length > 0 && r.structural_station_counts.every((row) => row.lane_id === 'SP-out'));
    assert.equal(r.in_flight_at_end, 0);
    assert.equal(r.not_inserted, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Fix round 1, F1-C7: structural lanes are the merged lane and the connector lanes downstream of it (F1-R11 and the Task 7 brief); a
// downstream surface lane is not structural. Fixture (not a model value): two connectors merge into the surface lane `joined`, which feeds
// the surface lane `after`, then the connector `cj` to EB's dead-end entrance e1.
function mergeChain() {
  const mainline = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 };
  const road = (id, points_m, successors = []) => ({ id, points_m, design_speed_kph: 60, speed_limit_mps: 10, successors });
  const link = (id, from, to) => ({ id, type: 'direct', design_speed_kph: 60, emax: 0.06, speed_limit_mps: 60 / 3.6, turn: 'reverse',
    spiral_length_m: 30, from, to });
  return assembleInterchange({
    id: 'merge-chain',
    carriageways: [{ id: 'EB', placement: { x: 0, y: 0, z: 0, heading_rad: 0 }, rules: { acceleration_lane: 'dead-end' },
      params: { mainline, vehicle_types: ['car'], elements: [{ kind: 'entrance_parallel', id: 'e1', at_m: 1500, side: 'right', ramp_lanes: 1,
        ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 }] } }],
    surface: [road('a-in', [[500, -63.5, 0], [600, -63.5, 0]]), road('b-in', [[500, -30, 0], [600, -30, 0]]),
      road('joined', [[900, -60, 0], [950, -60, 0]], ['after']), road('after', [[950, -60, 0], [1000, -60, 0]])],
    junctions: [{ id: 'M', kind: 'merge', lane: 'joined', branches: ['cw', 'cs'] }],
    connectors: [link('cw', { surface: 'a-in', end: 'end' }, { junction: 'M' }), link('cs', { surface: 'b-in', end: 'end' }, { junction: 'M' }),
      link('cj', { surface: 'after', end: 'end' }, { carriageway: 'EB', element_id: 'e1' })]
  });
}

test('structural lanes reach past the merged lane to a downstream connector, and leave a downstream surface lane out (F1-C7)', () => {
  const out = exportInterchangeSumo(mergeChain());
  assert.ok(out.gaps.includes('F1:end-merge-no-sumo-form'));
  assert.deepEqual(out.structural_lanes, ['cj', 'joined']);
  assert.ok(!out.structural_lanes.includes('after'), 'a surface lane downstream of the merged lane is not structural');
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 8: the partial cloverleaf A2 (research/g12-interchanges/parclo_a2.json). U3: no equivalence run for it; its export, tests and
// one 60 s smoke seed only.

function parclo() {
  const { params, rules } = loadInterchangeFixture('parclo_a2');
  return assembleInterchange(buildInterchangeSpec('parclo_a2', { ...params, rules }));
}

test('the parclo A2 export writes each loop gore as a priority node with two outgoing edges, and its structural lanes are the terminal legs', async () => {
  const ic = parclo();
  const out = exportInterchangeSumo(ic);
  const edges = new Map(edgeRows(out.edges_xml).map((e) => [e.id, e]));
  const nodes = new Map(elements(out.nodes_xml, 'node').map((n) => [n.id, n]));
  const connections = elements(out.connections_xml, 'connection');
  for (const [mid, low, loop, gore] of [['CR-SB-mid', 'CR-SB-low', 'eb-e1', [-1.75, -30, 7]], ['CR-NB-mid', 'CR-NB-high', 'wb-e1', [1.75, 30, 7]]]) {
    const node = edges.get(mid).to;
    assert.equal(nodes.get(node).type, 'priority');
    assert.deepEqual([nodes.get(node).x, nodes.get(node).y, nodes.get(node).z].map(Number), gore);
    assert.deepEqual([...edges.values()].filter((e) => e.from === node).map((e) => e.id).sort(), [loop, low].sort());
    for (const to of [loop, low]) assert.ok(connections.some((c) => c.from === mid && c.to === to), `${mid} to ${to}`);
  }
  const legs = ['T_S-W-in', 'T_S-S-in', 'T_S-N-in', 'T_S-N-out', 'T_S-S-out', 'T_S-E-out',
    'T_N-E-in', 'T_N-N-in', 'T_N-S-in', 'T_N-S-out', 'T_N-N-out', 'T_N-W-out'];
  assert.deepEqual(out.structural_lanes, [...legs].sort());
  assert.deepEqual(exportInterchangeSumo(parclo()).structural_lanes, out.structural_lanes);
  assert.ok(!out.gaps.includes('F1:end-merge-no-sumo-form'), 'the parclo A2 has no end-merge');
  assert.ok(out.gaps.includes('F1:terminal-yellow-rules'));
  assert.deepEqual([...new Set(out.lane_table.map((r) => r.junction_lane_id))].sort(), ic.map.lanes.map((l) => l.id).sort());
  // F1-C6: every lane writes its own limit; the loops are at 50 km/h, the diagonals at 60 km/h.
  const speeds = exportedLaneSpeeds(out.edges_xml);
  assert.equal(speeds.get('eb-e1_0').lane, SPEED_6(50 / 3.6));
  assert.equal(speeds.get('eb-e2_0').lane, SPEED_6(60 / 3.6));
  assert.equal(speeds.get('wb-off_0').lane, SPEED_6(60 / 3.6));
  if (!NETCONVERT) return;
  const dir = await scratch('parclo');
  try {
    const { net } = await buildInterchangeNet({ netconvert: NETCONVERT, dir, plain: out });
    const xml = await readFile(net, 'utf8');
    for (const id of ['eb-e1_0', 'wb-e1_0', 'eb-e2_0', 'wb-e2_0', 'eb-off_0', 'wb-off_0', 'CR-SB-low_0', 'CR-NB-high_0']) assert.ok(elements(xml, 'lane').some((l) => l.id === id), id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const PARCLO_DEMAND = (() => {
  const { _comment, ...spec } = JSON.parse(readFileSync(new URL('./g12-equivalence/f1/parclo_a2.demand.json', import.meta.url), 'utf8'));
  return spec;
})();

test('the parclo A2 demand is the F1-R12 demand: 8,200 veh/h of cars over 1,200 s', () => {
  const ic = parclo();
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const total = (pred) => PARCLO_DEMAND.flows.filter(pred).reduce((n, f) => n + f.veh_per_h, 0);
  assert.equal(PARCLO_DEMAND.duration_s, 1200);
  assert.ok(PARCLO_DEMAND.flows.every((f) => JSON.stringify(f.composition) === '{"car":1}'));
  assert.ok(near(total(() => true), 8200));
  for (const c of ['EB', 'WB']) {
    for (const k of [0, 1, 2]) assert.ok(near(total((f) => f.entry_lane_id === `${c}-through-${k}`), 1000));
    assert.ok(near(total((f) => f.entry_lane_id.startsWith(`${c}-`) && f.exit_lane_id.startsWith('CR-')), 400));
    assert.ok(near(total((f) => f.entry_lane_id.startsWith('CR-') && f.exit_lane_id === `${c}-through-0`), 800));
  }
  // One feeder per entrance: the loop from the same-side approach, the terminal right turn from the other.
  const flow = (a, b) => PARCLO_DEMAND.flows.find((f) => f.entry_lane_id === a && f.exit_lane_id === b)?.veh_per_h;
  for (const [a, b] of [['CR-SB-in', 'EB-through-0'], ['CR-NB-in', 'EB-through-0'], ['CR-NB-in', 'WB-through-0'], ['CR-SB-in', 'WB-through-0']]) assert.equal(flow(a, b), 400);
  for (const c of ['NB', 'SB']) assert.equal(flow(`CR-${c}-in`, `CR-${c}-out`), 300);
  assert.doesNotThrow(() => validateInterchangeEquivalence(ic, PARCLO_DEMAND));
});

test('the parclo A2 smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports', { skip: SUMO && NETCONVERT ? false : 'sumo or netconvert not found ($SUMO_HOME/bin, .junction-env/sumo/bin, PATH)' }, async () => {
  const ic = parclo();
  const dir = await scratch('parclo-smoke');
  try {
    const r = await runInterchangeSumoSeed(ic, { ...PARCLO_DEMAND, duration_s: 60 }, seedFor(0, 0), { sumo: SUMO, netconvert: NETCONVERT, dir, sumo_overtake_right: true });
    assert.equal(r.side, 'sumo');
    assert.equal(r.failures.teleports, 0);
    assert.ok(Number.isInteger(r.failures.collisions));
    for (const c of ['EB', 'WB']) {
      assert.ok(r.station_counts.filter((row) => row.lane_id.startsWith(`${c}-`)).reduce((n, row) => n + row.count, 0) > 0, `${c} has station counts`);
    }
    for (const connector of ic.connectors) assert.ok(r.station_counts.some((row) => row.lane_id === connector.id), `${connector.id} has a midpoint row`);
    assert.ok(r.structural_station_counts.length > 0);
    assert.equal(r.in_flight_at_end, 0);
    assert.equal(r.not_inserted, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 10: the cloverleaf and the cloverleaf with CD roads (research/g12-interchanges/cloverleaf.json and cloverleaf_cd.json). U3: no
// equivalence run; the export, tests and one 60 s smoke seed per variant only.

function clover(type) {
  const { params, rules } = loadInterchangeFixture(type);
  return assembleInterchange(buildInterchangeSpec(type, { ...params, rules }));
}
const cloverDemand = (name) => {
  const { _comment, ...spec } = JSON.parse(readFileSync(new URL(`./g12-equivalence/f1/${name}.demand.json`, import.meta.url), 'utf8'));
  return spec;
};
const CLOVER_DEMAND = { cloverleaf: cloverDemand('cloverleaf'), cloverleaf_cd: cloverDemand('cloverleaf_cd') };

test('the cloverleaf export has no terminal, no merge and no structural lane, and each lane writes its own limit', async () => {
  const ic = clover('cloverleaf');
  const out = exportInterchangeSumo(ic);
  assert.deepEqual(out.structural_lanes, []);
  assert.ok(!out.gaps.includes('F1:end-merge-no-sumo-form') && !out.gaps.includes('F1:terminal-yellow-rules'));
  assert.deepEqual(elements(out.tll_xml, 'tlLogic'), []);
  assert.ok(elements(out.nodes_xml, 'node').every((n) => n.type === 'priority'));
  assert.deepEqual([...new Set(out.lane_table.map((r) => r.junction_lane_id))].sort(), ic.map.lanes.map((l) => l.id).sort());
  const edges = new Map(edgeRows(out.edges_xml).map((e) => [e.id, e]));
  const speeds = exportedLaneSpeeds(out.edges_xml);
  // F1-C6: the loops are at 50 km/h and the outer connectors at 60 km/h.
  assert.equal(speeds.get('eb.to.nb_0').lane, SPEED_6(50 / 3.6));
  assert.equal(speeds.get('eb.to.sb_0').lane, SPEED_6(60 / 3.6));
  // Each connector edge runs from its exit ramp stub's free node to its entrance ramp stub's free node, with z at both ends.
  for (const [id, from, to] of [['eb.to.sb', 'EB', 'SB'], ['sb.to.eb', 'SB', 'EB']]) {
    assert.ok(edges.has(id));
    const points = edges.get(id).shape.split(' ').map((p) => p.split(',').map(Number));
    assert.equal(points[0][2], from === 'EB' ? 0 : 7);
    assert.equal(points.at(-1)[2], to === 'EB' ? 0 : 7);
  }
  const connections = elements(out.connections_xml, 'connection');
  for (const [from, to] of [['EB-R-ramp-x1', 'eb.to.sb'], ['eb.to.sb', 'SB-R-ramp-e2'], ['EB-R-ramp-x2', 'eb.to.nb'], ['eb.to.nb', 'NB-R-ramp-e1']]) {
    assert.ok(connections.some((c) => c.from === from && c.to === to), `${from} to ${to}`);
  }
  if (!NETCONVERT) return;
  const dir = await scratch('clover');
  try {
    const { net } = await buildInterchangeNet({ netconvert: NETCONVERT, dir, plain: out });
    const xml = await readFile(net, 'utf8');
    for (const id of ['eb.to.sb_0', 'sb.to.wb_0', 'wb.to.nb_0', 'nb.to.eb_0', 'eb.to.nb_0', 'nb.to.wb_0', 'wb.to.sb_0', 'sb.to.eb_0']) {
      assert.ok(elements(xml, 'lane').some((l) => l.id === id), id);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the cloverleaf CD export joins each CD road to its mainline through the reverse curves, with the CD limit of 80 km/h', async () => {
  const ic = clover('cloverleaf_cd');
  const out = exportInterchangeSumo(ic);
  assert.deepEqual(out.structural_lanes, []);
  assert.ok(!out.gaps.includes('F1:end-merge-no-sumo-form'));
  assert.deepEqual([...new Set(out.lane_table.map((r) => r.junction_lane_id))].sort(), ic.map.lanes.map((l) => l.id).sort());
  const edges = new Map(edgeRows(out.edges_xml).map((e) => [e.id, e]));
  const nodes = new Map(elements(out.nodes_xml, 'node').map((n) => [n.id, n]));
  const connections = elements(out.connections_xml, 'connection');
  const speeds = exportedLaneSpeeds(out.edges_xml);
  assert.equal(speeds.get('eb.xc_0').lane, SPEED_6(80 / 3.6));
  assert.equal(speeds.get('eb.ec_0').lane, SPEED_6(70 / 3.6));
  assert.equal(speeds.get('cd.eb.to.sb_0').lane, SPEED_6(50 / 3.6));
  // eb_xc leaves EB's xc ramp stub and ends at the first node of the CD road; eb_ec starts at the CD road's last node.
  const firstCd = lane => out.lane_table.find((r) => r.junction_lane_id === lane);
  const lastCd = (lane) => out.lane_table.filter((r) => r.junction_lane_id === lane).at(-1);
  const edgeOf = (sumoLane) => sumoLane.slice(0, sumoLane.lastIndexOf('_'));
  const cdStart = edges.get(edgeOf(firstCd('CD_EB-through-0').sumo_lane_id)).from;
  const cdEnd = edges.get(edgeOf(lastCd('CD_EB-through-0').sumo_lane_id)).to;
  assert.equal(edges.get('eb.xc').to, cdStart);
  assert.equal(edges.get('eb.ec').from, cdEnd);
  assert.deepEqual([nodes.get(cdStart).x, nodes.get(cdStart).y], ['-1600', '-90.25']);
  assert.deepEqual([nodes.get(cdEnd).x, nodes.get(cdEnd).y], ['1600', '-90.25']);
  for (const [from, to] of [['EB-R-ramp-xc', 'eb.xc'], ['eb.ec', 'EB-R-ramp-ec'], ['CD.EB-R-ramp-x1', 'cd.eb.to.sb'], ['cd.eb.to.nb', 'CD.NB-R-ramp-e1']]) {
    assert.ok(connections.some((c) => c.from === from && c.to === to), `${from} to ${to}`);
  }
  assert.ok(connections.some((c) => c.from === 'eb.xc' && c.to === edgeOf(firstCd('CD_EB-through-0').sumo_lane_id)));
  assert.ok(connections.some((c) => c.from === edgeOf(lastCd('CD_EB-through-0').sumo_lane_id) && c.to === 'eb.ec'));
  if (!NETCONVERT) return;
  const dir = await scratch('clover-cd');
  try {
    const { net, log } = await buildInterchangeNet({ netconvert: NETCONVERT, dir, plain: out });
    const xml = await readFile(net, 'utf8');
    for (const id of ['eb.xc_0', 'eb.ec_0', 'sb.xc_0', 'wb.ec_0', 'cd.eb.to.sb_0', 'cd.eb.to.nb_0']) assert.ok(elements(xml, 'lane').some((l) => l.id === id), id);
    // Eight carriageways free one dead-end lane-change prohibition each. netconvert aggregates a warning that occurs more than five times
    // into one "total messages" line without the lane ids, which the freed-piece mapping cannot read; the log option keeps every line.
    assert.deepEqual(deadEndLcPairs(log).map((p) => p.sumo_lane_id).sort(),
      ['CD.EB-E7_0', 'CD.NB-E7_0', 'CD.SB-E7_0', 'CD.WB-E7_0', 'EB-E7_0', 'NB-E7_0', 'SB-E7_0', 'WB-E7_0']);
    assert.ok(!/total messages/.test(log));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the cloverleaf demands are the F1-R12 demands: 12,000 veh/h of cars over 1,200 s, every exit flow the neighbour\'s entrance flow', () => {
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  for (const [type, exitLanes] of [['cloverleaf', [0, 1, 2]], ['cloverleaf_cd', [0]]]) {
    const demand = CLOVER_DEMAND[type], ic = clover(type);
    const total = (pred) => demand.flows.filter(pred).reduce((n, f) => n + f.veh_per_h, 0);
    assert.equal(demand.duration_s, 1200);
    assert.ok(demand.flows.every((f) => JSON.stringify(f.composition) === '{"car":1}'));
    assert.ok(near(total(() => true), 12000), type);
    for (const [i, c] of ['EB', 'SB', 'WB', 'NB'].entries()) {
      for (const k of [0, 1, 2]) assert.ok(near(total((f) => f.entry_lane_id === `${c}-through-${k}`), 1000), `${type} ${c}-through-${k}`);
      // The carriageway's exits take 400 veh/h per exit (x1 and x2 in the plain layout, the one xc in the CD layout) ...
      const leaving = total((f) => f.entry_lane_id.startsWith(`${c}-`) && f.exit_lane_id !== f.entry_lane_id);
      assert.ok(near(leaving, type === 'cloverleaf' ? 800 : 400), `${type} ${c} exits`);
      // ... and its through-0 receives 400 veh/h at each entrance: e1 from its loop and e2 from its outer connector, or the one ec.
      assert.ok(near(total((f) => f.exit_lane_id === `${c}-through-0` && f.entry_lane_id !== f.exit_lane_id), type === 'cloverleaf' ? 800 : 400),
        `${type} ${c} entrances`);
      assert.ok(demand.flows.filter((f) => f.entry_lane_id.startsWith(`${c}-`) && f.exit_lane_id !== f.entry_lane_id)
        .every((f) => exitLanes.includes(Number(f.entry_lane_id.at(-1)))), `${type} ${c}: exits leave from ${exitLanes}`);
    }
    assert.doesNotThrow(() => validateInterchangeEquivalence(ic, demand), type);
  }
  // The demand limit is the fastest mainline limit: a CD road at 80 km/h is accepted below it, a demand limit nobody has is refused.
  assert.throws(() => validateInterchangeEquivalence(clover('cloverleaf_cd'), { ...CLOVER_DEMAND.cloverleaf_cd, speed_limit_mps: 80 / 3.6 }),
    /is below carriageway EB's mainline limit/);
  assert.throws(() => validateInterchangeEquivalence(clover('cloverleaf_cd'), { ...CLOVER_DEMAND.cloverleaf_cd, speed_limit_mps: 120 / 3.6 }),
    /is no carriageway's mainline limit/);
});

for (const type of ['cloverleaf', 'cloverleaf_cd']) {
  test(`the ${type} smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports`,
    { skip: SUMO && NETCONVERT ? false : 'sumo or netconvert not found ($SUMO_HOME/bin, .junction-env/sumo/bin, PATH)' }, async () => {
    const ic = clover(type);
    const dir = await scratch(`${type}-smoke`);
    try {
      const r = await runInterchangeSumoSeed(ic, { ...CLOVER_DEMAND[type], duration_s: 60 }, seedFor(0, 0), { sumo: SUMO, netconvert: NETCONVERT, dir, sumo_overtake_right: true });
      assert.equal(r.side, 'sumo');
      assert.equal(r.failures.teleports, 0);
      assert.ok(Number.isInteger(r.failures.collisions));
      for (const c of ic.carriageways.map((row) => row.id)) {
        assert.ok(r.station_counts.filter((row) => row.lane_id.startsWith(`${c}-`)).reduce((n, row) => n + row.count, 0) > 0, `${c} has station counts`);
      }
      for (const connector of ic.connectors) assert.ok(r.station_counts.some((row) => row.lane_id === connector.id), `${connector.id} has a midpoint row`);
      assert.deepEqual(r.structural_station_counts, []);
      assert.equal(r.in_flight_at_end, 0);
      assert.equal(r.not_inserted, 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 11: the directional Y (research/g12-interchanges/directional_y.json). U3: no equivalence run for it; its export, tests and one
// 60 s smoke seed only.

function directionalY() {
  const { params, rules } = loadInterchangeFixture('directional_y');
  return assembleInterchange(buildInterchangeSpec('directional_y', { ...params, rules }));
}
const Y_DEMAND = (() => {
  const { _comment, ...spec } = JSON.parse(readFileSync(new URL('./g12-equivalence/f1/directional_y.demand.json', import.meta.url), 'utf8'));
  return spec;
})();

test('the directional Y export writes the merge node with no type, the diverge as a priority node, and the left added lane at the highest index of EB', async () => {
  const ic = directionalY();
  const out = exportInterchangeSumo(ic);
  const edges = new Map(edgeRows(out.edges_xml).map((e) => [e.id, e]));
  const nodes = new Map(elements(out.nodes_xml, 'node').map((n) => [n.id, n]));
  const merge = edges.get('BR-out').from;
  assert.equal(edges.get('eb.to.br').to, merge);
  assert.equal(edges.get('wb.to.br').to, merge);
  assert.equal(nodes.get(merge).type, undefined);
  assert.deepEqual([nodes.get(merge).x, nodes.get(merge).y, nodes.get(merge).z], ['1.75', '230', '7']);
  assert.ok(out.gaps.includes('F1:end-merge-no-sumo-form'));
  const diverge = edges.get('BR-in').to;
  assert.equal(nodes.get(diverge).type, 'priority');
  assert.deepEqual([...edges.values()].filter((e) => e.from === diverge).map((e) => e.id).sort(), ['br.to.eb', 'br.to.wb']);
  // The merged lane is structural (F1-R11, F1-C7); the Y has no terminal and no connector downstream of M_br.
  assert.deepEqual(out.structural_lanes, ['BR-out']);
  assert.ok(!out.gaps.includes('F1:terminal-yellow-rules'));
  assert.deepEqual([...new Set(out.lane_table.map((r) => r.junction_lane_id))].sort(), ic.map.lanes.map((l) => l.id).sort());
  // EB's left lanes: on every edge that has EB-decel-xL or EB-ramp-eL's mainline part, it is the leftmost lane (PlainXML.md:560).
  const xml = new Map([...out.edges_xml.matchAll(/<edge id="([^"]+)"[^>]*>([\s\S]*?)<\/edge>/g)].map((m) => [m[1], elements(m[2], 'lane').length]));
  for (const id of ['EB-decel-xL', 'EB-ramp-eL']) {
    const rows = out.lane_table.filter((r) => r.junction_lane_id === id && !r.sumo_lane_id.startsWith('R-'));
    assert.ok(rows.length > 0, id);
    for (const row of rows) {
      const [edge, index] = row.sumo_lane_id.split('_');
      assert.equal(Number(index), xml.get(edge) - 1, `${id} on ${edge}`);
    }
  }
  const speeds = exportedLaneSpeeds(out.edges_xml);
  assert.equal(speeds.get('eb.to.br_0').lane, SPEED_6(60 / 3.6));
  assert.equal(speeds.get('BR-out_0').lane, SPEED_6(80 / 3.6));
  if (!NETCONVERT) return;
  const dir = await scratch('directional-y');
  try {
    const { net } = await buildInterchangeNet({ netconvert: NETCONVERT, dir, plain: out });
    const built = await readFile(net, 'utf8');
    for (const id of ['eb.to.br_0', 'wb.to.br_0', 'br.to.eb_0', 'br.to.wb_0', 'BR-in_0', 'BR-out_0']) assert.ok(elements(built, 'lane').some((l) => l.id === id), id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the directional Y demand is the F1-R12 demand: 6,800 veh/h of cars over 1,200 s, the left entrance ending on EB-through-2 (F1-C17)', () => {
  const ic = directionalY();
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const total = (pred) => Y_DEMAND.flows.filter(pred).reduce((n, f) => n + f.veh_per_h, 0);
  assert.equal(Y_DEMAND.duration_s, 1200);
  assert.ok(Y_DEMAND.flows.every((f) => JSON.stringify(f.composition) === '{"car":1}'));
  assert.ok(near(total(() => true), 6800));
  for (const c of ['EB', 'WB']) {
    for (const k of [0, 1, 2]) assert.ok(near(total((f) => f.entry_lane_id === `${c}-through-${k}`), 1000));
    assert.ok(near(total((f) => f.entry_lane_id.startsWith(`${c}-`) && f.exit_lane_id === 'BR-out'), 400));
  }
  assert.ok(near(total((f) => f.entry_lane_id === 'BR-in' && f.exit_lane_id === 'EB-through-2'), 400));
  assert.ok(near(total((f) => f.entry_lane_id === 'BR-in' && f.exit_lane_id === 'WB-through-0'), 400));
  assert.ok(!Y_DEMAND.flows.some((f) => f.exit_lane_id === 'EB-through-0' && f.entry_lane_id === 'BR-in'), 'the left entrance does not end on lane 0');
  assert.doesNotThrow(() => validateInterchangeEquivalence(ic, Y_DEMAND));
});

test('the directional Y smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports', { skip: SUMO && NETCONVERT ? false : 'sumo or netconvert not found ($SUMO_HOME/bin, .junction-env/sumo/bin, PATH)' }, async () => {
  const ic = directionalY();
  const dir = await scratch('directional-y-smoke');
  try {
    const r = await runInterchangeSumoSeed(ic, { ...Y_DEMAND, duration_s: 60 }, seedFor(0, 0), { sumo: SUMO, netconvert: NETCONVERT, dir, sumo_overtake_right: true });
    assert.equal(r.side, 'sumo');
    assert.equal(r.failures.teleports, 0);
    assert.ok(Number.isInteger(r.failures.collisions));
    for (const c of ['EB', 'WB']) {
      assert.ok(r.station_counts.filter((row) => row.lane_id.startsWith(`${c}-`)).reduce((n, row) => n + row.count, 0) > 0, `${c} has station counts`);
    }
    for (const connector of ic.connectors) assert.ok(r.station_counts.some((row) => row.lane_id === connector.id), `${connector.id} has a midpoint row`);
    assert.ok(r.structural_station_counts.length > 0 && r.structural_station_counts.every((row) => row.lane_id === 'BR-out'));
    assert.equal(r.in_flight_at_end, 0);
    assert.equal(r.not_inserted, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 12: the basketweave (research/g12-interchanges/basketweave.json). U3: no equivalence run for it; its export, tests and one
// 60 s smoke seed only.

function basketweave() {
  const { params, rules } = loadInterchangeFixture('basketweave');
  return assembleInterchange(buildInterchangeSpec('basketweave', { ...params, rules }));
}
const BW_DEMAND = (() => {
  const { _comment, ...spec } = JSON.parse(readFileSync(new URL('./g12-equivalence/f1/basketweave.demand.json', import.meta.url), 'utf8'));
  return spec;
})();

test('the basketweave export writes the diverge D_F as a priority node, the merge M_F with no type, and the frontage road at its own limit', async () => {
  const ic = basketweave();
  const out = exportInterchangeSumo(ic);
  const edges = new Map(edgeRows(out.edges_xml).map((e) => [e.id, e]));
  const nodes = new Map(elements(out.nodes_xml, 'node').map((n) => [n.id, n]));
  const diverge = edges.get('FR-in').to;
  assert.equal(nodes.get(diverge).type, 'priority');
  assert.deepEqual([...edges.values()].filter((e) => e.from === diverge).map((e) => e.id).sort(), ['FR-mid', 'fr.to.ml']);
  const merge = edges.get('FR-out').from;
  assert.equal(edges.get('ml.to.fr').to, merge);
  assert.equal(edges.get('FR-mid').to, merge);
  assert.equal(nodes.get(merge).type, undefined);
  assert.deepEqual([nodes.get(merge).x, nodes.get(merge).y, nodes.get(merge).z], ['400', '-70.25', '0']);
  assert.ok(out.gaps.includes('F1:end-merge-no-sumo-form'));
  assert.deepEqual(out.structural_lanes, ['FR-out']);
  assert.deepEqual([...new Set(out.lane_table.map((r) => r.junction_lane_id))].sort(), ic.map.lanes.map((l) => l.id).sort());
  const speeds = exportedLaneSpeeds(out.edges_xml);
  assert.equal(speeds.get('ml.to.fr_0').lane, SPEED_6(60 / 3.6));
  assert.equal(speeds.get('FR-mid_0').lane, SPEED_6(60 / 3.6));
  if (!NETCONVERT) return;
  const dir = await scratch('basketweave');
  try {
    const { net } = await buildInterchangeNet({ netconvert: NETCONVERT, dir, plain: out });
    const built = await readFile(net, 'utf8');
    for (const id of ['ml.to.fr_0', 'fr.to.ml_0', 'FR-in_0', 'FR-mid_0', 'FR-out_0']) assert.ok(elements(built, 'lane').some((l) => l.id === id), id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the basketweave demand is the F1-R12 demand: 3,700 veh/h of cars over 1,200 s, 1,000 veh/h on every through lane, 400 out, 400 in and 300 along FR', () => {
  const ic = basketweave();
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const total = (pred) => BW_DEMAND.flows.filter(pred).reduce((n, f) => n + f.veh_per_h, 0);
  assert.equal(BW_DEMAND.duration_s, 1200);
  assert.ok(BW_DEMAND.flows.every((f) => JSON.stringify(f.composition) === '{"car":1}'));
  assert.ok(near(total(() => true), 3700));
  for (const k of [0, 1, 2]) assert.ok(near(total((f) => f.entry_lane_id === `EB-through-${k}`), 1000));
  assert.ok(near(total((f) => f.entry_lane_id.startsWith('EB-') && f.exit_lane_id === 'FR-out'), 400));
  assert.ok(near(total((f) => f.entry_lane_id === 'FR-in' && f.exit_lane_id === 'EB-through-0'), 400));
  assert.ok(near(total((f) => f.entry_lane_id === 'FR-in' && f.exit_lane_id === 'FR-out'), 300));
  assert.doesNotThrow(() => validateInterchangeEquivalence(ic, BW_DEMAND));
});

test('the basketweave smoke: one SUMO seed of 60 s gives station counts on EB and zero teleports', { skip: SUMO && NETCONVERT ? false : 'sumo or netconvert not found ($SUMO_HOME/bin, .junction-env/sumo/bin, PATH)' }, async () => {
  const ic = basketweave();
  const dir = await scratch('basketweave-smoke');
  try {
    const r = await runInterchangeSumoSeed(ic, { ...BW_DEMAND, duration_s: 60 }, seedFor(0, 0), { sumo: SUMO, netconvert: NETCONVERT, dir, sumo_overtake_right: true });
    assert.equal(r.side, 'sumo');
    assert.equal(r.failures.teleports, 0);
    assert.ok(Number.isInteger(r.failures.collisions));
    assert.ok(r.station_counts.filter((row) => row.lane_id.startsWith('EB-')).reduce((n, row) => n + row.count, 0) > 0, 'EB has station counts');
    for (const connector of ic.connectors) assert.ok(r.station_counts.some((row) => row.lane_id === connector.id), `${connector.id} has a midpoint row`);
    assert.ok(r.structural_station_counts.length > 0 && r.structural_station_counts.every((row) => row.lane_id === 'FR-out'));
    assert.equal(r.in_flight_at_end, 0);
    assert.equal(r.not_inserted, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 15: the stack and the turbine (research/g12-interchanges/stack.json and turbine.json). U3 keeps the stack (the template that tests the new
// lowering) in the default equivalence list; here only the export, the demand and one 60 s smoke seed per template.

function stackTemplate(type) {
  const { params, rules } = loadInterchangeFixture(type);
  return assembleInterchange(buildInterchangeSpec(type, { ...params, rules }));
}
const stackDemand = (type) => {
  const { _comment, ...spec } = JSON.parse(readFileSync(new URL(`./g12-equivalence/f1/${type}.demand.json`, import.meta.url), 'utf8'));
  return spec;
};
const STACK_RING = ['EB', 'SB', 'WB', 'NB'];

for (const type of ['stack', 'turbine']) {
  test(`the ${type} export joins each ramp lane to its own connector, writes the connectors at 16.67 m/s, and netconvert accepts it`, async () => {
    const ic = stackTemplate(type);
    const out = exportInterchangeSumo(ic);
    const connections = elements(out.connections_xml, 'connection');
    assert.deepEqual([...new Set(out.lane_table.map((r) => r.junction_lane_id))].sort(), ic.map.lanes.map((l) => l.id).sort());
    for (const [i, c] of STACK_RING.entries()) {
      const next = STACK_RING[(i + 1) % 4], previous = STACK_RING[(i + 3) % 4];
      const edge = (id) => id.toLowerCase().replace(/_/g, '.');
      // The outer ramp lane (ramp-x1-0) takes the right turn and the inner lane (ramp-x1-1) the left turn; they enter the neighbour's outer and inner entrance lanes.
      assert.ok(connections.some((e) => e.from === `${c}-R-ramp-x1-0` && e.to === edge(`${c}_to_${next}`)), `${c} outer exit lane to the right turn`);
      assert.ok(connections.some((e) => e.from === `${c}-R-ramp-x1-1` && e.to === edge(`${c}_to_${previous}`)), `${c} inner exit lane to the left turn`);
      assert.ok(connections.some((e) => e.from === edge(`${c}_to_${next}`) && e.to === `${next}-R-ramp-e1-0`), `${c} right turn to ${next}'s outer entrance lane`);
      assert.ok(connections.some((e) => e.from === edge(`${c}_to_${previous}`) && e.to === `${previous}-R-ramp-e1-1`), `${c} left turn to ${previous}'s inner entrance lane`);
    }
    const speeds = exportedLaneSpeeds(out.edges_xml);
    for (const connector of ic.connectors) assert.equal(speeds.get(`${connector.id.replace(/_/g, '.')}_0`).lane, SPEED_6(60 / 3.6), connector.id);
    if (!NETCONVERT) return;
    const dir = await scratch(`${type}-net`);
    try {
      const { net } = await buildInterchangeNet({ netconvert: NETCONVERT, dir, plain: out });
      const built = await readFile(net, 'utf8');
      for (const connector of ic.connectors) assert.ok(elements(built, 'lane').some((l) => l.id === `${connector.id.replace(/_/g, '.')}_0`), connector.id);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test(`the ${type} demand is the F1-R12 demand: 12,000 veh/h of cars over 1,200 s, every exit flow the neighbour's entrance flow, ending on add-e1`, () => {
    const demand = stackDemand(type), ic = stackTemplate(type);
    const near = (a, b) => Math.abs(a - b) < 1e-9;
    const total = (pred) => demand.flows.filter(pred).reduce((n, f) => n + f.veh_per_h, 0);
    assert.equal(demand.duration_s, 1200);
    assert.ok(demand.flows.every((f) => JSON.stringify(f.composition) === '{"car":1}'));
    assert.ok(near(total(() => true), 12000), type);
    for (const [i, c] of STACK_RING.entries()) {
      const next = STACK_RING[(i + 1) % 4], previous = STACK_RING[(i + 3) % 4];
      for (const k of [0, 1, 2]) assert.ok(near(total((f) => f.entry_lane_id === `${c}-through-${k}`), 1000), `${type} ${c}-through-${k}`);
      // The exit takes 400 veh/h: half by the outer ramp lane to the next carriageway, half by the inner lane to the previous one.
      assert.ok(near(total((f) => f.entry_lane_id.startsWith(`${c}-`) && f.exit_lane_id !== f.entry_lane_id), 400), `${type} ${c} exit`);
      assert.ok(near(total((f) => f.entry_lane_id.startsWith(`${c}-`) && f.exit_lane_id === `${next}-add-e1`), 200), `${type} ${c} right turn`);
      assert.ok(near(total((f) => f.entry_lane_id.startsWith(`${c}-`) && f.exit_lane_id === `${previous}-add-e1`), 200), `${type} ${c} left turn`);
      // Its entrance receives 400 veh/h, 200 on each lane, and nothing is added a second time.
      assert.ok(near(total((f) => f.exit_lane_id === `${c}-add-e1`), 400), `${type} ${c} entrance`);
    }
    assert.doesNotThrow(() => validateInterchangeEquivalence(ic, demand), type);
  });

  test(`the ${type} smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports`,
    { skip: SUMO && NETCONVERT ? false : 'sumo or netconvert not found ($SUMO_HOME/bin, .junction-env/sumo/bin, PATH)' }, async () => {
    const ic = stackTemplate(type);
    const dir = await scratch(`${type}-smoke`);
    try {
      const r = await runInterchangeSumoSeed(ic, { ...stackDemand(type), duration_s: 60 }, seedFor(0, 0), { sumo: SUMO, netconvert: NETCONVERT, dir, sumo_overtake_right: true });
      assert.equal(r.side, 'sumo');
      assert.equal(r.failures.teleports, 0);
      assert.ok(Number.isInteger(r.failures.collisions));
      for (const c of STACK_RING) {
        assert.ok(r.station_counts.filter((row) => row.lane_id.startsWith(`${c}-`)).reduce((n, row) => n + row.count, 0) > 0, `${c} has station counts`);
      }
      for (const connector of ic.connectors) assert.ok(r.station_counts.some((row) => row.lane_id === connector.id), `${connector.id} has a midpoint row`);
      assert.deepEqual(r.structural_station_counts, []);
      assert.equal(r.in_flight_at_end, 0);
      assert.equal(r.not_inserted, 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 16: the SPUI, the DDI and the double-C (research/g12-interchanges/spui.json, ddi.json, double_c.json). Here only the export (one
// traffic_light node per terminal with the plan's static tlLogic), the demand and one 60 s smoke seed per template.

const group8Template = (type) => {
  const { params, rules } = loadInterchangeFixture(type);
  return assembleInterchange(buildInterchangeSpec(type, { ...params, rules }));
};
const group8Demand = (type) => {
  const { _comment, ...spec } = JSON.parse(readFileSync(new URL(`./g12-equivalence/f1/${type}.demand.json`, import.meta.url), 'utf8'));
  return spec;
};
const GROUP8_TERMINALS = { spui: 1, ddi: 2, double_c: 2 };
// The state string of one plan phase for one terminal: the character at linkIndex k is G (then y, then r) for the movements of the phase, in terminal order.
const planStates = (terminal) => terminal.plan.phases.flatMap((phase) => {
  const state = (on, off) => terminal.movements.map((m) => (phase.movement_ids.some((id) => `${terminal.id}-${id}` === m.id) ? on : off)).join('');
  return [[phase.green_s, state('G', 'r')], [phase.yellow_s, state('y', 'r')], [phase.all_red_s, state('r', 'r')]];
});

for (const type of Object.keys(GROUP8_TERMINALS)) {
  test(`the ${type} export has one static traffic_light node per terminal with the plan's tlLogic, and every movement carries its linkIndex`, () => {
    const ic = group8Template(type);
    const out = exportInterchangeSumo(ic);
    const lights = elements(out.nodes_xml, 'node').filter((n) => n.type === 'traffic_light');
    assert.equal(lights.length, GROUP8_TERMINALS[type]);
    assert.ok(lights.every((n) => n.tlType === 'static'));
    const logics = new Map(tlLogics(out.tll_xml).map((l) => [l.id, l]));
    assert.deepEqual([...logics.keys()].sort(), lights.map((n) => n.id).sort());
    const edgeOf = new Map(out.lane_table.map((r) => [r.junction_lane_id, r.sumo_lane_id.split('_')[0]]));
    const controlled = elements(out.tll_xml, 'connection');
    assert.equal(controlled.length, ic.map.movements.length);
    for (const terminal of ic.terminals) {
      // SUMO ids replace "_" by "." (the exporter's edge-id rule): the node and the tlLogic of T_C are T.C.
      const sumoId = terminal.id.replace(/_/g, '.');
      assert.ok(lights.find((n) => n.id === sumoId), `${terminal.id} is a traffic_light node`);
      const logic = logics.get(sumoId);
      assert.equal(logic.type, 'static');
      assert.deepEqual(logic.phases, planStates(terminal));
      assert.equal(logic.phases.reduce((n, [d]) => n + d, 0), terminal.plan.cycle_s);
      const rows = controlled.filter((c) => c.tl === logic.id);
      assert.equal(rows.length, terminal.movements.length);
      for (const c of rows) {
        const movement = terminal.movements[Number(c.linkIndex)];
        assert.equal(c.from, edgeOf.get(movement.incoming_lane_id), `${terminal.id} linkIndex ${c.linkIndex}`);
        assert.equal(c.to, edgeOf.get(movement.outgoing_lane_id));
      }
      assert.deepEqual(rows.map((c) => Number(c.linkIndex)).sort((a, b) => a - b), terminal.movements.map((_, k) => k));
    }
    assert.ok(out.gaps.includes('F1:terminal-yellow-rules'));
    // Every terminal leg lane is structural; the list depends on the template only.
    assert.deepEqual(out.structural_lanes, ic.terminals.flatMap((t) => ic.map.lanes.filter((l) => l.id.startsWith(`${t.id}-`)).map((l) => l.id)).sort());
  });

  test(`the ${type} export is accepted by netconvert and keeps the plan's signal program and its linkIndex values`,
    { skip: NETCONVERT ? false : 'netconvert not found ($SUMO_HOME/bin, .junction-env/sumo/bin, PATH)' }, async () => {
    const ic = group8Template(type);
    const out = exportInterchangeSumo(ic);
    const dir = await scratch(`${type}-net`);
    try {
      const { net } = await buildInterchangeNet({ netconvert: NETCONVERT, dir, plain: out });
      const xml = await readFile(net, 'utf8');
      const built = tlLogics(xml);
      assert.equal(built.length, ic.terminals.length);
      for (const terminal of ic.terminals) assert.deepEqual(built.find((l) => l.id === terminal.id.replace(/_/g, '.')).phases, planStates(terminal));
      const linked = elements(xml, 'connection').filter((c) => c.tl !== undefined);
      assert.equal(linked.length, ic.map.movements.length);
      for (const c of linked) {
        const mine = elements(out.tll_xml, 'connection').find((x) => x.from === c.from && x.to === c.to && x.linkIndex === c.linkIndex);
        assert.ok(mine, `${c.from} to ${c.to} link ${c.linkIndex}`);
      }
      for (const connector of ic.connectors) assert.ok(elements(xml, 'lane').some((l) => l.id === `${connector.id.replace(/_/g, '.')}_0`), connector.id);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test(`the ${type} demand is the F1-R12 demand: 7,400 veh/h of cars over 1,200 s, validated against its own template`, () => {
    const demand = group8Demand(type), ic = group8Template(type);
    assert.equal(demand.duration_s, 1200);
    assert.ok(demand.flows.every((f) => JSON.stringify(f.composition) === '{"car":1}'));
    assert.ok(Math.abs(demand.flows.reduce((n, f) => n + f.veh_per_h, 0) - 7400) < 1e-9, type);
    assert.doesNotThrow(() => validateInterchangeEquivalence(ic, demand), type);
  });

  test(`the ${type} smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports`,
    { skip: SUMO && NETCONVERT ? false : 'sumo or netconvert not found ($SUMO_HOME/bin, .junction-env/sumo/bin, PATH)' }, async () => {
    const ic = group8Template(type);
    const dir = await scratch(`${type}-smoke`);
    try {
      const r = await runInterchangeSumoSeed(ic, { ...group8Demand(type), duration_s: 60 }, seedFor(0, 0), { sumo: SUMO, netconvert: NETCONVERT, dir, sumo_overtake_right: true });
      assert.equal(r.side, 'sumo');
      assert.equal(r.failures.teleports, 0);
      assert.ok(Number.isInteger(r.failures.collisions));
      for (const c of ic.carriageways) {
        assert.ok(r.station_counts.filter((row) => row.lane_id.startsWith(`${c.id}-`)).reduce((n, row) => n + row.count, 0) > 0, `${c.id} has station counts`);
      }
      for (const connector of ic.connectors) assert.ok(r.station_counts.some((row) => row.lane_id === connector.id), `${connector.id} has a midpoint row`);
      assert.equal(r.in_flight_at_end, 0);
      assert.equal(r.not_inserted, 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
