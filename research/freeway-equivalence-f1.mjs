// G12 F1, Task 6: the interchange SUMO-equivalence runner (F1-R11, spec §7.3). It measures only: both simulators run one shared demand
// specification on the whole interchange, each carriageway is measured by the F0 measures (measureInterchange), and the F0 statistics
// judge, through the F0 run flow (runEquivalenceFlow) unchanged. No constant, rule form or threshold changes because of any output
// (Global Constraint "No fitting, no tuning"). New-file module: no existing module imports it. SUMO is run as a black box only (G28).
//
// Per seed, as F0 (freeway-equivalence.mjs), with these F1 additions, each the same on both sides:
//   - Demand: F0 demandRealisation (R9, R10; F1-R21: only equivalence demand draws the SUMO speed factor).
//   - Speeds (F1-C6, controller ruling, fix round 1): every lane keeps its own speed limit from the Junction map, the committed fixture.
//     SUMO writes it on every lane and drives speedFactor x the lane speed ("factor on road speed limit", Definition_of_Vehicles,
//     _Vehicle_Types,_and_Routes.md:82-97 per the F0 provenance). Both sides enter at factor x the entry lane's limit (SUMO floored to 1e-6,
//     as F0). Junction has one desired speed per vehicle: factor x the highest limit on its route. A lane at the demand limit (the mainline,
//     spec.speed_limit_mps) carries no posted limit in the Junction map, as in F0 (R10), so a factor above 1 is not truncated there; every
//     lane below it keeps its fixture limit as the posted limit. The remaining difference is reported (F1:lane-limit-semantics).
//   - Junction: the interchange scenario with the U6 (a) engine opt-in `closed_loop.required_successor_transfer_routes` (Task 4b),
//     following leader-braking-v1 and leader_headway_s 1 s (F0 LEADER_HEADWAY_S; SUMO tau the same). The footprint audit includes
//     movements and same-lane pairs.
//   - SUMO: exportInterchangeSumo + buildInterchangeNet, F0 sumoTrips/sumoVehicleTypes/sumoArgs. FCD z (FCDOutput.md:54: "only present if
//     the network contains elevation data") assigns samples to carriageways (F1-R15).
//   - [選擇] Drain horizon: duration_s + L / (0.2 x limit) + the sum of the terminal cycles, with L the longest flow route: the reference
//     span of each carriageway it uses plus the length of every other lane and terminal movement on it. It extends F0's rule (the R10
//     lower cut-off 0.2) by the signal waits; it is a cap, and vehicles left are in_flight_at_end.
import { createHash } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { CorridorWorld, corridorVehicleFootprint } from './corridor-world.mjs';
import { createCorridorFootprintAudit } from './corridor-footprint-audit.mjs';
import { createLaneNetwork } from './road-map.mjs';
import { tQuantile975 } from '../studio/lab/stats.mjs';
import { TOLERANCES } from './freeway-equivalence-stats.mjs';
import { engineStations } from './freeway-geometry.mjs';
import { NETCONVERT_NONDEFAULTS, exportSumoPlain, sumoArgs, sumoTrips, sumoVehicleTypes } from './freeway-sumo-export.mjs';
import { endLaneIds, failures, junctionSamples, sumoSamples } from './freeway-measures.mjs';
import {
  EQUIVALENCE_SETTINGS, HARNESS_CHOICES, INTERPRETATIONS, NON_FINITE_NOTE, REALISM_GAPS, SPEED_FACTOR_LABEL, SUMO_DEFAULTS_KEPT,
  deadEndLcPairs, demandRealisation, encodeJson, findTool, freedPieces, q4PositionView, readDemandFile, runEquivalenceFlow, structuralGaps,
  sumoArgSettings, sumoInFlight, sumoInsertion, sumoNondefaults
} from './freeway-equivalence.mjs';
import { assembleInterchange, interchangeScenario } from './freeway-interchange.mjs';
import { checkInterchange } from './freeway-interchange-checker.mjs';
import { INTERCHANGE_TYPES, buildInterchangeSpec, loadInterchangeFixture } from './freeway-interchange-templates.mjs';
import { F1_GAP_NOTES, Q4_BASIS, buildInterchangeNet, exportInterchangeSumo, interchangeRoute, measureInterchange } from './freeway-interchange-sumo.mjs';

export { F1_GAP_NOTES } from './freeway-interchange-sumo.mjs';

const { STEP_S, STEP_NS, PERIOD_S, FOLLOWING, LEADER_HEADWAY_S, FACTOR_MIN, BOOTSTRAP_B, BOOTSTRAP_RNG_SEED } = EQUIVALENCE_SETTINGS;
const QUANTITIES = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7'];

const fail = (message) => { throw new Error(message); };
const bad = (message) => fail(`Invalid interchange equivalence input: ${message}`);
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const round6 = (x) => Math.round(x * 1e6) / 1e6; // the exporter's number precision
const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------------------------------------------
// Manifest (F1-R11).

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObj(value)) return Object.fromEntries(Object.keys(value).sort(byCodePoint).filter((k) => value[k] !== undefined).map((k) => [k, canonical(value[k])]));
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value); // R-M1
  return value;
}

/**
 * The scenario identity of one f1 equivalence report (F1-R11): sha256 of canonical JSON (keys sorted by code point, no whitespace) over the
 * template params and rules, the demand, sumo_overtake_right, q4_position_basis, NETCONVERT_NONDEFAULTS, the structural lanes and the commit.
 * It identifies one scenario; it is never used to share a verdict.
 */
export function equivalenceManifest({ params, rules, demand, sumo_overtake_right, q4_position_basis, structural_lanes, commit } = {}) {
  if (!isObj(params)) bad('manifest params are required');
  if (!isObj(demand)) bad('manifest demand is required');
  if (typeof sumo_overtake_right !== 'boolean') bad('manifest sumo_overtake_right must be true or false');
  if (q4_position_basis !== 'lane_s' && q4_position_basis !== 'reference_station') bad('manifest q4_position_basis must be lane_s or reference_station');
  if (!Array.isArray(structural_lanes)) bad('manifest structural_lanes must be an array');
  if (typeof commit !== 'string' || !/^[0-9a-f]{7,64}$/.test(commit)) bad('manifest commit must be a git commit id');
  const canonical_json = JSON.stringify(canonical({ params, rules: rules ?? null, demand, sumo_overtake_right, q4_position_basis,
    netconvert_nondefaults: [...NETCONVERT_NONDEFAULTS], structural_lanes: [...structural_lanes], commit }));
  return { canonical_json, sha256: createHash('sha256').update(canonical_json).digest('hex') };
}

