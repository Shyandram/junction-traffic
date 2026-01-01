// v0.4 T1: legacy JS-engine tests moved unchanged from research/freeway-equivalence-f1.test.mjs (import paths ../ only).
// They assert JS-engine run results or the dropped required-successor transfer planner; excluded from gates (research/*.test.mjs does not reach this folder).
// Reasons are listed in docs/superpowers/research/2026-12-08-v04-f1-import-failures.md.
// G12 F1 Task 6: the interchange equivalence runner (diamond). It measures only and tunes nothing. Every number in this file is a test
// fixture, not a model value, unless a comment cites a source. No full equivalence run happens here (U3: the controller schedules it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { buildFreewayTemplate } from '../freeway-template.mjs';
import { zoneStationPairs } from '../freeway-zone-pairs.mjs';
import { reverseConnector } from '../freeway-interchange-geometry.mjs';
import { laneLineCrossings } from '../freeway-measures.mjs';
import { NETCONVERT_NONDEFAULTS, buildSumoNet, exportSumoPlain } from '../freeway-sumo-export.mjs';
import { demandRealisation, findTool, freedPieces, q4PositionView, runJunctionSeed } from '../freeway-equivalence.mjs';
import { seedFor } from '../freeway-equivalence-stats.mjs';
import { assembleInterchange } from '../freeway-interchange.mjs';
import { INTERCHANGE_TYPES, buildInterchangeSpec, loadInterchangeFixture } from '../freeway-interchange-templates.mjs';
import { exportInterchangeSumo } from '../freeway-interchange-sumo.mjs';
import {
  F1_GAP_NOTES, aprioriRunEstimate, equivalenceManifest, singleCoreHours, aprioriRows, interchangeEquivalenceMap, interchangeJunctionArrivals, interchangeSumoTripRows, runInterchangeEquivalence,
  runInterchangeJunctionSeed, runInterchangeSumoSeed, validateInterchangeEquivalence
} from '../freeway-equivalence-f1.mjs';

const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const SMOKE_TEMPLATE = json('../g12-equivalence/smoke-template.json');
const { _comment: _s, ...SMOKE_SPEC } = json('../g12-equivalence/smoke-demand.json');
const SMOKE = buildFreewayTemplate(SMOKE_TEMPLATE.params, SMOKE_TEMPLATE.rules, { equivalence: true });
const { _comment: _d, ...DEMAND } = json('../g12-equivalence/f1/diamond.demand.json');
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

test('a diamond Junction seed result is deterministic', () => {
  const ic = diamond();
  const a = runInterchangeJunctionSeed(ic, SMOKE_DEMAND, 5);
  const b = runInterchangeJunctionSeed(diamond(), SMOKE_DEMAND, 5);
  assert.deepEqual(a, b);
  assert.equal(a.side, 'junction');
  assert.equal(a.seed, 5);
  assert.equal(a.behaviour_legacy, null);
  assert.equal(a.q4_position_basis, 'reference_station');
  assert.ok(a.trips > 0);
  assert.equal(a.audit_frames, Math.round(a.end_s / 0.1), 'the collision audit sees every frame');
  for (const c of ['EB', 'WB']) assert.ok(a.station_counts.filter((row) => row.lane_id.startsWith(`${c}-`)).reduce((n, row) => n + row.count, 0) > 0);
  assert.ok(a.crossings.length > 0 && a.crossings.every((c) => Number.isFinite(c.reference_s_m) && typeof c.carriageway_id === 'string'));
  assert.deepEqual(a.failures, { collisions: 0, teleports: 0 });
  assert.equal(typeof a.missed_exits, 'number');
  assert.ok(Number.isInteger(a.in_flight_at_end));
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

// G12 F1 Task 11: the left export (F1-R6, C-182). Fixtures, not model values: a three-lane Vd 100 mainline with a left exit and a left entrance.
function leftTemplate(lanes = 3) {
  const ramp = { ramp_design_speed_kph: 60, ramp_lanes: 1, ramp_length_m: 150 };
  return buildFreewayTemplate({
    mainline: { design_speed_kph: 100, lanes, length_m: 4000, road_kind: 'freeway', setting: 'rural', speed_limit_mps: 100 / 3.6 },
    elements: [{ kind: 'exit_parallel', id: 'x1', side: 'left', at_m: 1400, ...ramp }, { kind: 'entrance_parallel', id: 'e1', side: 'left', at_m: 2200, ...ramp }],
    vehicle_types: ['car']
  }, { acceleration_lane: 'dead-end' }, { lowering: 'f1', equivalence: true });
}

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

const TQ3 = 3.182; // tQuantile975(3), studio/lab/stats.mjs:13
const lane = (id, extra = {}) => ({ id, centerline_m: [[0, 0, 0], [1000, 0, 0]], reference_s_m: [0, 1000], successors: [], allowed_types: ['car'],
  element_role: 'through', ...extra });
const oneLane = (flow) => ({
  map: { lanes: [lane('a')], lane_change_zones: [], sections: [{ start_m: 0, end_m: 1000, lane_ids: ['a'] }] },
  spec: { duration_s: 300, speed_limit_mps: 100 / 3.6, flows: [{ entry_lane_id: 'a', exit_lane_id: 'a', veh_per_h: flow, composition: { car: 1 } }] }
});
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps * Math.max(1, Math.abs(b));
