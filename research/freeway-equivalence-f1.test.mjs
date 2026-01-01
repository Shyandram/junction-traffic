// G12 F1 Task 6: the interchange equivalence runner (diamond). It measures only and tunes nothing. Every number in this file is a test
// fixture, not a model value, unless a comment cites a source. No full equivalence run happens here (U3: the controller schedules it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { buildFreewayTemplate } from './freeway-template.mjs';
import { zoneStationPairs } from './freeway-zone-pairs.mjs';
import { reverseConnector } from './freeway-interchange-geometry.mjs';
import { laneLineCrossings } from './freeway-measures.mjs';
import { NETCONVERT_NONDEFAULTS, buildSumoNet, exportSumoPlain } from './freeway-sumo-export.mjs';
import { demandRealisation, findTool, freedPieces, q4PositionView, runJunctionSeed } from './freeway-equivalence.mjs';
import { seedFor } from './freeway-equivalence-stats.mjs';
import { assembleInterchange } from './freeway-interchange.mjs';
import { INTERCHANGE_TYPES, buildInterchangeSpec, loadInterchangeFixture } from './freeway-interchange-templates.mjs';
import { exportInterchangeSumo } from './freeway-interchange-sumo.mjs';
import {
  F1_GAP_NOTES, aprioriRunEstimate, equivalenceManifest, singleCoreHours, aprioriRows, interchangeEquivalenceMap, interchangeJunctionArrivals, interchangeSumoTripRows, runInterchangeEquivalence,
  runInterchangeJunctionSeed, runInterchangeSumoSeed, validateInterchangeEquivalence
} from './freeway-equivalence-f1.mjs';

const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const SMOKE_TEMPLATE = json('./g12-equivalence/smoke-template.json');
const { _comment: _s, ...SMOKE_SPEC } = json('./g12-equivalence/smoke-demand.json');
const SMOKE = buildFreewayTemplate(SMOKE_TEMPLATE.params, SMOKE_TEMPLATE.rules, { equivalence: true });
const { _comment: _d, ...DEMAND } = json('./g12-equivalence/f1/diamond.demand.json');
const FIXTURE = loadInterchangeFixture('diamond');
function diamond() {
  return assembleInterchange(buildInterchangeSpec('diamond', { ...FIXTURE.params, rules: FIXTURE.rules }));
}
// The smoke and the Junction seed test override the demand duration to 60 s (test only; the committed demand is F1-R12's 1,200 s).
const SMOKE_DEMAND = { ...DEMAND, duration_s: 60 };

const SUMO = findTool('sumo');
const NETCONVERT = findTool('netconvert');
const base = join(process.cwd(), '.verification', 'g12-f1');
async function scratch(tag) {
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, `equivalence-f1-${tag}-`));
}

test('the diamond demand is the F1-R12 demand: 7,400 veh/h of cars over 1,200 s', () => {
  const ic = diamond();
  assert.equal(DEMAND.duration_s, 1200);
  assert.equal(DEMAND.speed_limit_mps, FIXTURE.params.mainline.speed_limit_mps);
  assert.ok(DEMAND.flows.every((f) => JSON.stringify(f.composition) === '{"car":1}'));
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const total = (pred) => DEMAND.flows.filter(pred).reduce((n, f) => n + f.veh_per_h, 0);
  assert.ok(near(total(() => true), 7400));
  for (const c of ['EB', 'WB']) {
    for (const k of [0, 1, 2]) assert.ok(near(total((f) => f.entry_lane_id === `${c}-through-${k}`), 1000), `${c}-through-${k} starts 1,000 veh/h`);
    assert.ok(near(total((f) => f.entry_lane_id.startsWith(`${c}-`) && f.exit_lane_id.startsWith('CR-')), 400), `${c} exit takes 400 veh/h`);
    assert.ok(near(total((f) => f.entry_lane_id.startsWith('CR-') && f.exit_lane_id === `${c}-through-0`), 400), `${c} entrance adds 400 veh/h`);
  }
  for (const d of ['NB', 'SB']) assert.ok(near(total((f) => f.entry_lane_id === `CR-${d}-in` && f.exit_lane_id === `CR-${d}-out`), 300));
  assert.doesNotThrow(() => validateInterchangeEquivalence(ic, DEMAND));
});

test('q4_position_basis defaults to lane_s and the F0 SeedResult is unchanged', () => {
  const plain = runJunctionSeed(SMOKE, SMOKE_SPEC, 5);
  assert.deepEqual(runJunctionSeed(SMOKE, SMOKE_SPEC, 5, { q4_position_basis: 'lane_s' }), plain);
  assert.equal(plain.q4_position_basis, undefined);
  assert.ok(plain.crossings.length > 0 && plain.crossings.every((c) => !Object.hasOwn(c, 'reference_s_m')));
  // "reference_station" adds reference_s_m to every crossing and records the basis; nothing else changes.
  const ref = runJunctionSeed(SMOKE, SMOKE_SPEC, 5, { q4_position_basis: 'reference_station' });
  assert.equal(ref.q4_position_basis, 'reference_station');
  assert.ok(ref.crossings.every((c) => Number.isFinite(c.reference_s_m)));
  const { q4_position_basis: _q, crossings, ...rest } = ref;
  assert.deepEqual(crossings.map(({ reference_s_m: _r, ...c }) => c), plain.crossings);
  const { crossings: _c, ...plainRest } = plain;
  assert.deepEqual(rest, plainRest);
  // On a through lane of this straight template the reference station is the lane station (lane 0 is the reference).
  const through = ref.crossings.filter((c) => c.from_lane.startsWith('through-'));
  assert.ok(through.length > 0 && through.every((c) => Math.abs(c.reference_s_m - c.s_m) < 1e-6));
  assert.throws(() => laneLineCrossings([], SMOKE, { q4_position_basis: 'station' }), /q4_position_basis must be/);
});