// ---------------------------------------------------------------------------------------------------------------
// Validation and per-side inputs.

/** Checks that an assembled interchange and a demand spec can be compared. Throws on the first problem. */
export function validateInterchangeEquivalence(ic, spec) {
  if (!isObj(ic) || !isObj(ic.map) || !Array.isArray(ic.carriageways)) bad('ic must come from assembleInterchange');
  if (!isObj(spec)) bad('spec must be an object');
  if (!(finite(spec.duration_s) && spec.duration_s > 0)) bad('spec.duration_s must be positive');
  if (!(finite(spec.speed_limit_mps) && spec.speed_limit_mps > 0)) bad('spec.speed_limit_mps must be positive (the demand limit, R10)');
  if (!Array.isArray(spec.flows) || spec.flows.length === 0) bad('spec.flows must be a non-empty array');
  for (const c of ic.carriageways) {
    // Task 10 [選擇, 待簽核]: the demand limit is the fastest mainline limit (R10); a slower carriageway, a CD road at 80 km/h, keeps its own
    // lower limit (F1-C6), exactly as a slower ramp lane does in the lane check below.
    if (!(c.params.mainline.speed_limit_mps <= spec.speed_limit_mps)) {
      bad(`spec.speed_limit_mps ${spec.speed_limit_mps} is below carriageway ${c.id}'s mainline limit ${c.params.mainline.speed_limit_mps} (R10: the demand limit is the mainline limit)`);
    }
    if (c.template.rules.class_speed_limits === 'map') fail(`carriageway ${c.id}: class speed limits are not in interchange equivalence (R4)`);
  }
  if (!ic.carriageways.some((c) => c.params.mainline.speed_limit_mps === spec.speed_limit_mps)) {
    bad(`spec.speed_limit_mps ${spec.speed_limit_mps} is no carriageway's mainline limit (R10: the demand limit is the mainline limit)`);
  }
  const check = checkInterchange(ic);
  if (check.buildable !== true) bad(`interchange ${ic.id} is not buildable: ${JSON.stringify(check.unbuildable_reasons ?? check.buildable)}`);
  const lanes = new Map(ic.map.lanes.map((l) => [l.id, l]));
  for (const l of ic.map.lanes) {
    if (!(finite(l.speed_limit_mps) && l.speed_limit_mps > 0 && l.speed_limit_mps <= spec.speed_limit_mps)) {
      bad(`lane ${l.id}: speed_limit_mps ${l.speed_limit_mps} must be positive and at most the demand limit ${spec.speed_limit_mps} (F1-C6)`);
    }
  }
  const net = createLaneNetwork(ic.map);
  spec.flows.forEach((f, i) => {
    if (!isObj(f)) bad(`flow ${i} must be an object`);
    if (Object.hasOwn(f, 'missed_exit_end_lane_id')) bad(`flow ${i}: equivalence arrivals never carry missed_exit_end_lane_id (R31)`);
    for (const id of [f.entry_lane_id, f.exit_lane_id]) if (!lanes.has(id)) bad(`flow ${i}: unknown lane ${id}`);
    if (!(finite(f.veh_per_h) && f.veh_per_h >= 0)) bad(`flow ${i}: veh_per_h must be a non-negative number`);
    if (!isObj(f.composition) || Object.keys(f.composition).length === 0) bad(`flow ${i}: composition must name at least one class`);
    const shares = Object.entries(f.composition);
    if (Math.abs(shares.reduce((n, [, x]) => n + x, 0) - 1) > 1e-9) bad(`flow ${i}: composition shares do not sum to 1`);
    for (const [cls, share] of shares) {
      if (!(finite(share) && share >= 0)) bad(`flow ${i}: composition shares must be non-negative numbers`);
      if (share === 0) continue;
      for (const id of [f.entry_lane_id, f.exit_lane_id]) if (!lanes.get(id).allowed_types.includes(cls)) bad(`flow ${i}: ${cls} is not allowed on ${id}`);
      if (cls !== 'car' && !net.findRoute(f.entry_lane_id, f.exit_lane_id, cls)) fail(`required lane changes are car-only until F-01 (D42, phase 4): flow-${i}`);
    }
    if (interchangeRoute(ic, f.entry_lane_id, new Set([f.exit_lane_id])) === null) bad(`flow ${i}: no route from ${f.entry_lane_id} to ${f.exit_lane_id}`);
  });
  return true;
}

/**
 * The Junction map of the equivalence scenario (F1-C6, header): a copy of the interchange map in which a lane at the demand limit carries no
 * posted limit (F0 R10) and every other lane keeps its own fixture limit.
 */
export function interchangeEquivalenceMap(ic, spec) {
  const map = structuredClone(ic.map);
  for (const l of map.lanes) if (l.speed_limit_mps === spec.speed_limit_mps) delete l.speed_limit_mps;
  return map;
}

const limitOf = (ic) => {
  const lanes = new Map(ic.map.lanes.map((l) => [l.id, l.speed_limit_mps]));
  return (id) => {
    const v = lanes.get(id);
    if (!(finite(v) && v > 0)) fail(`lane ${id} has no speed_limit_mps (F1-C6: every lane keeps its own limit)`);
    return v;
  };
};

/** The CorridorWorld arrivals (F1-C6, header): entry speed factor x the entry lane's limit; desired speed factor x the highest limit on the route. */
export function interchangeJunctionArrivals(ic, spec, trips) {
  const limit = limitOf(ic);
  return trips.map((t) => {
    const f = round6(t.speed_factor);
    const route = interchangeRoute(ic, t.start_lane_id, new Set([t.end_lane_id]));
    if (route === null) fail(`trip ${t.id}: no route from ${t.start_lane_id} to ${t.end_lane_id}`);
    return { id: t.id, tick: t.tick, type: t.type, start_lane_id: t.start_lane_id, end_lane_id: t.end_lane_id,
      desired_mps: f * Math.max(...route.map(limit)), entry_speed_mps: f * limit(t.start_lane_id) };
  });
}

/**
 * [選擇] The drain horizon (header): duration_s + the longest flow route's time at 0.2 x each element's own limit (F1-C6) + the sum of the
 * terminal cycles, rounded up to the step. A carriageway counts its reference span at the lowest limit of the route lanes on it; every other
 * lane its length at its limit; a terminal movement its path at the lower limit of its two legs.
 */
export function interchangeHorizonS(ic, spec) {
  const owner = new Map();
  for (const c of ic.carriageways) for (const l of c.template.map.lanes) owner.set(`${c.id}-${l.id}`, c);
  const span = (c) => Math.max(...c.template.map.lanes.map((l) => l.reference_s_m[1])) - Math.min(...c.template.map.lanes.map((l) => l.reference_s_m[0]));
  const lanes = new Map(ic.map.lanes.map((l) => [l.id, l]));
  const movement = new Map((ic.map.movements ?? []).map((m) => [`${m.incoming_lane_id}|${m.outgoing_lane_id}`, m]));
  const limit = limitOf(ic);
  let longest = 0;
  for (const f of spec.flows) {
    const route = interchangeRoute(ic, f.entry_lane_id, new Set([f.exit_lane_id]));
    const slowest = new Map(); // carriageway -> lowest limit of its route lanes
    let time = 0;
    route.forEach((id, i) => {
      const c = owner.get(id);
      if (c) slowest.set(c.id, Math.min(slowest.get(c.id) ?? Infinity, limit(id)));
      else time += engineStations(lanes.get(id).centerline_m).at(-1) / (FACTOR_MIN * limit(id));
      const m = i > 0 ? movement.get(`${route[i - 1]}|${id}`) : undefined;
      if (m) time += engineStations(m.path_m).at(-1) / (FACTOR_MIN * Math.min(limit(route[i - 1]), limit(id)));
    });
    for (const [cid, v] of slowest) time += span(ic.carriageways.find((x) => x.id === cid)) / (FACTOR_MIN * v);
    longest = Math.max(longest, time);
  }
  const cycles = (ic.terminals ?? []).reduce((n, t) => n + t.plan.cycle_s, 0);
  return Math.ceil((spec.duration_s + longest + cycles) / STEP_S) * STEP_S;
}

const plainCache = new WeakMap();
function equivalencePlain(ic) {
  if (!plainCache.has(ic)) plainCache.set(ic, exportInterchangeSumo(ic)); // F1-C6: each lane its own limit
  return plainCache.get(ic);
}

const edgeOf = (sumoLaneId) => sumoLaneId.split('_')[0]; // the F0 split (freeway-measures.mjs endLaneIds)

// The speed each SUMO lane is written with (edges_xml lane `speed`), by SUMO lane id.
const speedsCache = new WeakMap();
function laneSpeedsOf(plain) {
  if (!speedsCache.has(plain)) {
    const out = new Map();
    for (const m of plain.edges_xml.matchAll(/<edge\s([^>]*)>([\s\S]*?)<\/edge>/g)) {
      const edge = m[1].match(/\bid="([^"]*)"/)[1];
      for (const lane of m[2].matchAll(/<lane\s([^>]*?)\/?>/g)) {
        out.set(`${edge}_${lane[1].match(/\bindex="([^"]*)"/)[1]}`, Number(lane[1].match(/\bspeed="([^"]*)"/)[1]));
      }
    }
    speedsCache.set(plain, out);
  }
  return speedsCache.get(plain);
}
function laneRows(plain, laneId) {
  const rows = plain.lane_table.filter((r) => r.junction_lane_id === laneId).sort((a, b) => a.from_m - b.from_m);
  if (rows.length === 0) fail(`lane ${laneId} has no SUMO lane (lane_table)`);
  return rows;
}

/**
 * The SUMO trip rows and the measures' trip records of `trips` (F0 sumoTripRows, on the interchange lane table). departSpeed is the factor times
 * the departure lane's written speed, floored to 1e-6 (F1-C6; F0 floors the same way so it never exceeds speedFactor x the lane speed).
 */
export function interchangeSumoTripRows(spec, trips, plain) {
  const speeds = laneSpeedsOf(plain);
  const rows = trips.map((t) => {
    const from = laneRows(plain, t.start_lane_id)[0].sumo_lane_id;
    const to = laneRows(plain, t.end_lane_id).at(-1).sumo_lane_id;
    const factor = round6(t.speed_factor);
    return { id: t.id, type: t.type, depart_s: t.tick * STEP_S, from_edge: edgeOf(from), to_edge: edgeOf(to), speedFactor: factor,
      depart_lane: Number(from.slice(from.lastIndexOf('_') + 1)), depart_speed_mps: Math.floor(factor * speeds.get(from) * 1e6) / 1e6 };
  });
  return { rows, measure_trips: rows.map((r, n) => ({ id: r.id, start_lane_id: trips[n].start_lane_id, end_lane_ids: endLaneIds(plain.lane_table, r.to_edge) })) };
}

/** The freed pieces of an interchange net: netconvert's freed (lane, attribute) pairs, mapped to their carriageway (F0-T8f, F0-T11e). */
export function interchangeFreedPieces(ic, plain, logText) {
  const pairs = deadEndLcPairs(logText);
  const out = [];
  for (const c of ic.carriageways) {
    const mine = pairs.filter((p) => plain.lane_table.find((r) => r.sumo_lane_id === p.sumo_lane_id)?.carriageway_id === c.id);
    if (mine.length === 0) continue;
    const local = exportSumoPlain(c.template); // the same carriageway export as exportInterchangeSumo (F1-C6)
    const prefix = `${c.id.replaceAll('_', '.')}-`;
    for (const p of freedPieces(c.template, local, mine.map((x) => ({ ...x, sumo_lane_id: x.sumo_lane_id.slice(prefix.length) })))) {
      out.push({ ...p, sumo_lane_id: `${prefix}${p.sumo_lane_id}`, carriageway_id: c.id });
    }
  }
  const unmapped = pairs.filter((p) => !out.some((x) => x.sumo_lane_id === p.sumo_lane_id && x.attribute === p.attribute));
  if (unmapped.length > 0) fail(`netconvert freed ${unmapped.map((p) => p.sumo_lane_id).join(', ')}, which is not a carriageway lane`);
  return out;
}

/** Exports the interchange and builds the SUMO net into `dir` once; returns { net, plain, log, freed_pieces }. */
export async function buildInterchangeEquivalenceNet(ic, spec, { netconvert, dir } = {}) {
  validateInterchangeEquivalence(ic, spec);
  const plain = equivalencePlain(ic);
  const { net, log } = await buildInterchangeNet({ netconvert, dir, plain });
  return { net, plain, log, freed_pieces: interchangeFreedPieces(ic, plain, log) };
}

// Samples with z: junctionSamples' rows (valid agents, in frame order) and each agent's position z.
function framesSamples(frame) {
  const rows = junctionSamples([frame], STEP_S);
  const zs = frame.observation.agents.filter((a) => a.valid === true).map((a) => a.position_m[2]);
  if (zs.length !== rows.length) fail('internal: Junction samples and agents differ in number');
  return rows.map((r, i) => ({ ...r, z: zs[i] }));
}