test('the manifest hash changes with the demand, sumo_overtake_right, the Q4 basis or the commit', () => {
  const ic = diamond();
  const structural_lanes = exportInterchangeSumo(ic).structural_lanes;
  const input = { params: FIXTURE.params, rules: FIXTURE.rules, demand: DEMAND, sumo_overtake_right: true, q4_position_basis: 'reference_station',
    structural_lanes, commit: '0123456789abcdef0123456789abcdef01234567' };
  const a = equivalenceManifest(input);
  assert.match(a.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(equivalenceManifest(structuredClone(input)), a, 'deterministic');
  // Canonical: key order does not matter.
  const reordered = { ...input, params: Object.fromEntries(Object.entries(FIXTURE.params).reverse()) };
  assert.equal(equivalenceManifest(reordered).sha256, a.sha256);
  const canonical = JSON.parse(a.canonical_json);
  assert.deepEqual(canonical.netconvert_nondefaults, [...NETCONVERT_NONDEFAULTS]);
  assert.deepEqual(canonical.structural_lanes, structural_lanes);
  const changed = [
    { ...input, demand: { ...DEMAND, duration_s: 600 } },
    { ...input, sumo_overtake_right: false },
    { ...input, q4_position_basis: 'lane_s' },
    { ...input, commit: '1123456789abcdef0123456789abcdef01234567' },
    { ...input, structural_lanes: structural_lanes.slice(1) },
    { ...input, params: { ...FIXTURE.params, level_separation_m: 8 } },
    { ...input, rules: { ...FIXTURE.rules, acceleration_lane: 'end-merge' } }
  ].map((x) => equivalenceManifest(x).sha256);
  assert.equal(new Set([a.sha256, ...changed]).size, changed.length + 1);
  assert.throws(() => equivalenceManifest({ ...input, commit: undefined }), /commit/);
  assert.throws(() => equivalenceManifest({ ...input, sumo_overtake_right: undefined }), /sumo_overtake_right/);
});

// Stub seed results: one judged cell on each carriageway.
const stubRunners = () => {
  const calls = [];
  const result = (side, seed) => ({ seed, side, station_counts: [
    { lane_id: 'EB-through-0', section: 0, interval: 0, count: 100, mean_speed_mps: 25 },
    { lane_id: 'WB-through-0', section: 0, interval: 0, count: 100, mean_speed_mps: 25 }
  ] });
  return { calls, net: async () => ({ freed_pieces: [] }),
    sumo: async (seed) => { calls.push(['sumo', seed]); return result('sumo', seed); },
    junction: async (seed) => { calls.push(['junction', seed]); return result('junction', seed); } };
};

test('an f1 report names one template and carries the F1 gaps', async () => {
  const ic = diamond();
  const dir = await scratch('report');
  try {
    const runners = stubRunners();
    const commit = '0123456789abcdef0123456789abcdef01234567';
    const report = await runInterchangeEquivalence({ type: 'diamond', ic, spec: DEMAND, dir, sumo_overtake_right: true, max_runs: 4, runners, commit, B: 20 });
    // The 4 initial SUMO seeds run, planned_runs.json is written, and the plan exceeds 4 runs.
    assert.equal(report.verdict, 'undecidable_budget');
    assert.deepEqual(runners.calls, [0, 1, 2, 3].map((i) => ['sumo', seedFor(0, i)]));
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'planned_runs.json'), 'utf8')), report.planned_runs);
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')), report);
    // One template.
    assert.equal(report.template_type, 'diamond');
    const text = JSON.stringify(report);
    for (const other of INTERCHANGE_TYPES.filter((t) => t !== 'diamond')) assert.ok(!text.includes(`"${other}"`), `the report names ${other}`);
    // The F1 fields.
    const out = exportInterchangeSumo(ic);
    assert.equal(report.q4_position_basis, 'reference_station');
    assert.deepEqual(report.structural_lanes, out.structural_lanes);
    assert.deepEqual(report.f1_gaps.map((g) => g.id), out.gaps);
    assert.ok(report.f1_gaps.every((g) => typeof g.note === 'string' && g.note === F1_GAP_NOTES[g.id]));
    const manifest = equivalenceManifest({ params: FIXTURE.params, rules: FIXTURE.rules, demand: DEMAND, sumo_overtake_right: true,
      q4_position_basis: 'reference_station', structural_lanes: out.structural_lanes, commit });
    assert.equal(report.equivalence_manifest_sha256, manifest.sha256);
    assert.equal(report.commit, commit);
    // The F0 report parts, unchanged in form.
    assert.equal(report.evidence_class, 'in_sample_diagnostic');
    assert.deepEqual(report.netconvert_nondefaults, [...NETCONVERT_NONDEFAULTS]);
    assert.ok(report.structural_gaps.some((g) => g.id === 'engine:insertion-admission'));
    // F1-C6: no lane runs at a uniform limit, so F0's uniform-limit gap is not carried; the per-lane semantics gap is.
    assert.ok(!report.structural_gaps.some((g) => g.id === 'G12-F0:uniform-limit-in-equivalence'));
    assert.ok(report.f1_gaps.some((g) => g.id === 'F1:lane-limit-semantics'));
    assert.ok(!report.harness_choices.some((g) => g.id === 'uniform-limit-everywhere'));
    assert.deepEqual(report.applicable, ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7']);
    // max_runs is required, as in F0.
    await assert.rejects(runInterchangeEquivalence({ type: 'diamond', ic, spec: DEMAND, dir, sumo_overtake_right: true, runners, commit }), /max_runs is required/);
    await assert.rejects(runInterchangeEquivalence({ type: 'diamond', ic, spec: DEMAND, dir, max_runs: 4, runners, commit }), /sumo_overtake_right is required/);
    await assert.rejects(runInterchangeEquivalence({ type: 'trumpet', ic, spec: DEMAND, dir, sumo_overtake_right: true, max_runs: 4, runners, commit }), /trumpet/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the diamond smoke: one SUMO seed of 60 s gives station counts on every carriageway and zero teleports', { skip: SUMO && NETCONVERT ? false : 'sumo or netconvert not found ($SUMO_HOME/bin, .junction-env/sumo/bin, PATH)' }, async () => {
  const ic = diamond();
  const dir = await scratch('smoke');
  try {
    const r = await runInterchangeSumoSeed(ic, SMOKE_DEMAND, seedFor(0, 0), { sumo: SUMO, netconvert: NETCONVERT, dir, sumo_overtake_right: true, keep_files: true });
    assert.equal(r.side, 'sumo');
    assert.equal(r.seed, 1);
    assert.equal(r.failures.teleports, 0);
    assert.ok(Number.isInteger(r.failures.collisions));
    for (const c of ['EB', 'WB']) {
      assert.ok(r.station_counts.filter((row) => row.lane_id.startsWith(`${c}-`)).reduce((n, row) => n + row.count, 0) > 0, `${c} has station counts`);
    }
    for (const connector of ic.connectors) {
      assert.ok(r.station_counts.some((row) => row.lane_id === connector.id), `${connector.id} has a midpoint row`);
    }
    assert.ok(r.structural_station_counts.length > 0 && r.structural_station_counts.every((row) => row.excluded === 'structural_lane'));
    assert.ok(!r.station_counts.some((row) => r.structural_station_counts.some((x) => x.lane_id === row.lane_id)));
    assert.equal(r.q4_position_basis, 'reference_station');
    assert.ok(r.crossings.every((c) => Number.isFinite(c.reference_s_m)));
    // FCDOutput.md:54: z "is only present if the network contains elevation data"; the connectors climb 7 m, so every vehicle row has it.
    const fcd = await readFile(join(dir, `seed-${r.seed}`, 'fcd.xml'), 'utf8');
    const vehicles = [...fcd.matchAll(/<vehicle\s([^>]*?)\/?>/g)].map((m) => m[1]);
    assert.ok(vehicles.length > 0 && vehicles.every((v) => /\bz="[-0-9.]+"/.test(v)));
    assert.ok(vehicles.some((v) => Number(v.match(/\bz="([^"]*)"/)[1]) > 6.9), 'some vehicle is on the crossroad level');
    assert.equal(r.in_flight_at_end, 0);
    assert.equal(r.not_inserted, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// F1-C6 (controller ruling, fix round 1): the equivalence sides use each lane's own limit from the Junction map (the committed fixture).
test('equivalence speeds follow each lane\'s own fixture limit (F1-C6): Junction map, arrivals and SUMO depart speeds', () => {
  const ic = diamond();
  const fixtureLimit = new Map(ic.map.lanes.map((l) => [l.id, l.speed_limit_mps]));
  const MAIN = FIXTURE.params.mainline.speed_limit_mps;
  const LOW = FIXTURE.params.connectors.off.speed_limit_mps;
  assert.equal(LOW, FIXTURE.params.crossroad.speed_limit_mps);
  // The Junction map: a lane at the demand limit carries no posted limit (F0 R10: the factor is not truncated there); every lane below it keeps
  // its fixture limit as the posted limit.
  const map = interchangeEquivalenceMap(ic, DEMAND);
  for (const l of map.lanes) {
    if (fixtureLimit.get(l.id) === DEMAND.speed_limit_mps) assert.equal(l.speed_limit_mps, undefined, l.id);
    else assert.equal(l.speed_limit_mps, fixtureLimit.get(l.id), l.id);
  }
  for (const id of ['eb-off', 'wb-on', 'CR-NB-mid', 'EB-ramp-e1', 'WB-ramp-x1']) assert.equal(map.lanes.find((l) => l.id === id).speed_limit_mps, LOW, id);
  assert.equal(ic.map.lanes.find((l) => l.id === 'eb-off').speed_limit_mps, LOW, 'the interchange map itself is not changed');
  // Arrivals: entry speed is the factor times the entry lane's own limit; the desired speed is the factor times the highest limit on the route.
  const trips = demandRealisation(SMOKE_DEMAND, 'junction', 1);
  const arrivals = interchangeJunctionArrivals(ic, SMOKE_DEMAND, trips);
  const f = (t) => Math.round(t.speed_factor * 1e6) / 1e6;
  const pick = (start, end) => trips.findIndex((t) => t.start_lane_id === start && t.end_lane_id === end);
  const surface = pick('CR-NB-in', 'CR-NB-out');
  const entering = trips.findIndex((t) => t.start_lane_id === 'CR-NB-in' && t.end_lane_id.startsWith('EB-'));
  const through = pick('EB-through-1', 'EB-through-1');
  for (const i of [surface, entering, through]) assert.ok(i >= 0);
  assert.equal(arrivals[surface].entry_speed_mps, f(trips[surface]) * LOW);
  assert.equal(arrivals[surface].desired_mps, f(trips[surface]) * LOW);
  assert.equal(arrivals[entering].entry_speed_mps, f(trips[entering]) * LOW);
  assert.equal(arrivals[entering].desired_mps, f(trips[entering]) * MAIN);
  assert.equal(arrivals[through].entry_speed_mps, f(trips[through]) * MAIN);
  assert.equal(arrivals[through].desired_mps, f(trips[through]) * MAIN);
  // SUMO: departSpeed is the factor times the departure lane's own speed, floored to 1e-6 (F0 sumoTripRows); desired speed on every lane is
  // speedFactor times that lane's speed ("factor on road speed limit", F0 provenance Definition_of_Vehicles...md:82-97).
  const { rows } = interchangeSumoTripRows(SMOKE_DEMAND, trips, exportInterchangeSumo(ic));
  const floor6 = (x) => Math.floor(x * 1e6) / 1e6;
  assert.equal(rows[surface].depart_speed_mps, floor6(f(trips[surface]) * (Math.round(LOW * 1e6) / 1e6)));
  assert.equal(rows[through].depart_speed_mps, floor6(f(trips[through]) * (Math.round(MAIN * 1e6) / 1e6)));
  assert.equal(rows[surface].speedFactor, f(trips[surface]));
});

// F1-R14 (fix round 1, review I-2): the f1 judge reads Q4 at each crossing's reference station, not its lane station.
test('q4PositionView("reference_station") moves reference_s_m into s_m and throws without it', () => {
  const r = { seed: 3, side: 'sumo', station_counts: [], crossings: [{ t_s: 1, s_m: 12, reference_s_m: 812, zone_interval_id: null }] };
  assert.deepEqual(q4PositionView('reference_station')([r]), [{ ...r, crossings: [{ t_s: 1, s_m: 812, reference_s_m: 812, zone_interval_id: null }] }]);
  assert.equal(r.crossings[0].s_m, 12, 'the seed result is not changed');
  assert.equal(q4PositionView('lane_s')([r])[0], r);
  assert.throws(() => q4PositionView('reference_station')([{ ...r, crossings: [{ t_s: 1, s_m: 12, zone_interval_id: null }] }]), /no reference_s_m/);
});

test('the f1 run judges Q4 on reference_s_m: equal reference stations pass Q4 although the lane stations differ', async () => {
  const ic = diamond();
  const dir = await scratch('q4-basis');
  try {
    // Both sides cross at the same reference stations; Junction's lane stations are 1,000 m off. 300 crossings and 300 merges a seed give
    // 1,200 events at K 4 (MIN_EVENTS Q4, Q5), spread over the diamond zones (Q3). Every seed is equal, so the schedule is K 4 and the run is
    // 2 x 81 x 4 = 648 stub runs; every quantity but Q4 is identical on both sides whatever the basis.
    const zones = ic.map.lane_change_zones.map((z) => z.id);
    const result = (side, seed) => ({ seed, side,
      station_counts: [0, 1].flatMap((interval) => ['EB-through-0', 'WB-through-0'].map((lane_id) => ({ lane_id, section: 0, interval, count: 100, mean_speed_mps: 25 }))),
      crossings: Array.from({ length: 300 }, (_, i) => ({ id: `v${i}`, t_s: i, reference_s_m: 500 + i, s_m: (side === 'junction' ? 1000 : 0) + 500 + i,
        zone_interval_id: zones[i % zones.length], freed: false })),
      merge_fractions: Array.from({ length: 300 }, (_, i) => ({ fraction: 0.2 + i / 1000, t_s: i })) });
    const runners = { net: async () => ({ freed_pieces: [] }), sumo: async (seed) => result('sumo', seed), junction: async (seed) => result('junction', seed) };
    const report = await runInterchangeEquivalence({ type: 'diamond', ic, spec: DEMAND, dir, sumo_overtake_right: true, max_runs: 648, runners,
      commit: '0123456789abcdef0123456789abcdef01234567', B: 20 });
    assert.equal(report.planned_runs.cumulative_total_at_K_max, 648);
    const q4 = report.quantities.attempts.at(-1)?.verdict?.per_quantity.find((x) => x.q === 'Q4');
    assert.deepEqual({ status: q4?.status, D: q4?.D, n_J: q4?.n_J, n_S: q4?.n_S }, { status: 'pass', D: 0, n_J: 1200, n_S: 1200 });
    assert.equal(report.verdict, 'pass');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// G12 F1 Task 9: the weave export (F1-R5). The template is a test fixture, not a model value: Vd 100 rural, two lanes, an entrance nose at 600 m
// and an exit nose at 960 m (360 m, joined by F0-T4b), one-lane 60 km/h ramps of 150 m.
function weaveTemplate(rules = {}) {
  const ramp = { ramp_lanes: 1, ramp_design_speed_kph: 60, ramp_length_m: 150 };
  return buildFreewayTemplate({
    mainline: { design_speed_kph: 100, lanes: 2, length_m: 3000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 },
    elements: [{ kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 600, ...ramp }, { kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 960, ...ramp }],
    vehicle_types: ['car']
  }, { acceleration_lane: 'dead-end', ...rules }, { lowering: 'f1', equivalence: true });
}
const attrsOf = (tag) => Object.fromEntries([...tag.matchAll(/([A-Za-z_:][\w:.-]*)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const tagsOf = (xml, name) => [...xml.matchAll(new RegExp(`<${name}\\s[^>]*>`, 'g'))].map((m) => attrsOf(m[0]));

test('the weave export writes the auxiliary lane as an ordinary lane whose edge connects to the exit ramp edge', () => {
  const plain = exportSumoPlain(weaveTemplate(), { uniform_speed_limit_mps: 100 / 3.6 });
  const rows = plain.lane_table.filter((r) => r.junction_lane_id === 'ramp-e1');
  assert.equal(rows.length, 2, 'the entrance ramp edge and the auxiliary lane of the one weave edge');
  const [rampRow, auxRow] = rows;
  assert.equal(rampRow.sumo_lane_id, 'R-ramp-e1_0');
  const [edge, index] = auxRow.sumo_lane_id.split('_');
  assert.equal(index, '0', 'the auxiliary lane is the rightmost lane');
  const connections = tagsOf(plain.connections_xml, 'connection');
  const toExit = connections.filter((c) => c.to === 'R-ramp-x1');
  assert.deepEqual(toExit.map((c) => [c.from, c.fromLane, c.toLane]), [[edge, '0', '0']], 'single: only the auxiliary lane leads to the exit ramp');
  assert.ok(connections.some((c) => c.from === 'R-ramp-e1' && c.to === edge && c.fromLane === '0' && c.toLane === '0'));
  // changeLeft and changeRight follow the two required zones: the auxiliary lane may change left (to through-0), through-0 may change right (to it).
  const edgeXml = plain.edges_xml.match(new RegExp(`<edge id="${edge}"[\\s\\S]*?</edge>`))[0];
  const [aux, lane0, lane1] = tagsOf(edgeXml, 'lane');
  assert.deepEqual([aux.changeLeft, aux.changeRight], ['passenger', 'emergency']);
  assert.deepEqual([lane0.changeLeft, lane0.changeRight], ['emergency', 'passenger']);
  assert.deepEqual([lane1.changeLeft, lane1.changeRight], ['emergency', 'emergency']);
  // weave_connection sumo-two-lane adds the lane-1 connection, as in F0.
  const two = tagsOf(exportSumoPlain(weaveTemplate({ weave_connection: 'sumo-two-lane' }), { uniform_speed_limit_mps: 100 / 3.6 }).connections_xml, 'connection')
    .filter((c) => c.to === 'R-ramp-x1');
  assert.deepEqual(two.map((c) => [c.from, c.fromLane, c.toLane]), [[edge, '0', '0'], [edge, '1', '0']]);
});

test('the weave export connects the auxiliary lane to the exit ramp, and netconvert accepts it',
  { skip: NETCONVERT ? false : 'netconvert not found (neither $SUMO_HOME/bin/netconvert nor PATH)' }, async () => {
    const dir = await scratch('weave-net');
    try {
      for (const rules of [{}, { weave_connection: 'sumo-two-lane' }]) {
        const plain = exportSumoPlain(weaveTemplate(rules), { uniform_speed_limit_mps: 100 / 3.6 });
        const net = await buildSumoNet({ netconvert: NETCONVERT, dir: join(dir, rules.weave_connection ?? 'single'), plain });
        const xml = await readFile(net, 'utf8');
        const aux = plain.lane_table.filter((r) => r.junction_lane_id === 'ramp-e1').at(-1).sumo_lane_id;
        const [edge] = aux.split('_');
        const built = tagsOf(xml, 'connection').filter((c) => c.to === 'R-ramp-x1');
        assert.ok(built.some((c) => c.from === edge && c.fromLane === '0' && c.toLane === '0'), `the net connects ${aux} to R-ramp-x1`);
        assert.equal(built.some((c) => c.fromLane === '1'), rules.weave_connection === 'sumo-two-lane');
        assert.ok(tagsOf(xml, 'edge').some((e) => e.id === 'R-ramp-x1'));
        assert.doesNotMatch(await readFile(join(dir, rules.weave_connection ?? 'single', 'netconvert.log'), 'utf8'), /Error/);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

// G12 F1 Task 11: the left export (F1-R6, C-182). Fixtures, not model values: a three-lane Vd 100 mainline with a left exit and a left entrance.
function leftTemplate(lanes = 3) {
  const ramp = { ramp_design_speed_kph: 60, ramp_lanes: 1, ramp_length_m: 150 };
  return buildFreewayTemplate({
    mainline: { design_speed_kph: 100, lanes, length_m: 4000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 },
    elements: [{ kind: 'exit_parallel', id: 'x1', side: 'left', at_m: 1400, ...ramp }, { kind: 'entrance_parallel', id: 'e1', side: 'left', at_m: 2200, ...ramp }],
    vehicle_types: ['car']
  }, { acceleration_lane: 'dead-end' }, { lowering: 'f1', equivalence: true });
}

test('the left export puts the added lane at the highest SUMO index (PlainXML.md:560), on every edge it appears in', () => {
  const plain = exportSumoPlain(leftTemplate(), { uniform_speed_limit_mps: 100 / 3.6 });
  const edgeLanes = new Map([...plain.edges_xml.matchAll(/<edge id="([^"]+)"[^>]*>([\s\S]*?)<\/edge>/g)]
    .map((m) => [m[1], tagsOf(m[2], 'lane').map((lane) => ({ ...lane, shape: lane.shape.split(' ').map((p) => p.split(',').map(Number)) }))]));
  const rows = (id) => plain.lane_table.filter((r) => r.junction_lane_id === id);
  for (const added of ['decel-x1', 'ramp-e1']) {
    const mainRows = rows(added).filter((r) => !r.sumo_lane_id.startsWith('R-'));
    assert.ok(mainRows.length > 0, added);
    for (const row of mainRows) {
      const [edge, index] = row.sumo_lane_id.split('_');
      const lanes = edgeLanes.get(edge);
      assert.equal(Number(index), lanes.length - 1, `${added} is the leftmost lane of ${edge}`);
      // Left of the through lanes: every lane of the edge has a larger lateral offset than the one before it (the mainline runs along +x).
      const y = lanes.map((lane) => lane.shape[0][1] + (lane.shape.at(-1)[1] - lane.shape[0][1]) / 2);
      assert.ok(y.every((v, i) => i === 0 || v > y[i - 1]), `${edge}: ${y}`);
    }
  }
  // The last mainline piece of the deceleration lane: through-2 (index 2) may change left into it, and nothing is left of it.
  const edgeOf = rows('decel-x1').filter((r) => !r.sumo_lane_id.startsWith('R-')).at(-1).sumo_lane_id.split('_')[0];
  const lanes = edgeLanes.get(edgeOf);
  assert.equal(lanes.length, 4);
  assert.equal(lanes[2].changeLeft, 'passenger', 'through-2 may change left, into the deceleration lane');
  assert.equal(lanes[3].changeLeft, 'emergency', 'nothing is left of the added lane');
});

test('the left export is accepted by netconvert, and the deceleration lane keeps its highest index in the built net',
  { skip: NETCONVERT ? false : 'netconvert not found (neither $SUMO_HOME/bin/netconvert nor PATH)' }, async () => {
    const dir = await scratch('left-net');
    try {
      const plain = exportSumoPlain(leftTemplate(), { uniform_speed_limit_mps: 100 / 3.6 });
      const net = await buildSumoNet({ netconvert: NETCONVERT, dir, plain });
      const xml = await readFile(net, 'utf8');
      assert.doesNotMatch(await readFile(join(dir, 'netconvert.log'), 'utf8'), /Error/);
      const decel = plain.lane_table.filter((r) => r.junction_lane_id === 'decel-x1' && !r.sumo_lane_id.startsWith('R-')).at(-1).sumo_lane_id;
      const [edge, index] = decel.split('_');
      const built = tagsOf(xml, 'connection').filter((c) => c.from === edge && c.fromLane === index);
      assert.ok(built.some((c) => c.to === 'R-ramp-x1' && c.toLane === '0'), `the net connects ${decel} to R-ramp-x1`);
      assert.equal(Number(index), 3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

// G12 F1 Task 14: the two-lane export (F1-R9, C-185). Fixtures, not model values: a three-lane Vd 100 mainline, a two-lane V' 60 exit at 1,180 m (120 m stub, U7 (c2)) and a
// two-lane entrance at 2,550 m (50 m stub).
function twoLaneTemplate(rules = {}) {
  const ramp = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_lanes: 2 };
  return buildFreewayTemplate({
    mainline: { design_speed_kph: 100, lanes: 3, length_m: 3800, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 },
    elements: [{ kind: 'exit_parallel', id: 'x1', side: 'right', at_m: 1180, ramp_length_m: 120, ramp_shift: { radius_m: 1000, spiral_length_m: 0, emax: 0.06 }, ...ramp },
      { kind: 'entrance_parallel', id: 'e1', side: 'right', at_m: 2550, ramp_length_m: 50, ...ramp }],
    vehicle_types: ['car']
  }, { acceleration_lane: 'dead-end', ...rules }, { lowering: 'f1', equivalence: true, zoneStationPairs, reverseConnector });
}
const rowsFor = (plain, id) => plain.lane_table.filter((r) => r.junction_lane_id === id);
const split = (sumoLane) => { const at = sumoLane.lastIndexOf('_'); return [sumoLane.slice(0, at), sumoLane.slice(at + 1)]; };

test('the two-lane export writes lane 0 to the downstream edge and the inner ramp edge, and a lane add as a new index', () => {
  const plain = exportSumoPlain(twoLaneTemplate(), { uniform_speed_limit_mps: 100 / 3.6 });
  const connections = tagsOf(plain.connections_xml, 'connection');
  // Lane 0 upstream of the nose: its last piece has two connections, to the downstream piece of lane 0 and to the inner ramp edge.
  const [edge, index] = split(rowsFor(plain, 'through-0').at(-1).sumo_lane_id);
  const [downEdge, downIndex] = split(rowsFor(plain, 'through-0.xx1')[0].sumo_lane_id);
  const from0 = connections.filter((c) => c.from === edge && c.fromLane === index);
  assert.deepEqual(from0.map((c) => [c.to, c.toLane]).sort(), [[downEdge, downIndex], ['R-ramp-x1-1', '0']].sort());
  assert.notEqual(downEdge, edge);
  // The added parallel lane feeds the outer ramp edge, and each ramp lane is its own edge with its own lane table row.
  const [decelEdge, decelIndex] = split(rowsFor(plain, 'decel-x1').at(-1).sumo_lane_id);
  assert.deepEqual(connections.filter((c) => c.from === decelEdge && c.fromLane === decelIndex).map((c) => [c.to, c.toLane]), [['R-ramp-x1-0', '0']]);
  assert.deepEqual(rowsFor(plain, 'ramp-x1-0').map((r) => r.sumo_lane_id), ['R-ramp-x1-0_0']);
  assert.deepEqual(rowsFor(plain, 'ramp-x1-1').map((r) => r.sumo_lane_id), ['R-ramp-x1-1_0']);
  // The entrance: the inner ramp edge feeds the added lane, the outer ramp lane is the dead-end acceleration lane, and the added lane takes a new index on the downstream edges.
  const addRows = rowsFor(plain, 'add-e1');
  assert.ok(addRows.length >= 2);
  const laneCount = (id) => Number(plain.edges_xml.match(new RegExp(`<edge id="${id}"[^>]*numLanes="(\\d+)"`))[1]);
  const [firstAddEdge, firstAddIndex] = split(addRows[0].sumo_lane_id);
  assert.equal(laneCount(firstAddEdge), 5, 'ramp-e1-0, add-e1 and the three through lanes over the nose');
  assert.equal(firstAddIndex, '1');
  const [lastAddEdge, lastAddIndex] = split(addRows.at(-1).sumo_lane_id);
  assert.equal(laneCount(lastAddEdge), 4, 'after the acceleration lane ends the added lane is the rightmost of four lanes');
  assert.equal(lastAddIndex, '0');
  assert.ok(connections.some((c) => c.from === 'R-ramp-e1-1' && c.to === firstAddEdge && c.fromLane === '0' && c.toLane === '1'));
  assert.ok(connections.some((c) => c.from === 'R-ramp-e1-0' && c.to === firstAddEdge && c.fromLane === '0' && c.toLane === '0'));
  // weave_connection sumo-two-lane adds nothing for a two-lane exit: its lane 0 already connects to both branches.
  const withTwoLane = tagsOf(exportSumoPlain(twoLaneTemplate({ weave_connection: 'sumo-two-lane' }), { uniform_speed_limit_mps: 100 / 3.6 }).connections_xml, 'connection');
  assert.deepEqual(withTwoLane, connections);
});

// Task 15 (found by the stack smoke): the freed-piece reference frame (F0 freeway-equivalence.mjs) read only through-0, which a two-lane exit cuts at the nose,
// so every lane that runs past the nose threw "internal: lane through-1 is not a run of reference vertices". It now follows the through-0.x<id> pieces as
// freeway-measures.mjs and the exporter do, and an F0 template (one through-0 piece) is read exactly as before.
test('the freed pieces of a two-lane-exit template map every lane to the reference, including the pieces after the nose cut', () => {
  const t = twoLaneTemplate();
  const plain = exportSumoPlain(t, { uniform_speed_limit_mps: 100 / 3.6 });
  const rows = (id) => plain.lane_table.filter((r) => r.junction_lane_id === id);
  const pairs = ['through-0', 'through-0.xx1', 'through-1', 'through-2', 'add-e1'].map((id) => ({ sumo_lane_id: rows(id).at(-1).sumo_lane_id, attribute: 'changeLeft' }));
  let pieces;
  assert.doesNotThrow(() => { pieces = freedPieces(t, plain, pairs); });
  const after = pieces.find((p) => p.junction_lane_id === 'through-0.xx1');
  const through1 = pieces.find((p) => p.junction_lane_id === 'through-1');
  // through-0.xx1 starts at the nose (reference 1,180 m) and ends at the carriageway end; through-1 spans the carriageway.
  assert.ok(Math.abs(after.ref_to_m - 3800) < 1e-3 && after.ref_from_m >= 1180 - 1e-3, JSON.stringify(after));
  assert.ok(Math.abs(through1.ref_to_m - 3800) < 1e-3 && through1.ref_from_m >= 0, JSON.stringify(through1));
  for (const piece of pieces) assert.ok(piece.ref_to_m >= piece.ref_from_m, JSON.stringify(piece));
});

test('the two-lane export is accepted by netconvert and lane 0 has two connections',
  { skip: NETCONVERT ? false : 'netconvert not found (neither $SUMO_HOME/bin/netconvert nor PATH)' }, async () => {
    const dir = await scratch('two-lane-net');
    try {
      const plain = exportSumoPlain(twoLaneTemplate(), { uniform_speed_limit_mps: 100 / 3.6 });
      const net = await buildSumoNet({ netconvert: NETCONVERT, dir, plain });
      const xml = await readFile(net, 'utf8');
      assert.doesNotMatch(await readFile(join(dir, 'netconvert.log'), 'utf8'), /Error/);
      const [edge, index] = split(rowsFor(plain, 'through-0').at(-1).sumo_lane_id);
      const built = tagsOf(xml, 'connection').filter((c) => c.from === edge && c.fromLane === index);
      assert.equal(built.length, 2, 'lane 0 has two connections in the built net');
      assert.ok(built.some((c) => c.to === 'R-ramp-x1-1' && c.toLane === '0'));
      assert.ok(built.some((c) => c.to !== 'R-ramp-x1-1'));
      const [decelEdge, decelIndex] = split(rowsFor(plain, 'decel-x1').at(-1).sumo_lane_id);
      assert.ok(tagsOf(xml, 'connection').some((c) => c.from === decelEdge && c.fromLane === decelIndex && c.to === 'R-ramp-x1-0'));
      assert.ok(tagsOf(xml, 'edge').some((e) => e.id === 'R-ramp-x1-0') && tagsOf(xml, 'edge').some((e) => e.id === 'R-ramp-e1-1'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

// ---------------------------------------------------------------------------------------------------------------
// Task 17: the a priori run estimate (Poisson, from flows only; no simulation). Every number below is a test fixture, not a model value.

const TQ3 = 3.182; // tQuantile975(3), studio/lab/stats.mjs:13
const lane = (id, extra = {}) => ({ id, centerline_m: [[0, 0, 0], [1000, 0, 0]], reference_s_m: [0, 1000], successors: [], allowed_types: ['car'],
  element_role: 'through', ...extra });
const oneLane = (flow) => ({
  map: { lanes: [lane('a')], lane_change_zones: [], sections: [{ start_m: 0, end_m: 1000, lane_ids: ['a'] }] },
  spec: { duration_s: 300, speed_limit_mps: 100 / 3.6, flows: [{ entry_lane_id: 'a', exit_lane_id: 'a', veh_per_h: flow, composition: { car: 1 } }] }
});
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps * Math.max(1, Math.abs(b));

test('a single cell of n = 100 gives cv 0.1 and N_min,Q1 (3.182·0.1/0.05)²', () => {
  const { map, spec } = oneLane(1200); // 1,200 veh/h x 300 s = 100
  const e = aprioriRunEstimate({ map }, spec);
  assert.equal(e.cells.length, 1);
  assert.ok(near(e.cells[0].n_per_period, 100));
  assert.ok(near(e.cv_Q1, 0.1));
  assert.ok(near(e.N_min.Q1, (TQ3 * 0.1 / 0.05) ** 2));
  assert.match(e.label, /\[推導\] a priori; the 4-seed planning run replaces it/);
});

test('N_min is the max of Q1, Q2 and Q3', () => {
  // no zone: Q1 = 40.5 dominates Q2 = (3.182 · (10/√100) / 3)² and Q3 = 0
  const a = oneLane(1200);
  const e = aprioriRunEstimate({ map: a.map }, a.spec);
  assert.ok(near(e.N_min.Q2, (TQ3 * 1 / 3) ** 2));
  assert.equal(e.N_min.Q3, 0);
  assert.equal(e.N_min.max, e.N_min.Q1);
  // one zone with λ = 2 per seed: Q3 = (3.182 · (1/√2) / 0.10)² = 506.2 dominates
  const map = { lanes: [lane('a'), lane('b')], sections: [{ start_m: 0, end_m: 1000, lane_ids: ['a', 'b'] }],
    lane_change_zones: [{ id: 'z', source_lane_id: 'a', target_lane_id: 'b', source_s_m: [100, 900], target_s_m: [100, 900] }] };
  const spec = { duration_s: 300, speed_limit_mps: 100 / 3.6, flows: [
    { entry_lane_id: 'a', exit_lane_id: 'b', veh_per_h: 24, composition: { car: 1 } },
    { entry_lane_id: 'b', exit_lane_id: 'b', veh_per_h: 1200, composition: { car: 1 } }] };
  const z = aprioriRunEstimate({ map }, spec);
  assert.ok(near(z.N_min.Q3, (TQ3 * Math.sqrt(2) / 2 / 0.10) ** 2));
  assert.equal(z.N_min.max, Math.max(z.N_min.Q1, z.N_min.Q2, z.N_min.Q3));
  assert.equal(z.N_min.max, z.N_min.Q3);
});

test('the F0 smoke estimate lies within a factor of 2 of the recorded N_min 300.7 (final-gate.md §5 item 1)', () => {
  // This documents the approximation; it never tunes it. If it fails, stop and report: do not edit the function or this test.
  const e = aprioriRunEstimate(SMOKE, SMOKE_SPEC);
  const ratio = e.N_min.Q1 / 300.7;
  assert.ok(ratio >= 0.5 && ratio <= 2, `N_min,Q1 ${e.N_min.Q1} is ${ratio} x the recorded 300.7`);
});

test('K_start, K_max and the runs at K_max are max(4, ceil N), max(K_start, ceil 2N) and 2 × 81 × K_max', () => {
  for (const flow of [1200, 120, 30]) {
    const { map, spec } = oneLane(flow);
    const e = aprioriRunEstimate({ map }, spec);
    const N = e.N_min.max;
    assert.equal(e.K_start, Math.max(4, Math.ceil(N - 1e-9)));
    assert.equal(e.K_max, Math.max(e.K_start, Math.ceil(2 * N - 1e-9)));
    assert.equal(e.runs_at_K_max, 2 * 81 * e.K_max);
  }
  const small = oneLane(1200); // N = 40.5005: K_start 41, K_max ceil(81.001) = 82
  const e = aprioriRunEstimate({ map: small.map }, small.spec);
  assert.deepEqual([e.K_start, e.K_max, e.runs_at_K_max], [41, 82, 13284]);
});

test('merges per seed count the entrance-lane zone transfers; vehicle-steps follow the route length at the lane limit', () => {
  const map = { lanes: [lane('a'), lane('r', { element_role: 'ramp_acceleration', reference_s_m: [0, 1000] })], sections: [{ start_m: 0, end_m: 1000, lane_ids: ['a', 'r'] }],
    lane_change_zones: [{ id: 'z', source_lane_id: 'r', target_lane_id: 'a', source_s_m: [200, 400], target_s_m: [200, 400] }] };
  const spec = { duration_s: 3600, speed_limit_mps: 10, flows: [{ entry_lane_id: 'r', exit_lane_id: 'a', veh_per_h: 400, composition: { car: 1 } }] };
  const e = aprioriRunEstimate({ map }, spec);
  assert.ok(near(e.merges_per_seed, 400));
  // 400 trips; on r from 0 to the zone middle (300 m), on a from 300 m to its end (700 m): 1,000 m at 10 m/s = 100 s = 1,000 steps of 0.1 s
  assert.ok(near(e.vehicle_steps_per_run, 400 * 1000));
});

test('every one of the twelve templates has one estimate row from its own demand file', () => {
  assert.equal(INTERCHANGE_TYPES.length, 12);
  const seen = new Set();
  for (const type of INTERCHANGE_TYPES) {
    const { _comment, ...spec } = json(`./g12-equivalence/f1/${type}.demand.json`);
    const f = loadInterchangeFixture(type);
    const ic = assembleInterchange(buildInterchangeSpec(type, { ...f.params, rules: f.rules }));
    const e = aprioriRunEstimate(ic, spec);
    assert.ok(e.cells.length > 0 && e.cells.every((c) => typeof c.lane_id === 'string' && c.n_per_period > 0), type);
    for (const k of ['cv_Q1', 'K_start', 'K_max', 'runs_at_K_max', 'merges_per_seed', 'vehicle_steps_per_run']) assert.ok(Number.isFinite(e[k]) && e[k] > 0, `${type} ${k}`);
    for (const k of ['Q1', 'Q2', 'Q3', 'max']) assert.ok(Number.isFinite(e.N_min[k]) && e.N_min[k] >= 0, `${type} N_min.${k}`);
    seen.add(type);
  }
  assert.equal(seen.size, 12);
});

test('single-core hours are pairs at K_max × vehicle-steps × µs per vehicle-step, both bounds cited', () => {
  const h = singleCoreHours({ K_max: 100, vehicle_steps_per_run: 1e6 }, { low: 2, high: 10 });
  assert.ok(near(h.low, 81 * 100 * 1e6 * 2e-6 / 3600) && near(h.high, 81 * 100 * 1e6 * 10e-6 / 3600));
});

test('a U5 slice counts only its own carriageway: fewer cells, steps and zones than the whole interchange, and never an unknown carriageway', () => {
  const type = 'diamond';
  const { _comment, ...spec } = json(`./g12-equivalence/f1/${type}.demand.json`);
  const f = loadInterchangeFixture(type);
  const ic = assembleInterchange(buildInterchangeSpec(type, { ...f.params, rules: f.rules }));
  const whole = aprioriRunEstimate(ic, spec);
  const slice = aprioriRunEstimate(ic, spec, { carriageway_id: ic.carriageways[0].id });
  assert.ok(slice.cells.length > 0 && slice.cells.length < whole.cells.length);
  assert.ok(slice.cells.every((c) => c.lane_id.startsWith(`${ic.carriageways[0].id}-`)));
  assert.ok(slice.vehicle_steps_per_run > 0 && slice.vehicle_steps_per_run < whole.vehicle_steps_per_run);
  assert.ok(slice.zones.length < whole.zones.length);
  assert.throws(() => aprioriRunEstimate(ic, spec, { carriageway_id: 'nope' }), /unknown carriageway/);
});

// Approximation snapshot, not a model value: these pin what equivalence-plan.md prints, so a change in the crossing model shows here. The rows
// come from aprioriRows(), the committed source of the doc tables.
test('aprioriRows reproduces the diamond row and the twelve-template sums of equivalence-plan.md', () => {
  const rows = aprioriRows();
  assert.deepEqual(rows.map((r) => r.type), [...INTERCHANGE_TYPES]);
  const d = rows.find((r) => r.type === 'diamond');
  assert.equal(d.flows, 24);
  assert.equal(d.estimate.cells.length, 44);
  assert.ok(Math.abs(d.estimate.cv_Q1 - 0.1188) < 5e-5, `cv_Q1 ${d.estimate.cv_Q1}`);
  assert.ok(Math.abs(d.estimate.N_min.Q1 - 57.2) < 0.05, `N_min,Q1 ${d.estimate.N_min.Q1}`);
  assert.deepEqual([d.estimate.K_start, d.estimate.K_max, d.estimate.runs_at_K_max], [58, 115, 18630]);
  assert.equal(Math.round(d.estimate.merges_per_seed), 267);
  assert.ok(Math.abs(d.estimate.vehicle_steps_per_run / 1e6 - 2.38) < 0.005, `steps ${d.estimate.vehicle_steps_per_run}`);
  assert.ok(Math.abs(d.hours.low - 13) < 0.5 && Math.abs(d.hours.high - 85) < 0.5, JSON.stringify(d.hours));
  const sum = (pick) => rows.reduce((n, r) => n + pick(r), 0);
  assert.ok(Math.abs(sum((r) => r.hours.low) - 252.6) < 0.5 && Math.abs(sum((r) => r.hours.high) - 1670.0) < 0.5);
  assert.ok(Math.abs(sum((r) => r.slice_hours.low) - 71.6) < 0.5 && Math.abs(sum((r) => r.slice_hours.high) - 473.2) < 0.5);
  const nine = rows.filter((r) => !['spui', 'ddi', 'double_c'].includes(r.type)); // plan groups 1-7
  assert.equal(nine.length, 9);
  assert.ok(Math.abs(nine.reduce((n, r) => n + r.hours.low, 0) - 213.2) < 0.5 && Math.abs(nine.reduce((n, r) => n + r.hours.high, 0) - 1409.2) < 0.5);
});