// FCD z of every vehicle element, in the order sumoSamples reads them (FCDOutput.md:54).
function fcdZ(fcdXml) {
  const out = [];
  for (const m of fcdXml.matchAll(/<timestep\s([^>]*)>|<vehicle\s([^>]*?)\/?>/g)) {
    if (m[2] === undefined) continue;
    const z = m[2].match(/\bz="([^"]*)"/);
    if (!z) fail('the FCD output has no z: the network has no elevation data (FCDOutput.md:54), so carriageways cannot be told apart (F1-R15)');
    out.push(Number(z[1]));
  }
  return out;
}

/** One Junction seed on the interchange: the scenario with the U6 (a) opt-in, measured by measureInterchange. */
export function runInterchangeJunctionSeed(ic, spec, seed, { freed_pieces = [] } = {}) {
  validateInterchangeEquivalence(ic, spec);
  const plain = equivalencePlain(ic);
  const trips = demandRealisation(spec, 'junction', seed);
  const horizon = interchangeHorizonS(ic, spec);
  const duration_ticks = Math.round(horizon / STEP_S);
  const scenario = interchangeScenario(ic, { demand: { duration_s: spec.duration_s, flows: [] }, duration_ticks, seed,
    closed_loop: { following: FOLLOWING, leader_headway_s: LEADER_HEADWAY_S, required_successor_transfer_routes: true } });
  scenario.manifest.scenario_id = `${ic.id}-equivalence-seed-${seed}`;
  scenario.map = interchangeEquivalenceMap(ic, spec);
  scenario.arrivals = interchangeJunctionArrivals(ic, spec, trips);
  const insertion = { delayed: 0, slowed: 0, zero_speed: 0, max_delay_s: 0 };
  const world = new CorridorWorld({ onAdmission: ({ tick, request_tick, requested_mps, admitted_mps }) => {
    if (tick > request_tick) insertion.delayed += 1;
    insertion.max_delay_s = Math.max(insertion.max_delay_s, Math.round((tick - request_tick) * STEP_S * 1e6) / 1e6);
    if (admitted_mps < requested_mps - 1e-6) insertion.slowed += 1;
    if (admitted_mps <= 1e-6) insertion.zero_speed += 1;
  } });
  world.reset(scenario);
  const audit = createCorridorFootprintAudit({ includeMovements: true, includeSameSection: true });
  const samples = [];
  const events = [];
  const lastTick = trips.reduce((m, t) => Math.max(m, t.tick), 0);
  let frame;
  let inFlight = 0;
  let steps = 0;
  do {
    frame = world.step();
    steps += 1;
    for (const x of framesSamples(frame)) samples.push(x);
    audit.step(frame.observation.agents);
    for (const e of frame.events) events.push(e);
    inFlight = frame.observation.agents.length + Object.values(frame.observation.pending ?? {}).reduce((n, x) => n + x, 0);
  } while (!frame.done && !(frame.observation.tick > lastTick && inFlight === 0));
  const auditResult = audit.result();
  if (auditResult.frames_checked !== steps) fail(`internal: the collision audit checked ${auditResult.frames_checked} of ${steps} frames`);
  const edgeSets = interchangeSumoTripRows(spec, trips, plain).measure_trips;
  const measureTrips = trips.map((t, n) => ({ id: t.id, start_lane_id: t.start_lane_id, end_lane_ids: [t.end_lane_id], keep_right_end_lane_ids: edgeSets[n].end_lane_ids }));
  return {
    ...measureInterchange(samples, ic, measureTrips, { side: 'junction', seed, freed_pieces, structural_lanes: plain.structural_lanes }),
    failures: failures({ junctionEvents: events, footprintAudit: auditResult }),
    audit_frames: auditResult.frames_checked,
    insertion,
    horizon_s: horizon, end_s: frame.observation.tick * STEP_S, in_flight_at_end: inFlight,
    behaviour_legacy: null
  };
}

/** One SUMO seed on the interchange. The net is built in `dir/net` unless `net` (buildInterchangeEquivalenceNet) is passed. */
export async function runInterchangeSumoSeed(ic, spec, seed, { sumo, netconvert, dir, sumo_overtake_right, net: built, keep_files = false } = {}) {
  if (typeof sumo_overtake_right !== 'boolean') fail('sumo_overtake_right is required (G12F0-N1)');
  validateInterchangeEquivalence(ic, spec);
  if (typeof sumo !== 'string' || sumo === '') bad('sumo path is required');
  if (typeof dir !== 'string' || dir === '') bad('dir is required');
  const netInfo = built ?? await buildInterchangeEquivalenceNet(ic, spec, { netconvert, dir: join(dir, 'net') });
  const plain = netInfo.plain ?? equivalencePlain(ic);
  const trips = demandRealisation(spec, 'sumo', seed);
  const horizon = interchangeHorizonS(ic, spec);
  const { rows, measure_trips } = interchangeSumoTripRows(spec, trips, plain);
  const classes = [...new Set(spec.flows.flatMap((f) => Object.entries(f.composition).filter(([, s]) => s > 0).map(([c]) => c)))].sort(byCodePoint);
  const run = join(dir, `seed-${seed}`);
  await mkdir(run, { recursive: true });
  const files = { types: join(run, 'types.rou.xml'), trips: join(run, 'trips.rou.xml'), fcd: join(run, 'fcd.xml'), collisions: join(run, 'collisions.xml'),
    statistics: join(run, 'stats.xml'), tripinfo: join(run, 'tripinfo.xml') };
  await writeFile(files.types, sumoVehicleTypes(classes, { tau_s: LEADER_HEADWAY_S, max_speed_mps: 2 * spec.speed_limit_mps }));
  await writeFile(files.trips, sumoTrips(rows));
  const args = [...sumoArgs({ net: netInfo.net, routes: `${files.types},${files.trips}`, seed, end_s: horizon, fcd: files.fcd, collisions: files.collisions,
    statistics: files.statistics, sumo_overtake_right }), '--tripinfo-output', files.tripinfo];
  try {
    await promisify(execFile)(sumo, args, { maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    fail(`sumo failed for seed ${seed}: ${e.stderr || e.message}`);
  }
  const fcdXml = await readFile(files.fcd, 'utf8');
  const stats = await readFile(files.statistics, 'utf8');
  const collisionsXml = await readFile(files.collisions, 'utf8');
  const tripinfo = await readFile(files.tripinfo, 'utf8');
  const lengths = Object.fromEntries(classes.map((c) => [c, corridorVehicleFootprint(c).length_m]));
  const zs = fcdZ(fcdXml);
  const samples = sumoSamples(fcdXml, lengths, { lane_table: plain.lane_table }).map((s, i) => ({ ...s, z: zs[i] }));
  const lastT = samples.reduce((m, x) => Math.max(m, x.t_s), 0);
  const result = {
    ...measureInterchange(samples, ic, measure_trips, { side: 'sumo', seed, freed_pieces: netInfo.freed_pieces ?? [], structural_lanes: plain.structural_lanes }),
    failures: failures({ sumoCollisionXml: collisionsXml, sumoTeleports: stats }),
    insertion: sumoInsertion(tripinfo, rows),
    horizon_s: horizon, end_s: Math.round(lastT / STEP_S) * STEP_S, in_flight_at_end: sumoInFlight(stats),
    behaviour_legacy: null
  };
  if (!keep_files) await rm(files.fcd, { force: true });
  return result;
}

// ---------------------------------------------------------------------------------------------------------------
// The run.

const F1_HARNESS_CHOICES = Object.freeze([
  { id: 'drain-horizon', tag: '[選擇]', note: 'Runs continue to duration_s + the longest flow route\'s time at 0.2 x each element\'s own limit (each '
    + 'carriageway\'s reference span at the lowest limit of its route lanes, every other lane and movement by its length) + the sum of the terminal '
    + 'cycles; Junction stops early when empty; SUMO runs to --end.' },
  { id: 'per-lane-limits', tag: 'F1-C6', note: 'Every lane keeps its own fixture limit. SUMO writes it on every lane (speedFactor x lane speed); both sides '
    + 'enter at factor x the entry lane limit; Junction desires factor x the highest limit on the route, and lanes below the demand limit keep '
    + 'their posted limit. See f1_gaps F1:lane-limit-semantics.' },
  { id: 'carriageway-assignment', tag: 'F1-R15', note: 'Junction samples belong to a carriageway by the engine lane; SUMO samples by x,y projection onto its lanes with |dz| <= 4.25 m.' },
  { id: 'q4-reference-station', tag: 'F1-R14', note: 'Q4 reads each crossing at its carriageway\'s reference station (reference_s_m); the seed files keep the lane station s_m too.' },
  { id: 'junction-required-successor-transfers', tag: 'U6 (a)', note: 'The Junction scenario sets closed_loop.required_successor_transfer_routes (Task 4b), so entrance flows fed by a connector plan.' },
  { id: 'terminal-connection-shape', tag: '[選擇]', note: 'Each SUMO terminal connection carries the Junction movement path as its shape (PlainXML.md connection shape).' },
  { id: 'junction-collision-audit-movements', tag: 'I-3', note: 'The Junction footprint audit includes terminal movements and same-lane pairs.' }
]);

function applicableOf(ic) {
  const set = new Set(['Q1', 'Q2', 'Q6', 'Q7']);
  if (ic.map.lane_change_zones.length > 0) { set.add('Q3'); set.add('Q4'); }
  if (ic.carriageways.some((c) => c.template.lowering.entrances.length > 0)) set.add('Q5');
  return QUANTITIES.filter((q) => set.has(q));
}

function interchangeStructuralGaps(ic, spec, freedList) {
  const out = [];
  for (const c of ic.carriageways) {
    const mine = freedList.filter((p) => p.carriageway_id === c.id);
    // The freed rows carry the interchange SUMO lane id and the carriageway-local Junction lane id; the report names the placed lane.
    // F0's uniform-limit gap (R10) is not carried: F1-C6 runs each lane at its own limit (f1_gaps F1:lane-limit-semantics).
    for (const g of structuralGaps(c.template, spec, mine).filter((x) => x.id !== 'G12-F0:uniform-limit-in-equivalence')) {
      const freed = g.freed?.map((p) => ({ ...p, junction_lane_id: `${c.id}-${p.junction_lane_id}` }));
      const have = out.find((x) => x.id === g.id);
      if (!have) out.push({ ...g, ...(freed && { freed }) });
      else if (freed) have.freed.push(...freed);
    }
  }
  return out;
}

const gitHead = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dirname(new URL(import.meta.url).pathname), encoding: 'utf8' }).trim();

/**
 * The spec §7.3 comparison on one interchange template (F1-R11): F0's flow (runEquivalenceFlow) with the interchange seed runners and
 * q4_position_basis "reference_station". `sumo_overtake_right` and `max_runs` are required. `params` and `rules` (for the manifest)
 * default to the committed fixture of `type`; `commit` defaults to `git rev-parse HEAD`. `runners` ({ sumo(seed), junction(seed), net(ic) })
 * and `B` are test hooks. Writes `planned_runs.json`, `seeds/*.json` and `report.json` into `dir`.
 */
export async function runInterchangeEquivalence({ type, ic, spec, sumo, netconvert, dir, sumo_overtake_right, max_runs, params, rules, commit,
  B = BOOTSTRAP_B, runners } = {}) {
  if (typeof sumo_overtake_right !== 'boolean') fail('sumo_overtake_right is required (G12F0-N1)');
  if (max_runs === undefined || max_runs === null) fail('max_runs is required (controller sets it per run)');
  if (!(Number.isInteger(max_runs) && max_runs >= 4)) fail(`max_runs must be an integer of at least 4, the R15 schedule seeds (got ${max_runs})`);
  if (typeof dir !== 'string' || dir === '') bad('dir is required');
  if (!(Number.isInteger(B) && B > 0)) bad('B must be a positive integer');
  if (!INTERCHANGE_TYPES.includes(type)) bad(`unknown interchange type ${type}`);
  if (ic?.id !== type) bad(`the report names one template: type ${type} is not the interchange ${ic?.id}`);
  validateInterchangeEquivalence(ic, spec);
  const fixture = params === undefined ? loadInterchangeFixture(type) : { params, rules };
  const head = commit ?? gitHead();
  const plain = equivalencePlain(ic);
  const manifest = equivalenceManifest({ params: fixture.params, rules: fixture.rules, demand: spec, sumo_overtake_right,
    q4_position_basis: Q4_BASIS, structural_lanes: plain.structural_lanes, commit: head });
  await mkdir(dir, { recursive: true });
  const sumoDir = join(dir, 'sumo');
  const ncPath = netconvert ?? (typeof sumo === 'string' ? join(dirname(sumo), 'netconvert') : undefined);
  const netInfo = runners?.net ? await runners.net(ic) : await buildInterchangeEquivalenceNet(ic, spec, { netconvert: ncPath, dir: join(sumoDir, 'net') });
  const freedList = netInfo?.freed_pieces ?? [];
  const runSumo = runners?.sumo ?? ((seed) => runInterchangeSumoSeed(ic, spec, seed, { sumo, dir: sumoDir, sumo_overtake_right, net: netInfo }));
  const runJunction = runners?.junction ?? ((seed) => runInterchangeJunctionSeed(ic, spec, seed, { freed_pieces: freedList }));
  const applicable = applicableOf(ic);
  const report = {
    verdict: null,
    template_type: type,
    equivalence_manifest_sha256: manifest.sha256,
    commit: head,
    evidence_class: 'in_sample_diagnostic', // spec §8.1, until a G12-D15 holdout registration exists
    label: SPEED_FACTOR_LABEL,
    planned_runs: null,
    rules: Object.fromEntries(ic.carriageways.map((c) => [c.id, c.template.rules])),
    sumo_settings: { overtake_right: sumo_overtake_right, ...sumoArgSettings(sumo_overtake_right), tau_s: LEADER_HEADWAY_S, sigma: 0, max_speed_mps: 2 * spec.speed_limit_mps },
    sumo_nondefaults: sumoNondefaults(sumo_overtake_right),
    netconvert_nondefaults: [...NETCONVERT_NONDEFAULTS],
    sumo_defaults_kept: SUMO_DEFAULTS_KEPT.map((d) => ({ ...d })),
    junction_settings: { following: FOLLOWING, leader_headway_s: LEADER_HEADWAY_S, step_s: STEP_S, behaviour_legacy: null, required_successor_transfer_routes: true },
    q4_position_basis: Q4_BASIS,
    structural_lanes: [...plain.structural_lanes],
    f1_gaps: plain.gaps.map((id) => ({ id, note: F1_GAP_NOTES[id] })),
    structural_gaps: interchangeStructuralGaps(ic, spec, freedList),
    realism_gaps: REALISM_GAPS.map((g) => ({ ...g })),
    interpretations: INTERPRETATIONS.map((g) => ({ ...g })),
    harness_choices: [...HARNESS_CHOICES.filter((g) => g.id !== 'drain-horizon'), ...F1_HARNESS_CHOICES].map((g) => ({ ...g })),
    applicable,
    bootstrap: { B, generator: 'mulberry32 (createRng)', seed: BOOTSTRAP_RNG_SEED },
    seeds: null,
    K: null,
    quantities: { schedule: null, attempts: [] },
    invalid_sumo_seeds: [],
    reason: null,
    non_finite_encoding: NON_FINITE_NOTE
  };
  await writeFile(join(dir, 'manifest.json'), `${manifest.canonical_json}\n`);
  return runEquivalenceFlow({ dir, max_runs, B, runSumo, runJunction, applicable: new Set(applicable),
    zone_ids: ic.map.lane_change_zones.map((z) => z.id), report, judge_view: q4PositionView(Q4_BASIS) });
}

// ---------------------------------------------------------------------------------------------------------------
// CLI body (research/freeway-interchange-sumo.mjs main).

export async function interchangeCli(argv) {
  const args = new Map();
  const flags = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--junction-only') { flags.add(a); continue; }
    if (!a.startsWith('--') || i + 1 >= argv.length) fail(`unexpected argument ${a}`);
    args.set(a, argv[i + 1]);
    i += 1;
  }
  const need = (k) => { if (!args.has(k)) fail(`${k} is required`); return args.get(k); };
  const type = need('--type');
  if (!INTERCHANGE_TYPES.includes(type)) fail(`--type must be one of ${INTERCHANGE_TYPES.join(', ')}`);
  const { params, rules } = loadInterchangeFixture(type);
  const ic = assembleInterchange(buildInterchangeSpec(type, { ...params, rules }));
  const spec = readDemandFile(readFileSync(need('--demand'), 'utf8'));
  const out = need('--out');
  const netconvert = findTool('netconvert');
  await mkdir(out, { recursive: true });
  if (flags.has('--junction-only')) {
    const seed = Number(need('--seed'));
    if (!Number.isInteger(seed)) fail('--seed must be an integer');
    if (!netconvert) fail('netconvert not found: the freed pieces (F0-T11e) need it');
    const { freed_pieces } = await buildInterchangeEquivalenceNet(ic, spec, { netconvert, dir: join(out, 'net') });
    const text = encodeJson(runInterchangeJunctionSeed(ic, spec, seed, { freed_pieces }));
    await writeFile(join(out, 'junction-seed.json'), text);
    const sha = createHash('sha256').update(text).digest('hex');
    await writeFile(join(out, 'junction-seed.json.sha256'), `${sha}  junction-seed.json\n`);
    process.stdout.write(`${sha}  junction-seed.json\n`);
    return;
  }
  const ot = need('--sumo-overtake-right');
  if (ot !== 'true' && ot !== 'false') fail('--sumo-overtake-right must be true or false (G12F0-N1)');
  const maxRuns = Number(need('--max-runs'));
  const sumo = findTool('sumo');
  if (!sumo || !netconvert) fail('sumo and netconvert are required ($SUMO_HOME/bin, .junction-env/sumo/bin or PATH)');
  const report = await runInterchangeEquivalence({ type, ic, spec, sumo, netconvert, dir: out, sumo_overtake_right: ot === 'true', max_runs: maxRuns, params, rules });
  process.stdout.write(`${report.verdict}\n`);
}

// ---------------------------------------------------------------------------------------------------------------
// Task 17: the a priori run estimate (plan "Equivalence sizing"). Flows only: no simulation and no SUMO. It prices the equivalence runs before
// they are scheduled and is replaced by the measured 4-seed planning run (R15). Nothing here is fitted: every rule below is chosen once, before
// any F1 run, and the F0 smoke check in the test file documents it without tuning it.
//
// Poisson approximation (spec §7.3, F0 seedSchedule): a cell is one station line in one 5-minute period; with expected count n its seed-to-seed
// sd is √n, so cv_Q1 = Σ√n / Σn; a cell mean speed has spread σ/√n; a zone's required transfers per seed have sd √λ.
//   [選擇] Crossing model. A flow crosses the station lines of the lanes on its route (the BFS route of interchangeRoute: successors first, then
//   untriggered lane-change zones). A vehicle leaves lane A for lane B at a point uniform over the zone's source span, and enters B at the matching
//   point of the target span; P(line at x crossed) = P(entered ≤ x) · P(left ≥ x). Lines are the F0 ones: one per lane and section at the section
//   midpoint (lane-local x = S − lane reference start), one at the lane midpoint on connector and surface lanes; structural lanes are left out
//   (F1-R11). A cell holds flow × P × min(300 s, duration) / 3600 vehicles. Warm-up and drain intervals (partial cells) are not modelled.
//   [選擇] Speed. Free speed on a lane is its posted speed_limit_mps, else the demand limit (R10); a terminal movement takes the lower of its two legs.
const APRIORI_DEV_CLASS = 0.1; // R10: per-vehicle speed spread = dev_class x limit (freeway-equivalence.mjs:63)
const APRIORI_RUNS_PER_K = 81; // freeway-equivalence.mjs:73 RUNS_PER_K = 1 + 2 · 40 per side
const APRIORI_FLOAT_GUARD = 1e-9; // as F0 seedSchedule: float noise in (t cv / c)² must not add a seed
export const APRIORI_LABEL = '[推導] a priori; the 4-seed planning run replaces it';

/**
 * Single-core µs per vehicle-step of one SUMO-plus-Junction pair, as bounds. [假設] The sources are:
 *   low  = 0.60 ms / 912 vehicles (Junction p50, docs/shared-core.md:78-84, 12 corridors, i7-12700K) + 1 / 700k s (SUMO FAQ, single-lane
 *          vehicle updates per second, docs/superpowers/research/2026-11-24-av-evaluation-research.md:130, :632-635) = 0.658 + 1.429 µs;
 *   high = 1.18 ms / 912 (Junction p95, same table) + 1 / 80k s (SUMO FAQ, complex grid, same lines) = 1.294 + 12.5 µs.
 * The Junction figures are per vehicle at the peak count and were measured on another machine; the SUMO figures are the FAQ's published
 * "average desktop PC" rates, not measured here. Neither covers measurement, FCD output or start-up, so `high` is NOT a ceiling: the F0
 * smoke estimate is 15.5 µs and the plan's earlier bound was 26 µs (APRIORI_US_PER_VEHICLE_STEP_PLAN_HIGH).
 */
export const APRIORI_US_PER_VEHICLE_STEP = Object.freeze({
  low: (0.60 / 912) * 1e3 + 1e6 / 700_000,
  high: (1.18 / 912) * 1e3 + 1e6 / 80_000
});

/** The plan's earlier high bound ("Equivalence sizing" Time per run, 2.9–26 µs), kept as a reference point; not used by default. [假設] */
export const APRIORI_US_PER_VEHICLE_STEP_PLAN_HIGH = 26;

/** Single-core hours at K_max: (81 · K_max) SUMO-plus-Junction pairs of `vehicle_steps_per_run` steps, at µs per vehicle-step bounds. */
export function singleCoreHours(estimate, bounds = APRIORI_US_PER_VEHICLE_STEP) {
  const steps = APRIORI_RUNS_PER_K * estimate.K_max * estimate.vehicle_steps_per_run;
  return { low: steps * bounds.low * 1e-6 / 3600, high: steps * bounds.high * 1e-6 / 3600 };
}

const cdf = (a, b) => (x) => (b > a ? Math.min(1, Math.max(0, (x - a) / (b - a))) : x >= a ? 1 : 0); // P(U <= x), U uniform on [a, b]
const survival = (a, b) => (x) => (b > a ? Math.min(1, Math.max(0, (b - x) / (b - a))) : x <= a ? 1 : 0); // P(U >= x)

/**
 * @param icOrTemplate an assembleInterchange result, or an F0 template (buildFreewayTemplate result)
 * @param spec the demand ({ duration_s, speed_limit_mps, flows })
 * @param carriageway_id optional: the U5 slice. Only that carriageway's lanes, zones and route pieces count (its ramps become sources and sinks),
 *   so the slice's own cv, N_min and steps come out; with none, the whole interchange.
 * @returns { label, cells, cv_Q1, s_bar_Q2_kmh, cv_Q3, zones, N_min: { Q1, Q2, Q3, max }, K_start, K_max, runs_at_K_max, merges_per_seed,
 *   vehicle_steps_per_run, total_veh_per_h }
 */
export function aprioriRunEstimate(icOrTemplate, spec, { carriageway_id = null } = {}) {
  const isIc = Array.isArray(icOrTemplate?.carriageways);
  const map = icOrTemplate?.map;
  if (!isObj(map) || !Array.isArray(map.lanes)) bad('aprioriRunEstimate needs an interchange or a template with a map');
  if (!(isObj(spec) && finite(spec.duration_s) && spec.duration_s > 0 && finite(spec.speed_limit_mps) && spec.speed_limit_mps > 0 && Array.isArray(spec.flows))) {
    bad('aprioriRunEstimate needs a spec with duration_s, speed_limit_mps and flows');
  }
  const lanes = new Map(map.lanes.map((l) => [l.id, l]));
  const sliceOf = carriageway_id === null ? null : isIc ? icOrTemplate.carriageways.find((c) => c.id === carriageway_id) : null;
  if (carriageway_id !== null && !sliceOf) bad(`unknown carriageway ${carriageway_id}`);
  const inScope = (id) => sliceOf === null || sliceOf.template.map.lanes.some((l) => `${sliceOf.id}-${l.id}` === id);
  const length = (l) => engineStations(l.centerline_m).at(-1);
  const limitOf = (l) => (finite(l.speed_limit_mps) && l.speed_limit_mps > 0 ? l.speed_limit_mps : spec.speed_limit_mps);
  const movement = new Map((map.movements ?? []).map((m) => [`${m.incoming_lane_id}|${m.outgoing_lane_id}`, m]));
  const zoneOf = new Map(); // "A|B" -> the first untriggered zone from A to B, the graph of interchangeRoute
  for (const z of map.lane_change_zones ?? []) if (z.trigger === undefined && !zoneOf.has(`${z.source_lane_id}|${z.target_lane_id}`)) zoneOf.set(`${z.source_lane_id}|${z.target_lane_id}`, z);
  // The station lines: lane id -> [{ section, x }], x lane-local. Carriageway lanes by section midpoint, the others by lane midpoint.
  const groups = isIc ? icOrTemplate.carriageways.map((c) => ({ prefix: `${c.id}-`, template: c.template })) : [{ prefix: '', template: icOrTemplate }];
  const owned = new Set();
  const lines = new Map();
  for (const { prefix, template } of groups) {
    for (const l of template.map.lanes) owned.add(`${prefix}${l.id}`);
    template.map.sections.forEach((sec, section) => {
      const S = (sec.start_m + sec.end_m) / 2;
      for (const id of sec.lane_ids) {
        const l = template.map.lanes.find((x) => x.id === id);
        if (!l || !(l.reference_s_m[0] - 1e-9 <= S && S <= l.reference_s_m[1] + 1e-9)) continue;
        const key = `${prefix}${id}`;
        lines.set(key, [...(lines.get(key) ?? []), { section, x: S - l.reference_s_m[0] }]);
      }
    });
  }
  const structural = isIc ? new Set(exportInterchangeSumo(icOrTemplate).structural_lanes) : new Set();
  for (const l of map.lanes) if (sliceOf === null && !owned.has(l.id) && !structural.has(l.id)) lines.set(l.id, [{ section: null, x: length(l) / 2 }]);

  const period_s = Math.min(PERIOD_S, spec.duration_s);
  const cellMap = new Map();
  const zoneLambda = new Map();
  let steps = 0;
  let merges = 0;
  let total_veh_per_h = 0;
  spec.flows.forEach((f, i) => {
    if (!(finite(f.veh_per_h) && f.veh_per_h > 0)) return;
    const perSeed = f.veh_per_h * spec.duration_s / 3600;
    const perPeriod = f.veh_per_h * period_s / 3600;
    const route = interchangeRoute(icOrTemplate, f.entry_lane_id, new Set([f.exit_lane_id]));
    if (route === null) bad(`flow ${i}: no route from ${f.entry_lane_id} to ${f.exit_lane_id}`);
    if (route.some(inScope)) total_veh_per_h += f.veh_per_h;
    const enter = route.map(() => [0, 0]); // where the vehicle enters each lane: uniform on [lo, hi]
    const leave = route.map((id) => { const L = length(lanes.get(id)); return [L, L]; });
    let seconds = 0;
    for (let k = 1; k < route.length; k += 1) {
      const a = route[k - 1];
      const b = route[k];
      if (lanes.get(a).successors.includes(b)) {
        const m = movement.get(`${a}|${b}`);
        if (m && inScope(a) && inScope(b)) seconds += engineStations(m.path_m).at(-1) / Math.min(limitOf(lanes.get(a)), limitOf(lanes.get(b)));
        continue;
      }
      const z = zoneOf.get(`${a}|${b}`);
      leave[k - 1] = z.source_s_m;
      enter[k] = z.target_s_m;
      if (!inScope(a) || !inScope(b)) continue;
      zoneLambda.set(z.id, (zoneLambda.get(z.id) ?? 0) + perSeed);
      if (lanes.get(a).element_role === 'ramp_acceleration') merges += perSeed;
    }
    route.forEach((id, k) => {
      if (!inScope(id)) return;
      const l = lanes.get(id);
      const entered = cdf(enter[k][0], enter[k][1]);
      const left = survival(leave[k][0], leave[k][1]);
      for (const { section, x } of lines.get(id) ?? []) {
        const p = entered(x) * left(x);
        if (p <= 0) continue;
        const key = `${id}|${section}`;
        const cell = cellMap.get(key) ?? { lane_id: id, section, n_per_period: 0, limit_mps: limitOf(l) };
        cell.n_per_period += perPeriod * p;
        cellMap.set(key, cell);
      }
      seconds += ((leave[k][0] + leave[k][1]) / 2 - (enter[k][0] + enter[k][1]) / 2) / limitOf(l);
    });
    steps += perSeed * seconds / STEP_S;
  });

  const cells = [...cellMap.values()].sort((a, b) => byCodePoint(a.lane_id, b.lane_id) || (a.section ?? -1) - (b.section ?? -1));
  const sum = (xs) => xs.reduce((n, x) => n + x, 0);
  const sumN = sum(cells.map((c) => c.n_per_period));
  const t = tQuantile975(3); // the 4 seeds of R15
  const nq = (spread, scale) => (scale > 0 ? (t * spread / scale) ** 2 : 0);
  const cv_Q1 = sumN > 0 ? sum(cells.map((c) => Math.sqrt(c.n_per_period))) / sumN : null;
  const s_bar_Q2_kmh = sumN > 0 ? sum(cells.map((c) => c.n_per_period * APRIORI_DEV_CLASS * c.limit_mps * 3.6 / Math.sqrt(c.n_per_period))) / sumN : null;
  const zones = [...zoneLambda].map(([id, lambda]) => ({ id, lambda })).sort((a, b) => byCodePoint(a.id, b.id));
  const sumL = sum(zones.map((z) => z.lambda));
  const cv_Q3 = sumL > 0 ? sum(zones.map((z) => Math.sqrt(z.lambda))) / sumL : null;
  const N_min = {
    Q1: cv_Q1 === null ? 0 : nq(cv_Q1, TOLERANCES.Q1),
    Q2: s_bar_Q2_kmh === null ? 0 : nq(s_bar_Q2_kmh, TOLERANCES.Q2),
    Q3: cv_Q3 === null ? 0 : nq(cv_Q3, TOLERANCES.Q3)
  };
  N_min.max = Math.max(N_min.Q1, N_min.Q2, N_min.Q3);
  const ceilN = (x) => Math.ceil(x - APRIORI_FLOAT_GUARD);
  const K_start = Math.max(4, ceilN(N_min.max));
  const K_max = Math.max(K_start, ceilN(2 * N_min.max));
  return { label: APRIORI_LABEL, cells, cv_Q1, s_bar_Q2_kmh, cv_Q3, zones, N_min, K_start, K_max, runs_at_K_max: 2 * APRIORI_RUNS_PER_K * K_max,
    merges_per_seed: merges, vehicle_steps_per_run: steps, total_veh_per_h };
}

/**
 * The per-template table of equivalence-plan.md, computed from the committed demand files (research/g12-equivalence/f1/<type>.demand.json): one
 * row per INTERCHANGE_TYPES entry, with the whole-interchange estimate and hours, and the U5 slice (the first carriageway) with its own.
 * [選擇] The slice is the first carriageway of `ic.carriageways`. Each row is an a priori estimate, not a model value.
 */
export function aprioriRows(types = INTERCHANGE_TYPES) {
  return types.map((type) => {
    const { _comment, ...spec } = JSON.parse(readFileSync(new URL(`./g12-equivalence/f1/${type}.demand.json`, import.meta.url), 'utf8'));
    const f = loadInterchangeFixture(type);
    const ic = assembleInterchange(buildInterchangeSpec(type, { ...f.params, rules: f.rules }));
    const estimate = aprioriRunEstimate(ic, spec);
    const slice = aprioriRunEstimate(ic, spec, { carriageway_id: ic.carriageways[0].id });
    return { type, carriageways: ic.carriageways.map((c) => c.id), flows: spec.flows.length, estimate, hours: singleCoreHours(estimate),
      slice_id: ic.carriageways[0].id, slice, slice_hours: singleCoreHours(slice) };
  });
}
